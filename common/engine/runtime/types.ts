import type { ConnectionProtocol, ModelConnection } from "../model-connections/types.js";
import type { RuntimeContractStatus } from "./contract.js";
export type RuntimeName = "pi" | "pi-sdk" | "dsh" | "opencode" | "codex" | "claude" | string;

/**
 * Default budget for a single Runtime turn, in seconds.
 *
 * A turn can legitimately run long (a big build, a long tool chain), so this is a generous
 * backstop, not a stall detector: a *silent* stream is caught in 60s by the outbound body timeout
 * (`network.ts`), which turns a dead connection into a retryable error. This value only bounds a
 * turn that keeps reporting progress but never ends. Override per install with `RUNTIME_TIMEOUT_SECONDS`.
 */
export const DEFAULT_TIMEOUT_SECONDS = 86_400;

/** Platform-level permission presets. Runtimes translate these into their native policies. */
export type PermissionPreset = "read-only" | "workspace-write" | "danger-full-access";

/**
 * Platform-level thinking effort, mapped onto each Runtime's native levels by the adapter
 * (see `thinking.ts`). Unset means "leave it to the Runtime/model default".
 *
 * `off` is "do not think". Not every Runtime can turn reasoning off; the ones that cannot fall
 * back to their lowest level instead of their default (see `thinking.ts`).
 */
export type ThinkingEffort = "off" | "low" | "medium" | "high" | "max";

export interface RuntimePermissionConfig {
  preset: PermissionPreset;
  /**
   * Approval is intentionally minimal in V1; `ask` needs an approval UI channel. **Until that channel
   * exists, `ask` is refused at the API** rather than accepted and silently ignored — a stored value
   * nothing honours is the same "declares what it does not do" failure as a permission preset that
   * claims a sandbox it does not have.
   */
  approval?: "ask" | "never";
}
export interface RuntimeContext {
  agentPath: string;
  agentRevision: string;
  /** 平台会话 id / Agent 名：Runtime 需要「叫醒谁」时用（如 `tool-background.ts` 转后台后登记回调目标）。 */
  sessionId?: string;
  agent?: string;
  workflow?: string;
  prompt?: string;
  model?: string;
  /** Platform supplies all current user connections; Runtime owns their interpretation. */
  connections: ModelConnection[];
  /** Session permission preset; Runtime translates it into its native policy. */
  permissions?: RuntimePermissionConfig;
  /** Session thinking effort; Runtime translates it into its native reasoning level. */
  thinkingEffort?: ThinkingEffort;
  /** Stable platform-owned system prompt, created once per Runtime session. */
  systemPrompt?: string;
  /**
   * 本轮的稳定块正文（技能清单 + 记忆 + 工作区规则 + 契约）。
   *
   * 为什么是函数而不是字符串：它在 Pi 上会被投影到**请求头部**而不是当消息发，于是每轮重算都不会
   * 在历史里攒副本。内容随时可改（记忆被编辑、技能新增、池发布），钉死一份就是回到「静默过期」。
   * 见 `runtime/stable-block.ts`。
   */
  turnBlock?: () => Promise<string>;
}
export interface RuntimeSession { id: string; runtime: RuntimeName; agentPath: string; agentRevision: string; createdAt: string; providerMetadata?: Record<string, unknown>; permissions?: RuntimePermissionConfig; thinkingEffort?: ThinkingEffort; }
export interface AgentInput { type: "text"; text: string; }
export type AgentEvent =
  | { type: "agent_started" } | { type: "message_delta"; text: string } | { type: "reasoning"; text: string }
  | { type: "tool_started"; tool: string; callId: string; input?: unknown } | { type: "tool_completed"; tool: string; callId: string; output?: string; isError?: boolean }
  /**
   * A Runtime is re-issuing the turn because an attempt failed (pi's `auto_retry_start`). `message`
   * is the provider's own error text — the only place the real cause is visible before the turn
   * finally fails. Purely informational: it does not settle the turn.
   */
  | { type: "run_retry"; attempt: number; maxAttempts: number; message: string }
  /**
   * The Runtime folded its own transcript into a summary (Claude Code's `system/compact_boundary`).
   * Not a settlement — the turn keeps running. It matters to the caller because everything the
   * platform injected as prompt TEXT earlier (gene, memory, capability list) may no longer be in
   * front of the model, silently: the model does not error, it starts working from impressions.
   */
  | { type: "context_compacted"; detail?: string }
  /**
   * 一次模型往返开始了（pi 的 `turn_start`：每步一次，即每个工具往返一次）。
   *
   * 纯计数事件，不结算这一轮：`toolCount` 只能当请求数的**下界**（一批并行的工具调用只是一个请求），
   * 所以「用最少的模型请求次数」这类规则以前根本量不出来。不发这个事件的 Runtime 就不记，
   * trace 里缺字段=没报，而不是 0。
   */
  | { type: "model_call" }
  | { type: "agent_completed"; content: string } | { type: "agent_error"; message: string } | { type: "run_cancelled" }
  /**
   * 用量读数推了一条（输入框下面那行，见 `session/usage-meter.ts` 与 `GET /api/sessions/:id/usage`）。
   *
   * 不是 Runtime 发的，是平台在服务端合成的：meter 可能变化的时刻（一次模型往返完、一个工具完、
   * 轮收尾、压缩完）顺手推一条，界面于是数据一变就跳，不用等轮询周期。
   */
  | { type: "usage"; usage: UsageSnapshot };
