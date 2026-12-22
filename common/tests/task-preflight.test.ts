import { execFile } from "node:child_process";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { afterEach, describe, expect, it } from "vitest";
import {
  collectTaskScene,
  createTaskPreflightExtension,
  DEFAULT_PREFLIGHT_TIMEOUT_MS,
  executeParallelProbes,
  isRedundantReconCommand,
  MAX_PARALLEL_PROBES,
  probeCommandError,
  repairProbeArguments,
  renderTaskScene,
  renderTaskSceneDelta,
  resolveProbeTimeoutMs,
  resultText,
  runProbe,
  shouldRunTaskPreflight,
  WRITER_PREFLIGHT_TIMEOUT_MS,
} from "../engine/runtime/task-preflight.js";
import { USER_TASK_END_MARKER, USER_TASK_MARKER } from "../engine/runtime/prompt-envelope.js";

const execFileAsync = promisify(execFile);
const roots: string[] = [];
/** 与 `task-preflight.ts` 的 `MAX_TOOL_OUTPUT_CHARS` 同尺：拼装后的正文不得越此线。 */
const MAX_RESULT_CHARS_BUDGET = 12_000;

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function workspace(): Promise<string> {
  const root = await mkdtemp(path.join(os.tmpdir(), "task-preflight-"));
  roots.push(root);
  await execFileAsync("git", ["init", "-q"], { cwd: root });
  await writeFile(path.join(root, "package.json"), JSON.stringify({ scripts: { test: "vitest", build: "tsc" } }), "utf8");
  await mkdir(path.join(root, "src"), { recursive: true });
  await writeFile(path.join(root, "src", "index.ts"), "export const answer = 42;\n", "utf8");
  return root;
}

type Handler = (event: any, ctx?: any) => any;

function fakePi() {
  const handlers = new Map<string, Handler[]>();
  const tools: Array<{ name: string }> = [];
  const pi = {
    on(event: string, handler: Handler) {
      handlers.set(event, [...(handlers.get(event) ?? []), handler]);
      return () => undefined;
    },
    registerTool(tool: { name: string }) {
      tools.push(tool);
    },
  };
  const fire = async (event: string, payload: any = {}, ctx?: any) => {
    const values = [];
    for (const handler of handlers.get(event) ?? []) values.push(await handler(payload, ctx));
    return values;
  };
  return { pi, tools, fire };
}

