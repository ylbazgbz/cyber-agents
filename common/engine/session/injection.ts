import { createHash } from "node:crypto";
import { access, readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { USER_TASK_END_MARKER, USER_TASK_MARKER } from "../runtime/prompt-envelope.js";
import { platform, type PlatformId } from "../../../platforms/index.js";
import { localParts } from "../time/display.js";
import { MEMORY_HOT_BUDGET, MEMORY_HOT_FILE, MEMORY_INDEX_BUDGET, MEMORY_INDEX_FILE } from "../agent/memory.js";
import { AgentWorkspace } from "../agent/workspace.js";
import { describeReference } from "../agent/reference.js";
import { readSkillFrontmatter } from "./skill-frontmatter.js";
import { poolExists, poolGenePath, sharedPoolRoot } from "../agent/shared-pool.js";
import { manifestDescription, manifestDisplayName } from "../agent/names.js";
import { listPanels, type PanelSummary } from "../agent/panels.js";
import { DEFAULT_MEMORY_BUDGETS, type MemoryBudgets } from "../settings/spec.js";

/**
 * Every-turn injection.
 *
 * Three sources, each with a single owner:
 *   - the Agent's own `agent.md`, whose marked sections carry its BEHAVIOUR (the self-evolution
 *     directive, and whatever else it wants restated every turn);
 *   - the `skills/` directory, whose contents are a FACT the platform can simply report;
 *   - the Agent's `memory/`, whose L1 (`MEMORY.md`) and L2 index (`INDEX.md`) are what the Agent
 *     chose to remember. The L2 bodies (`memory/entries/`) are NOT read here — they stay on disk
 *     and are read on demand once the index points at them.
 *
 * The platform never authors any of them. It extracts what the Agent marked, lists what is on
 * disk, and reads back what the Agent chose to keep, then prefixes it to the turn's prompt.
 * Reading fresh each turn means an Evolution commit or a memory edit is live on the very next turn;
 * the memory + capability blocks are only re-sent when their content changed (see
 * {@link TurnPrefixOptions}) so a long session does not accumulate N copies of the same rules.
 *
 * This is a PROMPT-level prefix, not the Runtime's native system prompt — `agent.md` keeps that
 * role in full. Nothing here is written back to `session.messages`, so the stored transcript
 * stays the user's own words.
 */

/**
 * 基因文件名。**全平台一份，在共享池里**：`<数据根>/shared-pool/gene.md`（{@link platformGenePath}）。
 *
 * 2026-11-03 从「每个 Agent 工作区一份」改成平台级：基因是公理，本来就该是平台唯一真源。留在每个工作区
 * 里的时候，改一条公理要改 N 个仓库、发 N 次评审，而且会漂移（当时 15 个 Agent 里 14 份还是旧版副本）。
 *
 * 每个 Agent 仍有一层自己的话要说，那是 `gene.local.md`（{@link GENE_LOCAL_FILE}）：只写本领域怎么落地，
 * 不复述、不放宽、不新增跨领域公理。核心与本地层分离后，二者的归属才说得清：核心随平台发版，本地层随
 * Agent 自走。
 */
export const GENE_FILE = "gene.md";

/** 平台基因的绝对路径：池根下的 `gene.md`（池根按工作区推导，见 `agent/shared-pool.ts`）。 */
export function platformGenePath(agentRoot: string): string {
  return poolGenePath(agentRoot);
}
/**
 * Optional per-Agent layer, injected right after the core.
 *
 * It has exactly one job: say how the shared axioms LAND in this Agent's own domain. It may not
 * restate the core and it may not carve out exceptions — the header below the core says so every
 * turn, and core-first ordering is what makes "the core wins" true in practice rather than in prose.
 *
 * The platform never authors it and `self-upgrade` never touches it (absent from UPGRADE_ROOTS),
 * so it is 后天 by construction: an Agent that has not written one simply pays nothing for it.
 */
export const GENE_LOCAL_FILE = "gene.local.md";
/**
 * Budgets, counted on what actually SHIPS (the injected body, markers stripped) — never on file
 * bytes: a `gene.md` may carry notes around its marked region and those never reach the model.
 */
export const GENE_BUDGET = 1300;
export const GENE_LOCAL_BUDGET = 300;
/** Matches one `<!-- gene:start --> … <!-- gene:end -->` region; a file may mark several. */
const GENE_SECTION = /<!--\s*gene:start\s*-->([\s\S]*?)<!--\s*gene:end\s*-->/g;

/**
 * The gene injected into this turn, or null when there is none.
 *
 * 读取顺序（先命中先用，**不合并**）：
 *
 * 1. 平台基因 `<数据根>/shared-pool/gene.md` —— 唯一真源。只有池就位（`shared-pool.yaml` 在）时才认，
 *    半残的目录、临时工作区里的同名文件都不算；
 * 2. 工作区根的 `gene.md` —— **迁移前的遗留副本**，只为「池里还没有 gene.md」的老安装留的兜底：
 *    升级平台后它们的公理不能一夜之间消失。池里有了平台基因，旧副本就自动失效（这正是我们要的：
 *    不然「同一个 Agent 读到两份公理」比没有更坏）；
 * 3. `agent.md` 里的 `<!-- gene:start/end -->` —— 更早的格式，只认前两者都没有的工作区。
 *
 * 三个来源都支持 `<!-- gene:start/end -->` 标记：文件可以带注释、维护记录，只有标记区进上下文。
 */
export async function readGeneSections(agentRoot: string): Promise<string | null> {
  const poolRoot = sharedPoolRoot(agentRoot);
  if (await poolExists(poolRoot)) {
    const platform = await readGeneFile(platformGenePath(agentRoot));
    if (platform) return platform;
  }
  const own = await readGeneFile(path.join(agentRoot, GENE_FILE));
  if (own) return own;
  let content: string;
  try { content = await readFile(path.join(agentRoot, "agent.md"), "utf8"); }
  catch { return null; }
  const parts = [...content.matchAll(GENE_SECTION)].map((match) => match[1]?.trim()).filter((part): part is string => !!part);
  return parts.length ? parts.join("\n\n") : null;
}

/** The optional local layer, or null when the Agent has none (the common case). */
export async function readGeneLocal(agentRoot: string): Promise<string | null> {
  return readGeneFile(path.join(agentRoot, GENE_LOCAL_FILE));
}

/** One gene file's injected body: its marked regions when it has any, the whole file otherwise. */
async function readGeneFile(file: string): Promise<string | null> {
  const own = (await readFile(file, "utf8").catch(() => null))?.trim();
  if (!own) return null;
  const marked = [...own.matchAll(GENE_SECTION)].map((match) => match[1]?.trim()).filter((part): part is string => !!part);
  return marked.length ? marked.join("\n\n") : own;
}

/**
 * What the local layer is allowed to be, restated every turn it ships.
 *
 * The admission rule cannot be enforced by a length check, so it ships next to the content itself:
 * a domain may specialise the axioms, never exempt itself from them.
 */
const GENE_LOCAL_RULES = "只写本领域的公理：把上面的公理具体化到本领域，不写数字、阈值、工具名、命令或步骤。不得复述核心、不得声明核心不适用、不得新增跨领域公理；比核心更严可以，更松不行。与核心冲突时一律以核心为准。";

/** `（本地层 320/300 字符…）` when over budget, empty otherwise. Never truncates: dropping a rule silently is worse. */
function budgetNote(label: string, body: string, budget: number): string {
  const used = [...body].length;
  return used <= budget ? "" : `（${label} ${used}/${budget} 字符，超出 ${used - budget}，请压缩或删掉最不重要的一条）`;
}

/**
 * The `[Self-Evolution Gene]` block: the shared core, then — only when one exists — the local layer.
 *
 * Order is the contract: core first, local second, and the local header says the core wins on any
 * conflict. Absent local file, this returns byte-for-byte what it returned before the layer existed.
 */
/** 本地层单独成段时的那一块（稳定块里不用 `geneBlock`，公理并进了「工作方式」）。 */
export function geneLocalBlock(local: string): string {
  return [
    `### 本地层 \`${GENE_LOCAL_FILE}\`（本 agent 自加）`,
    GENE_LOCAL_RULES,
    local,
    budgetNote("本地层", local, GENE_LOCAL_BUDGET),
  ]
    .filter(Boolean)
    .join("\n\n");
}

export function geneBlock(core: string, local: string | null): string {
  const parts = ["[Self-Evolution Gene]", core, budgetNote("核心", core, GENE_BUDGET)];
  if (local) parts.push(geneLocalBlock(local));
  return parts.filter(Boolean).join("\n\n");
}

/**
 * 稳定块末尾的「本领域」段：`gene.local.md` 的内容单独成段，**不与通用规则混在一起**（2026-12-10 用户要求
 * 「要分通用和领域」）。
 *
 * 为什么要物理分开而不是靠一句「以下只适用于本 Agent」：混写在同一段里时，模型分不清哪条对全平台、
 * 哪条只对这一家——而两边的权威性不同（平台公理不可被本领域覆盖）。分开后，改动责也跟着清：
 * 通用段在平台代码里，领域段在每个 Agent 自己的文件里。
 *
 * 文件自带的一级标题降为二级，免得跟本段的标题撞成两个 h2。
 */
export function domainSection(local: string): string {
  const text = local.trim();
  const [first, ...rest] = text.split("\n");
  const body = first.startsWith("## ") ? [`### ${first.slice(3)}`, ...rest].join("\n") : text;
  return ["## 本领域（`gene.local.md`，只对这个 Agent 生效）", "", GENE_LOCAL_RULES, "", body, budgetNote("本地层", text, GENE_LOCAL_BUDGET)].join("\n");
}

/**
 * One-line brief of a Skill description for the every-turn list.
 *
 * 清单是**发现索引**，不是说明书：写得越长，每轮都重新付一次，而它真正要干的只有一件事——让 Agent
 * 认出「这条技能可能归我用」。所以砍的是后半段（URL、版本、①②③ 步骤），保住触发词。
 *
 * 触发词是「当用户说「让 X 做 Y」」「Trigger: /ponytail-review」这类句子，往往**不在**开头几个字里，
 * 而是跟在「这条技能干什么」之后。按固定长度截断正好把它切掉：36 个 Skill 实测 31 个的清单行以
 * 悬空的「、，：—」结尾，`dispatch-agent` / `schedule-ops` / `platform-windows-release` 这些整段
 * 触发场景消失（2026-10-27 review）。切掉触发词比多带几十个字符贵得多——认不出的技能等于不存在，
 * 模型还得整篇读一遍 SKILL.md 才能确定，那才是真正的浪费。
 */
/** 无触发词时的上限：清单只是索引，一行 60 字符足够认出「归不归我用」。 */
const BRIEF_MAX = 60;
/** 带触发词时放宽到这里，够装完一整句「当用户说「…」「…」」而不切到一半。 */
const BRIEF_TRIGGER_MAX = 150;
/**
 * **池技能**行用的更紧上限（2026-12-07）：池技能共用同一批说明，而每个 Agent 每轮都要把它们
 * 当索引读一遍。原文最长一条触发句可到 150 字符，28 条合计 2545 字符、占了能力清单的 58%。
 *
 * 压缩只砍**说明性开头**，不砍触发句——实测 31 条里 12 条的触发词在第 28 字符之后，
 * 按长度硬切会切掉触发场景（2026-10-27 那次回归就是这个形态）。所以这里做的是「有触发词就
 * 只留触发句」，而不是把字符串截短。
 */
const POOL_BRIEF_MAX = 60;
/** 太早切会把句子切成半个词，所以任何切点都不许落在前 30 个字符里。 */
const BRIEF_MIN = 30;
/** 句末：切在这里最干净，标点可以留着。 */
const BRIEF_SENTENCE = "。！？";
/** 从句边界：切在这里必须丢掉尾巴上的标点，否则清单里就是「…先看已知根目录，」。 */
const BRIEF_CLAUSE = "；;：:，,、—";
/** 触发词的样子：这几处决定模型能不能把技能和任务对上。 */
const BRIEF_TRIGGER = /当用户|Trigger[:：]|whenever the user says|use when the user/i;
/**
 * 池技能专用摘要：**保留触发句、砍掉说明性开头**。
 *
 * 与 {@link brief} 的区别：「这条技能干什么」对池技能是冗余的（`climate` 这个名字 + 触发句就够认出），
 * 而「什么时候用」是必需的（认不出技能等于不存在，模型会去整篇读 SKILL.md，那才是真浪费）。
 * 所以有触发词就从触发词起截一句，没有就照旧取描述开头。
 */
function poolBrief(text: string): string {
  const flat = text.replace(/^use when\s+/i, "").replace(/\s+/g, " ").trim();
  const at = BRIEF_TRIGGER.exec(flat)?.index ?? -1;
  if (at < 0) return brief(flat);
  const tail = flat.slice(at);
  // 触发词起算，截到句末（上限 POOL_BRIEF_MAX）；没有句号就硬截到上限并补省略号。
  for (let i = 0; i < Math.min(tail.length, POOL_BRIEF_MAX + 2); i++) {
    if (BRIEF_SENTENCE.includes(tail[i])) return tail.slice(0, i + 1);
  }
  return `${tail.slice(0, POOL_BRIEF_MAX).replace(/[\s/、，,;；:：\-—]+$/, "")}…`;
}

function brief(text: string): string {
  // `Use when …` 是跨平台约定的前缀，占 9 个字符却不带任何信息。
  const flat = text.replace(/^use when\s+/i, "").replace(/\s+/g, " ").trim();
  const limit = briefLimit(flat);
  if (flat.length <= limit) return flat;
  const body = flat.slice(0, limit);
  for (let i = body.length - 1; i >= BRIEF_MIN; i--) if (BRIEF_SENTENCE.includes(body[i])) return flat.slice(0, i + 1);
  // 切在从句边界上要补一个省略号：否则「…形成 Evolution Plan」读起来像说完了，其实后面还有话。
  for (let i = body.length - 1; i >= BRIEF_MIN; i--) if (BRIEF_CLAUSE.includes(body[i])) return `${flat.slice(0, i)}…`;
  // 没有边界可用就硬切，但不能把一个英文单词（`inconclusiv…`）切成半个。
  const spaced = /[A-Za-z0-9]/.test(body.at(-1) ?? "") ? body.slice(0, Math.max(body.lastIndexOf(" "), BRIEF_MIN)) : body;
  return `${spaced.replace(/[\s/、，,;；:：\-—]+$/, "")}…`;
}
/** 这一行最多能有多长：触发词在近处时放宽到它之后，否则就是固定上限。 */
function briefLimit(flat: string): number {
  const at = BRIEF_TRIGGER.exec(flat)?.index ?? -1;
  if (at < 0 || at >= BRIEF_TRIGGER_MAX) return BRIEF_MAX;
  // 从触发词往后找句末：触发句常是「当用户说「A」「B」、或…时用。」，切在句末才完整。
  for (let i = at; i < flat.length; i++) if (BRIEF_SENTENCE.includes(flat[i])) return Math.min(i + 1, BRIEF_TRIGGER_MAX);
  return BRIEF_TRIGGER_MAX;
}

/**
 * `## 元资产引用`：共用平台共享池说的能力清单。
 *
 * **两种 Agent 都走这一条**（2026-11-04 改）：写了 `asset_ref` 的引用型，与根本没写过、池缺省就是它的
 * 底座的那些复制型（fork 出来的、池上线前落地的）。池里新增/更新的能力对所有人体同一轮生效，不靠谁
 * 先跑一次迁移命令、也不靠 Agent 自己写脚本盯池。
 *
 * 为什么每条只带一段短摘要（默认 60 字符，含触发词时放宽到 150）：清单是**发现索引**，而池里多数名字
 * 不自解释——`peer-collab`、`backup-ops` 只看名字看不出干什么，模型还得先读一遍 SKILL.md 才知道该不该用
 * （等于白注入）。但整段 description 全带也不划算（30 条 ≈ 3600 字符），所以截到「认得出归我用」为止。
 * 截断策略与本地清单**同一套**（`brief()`）：先前池路径单独用 20 字硬切，把 9/9 条触发句全切掉了
 * （2026-11-06 review）——同一条评审结论不该只落到一半清单上。
 *
 * 路径直接写绝对路径，不写 `../meta-agent/`：模型拿到真实路径才能一读就中；相对路径要靠它自己拼，
 * 而它的 cwd 不一定就是工作区根。
 */
async function referenceSection(agentRoot: string): Promise<string | null> {
  const manifest = await new AgentWorkspace(agentRoot).readManifest().catch(() => null);
  const view = await describeReference(agentRoot, manifest);
  if (!view) return null;
  const skills = view.skills;
  const lines: string[] = [
    view.implicit
      ? `## 平台共享池（\`${view.pool}\`）：本地没有的能力直接从这里取，池一变下一轮就是新版`
      : `## 元资产引用（共用平台共享池 \`${view.pool}\` 的那一份，没有复制成本地）`,
    "",
    // 位置与「怎么跑池脚本」合为一行：两者共用同一个根，分开写就是同一个长路径付两次。
    // 「池一变下一轮就是新版」只说一遍：隐式那版已经在标题里说了（2026-12-08 评审去重）。
    `- 池根 \`${view.sourceRoot}\`${view.revision ? `（收回引用时 \`${view.revision.slice(0, 7)}\`）` : ""}${view.implicit ? "" : "，池一变下一轮就是新版"}。跑池资产自带的脚本一律用**池根绝对路径**：\`node ${path.join(view.sourceRoot, "skills")}/<name>/scripts/<脚本>.mjs\`；写 skills/<name>/scripts/… 是相对工作区解析的，池里没那份，必失败。`,
  ];
  if (view.outdated.length) {
    lines.push(`- 池里这些已经更新，你本地那份仍是旧版：${view.outdated.map((name) => `\`${name}\``).join("、")}。要继续用本地版就不用管；要跟随时把它从本地删掉（池那份自动补上），或跑 \`agents.js pool follow <agent> <name…>\`（只挑这几条时用）。`);
  }
  if (skills.length) {
    const entries = await Promise.all(skills.map(async (name) => {
      const { description } = await readSkillFrontmatter(path.join(view.sourceRoot, "skills", name, "SKILL.md"));
      return description ? `\`${name}\`（${poolBrief(description)}）` : `\`${name}\``;
    }));
    lines.push(`- skills（${entries.length}）：${entries.join("、")}；说明读 \`${path.join(view.sourceRoot, "skills")}/<name>/SKILL.md\`（仅池技能）`);
  }
  if (view.knowledge) {
    // 引用型 Agent 的 `sourceRoot` 是共享池，只报池路径会让 Agent 以为知识只有那一份——
    // 而它自己工作区里的 `knowledge/` 才是本地优先、平台写入/技能入库都写在那里（11-knowledge P2）。
    const local = path.join(agentRoot, "knowledge");
    const shared = path.join(view.sourceRoot, "knowledge");
    const both = path.resolve(local) === path.resolve(shared);
    lines.push(both
      ? `- knowledge：\`${local}/\`（wiki 条目、raw 原始资料，命中主题再读）`
      : `- knowledge：\`${local}/\`（你的，同名优先；技能入库与平台写入落这里）与 \`${shared}/\`（池，只读）`);
  }
  if (view.workflows.length) lines.push(`- workflows（${view.workflows.length}）：${view.workflows.map((id) => `\`${id}\``).join("、")}；定义在 \`${path.join(view.sourceRoot, "workflows")}/<id>/workflow.yaml\``);
  if (view.scripts) lines.push(`- scripts：\`${path.join(view.sourceRoot, "scripts")}/\``);
  // 三个本地目录同属一条规则（同名覆盖）：根只写一次，否则同一个长前缀在一行里付三遍。
  lines.push(`- 本地优先：\`${agentRoot}\` 下的 skills、knowledge、workflows 放同名条目即覆盖池那份（要改就复制到本地改，别就地改池，否则全平台跟着变）；memory 不共享。`);
  return lines.join("\n");
}

