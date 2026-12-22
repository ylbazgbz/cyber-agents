import type { RuntimeMeter } from "../runtime/types.js";

/**
 * 每轮附在任务正文之后的**一行用量状态**：上下文占用、累计 token、花费、已跑多久。
 *
 * 为什么要有这一行（而不是让平台按固定阈值替模型压缩）：模型看不见自己消耗了多少时，判断「这段输出
 * 还留不留、这份文件要不要再整读一遍」只能凭感觉，于是两种浪费同时发生——该省的地方照旧整读，
 * 该停的地方一直磨到被拦。Freehand（arXiv 2612.02442）的对照很硬：同一类长任务，给了计量的一方
 * 42 次调用、$2.47 收尾，看不到计量的那一方 403 次调用、$71.45。
 *
 * 三条硬约束：
 * 1. **只报事实，不写劝告**。这里出现的每个数字运行时都真算得出来；「该压缩了」这类判断留给模型——
 *    一句固定阈值式的劝告，等于又把平台预设塞回它眼前。
 * 2. **一项都没有时返回 `null`**，调用方就不发这一段：宁可少一行，也不要发一行全 0 的假数据。
 * 3. **数字要能被一眼读完**：`1.16M` 不是 `1160000`，`42%` 不是 `0.42`——这一行每轮都在上下文里。
 */
export interface MeterLineInput {
  meter: RuntimeMeter;
  /** 本会话从创建到现在过了多久（毫秒）。不给就省略「已跑」。 */
  elapsedMs?: number;
}

/** 短于这个时长算出来的速率是噪声（首块与落账落在同一瞬间）。 */
export const MIN_MEASURED_MS = 250;

/**
 * 流式估算速率的滑动窗口。
 *
 * 为什么需要估算：多数提供方（实测 CommandCode / Strata-Qwen4 一类）只在消息落账时给 usage，
 * 流式途中一个 token 数都没有。没有数就没法在生成过程中显示速度，用户只能盯着一段不动的文字
 * 猜「是不是卡了」。估算只用于**流式途中**；消息一落账就用真实 usage 覆盖。
 */
export const STREAM_WINDOW_MS = 2500;
/** 窗口内至少要有一小段时间的增量，否则除以毫秒级的跨度会得到几千 tok/s 的假峰值。 */
export const STREAM_MIN_SPAN_MS = 600;

/**
 * 字符 ↔ token 的比例：用本机 6309 条真实 assistant 消息（output ≥ 30 token）拟合。
 *
 * 正文/思考与工具调用要分开：工具参数是 JSON，缩进、引号、键名都会被切开，同样字符数占的 token
 * 明显更多（2.4 vs 3.0 字符/token）。合在一起估，工具密集的消息会被低估三成。
 * 实测中位绝对误差 12.9%、中位偏差 -1.2%；不再做逐条自校准——消息类型在会话内来回切换，
 * 用上一条的真值去校准下一条反而把误差放大（实测 p90 从 +0.21 涨到 +0.74）。
 */
export const TEXT_ASCII_CHARS_PER_TOKEN = 3.0;
export const TEXT_WIDE_CHARS_PER_TOKEN = 1.25;
export const TOOL_ASCII_CHARS_PER_TOKEN = 2.4;
export const TOOL_WIDE_CHARS_PER_TOKEN = 1.4;

/** 一段文本按「窄字符 / 宽字符」分开计数：中英混排下同一个字符代表的 token 差几倍，混在一起估必错。 */
export interface CharTally {
  ascii: number;
  wide: number;
}

export function countChars(text: string): CharTally {
  let ascii = 0;
  let wide = 0;
  for (const char of text) {
    const code = char.codePointAt(0) ?? 0;
    if (code < 0x80) ascii += 1;
    else wide += 1;
  }
  return { ascii, wide };
}

export function addTally(total: CharTally, next: CharTally): CharTally {
  return { ascii: total.ascii + next.ascii, wide: total.wide + next.wide };
}

/** 一条消息的估算：正文/思考与工具参数分开加权（比例见上面四个常量）。 */
export function estimateStreamTokens(text: CharTally, tool: CharTally): number {
  return text.ascii / TEXT_ASCII_CHARS_PER_TOKEN + text.wide / TEXT_WIDE_CHARS_PER_TOKEN
    + tool.ascii / TOOL_ASCII_CHARS_PER_TOKEN + tool.wide / TOOL_WIDE_CHARS_PER_TOKEN;
}

