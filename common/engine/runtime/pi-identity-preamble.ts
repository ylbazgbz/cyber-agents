import type { BeforeAgentStartEvent, BeforeAgentStartEventResult, ExtensionAPI, ExtensionFactory } from "@earendil-works/pi-coding-agent";
import { PLATFORM_PRINCIPLES } from "./working-principles.js";

/**
 * 平台给 pi 系统提示「首段」加的改写：**pi 写死的身份句不属于任何 Agent。**
 *
 * 问题：pi 的系统提示第一段永远是
 * `You are an expert coding assistant operating inside pi, a coding agent harness. …`，
 * 而平台 Agent 的身份（`agent.md`）只能走「追加」通道、落在 `<addendum>` 里。于是
 * 一个讲故事的 Agent 开聊时最先读到的是「我是编码助手」，权重最高的位置被宿主预设占着（实例与分析见
 * `knowledge/` 与用户送来的输入快照）。
 *
 * 2026-12-11 起这道改写一共做五件事，都在同一次 `before_agent_start` 里完成：
 * 1. 删掉宿主首句，不再拿任何一句顶上去（见 {@link PLATFORM_PREAMBLE} 与 {@link swapHostPreamble}）；
 * 2. 删掉平台不需要的段（`<cwd>` / `<mcp_servers>` / `<docs>`，见 {@link stripPromptSections}）；
 * 3. 删掉/改写 pi 写死的通用规则行（见 {@link rewritePromptRules}）；
 * 4. 把 `<addendum>` 提到最前、`<tools>` 之前（见 {@link hoistAddendum}）；
 * 5. 在 `<addendum>` 之前插平台通用原则 `<principles>`（见 {@link injectPrinciples}）。
 *
 * 为什么不走 pi 的 `customPrompt` 通道：设了它 pi 就连 `<tools>` / `<rules>` / `<docs>` 一起不生成
 * （`pi-coding-agent/dist/core/system-prompt.js:78-95`），工具清单要平台自己维护，得不偿失。
 * 所以这里取 `before_agent_start` 的 `systemPrompt` 返回值（pi 会把它投影成请求里的首条 system
 * 消息，transcript 仍保留结构化 sections，见 `dist/core/extensions/runner.js:1146-1148`）。
 *
 * 已知代价（刻意接受）：
 * - transcript 的 sections 还是旧的，界面「系统提示词」页签看到的仍是原文；
 * - 只对本平台起的 pi 会话生效，直接跑 pi CLI 不受影响。
 * 两者都要一致就得自己拼整段系统提示（工具清单随之自维护），不在这一步的范围里。
 */
export const PI_HOST_PREAMBLE =
  "You are an expert coding assistant operating inside pi, a coding agent harness. You help users by reading files, executing commands, editing code, and writing new files.";

/**
 * 换上去的内容：**空串**——宿主那句连替换句一起不要了（2026-12-11 用户要求）。
 *
 * 曾经这里是平台自写的一句「You are an agent running inside pi … 身份在 `<addendum>`」。毛病与宿主那句一样：
 * 每个 Agent 开聊都要先读一段跟自己身份无关的自我介绍，才轮到 `<principles>` 和 `agent.md`。
 * 删干净之后系统提示第一段就是平台通用原则，第二段就是领域身份，指向句没有存在的必要。
 */
export const PLATFORM_PREAMBLE = "";

/** 关掉这道改写的环境变量（`0` / `off` / `false`）：排障时回到 pi 原句。 */
export const PREAMBLE_GUARD_ENV = "CYBER_AGENTS_HOST_PREAMBLE";

export function resolvePreambleRewriteEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  const raw = env[PREAMBLE_GUARD_ENV]?.trim();
  if (!raw) return true;
  return raw !== "0" && raw.toLowerCase() !== "off" && raw.toLowerCase() !== "false";
}