/**
 * `## 你的面板`：这个 Agent 自己做过的面板（设计 32）。
 *
 * 为什么进**每轮注入**而不是只写进 Skill：Skill 只在该 Agent 主动去读时才有用，而「这一轮要不要开面板、
 * 开哪一个」是每轮都要判断的事。Agent 手写了一个面板、过两轮自己忘了它叫什么——那是这个功能最容易
 * 死掉的地方（面板写好了没人用）。所以面板清单当作**事实**报出来，与 `skills/` 目录同一分工
 * （见本文件开头「`skills/` 目录的内容是平台能直接报的事实」）。
 *
 * **没有面板就返回 `null`**，一行都不注入：绝大多数 Agent 没有面板，不能让它们为这个功能付上下文钱。
 *
 * `description` 过 `brief()` 截断，与能力清单同一策略——同一条评审结论不该只落到一半清单上。
 */
export async function panelSection(agentRoot: string): Promise<string | null> {
  const { panels } = await listPanels(agentRoot).catch(() => ({ panels: [] as PanelSummary[] }));
  // 坏掉的面板也列：Agent 更需要知道「你有个面板打不开」——那正是它该去修的东西。
  const usable = panels.slice(0, PANEL_INJECT_LIMIT);
  if (!usable.length) return null;
  const lines = usable.map((panel) => {
    const label = panel.title && panel.title !== panel.id ? `${panel.title}` : panel.id;
    const detail = panel.broken ? `（打不开：${panel.broken}）` : panel.description ? `：${brief(panel.description)}` : "";
    return `- \`${panel.id}\` — ${label}${detail}`;
  });
  const more = panels.length > usable.length ? `\n（另有 ${panels.length - usable.length} 个，太多了没列）` : "";
  return [
    "## 你的面板（给人看的第二块屏）",
    "",
    lines.join("\n") + more,
    "",
    "判据：人需要「看」而不是「读」——清单/表格/对比/进度/图形/可点选的东西——就做面板；一句话结论、一段解释留在回答里。",
    `读 \`${await skillDocPath(agentRoot, "panel-authoring")}\` 学怎么写与怎么改；面板在右侧抽屉里渲染，你改文件它就跟着变，它不与对话交互。`,
  ].join("\n");
}

