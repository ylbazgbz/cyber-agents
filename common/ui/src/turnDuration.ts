import type { SessionMessage } from "./types.js";
import { formatDuration } from "./runActivity.js";

/**
 * 一条回答用了多久：从**这一轮的用户消息**到这条回答。
 *
 * 为什么不给 `SessionMessage` 加一个 `durationMs` 字段：那要改落盘 schema、改接口、还要兼容旧会话；
 * 而两个时间点平台早就存好了——同一 `executionId` 的用户消息（用户按下发送那一刻）与回答的
 * `createdAt`（回答落进转录那一刻）。相减就是真实耗时，且对历史会话同样成立。
 *
 * 返回秒数（`formatDuration` 的输入单位）。三种情况返回 `undefined`：
 * 没有 `executionId`（历史数据 / 平台自己生成的文字）、找不到对应的用户消息、时间读不出来或为负。
 */
export function turnSeconds(
  messages: ReadonlyArray<Pick<SessionMessage, "role" | "createdAt" | "executionId">>, answer: Pick<SessionMessage, "createdAt" | "executionId">,
): number | undefined {
  if (!answer.executionId) return undefined;
  const asked = messages.find((message) => message.role === "user" && message.executionId === answer.executionId);
  if (!asked) return undefined;
  const started = Date.parse(asked.createdAt);
  const ended = Date.parse(answer.createdAt);
  if (!Number.isFinite(started) || !Number.isFinite(ended)) return undefined;
  const ms = ended - started;
  if (ms <= 0) return undefined;
  return Math.round(ms / 1000);
}

/**
 * 界面上那句话：`<prefix> 12s`；算不出来就没有这句话（宁可不显示，不给一个假数字）。
 *
 * `prefix` 必须由调用方从 i18n 字典传（`t("chat.duration")`）：这里曾把中文写成默认参数，
 * 于是它绕过了界面文案闸门（`i18n-guard` 要求 UI 源码里不许出现裸中文），部署时被拦住。
 */
export function turnDurationLabel(
  messages: ReadonlyArray<Pick<SessionMessage, "role" | "createdAt" | "executionId">>,
  answer: Pick<SessionMessage, "createdAt" | "executionId">,
  prefix: string,
  format: (seconds: number) => string = formatDuration,
): string | undefined {
  const seconds = turnSeconds(messages, answer);
  if (seconds === undefined) return undefined;
  return `${prefix} ${format(Math.max(1, seconds))}`;
}