/** 只动首段那一句，其余（工具清单、规则、说明、身份）一个字不动；没命中返回 null。 */
export function swapHostPreamble(text: string): string | null {
  const at = text.indexOf(PI_HOST_PREAMBLE);
  if (at === -1) return null;
  const out = `${text.slice(0, at)}${PLATFORM_PREAMBLE}${text.slice(at + PI_HOST_PREAMBLE.length)}`;
  // 换成空串时首句会留下空行：一并清掉，让系统提示从第一段正文开始。
  return PLATFORM_PREAMBLE ? out : out.replace(/^\s+/, "");
}

/**
 * 平台段落（`<addendum>` / `<principles>`）该接在哪：
 * 宿主首句还在（改写被 {@link PREAMBLE_GUARD_ENV} 关掉时）就接它后面，否则接整段开头。
 */
function headOffset(text: string): number {
  return text.startsWith(PI_HOST_PREAMBLE) ? PI_HOST_PREAMBLE.length : 0;
}

/**
 * 平台从系统提示里删掉的段（2026-12-11 用户要求）：
 * - `<cwd>`：工作区路径已在「工作区目录规则」「你是谁」「我的资产与活路」三处给到，这段是重复。
 * - `<mcp_servers>`：MCP 服务清单在「我的资产与活路」的 mcp 行已指向配置文件，正文不再占位。
 * - `<docs>`：pi 自己的扩展/主题/技能/SDK 文档路径，无条件注入 1.4K 字符。对讲故事的 Agent 是纯噪声；
 *   对开发类 Agent 也只是路径，问到时自己找得到（`code-locate` 与知识库）。它与工具无关，
 *   收窄工具也去不掉，只能在这里删。
 */
export const STRIPPED_PROMPT_SECTIONS = ["cwd", "mcp_servers", "docs"] as const;

/** 删掉指定段连同它前后的空行分隔；没命中就原样返回（便于调用方判断有无变化）。 */
export function stripPromptSections(text: string, names: readonly string[] = STRIPPED_PROMPT_SECTIONS): string {
  let out = text;
  for (const name of names) {
    out = out.replace(new RegExp(`\\n*<${name}>[\\s\\S]*?</${name}>\\n*`, "g"), "\n\n");
  }
  return out === text ? text : out.replace(/\n{3,}/g, "\n\n").replace(/^\n+/, "").trimEnd();
}

/**
 * pi 写死在 `<rules>` 末尾的通用行（`system-prompt.js` 的 `addRule`），平台不需要的在这里删。
 *
 * `Be concise in your responses`（2026-12-11 用户要求）：详尽程度归平台「Reply Style」与本领域
 * 自己的规矩，不再由 pi 的通用一句代管——同一件事两处说，翻到矛盾时模型只会挑更短的那个。
 */
export const STRIPPED_RULES = ["Be concise in your responses"] as const;

/**
 * 平台改写 pi 写死的规则行：删掉原句，在**原位置**换成一句条件式的。
 *
 * `Show file paths clearly when working with files`（2026-12-11 用户要求）：pi 对每个 Agent 无条件要求
 * 「给文件路径」，这是编码助手的习惯。换成条件式后，开发类 Agent 照旧给路径（验证、交付要靠它），
 * 讲故事、写评审的 Agent 不再被要求往散文里塞路径。
 */
export const RULE_REWRITES: ReadonlyArray<{ from: string; to: string }> = [
  {
    from: "Show file paths clearly when working with files",
    to: "When file paths help verification or delivery, make them clear; keep them out of prose unless asked.",
  },
];

/**
 * 只动 `<rules>` 段里的整行条目，别处的同文不动；删空了就把整段去掉。
 *
 * `rules` 里的整行删掉，`rewrites` 里的整行就地换成新句子（不新增行，位置与权重都不变）。
 */
