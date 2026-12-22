import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createJobRoutes, type JobRouteDeps } from "../server/routes/jobs.js";
import { FileJobStateStore } from "../engine/job/state.js";
import { FileJobStore } from "../engine/job/store.js";
import type { JobDefinition } from "../engine/job/types.js";

/**
 * `GET /api/jobs/:id/tail` —— 抽屉里那条「活日志」（用户 2026-12-03）。
 *
 * 三道关都要钉住：只给本机、agent 必须对得上、路径只从登记里取。少一道，这条只读接口
 * 就变成「任意文件读」（它读的东西在 `runtime/jobs/` 与子会话目录里）。
 */

const SESSION = "11111111-2222-3333-4444-555555555555";
const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) {
    try { rmSync(dir, { recursive: true, force: true }); } catch { /* best-effort */ }
  }
});

function root(): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), "job-tail-route-"));
  dirs.push(dir);
  return dir;
}

function makeJob(overrides: Partial<JobDefinition> = {}): JobDefinition {
  return {
    id: "job-1",
    agent: "测试agent",
    sessionId: SESSION,
    title: "打 Windows 包",
    wait: {},
    expiresAt: "2026-12-01T00:00:00Z",
    enabled: true,
    createdAt: "2026-10-24T00:00:00Z",
    origin: "agent",
    ...overrides,
  };
}

function harness(setup: (dir: string, store: FileJobStore, state: FileJobStateStore) => Promise<void>, options: { jobsDir?: boolean } = {}) {
  const base = root();
  const jobsDir = path.join(base, "jobs");
  mkdirSync(jobsDir, { recursive: true });
  const store = new FileJobStore(base);
  const state = new FileJobStateStore(base);
  const deps = {
    jobWaiter: { list: async () => [] } as never,
    jobStore: store,
    jobState: state,
    sessions: {} as never,
    ...(options.jobsDir === false ? {} : { jobsDir }),
  } satisfies JobRouteDeps;
  const route = createJobRoutes(deps).find((entry) => entry.method === "GET" && entry.path === "/api/jobs/:id/tail")!;
  return {
    base,
    jobsDir,
    store,
    state,
    route,
    call: async (id: string, query = "", remote = "127.0.0.1") => {
      const url = new URL(`http://localhost/api/jobs/${id}/tail${query ? `?${query}` : ""}`);
      return (await route.handler({
        url,
        params: { id },
        request: { socket: { remoteAddress: remote } } as never,
      })) as Record<string, unknown>;
    },
    setup,
  };
}

