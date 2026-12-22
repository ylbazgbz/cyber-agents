import { createHash, randomUUID, timingSafeEqual } from "node:crypto";
import { readFile } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import path from "node:path";
import { ApiError, readJson, type ApiDependencies } from "../http.js";
import type { Route } from "../router.js";
import { A2aError, resolveA2aAgent, sendA2aMessage, type A2aSendInput } from "../../engine/a2a/client.js";
import {
  A2A_RPC_PATH,
  buildAgentCard,
  inboundTaskState,
  parseA2aInboundConfig,
  parseSendMessageParams,
  type A2aInboundConfig,
} from "../../engine/a2a/server.js";

/**
 * A2A 路由，两头都在这个文件里：
 *
 * **出站**（`/api/a2a/card`、`/api/a2a/send`）：让平台（UI / Agent / 脚本）发现并调用**外部** A2A Agent。
 * 两条路由都要求一个 `url`（外部 Agent 的站点根或卡片地址）：
 *  - `POST /api/a2a/card`  只做发现，回显解析出的 endpoint 与 Agent Card（给 UI 预览用）。
 *  - `POST /api/a2a/send`  发一条文本消息，返回终态、文本与 artifacts。
 *
 * **入站**（`GET /.well-known/agent-card.json`、`POST /a2a/rpc`）：把**本平台一个 Agent**暴露成
 * A2A 端点，让外部经 A2A 协议调进来。
 *  - 默认关闭：`<runtimeRoot>/a2a-inbound.json` 不存在 / `enabled` 非 true → 一律 404。
 *  - 每个请求都要 `Authorization: Bearer <token>`（配置里的 `token`）；不匹配 401。
 *  - 只触达配置里点名的 `agent` 一个 Agent；每条消息 = 一个新会话（或 `contextId` 续会话），
 *    任务态与回复从会话的 executionStatus / assistant 消息翻出来（见 `engine/a2a/server.ts`）。
 *  - 线格式是当前出站客户端那一版的 v0.3 口径（`kind`/小写状态）；同时接受 v1.0 的方法名。
 */
