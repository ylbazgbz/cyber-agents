import { randomUUID } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createApiServer } from "../server/app.js";
import type { AgentRepository } from "../engine/agent/repository.js";
import type { RuntimeRegistry, RuntimeProfile } from "../engine/runtime/index.js";
import type { SessionService } from "../engine/session/service.js";

/**
 * A2A **入站**（平台作为 A2A 服务端）的契约测试：Agent Card + JSON-RPC。
 *
 * 锁住的安全边界：没配置就 404（不暴露存在）、没 token 就 401、只认配置里点名的那个 Agent。
 * 锁住的协议行为：message/send → 回 working 任务 → tasks/get 轮询到 completed + 回复文本；
 * v1.0 的方法名（SendMessage / GetTask）与参数形状同样能走通；contextId 续聊落回同一会话。
 */

const TOKEN = "test-token";
const AGENT = "自开发agent";

const servers: ReturnType<typeof createApiServer>[] = [];
const roots: string[] = [];

afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => new Promise<void>((resolve) => server.close(() => resolve()))));
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

interface SessionLike {
  id: string;
  agent: string;
  executionStatus: string;
  lastError?: string;
  activeExecutionId?: string;
  messages: { id: string; role: "user" | "assistant"; text: string; status?: string; executionId?: string; createdAt: string }[];
}

async function startApi(config?: Record<string, unknown>) {
  const root = await mkdtemp(path.join(os.tmpdir(), "a2a-inbound-"));
  roots.push(root);
  if (config) await writeFile(path.join(root, "a2a-inbound.json"), JSON.stringify(config), "utf8");

  const store = new Map<string, SessionLike>();
  const agent = { name: AGENT, displayName: AGENT, description: "平台上的自开发 Agent", root, revision: "rev-1", manifest: { name: AGENT } };
  const agents = {
    agentsRoot: path.join(root, "agents"),
    list: vi.fn().mockResolvedValue([agent]),
    load: vi.fn().mockImplementation(async (name: string) => {
      if (name === AGENT) return agent;
      throw new Error(`Agent not found: ${name}`);
    }),
    currentRevision: vi.fn().mockResolvedValue("rev-1"),
    create: vi.fn(),
    fork: vi.fn(),
    remove: vi.fn(),
  } as unknown as AgentRepository;
  const runtime = { name: "pi", capabilities: () => ({ shell: true, filesystem: true, sessionResume: true, cancel: true }), healthCheck: vi.fn().mockResolvedValue(true) };
  const runtimes = { names: vi.fn().mockReturnValue(["pi"]), has: vi.fn().mockReturnValue(true), get: vi.fn().mockReturnValue(runtime) } as unknown as RuntimeRegistry;
  const sessions = {
    get: vi.fn(async (id: string) => {
      const session = store.get(id);
      if (!session) throw new Error(`Session not found: ${id}`);
      return session;
    }),
    list: vi.fn().mockResolvedValue([]),
    listSummaries: vi.fn().mockResolvedValue([]),
    countByAgent: vi.fn().mockResolvedValue(new Map()),
    create: vi.fn(async (options: Record<string, unknown>) => {
      const session = { id: randomUUID(), ...options, executionStatus: "idle", messages: [] } as unknown as SessionLike;
      store.set(session.id, session);
      return session;
    }),
    startSend: vi.fn(async (id: string, prompt: string) => {
      const session = store.get(id)!;
      const executionId = randomUUID();
      session.messages.push({ id: randomUUID(), role: "user", text: prompt, executionId, status: "running", createdAt: "t" });
      session.executionStatus = "running";
      session.activeExecutionId = executionId;
      return session;
    }),
    abort: vi.fn(async (id: string) => store.get(id)),
  } as unknown as SessionService;
  const runtimeProfile: RuntimeProfile = { provider: "pi", providers: ["pi"], model: "m", capabilities: { shell: true }, timeout_seconds: 3600 };
  const deps = {
    agents, runtimes, runtimeProfile, sessions,
    runtimeRoot: root,
    modelConnections: { list: vi.fn().mockResolvedValue([]), get: vi.fn().mockResolvedValue(null), listForRuntime: vi.fn().mockResolvedValue([]) },
    scheduler: { start: vi.fn(), stop: vi.fn(), register: vi.fn(), unregister: vi.fn(), runNow: vi.fn() },
    scheduleStore: { list: vi.fn().mockResolvedValue([]), get: vi.fn().mockResolvedValue(null), create: vi.fn(), update: vi.fn(), remove: vi.fn() },
  } as unknown as Parameters<typeof createApiServer>[0];

  const server = createApiServer(deps);
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const port = (server.address() as { port: number }).port;
  const base = `http://127.0.0.1:${port}`;
  const rpc = async (method: string, params: unknown, token: string | null = TOKEN) =>
    (await fetch(`${base}/a2a/rpc`, {
      method: "POST",
      headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    })).json() as Promise<{ result?: any; error?: { code: number; message: string } }>;
  return { base, rpc, store, sessions };
}

const enabledConfig = { enabled: true, agent: AGENT, token: TOKEN };

