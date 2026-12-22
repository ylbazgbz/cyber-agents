import type { ExtensionAPI, MessageEndEventResult, TurnEndEventResult } from "@earendil-works/pi-coding-agent";

import { refreshOutboundNetwork } from "./network.js";

/**
 * 上游「没接住这次请求体」时，**换一条连接、把同一份上下文重发一次**。
 *
 * ## 为什么值得自动做
 *
 * 2026-12-04~07 的实盘：32 个失败回合，全部同一句原文 —— `400 invalid_request_error … The request body
 * did not arrive in time.` 上游收了请求头，却没在它自己限定的时间内收完请求体。它**一次就能过**：
 * 同一份上下文再发一遍几乎总是成功（这 32 个回合的 `retryCount` 全为 0，平台从来没重发过）。
 * 用户看到的是「操作没有完成，平台没能识别出具体原因」，于是一遍一遍手点，同一段上下文被重新
 * prefill 几十次——每次都是全量上下文重发，代价远高于自动重发一次。
 *
 * 为什么 pi 不自己救：它的可重试判定（`pi-ai/dist/utils/retry.js` 的 `isRetryableAssistantError`）只认
 * 429 / 5xx / 连接类文字，400 一律不重试。那条规矩对绝大多数 400 是对的（调用方写错了参数），对
 * 这句话不成立：请求的正文、模型、密钥与上一次成功的完全一样，错的只是那一跳连接。
 *
 * ## 重发怎么落地
 *
 * 1. **`message_end` 把这条失败消息的 `stopReason` 改成 `"stop"`**，同时记下「待续跑」。只认
 *    `isRetryableToolTurn` 认的那一种：带 toolCall、没有一行正文的失败回合。这种回合重发是安全的
 *    ——没有任何部分答案会被重复，模型看到的还是同一批工具结果。纯文字回合不重试：宁可让用户看一次
 *    失败，也不给他两段近似的答案。
 * 2. **`turn_end` 返回 `{ messages: [], continue: true }`**，pi 的 `_dispatchTurnEndBoundary` 会把它当
 *    「继续」交给 `agent.finishTurn`，同一份上下文立即重发，**不插任何新的用户消息**（硬插一句「请
 *    重试」会让模型回一句「好的」，真正的活就丢在那一轮里）。这也顺带绕开了「失败助手消息后面再跟
 *    一条用户消息」这种端点不接受的形状。
 * 3. **每次重发前强制换连接池**（`refreshOutboundNetwork(..., { force: true })`）。这种失败最可能就是
 *    那条死连接/那个边缘节点没把 body 送完，不换池，重发很可能撞回同一条路。`network.ts` 平时只在
 *    头超时时换池，这里是第二个调用点。
 *
 * ## 边界
 *
 * - 每条**用户输入**最多重发 {@link DEFAULT_GATEWAY_RETRY_MAX} 次（默认 2）。用完就正常失败，让界面说
 *   人话（文案在 `model-error-text.ts` 里，与这里的判据共用同一个正则），不再拿用户的时间赌侥幸。
 * - 只对没接住请求体这一类措辞生效；其它 400（参数错、图片格式、上下文超限）一律不动。
 * - 重发不改变模型、密钥、连接 id：换的只是 TCP/TLS 连接池。答案的语义没有变化。
 */

/** 每条用户输入最多重发几次。可用 `CYBER_AGENTS_GATEWAY_RETRY_MAX=0` 一键关掉。 */
export const DEFAULT_GATEWAY_RETRY_MAX = 2;

export function resolveGatewayRetryMax(env: NodeJS.ProcessEnv = process.env): number {
  const raw = env.CYBER_AGENTS_GATEWAY_RETRY_MAX?.trim();
  if (!raw) return DEFAULT_GATEWAY_RETRY_MAX;
  const parsed = Number(raw);
  return Number.isInteger(parsed) && parsed >= 0 ? parsed : DEFAULT_GATEWAY_RETRY_MAX;
}

/** 判据只有一份：与 `model-error-text.ts` 里那条说明文案共用这个形状。 */
export function isDroppedRequestBodyError(message: string | undefined | null): boolean {
  if (typeof message !== "string" || !message) return false;
  return /request body did not arrive|request body was not (?:received|sent)|body did not arrive in time/i.test(message);
}

