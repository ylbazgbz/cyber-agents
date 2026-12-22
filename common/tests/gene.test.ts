import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import {
  GENE_BUDGET,
  GENE_LOCAL_BUDGET,
  GENE_LOCAL_FILE,
  GENE_TASK_LEAD,
  buildTurnPrefix,
  domainSection,
  injectCore,
  platformGenePath,
  readGeneLocal,
  readGeneSections,
} from "../engine/session/injection.js";
import { INJECTED_ASSETS, fingerprintInjectedAssets } from "../engine/session/assets.js";
import { USER_TASK_MARKER } from "../engine/runtime/prompt-envelope.js";
import { UPGRADE_ROOTS } from "../engine/agent/upgrade.js";

/**
 * 基因内容断言用的前缀读取：基因现在默认贴在任务正文前（见 `GENE_TASK_LEAD`），所以这里用
 * `genePlacement: "head"` 把它放回前缀，块本身与位置无关——换位置、改形状都不该让这些「内容」断言失效。
 * 默认路径的「形状」由「基因贴在任务正文前」与「`genePlacement: "head"`」两条测试钔住。
 */
const geneInjected = async (agentRoot: string, options: { stable?: boolean } = {}): Promise<string> => (await buildTurnPrefix(agentRoot, undefined, { genePlacement: "head", ...options })) ?? "";

const roots: string[] = [];

/** 仓库里那份平台基因（真源）：`shared-pool/gene.md`。 */
const REPO_GENE = fileURLToPath(new URL("../../shared-pool/gene.md", import.meta.url));

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

/**
 * 一个临时**数据根**：`<base>/agents/<name>` + `<base>/shared-pool/`。
 *
 * 工作区根不能直接放 `mkdtemp()` 那一层：平台基因的位置是从工作区往上两级推出来的，放平了就会落到
 * `/shared-pool`（机器上真有这个目录的场合，测试会读到它而不是测试自己造的那份）。
 */
async function dataHome(options: { poolGene?: string | null; poolInstalled?: boolean; agent?: Record<string, string | null> } = {}): Promise<{ agentRoot: string; poolRoot: string }> {
  const base = await mkdtemp(path.join(os.tmpdir(), "gene-test-"));
  roots.push(base);
  const agentRoot = path.join(base, "agents", "demo");
  const poolRoot = path.join(base, "shared-pool");
  await mkdir(agentRoot, { recursive: true });
  await mkdir(poolRoot, { recursive: true });
  // 池就位看标记文件（`shared-pool.yaml`）：没有它就等于安装不完整，池里的东西一律不认。
  if (options.poolInstalled !== false) await writeFile(path.join(poolRoot, "shared-pool.yaml"), "version: 1\n", "utf8");
  if (options.poolGene) await writeFile(path.join(poolRoot, "gene.md"), options.poolGene, "utf8");
  for (const [name, body] of Object.entries(options.agent ?? {})) {
    if (body === null) continue;
    await mkdir(path.dirname(path.join(agentRoot, name)), { recursive: true });
    await writeFile(path.join(agentRoot, name), body, "utf8");
  }
  return { agentRoot, poolRoot };
}

/** Re-read the repo's own platform gene (the shipped one), so the assertions below pin the real file. */
async function shippedGene(): Promise<{ body: string; agentRoot: string }> {
  const { readFile } = await import("node:fs/promises");
  const body = await readFile(REPO_GENE, "utf8");
  const { agentRoot } = await dataHome({ poolGene: body });
  return { body, agentRoot };
}

/** 数字与阈值：比较符，或「数字 + 单位」。枚举编号（`1 `）与中文数字（`两次`）不算，`事实 > 目标` 这种让位链也不算。 */
function numericHits(body: string): string[] {
  return body
    .split("\n")
    .filter((line) => !line.trimStart().startsWith("#")) // 标题行是元信息（版本、预算），不是规则
    .filter((line) => /[≤≥]|\d+\s*[<>]|[<>]\s*\d+|\d+\s*(秒|毫秒|分钟|小时|次|轮|条|个|字符|%|GB|MB|KB)/i.test(line));
}