/** 注入清单里最多列几个面板（其余只报个数）：清单是发现索引，不是目录树。 */
const PANEL_INJECT_LIMIT = 12;

/**
 * 技能正文的真实**绝对**路径：本地有就用本地，没有就是池里那份。
 *
 * 为什么不用 `skills/<name>/SKILL.md` 这种工作区相对写法：模型的 cwd 不保证是工作区根——它经常
 * `cd` 进平台源码树或临时目录。2026-12-07 实测（会话 d14b4709）：注入里写的是相对路径，模型
 * `cd ~/Desktop/agents/cyber-agents` 之后照抄 `ls skills/platform-windows-release/`，拿到
 * 「No such file or directory」，再换路径重试——一次猜错 = 两次往返，而且它会把这句错误结论继续
 * 传给下一轮。平台能直接算出绝对路径，就别让模型自己拼。
 */
export async function skillDocPath(agentRoot: string, name: string): Promise<string> {
  const local = path.join(agentRoot, "skills", name, "SKILL.md");
  const present = await access(local).then(() => true, () => false);
  return present ? local : path.join(sharedPoolRoot(agentRoot), "skills", name, "SKILL.md");
}

/**
 * 面板清单的指纹：清单变了，稳定块才该重发。
 *
 * 为什么需要它：稳定块（记忆 + 能力 + 面板）只在指纹变化时重发，而面板是 Agent 在**回合中间**新建的
 * ——不重算指纹的话，它写完面板的那一轮自己知道，但下一轮注入里仍然没有这个面板，要等最多
 * `STABLE_AGE_LIMIT` 轮才出现。而这正是「写了但想不起来用」的死法。
 *
 * 只算清单（id/title/description/entry/mtime），不算面板内的文件正文：改 `index.html` 一个字不需要
 * 重发清单，那属于抽屉自己的刷新（设计 32 §6）。
 */
export function panelSignature(panels: PanelSummary[]): string {
  return createHash("sha256")
    .update(panels.map((panel) => [panel.id, panel.title, panel.description, panel.entry, panel.updatedAt, panel.broken ?? ""].join("\u0000")).join("\n"))
    .digest("hex");
}

/** One line per Skill found under `skills/`, with its frontmatter description when it has one. */
export async function buildCapabilityList(agentRoot: string): Promise<string | null> {
  const dir = path.join(agentRoot, "skills");
  const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
  const lines: string[] = [];
  for (const name of entries.filter((entry) => entry.isDirectory()).map((entry) => entry.name).sort()) {
    const { present, description } = await readSkillFrontmatter(path.join(dir, name, "SKILL.md"));
    if (!present) continue; // a directory without SKILL.md is not a Skill
    lines.push(description ? `- \`${name}\` — ${brief(description)}` : `- \`${name}\``);
  }
  const reference = await referenceSection(agentRoot);
  const panels = await panelSection(agentRoot);
  if (!lines.length && !reference && !panels) return null;
  const parts = ["## 当前可用能力（运行时自动生成）"];
  if (lines.length) parts.push("", lines.join("\n"));
  if (reference) parts.push("", reference);
  // 两条路都要写**绝对**路径：本地技能在 `skills/` 下、被引用的在池里，相对写法在模型 cwd 不是工作区
  // 根时必解析失败（见 {@link skillDocPath}）。
  const localSkillDoc = `${path.join(agentRoot, "skills")}/<name>/SKILL.md`;
  parts.push("", `本地的读 \`${localSkillDoc}\`${reference ? "，共用的按上面给的路径读" : ""}；不要只凭名称假设详细行为，也不要用 \`ls\` / \`find\` / \`grep\` 重新发现自己有什么能力。`);
  // 面板单独一段：它跟「能力」并列但不同类（能力是「我会什么」，面板是「我已经做好摆在屏幕上的是什么」）。
  if (panels) parts.push("", panels);
  return parts.join("\n");
}

// ---- memory ----------------------------------------------------------------------------
// The layout and the ceilings are owned by `engine/agent/memory.ts` (the same files are what the
// Overview's 记忆 tab lists); re-exported here so the injection tests keep one import site.
export { MEMORY_HOT_BUDGET, MEMORY_HOT_FILE, MEMORY_INDEX_BUDGET, MEMORY_INDEX_FILE };

async function readOptional(file: string): Promise<string | null> {
  try { return await readFile(file, "utf8"); } catch { return null; }
}

/**
 * Cut `text` to `budget` characters **on a line boundary**, reporting what was left out.
 *
 * 为什么按行边界：从中间切会把一条 bullet 切成半句，而半句读起来仍然像一条完整规则 ——
 * 模型不会知道“这条被削过”，人也不会。
 *
 * 为什么砍尾部（而不是像“保留最新”那样砍头部）：`memory/MEMORY.md` 是按小节组织的（开发环境 /
 * 边界 / 安全…），末尾并不等于最新 —— 本 agent 自己的 L1 最后一段就是「安全」（禁止 `pkill -f
 * chrome/node` 这类硬约束）。“保留最新”会先把它丢掉，这个反例足以否掉那个方向。
 */
function truncateAtLine(text: string, budget: number): { text: string; omitted: number; total: number } {
  if (text.length <= budget) return { text, omitted: 0, total: text.length };
  const slice = text.slice(0, budget);
  const boundary = slice.lastIndexOf("\n");
  const kept = boundary > 0 ? slice.slice(0, boundary) : slice;
  // kept 常小于 budget（行边界），所以 total 必须整份回传：用 budget + omitted 反推会虚报文件长度。
  return { text: kept, omitted: text.length - kept.length, total: text.length };
}