describe("parallel_probe 安全边界", () => {
  it("允许只读探针，拒绝 git/find/sed 的写操作", () => {
    expect(probeCommandError("git", ["status", "--short"])).toBeUndefined();
    expect(probeCommandError("rg", ["-n", "TODO", "src"])).toBeUndefined();
    expect(probeCommandError("git", ["reset", "--hard"])).toMatch(/只读子命令/);
    expect(probeCommandError("sed", ["-i", "s/a/b/", "x"])).toMatch(/原地修改/);
    expect(probeCommandError("find", [".", "-delete"])).toMatch(/删除/);
    expect(probeCommandError("bash", ["-lc", "rm -rf /"])).toMatch(/只读命令/);
    // 以前整类 bash 被挡，而「git status + 端口 + 进程」正是最常要的一次扇出。
    expect(probeCommandError("bash", ["-lc", "git status --short; ss -ltnp | head -5; ps -o pid,cmd -p 1"])).toBeUndefined();
    expect(probeCommandError("bash", ["-lc", "git log --oneline | head -3; echo ok"])).toBeUndefined();
    expect(probeCommandError("bash", ["-lc", "cat a.txt; rm b.txt"])).toMatch(/只读命令/);
    expect(probeCommandError("bash", ["-lc", "git commit -m x"])).toMatch(/只读命令/);
    expect(probeCommandError("bash", ["ls"])).toMatch(/只允许用/);
    // 工具名不是命令：以前一路走到 spawn，只报「找不到命令：read」/「edit」/「write」。
    for (const tool of ["read", "edit", "write"]) {
      expect(probeCommandError(tool, [])).toMatch(/是 pi 的工具名/);
      expect(probeCommandError(tool, [], { allowWriters: true })).toMatch(/是 pi 的工具名/);
      expect(probeCommandError(` ${tool} `, [])).toMatch(/是 pi 的工具名/);
    }
  });

  it("可写会话放开 node 和 bash，只读会话仍由只读白名单约束", () => {
    expect(probeCommandError("node", ["-e", "console.log(1)"], { allowWriters: true })).toBeUndefined();
    expect(probeCommandError("bash", ["-lc", "rm -rf /"], { allowWriters: true })).toBeUndefined();
    expect(probeCommandError("node", ["-e", "console.log(1)"])).toMatch(/不允许的探针命令/);
    expect(probeCommandError("bash", ["-lc", "rm -rf /"])).toMatch(/只读命令/);
  });

  it("放行只读 curl（健康检查、读本地 API），仍拒绝写盘与上传", () => {
    expect(probeCommandError("curl", ["-s", "--max-time", "5", "http://127.0.0.1:8091/api/health"])).toBeUndefined();
    expect(probeCommandError("curl", ["-si", "http://127.0.0.1:8091/api/platform"])).toBeUndefined();
    expect(probeCommandError("bash", ["-lc", "curl -s --max-time 5 http://127.0.0.1:8091/api/health | jq .status"])).toBeUndefined();
    expect(probeCommandError("curl", ["-s", "-o", "/tmp/x.json", "http://127.0.0.1:8091/api/health"])).toMatch(/写盘或上传/);
    expect(probeCommandError("curl", ["-F", "file=@a.txt", "http://x"])).toMatch(/写盘或上传/);
    expect(probeCommandError("curl", ["-d", "@secrets.json", "http://x"])).toMatch(/GET\/HEAD/);
    expect(probeCommandError("curl", ["-X", "DELETE", "http://x"])).toMatch(/只允许 GET\/HEAD/);
    expect(probeCommandError("bash", ["-lc", "curl -s http://x > out.json"])).toMatch(/只读命令/);
  });

  it("cwd 可以是工作区外的绝对路径，但不能是文件系统根", async () => {
    const root = await workspace();
    const outside = await mkdtemp(path.join(os.tmpdir(), "task-preflight-outside-"));
    roots.push(outside);
    await writeFile(path.join(outside, "marker.txt"), "outside\n", "utf8");
    expect((await runProbe(root, { label: "in", command: "ls", args: [] })).ok).toBe(true);
    const escaped = await runProbe(root, { label: "out", command: "cat", args: ["marker.txt"], cwd: outside });
    expect(escaped.ok).toBe(true);
    expect(escaped.output).toContain("outside");
    const rooted = await runProbe(root, { label: "root", command: "ls", args: [], cwd: "/" });
    expect(rooted.ok).toBe(false);
    expect(rooted.output).toMatch(/cwd/);
  });

  it("直接 argv 的 git 探针与 bash 探针同一条判定", () => {
    // 误拒：`git -C <路径>` 是「目录用参数不用 cd」那个习惯的标准写法。
    expect(probeCommandError("git", ["-C", "/repo", "log", "--oneline"])).toBeUndefined();
    expect(probeCommandError("git", ["--no-pager", "log", "-3"])).toBeUndefined();
    expect(probeCommandError("git", ["config", "--get", "user.name"])).toBeUndefined();
    // 越权：子命令在白名单，flag 是写。
    expect(probeCommandError("git", ["branch", "-D", "main"])).toMatch(/只读/);
    expect(probeCommandError("git", ["remote", "add", "origin", "git@x:y"])).toMatch(/只读/);
    expect(probeCommandError("git", ["tag", "-d", "v1"])).toMatch(/只读/);
    expect(probeCommandError("git", ["stash", "drop"])).toMatch(/只读/);
    // 管道右侧同样是命令。
    expect(probeCommandError("bash", ["-lc", "ls | rm -f keep.txt"])).toMatch(/只读命令/);
    expect(probeCommandError("bash", ["-lc", "echo x | tee out.txt"])).toMatch(/只读命令/);
    expect(probeCommandError("bash", ["-lc", "sed -n 1,5p f | sh"])).toMatch(/只读命令/);
    expect(probeCommandError("bash", ["-lc", "ss -ltnp | grep 8091"])).toBeUndefined();
  });

  it("超时按模式给，失败文案能看出是超时", async () => {
    const root = await workspace();
    // `sleep` 不在只读白名单，可写会话才跑得起来；可写会话的默认超时是 15s，这里显式压到 200ms。
    const previous = process.env.CYBER_AGENTS_PROBE_TIMEOUT_MS;
    process.env.CYBER_AGENTS_PROBE_TIMEOUT_MS = "200";
    try {
      expect(resolveProbeTimeoutMs({}, {})).toBe(DEFAULT_PREFLIGHT_TIMEOUT_MS);
      expect(resolveProbeTimeoutMs({ allowWriters: true }, {})).toBe(WRITER_PREFLIGHT_TIMEOUT_MS);
      expect(resolveProbeTimeoutMs({}, { CYBER_AGENTS_PROBE_TIMEOUT_MS: "7000" })).toBe(7000);
      expect(resolveProbeTimeoutMs({}, { CYBER_AGENTS_PROBE_TIMEOUT_MS: "abc" })).toBe(DEFAULT_PREFLIGHT_TIMEOUT_MS);
      const result = await runProbe(root, { label: "slow", command: "sleep", args: ["2"] }, undefined, undefined, { allowWriters: true });
      expect(result.ok).toBe(false);
      expect(result.output).toMatch(/超时/);
      expect(result.output).not.toMatch(/Command failed/);
    } finally {
      if (previous === undefined) delete process.env.CYBER_AGENTS_PROBE_TIMEOUT_MS;
      else process.env.CYBER_AGENTS_PROBE_TIMEOUT_MS = previous;
    }
  });

  it("不读 stdin：没有文件参数的探针不会被管道拖到超时", async () => {
    const root = await workspace();
    // 2026-12-09 实测：`execFile` 给子进程开一条永不关闭的 stdin 管道，`rg`/`cat` 不带文件参数时
    // 实际在读 stdin，探针里全部卡到超时（用户看到「rg 超时 15s」，而它真身只要 7ms）。
    const cat = await runProbe(root, { label: "cat-stdin", command: "cat", args: [] });
    expect(cat.ok).toBe(true);
    expect(cat.durationMs).toBeLessThan(2_000);
    const rg = await runProbe(root, { label: "rg-no-path", command: "rg", args: ["-i", "answer", "-l"] });
    expect(rg.ok).toBe(true);
    expect(rg.output).toContain("index.ts");
    expect(rg.durationMs).toBeLessThan(2_000);
  });

  it("cwd 支持工作区相对路径，不存在的目录给出明确理由", async () => {
    const root = await workspace();
    const relative = await runProbe(root, { label: "rel", command: "ls", args: [], cwd: "src" });
    expect(relative.ok).toBe(true);
    expect(relative.output).toContain("index.ts");
    const missing = await runProbe(root, { label: "miss", command: "ls", args: [], cwd: "nope" });
    expect(missing.ok).toBe(false);
    expect(missing.output).toMatch(/cwd 不存在/);
  });

  it("超过上限只取前 10 个，不报错也不静默变多", async () => {
    const root = await workspace();
    const probes = Array.from({ length: MAX_PARALLEL_PROBES + 2 }, (_, index) => ({ label: `p${index}`, command: "pwd", args: [] }));
    const results = await executeParallelProbes(root, probes);
    expect(results).toHaveLength(MAX_PARALLEL_PROBES);
    expect(results.every((result) => result.ok)).toBe(true);
    expect(results.map((result) => result.label)).toEqual(
      probes.slice(0, MAX_PARALLEL_PROBES).map((probe) => probe.label),
    );
  });

  it("多探针时每个探针都可见、完整输出指针不被挤掉", async () => {
    const results = Array.from({ length: MAX_PARALLEL_PROBES }, (_, index) => ({
      label: `probe-${index}`,
      command: "cat",
      args: ["big.log"],
      ok: true,
      output: "y".repeat(3_000),
      fullOutputPath: `/tmp/full-${index}.log`,
      durationMs: 1,
    }));
    const text = resultText(results);
    for (let index = 0; index < results.length; index += 1) {
      expect(text).toContain(`### probe-${index}`);
      expect(text).toContain(`[完整输出：/tmp/full-${index}.log]`);
    }
    expect(text.length).toBeLessThanOrEqual(MAX_RESULT_CHARS_BUDGET);
  });

  it("管道绕过已经被堵住：只读探针真的删不了文件", async () => {
    const root = await workspace();
    const keep = path.join(root, "keep.txt");
    await writeFile(keep, "keep\n", "utf8");
    // 2026-12-09 评审实测：这两条以前真的把文件删了。
    const piped = await runProbe(root, { label: "pipe", command: "bash", args: ["-lc", "ls | rm -f keep.txt"] });
    expect(piped.ok).toBe(false);
    expect(piped.output).toMatch(/只读命令/);
    const xargs = await runProbe(root, { label: "xargs", command: "bash", args: ["-lc", "rg keep . | xargs rm -f"] });
    expect(xargs.ok).toBe(false);
    expect(await readFile(keep, "utf8")).toBe("keep\n");
    // 裸 grep 以前被白名单挡在门外。
    expect(probeCommandError("grep", ["-n", "keep", "keep.txt"])).toBeUndefined();
  });

  it("真实并行执行并把失败隔离在单个探针里", async () => {
    const root = await workspace();
    const results = await Promise.all([
      runProbe(root, { label: "status", command: "git", args: ["status", "--short"] }),
      runProbe(root, { label: "package", command: "cat", args: ["package.json"] }),
      runProbe(root, { label: "blocked", command: "git", args: ["reset", "--hard"] }),
    ]);
    expect(results[0]!.ok).toBe(true);
    expect(results[0]!.output).toContain("package.json");
    expect(results[1]!.output).toContain('"scripts"');
    expect(results[2]!.ok).toBe(false);
    expect(results[2]!.output).toMatch(/只读子命令/);
  });

  it("超过单条上限的探针正文落盘并回传路径", async () => {
    const root = await workspace();
    const big = path.join(root, "big.log");
    await writeFile(big, "x".repeat(8_000), "utf8");
    const result = await runProbe(root, { label: "big", command: "cat", args: [big] }, undefined, path.join(root, "tmp", "probes"));
    expect(result.output.length).toBeLessThan(8_000);
    expect(result.fullOutputPath).toBeTruthy();
    expect(await readFile(result.fullOutputPath!, "utf8")).toContain("x".repeat(1_000));
  });
});

