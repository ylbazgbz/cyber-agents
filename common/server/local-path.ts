/**
 * 「Agent 说这个路径存在，用户一点却说文件不存在」——路径解析的唯一判定点。
 *
 * 为什么会需要这一层（真实缺陷，不是顺手优化）：
 * Agent 在回答里写的路径有四种常见形态，而 `/api/local-file` 原先只认第一种。
 *
 * 1. `file:///abs/path`        → 剥协议、解码（前端已做，这里再兜一次）
 * 2. `/abs/path`               → 直接用
 * 3. `artifacts/x.png`         → **相对路径**。原子实现直接 400「path must be absolute」，
 *                               而文件其实就在 Agent 工作区里存在。用户看到的是"路径给了、点开说没有"。
 * 4. `/tmp/x.png:12`           → 编辑器行号后缀（Agent 引用代码位置时很常见），
 *                               不剥掉就 `stat` 不到。
 *
 * 这一层只做"把一个可能不完整的路径变成磁盘上真实存在的绝对路径"，**不放宽安全边界**：
 * 调用方仍然只接受回环请求，相对路径的基准目录是**本机的** Agent 工作区（数据来自本机）。
 */

import path from "node:path";
import { stat } from "node:fs/promises";

/** 相对路径的基准候选：Agent 工作区优先，其次是它的上级（`agents/`）与平台检出。 */
export interface PathBases {
  /** 当前 Agent 的工作区绝对路径（`<dataRoot>/agents/<name>`）。 */
  agentRoot?: string;
  /** 数据根下的 `agents/`；Agent 写了 `agents/<other>/x.png` 时用得上。 */
  agentsRoot?: string;
}

/**
 * 编辑器/工具常见的行号或片段后缀：`:12`、`:12:5`、`#L12`。只在**剥掉之后**文件才存在时才剥，
 * 避免把文件名里真有冒号的路径（`a:12` 是合法文件名）改坏。
 */
const LINE_SUFFIX = /(?:[:#](?:L)?\d+(?:[:,-]\d+)*)$/;

/** `file:///…` → 绝对路径；不是 file: 就原样返回。与 UI 的 `media-src.ts` 同一套规则。 */
export function fileUriToPath(input: string): string {
  const trimmed = input.trim();
  if (!/^file:/i.test(trimmed)) return trimmed;
  let rest = trimmed.slice(5);
  if (rest.startsWith("//")) rest = rest.slice(2);
  try {
    rest = decodeURIComponent(rest);
  } catch {
    // 坏掉的百分号编码：留着原样，下面还有"字面 %XX 也试一次"的兜底。
  }
  // Windows 的 `file:///C:/x` 解码后是 `/C:/x`，去掉前导斜杠才是可用的绝对路径。
  if (/^\/[a-zA-Z]:[\\/]/.test(rest)) rest = rest.slice(1);
  return rest;
}

/**
 * 收集一个路径值得尝试的**所有**形态，按"最可能是用户本意"排序。
 *
 * 之所以一次性全给出来，是因为「哪个形态存在」只能由 `stat` 回答，而 agent 写路径时的基准目录
 * 我们并不知道（它可能是工作区相对、可能是 `/tmp` 相对、也可能带了行号）。与其猜一次就报错，
 * 不如挨个 stat 到第一个存在的。
 */
export function pathCandidates(input: string, bases: PathBases = {}): string[] {
  const raw = fileUriToPath(input);
  if (!raw) return [];
  const out: string[] = [];
  const push = (value: string): void => {
    const normalized = path.normalize(value);
    if (normalized && !out.includes(normalized)) out.push(normalized);
  };

  // 剥行号的那一份排前面：`/tmp/x.png:12` 这种，用户点的是文件。
  const withoutLine = raw.replace(LINE_SUFFIX, "");
  const forms = withoutLine !== raw ? [withoutLine, raw] : [raw];

  for (const form of forms) {
    if (path.isAbsolute(form) || path.win32.isAbsolute(form)) {
      push(form);
      // 浏览器语义的 `/artifacts/x.png`：绝对路径只是在**页面上**绝对，对应的是工作区里的
      // `artifacts/x.png`。磁盘上真的没有这个绝对路径时，回落成工作区相对（否则用户看到的
      // 就是“路径在、点开没有”——而文件明明就在工作区里）。
      if (bases.agentRoot) push(path.join(bases.agentRoot, form.replace(/^[\\/]+/, "")));
      continue;
    }
    // 相对路径：`~` 展开（Agent 很爱写 `~/Desktop/x.png`）。
    if (form.startsWith("~/")) {
      if (process.env.HOME) push(path.join(process.env.HOME, form.slice(2)));
      continue;
    }
    // 工作区相对是最常见的（`artifacts/x.png`、`sessions/attachments/…`）。
    if (bases.agentRoot) push(path.join(bases.agentRoot, form));
    if (bases.agentsRoot) push(path.join(bases.agentsRoot, form));
  }
  return out;
}

/** 字面百分号兜底：`100%25.png` 解码失败时，磁盘上可能真的叫 `100%.png`。 */
function literalPercentForms(input: string): string[] {
  if (!/%[0-9a-fA-F]{2}/.test(input)) return [];
  try {
    const decoded = decodeURIComponent(input);
    return decoded === input ? [] : [decoded];
  } catch {
    return [];
  }
}

/**
 * 解析成磁盘上**真实存在**的绝对路径。找不到时抛出的错误里带上试过的所有形态——
 * 用户/Agent 一眼能看出是路径写错了还是文件真没了，而不是一句无信息量的 "file not found"。
 */
export async function resolveExisting(input: string, bases: PathBases = {}): Promise<string> {
  const tried: string[] = [];
  for (const candidate of pathCandidates(input, bases)) {
    tried.push(candidate);
    if (await stat(candidate).catch(() => null)) return candidate;
  }
  // 字面百分号：`file:///tmp/100%25.png` 应当能命中磁盘上的 `100%.png`。
  for (const candidate of literalPercentForms(fileUriToPath(input))) {
    for (const form of pathCandidates(candidate, bases)) {
      if (tried.includes(form)) continue;
      tried.push(form);
      if (await stat(form).catch(() => null)) return form;
    }
  }
  const error = new Error("file not found") as Error & { tried?: string[]; status?: number };
  error.status = 404;
  error.tried = tried;
  throw error;
}
