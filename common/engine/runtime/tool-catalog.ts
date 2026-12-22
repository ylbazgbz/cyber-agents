/**
 * 工具名单的**唯一来源**：谁能被激活、谁只读、谁不进并发池。
 *
 * 起因（2026-12-07）：这些名单原本各写各的——`permissions.ts` 有一份白名单，`tool-pool.ts` 有一份只读
 * 泳道。两份名单不是同一个集合，但**任何一份漏列都会静默生效**：漏在 allowlist 里，工具就被关掉
 * （模型根本看不到它）；漏在只读泳道里，只读工具就去挤写操作的槽位（每轮开头的扇出被写操作堵住）。
 * 两次真实的坑都出在这里：`["+codemode"]` 把 read/bash/edit/write 全弄丢、`subagent` 被新名单挤掉；
 * 而 `tool_search` 至今在只读泳道里、却不在 allowlist 里，等于一个永远 inactive 的名字。
 * 第三次（2026-12-13）：allowlist 里写 MCP **服务器裸名** `"webcli"`——pi 按真实工具名
 * （`mcp__<server>__<tool>`）或 `*` 模式匹配，裸名匹配不到任何东西，`web_search`（direct 曝光）
 * 被静默关掉，直到用户问「为什么没有 web_search」才查出来。MCP 条目必须写模式（见 PLATFORM_TOOLS）。
 *
 * 现在三张名单都从这里导出，消费方只做派生，不再写字面数组。
 */

import type { PermissionPreset } from "./types.js";

/** Pi SDK 的默认工具集（`settings-manager.js` 的 `DEFAULT_TOOL_NAMES`）。 */
export const SDK_BASE_TOOLS = ["read", "bash", "edit", "write"] as const;

/**
 * 平台自己注册在扩展链上的工具：不属于 SDK 默认集，必须在 allowlist 里显式列出。
 *
 * MCP 服务器（webcli）的工具注册名是 `mcp__<server>__<tool>`，allowlist 条目写裸名 `"webcli"` 匹配不到
 * 任何东西、会把它 direct 曝光的工具静默关掉（2026-12-13 实坑）。必须写模式；且 pi 的规则是「名单里
 * 一旦出现 `mcp__` 开头的条目，就切换成严格过滤 MCP」——所以要用覆盖全命名空间的 `"mcp__*"`，
 * 而不是只盖一家服务器的窄模式，否则其他 MCP server 的工具会被整条踢出注册表。
 */
export const PLATFORM_TOOLS = ["parallel_probe", "mcp__*", "subagent", "update_plan"] as const;

/**
 * 只读工具：不写盘、不改仓库，走独立的读泳道（不占写操作的名额）。
 *
 * 按**工具名**判而不是按参数判：`bash` 既能读又能写，仍归写泳道——宁可保守，不靠命令文本猜意图。
 * `tool_search` 列在这里是因为它只检索工具定义；它当前未激活（不在 allowlist 里），但名单要如实描述
 * 它的语义，激活那天不必再改这一处。
 *
 * MCP 工具进不了这张表：消费方（`tool-pool.ts`）做的是精确名 `Set.has()`，`mcp__*` 这类模式写进来
 * 无效。要让 webcli 的搜索类工具走读泳道，得先让 tool-pool 支持模式匹配——那是另一件事。
 */
export const READ_ONLY_TOOL_NAMES = ["read", "grep", "find", "ls", "parallel_probe", "tool_search"] as const;

/**
 * 不进并发池的工具：它们自己会再调工具，包进池会与自己的子调用抢同一个槽位，深嵌套时自锁。
 */
export const TOOL_POOL_EXEMPT_NAMES = ["codemode", "tool_search"] as const;

/**
 * `read-only` 会话的工具集：去掉三个写工具，保留搜索类（它不能开 shell，正需要这些）。
 * 不含 `codemode` 与 MCP：两者都能间接拉起到任意工具，等于绕过这个 preset。
 */
export const READ_ONLY_PRESET_TOOLS = [
  "parallel_probe",
  "read",
  "grep",
  "find",
  "ls",
] as const;

export const READ_ONLY_TOOLS: ReadonlySet<string> = new Set(READ_ONLY_TOOL_NAMES);
export const TOOL_POOL_EXEMPT: ReadonlySet<string> = new Set(TOOL_POOL_EXEMPT_NAMES);

/**
 * 一个会话该激活哪些工具。
 *
 * **不返回 `undefined`**：一旦返回具体名单，pi 就不再用「默认集 + 扩展自动注入」，漏列一个等于静默
 * 关掉一个工具。所以这里写全，并且加了测试钉住「名单与目录一致」。
 *
 * `options.powershell` 是"这台机器没有 bash"时的退路（见 `PiShellFacts`）：追加 pi 的 Windows 专属
 * `powershell`，并把 `bash` 摘掉。没有 bash 的机器上 `bash` 每次调用都必然抛 `No bash shell found`，
 * 而模型看见 `bash` 就会先用它——摘掉之后只剩 PowerShell 这一条命令通道，模型不会再选错。
 *
 * `codemode`：模型写一段 JS 把多个工具调用并到一轮里，只有脚本输出回到模型。它是 pi 的内置扩展、
 * 已挂在扩展链上但**默认 inactive**。为什么写全名单而不是 `["+codemode"]`：`resolveDefaultTools`
 * 对「全是修饰符」的列表从空数组开始，一个 `+codemode` 会把基础工具全弄丢。代价是模型从此能自己拼
 * 命令行。
 *
 * （2026-12-08 前这里写着「必须与 `destructive-command-guard` 一起上」——那个闸门已被用户要求撤掉，
 * 现在工具层不再拦删除命令；危险命令的识别仍保留在 `destructiveCommandReason` 纯函数里备用。）
 */
export function toolsForPreset(preset: PermissionPreset | undefined, options: { powershell?: boolean } = {}): string[] {
  if (preset === "read-only") return [...READ_ONLY_PRESET_TOOLS];
  const shell = options.powershell ? "powershell" : "bash";
  return ["parallel_probe", "read", shell, "edit", "write", "codemode", ...PLATFORM_TOOLS.filter((name) => name !== "parallel_probe")];
}