describe("GET /api/jobs/:id/tail", () => {
  it("托管命令：给日志的行，并带着光标交给下一回", async () => {
    const h = harness(() => Promise.resolve());
    await h.store.create(makeJob({ command: { run: "echo hi" } }));
    await h.state.update("job-1", { phase: "running", logPath: path.join(h.jobsDir, "job-1.log") });
    writeFileSync(path.join(h.jobsDir, "job-1.log"), "第一行\n第二行\n", "utf8");

    const first = await h.call("job-1", "agent=测试agent");
    expect(first.kind).toBe("log");
    expect(first.chunks).toEqual([{ t: "line", text: "第一行" }, { t: "line", text: "第二行" }]);
    expect(first.done).toBe(false);

    const second = await h.call("job-1", `agent=测试agent&cursor=${encodeURIComponent(String(first.cursor))}`);
    expect(second.chunks).toEqual([]);
  });

  it("终态带 done / 退出码：抽屉据此停轮询并说「已结束」", async () => {
    const h = harness(() => Promise.resolve());
    await h.store.create(makeJob({ command: { run: "false" } }));
    await h.state.update("job-1", { phase: "failed", exitCode: 1, detail: "退出码 1", logPath: path.join(h.jobsDir, "job-1.log") });
    writeFileSync(path.join(h.jobsDir, "job-1.log"), "boom\n", "utf8");

    const result = await h.call("job-1", "agent=测试agent");
    expect(result).toMatchObject({ done: true, phase: "failed", exitCode: 1, detail: "退出码 1" });
  });

  it("子代理：给子会话目录下的投影，不需要 logPath", async () => {
    const h = harness(() => Promise.resolve());
    const sessionDir = path.join(h.base, "sessions", "subagents", "abc.数文件");
    mkdirSync(sessionDir, { recursive: true });
    writeFileSync(path.join(sessionDir, "2026-12-03_x.jsonl"), `${JSON.stringify({
      type: "message",
      id: "m1",
      timestamp: "2026-12-03T00:00:00Z",
      message: { role: "assistant", content: [{ type: "text", text: "我去数一下" }] },
    })}\n`, "utf8");
    await h.store.create(makeJob({ subagent: true, subagentSession: { dir: sessionDir } }));
    await h.state.update("job-1", { phase: "running" });

    const result = await h.call("job-1", "agent=测试agent");
    expect(result.kind).toBe("transcript");
    expect(result.chunks).toEqual([{ t: "say", text: "我去数一下" }]);
    expect(result.done).toBe(false);
  });

  it("子代理刚派出去、目录还没建：回空一屏（不是 404），界面继续轮询", async () => {
    const h = harness(() => Promise.resolve());
    await h.store.create(makeJob({ subagent: true, subagentSession: { dir: path.join(h.base, "not-yet") } }));
    await h.state.update("job-1", { phase: "running" });
    const result = await h.call("job-1", "agent=测试agent");
    expect(result).toMatchObject({ kind: "transcript", chunks: [], done: false });
  });

  it("纯等待型任务（没有命令、没有日志）→ 400 job_no_log，界面据此说「这条没有日志」", async () => {
    const h = harness(() => Promise.resolve());
    await h.store.create(makeJob({ wait: { after: "30m" } }));
    await h.state.update("job-1", { phase: "pending" });
    await expect(h.call("job-1", "agent=测试agent")).rejects.toMatchObject({ status: 400, code: "job_no_log" });
  });

  it("非本机请求 → 403（这条通路能读平台写下的文件）", async () => {
    const h = harness(() => Promise.resolve());
    await h.store.create(makeJob({ command: { run: "echo hi" } }));
    await h.state.update("job-1", { phase: "running", logPath: path.join(h.jobsDir, "job-1.log") });
    writeFileSync(path.join(h.jobsDir, "job-1.log"), "x\n", "utf8");
    await expect(h.call("job-1", "", "192.168.1.9")).rejects.toMatchObject({ status: 403 });
  });

  it("agent 对不上 → 403（别的 Agent 不能借这条通路读别人的活）", async () => {
    const h = harness(() => Promise.resolve());
    await h.store.create(makeJob({ command: { run: "echo hi" } }));
    await h.state.update("job-1", { phase: "running", logPath: path.join(h.jobsDir, "job-1.log") });
    writeFileSync(path.join(h.jobsDir, "job-1.log"), "x\n", "utf8");
    await expect(h.call("job-1", "agent=别人")).rejects.toMatchObject({ status: 403 });
  });

  it("任务不存在 → 404", async () => {
    const h = harness(() => Promise.resolve());
    await expect(h.call("nope")).rejects.toMatchObject({ status: 404 });
  });

  it("日志路径被写到 jobsDir 外面 → 当作没有日志（不当任意文件读）", async () => {
    const h = harness(() => Promise.resolve());
    const outside = path.join(h.base, "secret.txt");
    writeFileSync(outside, "不该被读到\n", "utf8");
    await h.store.create(makeJob({ command: { run: "echo hi" } }));
    await h.state.update("job-1", { phase: "running", logPath: outside });
    await expect(h.call("job-1", "agent=测试agent")).rejects.toMatchObject({ status: 400, code: "job_no_log" });
  });

  it("没有 jobsDir（测试构造的 deps）时只认状态里落盘的 logPath", async () => {
    const h = harness(() => Promise.resolve(), { jobsDir: false });
    const file = path.join(h.base, "logs", "job-1.log");
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, "ok\n", "utf8");
    await h.store.create(makeJob({ command: { run: "echo hi" } }));
    await h.state.update("job-1", { phase: "running", logPath: file });
    const result = await h.call("job-1", "agent=测试agent");
    expect(result.chunks).toEqual([{ t: "line", text: "ok" }]);
  });
});