/** 截断说了什么：放在记忆段的**开头**，模型在读第一条规则之前就知道它不完整。 */
function truncationNote(label: string, dir: string, file: string, budget: number, cut: { omitted: number; total: number }): string {
  return `（注意：\`${path.join(dir, file)}\` 现有 ${cut.total} 字符，超过上限 ${budget}，末尾 ${cut.omitted} 字符**未**进入本轮对话。请精简 ${label}，或把内容下沉到 \`${path.join(dir, "entries")}/\`。）`;
}

/**
 * The Agent's own long-term memory, read back every turn.
 *
 * Two layers, both authored by the Agent (the platform only reads):
 *   - L1 `memory/MEMORY.md`   — important + high-frequency facts, injected in full.
 *   - L2 `memory/INDEX.md`    — one short line per entry, injected in full; the entry body itself
 *                               sits in `memory/entries/` and is never injected.
 * The write/forget rules ship **inside** the section — including when nothing is remembered yet —
 * because the Agent can only start remembering if it is told the mechanism exists. They therefore
 * travel with the block, not with every turn: the block is re-sent on the first turn, whenever the
 * memory or the injectable assets changed, after a Runtime compaction, and every
 * `STABLE_AGE_LIMIT` turns as a backstop (see `service.ts`). That is deliberate — re-sending the
 * mechanism every turn costs ~4K characters for a rule the Agent read once and can re-read from
 * `memory/MEMORY.md` on disk (the environment block names the path). An empty memory reads
 * `（暂无记忆）`, never silence.
 *
 * 上限（`budgets`）由调用方传入，本文件**不**自己读设置：注入与概览页必须共用同一份解析结果，
 * 两处各读一次 `.agent/local.json` 就会出现“界面显示 2400、注入用 1600”这种没人查得出来的不一致
 * （解析在 `engine/settings/service.ts` 的 `AgentSettingsService`）。
 *
 * 产出**依赖 `budgets`**：截断点与「超限多少字符」的提示都随上限变。所以按需注入的失效判据里必须
 * 把 budgets 算进去（`service.ts` 的 `stableKey`），否则改了上限模型还在看旧截断版本，最长要等
 * `STABLE_AGE_LIMIT` 轮才生效。
 */
/**
 * 去掉记忆文件自己的一级标题：注入侧已经给了 `### L1 热记忆` / `### L2 索引` 标题，文件里再带一行
 * `# L1 热记忆` 就是同一个标题每轮出现两次——纯粹重复付费，而且文件里那行常写着旧的相对路径
 * （2026-12-08 实测：`INDEX.md` 首行是 `# L2 索引（正文在 memory/entries/…）`，正是要清掉的那类写法）。
 *
 * 只去**开头连续**的 `#` 标题与它后面的空行；正文里的分节标题（`## 开发环境`）一律保留。
 */
function stripOwnHeading(text: string | undefined): string | undefined {
  if (!text) return text;
  const lines = text.split("\n");
  let at = 0;
  while (at < lines.length && !lines[at]!.trim()) at += 1;
  if (at === lines.length || !/^#\s/.test(lines[at]!)) return text;
  at += 1;
  while (at < lines.length && !lines[at]!.trim()) at += 1;
  const rest = lines.slice(at).join("\n").trim();
  return rest || undefined;
}

export async function buildMemorySection(agentRoot: string, budgets: MemoryBudgets = DEFAULT_MEMORY_BUDGETS): Promise<string> {
  const dir = path.join(agentRoot, "memory");
  const [hot, index] = await Promise.all([
    readOptional(path.join(dir, MEMORY_HOT_FILE)),
    readOptional(path.join(dir, MEMORY_INDEX_FILE)),
  ]);
  const hotText = stripOwnHeading(hot?.trim());
  const indexText = stripOwnHeading(index?.trim());
  // 记忆的每个路径都带 agentRoot 前缀：模型的 cwd 不保证是工作区根（2026-12-07 会话 d14b4709
  // 在平台源码树里照抄 `memory/MEMORY.md` → No such file，一次猜错 = 两次往返）。
  const entries = path.join(dir, "entries");
  const parts: string[] = [
    // 不写「两层，都在 … 下」那句：两行路径已经把这层说清，而这段每轮注入（冗余 = 每轮重复付费）。
    "## 长期记忆",
    "",
    `- **L1 热记忆** \`${path.join(dir, MEMORY_HOT_FILE)}\` — 重要且高频的事实/偏好，一行一条，注入时带长度上限（长会话里按需重发：某几轮可能看不到，看不到就 read 它）。`,
    `- **L2 大量记忆** \`${entries}/<name>.md\` — 低频或量大的内容，正文**不注入**；只在 \`${path.join(dir, MEMORY_INDEX_FILE)}\` 留一行短索引 \`- <标题> — <一句话> — entries/<name>.md\`，命中后 read 该文件。`,
    "",
    `写入（用户说「记住 X」，或出现稳定偏好/长期约定时）：高频重要 → 追加到 L1；量大/低频 → 新建 entry 并在 L2 索引追加一行。`,
    "忘掉（用户说「忘掉 X」，或事实已失效）：删除对应行（L1 或索引）；改主意时**改写**旧条目，不要新旧并存。",
    `两个文件都要保持简短，超限先精简或下沉到 \`${entries}/\`。用户偏好只写 \`${dir}/\`，不要写进 agent.md、knowledge/。`,
  ];
  if (hotText) {
    const hot = truncateAtLine(hotText, budgets.hot);
    parts.push("", `### L1 热记忆`, "");
    if (hot.omitted) parts.push(truncationNote("L1", dir, MEMORY_HOT_FILE, budgets.hot, hot), "");
    parts.push(hot.text);
  }
  if (indexText) {
    const index = truncateAtLine(indexText, budgets.index);
    parts.push("", `### L2 索引（正文在 ${entries}/，按需 read）`, "");
    if (index.omitted) parts.push(truncationNote("L2 索引", dir, MEMORY_INDEX_FILE, budgets.index, index), "");
    parts.push(index.text);
  }
  if (!hotText && !indexText) parts.push("", "_（暂无记忆）_");
  return parts.join("\n");
}

// ---- identity -------------------------------------------------------------------------
/**
 * 「我是谁」——平台每轮读工作区事实生成，**不由模板继承**。
 *
 * 为什么需要它（2026-10-28 实测）：`POST /api/agents` 建出新 Agent 后，它的 `agent.md` 是从模板逐字
 * 继承的**元智能体人设**（「创建 Agent 是我的本职 → 调 fork 接口建工作区」），而它自己的 cwd 就是平台
 * 刚建好的那个工作区。于是用户说「名字改一下」，它照人设又 fork 了一个——一次创建意图产出两个工作区。
 * 它不是判断错，是**没人告诉它它是谁**：身份只存在于继承来的模板资产里，与它的实际处境矛盾。
 *
 * 所以这里只陈述平台读得到的事实：名字、工作区、来源、建新 Agent 的入口、改名的正规通道。
 * 不写「禁止 fork」这类禁令——禁令要求模型记住并遵守，事实则让它自己推出该做什么；同一个 bug 用
 * 事实表达，换任何触发点（改目标、改资产、改运行时）都仍然成立。
 *
 * `foundation` 是 fork 时由平台写入的（`{source, source_revision}`），所以「我是被谁建出来的」是
 * 可验证的事实而不是猜测；`meta-agent` 自己没有 foundation（它就是源），走另一条陈述。
 * 工作区没有 manifest 时返回 null（测试用的空目录、半成品工作区），不编造身份。
 */
export async function identitySection(agentRoot: string): Promise<string | null> {
  const root = path.resolve(agentRoot);
  const manifest = await new AgentWorkspace(root).readManifest().catch(() => null);
  if (!manifest?.name) return null;
  const name = manifest.name;
  const foundation = manifest.foundation;
  const revision = foundation?.source_revision?.slice(0, 7);
  const origin = name === "meta-agent"
    ? `- 事实：你是创建源本身——\`POST /api/agents\`（新 Agent）与 \`POST /api/agents/<源>/fork\`（复制）都以你为源，建出新工作区是你的本职。`
    : foundation
      ? `- 事实：这个工作区是平台按需求建好交给你的（\`${foundation.source}\`${revision ? `@\`${revision}\`` : ""} 的副本），你已经站在里面——落地 = 在这个工作区里改资产，不是再造一个。`
      : `- 事实：这是本机原生工作区（没有 \`foundation\`），你不需要再建第二个。`;
  const displayName = manifestDisplayName(manifest) ?? name;
  return [
    "## 你是谁（平台事实，每轮读工作区生成）",
    `- 名字：\`${name}\`；工作区：\`${root}\`——就是你的 cwd，git 仓库也在这里。`,
    // 显示名是「我叫什么」，身份名是「我是谁」：前者给人看、可改，后者决定路径、派发与所有接口。
    // 两个名字都告诉它，它才不会在用户喊显示名时以为自己不叫这个。
    displayName === name
      ? `- 显示名：与身份名相同（\`${name}\`）；别的 Agent 找你、所有接口和路径也都用这个名字。`
      : `- 显示名：\`${displayName}\`（人看到的就是这个）；别的 Agent 派活、接口与路径仍用身份名 \`${name}\`。`,
    manifestDescription(manifest) ? `- 说明：${manifestDescription(manifest)}` : "",
    origin,
    // 身份名允许空格等字符（POSIX 只禁路径分隔符），裸插进 URL 会让 agent 照抄的 curl 直接失败。
    `- 改名只改显示名：\`POST /api/agent-ui/agents/${encodeURIComponent(name)}\`，body 是 \`{"displayName":"新名字"}\`（写进你自己的 \`manifest.yaml\`，随导出/派生走）；目录名 = 身份，不随显示名变，也别为改名再建一个工作区。`,
  ].filter(Boolean).join("\n");
}