export type AgentEventUnsubscribe = () => void;
export interface RuntimeCapabilities { shell?: boolean; filesystem?: boolean; web?: boolean; mcp?: boolean; sessionResume?: boolean; streaming?: boolean; cancel?: boolean; permissions?: boolean;
  /** Runtime accepts a stable platform system prompt at session creation. */
  nativeSystemPrompt?: boolean;
  /**
   * Whether the permission presets confine file access to the workspace. `false` is a Runtime whose
   * only lever is *which* tools run (Pi SDK has no path sandbox): there `workspace-write` and
   * `danger-full-access` are the same thing, so the UI must not describe them as if they differ.
   * Absent means unknown — say nothing rather than guess.
   */
  pathSandbox?: boolean;
  /**
   * Wire protocols this Runtime can drive a connection over. A connection whose protocol is not
   * listed cannot serve this Runtime — that mismatch is what the Chat model picker warns about.
   * Absent means `["openai"]`, so only a Runtime that speaks something else has to say so.
   */
  connectionProtocols?: ConnectionProtocol[];
  /**
   * Whether the model picker may offer a connection's models for this Runtime.
   *
   * `false` means the Runtime only accepts names from its own model catalogue: handing it a
   * connection's model id changes how it assembles the request (Claude Code falls back to a
   * reduced harness and its prefix cache collapses), so the connection only contributes an
   * endpoint and credentials. The picker then hides configured providers entirely rather than
   * showing them as "not connected" — that warning would imply a fix that does not exist.
   * Absent means yes.
   */
  connectionModels?: boolean;
}
export interface RuntimeModel {
  id: string;
  name?: string;
  detail?: string;
  /**
   * Request modalities this model is known to accept. Absent means unknown, not "text only" — only
   * a known absence of `image` is worth warning a user about, so the distinction has to survive.
   */
  input?: string[];
  /** Context window in tokens, when the Runtime knows it. Absent means unknown, not zero. */
  contextWindow?: number;
}
export interface RuntimeAdapter {
  readonly name: RuntimeName;
  capabilities(): RuntimeCapabilities;
  createSession(context: RuntimeContext): Promise<RuntimeSession>;
  resumeSession(id: string, context: RuntimeContext): Promise<RuntimeSession>;
  send(session: RuntimeSession, input: AgentInput): Promise<void>;
  /**
   * 往**正在跑的**这一轮里插一句话（运行时的 steer）：模型会在「当前这一轮的工具有调用跑完之后、
   * 下一次模型调用之前」读到它。
   *
   * 存在的理由是延迟：一整轮可能跑几分钟，中途结束的后台任务不该等到整轮跑完才被知道。
   *
   * 返回 `true` 只说明它进了这一轮的输入队列，**不是送达证明**：话可能落在收尾的缝口里，模型再也
   * 没说话。所以调用方要自己判「这一轮之后还有没有输出」，没有就把话留给下一轮。
   * 返回 `false`：这个运行时没有该能力、此刻其实没在跑，或者这句话被别的输入处理器吃掉（模型读不到）。
   */
  steer?(session: RuntimeSession, text: string): Promise<boolean>;
  subscribe(session: RuntimeSession, listener: (event: AgentEvent) => void): AgentEventUnsubscribe;
  abort(session: RuntimeSession): Promise<void>;
  setModel?(session: RuntimeSession, model: string, context: RuntimeContext): Promise<void>;
  /** Optional: dispose a platform RuntimeSession (process/handle) before it is rebuilt. */
  disposeSession?(sessionId: string): Promise<void>;
  healthCheck?(): Promise<boolean>;
  /**
   * 这个运行时**接入了没有**（外部 CLI 的调用参数由契约决定，见 `contract.ts`）。
   *
   * 没有这个方法 = 这个运行时不需要接入（平台自带的、或参数不随版本变的）。界面据此决定是显示
   * 「不可用」还是「未接入 + 接入」，所以返回值里 `missing` 与 `healthy: false` 是两件事，别合并。
   */
  contractStatus?(): Promise<RuntimeContractStatus | undefined>;
  listModels?(connections: ModelConnection[]): Promise<RuntimeModel[]>;
  getModelContextLimit?(model: string): Promise<number | undefined>;
  /**
   * 本会话此刻的用量，供平台每轮拼一行状态（见 `session/usage-meter.ts`）。
   *
   * 没有这个方法 = 这个运行时回报不了用量，状态行就少那几项（**不是**报 0）：外部 CLI 运行时
   * （codex / claude / acp）目前都拿不到，宁可不显示也不要编。
   *
   * `options.light` = 只为刷新速率的心跳调用：**只准读内存缓存**，不许重跑累计量的全量统计
   * （那个开销随会话长度线性涨，心跳每 400ms 一次就不该付这笔）。累计量由事件触发的普通调用维护。
   */
  meter?(session: RuntimeSession, options?: { light?: boolean }): RuntimeMeter | undefined;
}
/**
 * 本会话到目前为止的用量——模型自己管上下文时要看的那块「表」。
 *
 * 为什么运行时来报而不是平台自己按字符估：只有运行时知道真实的 token 数、缓存命中与价格；
 * 平台按字符算是另一套口径，两套数字同时出现在模型眼前，它会先怀疑数字再怀疑任务。
 *
 * 缺项一律**不给**而不是填 0：`cost` 算不出（模型没有价目）就是 `undefined`，让调用方整项省略，
 * 而不是每轮告诉模型「花了 $0」（它会把这句话当成免费，然后放开手脚重读整份文件）。
 */
