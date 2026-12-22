import { spawn } from "node:child_process";
import { mkdir, readdir, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { defineTool, type ExtensionAPI, type ExtensionFactory, type ToolCallEventResult } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { readOnlyCommandError, readOnlyScriptError } from "./tool-repeat-guard.js";
import { taskFromPrompt } from "./prompt-envelope.js";

/**
 * 平台在模型开始一轮前自动采集的“任务现场”。
 *
 * 目标不是替代模型做分析，而是把所有领域都会重复确认的工作区事实压成一次轻量采集：
 * 当前目录、顶层结构、Git 分支与未提交状态。代码定位、进程、端口等领域能力留给模型按需调用。
 */
export const PREFLIGHT_ENV = "CYBER_AGENTS_TASK_PREFLIGHT";
export const PREFLIGHT_MAX_CHARS_ENV = "CYBER_AGENTS_TASK_PREFLIGHT_MAX_CHARS";
export const PREFLIGHT_TIMEOUT_ENV = "CYBER_AGENTS_PROBE_TIMEOUT_MS";
export const DEFAULT_PREFLIGHT_MAX_CHARS = 6_000;
/**
 * 探针超时（2026-12-09）。
 *
 * 以前所有探针共用 1.5s，`npm test` / 大仓 `rg` / `git log` 正常也跑不完，模型拿到的是
 * 一句看不出原因的 `Command failed:`，于是当成命令错误反复重试。现在按模式给：
 * 只读侦察 3s、可写会话 15s，可用 {@link PREFLIGHT_TIMEOUT_ENV} 覆盖。
 */
export const DEFAULT_PREFLIGHT_TIMEOUT_MS = 3_000;
export const WRITER_PREFLIGHT_TIMEOUT_MS = 15_000;
export const MAX_PARALLEL_PROBES = 10;

const MAX_PROBE_OUTPUT_CHARS = 4_000;
/**
 * 拼装后的总预算（字节，比 `tool-output-budget` 的 12KB 留余量）。
 *
 * 旧实现先用 12000 字符再用 12KB 字节截一次，两道闸单位不同、互相踩：
 * 10 个探针各 3000 字符时只剩前三个可见，`[完整输出：…]` 指针全被挤掉。
 */
const MAX_TOOL_OUTPUT_BYTES = 11_000;
const MAX_BUFFER = 256 * 1024;

export interface ProbeSpec {
  label?: string;
  command: string;
  args: string[];
  cwd?: string;
}

export interface ProbeResult {
  label: string;
  command: string;
  args: string[];
  ok: boolean;
  output: string;
  /** 输出超过正文上限时，完整正文落在这里；普通小输出没有这个字段。 */
  fullOutputPath?: string;
  durationMs: number;
}

export interface TaskScene {
  workspace: string;
  collectedAt: string;
  branch?: string;
  gitStatus?: string;
  diffStat?: string;
  topLevel?: string[];
  /**
   * 产出目录里的文件快照：`相对路径 → "大小 · 修改时间"`（最近 30 个）。
   *
   * 为什么要有它：`artifacts/`、`sessions/`, `tmp/` 都在 `.gitignore` 里，产出文件既不出现在
   * `git status`，也不是顶层新条目——写进去的东西现场包完全看不见，模型只能自己记或重新 ls。
   */
  outputs?: Record<string, string>;
}

/** 产出目录扫描上限：`artifacts/` 不自动清理，个别 Agent 攒到 GB 级，每轮无界递归会拖慢采集。 */
const MAX_OUTPUT_ENTRIES = 30;
const MAX_OUTPUT_VISITS = 2_000;
const MAX_OUTPUT_DEPTH = 4;

/** `bash -lc "cmd"` / `sh -c "cmd"` → 命令文本。不认的形状返回 undefined（宁缺不猜）。 */
function bashCommandText(args: string[]): string | undefined {
  const index = args.findIndex((arg) => /^-[a-z]*c$/i.test(arg));
  if (index < 0) return undefined;
  const text = args[index + 1];
  return typeof text === "string" && text.trim() ? text.trim() : undefined;
}

/** 纯函数：并行探针只能读现场，不能借助 git/find/sed 顺手改盘。 */
export interface ProbePolicy {
  /**
   * 可写会话允许并行执行任意 argv 命令，包括 node/python/bash。
   * 只读预设必须保持 false，否则 parallel_probe 会绕过 read-only 权限。
   */
  allowWriters?: boolean;
}

/** pi 的工具名不是 PATH 上的可执行文件：放行到 spawn 只会换来一句「找不到命令：read」。 */
const PI_TOOL_NAMES = new Set(["read", "edit", "write"]);

export function probeCommandError(command: string, args: string[], policy: ProbePolicy = {}): string | undefined {
  const name = command.trim();
  if (PI_TOOL_NAMES.has(name)) {
    return `「${name}」是 pi 的工具名，不是可执行命令：并行探针只跑 PATH 上的真实 argv——读文件用 read 工具或 bash -lc "cat <路径>"，写文件用 edit/write 工具`;
  }
  if (policy.allowWriters) return command.trim() ? undefined : "探针命令不能为空";
  // `bash -lc "…"` 是模型最常用的探针形状；以前整类被挡，于是预采集恰好漏掉最常见的一步（git 状态、
  // 端口、pgrep）。现在放行，但**命令文本必须整段只读**：复用 repeat-guard 的同一个判定，不另列白名单。
  if (command === "bash" || command === "sh") {
    const text = bashCommandText(args);
    if (text === undefined) return `${command} 只允许用 -lc/-c 传一段命令`;
    const error = readOnlyScriptError(text);
    if (error) return `bash 探针只允许只读命令：${error}`;
    return undefined;
  }
  // 直接 argv 与 `bash -lc` 共用同一条判定（2026-12-09）。以前这里另有一份 SAFE_COMMANDS 名单
  // （少了 `grep`/`pwd`/`date`）和一份 git 子命令名单（取「第一个非 `-` 参数」），于是
  // `git -C /repo log` 被当成子命令 `/repo` 拒掉，`git branch -D main` 却被放行。
  const error = readOnlyCommandError(command, args);
  if (!error) return undefined;
  if (error.startsWith("不在只读白名单")) return `不允许的探针命令：${command || "(空)"}`;
  return `${command} 探针只允许只读用法：${error}`;
}

/**
 * `parallel_probe` 参数的宽容修复（2026-12-19 审计，14 次 Validation failed）。
 *
 * 模型能自己改对，但每次白跑一轮；这里只做等价归一化、不改意图：
 * - `probes` 被写成 JSON 字符串 → 解析回数组；单个探针对象没包数组 → 包成数组；
 * - 探针缺 `args` → 默认 `[]`；
 * - 探针缺 `command` 但带了 `cmd`（整条 shell 命令）→ 变成 `bash -lc <cmd>`；
 * - 缺 `command` 但 `args` 以 `-c`/`-lc` 开头 → 认定是 `bash`。
 * 其余不动，交给 schema 校验 / `probeCommandError` 报错（如 `command: "read"`）。
 */
export function repairProbeArguments(raw: unknown): unknown {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return raw;
  const input = raw as Record<string, unknown>;
  let probes = input.probes;
  if (typeof probes === "string") {
    try {
      probes = JSON.parse(probes);
    } catch {
      return raw;
    }
  }
  if (probes && typeof probes === "object" && !Array.isArray(probes)) probes = [probes];
  if (!Array.isArray(probes)) return raw;
  const normalized = probes.map((probe) => {
    if (!probe || typeof probe !== "object" || Array.isArray(probe)) return probe;
    const copy: Record<string, unknown> = { ...(probe as Record<string, unknown>) };
    if (copy.args === undefined) copy.args = [];
    if (copy.command === undefined) {
      const cmd = copy.cmd;
      if (typeof cmd === "string" && cmd.trim()) {
        delete copy.cmd;
        copy.command = "bash";
        copy.args = ["-lc", cmd.trim()];
      } else if (
        Array.isArray(copy.args) &&
        (copy.args[0] === "-c" || copy.args[0] === "-lc") &&
        typeof copy.args[1] === "string"
      ) {
        copy.command = "bash";
      }
    }
    return copy;
  });
  return { ...input, probes: normalized };
}

function clip(text: string, max: number): string {
  if (text.length <= max) return text;
  const head = Math.floor(max * 0.75);
  return `${text.slice(0, head)}\n…[已截断 ${text.length - max} 字符]…\n${text.slice(-(max - head))}`;
}

function clipLines(text: string, maxLines: number, maxChars = MAX_PROBE_OUTPUT_CHARS): string {
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  const head = lines.slice(0, maxLines).join("\n").trim();
  const omitted = lines.length > maxLines ? `\n…[另有 ${lines.length - maxLines} 行]` : "";
  return clip(`${head}${omitted}`.trim(), maxChars);
}

/**
 * 探针的工作目录。
 *
 * 2026-12-08：以前硬卡在 Agent 工作区内，于是「去看平台源码树的改动」这类探测一律
 * `cwd 必须位于 Agent 工作区内`——探针白名单本身已经把写盘形状拦住了，这里只防
 * 「随手探到文件系统根」：相对路径按工作区解析，绝对路径原样用，根目录拒。
 */
function probeCwd(root: string, requested?: string): string | undefined {
  const base = path.resolve(root);
  const target = path.resolve(base, requested ?? ".");
  return target === path.parse(target).root ? undefined : target;
}

/** 超时：可用环境变量覆盖；非法值不静默生效。 */
export function resolveProbeTimeoutMs(policy: ProbePolicy = {}, env: NodeJS.ProcessEnv = process.env): number {
  const raw = env[PREFLIGHT_TIMEOUT_ENV]?.trim();
  if (raw) {
    const value = Number(raw);
    if (Number.isInteger(value) && value > 0) return value;
  }
  return policy.allowWriters ? WRITER_PREFLIGHT_TIMEOUT_MS : DEFAULT_PREFLIGHT_TIMEOUT_MS;
}

function probeFailure(spec: ProbeSpec, error: Error, timeoutMs: number): string {
  const code = (error as NodeJS.ErrnoException).code;
  // SIGTERM + killed 就是 execFile 自己的超时：别再把 `Command failed:` 原文扔给模型。
  if (code === "ETIMEDOUT" || error.message.includes("timed out") || (error as { killed?: boolean }).killed) {
    return `超时（>${timeoutMs}ms）——命令被 SIGTERM 中止；只读侦察默认 3s、可写 15s，慢命令请拆小或传 CYBER_AGENTS_PROBE_TIMEOUT_MS`;
  }
  if (code === "ENOENT") return `找不到命令：${spec.command}`;
  if (code === "ENAMETOOLONG" || code === "E2BIG") return `参数过长：${code}`;
  return error.message;
}

interface CapturedChild {
  stdout: string;
  stderr: string;
  error?: NodeJS.ErrnoException;
}

/**
 * 跑一个子进程，**stdin 必须是 ignore**（2026-12-09 实测）。
 *
 * `execFile` 永远给子进程开一条不关闭的 stdin 管道，于是任何「没有文件参数就读 stdin」的命令
 * （`rg` / `grep` / `cat` / `jq` / `sed`）在探针里会一直等到超时：用户看到的是「rg 超时 15s」，
 * 实际它 7ms 就退出了。改用 `spawn` + `stdio: ["ignore", "pipe", "pipe"]`，其余语义
 * （timeout → SIGTERM + `killed`、maxBuffer、AbortSignal）与 execFile 保持一致。
 */
function captureChild(
  command: string,
  args: string[],
  options: { cwd: string; timeout: number; maxBuffer: number; signal?: AbortSignal },
): Promise<CapturedChild> {
  return new Promise((resolve) => {
    let stdout = "";
    let stderr = "";
    let settled = false;
    let timer: NodeJS.Timeout | undefined;
    let child: ReturnType<typeof spawn>;
    const settle = (error?: NodeJS.ErrnoException) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      options.signal?.removeEventListener("abort", onAbort);
      resolve({ stdout, stderr, ...(error ? { error } : {}) });
    };
    const fail = (error: NodeJS.ErrnoException) => {
      if (settled) return;
      if (child && !child.killed) child.kill();
      settle(error);
    };
    function onAbort(): void {
      const error: NodeJS.ErrnoException = new Error("The operation was aborted");
      error.name = "AbortError";
      error.code = "ABORT_ERR";
      fail(error);
    }
    child = spawn(command, args, {
      cwd: options.cwd,
      env: process.env,
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    });
    const overflow = () => {
      const error: NodeJS.ErrnoException = new Error("stdout maxBuffer length exceeded");
      error.code = "ERR_CHILD_PROCESS_STDIO_MAXBUFFER";
      fail(error);
    };
    child.on("error", (error) => fail(error as NodeJS.ErrnoException));
    child.stdout?.on("data", (chunk: Buffer) => {
      stdout += chunk.toString("utf8");
      if (Buffer.byteLength(stdout, "utf8") > options.maxBuffer) overflow();
    });
    child.stderr?.on("data", (chunk: Buffer) => {
      stderr += chunk.toString("utf8");
      if (Buffer.byteLength(stderr, "utf8") > options.maxBuffer) overflow();
    });
    child.on("close", () => settle());
    timer = setTimeout(() => {
      const error: NodeJS.ErrnoException = new Error(`Command failed: ${command} ${args.join(" ")} timed out after ${options.timeout}ms`);
      error.code = "ETIMEDOUT";
      (error as { killed?: boolean }).killed = true;
      fail(error);
    }, options.timeout);
    if (options.signal) {
      if (options.signal.aborted) onAbort();
      else options.signal.addEventListener("abort", onAbort, { once: true });
    }
  });
}