/** 图片的固定 token 占位：没有图像 tokenizer，与 pi 的 4800 字符估算同一档（4800 / 4）。 */
const ESTIMATED_IMAGE_TOKENS = 1_200;

const EMPTY_TALLY: CharTally = { ascii: 0, wide: 0 };

function textOfContent(content: unknown): { tally: CharTally; images: number } {
  if (typeof content === "string") return { tally: countChars(content), images: 0 };
  if (!Array.isArray(content)) return { tally: EMPTY_TALLY, images: 0 };
  let tally = EMPTY_TALLY;
  let images = 0;
  for (const block of content) {
    if (!block || typeof block !== "object") continue;
    const item = block as { type?: unknown; text?: unknown };
    if (item.type === "text" && typeof item.text === "string") tally = addTally(tally, countChars(item.text));
    else if (item.type === "image") images += 1;
  }
  return { tally, images };
}

/**
 * 一条上下文消息的 token 估算（上下文统计用）：正文/思考按正文比例、工具调用参数按 JSON 比例、
 * 图片按固定占位。形状对齐 pi 的会话消息（system 带 `sections`/`toolsAdded`，assistant 的 content
 * 是 text/thinking/toolCall 块数组）；认不出的形状按 0 计，绝不抛错。
 */
export function estimateMessageTokens(message: unknown): number {
  if (!message || typeof message !== "object") return 0;
  const msg = message as Record<string, unknown>;
  const role = msg.role;
  if (role === "system") {
    const { tally, images } = textOfContent(msg.content);
    let text = tally;
    if (msg.sections && typeof msg.sections === "object") {
      for (const value of Object.values(msg.sections as Record<string, unknown>)) if (typeof value === "string") text = addTally(text, countChars(value));
    }
    const tool = msg.toolsAdded === undefined ? EMPTY_TALLY : countChars(JSON.stringify(msg.toolsAdded));
    return Math.round(estimateStreamTokens(text, tool) + images * ESTIMATED_IMAGE_TOKENS);
  }
  if (role === "assistant") {
    let text = EMPTY_TALLY;
    let tool = EMPTY_TALLY;
    if (Array.isArray(msg.content)) {
      for (const block of msg.content) {
        if (!block || typeof block !== "object") continue;
        const item = block as { type?: unknown; text?: unknown; thinking?: unknown; name?: unknown; arguments?: unknown };
        if (item.type === "text" && typeof item.text === "string") text = addTally(text, countChars(item.text));
        else if (item.type === "thinking" && typeof item.thinking === "string") text = addTally(text, countChars(item.thinking));
        else if (item.type === "toolCall") {
          const name = typeof item.name === "string" ? item.name : "";
          tool = addTally(tool, countChars(`${name}${JSON.stringify(item.arguments ?? {})}`));
        }
      }
    } else if (typeof msg.content === "string") text = countChars(msg.content);
    return Math.round(estimateStreamTokens(text, tool));
  }
  if (role === "bashExecution") {
    const command = typeof msg.command === "string" ? msg.command : "";
    const output = typeof msg.output === "string" ? msg.output : "";
    return Math.round(estimateStreamTokens(countChars(`${command}${output}`), EMPTY_TALLY));
  }
  if (role === "branchSummary" || role === "compactionSummary") {
    const summary = typeof msg.summary === "string" ? msg.summary : "";
    return Math.round(estimateStreamTokens(countChars(summary), EMPTY_TALLY));
  }
  const { tally, images } = textOfContent(msg.content);
  return Math.round(estimateStreamTokens(tally, EMPTY_TALLY) + images * ESTIMATED_IMAGE_TOKENS);
}

export interface ContextEstimate {
  tokens: number;
  /** true = 以上一次回复的真实 usage 为基准（只有尾部新增是估算）；false = 全部按字符估算。 */
  measured: boolean;
}