describe("A2A 入站", () => {
  it("没配置就整个不存在：card 与 rpc 都是 404（不泄露端点的存在）", async () => {
    const { base } = await startApi();
    const card = await fetch(`${base}/.well-known/agent-card.json`, { headers: { authorization: `Bearer ${TOKEN}` } });
    expect(card.status).toBe(404);
    const res = await fetch(`${base}/a2a/rpc`, {
      method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${TOKEN}` },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "message/send", params: {} }),
    });
    expect(res.status).toBe(404);
  });

  it("没 token 401；带上 token 拿到的 Agent Card 是裸 JSON（不套 {data} 信封）", async () => {
    const { base } = await startApi({ ...enabledConfig, name: "自开发agent · A2A" });
    expect((await fetch(`${base}/.well-known/agent-card.json`)).status).toBe(401);
    expect((await fetch(`${base}/.well-known/agent-card.json`, { headers: { authorization: "Bearer wrong-token" } })).status).toBe(401);

    const res = await fetch(`${base}/.well-known/agent-card.json`, { headers: { authorization: `Bearer ${TOKEN}` } });
    expect(res.status).toBe(200);
    const card = await res.json() as Record<string, unknown>;
    expect(card.name).toBe("自开发agent · A2A");
    expect(card.url).toBe("/a2a/rpc");
    expect(card.protocolVersion).toBe("0.3.0");
    expect(card.defaultInputModes).toEqual(["text/plain"]);
    expect((card.skills as unknown[]).length).toBeGreaterThan(0);
    expect(card.securitySchemes).toHaveProperty("bearerAuth");
    // 不是 `{data: card}`：A2A 客户端拿到的是 Agent Card 本身。
    expect(card).not.toHaveProperty("data");
  });

  it("message/send → 回 working 任务；tasks/get 轮询到 completed 并带回复文本", async () => {
    const { rpc, store, sessions } = await startApi(enabledConfig);
    const sent = await rpc("message/send", { message: { role: "user", parts: [{ kind: "text", text: "你好，A2A" }], messageId: "m1" } });
    expect(sent.result.kind).toBe("task");
    expect(sent.result.status.state).toBe("working");
    const taskId = sent.result.id as string;
    // 建了新会话，并把文本喂给了它。
    expect(sessions.create).toHaveBeenCalledTimes(1);
    expect(sessions.startSend).toHaveBeenCalledWith(expect.any(String), "你好，A2A");
    const session = [...store.values()][0]!;

    const working = await rpc("tasks/get", { id: taskId });
    expect(working.result.status.state).toBe("working");

    // 模拟那一轮跑完：assistant 消息落进同一 executionId。
    const executionId = session.messages.find((m) => m.role === "user")!.executionId!;
    session.messages.push({ id: "a1", role: "assistant", text: "收到，这是 A2A 回复", status: "completed", executionId, createdAt: "t" });
    session.executionStatus = "succeeded";

    const done = await rpc("tasks/get", { id: taskId });
    expect(done.result.status.state).toBe("completed");
    expect(done.result.artifacts[0].parts[0].text).toBe("收到，这是 A2A 回复");
    expect(done.result.status.message.parts[0].text).toBe("收到，这是 A2A 回复");
  });

  it("v1.0 方法名与参数形状（SendMessage / GetTask、ROLE_USER、无 kind 的 part）同样能走通", async () => {
    const { rpc, store } = await startApi(enabledConfig);
    const sent = await rpc("SendMessage", { message: { role: "ROLE_USER", parts: [{ text: "v1 口径" }], messageId: "m2" } });
    expect(sent.result.kind).toBe("task");
    const taskId = sent.result.id as string;
    const session = [...store.values()][0]!;
    const executionId = session.messages.find((m) => m.role === "user")!.executionId!;
    session.messages.push({ id: "a1", role: "assistant", text: "v1 回复", status: "completed", executionId, createdAt: "t" });
    session.executionStatus = "succeeded";
    const done = await rpc("GetTask", { id: taskId });
    expect(done.result.status.state).toBe("completed");
    expect(done.result.artifacts[0].parts[0].text).toBe("v1 回复");
  });

  it("同一 contextId 续聊落回同一个会话；失败态带错误文本", async () => {
    const { rpc, store, sessions } = await startApi(enabledConfig);
    const first = await rpc("message/send", { message: { role: "user", parts: [{ kind: "text", text: "第一句" }], contextId: "ctx-1" } });
    expect(first.result.contextId).toBe("ctx-1");
    const second = await rpc("message/send", { message: { role: "user", parts: [{ kind: "text", text: "第二句" }], contextId: "ctx-1" } });
    expect(second.result.contextId).toBe("ctx-1");
    expect(sessions.create).toHaveBeenCalledTimes(1);
    expect(sessions.startSend).toHaveBeenCalledTimes(2);
    expect([...store.values()]).toHaveLength(1);

    // 把第二轮打成失败：GetTask 要回 failed 且带原因。
    const session = [...store.values()][0]!;
    session.executionStatus = "failed";
    session.lastError = "模型超时";
    const failed = await rpc("tasks/get", { id: second.result.id });
    expect(failed.result.status.state).toBe("failed");
    expect(failed.result.status.message.parts[0].text).toBe("模型超时");
  });

  it("协议级错误：未知方法 -32601、没文本 -32602、任务不存在 -32001、无 token 401", async () => {
    const { base, rpc } = await startApi(enabledConfig);
    expect(await rpc("Whatever", {})).toMatchObject({ error: { code: -32601 } });
    expect(await rpc("message/send", { message: { role: "user", parts: [{ kind: "text", text: "   " }] } })).toMatchObject({ error: { code: -32602 } });
    expect(await rpc("tasks/get", { id: "no-such-task" })).toMatchObject({ error: { code: -32001 } });
    const unauthorized = await fetch(`${base}/a2a/rpc`, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "message/send", params: {} }),
    });
    expect(unauthorized.status).toBe(401);
  });

  it("CancelTask 走 sessions.abort，任务回 canceled", async () => {
    const { rpc, sessions } = await startApi(enabledConfig);
    const sent = await rpc("message/send", { message: { role: "user", parts: [{ kind: "text", text: "慢慢想" }] } });
    const cancel = await rpc("tasks/cancel", { id: sent.result.id });
    expect(cancel.result.status.state).toBe("canceled");
    expect(sessions.abort).toHaveBeenCalledTimes(1);
  });
});