export async function runProbe(
  root: string,
  spec: ProbeSpec,
  signal?: AbortSignal,
  outputDir?: string,
  policy: ProbePolicy = {},
): Promise<ProbeResult> {
  const startedAt = Date.now();
  const cwd = probeCwd(root, spec.cwd);
  const label = spec.label?.trim() || [spec.command, ...spec.args].join(" ");
  if (!cwd) {
    return { label, command: spec.command, args: spec.args, ok: false, output: "cwd 必须是工作区内相对路径或非根目录的绝对路径", durationMs: 0 };
  }
  const rejected = probeCommandError(spec.command, spec.args, policy);
  if (rejected) {
    return { label, command: spec.command, args: spec.args, ok: false, output: rejected, durationMs: 0 };
  }
  // 工作目录不存在时 execFile 报的是 ENOENT，看起来像「命令找不到」，先把话说清楚。
  try {
    if (!(await stat(cwd)).isDirectory()) {
      return { label, command: spec.command, args: spec.args, ok: false, output: `cwd 不是目录：${cwd}`, durationMs: 0 };
    }
  } catch {
    return { label, command: spec.command, args: spec.args, ok: false, output: `cwd 不存在：${cwd}`, durationMs: 0 };
  }
  const timeout = resolveProbeTimeoutMs(policy);
  const { stdout, stderr, error } = await captureChild(spec.command, spec.args, {
    cwd,
    timeout,
    maxBuffer: MAX_BUFFER,
    signal,
  });
  const rawOutput = [stdout, stderr].filter((text) => text?.trim()).join("\n").trim();
  const fallback = error ? probeFailure(spec, error, timeout) : "";
  const output = rawOutput || fallback;
  let fullOutputPath: string | undefined;
  if (outputDir && output.length > MAX_PROBE_OUTPUT_CHARS) {
    fullOutputPath = path.join(outputDir, `${randomUUID()}.log`);
    try {
      await mkdir(outputDir, { recursive: true });
      await writeFile(fullOutputPath, `${output}\n`, "utf8");
    } catch {
      fullOutputPath = undefined;
    }
  }
  return {
    label,
    command: spec.command,
    args: spec.args,
    ok: !error,
    output: clip(output || fallback, MAX_PROBE_OUTPUT_CHARS),
    ...(fullOutputPath ? { fullOutputPath } : {}),
    durationMs: Date.now() - startedAt,
  };
}