export function createA2aRoutes(deps?: ApiDependencies): Route[] {
  /** A2A taskId → 平台会话 + 那一轮。只活在内存里：重启后旧 taskId 查不到（GetTask → Task not found）。 */
  const tasks = new Map<string, { sessionId: string; executionId: string; contextId: string }>();
  /** A2A contextId → 平台会话（多轮续聊：同一个 contextId 落在同一个会话里）。 */
  const contexts = new Map<string, string>();

  const loadInboundConfig = async (): Promise<A2aInboundConfig | null> => {
    const runtimeRoot = deps?.runtimeRoot ?? deps?.platformInfo?.runtimeRoot;
    if (!runtimeRoot) return null;
    try {
      const raw = await readFile(path.join(runtimeRoot, "a2a-inbound.json"), "utf8");
      return parseA2aInboundConfig(JSON.parse(raw));
    } catch {
      return null;
    }
  };

  const handleSend = async (response: ServerResponse, id: unknown, params: unknown, config: A2aInboundConfig): Promise<void> => {
    if (!deps) return rpcError(response, id, -32603, "A2A 入站需要完整服务端依赖");
    const parsed = parseSendMessageParams(params);
    if (!parsed) return rpcError(response, id, -32602, "invalid params: message.parts 需要一段非空文本");

    let sessionId = parsed.contextId ? contexts.get(parsed.contextId) : undefined;
    if (sessionId) {
      const existing = await deps.sessions.get(sessionId).catch(() => null);
      if (!existing) sessionId = undefined;
    }
    if (!sessionId) {
      const agent = await deps.agents.load(config.agent);
      // 与 POST /api/sessions 同一套口径：会话的运行时/模型来自这个 Agent 自己的配置。
      const configured = agent.runtime?.provider;
      const usable = configured && deps.runtimes.has(configured);
      const session = await deps.sessions.create({
        agent: agent.name,
        agentRoot: agent.root,
        agentRevision: agent.revision,
        runtime: usable ? configured : deps.runtimeProfile.provider,
        model: usable ? agent.runtime?.model ?? deps.runtimeProfile.model : deps.runtimeProfile.model,
        ...(agent.runtime?.permissions ? { permissions: agent.runtime.permissions } : {}),
      });
      sessionId = session.id;
      contexts.set(session.id, session.id);
      if (parsed.contextId) contexts.set(parsed.contextId, sessionId);
    }

    let updated;
    try {
      updated = await deps.sessions.startSend(sessionId, parsed.text);
    } catch (error) {
      return rpcError(response, id, -32000, error instanceof Error ? error.message : String(error));
    }
    const executionId = [...updated.messages].reverse().find((message) => message.role === "user" && typeof message.executionId === "string")?.executionId;
    if (!executionId) return rpcError(response, id, -32603, "未能确定这一轮的 executionId");

    const taskId = randomUUID();
    const contextId = parsed.contextId ?? sessionId;
    tasks.set(taskId, { sessionId, executionId, contextId });
    rpcOk(response, id, { kind: "task", id: taskId, contextId, status: { state: "working" } });
  };

  const taskEntry = (params: unknown): { taskId: string; entry: { sessionId: string; executionId: string; contextId: string } | undefined } => {
    const value = params && typeof params === "object" ? (params as Record<string, unknown>) : {};
    const taskId = typeof value.id === "string" ? value.id : typeof value.taskId === "string" ? value.taskId : "";
    return { taskId, entry: taskId ? tasks.get(taskId) : undefined };
  };

  const handleGetTask = async (response: ServerResponse, id: unknown, params: unknown): Promise<void> => {
    const { taskId, entry } = taskEntry(params);
    if (!entry || !deps) return rpcError(response, id, -32001, `Task not found: ${taskId || "(empty)"}`);
    const session = await deps.sessions.get(entry.sessionId).catch(() => null);
    if (!session) return rpcError(response, id, -32001, `Task not found: ${taskId}`);
    const snapshot = inboundTaskState(session, entry.executionId);
    const status: Record<string, unknown> = { state: snapshot.state };
    if (snapshot.text) status.message = { role: "agent", parts: [{ kind: "text", text: snapshot.text }] };
    const result: Record<string, unknown> = { kind: "task", id: taskId, contextId: entry.contextId, status };
    if (snapshot.state === "completed" && snapshot.text) {
      result.artifacts = [{ artifactId: `${taskId}:reply`, parts: [{ kind: "text", text: snapshot.text }] }];
    }
    rpcOk(response, id, result);
  };

  const handleCancelTask = async (response: ServerResponse, id: unknown, params: unknown): Promise<void> => {
    const { taskId, entry } = taskEntry(params);
    if (!entry || !deps) return rpcError(response, id, -32001, `Task not found: ${taskId || "(empty)"}`);
    await deps.sessions.abort(entry.sessionId).catch(() => undefined);
    rpcOk(response, id, { kind: "task", id: taskId, contextId: entry.contextId, status: { state: "canceled" } });
  };

  return [
    {
      // 入站 Agent Card：A2A 的发现入口。默认关着 → 404（不泄露这里有个 A2A 端点）。
      method: "GET",
      path: "/.well-known/agent-card.json",
      raw: true,
      handler: async ({ request }, response) => {
        if (!response) return;
        const config = await loadInboundConfig();
        if (!config) return respondJson(response, 404, { error: "A2A inbound is not enabled" });
        if (!tokenMatches(bearerToken(request), config.token)) return respondJson(response, 401, { error: "unauthorized" });
        const agent = deps ? await deps.agents.load(config.agent).catch(() => null) : null;
        respondJson(response, 200, buildAgentCard(config, agent ? { name: agent.name, description: agent.description } : undefined));
      },
    },
    {
      // 入站 JSON-RPC 2.0：SendMessage / message/send、GetTask / tasks/get、CancelTask / tasks/cancel。
      method: "POST",
      path: A2A_RPC_PATH,
      raw: true,
      handler: async ({ request }, response) => {
        if (!response) return;
        const config = await loadInboundConfig();
        if (!config) return respondJson(response, 404, { error: "A2A inbound is not enabled" });
        if (!tokenMatches(bearerToken(request), config.token)) {
          return respondJson(response, 401, { jsonrpc: "2.0", id: null, error: { code: -32001, message: "unauthorized" } });
        }
        let body: Record<string, unknown>;
        try {
          body = await readJson(request);
        } catch (error) {
          return rpcError(response, null, -32700, error instanceof Error ? error.message : "parse error");
        }
        const id = body.id ?? null;
        const method = typeof body.method === "string" ? body.method : "";
        try {
          if (method === "SendMessage" || method === "message/send") return await handleSend(response, id, body.params, config);
          if (method === "GetTask" || method === "tasks/get") return await handleGetTask(response, id, body.params);
          if (method === "CancelTask" || method === "tasks/cancel") return await handleCancelTask(response, id, body.params);
          return rpcError(response, id, -32601, `Method not found: ${method || "(empty)"}`);
        } catch (error) {
          return rpcError(response, id, -32603, error instanceof Error ? error.message : String(error));
        }
      },
    },
    {
      method: "POST",
      path: "/api/a2a/card",
      handler: async ({ request }) => {
        const body = await readJson(request);
        const url = requireUrl(body.url);
        return await toApiError(async () => {
          const resolved = await resolveA2aAgent(url, readOptions(body, "card"));
          return { endpoint: resolved.endpoint, card: resolved.card };
        });
      },
    },
    {
      method: "POST",
      path: "/api/a2a/send",
      handler: async ({ request }) => {
        const body = await readJson(request);
        const url = requireUrl(body.url);
        if (typeof body.text !== "string" || !body.text.trim()) throw new ApiError(400, "text 不能为空");
        return await toApiError(async () => {
          const resolved = await resolveA2aAgent(url, readOptions(body, "send"));
          const input: A2aSendInput = { text: body.text as string, ...readOptions(body, "send") };
          if (typeof body.contextId === "string" && body.contextId) input.contextId = body.contextId;
          if (typeof body.messageId === "string" && body.messageId) input.messageId = body.messageId;
          const result = await sendA2aMessage(resolved.endpoint, input);
          return { ...result, agentName: resolved.card.name ?? null };
        });
      },
    },
  ];
}