// ---- environment -----------------------------------------------------------------------
/**
 * 「我在什么环境里」——每轮三行：现在几点、什么机器、用什么语言。
 *
 * 这三行是**每轮都可能变、且不知道就会出错**的那一类，所以每轮带；`agent.md` 里那些不变量（身份、
 * 端口、路径）由 system prompt 一次性带上，不在这里重说一遍。
 *
 * - 时间：Agent 拿到的时间全是机器口径 —— 接口与任务日志给 `…Z`（UTC），工具事件给毫秒时间戳。
 *   没有时区锚点就只能自己换算，于是把 UTC 当本地时间报给用户（2026-10-26 实测：本地 13:01 报成
 *   05:01；2026-11-17 又把 `04:23:04Z` 原样报成「从 04:23 跑到 04:28」）。只给锚点还不够——
 *   每轮都要算、每轮都有算错的机会，所以产出端也附本地写法（`engine/time/display.ts`，`job.js` /
 *   `schedule.js` / `GET /api/jobs` 输出的 `…Local` 字段），这里负责把「锚点」说清楚、并明确要求照抄。
 *   会话可以开几个小时，钟点必须是**这一轮**的。
 * - 机器：同一份资产要在 Linux / Windows 上跑，`&&`、路径分隔符、`sh` 与 `cmd` 的差别写在提示里比
 *   让 Agent 从工具报错里反推便宜。
 * - 语言：没有任何一处告诉过模型该用什么语言，于是它只能从用户输入里猜，长会话里还会被文件内容和
 *   工具输出带偏（中途换语言是真实发生过的）。
 *
 * 为什么不写进 `agent.md`：那是每个 agent 自己的资产，而这三项跟 agent 无关，改一次要改全部。
 * 平台判断一律走 `platforms/index.js`（边界测试禁止 core 自己判断平台）。
 */
/**
 * 环境段拆两半的原因（2026-12-08）：整段只因为一行时钟变化，就会把后面所有内容拖出缓存前缀。
 *
 * `envSection` 保留完整形态（CLI / 测试 / 非投影型运行时用）；投影路径用 `envInvariants` +
 * `envClock`：不变量进稳定块（每轮不变，可缓存），只有时间行留在末尾（每轮必变，但只有一行）。
 *
 * 2026-12-10 用户要求「各归其位」：本函数只回答「我在什么机器上、用什么语言」两行；交付链接写法
 * 搬到「呈现工作与最终消息」、失忆自救搬到「工具指南」——都在稳定块内，缓存不受影响，但读到的位置
 * 就是它被用得上的位置。重量：不变量从四行 398 字符降到两行 108（搬走的两条仍在稳定块内，总量不变）。
 */
/**
 * 平台界面与资产的书写语言。服务端读不到浏览器界面语言（它在 localStorage），所以这里只给平台固定值：
 * 这个产品是中文的，界面、资产、交付文字都是中文。
 */
const PLATFORM_LANGUAGE = "中文（zh）";

/** 本机系统语言：优先环境变量（用户实际设的那个），没有就退回 ICU 的 locale。 */
export function systemLocale(): string {
  const raw = process.env.LC_ALL || process.env.LC_MESSAGES || process.env.LANG || "";
  // `zh_CN.UTF-8` → `zh_CN`：模型要的是「哪种语言」，编码那段是噪声。
  const env = raw.split(".")[0]?.trim();
  return env || Intl.DateTimeFormat().resolvedOptions().locale;
}

/**
 * 环境段的不变量（每轮一字不变，可缓存）：本机、平台语言、系统语言。
 *
 * 语言那两行只陈述事实，不给规则（2026-12-11 用户要求）：环境不该管语言，「该说哪种话」由稳定块
 * 「最终答案结构与风格」里的一行优先级决定（用户这一轮的请求 > 平台语言 > 系统语言）。
 */
export function envInvariants(platformId: PlatformId = platform.id): string {
  const machine = platformId === "win32" ? "Windows（shell 是 `cmd`，路径用 `\\`）" : "Linux/macOS（shell 是 `sh`，路径用 `/`）";
  return [
    `- 本机：${machine}。`,
    `- 平台语言：${PLATFORM_LANGUAGE}。`,
    `- 系统语言：${systemLocale()}。`,
  ].join("\n");
}

/** 环境段里**唯一每轮都变**的那一行（时钟）。单独成函数，就是要把它钉在请求的最末尾。 */
export function envClock(now: Date = new Date()): string {
  // 与产出端的 `…Local` 字段同一个函数：两处各算一次就会出现「注入说 12:23、任务说 12:24」这种
  // 自己跟自己矛盾的钟点。`localParts` 只在解析失败时给 undefined，而 `now` 永远可解析。
  const parts = localParts(now);
  const zone = parts?.zone ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
  const offset = parts?.offsetLabel ?? "UTC+0";
  const stamp = parts?.minuteStamp ?? now.toISOString().slice(0, 16).replace("T", " ");
  return `- 时间：本地 ${stamp}（${zone}，${offset}）。接口/日志多为 UTC（\`…Z\`）或毫秒时间戳，不要自己换算；任务数据（\`job.js list\` / \`schedule.js list\` / \`GET /api/jobs\`）照抄它的 \`…Local\` 字段，没那字段的才按上面这个锚点换算。`;
}

export function envSection(now: Date = new Date(), platformId: PlatformId = platform.id, agentRoot?: string, deliverableDir?: string): string {
  // 单份实现：完整段（CLI / 测试 / 非投影型运行时）与拆分版（投影路径）共用同一批文字。
  // 两处各写一遍就会出现「改了一处忘了另一处」——那正是 2026-12-07 相对路径 bug 的成因。
  const deliverable = deliverableDir
    ? [`- 本轮交付目录：\`${deliverableDir}\`——写到这里的文件会在本轮结束时自动挂到回答上（不进 git）。`]
    : [];
  return ["## 环境（每轮）", envClock(now), envInvariants(platformId), ...deliverable].join("\n");
}

/**
 * 稳定块（记忆 + 能力清单）这一轮要不要带。
 *
 * 默认带：首轮、资产或记忆变了、Runtime 会话重建、以及每轮都重建上下文的 Runtime（codex /
 * `*-headless`）——那些场合上一轮的块不在模型眼前，省下就是丢。
 *
 * 关掉时只省这两块（约 4K 字符）；**gene 不在此列**——它是公理唯一真源，哪一轮都不能缺。
 */
/** 基因贴在哪：`task`（默认，紧贴在任务正文前，当成本任务的规则）或 `head`（整段前缀的最前面）。 */
export type GenePlacement = "task" | "head";

/**
 * 基因贴在任务正文前时，那条把基因变成「本任务规则」的引导语（2026-11-04 用户要求）。
 *
 * 为什么不是「放在系统前缀里」：同一句「用尽量少的请求次数」放进整段前缀实测是 WEAK（删掉几乎不掉请求，
 * 118→103），作为用户任务开场的前缀却是 EFFECTIVE（93→82）。差别不在文字，在它是不是**这个任务**的规格：
 * 常驻在 9K 字符之外的文本会被当成背景，紧贴正文的句子才被当成验收条件。加引导语则给出指称与作用域。
 */
export const GENE_TASK_LEAD = "本任务要遵守以下每条规则：";

export interface TurnPrefixOptions {
  /** Defaults to `true`. `false` = 上一轮的稳定块还在 Runtime 自己的上下文里。 */
  stable?: boolean;
  /**
   * 是否带 gene 与身份块。缺省 `true`（兼容直接调用 `buildTurnPrefix` 的场景）。
   *
   * 对保留上下文的 Runtime，`SessionService` 只在首轮/重建/压缩/过期时传 `true`：这些块已经
   * 在运行时历史里，每轮再放一遍只会让后续每次 prefill 都为同一段规则付费。
   */
  includeCore?: boolean;
  /** 是否注入每轮环境段。缺省 `true`；原生 system prompt 构建时关掉。 */
  includeEnvironment?: boolean;
  /**
   * 附在前缀**最后**的一段临时说明（{@link COMPACTION_NOTICE} 或 {@link STALE_NOTICE}）。放在末尾，
   * 是因为它描述的正是“此刻的对话状态”，而这恰好也是变化频率最高的一端。
   */
  notice?: string;
  /** 基因的位置，缺省 `task`（见 {@link GENE_TASK_LEAD}）。`head` = 改回整段前缀的最前面，用于 A/B。 */
  genePlacement?: GenePlacement;
  /**
   * 是否把公理拼进这段前缀。缺省 `true`；稳定块传 `false`（投影型提示词里不再有「工作方式」那一段）。
   */
  includeGene?: boolean;
  /** 是否把 `gene.local.md`（本领域）拼进这段前缀。缺省 `true`；稳定块传 `false`，由 {@link domainSection} 放到块末尾。 */
  includeLocal?: boolean;
  /**
   * 是否带身份块（`identitySection`）。缺省 `false`（2026-12-11 用户要求：投影型路径的提示词里去掉这一段）。
   *
   * 只有不能每轮投影系统提示的 Runtime 显式传 `true`：那时这一段是它唯一拿得到的「我是谁」，
   * 连着名字、工作区、改名的正规通道一起给（见 `service.ts` 的 `includeIdentity: !nativeSystemPrompt`）。
   */
  includeIdentity?: boolean;
  /**
   * 本轮会话的交付目录。给了就作为环境段的一行（不每轮重发工作区目录规则的那条路上，模型仍得
   * 知道成品写哪儿才会自动挂到回答上——这是一个路径，不是一个可推断的约定）。
   */
  deliverable?: string;
}