function usageTotal(usage: unknown): number {
  if (!usage || typeof usage !== "object") return 0;
  const u = usage as { totalTokens?: unknown; input?: unknown; output?: unknown; cacheRead?: unknown; cacheWrite?: unknown };
  const num = (value: unknown): number => (typeof value === "number" && Number.isFinite(value) ? value : 0);
  const total = num(u.totalTokens);
  if (total > 0) return total;
  return num(u.input) + num(u.output) + num(u.cacheRead) + num(u.cacheWrite);
}

/**
 * 上下文长度：**真正会发送给 LLM 的内容**有多少 token。
 *
 * 以上一次真实请求的 usage（prompt + 输出，即下一次请求的上下文）为基准，其后新增的消息用平台
 * 拟合的窄/宽字符比例估算——pi 自己的 `contextUsage` 尾部一律 chars/4，中文会低估 2–3 倍。
 * 压缩之后（最后一条 compactionSummary 之前）的 usage 量的是压缩前的上下文，不能再当基准；
 * 一条真实 usage 都没有（首轮、刚压缩完）时退回逐条消息估算。
 */
export function estimateContextTokens(messages: readonly unknown[]): ContextEstimate {
  let boundary = -1;
  for (let index = 0; index < messages.length; index += 1) {
    if ((messages[index] as { role?: unknown } | undefined)?.role === "compactionSummary") boundary = index;
  }
  for (let index = messages.length - 1; index > boundary; index -= 1) {
    const message = messages[index] as { role?: unknown; stopReason?: unknown; usage?: unknown } | undefined;
    if (message?.role !== "assistant" || message.stopReason === "aborted" || message.stopReason === "error") continue;
    const base = usageTotal(message.usage);
    if (base <= 0) continue;
    let tokens = base;
    for (let after = index + 1; after < messages.length; after += 1) tokens += estimateMessageTokens(messages[after]);
    return { tokens: Math.max(0, Math.round(tokens)), measured: true };
  }
  // 没有可用 usage：当前 system 消息（最后一条）算一次，其余逐条估算——与 pi 的兜底同一口径。
  let currentSystem: unknown;
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    if ((messages[index] as { role?: unknown } | undefined)?.role === "system") { currentSystem = messages[index]; break; }
  }
  let tokens = currentSystem === undefined ? 0 : estimateMessageTokens(currentSystem);
  for (const message of messages) {
    if ((message as { role?: unknown } | undefined)?.role === "system") continue;
    tokens += estimateMessageTokens(message);
  }
  return { tokens: Math.max(0, Math.round(tokens)), measured: false };
}

/** 流式采样点：`tokens` = 到 `at` 为止这条消息已产出的 token（优先真 usage，没有就是估算）。 */
export interface SpeedSample {
  at: number;
  tokens: number;
}

/** 采样数组中留下的最长历史（毫秒）：窗口 2.5s 之外再留一点给左边界就够了。 */
export const SAMPLE_RETAIN_MS = 8000;

/**
 * 流式瞬时速率：**最近窗口内的增量 ÷ 窗口跨度**，而不是「总量 ÷ 总时长」。
 *
 * 总量平均在生成过程中反应迟钝（模型猛吐时数字被前段停顿摊平），而停滞时又不会归零。
 * 右边界固定在 `now`（累计量在停滞时不变），所以：模型停下来 → 窗口内增量为 0 → 返回 0。
 * 窗口内样本太少（刚出第一个字）→ `undefined`，宁可不显示也不报一个除以毫秒的峰值。
 */
export function streamSpeed(samples: readonly SpeedSample[], now: number, windowMs = STREAM_WINDOW_MS, minSpanMs = STREAM_MIN_SPAN_MS): number | undefined {
  if (samples.length < 2) return undefined;
  const last = samples[samples.length - 1]!;
  // 右边界取 now：停滞时最后一条样本已经落在窗口之外，增量自然归零。
  if (now - last.at > windowMs) return 0;
  let left = last;
  for (let index = samples.length - 1; index >= 0; index -= 1) {
    const sample = samples[index]!;
    if (now - sample.at > windowMs) {
      left = sample;
      break;
    }
    left = sample;
  }
  const span = last.at - left.at;
  if (span < minSpanMs) return undefined;
  const delta = last.tokens - left.tokens;
  if (delta <= 0) return 0;
  return delta / (span / 1000);
}