/** 入站路由自己写响应：不能套 `{data}` 信封（A2A 要的是裸的 Agent Card / JSON-RPC 结果）。 */
function respondJson(response: ServerResponse, status: number, payload: unknown): void {
  const body = Buffer.from(JSON.stringify(payload), "utf8");
  response.writeHead(status, { "content-type": "application/json; charset=utf-8", "content-length": body.length, "cache-control": "no-store" });
  response.end(body);
}

function rpcOk(response: ServerResponse, id: unknown, result: unknown): void {
  respondJson(response, 200, { jsonrpc: "2.0", id, result });
}

function rpcError(response: ServerResponse, id: unknown, code: number, message: string): void {
  respondJson(response, 200, { jsonrpc: "2.0", id, error: { code, message } });
}

/** 请求里的 Bearer token（`Authorization: Bearer <token>`）。 */
function bearerToken(request: IncomingMessage): string {
  const header = request.headers.authorization;
  const raw = Array.isArray(header) ? header[0] : header;
  if (!raw) return "";
  const match = /^Bearer\s+(.+)$/i.exec(raw.trim());
  return match ? match[1]!.trim() : "";
}

/** 常量时间比较：先 sha256 成等长再比（长度不同时 timingSafeEqual 会抛）。 */
function tokenMatches(given: string, expected: string): boolean {
  if (!given || !expected) return false;
  const a = createHash("sha256").update(given).digest();
  const b = createHash("sha256").update(expected).digest();
  return timingSafeEqual(a, b);
}

function requireUrl(value: unknown): string {
  if (typeof value !== "string" || !value.trim()) throw new ApiError(400, "url 不能为空");
  return value.trim();
}

function readOptions(body: Record<string, unknown>, phase: "card" | "send") {
  const options: { timeoutMs?: number; totalTimeoutMs?: number; pollIntervalMs?: number; token?: string } = {};
  for (const key of ["timeoutMs", "totalTimeoutMs", "pollIntervalMs"] as const) {
    if (body[key] === undefined) continue;
    const value = Number(body[key]);
    if (!Number.isFinite(value) || value <= 0) throw new ApiError(400, `${key} 必须是正数`);
    options[key] = value;
  }
  if (typeof body.token === "string" && body.token) options.token = body.token;
  // 卡片发现与消息发送共用超时；轮询相关只对 send 有意义。
  if (phase === "card") return { timeoutMs: options.timeoutMs };
  return options;
}

/** A2A 协议层的失败是**上游**问题，按 502 回，别让调用方以为是本平台 500。 */
async function toApiError<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    if (error instanceof ApiError) throw error;
    if (error instanceof A2aError) throw new ApiError(502, error.message);
    throw error;
  }
}