describe("gene injection", () => {
  it("把共享池里那份平台基因注入进来，工作区里那份遗留副本不再参与", async () => {
    // 这条是整个改动的判据：基因是平台级的，一个 Agent 读到哪一版不该由它自己目录里的副本决定。
    const { agentRoot } = await dataHome({ poolGene: "PLATFORM-CORE\n", agent: { "gene.md": "LEGACY-CORE\n" } });
    expect(await readGeneSections(agentRoot)).toBe("PLATFORM-CORE");
    const prefix = (await geneInjected(agentRoot)) as string;
    expect(prefix).toContain("PLATFORM-CORE");
    expect(prefix).not.toContain("LEGACY-CORE");
  });

  it("池里还没有基因时退回工作区那份，老安装不会一夜之间没有公理", async () => {
    // 迁移兼容：已经装出去的机器要等 `pool upgrade` 才会拿到池里的基因，那之前不能空着。
    const { agentRoot } = await dataHome({ agent: { "gene.md": "LEGACY-CORE\n" } });
    expect(await readGeneSections(agentRoot)).toBe("LEGACY-CORE");
  });

  it("池没装全（连标记文件都没有）就不认池里的基因，免得读到半残的目录", async () => {
    const { agentRoot, poolRoot } = await dataHome({ poolGene: "HALF-INSTALLED\n", poolInstalled: false, agent: { "gene.md": "LEGACY-CORE\n" } });
    expect(await readGeneSections(agentRoot)).toBe("LEGACY-CORE");
    expect(platformGenePath(agentRoot)).toBe(path.join(poolRoot, "gene.md"));
  });

  it("两处都没有时退回 agent.md 里的旧格式标记区", async () => {
    const { agentRoot } = await dataHome({ agent: { "agent.md": "# x\n\n<!-- gene:start -->\nANCIENT-CORE\n<!-- gene:end -->\n" } });
    expect(await readGeneSections(agentRoot)).toBe("ANCIENT-CORE");
  });

  it("keeps the shipped platform gene inside its budget, counted on the injected body", async () => {
    const { agentRoot } = await shippedGene();
    const core = await readGeneSections(agentRoot);
    expect(core).toBeTruthy();
    // Markers and any notes around them never reach the model, so they must not count either.
    expect([...(core as string)].length).toBeLessThanOrEqual(GENE_BUDGET);
  });

  it("injects the core alone, byte for byte, when the Agent has no local layer", async () => {
    const { agentRoot } = await dataHome({ poolGene: "CORE-ONE\nCORE-TWO\n" });
    expect(await readGeneLocal(agentRoot)).toBeNull();
    const prefix = await geneInjected(agentRoot);
    expect(prefix).toContain("[Self-Evolution Gene]\n\nCORE-ONE\nCORE-TWO");
    expect(prefix).not.toContain(GENE_LOCAL_FILE);
  });

  it("injects the local layer after the core, and says the core wins", async () => {
    const { agentRoot } = await dataHome({ poolGene: "CORE-LINE\n", agent: { [GENE_LOCAL_FILE]: "LOCAL-LINE\n" } });
    const prefix = (await geneInjected(agentRoot)) as string;
    expect(prefix.indexOf("CORE-LINE")).toBeGreaterThan(-1);
    expect(prefix.indexOf("CORE-LINE")).toBeLessThan(prefix.indexOf("LOCAL-LINE"));
    expect(prefix).toContain(GENE_LOCAL_FILE);
    expect(prefix).toContain("与核心冲突时一律以核心为准");
  });

  it("drops a local layer that has no core to specialise", async () => {
    const { agentRoot } = await dataHome({ agent: { [GENE_LOCAL_FILE]: "LOCAL-LINE\n" } });
    expect(await geneInjected(agentRoot)).not.toContain("LOCAL-LINE");
  });

  it("reports an over-budget body instead of truncating it", async () => {
    const body = "y".repeat(GENE_LOCAL_BUDGET + 20);
    const { agentRoot } = await dataHome({ poolGene: "CORE\n", agent: { [GENE_LOCAL_FILE]: body } });
    const prefix = (await geneInjected(agentRoot)) as string;
    expect(prefix).toContain(body); // nothing is silently dropped
    expect(prefix).toContain(`本地层 ${GENE_LOCAL_BUDGET + 20}/${GENE_LOCAL_BUDGET}`);
  });

  it("ships only the marked region of the local layer, so it can carry its own notes", async () => {
    const { agentRoot } = await dataHome({
      poolGene: "CORE\n",
      agent: { [GENE_LOCAL_FILE]: "# 本地层说明\n\n<!-- gene:start -->\nLOCAL-LINE\n<!-- gene:end -->\n\n维护记录：2026-10-24 起\n" },
    });
    const local = await readGeneLocal(agentRoot);
    expect(local).toBe("LOCAL-LINE");
  });

  it("reports an over-budget core too, even when there is no local layer", async () => {
    // 无本地层时并不「逐字不变」：核心超 700 会多一行提示。这是故意的（静默超预算更坏），用测试钉住。
    const { agentRoot } = await dataHome({ poolGene: "z".repeat(GENE_BUDGET + 5) });
    const prefix = (await geneInjected(agentRoot)) as string;
    expect(prefix).toContain(`核心 ${GENE_BUDGET + 5}/${GENE_BUDGET}`);
    expect(prefix).not.toContain(GENE_LOCAL_FILE);
  });

  it("稳定块那条渲染路也要报本地层超预算", async () => {
    // 2026-12-10 评审：`budgetNote` 以前只挂在 `geneLocalBlock` 上，而稳定块走的是 `domainSection`——
    // 投影型 Runtime 上本地层就能无声变长，那是每轮每个请求都在付的钱。
    // 2026-12-12：整篇「工作方式」并进 `PLATFORM_PRINCIPLES` 后，公理不再拼进 pi 的稳定块
    // （非投影型运行时仍经 `turnPrefixParts({ includeGene: true })` 注入）；这里只管本地层超预算的渲染。
    const local = "y".repeat(GENE_LOCAL_BUDGET + 20);
    const block = domainSection(local);
    expect(block).toContain(`本地层 ${GENE_LOCAL_BUDGET + 20}/${GENE_LOCAL_BUDGET}`);
  });

  it("keeps the gene a set of principles: no numbers, thresholds or tool parameters", async () => {
    // 基因规定判断，参数由领域资产携带：阈值写进 agent.md / skill，改它才不会动摇公理。
    const { agentRoot } = await shippedGene();
    expect(numericHits((await readGeneSections(agentRoot)) as string)).toEqual([]);
    // 各 Agent 的本地层不在仓库里，测试扫不到；只能把禁令写进逐轮注入的标题，让它自己看见。
    const { agentRoot: withLocal } = await dataHome({ poolGene: "CORE\n", agent: { [GENE_LOCAL_FILE]: "LOCAL\n" } });
    expect(await geneInjected(withLocal)).toContain("不写数字");
  });

  it("写成动作句，不靠「必须」堆语气（2026-12-09 v24）", async () => {
    // v24 起全部改成「动作 + 判据」的句子：受控实验里同样是 9 条，压到 349 字后输入 token 显著更省。
    const { agentRoot } = await shippedGene();
    const core = (await readGeneSections(agentRoot)) as string;
    const count = (needle: string): number => core.split(needle).length - 1;
    expect(count(" must ")).toBe(0);
    // 禁止式只留一条（第 5 条 Never say…）。
    expect(count("Never ")).toBeLessThanOrEqual(1);
    const numbered = core.split("\n").filter((l) => /^\d+ /.test(l));
    expect(numbered).toHaveLength(9);
    for (const line of numbered) expect(line, `第 ${line.slice(0, 1)} 条不是动作句`).toMatch(/→|\b\b(state|fire|output|compute|run|say|cite|switch|give|wins|read|before)\b/);
  });

  it("keeps every clause of the plan-and-read rules (第 1、2、3 条) inside the injected body", async () => {
    // 2026-12-09 v24：第 1 条定目标与并行，第 2 条并批取证，第 3 条控制输出规模。
    // 按分句钉住：删掉任一分句，注入了也等于没生效，测试先红。
    const { agentRoot } = await shippedGene();
    const core = (await readGeneSections(agentRoot)) as string;
    const line = (n: string): string | undefined => core.split("\n").find((l) => l.trimStart().startsWith(n + " "));
    const first = line("1");
    expect(first, "第 1 条（目标与并行）不在注入核心中").toBeTruthy();
    for (const clause of ["what changes", "check command", "parallel", "ambiguity"]) expect(first as string).toContain(clause);
    const probe = line("2");
    expect(probe, "第 2 条（并批取证）不在注入核心中").toBeTruthy();
    for (const clause of ["Fire independent probes in one batch", "one search returns all hits", "read each span only once"]) expect(probe as string).toContain(clause);
    const read = line("3");
    expect(read, "第 3 条（输出规模）不在注入核心中").toBeTruthy();
    for (const clause of ["fragments", "one command"]) expect(read as string).toContain(clause);
    // 分句用「；」串，不是口号行：至少要有 2 个可执行步骤。
    expect((probe as string).split(/[;；。→]/).filter((s) => s.trim()).length).toBeGreaterThanOrEqual(3);
  });

  it("keeps the reply-shape rule (第 6 条) asking for conclusion-first, no process log", async () => {
    // 输出条只定义输出格式，「最小改动/可回退/一步一验证/等待不空转」全部删掉
    // （一步一验证与第 4 条「到关键结点再验证」直接矛盾）。只钉剩下三句。
    const { agentRoot } = await shippedGene();
    const core = (await readGeneSections(agentRoot)) as string;
    const rule = core.split("\n").find((l) => l.trimStart().startsWith("6 "));
    expect(rule, "第 6 条（输出格式）不在注入核心中").toBeTruthy();
    for (const clause of ["Conclusion first", "blocks", "file:line"]) expect(rule as string).toContain(clause);
    for (const gone of ["one-step verify", "minimal change", "reversible", "new file"]) expect(rule as string).not.toContain(gone);
  });

  it("钉住 2026-12-09 定稿的 9 条原文（一个字不许改）", async () => {
    // 改基因要人批准，且这版是用户逐条给的原文；谁再「优化措辞」就直接红。
    // 2026-12-09 用户要求：改成可执行动作句、压到 349 字（受控实验：token 显著更省，准确度不变）。
    const { agentRoot } = await shippedGene();
    const core = (await readGeneSections(agentRoot)) as string;
    const numbered = core.split("\n").filter((l) => /^\d+ /.test(l));
    expect(numbered).toEqual([
      "1 Before starting, state what changes, the check command, and which steps run in parallel; ask first on real ambiguity",
      "2 Fire independent probes in one batch; one search returns all hits before reading; read each span only once",
      "3 Output only the fragments that matter; compute statistics in one command",
      "4 Run the check once after editing; say done only if it passes; don't re-verify every spot; rerun when in doubt",
      "5 Never say written/edited/done without a matching write/edit call",
      "6 Conclusion first, then blocks; cite file:line or command output; mark unknowns as unknown",
      "7 Same path fails twice → switch approach or report",
      "8 Repeated failure or waste, a lasting gap, or a better method → change your own assets: baseline, retest, roll back on regression; changing gene/agent.md needs approval",
      "9 An existing artifact → give its path, don't pre-read it; self-check after delivery; if it conflicts with acceptance, this item wins",
    ]);
    // 定序与边界行也钉住：它们同样在注入体里，改动同样要人批准。
    expect(core).toContain("Order: facts > goals > reversibility > efficiency > form");
    expect(core).toContain("Boundary: overreach, irreversible actions, deleting data, overwriting others' uncommitted changes, silent restart → ask the human first");
  });

  it("平台改一条公理，所有 Agent 的注入指纹都跟着变（否则运行中的会话读不到新版）", async () => {
    const { agentRoot, poolRoot } = await dataHome({ poolGene: "CORE-V1\n" });
    const before = await fingerprintInjectedAssets(agentRoot);
    await writeFile(path.join(poolRoot, "gene.md"), "CORE-V2\n", "utf8");
    expect(await fingerprintInjectedAssets(agentRoot)).not.toBe(before);
  });

  it("改技能正文不重建会话，改描述才重建（2026-12-10 评审：整棵目录全文字节指纹是白损失）", async () => {
    // 能力清单只渲染「名字 — 描述」（`buildCapabilityList`），技能正文与 `scripts/` 一行都不进提示。
    // 以前整棵目录按文件全文哈希，于是改一个技能正文也会重建运行时会话并丢掉前缀缓存。
    const { agentRoot } = await dataHome({ poolGene: "CORE\n" });
    const skillDir = path.join(agentRoot, "skills", "alpha");
    await mkdir(skillDir, { recursive: true });
    await writeFile(path.join(skillDir, "SKILL.md"), "---\nname: alpha\ndescription: 做 alpha 的事\n---\n\n# Alpha\n正文第一版\n", "utf8");
    await writeFile(path.join(skillDir, "notes.md"), "附件\n", "utf8");
    const before = await fingerprintInjectedAssets(agentRoot);

    await writeFile(path.join(skillDir, "SKILL.md"), "---\nname: alpha\ndescription: 做 alpha 的事\n---\n\n# Alpha\n正文第二版，改了很多\n", "utf8");
    await writeFile(path.join(skillDir, "notes.md"), "附件改了\n", "utf8");
    expect(await fingerprintInjectedAssets(agentRoot)).toBe(before);

    // 描述变了就进了提示词，必须重建。
    await writeFile(path.join(skillDir, "SKILL.md"), "---\nname: alpha\ndescription: 改成做 beta 的事\n---\n\n# Alpha\n", "utf8");
    expect(await fingerprintInjectedAssets(agentRoot)).not.toBe(before);
  });

  it("never lets self-upgrade touch the gene: 核心归平台池，本地层归 Agent 自己", () => {
    // 基因改了归属：核心在共享池里、随平台发版（`pool upgrade`），逐 Agent 的升级不该碰它——
    // 碰了就会把每个工作区里那份遗留副本改成模板内容，双真源就此坐实。
    expect(UPGRADE_ROOTS).not.toContain("gene.md");
    expect(UPGRADE_ROOTS).not.toContain(GENE_LOCAL_FILE);
    // 本地层必须在注入资产里，否则改了它不会触发会话重建，等于不生效。
    expect([...INJECTED_ASSETS]).toContain(GENE_LOCAL_FILE);
  });

  it("基因贴在任务正文前，作为本任务的规则（2026-11-04 用户要求）", async () => {
    // 用户要求「把基因变成任务要求」：注入形状是 前缀 → 引导语 → 基因 → 任务标记 → 任务正文。
    // 依据：同一句话放在整段前缀里实测是 WEAK（118→103），作为任务开场的前缀却 EFFECTIVE（93→82）；
    // 差别在它是不是这个任务的规格，所以位置跟着改。
    const { agentRoot } = await shippedGene();
    const injected = await injectCore(agentRoot, "TASK-BODY");
    // 2026-12-11 用户要求去掉可见的 `[Current Task Context]` 标题：顺序改用任务标记划界。
    const marker = injected.indexOf(USER_TASK_MARKER);
    expect(marker).toBeGreaterThan(-1);
    expect(injected).not.toContain("[Current Task Context]");
    expect(injected.indexOf(GENE_TASK_LEAD)).toBeLessThan(marker);
    expect(injected.indexOf(GENE_TASK_LEAD)).toBeLessThan(injected.indexOf("[Self-Evolution Gene]"));
    expect(injected.indexOf("[Self-Evolution Gene]")).toBeLessThan(marker);
    expect(injected.indexOf("TASK-BODY")).toBeGreaterThan(marker);
    // 平台不再往消息里另发一份压缩基因（2026-12-08）：需求、目标与路径只由基因第 1 条说一次。
    expect(injected).not.toContain("## 本任务硬约束");
    // 平台不再往消息前拼那句话（2026-11-05）：规则在基因第 1 条，消息就是用户原话。
    expect(injected).not.toContain("用最少的llm请求次数");
    // 基因只发一份：前缀里不能再出现第二块（否则同一段规则每轮付两遍）。
    expect(injected.indexOf("[Self-Evolution Gene]")).toBe(injected.lastIndexOf("[Self-Evolution Gene]"));
    const core = (await readGeneSections(agentRoot)) as string;
    expect(core).toContain("1 Before starting, state what changes, the check command, and which steps run in parallel");
    // 并行判据只在一处（同一句话只在一处）。
    expect(core.split("\n").filter((l) => l.includes("parallel"))).toHaveLength(1);
  });

  it("`genePlacement: \"head\"` 把基因放回整段前缀的最前面（A/B 对照臂用）", async () => {
    const { agentRoot } = await shippedGene();
    const head = await injectCore(agentRoot, "TASK-BODY", [], undefined, { genePlacement: "head" });
    expect(head.indexOf("[Self-Evolution Gene]")).toBeLessThan(head.indexOf(USER_TASK_MARKER));
    expect(head).not.toContain(GENE_TASK_LEAD);
  });

  it("用户消息原样注入，前面不再拼任何平台话（2026-11-05 用户要求：规则归基因第 1 条）", async () => {
    const { agentRoot } = await shippedGene();
    const injected = await injectCore(agentRoot, "TASK-BODY");
    expect(injected).toContain("TASK-BODY");
    // 2026-12-08 用户要求：计划纪律只留在 gene 里，注入里不再单挂一段压缩基因。
    expect(injected).not.toContain("## 本任务硬约束");
    expect(injected).toContain("TASK-BODY\n\n<!-- /cyber-agents:user-task -->");
    expect(injected).not.toContain("用最少的llm请求次数：");
  });

  it("工具使用规则只在基因里出现一次，注入里不再单开一段（2026-11-04 用户要求）", async () => {
    // 为什么钉这条：这段文字原本是代码常量、单独插在任务正文正前方，后来搬进基因。用户要求「都放 gene 里，
    // 重复的去掉」，因为同一句话在上下文里出现两遍只白烧 token。钉两个方向：基因里有、注入里没有第二份。
    const { agentRoot } = await dataHome({ poolGene: "CORE\n" });
    const every = await injectCore(agentRoot, "TASK-BODY");
    const lean = await injectCore(agentRoot, "TASK-BODY", [], undefined, { stable: false });
    // 结构：前缀 → 完整基因 → 任务标记 → 正文（标题已按 2026-12-11 用户要求删除）。
    for (const injected of [every, lean]) {
      expect(injected).toContain(GENE_TASK_LEAD);
      expect(injected).not.toContain("[Current Task Context]");
      expect(injected).not.toContain("## 工具使用");
    }
    // 规则本身仍要每轮读得到，且来源是平台基因（不是 agent.md、不是代码常量）。
    const { agentRoot: shipped } = await shippedGene();
    const core = (await readGeneSections(shipped)) as string;
    const prefix = (await geneInjected(shipped, { stable: false })) as string;
    for (const clause of ["Fire independent probes in one batch", "one search returns all hits"]) expect(core).toContain(clause);
    expect(prefix).toContain("Fire independent probes in one batch");
  });

  it("计划与并行判据只在基因里出现一次（2026-12-08 用户要求：gene 保留，其他处去掉）", async () => {
    // 为什么钉这条：模型每轮见过三份同义话（gene 第 1 条、“本任务硬约束”、“计划与进度”），每份都白烧 token，
    // 而且互相还能矛盾。现在只留 gene 第 1 条；注入侧不得再自行发一份。
    const { agentRoot } = await shippedGene();
    const core = (await readGeneSections(agentRoot)) as string;
    const rule = core.split("\n").find((line) => line.trimStart().startsWith("1 "));
    expect(rule, "基因第 1 条（目标与并行）不在注入核心中").toBeTruthy();
    for (const clause of ["what changes", "check command", "parallel"]) expect(rule as string).toContain(clause);
    // 同一句话只在基因里一处。
    expect(core.split("\n").filter((line) => line.includes("少一轮") || line.includes("本任务硬约束") || line.includes("计划与进度"))).toHaveLength(0);
  });
});