export async function executeParallelProbes(
  root: string,
  probes: ProbeSpec[],
  signal?: AbortSignal,
  outputDir?: string,
  policy: ProbePolicy = {},
): Promise<ProbeResult[]> {
  // 超过上限只取前 {@link MAX_PARALLEL_PROBES} 个（2026-12-09 用户要求）：schema 的 maxItems
  // 已经先拦一道，这里是程序化调用的兜底。
  return Promise.all(probes.slice(0, MAX_PARALLEL_PROBES).map((probe) => runProbe(root, probe, signal, outputDir, policy)));
}

/**
 * 拼装工具结果（2026-12-09）。
 *
 * 每个探针的正文共享预算，但**标题与 `[完整输出：…]` 指针永不被截**：
 * 旧实现先按 12000 字符裁整段 body、再交给 tool-output-budget 按 12KB 字节裁，
 * 10 个探针各 3000 字符时只剩前三个探针可见，落盘的完整输出全变成不可达垃圾。
 */
const MAX_RESULT_PROBE_CHARS = 1_200;

export function resultText(results: ProbeResult[]): string {
  const heads = results.map((result) => [
    `### ${result.label}`,
    `$ ${[result.command, ...result.args].join(" ")}`,
    `status: ${result.ok ? "ok" : "failed"} · ${result.durationMs}ms`,
  ].join("\n"));
  const pointers = results.map((result) => (result.fullOutputPath ? `\n[完整输出：${result.fullOutputPath}]` : ""));
  const overhead = heads.reduce((sum, head) => sum + Buffer.byteLength(head, "utf8"), 0)
    + pointers.reduce((sum, pointer) => sum + Buffer.byteLength(pointer, "utf8"), 0)
    + results.length * 2;
  const share = results.length
    ? Math.max(200, Math.floor(Math.max(0, MAX_TOOL_OUTPUT_BYTES - overhead) / results.length))
    : MAX_TOOL_OUTPUT_BYTES;
  return results.map((result, index) => `${heads[index]}\n${clip(result.output || "(无输出)", Math.min(MAX_RESULT_PROBE_CHARS, share))}${pointers[index]}`).join("\n\n");
}

