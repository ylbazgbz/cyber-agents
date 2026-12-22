import type { ExtensionAPI, MessageEndEventResult } from "@earendil-works/pi-coding-agent";

/**
 * 模型把工具参数 JSON 写出了语法错（多一个右括号、尾部多一段、尾逗号）时，**在它进参数校验之前修好**，
 * 别让整次调用作废。
 *
 * ## 为什么要这一层
 *
 * 2026-12-09 实盘：`parallel_probe` 一次四条探针，模型给出的参数文本结尾是 `…"maxItems": 4}}`——
 * 对象已经完整闭合，后面多了一个 `}`。pi 的解析（`pi-ai/dist/utils/json-parse.js` 的
 * `parseToolCallArguments`）只修控制字符与非法转义，多出来的字符一律判失败：这一次调用的
 * `arguments` 变成 `{}`，只回一条 `Invalid arguments for tool "…": Unexpected non-whitespace
 * character after JSON at position 1459`，再把整段参数原文回贴给模型。代价是一次白跑的模型往返
 * （上下文按全量重发），而**模型想做的事其实一字不差地就在那段文本里**。
 *
 * 这类错不是「参数内容错」，而是「同一份内容的包裹多了一点东西」：把它剥掉就等价于模型本来想发的
 * 调用。所以修法只有一条边界——**只做无损修剪，绝不补内容**：
 *
 * - 允许：对象已完整闭合，后面还有多余字符 → 只取闭合好的那一段。
 * - 允许：`,` 直接跟 `}`/`]` 的尾逗号 → 去掉逗号。
 * - 允许（2026-12-19 审计后新增）：字符串都已闭合、只是末尾少写了右括号 → 只补右括号
 *   （`closeUnclosedBrackets`，不改任何字符）。实盘 16/18 次 `parallel_probe` Invalid arguments
 *   都是这一种，如 `…"label": "logs\"}]"}` 少了末尾的 `]}`（字符串吞掉一个括号后模型自己漏了）。
 * - **不**允许：字符串没闭合、括号错配 / 多余右括号、文本中间缺失内容。这种「补」等于替模型编参数，
 *   编错比失败更贵 —— 原样报错，让模型重发（pi 对截断另有一条专门的提示，见
 *   `failToolCallsFromTruncatedMessage`）。
 *
 * ## 挂在哪个事件上
 *
 * `message_end`：此刻助手消息刚定稿、工具还没跑。pi 的 `_replaceMessageInPlace` 是**原地改同一个
 * 消息对象**（`agent-session` 里 `delete` 全部键再 `assign`），而回合主循环随后就是
 * `message.content.filter(c => c.type === "toolCall")` 拿参数去 `prepareToolCall` 校验，所以这里替换
 * 掉的内容就是真正要执行的内容。
 *
 * 走 `message_end` 而不是 `tool_call`：解析失败时 `prepareToolCall` 在 `validateToolArguments` 那一步
 * 就抛错了（`argumentsError` 非空即抛），`tool_call` 处理器根本还没轮到；`prepareArguments` 也救不了
 * ——它只拿到已解析的 `{}`，清不掉 `argumentsError`。
 */

/** pi 把原始参数文本挂在这句提示后面（见 `parseToolCallArguments`）。 */
const RECEIVED_ARGS_MARKER = "Received arguments:\n";

/** 从 `argumentsError` 里取出模型原样发出的参数文本。 */
export function argumentsTextFromError(error: string): string | undefined {
  const at = error.indexOf(RECEIVED_ARGS_MARKER);
  if (at < 0) return undefined;
  const text = error.slice(at + RECEIVED_ARGS_MARKER.length);
  return text.trim() === "" ? undefined : text;
}

/**
 * 第一个「括号配平」的结束位置（含该字符）。字符串里的 `{}[]`、转义引号都不算数。
 * 从头就没开过括号，或先出现了多余的右括号，都返回 `undefined`。
 */
export function firstBalancedEnd(text: string): number | undefined {
  let depth = 0;
  let inString = false;
  let escaped = false;
  let opened = false;
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index]!;
    if (inString) {
      if (escaped) escaped = false;
      else if (char === "\\") escaped = true;
      else if (char === '"') inString = false;
      continue;
    }
    if (char === '"') inString = true;
    else if (char === "{" || char === "[") {
      depth += 1;
      opened = true;
    } else if (char === "}" || char === "]") {
      depth -= 1;
      if (depth < 0) return undefined;
      if (depth === 0 && opened) return index;
    }
  }
  return undefined;
}