/**
 * 一次用量读数——输入框下面那行的载荷。定义在 runtime 层是因为 `usage` 事件的载荷要跟着
 * `AgentEvent` 走，而 runtime → session 是单向依赖（session 引 runtime，反过来会成环）；
 * `session/types.ts` 的 `SessionUsage` 继承它，HTTP 读数与事件推送因此永远同形。
 */
export interface UsageSnapshot {
  /** 此刻有没有一轮在跑；界面据此把速率标成「本轮」还是「上一轮」。 */
  running: boolean;
  /** 累计 token（含缓存读写）。 */
  tokens?: { input: number; output: number; cacheRead?: number; cacheWrite?: number };
  /** 当前上下文占用；`contextWindow` 未知时只给占用，不编百分比。`estimated` = 没有真实 usage 可依、全部按字符估算。 */
  context?: { tokens: number; contextWindow?: number; percent?: number; estimated?: boolean };
  /** 本会话累计花费（美元）；运行时没有价目就不给。 */
  cost?: number;
  /**
   * 输出 token 速率（不含缓存输入 —— 那部分多半是缓存命中，算进去只会把「有多快」报高）。
   * `live` = 正在跑的这一轮的**即时**速率（最近窗口的增量）；否则是上一条回复落账时的真值。
   */
  speed?: { tokensPerSecond: number; elapsedMs: number; live: boolean };
}

export interface RuntimeMeter {
  /** 累计 token（含缓存读写、压缩与子代理）。 */
  tokens: { input: number; output: number; cacheRead?: number; cacheWrite?: number };
  /** 本会话累计花费（美元）；运行时不知道价目就别给。 */
  cost?: number;
  /** 当前上下文占用：`contextWindow` 未知时只报占用，不编一个百分比。`estimated` = 全部按字符估算。 */
  context?: { tokens: number; contextWindow?: number; percent?: number; estimated?: boolean };
  /**
   * 输出速率：流式途中是**最近 2.5 秒的增量速率**（提供方没给逐块 usage 时 token 数按字符估算，
   * 消息落账即被真实值覆盖）；消息落账后是**真实 output ÷ 真生成时长**。
   *
   * 两种状态都给 `tokensPerSecond` 这个最终值，调用方不必再自己除。
   */
  speed?: { tokensPerSecond: number; output?: number; elapsedMs: number; live: boolean };
}

export interface RuntimeRequest { prompt: string; cwd?: string; timeoutSeconds?: number; }
export interface RuntimeResult { status: "success" | "failed" | "timeout" | "cancelled"; content: string; artifacts: string[]; sessionId: string; logsRef?: string; usage?: Record<string, unknown>; providerMetadata?: Record<string, unknown>; }