/**
 * 一条回复的速率：**真实产出的 token ÷ 真实生成时长**（首个内容块 → 这条消息落账）。
 *
 * 只报测量值，不报估算值：服务商流式途中不给 usage 时，token 数根本不知道，按字符比例估出来的
 * 数字会随中英文混排错上几倍，而用户正是拿它判断“模型卡了没有”。宁可没有数字。
 *
 * 算不出的情形返回 `undefined`（不是 0）：没产出（纯工具轮、被立即停掉）、没时长（首块没看到）。
 * 时长短于 {@link MIN_MEASURED_MS} 时**按门槛时长计**——报出来的是下界（25 token 计成 100 tok/s），
 * 既不会除出 25000 的假峰值，也不会让读数凭空消失（用户要求 tok/s 一直显示）。
 */
export function messageSpeed(input: { output?: number; elapsedMs?: number }): { tokensPerSecond: number; elapsedMs: number } | undefined {
  const { output, elapsedMs } = input;
  if (output === undefined || elapsedMs === undefined) return undefined;
  if (output <= 0) return undefined;
  const span = Math.max(elapsedMs, MIN_MEASURED_MS);
  return { tokensPerSecond: output / (span / 1000), elapsedMs: span };
}

/** `84k` / `1.16M`：按量级给精度（百万级保留两位小数，否则 1.16M 会被舍成 1.2M——差异在模型眼里等于免费）。 */
function compactNumber(value: number): string {
  if (!Number.isFinite(value) || value <= 0) return "0";
  if (value >= 1_000_000) {
    const scaled = value / 1_000_000;
    return `${decimals(scaled, scaled < 10 ? 2 : scaled < 100 ? 1 : 0)}M`;
  }
  if (value >= 1_000) {
    const scaled = value / 1_000;
    return `${decimals(scaled, scaled < 100 ? 1 : 0)}k`;
  }
  return String(Math.round(value));
}

function decimals(value: number, places: number): string {
  return places === 0 ? String(Math.round(value)) : value.toFixed(places).replace(/\.?0+$/, "");
}

/** `12 分` / `2 小时 5 分`：超过一小时给小时+分，不报秒（秒级精度对判断没用）。 */
function compactDuration(elapsedMs: number): string | null {
  if (!Number.isFinite(elapsedMs) || elapsedMs <= 0) return null;
  const minutes = Math.max(1, Math.round(elapsedMs / 60_000));
  if (minutes < 60) return `${minutes} 分`;
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return rest ? `${hours} 小时 ${rest} 分` : `${hours} 小时`;
}

/**
 * 拼这一行；没有可报的数字时返回 `null`。
 *
 * 形状：`[用量] 上下文 84k/200k（42%）· 累计 in 1.16M（缓存 0.9M）out 12k · $2.66 · 已跑 31 分`
 */
export function formatUsageMeter(input: MeterLineInput): string | null {
  const { meter, elapsedMs } = input;
  const parts: string[] = [];
  const context = meter.context;
  if (context && context.tokens > 0) {
    const window = context.contextWindow && context.contextWindow > 0 ? `/${compactNumber(context.contextWindow)}` : "";
    const percent = typeof context.percent === "number" ? `（${Math.round(context.percent)}%）` : "";
    parts.push(`上下文 ${context.estimated ? "≈" : ""}${compactNumber(context.tokens)}${window}${percent}`);
  }
  const { input: tokensIn, output: tokensOut, cacheRead, cacheWrite } = meter.tokens;
  if (tokensIn > 0 || tokensOut > 0) {
    const cache = cacheRead || cacheWrite ? `（缓存 ${compactNumber((cacheRead ?? 0) + (cacheWrite ?? 0))}）` : "";
    parts.push(`累计 in ${compactNumber(tokensIn)}${cache} out ${compactNumber(tokensOut)}`);
  }
  if (typeof meter.cost === "number" && meter.cost > 0) parts.push(`$${meter.cost < 0.01 ? meter.cost.toFixed(4) : meter.cost.toFixed(2)}`);
  const duration = elapsedMs === undefined ? null : compactDuration(elapsedMs);
  if (duration) parts.push(`已跑 ${duration}`);
  if (!parts.length) return null;
  return `[用量] ${parts.join(" · ")}`;
}