describe("任务现场包", () => {
  it("只采集通用工作区事实，并渲染成有边界的现场包", async () => {
    const root = await workspace();
    const scene = await collectTaskScene(root);
    const pack = renderTaskScene(scene, 6_000);
    expect(scene.gitStatus).toContain("package.json");
    expect(scene.topLevel).toContain("src/");
    expect(scene).not.toHaveProperty("packageScripts");
    expect(scene).not.toHaveProperty("recentCommits");
    expect(scene).not.toHaveProperty("locatedPaths");
    expect(scene).not.toHaveProperty("processes");
    expect(scene).not.toHaveProperty("ports");
    expect(pack).toContain("任务现场包");
    expect(pack).toContain("parallel_probe");
    expect(pack).toContain("Git 变更");
    expect(pack).not.toContain("最近提交");
    expect(pack).not.toContain("package scripts");
    expect(pack).not.toContain("可能的代码位置");
    expect(pack).not.toContain("高占用进程");
    expect(pack).not.toContain("监听端口");
    expect(pack.length).toBeLessThanOrEqual(6_000);
  });

  it("现场包已覆盖的通用事实不再要求重跑一次（2026-12-10 评审）", async () => {
    // 以前现场包写着「已采集」，紧跟着又让「首轮默认再用一次 parallel_probe」——已采过的 git status /
    // 顶层目录 / 产出清单被诱导再跑一遍，多一轮往返而且拿到的是同一份事实。
    const root = await workspace();
    const pack = renderTaskScene(await collectTaskScene(root), 6_000);
    expect(pack).not.toContain("首轮默认再用一次");
    expect(pack).toContain("不要再跑");
    expect(pack).toContain("parallel_probe");
  });

  it("采集产出目录，增量里只列新增与改动", async () => {
    const root = await workspace();
    await mkdir(path.join(root, "artifacts"), { recursive: true });
    await writeFile(path.join(root, "artifacts", "report.md"), "# 报告\n", "utf8");
    const first = await collectTaskScene(root, { sessionId: "s1" });
    // 产出目录不进 git，只能靠单独采集：没有 outputs 就等于模型看不见自己写了什么。
    expect(Object.keys(first.outputs ?? {})).toContain("artifacts/report.md");
    expect(renderTaskScene(first, 6_000)).toContain("产出目录");

    await writeFile(path.join(root, "artifacts", "report.md"), "# 报告 v2\n", "utf8");
    await writeFile(path.join(root, "artifacts", "chart.png"), "x", "utf8");
    const second = await collectTaskScene(root, { sessionId: "s1" });
    const delta = renderTaskSceneDelta(first, second, "/tmp/task-scene.md");
    expect(delta).toContain("产出增量");
    expect(delta).toContain("新增 `artifacts/chart.png`");
    expect(delta).toContain("改动 `artifacts/report.md`");
    // 没变化的产出不得重发：否则等于每轮把整份产出清单再念一遍。
    expect(delta).not.toContain("新增 `artifacts/report.md`");
  });

  it("没有产出目录时不凭空造出那一段", async () => {
    const root = await workspace();
    const scene = await collectTaskScene(root);
    expect(scene.outputs).toBeUndefined();
    expect(renderTaskScene(scene, 6_000)).not.toContain("产出目录");
    expect(renderTaskSceneDelta(scene, scene, "/tmp/task-scene.md")).not.toContain("产出增量");
  });

  it("首轮全量，后续只发变化项并保留完整快照路径", async () => {
    const root = await workspace();
    const first = await collectTaskScene(root);
    const second = {
      ...first,
      collectedAt: new Date().toISOString(),
      gitStatus: `${first.gitStatus ?? ""}\n M src/index.ts`,
    };
    const delta = renderTaskSceneDelta(first, second, "/tmp/task-scene.md");
    expect(delta).toContain("任务现场包增量");
    expect(delta).toContain("完整现场快照");
    expect(delta).toContain("Git 变更");
    expect(delta).toContain("src/index.ts");
    expect(delta).not.toContain("最近提交");
  });

  it("简单寒暄不采集，真实任务采集", () => {
    expect(shouldRunTaskPreflight("只回复 OK，不要调用工具。")).toBe(false);
    expect(shouldRunTaskPreflight("你好")).toBe(false);
    expect(shouldRunTaskPreflight("部署")).toBe(true);
    expect(shouldRunTaskPreflight("看看启动为什么慢")).toBe(true);
  });

  it("现场包已覆盖的宽泛侦察被拦，具体查询继续放行", () => {
    expect(isRedundantReconCommand("git status --short")).toBe(true);
    expect(isRedundantReconCommand("git diff --stat")).toBe(true);
    expect(isRedundantReconCommand("ls")).toBe(true);
    expect(isRedundantReconCommand("rg --files")).toBe(false);
    expect(isRedundantReconCommand("ps -eo pid,comm")).toBe(false);
    expect(isRedundantReconCommand("ss -ltn")).toBe(false);
    expect(isRedundantReconCommand("git diff src/a.ts")).toBe(false);
    expect(isRedundantReconCommand("rg TODO src")).toBe(false);
    expect(isRedundantReconCommand("cat src/a.ts")).toBe(false);
  });

  it("Pi 扩展会注册 parallel_probe，并按生产路径把现场包放进本轮易变段", async () => {
    const root = await workspace();
    const harness = fakePi();
    const volatile: string[] = [];
    createTaskPreflightExtension({ root, scenePath: path.join(root, "task-scene.md"), volatile })(harness.pi as never);
    expect(harness.tools.map((tool) => tool.name)).toContain("parallel_probe");
    const probe = harness.tools.find((tool) => tool.name === "parallel_probe") as any;
    expect(probe.description).toContain("默认的批量侦察入口");
    expect(probe.description).toContain("3–10");
    expect(probe.description).toContain("不要把一个现场拆成多次 bash/read/grep 往返");
    expect(probe.promptGuidelines).toBeUndefined();
    expect(probe.parameters.properties.probes.maxItems).toBe(MAX_PARALLEL_PROBES);
    expect(MAX_PARALLEL_PROBES).toBe(10);

    const [result] = await harness.fire("before_agent_start", {
      messageType: "user",
      prompt: `SYSTEM\n\n${USER_TASK_MARKER}\n\n看看启动为什么慢\n\n${USER_TASK_END_MARKER}`,
      systemPrompt: "SYSTEM",
    });
    expect(result).toBeUndefined();
    expect(volatile[0]).toContain("任务现场包");

    const [delta] = await harness.fire("before_agent_start", {
      messageType: "user",
      prompt: `SYSTEM\n\n${USER_TASK_MARKER}\n\n再看看启动为什么慢\n\n${USER_TASK_END_MARKER}`,
      systemPrompt: "SYSTEM",
    });
    expect(delta).toBeUndefined();
    expect(volatile.at(-1)).toContain("任务现场包增量");

    const [hinted] = await harness.fire("tool_call", {
      toolName: "bash",
      toolCallId: "tc-1",
      input: { command: "git status --short" },
    });
    expect(hinted).toBeUndefined();
    const [nudged] = await harness.fire("tool_result", {
      toolName: "bash",
      toolCallId: "tc-1",
      input: { command: "git status --short" },
      content: [{ type: "text", text: " M a.ts" }],
    });
    expect(nudged.content.at(-1).text).toContain("已经预采集过");
    const [allowed] = await harness.fire("tool_call", {
      toolName: "bash",
      toolCallId: "tc-2",
      input: { command: "cat src/index.ts" },
    });
    expect(allowed).toBeUndefined();

    const beforeHello = volatile.length;
    await harness.fire("before_agent_start", {
      messageType: "user",
      prompt: `SYSTEM\n\n${USER_TASK_MARKER}\n\nhello\n\n${USER_TASK_END_MARKER}`,
      systemPrompt: "SYSTEM",
    });
    expect(volatile).toHaveLength(beforeHello);
  });
});