export function rewritePromptRules(
  text: string,
  rules: readonly string[] = STRIPPED_RULES,
  rewrites: ReadonlyArray<{ from: string; to: string }> = RULE_REWRITES,
): string {
  const block = /<rules>\n([\s\S]*?)\n<\/rules>/;
  const match = block.exec(text);
  if (!match) return text;
  const drop = new Set(rules.map((rule) => `- ${rule}`));
  const swap = new Map(rewrites.map((item) => [`- ${item.from}`, `- ${item.to}`]));
  const original = match[1].split("\n");
  const kept = original.map((line) => swap.get(line.trim()) ?? line.trim()).filter((line) => !drop.has(line));
  if (kept.join("\n") === original.map((line) => line.trim()).join("\n")) return text;
  return kept.length ? text.replace(block, `<rules>\n${kept.join("\n")}\n</rules>`) : text.replace(new RegExp(`\\n*${block.source}\\n*`), "\n\n").replace(/\n{3,}/g, "\n\n");
}

/**
 * 把 `<addendum>`（Agent 身份，即 agent.md）提到系统提示最前、`<tools>` / `<rules>` 之前。
 *
 * 为什么（2026-12-11 用户要求）：它原本排在 3.2K 字符的「你是编码环境 / 这些是工具 / 这些是工具用法」
 * 之后——编码框架占着权重最高的位置，身份被埋在中间。宿主首句也删掉之后（见 {@link PLATFORM_PREAMBLE}），
 * 第一段是平台通用原则、第二段就是领域身份，工具说明退成后面的事实。
 *
 * 只搬位置，一个字不改；没有 `<addendum>` 段（自造提示）就原样返回。
 */
export function hoistAddendum(text: string): string {
  // 开头必须是行首的 `<addendum>\n`：旧首句正文里也提到 `<addendum>` 这个词，不钉行尾换行会把整段吞进去。
  const block = /\n*<addendum>\n[\s\S]*?\n<\/addendum>\n*/;
  const match = block.exec(text);
  if (!match) return text;
  const addendum = match[0].trim();
  const rest = (text.slice(0, match.index) + text.slice(match.index + match[0].length)).replace(/\n{3,}/g, "\n\n").trimEnd();
  const at = Math.min(headOffset(rest), rest.length);
  const head = rest.slice(0, at);
  const tail = rest.slice(at).replace(/^\s+/, "");
  return `${head}${head ? "\n\n" : ""}${addendum}${tail ? `\n\n${tail}` : ""}`;
}

/**
 * 把平台通用原则（{@link PLATFORM_PRINCIPLES}）插在整段最前、`<addendum>` **之前**。
 *
 * 用户要求的位置是「放进通用系统提示词，放到 agent.md 前面」（2026-12-11）：先立全局规矩，
 * 再给领域身份。插在 `<addendum>` 后面会让领域契约反过来盖掉通用纪律。
 *
 * 已经在场就不重复插（钩子可能对同一个会话多次触发）。
 */
export function injectPrinciples(text: string, principles: string = PLATFORM_PRINCIPLES): string {
  if (text.includes("<principles>")) return text;
  const at = Math.min(headOffset(text), text.length);
  const head = text.slice(0, at);
  const tail = text.slice(at).replace(/^\s+/, "");
  return `${head}${head ? "\n\n" : ""}<principles>\n${principles}\n</principles>${tail ? `\n\n${tail}` : ""}`;
}

/** 挂到 pi 会话上的那个扩展（`pi-sdk.ts` 的两个 `extensionFactories` 各用一次：主线与子会话）。 */
export function createHostPreambleExtension(options: { enabled?: boolean } = {}): ExtensionFactory {
  const enabled = options.enabled ?? resolvePreambleRewriteEnabled();
  return (pi: ExtensionAPI): void => {
    pi.on("before_agent_start", (event: BeforeAgentStartEvent): BeforeAgentStartEventResult | undefined => {
      // 首句改写与段删除必须同一个处理器：pi 的多个 handler 各返回一份 systemPrompt，
      // 后注册的拿到的是原始文本，分成两个扩展会互相覆盖。
      const swapped = enabled ? swapHostPreamble(event.systemPrompt) : null;
      const base = swapped ?? event.systemPrompt;
      const text = injectPrinciples(hoistAddendum(stripPromptSections(rewritePromptRules(base))));
      return swapped === null && text === base ? undefined : { systemPrompt: text };
    });
  };
}