/**
 * 上下文被 Runtime 压缩之后那一轮附上的一句。
 *
 * 压缩只留下摘要，此前的对话（包括平台注入的规则正文）可能已经不在模型眼前，而这件事是静默的。
 * 所以这一轮除了把稳定块补回去（代码见 `service.ts`），还要**告诉它为什么**——不然模型会把「记不
 * 清前面说过什么」归因到自己身上，继续凭印象续做。只在补发那一轮出现，不是每轮都付。
 */
export const COMPACTION_NOTICE = [
  "## 上下文已压缩",
  "",
  "本会话的上下文被 Runtime 压缩成了摘要：此前对话的内容可能已不在你眼前。上面的规则、记忆与能力清单是刚补发的最新版；继续之前先确认任务现场（会话日志、`git status`、相关文件），不确定就 read，别凭印象续做。",
].join("\n");

/**
 * 压缩后那一轮接在 {@link COMPACTION_NOTICE} 后面的一句：告诉模型**它自己那份状态文件在哪**。
 *
 * 为什么不能把「目标」每轮注入：目标本身会变（这次会话就从「省 token」漂到「改行为」再漂到「防漂移」），
 * 每轮重发一段固定文本等于把变化抹掉，反而制造新的漂移。状态文件是反过来的：**它由 Agent 自己维护**，
 * 目标变了就改它，平时零成本（不注入），只在「可能已经丢了」的这一刻指个路。
 *
 * 路径由调用方算（见 `attachments.ts` 的 `sessionStatePath`），这里只负责措辞——它不该知道目录怎么拼。
 */
export function sessionStateNotice(statePath: string): string {
  return [
    "### 你自己的状态文件",
    "",
    `\`${statePath}\`\n\n`,
    "如果它存在，里面有你自己写的当前目标、已确认的事实、已排除的路、下一步——比摘要可靠，先读它再续做。",
    "如果你读过之后发现它过期了（目标变了、结论被推翻了），**就地改它**：它不注入、不进上下文，只在你需要时读，所以隔多久都很便宜。",
  ].join("");
}

/**
 * 连续多轮没重发稳定块之后的兜底补发，附上的那一句。
 *
 * 这条路径的存在理由与压缩不同：不是「确定丢了」，而是「可能悄悄丢了」——ACP 系 Runtime 自己裁剪
 * 历史时不会告诉平台。既然不知道丢没丢，就得让模型自己去核一眼，而不是假设它还记得。
 */
export const STALE_NOTICE = [
  "## 定期补发",
  "",
  "前面若干轮没有重发记忆与能力清单（那是按需注入的）。上面这份是最新版：如果本轮依赖它们，以这里为准；对任务现场有疑问就直接 read，别凭印象。",
].join("\n");

/**
 * 这句话**只对「真的可能悄悄丢」的 Runtime 成立**（ACP 系自己裁剪历史、平台收不到信号）。
 *
 * 2026-12-08 评审：Pi 这类每轮投影系统提示的 Runtime 从来没有「没重发」的轮次，把它发过去就是一句
 * 假话——模型会以为上面那份刚补发、于是不再核现场。所以由调用方按 `nativeSystemPrompt` 决定要不要。
 */
export function staleNotice(nativeSystemPrompt: boolean): string | null {
  return nativeSystemPrompt ? null : STALE_NOTICE;
}

/**
 * The full every-turn prefix: the gene, the memory, the capability list, then the environment.
 *
 * 顺序按**变化频率**排：稳定的（gene / 记忆 / 能力）在前，每轮都会变的（时间 / 语言）压到最后。
 * （2026-12-07 起稳定块走 `runtime/stable-block.ts` 每轮投影到请求头部，不再靠缓存断点省这段；
 * 顺序仍按变化频率，是为了带时戳的环境段不把前面那整段拖成「每轮全新」。）
 *
 * `options.stable` 关掉时只留 gene + 环境（见 {@link TurnPrefixOptions}）。
 */
export async function buildTurnPrefix(agentRoot: string, budgets: MemoryBudgets = DEFAULT_MEMORY_BUDGETS, options: TurnPrefixOptions = {}): Promise<string | null> {
  return (await turnPrefixParts(agentRoot, budgets, options)).prefix;
}

/** 装配结果：`prefix` = 任务标题之前那整段，`gene` = 要贴到任务正文前的那一块（已含本地层）。 */
interface TurnPrefixParts {
  prefix: string | null;
  gene: string | null;
}

async function turnPrefixParts(agentRoot: string, budgets: MemoryBudgets, options: TurnPrefixOptions): Promise<TurnPrefixParts> {
  const stable = options.stable !== false;
  const includeCore = options.includeCore !== false;
  const includeIdentity = options.includeIdentity === true;
  const [gene, local, identity, capabilities, memory] = await Promise.all([
    includeCore ? readGeneSections(agentRoot) : null,
    includeCore ? readGeneLocal(agentRoot) : null,
    includeIdentity ? identitySection(agentRoot) : null,
    stable ? buildCapabilityList(agentRoot) : null,
    stable ? buildMemorySection(agentRoot, budgets) : "",
  ]);
  const parts: string[] = [];
  // A local layer with no core has nothing to specialise, so it is dropped rather than shown alone.
  const withGene = options.includeGene !== false;
  const withLocal = options.includeLocal !== false;
  const geneText = gene && withGene ? geneBlock(gene, withLocal ? local : null) : null;
  const atHead = options.genePlacement === "head";
  if (geneText && atHead) parts.push(geneText);
  // 公理/本地层交给别处时，本地层不能跟着消失：它本来是被 `geneBlock` 捎带出来的。
  if (!withGene && withLocal && local) parts.push(geneLocalBlock(local));
  // 身份紧跟公理：先知道「我是谁、我在哪个工作区」，再谈记住什么、会什么。它不进 `stable`——
  // 稳定块会被跳过，而一个不知道自己是谁的 Agent 恰恰是最贵的错（见 {@link identitySection}）。
  if (identity) parts.push(identity);
  // 升级指南**不再每轮注入**（2026-11-05 用户要求）：它是元智能体一个角色的待办，别的 Agent 看了只会重复执行
  // 同一批迁移；现在改由元智能体的 `agent.md` 留一条引用 + `agents.js guide` 现查，只花一次 read 的钱。
  // 内容侧仍是 `upgradeGuideSection()`（CLI 与单测在用），只是不进前缀。
  // 工具使用规则**不在这里**：它已归入平台基因（共享池 `gene.md` 第 6 条），随基因每轮注入；
  // 2026-11-04 用户要求删除独立段落，避免同一句话在上下文里出现两遍。基因本身的位置则见
  // {@link GENE_TASK_LEAD}：默认贴到任务正文前，`genePlacement: "head"` 时才回到这段前缀里。
  if (memory) parts.push(memory);
  if (capabilities) parts.push(capabilities);
  if (options.includeEnvironment !== false) parts.push(envSection(new Date(), platform.id, agentRoot, options.deliverable));
  if (options.notice) parts.push(options.notice);
  return { prefix: parts.length ? parts.join("\n\n") : null, gene: atHead ? null : geneText };
}

// 「工具使用（必须遵守）」这一段已经删掉（2026-11-04，用户要求）：它的两句都进了平台基因
// `shared-pool/gene.md` 第 6 条（最少请求次数在第 1 条，专用工具偏好在第 6 条），
// 同一句话在上下文里只留一份，位置也从「任务正文正前方」改成「整段注入的最前面」。
// 原有实测记录留在 `knowledge/wiki/platform/context-injection.md`，别据此再把段落加回来。

