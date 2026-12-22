import { toolsForPreset } from "./tool-catalog.js";
import type { PermissionPreset } from "./types.js";

/**
 * Session permission presets in escalation order: each grants strictly more than the one before,
 * which is what lets a caller be held to a ceiling rather than merely compared for equality.
 */
export const PERMISSION_PRESETS: readonly PermissionPreset[] = ["read-only", "workspace-write", "danger-full-access"];

/**
 * The preset a Session gets when nobody chose one.
 *
 * `danger-full-access`, because a Session exists to do work: it must reach files and run commands
 * outside its own workspace. A `workspace-write` default reads as "safely confined" but is not — for
 * runtimes without a path sandbox it *is* full access, and for those with one it silently blocks the
 * Agent from the project it was pointed at. The UI offers a deliberate `read-only` for the cases that
 * actually want containment.
 */
export const DEFAULT_PERMISSION_PRESET: PermissionPreset = "danger-full-access";

export function isPermissionPreset(value: unknown): value is PermissionPreset {
  return typeof value === "string" && (PERMISSION_PRESETS as readonly string[]).includes(value);
}

/**
 * `requested`, unless it asks for more access than `ceiling` — then `ceiling`.
 *
 * A caller may narrow a Session but never widen it. The request arrives over the same
 * unauthenticated loopback API the Agent can reach from its own shell, so honouring a raise would
 * hand an Agent a way to give a new Session more access than the one it is already running in.
 */
export function clampPermissionPreset(requested: PermissionPreset, ceiling: PermissionPreset): PermissionPreset {
  return PERMISSION_PRESETS.indexOf(requested) <= PERMISSION_PRESETS.indexOf(ceiling) ? requested : ceiling;
}

/**
 * The active built-in tool set a Pi SDK session starts with, for a Session permission preset.
 *
 * Pi SDK has no path sandbox: its only lever is WHICH built-in tools are active. The SDK default is
 * `read, bash, edit, write`, so `read-only` is expressed by dropping the three mutating tools and
 * keeping the search tools — which a read-only session needs precisely because it cannot shell out.
 *
 * `workspace-write` 与 `danger-full-access` 在这里映射成同一张名单：区分「约束在工作区」与「不受限」
 * 需要 shell 沙箱，而 Pi SDK 不提供，所以两者都不动默认集。
 *
 * 名单由 SDK 默认集（`read/bash/edit/write`）、`codemode`、与平台自有工具（见 `tool-catalog.ts`）
 * 三部分组成，**不返回 `undefined`**——一旦返回具体名单，pi 就不再用「默认集 + 扩展自动注入」，
 * 漏列一个等于静默关掉一个工具。
 *
 * MCP tools (`mcp__<server>__<tool>`) reach a server through codemode or tool_search, neither of
 * which is in the read-only list: an MCP server is an outside process the platform cannot bound, so
 * read-only keeps it unreachable rather than trusting the server's own claims to be read-only.
 *
 * `options.powershell` 是"这台机器没有 bash"时的退路（见 `PiShellFacts`）：追加 pi 的 Windows 专属
 * `powershell` 工具，并把 `bash` 从默认集里摘掉。
 *
 * 为什么要摘掉 bash，而不是留着当装饰：没有 bash 的机器上，`bash` 工具每次调用都必然抛
 * `No bash shell found`，而模型看见 `bash` 就会先用它——于是每次会话都先白撞一次墙，用户看到的就是
 * "不能执行 shell"。摘掉之后系统提示里只剩 PowerShell 这一条命令通道，模型不会再选错。
 *
 * 一个 `read-only` 会话永远不给它：PowerShell 写盘，正是那个 preset 禁止的事。
 */
export function piToolsForPreset(preset: PermissionPreset | undefined, options: { powershell?: boolean } = {}): string[] | undefined {
  // 名单与三张表（可激活 / 只读 / 不进池）都在 `tool-catalog.ts`：那曾是本文件与 `tool-pool.ts` 各写一份、
  // 漏列即静默生效的地方。这里只做转发，保持既有调用方不变。
  return toolsForPreset(preset, options);
}