/** 去掉字符串外的尾逗号（`,` 与后面的 `}`/`]` 之间只隔空白）。 */
export function stripTrailingCommas(text: string): string {
  let out = "";
  let inString = false;
  let escaped = false;
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index]!;
    if (inString) {
      out += char;
      if (escaped) escaped = false;
      else if (char === "\\") escaped = true;
      else if (char === '"') inString = false;
      continue;
    }
    if (char === '"') {
      inString = true;
      out += char;
      continue;
    }
    if (char === ",") {
      let next = index + 1;
      while (next < text.length && /\s/.test(text[next]!)) next += 1;
      const follower = text[next];
      if (follower === "}" || follower === "]") continue;
    }
    out += char;
  }
  return out;
}

/**
 * 括号没闭合时的「结构补全」：返回补上缺失右括号后的文本；不该补时返回 `undefined`。
 *
 * 只补成对的右括号，**不改任何既有字符**。三类情况放弃：
 * - 字符串没闭合（inString）→ 不知道该在哪停；
 * - 出现多余右括号或括号类型错配 → 结构本身坏了；
 * - 已经闭合（stack 为空）→ 不归这里管。
 */
export function closeUnclosedBrackets(text: string): string | undefined {
  const stack: string[] = [];
  let inString = false;
  let escaped = false;
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index]!;
    if (inString) {
      if (escaped) escaped = false;
      else if (char === "\\") escaped = true;
      else if (char === '"') inString = false;
      continue;
    }
    if (char === '"') inString = true;
    else if (char === "{" || char === "[") stack.push(char === "{" ? "}" : "]");
    else if (char === "}" || char === "]") {
      if (stack.pop() !== char) return undefined;
    }
  }
  if (inString || stack.length === 0) return undefined;
  return `${text}${stack.reverse().join("")}`;
}

function parseJsonObject(text: string): Record<string, unknown> | undefined {
  try {
    const value: unknown = JSON.parse(text);
    if (typeof value === "object" && value !== null && !Array.isArray(value)) {
      return value as Record<string, unknown>;
    }
  } catch {
    /* 交给调用方的下一个候选 */
  }
  return undefined;
}

/**
 * 把一段（可能被多包了一层括号的）参数文本尽力还原成对象。**修不好就 `undefined`**，不做补全。
 */
export function repairArgumentsText(text: string): Record<string, unknown> | undefined {
  const candidates = [text];
  const end = firstBalancedEnd(text);
  if (end !== undefined && end < text.trimEnd().length - 1) {
    candidates.push(text.slice(0, end + 1));
  }
  for (const candidate of candidates) {
    const direct = parseJsonObject(candidate);
    if (direct) return direct;
    const trimmed = stripTrailingCommas(candidate);
    if (trimmed !== candidate) {
      const parsed = parseJsonObject(trimmed);
      if (parsed) return parsed;
    }
  }
  const closed = closeUnclosedBrackets(text);
  if (closed !== undefined) {
    const parsed = parseJsonObject(closed);
    if (parsed) return parsed;
    const trimmedClosed = stripTrailingCommas(closed);
    if (trimmedClosed !== closed) {
      const parsedTrimmed = parseJsonObject(trimmedClosed);
      if (parsedTrimmed) return parsedTrimmed;
    }
  }
  return undefined;
}

interface ToolCallLike {
  type?: unknown;
  argumentsError?: unknown;
}

/**
 * 修一条助手消息里所有参数解析失败的 toolCall。返回替换用的消息；没有可修的东西时返回 `undefined`
 * （不改动，省得白白让 pi 做一次原地替换）。
 */
export function repairToolCallArgumentsInMessage(message: unknown): MessageEndEventResult["message"] | undefined {
  if (typeof message !== "object" || message === null) return undefined;
  const record = message as { role?: unknown; content?: unknown };
  if (record.role !== "assistant" || !Array.isArray(record.content)) return undefined;

  let changed = false;
  const content = record.content.map((block: unknown) => {
    const call = block as ToolCallLike | null;
    if (typeof call !== "object" || call === null || call.type !== "toolCall") return block;
    if (typeof call.argumentsError !== "string") return block;
    const text = argumentsTextFromError(call.argumentsError);
    if (text === undefined) return block;
    const repaired = repairArgumentsText(text);
    if (!repaired) return block;
    changed = true;
    const { argumentsError: _dropped, ...rest } = call as ToolCallLike & Record<string, unknown>;
    return { ...rest, arguments: repaired };
  });
  if (!changed) return undefined;
  return { ...(message as Record<string, unknown>), content } as MessageEndEventResult["message"];
}

/** 主线与子会话共用的扩展（见 `pi-sdk.ts` 的 `platformGuards`）。 */
export function createToolArgsRepairExtension(): (pi: ExtensionAPI) => void {
  return (pi: ExtensionAPI): void => {
    pi.on("message_end", (event): MessageEndEventResult | undefined => {
      const repaired = repairToolCallArgumentsInMessage(event.message);
      return repaired ? { message: repaired } : undefined;
    });
  };
}