/**
 * 落盘的完整输出目录从不清理会随会话数无限涨：按 mtime 清掉 7 天前的兄弟目录。
 *
 * best-effort：清不掉就算（权限、并发删），不能让探针因为清理失败而失败。
 */
const PROBE_OUTPUT_RETENTION_MS = 7 * 24 * 60 * 60 * 1_000;

async function pruneProbeOutputDirs(parent: string): Promise<void> {
  try {
    const entries = await readdir(parent, { withFileTypes: true });
    const expired = Date.now() - PROBE_OUTPUT_RETENTION_MS;
    await Promise.all(entries.filter((entry) => entry.isDirectory()).map(async (entry) => {
      const target = path.join(parent, entry.name);
      try {
        if ((await stat(target)).mtimeMs < expired) await rm(target, { recursive: true, force: true });
      } catch {
        // 并发删除/权限：忽略。
      }
    }));
  } catch {
    // 目录还不存在：第一次探针正常路径。
  }
}

const parallelProbeTool = (root: string, policy: ProbePolicy = {}) => defineTool({
  name: "parallel_probe",
  label: "parallel_probe",
  description: [
    policy.allowWriters
      ? "默认的批量执行入口。一次并行执行 3–10 个互不依赖的命令（git/rg/sed/node/python/curl 等）。"
      : "默认的批量侦察入口。一次并行执行 3–10 个互不依赖的只读命令（git/rg/sed/ps/ss/curl 等）。",
    "现场包已给出通用事实（git 状态 / 顶层目录 / 产出清单）：不要重复采这几项。",
    "只对任务特有的文件、符号、进程或接口调一次本工具，一次带 3–10 个互不依赖的探针；不要把一个现场拆成多次 bash/read/grep 往返。",
    "每条探针形状：{command, args:[…], label?}；shell 命令写 command:\"bash\", args:[\"-lc\",\"…\"]。每条都必须有 command。",
    policy.allowWriters
      ? "可写会话下本工具不设命令校验（只拦空命令），等于并行 shell：不可逆操作（删库、重置、推送）不要靠它随手跑。"
      : "只读会话下管道右侧也按命令位逐个过白名单，写盘/上传/命令替换会被拒并给出原因。",
  ].join(" "),
  promptSnippet: "Default first move for code/file/ops recon: run 3–10 probes in one call",
  prepareArguments: (raw: unknown) => repairProbeArguments(raw) as never,
  parameters: Type.Object({
    probes: Type.Array(Type.Object({
      label: Type.Optional(Type.String({ description: "Short label for this probe" })),
      command: Type.String({ description: "Read-only executable, e.g. git, rg, ls, sed, ps, ss" }),
      args: Type.Array(Type.String(), { description: "argv array; never a shell string" }),
      cwd: Type.Optional(Type.String({ description: "Optional working directory: relative to the agent workspace, or an absolute path outside it (root '/' is rejected)" })),
    }), { minItems: 1, maxItems: MAX_PARALLEL_PROBES }),
  }),
  async execute(_toolCallId, params, signal) {
    const outputDir = path.join(root, "tmp", "parallel-probe", `${Date.now()}-${randomUUID().slice(0, 8)}`);
    await pruneProbeOutputDirs(path.dirname(outputDir));
    const results = await executeParallelProbes(
      root,
      params.probes,
      signal,
      outputDir,
      policy,
    );
    return {
      content: [{ type: "text" as const, text: resultText(results) }],
      details: { results },
      isError: results.every((result) => !result.ok),
    };
  },
});

