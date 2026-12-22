/**
 * A2A **入站**（平台作为 A2A 服务端）的协议层纯函数：配置解析、Agent Card、消息解析、任务状态映射。
 *
 * 与 `client.ts`（出站）并列：出站让本平台的 Agent 调外部 A2A Agent；入站让**外部**通过 A2A
 * 协议调到本平台某个 Agent。入站的安全性靠三件事：
 *   1. 默认关闭——`<runtimeRoot>/a2a-inbound.json` 不存在 / enabled 非 true 一律 404；
 *   2. 请求要带 `Authorization: Bearer <token>`（token 在配置里，常量时间比较在路由层）；
 *   3. 只能触达配置里点名的那一个 Agent（`agent` 字段），不暴露别的 Agent、记忆与工具。
 *
 * 线格式面向当前出站客户端那一版（v0.3 风格：方法名 `message/send`/`tasks/get`、状态小写、
 * `parts[].kind`）。同时接受 v1.0 的方法名（`SendMessage`/`GetTask`），所以 v1.0 的客户端也能
 * 发起；但返回值仍是小写状态——纯 v1.0 客户端要认 `TASK_STATE_*` 需另做一层，不在这次范围。
 */
import type { A2aAgentCard, A2aSkill } from "./client.js";

export interface A2aInboundConfig {
  enabled: boolean;
  /** 被暴露成 A2A 端点的平台 Agent 名（唯一一个）。 */
  agent: string;
  /** Bearer token：每个入站请求都要带。 */
  token: string;
  /** Agent Card 里的显示名 / 描述 / 技能清单（可选，缺省由 Agent 信息与默认值填）。 */
  name?: string;
  description?: string;
  skills?: A2aSkill[];
}

/** Agent Card 里的 JSON-RPC 入口路径（相对站点根；客户端用 `new URL(card.url, base)` 解析）。 */
export const A2A_RPC_PATH = "/a2a/rpc";

/** 从配置文件内容解析入站配置；任何一项不合格返回 null（入站等于关着）。 */
export function parseA2aInboundConfig(raw: unknown): A2aInboundConfig | null {
  if (!raw || typeof raw !== "object") return null;
  const value = raw as Record<string, unknown>;
  if (value.enabled !== true) return null;
  const agent = typeof value.agent === "string" ? value.agent.trim() : "";
  const token = typeof value.token === "string" ? value.token.trim() : "";
  if (!agent || !token) return null;
  return {
    enabled: true,
    agent,
    token,
    ...(typeof value.name === "string" && value.name.trim() ? { name: value.name.trim() } : {}),
    ...(typeof value.description === "string" && value.description.trim() ? { description: value.description.trim() } : {}),
    ...(Array.isArray(value.skills) ? { skills: value.skills as A2aSkill[] } : {}),
  };
}

/** 生成 Agent Card：`url` 用相对路径 `/a2a/rpc`，站点根由客户端自己拼。 */
export function buildAgentCard(config: A2aInboundConfig, agentInfo?: { name?: string; description?: string }): A2aAgentCard {
  const name = config.name ?? agentInfo?.name ?? config.agent;
  return {
    name,
    description: config.description ?? agentInfo?.description ?? `Cyber Agents 平台上的智能体「${config.agent}」`,
    url: A2A_RPC_PATH,
    version: "1.0.0",
    protocolVersion: "0.3.0",
    preferredTransport: "JSONRPC",
    capabilities: { streaming: false, pushNotifications: false },
    defaultInputModes: ["text/plain"],
    defaultOutputModes: ["text/plain"],
    skills: config.skills ?? [{ id: "chat", name: config.agent, description: "发送一条文本消息，智能体回一条回复", tags: ["cyber-agents"] }],
    securitySchemes: { bearerAuth: { httpAuthSecurityScheme: { scheme: "bearer", bearerFormat: "API token" } } },
    security: [{ bearerAuth: [] }],
  };
}

/** 从一个 Part 数组里拼出文本（容忍 v1.0 的 `{text}` 与 v0.3 的 `{kind:"text",text}`）。 */
export function inboundPartsText(parts: unknown): string {
  if (!Array.isArray(parts)) return "";
  return parts
    .map((part) => (part && typeof part === "object" && typeof (part as { text?: unknown }).text === "string" ? (part as { text: string }).text : ""))
    .filter((text) => text.length > 0)
    .join("\n");
}

export interface ParsedSendMessage {
  text: string;
  contextId?: string;
}

/** 解析 `SendMessage` / `message/send` 的 params：取 message.parts 里的文本，认 contextId。 */
export function parseSendMessageParams(params: unknown): ParsedSendMessage | null {
  if (!params || typeof params !== "object") return null;
  const value = params as Record<string, unknown>;
  const message = value.message && typeof value.message === "object" ? (value.message as Record<string, unknown>) : null;
  if (!message) return null;
  const text = inboundPartsText(message.parts).trim();
  if (!text) return null;
  const contextId = typeof message.contextId === "string" && message.contextId
    ? message.contextId
    : typeof value.contextId === "string" && value.contextId
      ? value.contextId
      : undefined;
  return { text, ...(contextId ? { contextId } : {}) };
}

export interface InboundTaskSnapshotSource {
  executionStatus: string;
  lastError?: string;
  messages: { role: string; text: string; status?: string; executionId?: string }[];
}

export interface InboundTaskState {
  /** A2A 任务态（小写 v0.3 口径；出站客户端 `isTerminalState` 认这套）。 */
  state: "working" | "completed" | "failed" | "canceled";
  text: string;
}

/**
 * 把平台会话里某一轮（executionId）的状态翻成 A2A 任务态：先看那轮的 assistant 消息状态，
 * 没有就回落到会话的 executionStatus。
 */
export function inboundTaskState(session: InboundTaskSnapshotSource, executionId: string): InboundTaskState {
  const reply = [...session.messages].reverse().find((message) => message.role === "assistant" && message.executionId === executionId);
  if (reply) {
    if (reply.status === "completed") return { state: "completed", text: reply.text };
    if (reply.status === "cancelled") return { state: "canceled", text: reply.text };
    if (reply.status === "failed") return { state: "failed", text: reply.text || session.lastError || "" };
    if (reply.status === "running" || reply.status === "pending") return { state: "working", text: "" };
  }
  if (session.executionStatus === "running") return { state: "working", text: "" };
  if (session.executionStatus === "failed") return { state: "failed", text: session.lastError ?? "" };
  if (session.executionStatus === "cancelled") return { state: "canceled", text: "" };
  const lastAssistant = [...session.messages].reverse().find((message) => message.role === "assistant");
  return { state: "completed", text: lastAssistant?.text ?? "" };
}