/**
 * 工作区目录规则：**每轮**注入，规定「什么文件写到哪个目录」。
 *
 * 为什么不是只写进各 Agent 的 `agent.md`：那是每个 Agent 自己的资产，改一次要改全部（102 个），
 * 而这条规则与领域无关——`代码画师` 的画稿和 `公众号运营` 的稿子遵守同一套落盘规矩。实测的代价
 * 很硬：102 个 Agent 里 86 个自己造了顶层目录（`art/`、`productions/`、`motion-graphics/`、`tools/`…），
 * 合计 1.18GB，其中 439MB 被提交进 git 当成了「资产」；平台自带的 `artifacts/` 只有 8 个 Agent 在用。
 * 没有统一规则时，每个 Agent 都按自己的直觉新开一个目录，而「新开的目录」天生不在任何忽略清单里。
 *
 * 为什么每轮重发：与能力清单同因——上下文被重建或被裁剪时，这一段必须不依赖历史还在。
 * 为什么捆在一起发而不是拆成多段：这四档是**一个**决策（这件东西归哪档），拆开就会被分别遗忘。
 *
 * @param deliverableDir 本轮会话的交付目录（`sessions/attachments/<会话 id>/deliverables`；用户上传的附件在旁边的 `uploads/`）。
 * @param agentRoot 工作区根；给了就把其余目录也算成绝对路径。模型的 cwd 不保证是工作区根
 *        （2026-12-07 会话 d14b4709：cd 进平台源码树后照抄 `artifacts/` → 写到错的树里）。
 */
export function workspaceContract(deliverableDir: string, agentRoot?: string): string {
  // 目录指针一律绝对：这四档是每轮的落盘决策，路径猜错不是报错而是**静默写错地方**。
  // 根给一次、其余写相对（2026-12-10 用户要求）：把绝对路径写进每条会把 70 字的根重复五遍，每轮都付。
  // 只给根碰不到 2026-12-07 那个 bug：拼法已经说死是「拼到根下」，不是「相对 cwd」。
  const root = agentRoot ? path.resolve(agentRoot) : null;
  const head = root
    ? `工作区根 \`${root}\`；下面都是它下面的子目录，写文件时拼成绝对路径。`
    : "下面都是工作区根下的子目录。";
  return [
    "## 工作区目录规则（每轮）",
    "",
    head,
    "",
    "顶层只认这几档（工程类项目按「工程源码」一档），写文件前先判定归哪档，别为这一单新开目录：",
    "",
    `- **成品** → \`artifacts/\`：产出物留档（成片、报告、图、导出中间稿）；不自动删，丢了会心疼的放这里。要给用户直接点开的，写到 \`${deliverableDir}\`（本轮结束自动挂到回答上，但不入库、会随会话清掉）。`,
    "- **中间件** → `tmp/`：渲染帧、浏览器 profile、解压下载、临时虚拟环境、编译缓存；可随时整目录删。",
    "- **过程记录** → `tasks/`：台账、计划、日志、给下一轮自己看的检查点。",
    "- **长期能力** → `skills/` `knowledge/` `workflows/` `scripts/` 与根下 `agent.md` `gene.local.md`：真资产。有跨任务复用价值才沉淀（事实进 knowledge、做法进 skills），一次性的结论留在交付里。",
    "- **工程源码** → 项目自己的结构（`src/`、`assets/`、`tests/` 等）：代码、素材、数据集按项目原有布局放，不塞 `tmp/`；单文件产物仍进 `artifacts/`。",
    "",
    "进 git 的是能力资产与工程源码；`artifacts/`、`tmp/`、`tasks/` 不进。成品两处都行：想留住就放留档目录，只想让人点开就放交付目录（`deliverables/`；用户上传的原件在旁边的 `uploads/`，别往里写）。",
  ].join("\n");
}

/**
 * 「我的资产与活路」——每个 Agent 的工作区里有哪些东西、各自怎么用、什么活走哪条路。
 *
 * 为什么放在平台注入而不是各 Agent 的 `agent.md`：这些是**平台事实**（目录语义、技能名、派活与子代理
 * 的边界），与领域无关，102 个 Agent 说的是同一件事。写进 `agent.md` 就会被各 Agent 各自改写——实测
 * 现在的 `agent.md` 已经在重复描述目录规则，且版本互不一致。平台注入的这一份是唯一真源。
 *
 * 为什么只有「工作目录」给绝对路径：路径猜错不是报错而是**静默写错地方**（2026-12-07：cd 进平台源码
 * 树后照抄 `artifacts/`，写到了错的树里），所以自己的根必须给死；其余目录都相对它，多写一遍是重复。
 *
 * 与紧邻的 {@link workspaceContract} 的分工：那个回答「这个文件写到哪一档」，这里回答「这些目录是什么」。
 * 判据不同（落盘决策 vs 资产性质），所以两段并存、不合并。
 *
 * 里的技能名是硬编码：改名时要同步改这里，`asset-block.test.ts` 会把「名字不见了」钉成失败。
 */
export async function assetContract(agentRoot: string, tools: PlatformToolFacts = {}): Promise<string> {
  const root = path.resolve(agentRoot);
  const poolRoot = sharedPoolRoot(root);
  // 没有池的 Agent（半成品工作区、测试目录）不报这一行：告诉它一个不存在的目录等于制造幻觉路径。
  const withPool = await poolExists(poolRoot).catch(() => false);
  const lines = [
    "## 我的资产与活路",
    "",
    "- **agent.md** — 身份与领域规矩，改完下一轮生效。",
    "- **gene.local.md** — 本领域公理：只具体化核心，不复述。",
    "- **skills/** — 一能一目录 `SKILL.md`，用 `skill-ops`。",
    withPool
      ? `- **shared-pool** — 共享池 \`${poolRoot}\`（只读，本地同名优先）；改共用资产先复制到本地。`
      : "",
    "- **knowledge/** — 事实与结论，用 `llm-wiki-ops`。",
    "- **workflows/** — 步骤与验收的 yaml，用 `workflow-ops`。",
    "- **memory/** — 只对本智能体成立的长期事实，用 `memory-ops`。",
    "- **mcp** — 外部工具，`.agent/pi/mcp.json` 与 `.pi/mcp.json`。",
    `- **工作目录** — \`${root}\``,
    "- **sessions/** — 会话与附件：用户上传的文件在各会话的 `uploads/`，交付给用户的成品写在 `deliverables/`（本轮那个目录的绝对路径见上）。",
    "- **后台任务** — 预计超过 1 分钟且要等结果的命令（构建/测试/打包/部署/下载）先交平台托管（`job.js add`，参数见 `job-ops`），回一句「后台跑着、跑完我回来说」；长时命令不许 `nohup`/`&` 挂着，不许 `sleep` 轮询。常驻服务（dev server、预览、渲染守护）可以后台起，pid 与日志路径写进回复。",
    "- **派活** — 领域外的活交对应 Agent（`dispatch-agent`）：不知道派谁先跑 `dispatch.mjs --list` 挑对口领域；交办要自包含（目标、验收、交付物），它看不到本会话。",
    tools.subagent === false ? "" : "- **子代理** — 同域、可并行、过程脏的活派独立会话（`subagent`）：任务书自包含、只收结论、≤5 并行、不嵌套。",
  ];
  return lines.filter((line) => line.trim()).join("\n");
}

/**
 * The platform-control contract.
 *
 * **不再每轮注入**（2026-12-07 用户要求）：接口用法与 `platform-restart` 技能重复，而真正要每轮在场的
 * 两条行为准则（不直接杀进程、先告知再重启）已经写进 Agent 自己的 `gene.local.md`——那里才是「本领域
 * 怎么落地」的位置。本函数保留给 CLI / 单测与需要现查的调用方，不进 `turnBlock`。
 *
 * Returns null outside a running server (tests, CLI) where no base URL is published.
 */
export function controlContract(sessionId: string): string | null {
  const base = process.env.CYBER_AGENTS_API_BASE?.trim();
  if (!base) return null;
  return [
    "## 平台控制",
    "",
    "部署或改动需要重启平台服务时，**不要**直接杀死服务进程。正确做法：**先在本轮回复里告诉用户「正在重启」**，再调用下面的接口——平台会在**本轮对话结束之后**重启，并在重启完成后自动回到本会话继续（检测部署并汇报）。",
    "",
    `当前会话 id：\`${sessionId}\``,
    "",
    "```bash",
    `curl -s -X POST -H 'content-type: application/json' -d '{"reason":"部署"}' ${base}/api/sessions/${sessionId}/restart`,
    "```",
  ].join("\n");
}

/**
 * 后台任务契约。
 *
 * **不再每轮注入**（2026-12-07 用户要求）：登记命令与参数选型已经在 `job-ops` 技能里写全，每轮重发是
 * 重复；要每轮在场的准则留在 {@link assetContract} 的「后台任务」一行里（2026-12-10 细化到条件 → 动作）。
 * 别把它再指向 `gene.local.md`：那份是可选的后天层，全平台 41 个 Agent 里只有 1 个真有它（2026-12-10 实测）。
 * 本函数保留给 CLI / 单测与需要现查的调用方，不进 `turnBlock`。
 *
 * Returns null outside a running server (tests, CLI) where no base URL is published.
 */