describe("repairProbeArguments", () => {
  it("probes 是 JSON 字符串 / 单个对象 → 归一化成数组", () => {
    const probes = [{ command: "bash", args: ["-lc", "ls"], label: "列目录" }];
    expect(repairProbeArguments({ probes: JSON.stringify(probes) })).toEqual({ probes });
    expect(repairProbeArguments({ probes: probes[0] })).toEqual({ probes });
  });

  it("探针缺 args → 默认 []；缺 command 但带 cmd → bash -lc", () => {
    expect(repairProbeArguments({ probes: [{ command: "rg" }] })).toEqual({ probes: [{ command: "rg", args: [] }] });
    expect(repairProbeArguments({ probes: [{ cmd: "curl -s http://127.0.0.1:8091/api/health" }] })).toEqual({
      probes: [{ command: "bash", args: ["-lc", "curl -s http://127.0.0.1:8091/api/health"] }],
    });
  });

  it("缺 command 但 args 以 -c/-lc 开头 → 认定 bash；其余不动，交给校验", () => {
    expect(repairProbeArguments({ probes: [{ args: ["-lc", "ls -la"] }] })).toEqual({
      probes: [{ command: "bash", args: ["-lc", "ls -la"] }],
    });
    expect(repairProbeArguments({ probes: [{ args: ["-n", "x", "a.ts"], label: "搜" }] })).toEqual({
      probes: [{ args: ["-n", "x", "a.ts"], label: "搜" }],
    });
    expect(repairProbeArguments({ probes: [{ command: "read", path: "/tmp/a" }] })).toEqual({
      probes: [{ command: "read", path: "/tmp/a", args: [] }],
    });
  });

  it("非对象 / 非法 JSON 字符串原样返回", () => {
    expect(repairProbeArguments(null)).toBeNull();
    expect(repairProbeArguments("x")).toBe("x");
    const bad = { probes: "[not json" };
    expect(repairProbeArguments(bad)).toEqual(bad);
  });
});
