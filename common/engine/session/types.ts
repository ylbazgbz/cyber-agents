import type { RuntimePermissionConfig, ThinkingEffort, UsageSnapshot } from "../runtime/types.js";
export type SessionStatus = "active" | "completed" | "aborted";
export type ExecutionStatus = "idle" | "running" | "succeeded" | "failed" | "cancelled";
export type MessageStatus = "pending" | "running" | "completed" | "failed" | "cancelled";
/**
 * 一轮对话在数据里是**一条**消息：模型每经一次工具往返会顺口说一句「我先读计划」「已提交，进入
 * 后台排队」，这些句子和最后的答案被拼在同一个 `text` 里。`text` 永远是唯一的内容真源（上下文
 * 重建、导出、上下文对齐都只读它），这个字段只多一个**事实**：本轮跑过几次工具调用。
 *
 * 为什么需要它：过程投影（`TraceBlocks` 的 segments）只活在内存里，重新打开旧会话时不存在，整段
 * 十几句话就退回成一大片文档流，读起来像「消息被合并了」（2026-12-08 用户报的）。界面于是按文本
 * 自己拆（`common/ui/src/message-split.ts`），而「这条消息到底有没有过程」只能由平台告诉它：
 * `0` = 没跑工具（纯聊天式回答，不许拆），缺省 = 旧记录、未知。
 */
export interface SessionMessage { id: string; role: "user" | "assistant"; text: string; /** 本轮工具调用次数（见上）。*/ steps?: number; attachments?: SessionAttachment[]; createdAt: string; status?: MessageStatus; executionId?: string; }

/**
 * A file on a message, in either direction: something the user attached, or something the Agent
 * produced. Images are not a separate kind — only the chat renders them differently.
 *
 * `id` is the stored file name inside the session's attachment directory; the absolute path and
 * the URL are derived from it (see `attachments.ts`), never stored.
 */
export interface SessionAttachment {
  id: string;
  /** Display name, as the user or the Agent named it. */
  name: string;
  mime: string;
  size: number;
  direction: "in" | "out";
  /** Whether a plain-text extraction of this file exists beside it. */
  hasText?: boolean;
}
export interface Session {
  id: string; runtimeSessionId?: string; agent: string; agentRoot: string; agentRevision: string; runtime: string; model?: string;
  /**
   * Content hash of the injected assets (`agent.md`, `skills/`) the current runtime session
   * was built from. When it drifts, the runtime session is rebuilt so an Evolution commit
   * takes effect in this conversation instead of the next one.
   */
  assetsFingerprint?: string;
  /** Runtime permission preset for this conversation. */
  permissions?: RuntimePermissionConfig;
  /** Thinking effort for this conversation; unset leaves the Runtime/model default in place. */
  thinkingEffort?: ThinkingEffort;
  /** User-level visibility flag — archived sessions are hidden from the default list. */
  archived?: boolean;
  /**
   * 用户手动置顶：列表里排在未置顶会话之前。纯 UI 元数据，不进入 Runtime 上下文；
   * 与会话记录同一个文件，删除会话即随之消失，因此不存在需要清理的孤儿记录。
   */
  pinned?: boolean;
  /**
   * User-set display name for the conversation. Absent means the list derives a label from the
   * opening message; this is UI metadata only and is never sent to the Runtime.
   */
  title?: string;
  status: SessionStatus; executionStatus: ExecutionStatus; activeExecutionId?: string; lastError?: string; messages: SessionMessage[];
  createdAt: string; updatedAt: string;
}
/**
 * The list view of a session: everything the sidebar needs, and nothing from the transcript.
 *
 * A conversation's `messages` dominate its file (measured at ~99% of the JSON), so `list()` used to
 * ship every message of every session just to render eight labels. `preview` is the one transcript
 * field the list actually needs — it derives the default title — and it is truncated at write time.
 * Full messages stay behind `get(id)`.
 */
export interface SessionSummary {
  id: string;
  agent: string;
  archived: boolean;
  pinned: boolean;
  /** User-set display name; absent means the list derives one from `preview`. */
  title?: string;
  executionStatus: ExecutionStatus;
  status: SessionStatus;
  /** Opening message text, truncated — enough to derive a label, never a wall of pasted content. */
  preview: string;
  messageCount: number;
  updatedAt: string;
}

/**
 * 输入框下面那一行读数（`GET /api/sessions/:id/usage`）：当前上下文占用 + 输出 token 速率。
 *
 * 与给模型看的那一行（`session/usage-meter.ts`）同源，都是运行时的 `RuntimeMeter`，只是受众是人：
 * **缺项一律不给**，不由平台按字符估一个替代数字。运行时不回报用量（外部 CLI 那一类）时，这里
 * 就是空对象 —— 界面据此整条不渲染，而不是摆一行 0。
 *
 * 字段定义在 `runtime/types.ts` 的 `UsageSnapshot`（`usage` 事件推的是同一形状，见那边的注释），
 * 这里只继承：HTTP 读数与事件推送永远同形，改一处两边都跟上。
 */
export interface SessionUsage extends UsageSnapshot {}

export interface SessionStore {
  create(session: Session): Promise<void>;
  get(id: string): Promise<Session | null>;
  update(session: Session): Promise<void>;
  list(agent?: string, archived?: boolean): Promise<Session[]>;
  /** Projection of `list()` without any `messages`: what an always-on list/poll should use. */
  listSummaries(agent?: string, archived?: boolean): Promise<SessionSummary[]>;
  /** Session count per Agent, read from the directory — no file contents are parsed. */
  countByAgent(): Promise<Map<string, number>>;
  /** 每个 Agent 最近一次会话写入时间（ms）。仅 `stat` 目录，不解析文件内容。`owners` 由调用方传入以免重复列 Agent。 */
  lastActivityByAgent(owners?: readonly { name: string; root: string }[]): Promise<Map<string, number>>;
  delete(id: string): Promise<void>;
}