export function shouldRunTaskPreflight(prompt: string): boolean {
  const text = prompt.trim();
  if (!text) return false;
  if (/^(ok|okay|hi|hello|你好|谢谢|thanks|thank you|收到|明白)[。！!.\s]*$/i.test(text)) return false;
  if (/^(只回复|只回答|回复我|return only)/i.test(text)) return false;
  return true;
}

export function resolvePreflightMaxChars(env: NodeJS.ProcessEnv = process.env): number {
  const raw = env[PREFLIGHT_MAX_CHARS_ENV]?.trim();
  if (!raw) return DEFAULT_PREFLIGHT_MAX_CHARS;
  const value = Number(raw);
  return Number.isInteger(value) && value >= 1_000 ? value : DEFAULT_PREFLIGHT_MAX_CHARS;
}

/**
 * 产出目录的文件快照（`artifacts/` + 本会话附件目录）。
 *
 * 值里带修改时间而不是只记路径：同名文件改了内容也要能被识别成变化。
 * 遍历有访问上限且按 mtime 倒序截断，因为产出目录不属于 git、没有天然的边界。
 */
async function outputEntries(root: string, sessionId?: string): Promise<Record<string, string>> {
  const targets = [path.join(root, "artifacts")];
  if (sessionId) targets.push(path.join(root, "sessions", "attachments", sessionId));
  const found: { key: string; value: string; mtime: number }[] = [];
  let visited = 0;
  const walk = async (dir: string, depth: number): Promise<void> => {
    if (depth > MAX_OUTPUT_DEPTH || visited >= MAX_OUTPUT_VISITS) return;
    const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      if (entry.name.startsWith(".")) continue;
      if (++visited >= MAX_OUTPUT_VISITS) return;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        await walk(full, depth + 1);
        continue;
      }
      if (!entry.isFile()) continue;
      const info = await stat(full).catch(() => undefined);
      if (!info) continue;
      const size = info.size >= 1024 * 1024 ? `${(info.size / 1_048_576).toFixed(1)}M`
        : info.size >= 1024 ? `${Math.round(info.size / 1024)}K`
          : `${info.size}B`;
      // 时间一律 UTC 原样给出（与时间锚点同一口径），不让模型自己换算。
      const at = info.mtime.toISOString().slice(0, 16).replace("T", " ");
      found.push({ key: path.relative(root, full), value: `${size} · ${at} UTC`, mtime: info.mtime.getTime() });
    }
  };
  for (const dir of targets) await walk(dir, 0);
  found.sort((a, b) => b.mtime - a.mtime);
  return Object.fromEntries(found.slice(0, MAX_OUTPUT_ENTRIES).map(({ key, value }) => [key, value]));
}