/**
 * 这条助手消息是不是「一次失败的工具调用回合」——整轮重发不会弄脏上下文。
 *
 * 条件全中才算：`stopReason: "error"`、有 `toolCall`、正文一行都没有。有正文说明答案已经给了一半，
 * 重发会让用户看到两段近似的话；没有 toolCall 说明这一轮只打算说话，没必要为他冒重复的风险。
 */
export function isRetryableToolTurn(message: unknown): boolean {
  const record = message as { role?: unknown; stopReason?: unknown; content?: unknown } | null | undefined;
  if (!record || record.role !== "assistant") return false;
  if (record.stopReason !== "error") return false;
  if (!Array.isArray(record.content)) return false;
  let hasToolCall = false;
  for (const block of record.content as { type?: unknown; text?: unknown }[]) {
    if (block?.type === "toolCall") { hasToolCall = true; continue; }
    if (block?.type === "text" && typeof block.text === "string" && block.text.trim().length > 0) return false;
  }
  return hasToolCall;
}

export interface GatewayRetryOptions {
  /** 最大重发次数；缺省读 `CYBER_AGENTS_GATEWAY_RETRY_MAX`。 */
  maxRetries?: number;
  /** 判定「这一条是不是没接住请求体」，默认 {@link isDroppedRequestBodyError}。 */
  shouldRetry?: (message: string | undefined | null) => boolean;
  /** 换连接池；默认走 `network.ts` 的强制重置，测试里换成记账函数。 */
  refresh?: (reason: string) => void;
  /** 日志出口，默认 `console.log`。 */
  log?: (line: string) => void;
}

/** 挂到 pi 会话上的扩展（`pi-sdk.ts` 的 `extensionFactories` 里用）。 */
export function createGatewayRetryExtension(options: GatewayRetryOptions = {}): (pi: ExtensionAPI) => void {
  const maxRetries = options.maxRetries ?? resolveGatewayRetryMax();
  const shouldRetry = options.shouldRetry ?? isDroppedRequestBodyError;
  const log = options.log ?? ((line: string) => console.log(line));
  const refresh = options.refresh ?? ((reason: string) => { refreshOutboundNetwork(reason, { force: true }); });
  return (pi: ExtensionAPI): void => {
    if (maxRetries <= 0) return;
    /** 本次用户输入已经重发过几次。`before_agent_start` 是一句新的用户输入的起点，在那里清零。 */
    let retried = 0;
    /** 这一轮的失败消息已被改写、等 `turn_end` 续跑。 */
    let continuePending = false;

    pi.on("before_agent_start", (event) => {
      // `custom` 触发是平台自己塞的上下文（子代理回插、后台任务结果），不占用户这一轮的额度。
      if (event.messageType === "user") { retried = 0; continuePending = false; }
    });

    pi.on("message_end", (event): MessageEndEventResult | undefined => {
      if (retried >= maxRetries || continuePending) return undefined;
      const message = event.message as unknown as { role?: unknown; stopReason?: unknown; errorMessage?: unknown; content?: unknown } | undefined;
      if (!isRetryableToolTurn(message)) return undefined;
      const error = typeof message?.errorMessage === "string" ? message.errorMessage : undefined;
      if (!shouldRetry(error)) return undefined;
      retried += 1;
      log(`[gateway-retry] 上游没接住请求体，换连接重发（第 ${retried}/${maxRetries} 次）：${(error ?? "").slice(0, 200)}`);
      refresh(`request body dropped by upstream (retry ${retried}/${maxRetries})`);
      continuePending = true;
      // 改成正常收尾：这一轮不进「失败结算」，下面 `turn_end` 直接续跑。
      return { message: { ...(message as object), stopReason: "stop", errorMessage: undefined } as never };
    });

    pi.on("turn_end", (): TurnEndEventResult | undefined => {
      if (!continuePending) return undefined;
      continuePending = false;
      // `entries: []` 是必须的：不插新的消息条目，同一份上下文原样重发（`turn_end` 的返回类型是
      // `BoundaryResult{entries,continue}`，没有 `messages` 字段——早先这里写的是旧 API 名）。
      return { entries: [], continue: true };
    });
  };
}