export async function jobContract(sessionId: string, agent: string, agentRoot?: string): Promise<string | null> {
  const base = process.env.CYBER_AGENTS_API_BASE?.trim();
  if (!base) return null;
  // 用当前运行的 node 与平台自带的 CLI：Windows 上没有 curl，也不一定 PATH 里有 node，
  // 这两个绝对路径是唯一一份「一定存在」的组合。
  const cli = fileURLToPath(new URL("../../server/cli/job.js", import.meta.url));
  const add = `"${process.execPath}" "${cli}" add --agent ${agent} --session ${sessionId} --command "<命令>" --cwd "<工作目录>" --title "<一句话>"`;
  return [
    "## 后台任务与回调",
    "",
    "跨回合才出结果的任务（构建/打包/部署/下载/长测试）先登记托管任务，再说「后台跑着、跑完我回来说」——它一退出，平台就把本会话叫起来，你读日志汇报；不要自己 `nohup`/`&`。",
    "",
    "```sh",
    add,
    "```",
    "",
    "- 返回里有 `job=<id>` 才算登记成功；id 是你自己的凭据，不要写进回复、不要念给用户（界面会显示「后台 N 条」）。",
    "- 日志在 `runtime/jobs/<id>.log`；结果回来说一句就够，别重跑、别为它另开任务。用自己的话讲，别套话术。",
    `- \`--file\`（产物出现）/\`--pid\`（进程消失）/\`--after\`（等一段时长）/\`--hook\`（等别人打钩）/\`--expires-in\`（兜底）的语义与反例见 \`${agentRoot ? await skillDocPath(agentRoot, "job-ops") : "skills/job-ops/SKILL.md"}\`「Registration」；几秒钟能做完的、用户说不用通知的、周期性的（归 schedule）不登记。`,
  ].join("\n");
}

/**
 * 这个会话**真的**能调哪些平台工具。
 *
 * 提示词里写着 `update_plan` / `subagent`，而工具集里没有它们（`read-only` 会话只有 5 个只读工具，
 * 设置里也能关掉子代理），模型就会去做一个根本调不到的动作，然后找替代、解释、重试——比少写一条
 * 规则贵得多（2026-12-10 评审）。所以这些句子按事实渲染，不按默认值写死。
 */
export interface PlatformToolFacts {
  /** 能调 `subagent` 吗。缺省当作能。 */
  subagent?: boolean;
}


/**
 * 本轮的「稳定块」正文：工作方式 + 基因 + 身份 + 工作区规则 + 资产 + 各项契约。
 *
 * 供能把自己的系统提示每轮投影到请求头部（不进 transcript）的运行时使用，见 `runtime/stable-block.ts`。
 * 2026-12-07 起这是稳定内容**唯一**的去处：原先那份「建会话时算一次」的 `buildStableSystemPrompt`
 * 已删除（没有生产调用点，且与这份并存意味着同一段内容在请求里出现两次）。这份每轮重算。
 *
 * 为什么工作区规则/控制/后台/完成/纪律也放进这里（而不是留在建会话那一份）：2026-12-07 发现两层
 * 不一致——基因、身份、目录规则只在建会话时进系统提示，一旦运行时压缩了上下文，它们就从模型眼前
 * 消失了（投影的这份里没有它们），而「执行到完成」「不无授权开子代理」这些约束恰恰是长会话里最容
 * 易漂的。既然已经有每轮投影的位置，全部稳定内容都走这一条路。
 *
 * 不包含环境段：它带时戳，每轮必变，不属于稳定内容（仍随 prompt 发）。
 */
export async function buildTurnBlock(
  agentRoot: string,
  sections: { workspace: string; control?: string | null; job?: string | null; tools?: PlatformToolFacts },
  budgets: MemoryBudgets = DEFAULT_MEMORY_BUDGETS,
): Promise<string> {
  // 系统提示里**只放多轮不变的内容**（2026-12-08 用户要求「系统提示词多轮稳定才重要」）。
  //
  // 记忆（3.6K）与能力清单/池引用（5.6K）是仅有的两段**会变**的东西：我每写一次 `MEMORY.md`、
  // 每加一个技能，它们就变。放在系统提示里，那一次请求从它那里往后全部重算（历史全废）。
  // 所以 `stable: false` 把它们排除在系统提示之外，改由 {@link buildVolatileBlock} 按指纹
  // 决定这一轮是否随用户消息补发——补发是进历史的，只在「新会话首轮 / 内容变了」时发生。
  const local = await readGeneLocal(agentRoot);
  const { prefix } = await turnPrefixParts(agentRoot, budgets, {
    stable: false,
    includeCore: true,
    includeEnvironment: false,
    genePlacement: "head",
    // 公理不再进稳定块（2026-12-12）：「怎么干活」整篇都在 `PLATFORM_PRINCIPLES` 里，
    // 这里再拼一份基因就是同一件事两个出处。本领域层仍放在块末尾。
    includeGene: false,
    includeLocal: false,
  });
  const rules = [
    sections.workspace,
    await assetContract(agentRoot, sections.tools),
    sections.control ?? "",
    sections.job ?? "",
  ].filter((section) => section.trim());
  // 环境段（2026-12-08）：
  //   · 四行**不变量**（机器/链接/语言/失忆自救）放在稳定块内——它们每轮一字不变，能跟前面的内容
  //     一起命中前缀缓存；
  //   · **时钟行不在这里**：它每轮必变，放进系统提示会让它后面的全部历史无法命中缓存。改由
  //     `volatile-block` 拼进本轮用户消息（见 `runtime/volatile-block.ts`）。
  // 至此系统提示整轮**一字不变**，前缀缓存可以覆盖稳定块 + 全部历史。
  const envBlock = ["## 环境（每轮）", envInvariants(platform.id)].join("\n");
  // 2026-12-12：通用规则整篇在 `PLATFORM_PRINCIPLES`（pi 路径由 `injectPrinciples` 放到最前），
  // 所以稳定块从身份开始：身份 → 目录与资产 → 环境 → 本领域（`gene.local.md`）。
  return [prefix, ...rules, envBlock, local ? domainSection(local) : ""]
    .filter((part): part is string => Boolean(part && part.trim()))
    .join("\n\n");
}

/**
 * 这一轮要随用户消息补发的「记忆 + 能力清单」（2026-12-08）。
 *
 * 为什么从系统提示里搬出来：这两段是系统提示里**唯一会变**的内容（记忆 3.6K、能力清单+池引用 5.6K），
 * 我每写一次 `MEMORY.md`、每加一个技能它们就变。放在系统提示里，那一次请求从它那里往后全部重算——
 * 前面几轮实测：一次重建请求重发 66K 历史。搬出来后系统提示只剩 12K **多轮一字不变**的内容，
 * 前缀缓存可以稳定覆盖它 + 全部历史。
 *
 * 代价是它进了历史、会随轮累积；用户明确说这个成本可以接受（「别管历史积累了，系统提示词多轮稳定
 * 才重要」）。所以这里**不做每轮必发**，只在真的需要时发：见 {@link needsVolatileRefresh}。
 */
export async function buildVolatileBlock(agentRoot: string, budgets: MemoryBudgets = DEFAULT_MEMORY_BUDGETS): Promise<string> {
  const [capabilities, memory] = await Promise.all([buildCapabilityList(agentRoot), buildMemorySection(agentRoot, budgets)]);
  return [capabilities, memory].filter((part): part is string => Boolean(part && part.trim())).join("\n\n");
}

/** 这两段的指纹：内容没变就不必再发一遍（发了只是往历史里多堆一份）。 */
export async function fingerprintVolatileBlock(agentRoot: string, contents: string): Promise<string> {
  const digest = (await import("node:crypto")).createHash("sha256").update(contents).digest("hex").slice(0, 16);
  return `${agentRoot}\u0000${digest}`;
}

/**
 * 这一轮要不要补发记忆与能力清单。
 *
 * 三种情况要发（其余一律不发）：
 *  1. **新会话 / Runtime 会话重建**（`last` 为空）：模型眼前一份都没有，不发就是真的不知道；
 *  2. **内容变了**（指纹不同）：改了记忆或加了技能，这一轮就该以新版为准；
 *  3. **上下文被压缩后**（`compacted`）：模型眼前那份已被压成摘要，得补回来。
 *
 * 原来还有一条「连续 N 轮没带就补发」的兜底（`STABLE_AGE_LIMIT`）。这里**故意不要**：它会在内容
 * 完全没变的情况下定时往历史里塞重复内容，而「模型忘了」这件事在投影/补发模型下已不成立。
 */
export function needsVolatileRefresh(last: string | undefined, current: string, compacted: boolean): boolean {
  return !last || last !== current || compacted;
}

/**
 * Prefixes the turn with the Agent's core directives and current capabilities, ahead of the task
 * context. Returns the context unchanged when the Agent has neither an `agent.md` nor any Skill.
 */
export async function injectCore(agentRoot: string, context: string, extraSections: string[] = [], budgets: MemoryBudgets = DEFAULT_MEMORY_BUDGETS, options: TurnPrefixOptions = {}): Promise<string> {
  const { prefix, gene } = await turnPrefixParts(agentRoot, budgets, options);
  const head = [prefix, ...extraSections.filter((section) => section.trim())].filter(Boolean).join("\n\n");
  // 前缀 → 本任务规则（基因） → 标记 → 任务正文。
  // 2026-12-11 用户：「[Current Task Context] 这个东西整个删」——可见的标题去掉了（它只是给人看的标签，
  // 对模型没有信息量，却每轮占一行）。HTML 标记**保留**：`taskFromPrompt` 靠它们把你写的话与平台注入的
  // 规则分开，策略层（只读会话、意图识别）据此不会被规则文本误当成你的命令。
  const rules = gene ? [GENE_TASK_LEAD, gene].join("\n\n") : null;
  return [head, rules, USER_TASK_MARKER, context, USER_TASK_END_MARKER].filter(Boolean).join("\n\n");
}