async function topLevelEntries(root: string): Promise<string[]> {
  try {
    const entries = await readdir(root, { withFileTypes: true });
    return entries
      .filter((entry) => !["node_modules", ".git"].includes(entry.name))
      .sort((a, b) => a.name.localeCompare(b.name))
      .slice(0, 30)
      .map((entry) => `${entry.name}${entry.isDirectory() ? "/" : ""}`);
  } catch {
    return [];
  }
}

export async function collectTaskScene(root: string, options: { sessionId?: string } = {}): Promise<TaskScene> {
  const probes: ProbeSpec[] = [
    { label: "git status", command: "git", args: ["status", "--short", "--branch", "--untracked-files=normal"] },
    { label: "git diff stat", command: "git", args: ["diff", "--stat"] },
  ];
  const [results, topLevel, outputs] = await Promise.all([
    executeParallelProbes(root, probes),
    topLevelEntries(root),
    outputEntries(root, options.sessionId),
  ]);
  const byLabel = new Map(results.map((result) => [result.label, result]));
  const textOf = (label: string, lines: number) => {
    const result = byLabel.get(label);
    return result?.ok ? clipLines(result.output, lines) || undefined : undefined;
  };
  const status = textOf("git status", 40)?.split("\n") ?? [];
  const branchLine = status[0]?.startsWith("## ") ? status.shift()!.slice(3) : "";
  const branch = branchLine.startsWith("HEAD (no branch)")
    ? undefined
    : branchLine.startsWith("No commits yet on ")
      ? branchLine.slice("No commits yet on ".length) || undefined
      : branchLine.split(/\.\.\.|\s/)[0] || undefined;
  const gitStatus = status.join("\n").trim() || undefined;

  return {
    workspace: root,
    collectedAt: new Date().toISOString(),
    branch,
    gitStatus,
    diffStat: textOf("git diff stat", 20),
    topLevel,
    ...(Object.keys(outputs).length ? { outputs } : {}),
  };
}

export function renderTaskScene(scene: TaskScene, maxChars = DEFAULT_PREFLIGHT_MAX_CHARS): string {
  const lines = [
    "## 任务现场包（平台在模型开始前预采集）",
    "",
    `工作区：\`${scene.workspace}\``,
    `采集时间：${scene.collectedAt}`,
    "",
    "这是平台已经并行查过的通用工作区事实（上面列出的就是全部：git 状态/分支、差异概览、顶层目录、产出清单）——**不要再跑这几项**。",
    "需要额外信息时，只用一次 `parallel_probe` 带 3–10 个针对本任务的互不依赖探针（具体文件、符号、进程、接口；只读会话下只能是只读命令），不要把一个现场拆成多次 bash/read/grep 往返。",
  ];
  if (scene.branch) lines.push("", `### Git 分支`, scene.branch);
  if (scene.gitStatus) lines.push("", "### Git 变更", "```text", scene.gitStatus, "```");
  if (scene.diffStat) lines.push("", "### 未提交差异概览", "```text", scene.diffStat, "```");
  if (scene.topLevel?.length) lines.push("", "### 工作区顶层", scene.topLevel.join("  "));
  const outputs = Object.entries(scene.outputs ?? {});
  if (outputs.length) {
    lines.push("", "### 产出目录（最近 30 个，时间 UTC）", ...outputs.map(([key, value]) => `- \`${key}\` — ${value}`));
  }
  return clip(lines.join("\n"), maxChars);
}

/** 后续回合只发变化项；完整快照留在 scenePath，需要旧细节时按路径读取。 */
export function renderTaskSceneDelta(
  previous: TaskScene,
  current: TaskScene,
  scenePath?: string,
  maxChars = Math.min(DEFAULT_PREFLIGHT_MAX_CHARS, 3_000),
): string {
  const lines = [
    "## 任务现场包增量（平台预采集）",
    "",
    `采集时间：${current.collectedAt}`,
    ...(scenePath ? [`完整现场快照：\`${scenePath}\``] : []),
    "",
    "下面只列出自上次采集后变化的通用工作区事实。未列出的 Git、顶层目录与产出项视为没有变化；需要旧细节时读完整快照。",
  ];
  const changed = (label: string, before: unknown, after: unknown, render: (value: unknown) => string) => {
    if (JSON.stringify(before) === JSON.stringify(after) || after === undefined) return;
    lines.push("", `### ${label}`, render(after));
  };
  changed("Git 分支", previous.branch, current.branch, String);
  changed("Git 变更", previous.gitStatus, current.gitStatus, (value) => ["```text", String(value), "```"].join("\n"));
  changed("未提交差异概览", previous.diffStat, current.diffStat, (value) => ["```text", String(value), "```"].join("\n"));
  changed("工作区顶层", previous.topLevel, current.topLevel, (value) => (value as string[]).join("  "));
  // 产出目录按文件做差：整份重发等于每轮把 30 行再念一遍，而模型只需要知道「哪些是新的」。
  const before = previous.outputs ?? {};
  const after = current.outputs ?? {};
  const added = Object.keys(after).filter((key) => !(key in before));
  const modified = Object.keys(after).filter((key) => key in before && before[key] !== after[key]);
  const removed = Object.keys(before).filter((key) => !(key in after));
  if (added.length || modified.length || removed.length) {
    lines.push("", "### 产出增量（上次采集以来）");
    for (const key of added) lines.push(`- 新增 \`${key}\` — ${after[key]}`);
    for (const key of modified) lines.push(`- 改动 \`${key}\` — ${after[key]}`);
    for (const key of removed) lines.push(`- 删除 \`${key}\``);
  }
  if (lines.length <= 7) lines.push("", "核心现场没有变化。");
  return clip(lines.join("\n"), maxChars);
}

/** 现场包已覆盖的宽泛侦察命令；精确到文件/模式的查询不在这里拦。 */
export function isRedundantReconCommand(command: string): boolean {
  const text = command.replace(/\s+/g, " ").trim();
  if (/^git status(?:\s+(?:--short|-s|--branch))*$/.test(text)) return true;
  if (/^git diff --stat$/.test(text)) return true;
  if (/^ls$/.test(text)) return true;
  return false;
}

export function createTaskPreflightExtension(options: {
  root: string;
  scenePath?: string;
  /** 本会话 id：产出增量要连附件目录一起看，CLI 直跑时没有。 */
  sessionId?: string;
  enabled?: boolean;
  /** 可写会话把 parallel_probe 放开为并行执行器；read-only 保持只读白名单。 */
  allowWriters?: boolean;
  /**
   * 这一轮「每轮会变」的内容往哪儿放（2026-12-08）。
   *
   * 不传就退回到「追加进系统提示」的老行为（CLI / 测试用）。生产路径传一个数组进来：现场包带采集时间，
   * 放进系统提示会让后面全部历史失去前缀缓存，所以由 `volatile-block` 拼进本轮用户消息。
   */
  volatile?: string[];
}): ExtensionFactory {
  const enabled = options.enabled ?? process.env[PREFLIGHT_ENV]?.trim() !== "0";
  return (pi: ExtensionAPI): void => {
    pi.registerTool(parallelProbeTool(options.root, { allowWriters: options.allowWriters }));
    if (!enabled) return;

    /** 老路径（无 `volatile` 时）仍往系统提示追加；新路径只往数组里塞。 */
    const volatile = options.volatile;
    let active = false;
    let previousScene: TaskScene | undefined;
    /** 被判定为「现场包已包含」的命令：结果后补一句提示，不拦。 */
    const pendingHints = new Map<string, string>();
    pi.on("before_agent_start", async (event) => {
      active = false;
      const task = event.messageType === "user" ? taskFromPrompt(event.prompt) : "";
      if (!task || !shouldRunTaskPreflight(task)) return;
      try {
        const scene = await collectTaskScene(options.root, { sessionId: options.sessionId });
        const fullPack = renderTaskScene(scene, resolvePreflightMaxChars());
        if (options.scenePath) {
          await mkdir(path.dirname(options.scenePath), { recursive: true }).catch(() => undefined);
          await writeFile(options.scenePath, `${fullPack}\n`, "utf8").catch(() => undefined);
        }
        const pack = previousScene
          ? renderTaskSceneDelta(previousScene, scene, options.scenePath)
          : fullPack;
        previousScene = scene;
        active = true;
        // **不进系统提示**（2026-12-08）：系统提示是请求的第一条消息，里面任何一个字节每轮变化，
        // 它后面整段历史都无法命中前缀缓存。现场包带「采集时间」，属于每轮必变的部分，
        // 所以交给 `volatile-block` 拼进本轮用户消息（那条消息本来就不在缓存里）。
        if (volatile) volatile.push(pack);
        else return { systemPrompt: `${event.systemPrompt}\n\n${pack}` };
      } catch (error) {
        console.warn(`[preflight] task scene failed: ${error instanceof Error ? error.message : String(error)}`);
        return;
      }
    });

    pi.on("tool_call", (event) => {
      if (!active || (event.toolName !== "bash" && event.toolName !== "powershell")) return undefined;
      const input = event.input as { command?: unknown };
      if (typeof input.command !== "string") return undefined;
      if (!isRedundantReconCommand(input.command)) return undefined;
      // 提醒而不是拒绝（2026-12-07 用户要求给自由）：现场包开头已经查过这项，但模型要刷新也放行。
      pendingHints.set(event.toolCallId, "提示（不拦）：这项宽泛侦察本轮开头已经预采集过，现场包里的 git/目录/进程事实可以直接用；要刷新也没问题。");
      return undefined;
    });

    pi.on("tool_result", (event) => {
      const hint = pendingHints.get(event.toolCallId);
      if (!hint) return undefined;
      pendingHints.delete(event.toolCallId);
      return {
        content: [...event.content, { type: "text" as const, text: hint }],
        ...(event.structuredContent !== undefined ? { structuredContent: event.structuredContent } : {}),
      };
    });
  };
}
