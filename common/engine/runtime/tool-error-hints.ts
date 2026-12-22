import { readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import type { ExtensionAPI, ToolResultEvent, ToolResultEventResult } from "@earendil-works/pi-coding-agent";
import { commandBaseDir } from "./tool-read-guard.js";

/**
 * 工具失败后的「指路」提示（2026-12-19 审计）。
 *
 * 只给两类高频失败补一句可执行的下一步，不改工具本身的报错、不改变 isError：
 *
 * 1. `edit` 找不到 oldText（52/66 次 edit 报错）：pi 的原话只让人「逐字匹配」，模型不知道差在哪，
 *    往往整段重读文件再来一次。这里给出**最接近的那一行 + 行号**，让它只重 read 一处就能改对。
 * 2. `read` 路径 ENOENT（17 次）：多数是文件名/目录猜错。这里把父目录里现有的条目（或近似名字）
 *    列出来，替代模型再去跑一次 `ls`。
 *
 * 挂钩子之前先查重（提示已存在则不追加）；读不到文件 / 解析不出形状就返回 `undefined`。
 */

function textOf(content: Array<{ type?: unknown; text?: unknown }>): string {
  return content
    .filter((item) => item.type === "text" && typeof item.text === "string")
    .map((item) => item.text as string)
    .join("\n");
}

function normalizeLine(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

/** 粗略相似度：整行相等 = 1；子串 = 0.8+；否则按双字符集合的 Dice 系数（去掉空白后）。 */
export function lineSimilarity(left: string, right: string): number {
  const a = normalizeLine(left);
  const b = normalizeLine(right);
  if (!a || !b) return 0;
  if (a === b) return 1;
  if (a.length >= 4 && b.length >= 4 && (a.includes(b) || b.includes(a))) {
    return 0.8 + 0.2 * (Math.min(a.length, b.length) / Math.max(a.length, b.length));
  }
  const grams = (text: string): Map<string, number> => {
    const packed = text.replace(/\s+/g, "");
    const out = new Map<string, number>();
    for (let index = 0; index < packed.length - 1; index += 1) {
      const gram = packed.slice(index, index + 2);
      out.set(gram, (out.get(gram) ?? 0) + 1);
    }
    return out;
  };
  const ga = grams(a);
  const gb = grams(b);
  let overlap = 0;
  let totalA = 0;
  let totalB = 0;
  for (const count of ga.values()) totalA += count;
  for (const count of gb.values()) totalB += count;
  for (const [gram, count] of ga) overlap += Math.min(count, gb.get(gram) ?? 0);
  if (!totalA || !totalB) return 0;
  return (2 * overlap) / (totalA + totalB);
}

function clipText(text: string, max: number): string {
  const flat = normalizeLine(text);
  return flat.length <= max ? flat : `${flat.slice(0, max - 1)}…`;
}

/** 找出文件中与 `needle` 最接近的一行（1-based 行号）。阈值以下返回 undefined。 */
export function nearestLine(fileText: string, needle: string): { line: number; text: string; score: number } | undefined {
  const needleFirst = needle.split("\n").find((line) => line.trim().length > 0) ?? needle;
  if (!normalizeLine(needleFirst)) return undefined;
  let best: { line: number; text: string; score: number } | undefined;
  const lines = fileText.split("\n");
  for (let index = 0; index < lines.length; index += 1) {
    const score = lineSimilarity(lines[index]!, needleFirst);
    if (!best || score > best.score) best = { line: index + 1, text: lines[index]!, score };
  }
  if (!best || best.score < 0.45) return undefined;
  return best;
}

interface EditEntry {
  oldText?: unknown;
  newText?: unknown;
}

function editEntries(input: Record<string, unknown>): EditEntry[] {
  if (Array.isArray(input.edits)) {
    return input.edits.filter((entry): entry is EditEntry => typeof entry === "object" && entry !== null) as EditEntry[];
  }
  if (typeof input.oldText === "string" || typeof input.newText === "string") {
    return [{ oldText: input.oldText, newText: input.newText }];
  }
  return [];
}

/**
 * 给 `edit` 失败补一句下一步。`readFile` 由调用方注入（便于测试）。
 *
 * 认的输出形态来自 pi 的 edit-diff：`Could not find edits[i] in <path>…` / `Could not find the
 * exact text in <path>…` / `Found N occurrences of …` / `edits[a] and edits[b] overlap …` /
 * `No changes made to <path>…`。
 */
export function editFailureHint(
  input: Record<string, unknown>,
  output: string,
  readFile: (absolutePath: string) => string | undefined,
  cwd?: string,
): string | undefined {
  const filePath = typeof input.path === "string" ? input.path : undefined;
  if (!filePath) return undefined;
  const absolute = path.isAbsolute(filePath) ? filePath : path.resolve(cwd ?? process.cwd(), filePath);
  const entries = editEntries(input);
  const content = readFile(absolute);

  if (/No changes made/i.test(output)) {
    return "提示：newText 与 oldText 相同，先 read 确认目标原文再改。";
  }
  if (/overlap/i.test(output)) {
    return "提示：同一批 edits 的区间重叠——合并成一条，或拆成互不重叠的 edits。";
  }
  const duplicate = /Found (\d+) occurrences/i.exec(output);
  if (duplicate) {
    const index = Number(/edits\[(\d+)\]/i.exec(output)?.[1] ?? -1);
    const oldText = typeof entries[index >= 0 ? index : 0]?.oldText === "string" ? String(entries[index >= 0 ? index : 0]!.oldText) : "";
    const needle = normalizeLine(oldText.split("\n").find((line) => line.trim()) ?? oldText);
    const hits = needle && content
      ? content.split("\n").flatMap((line, lineIndex) => (normalizeLine(line).includes(needle) ? [lineIndex + 1] : []))
      : [];
    const where = hits.length ? `（第 ${hits.slice(0, 6).join("、")} 行）` : "";
    return `提示：这段在 ${filePath} 出现 ${duplicate[1]} 次${where}；把上下文多带一行，使其唯一。`;
  }
  if (/Could not find/i.test(output)) {
    if (!content) return undefined;
    const indexMatch = /edits\[(\d+)\]/i.exec(output);
    const index = indexMatch ? Number(indexMatch[1]) : 0;
    const oldText = typeof entries[index]?.oldText === "string" ? String(entries[index]!.oldText) : "";
    if (!oldText.trim()) return undefined;
    const near = nearestLine(content, oldText);
    if (!near) return undefined;
    return `提示：${filePath} 第 ${near.line} 行最相近：\`${clipText(near.text, 120)}\`（相似 ${Math.round(near.score * 100)}%）；先 read 这一行附近取准确原文再 edit。`;
  }
  return undefined;
}

/** 从 shell 错误里抽第一个「不存在的路径」（只认常见命令的固定报错形状）。 */
export function missingPathFromBashOutput(output: string): string | undefined {
  const patterns = [
    /ls: cannot access '([^']+)': No such file/,
    /(?:tail|head): cannot open '([^']+)'/,
    /cat: ([^\s:]+): No such file/,
    /grep: ([^:]+): 没有那个文件或目录/,
    /sed: 无法读取 ([^:]+): 没有那个文件或目录/,
    /rg: ([^\s]+): IO error for operation on .*?: No such file/,
    /No such file or directory: '([^']+)'/,
    /Error opening output ([^:]+): No such file/,
    /\/bin\/bash: 第 \d+ 行： cd: ([^:]+): 没有那个文件或目录/,
    /cd: ([^:]+): 没有那个文件或目录/,
    /^([^\s:]+): (?:没有那个文件或目录|No such file or directory)/m,
  ];
  for (const pattern of patterns) {
    const match = pattern.exec(output);
    if (match?.[1]?.trim()) return match[1].trim();
  }
  return undefined;
}

function dirListingHint(missingAbsolute: string, listDir: (absoluteDir: string) => string[] | undefined): string {
  const dir = path.dirname(missingAbsolute);
  const entries = listDir(dir);
  if (!entries) return `提示：父目录也不存在：${dir}（先 ls 确认目录名 / 大小写，或先把目标生成出来）。`;
  if (!entries.length) return `提示：${dir} 是空目录。`;
  const base = path.basename(missingAbsolute);
  const ranked = entries
    .map((entry) => ({ entry, score: lineSimilarity(entry.replace(/\/$/, ""), base) }))
    .sort((left, right) => right.score - left.score);
  const near = ranked.filter((item) => item.score >= 0.35).slice(0, 6);
  const shown = (near.length ? near : ranked.slice(0, 12)).map((item) => item.entry).join(", ");
  return `提示：${dir} 下现有（${entries.length} 项）：${shown}${entries.length > near.length && near.length ? " …" : ""}`;
}

/**
 * 给 `read` 的 ENOENT 补一句「这个目录里有什么」。`listDir` 返回目录条目名（目录带 `/`），
 * 读不到返回 undefined。只认 pi read 的 ENOENT 输出（`access '<绝对路径>'`）。
 */
export function readEnoentHint(
  output: string,
  listDir: (absoluteDir: string) => string[] | undefined,
): string | undefined {
  const match = /ENOENT:[^\n]*?(?:access|open) '([^']+)'/.exec(output);
  if (!match) return undefined;
  return dirListingHint(match[1]!, listDir);
}

/** 给 bash 的「文件/目录不存在」补同类的父目录提示；路径按命令里的 `cd X` 前缀解析。 */
export function bashMissingPathHint(
  command: string,
  output: string,
  cwd: string,
  listDir: (absoluteDir: string) => string[] | undefined,
): string | undefined {
  const missing = missingPathFromBashOutput(output);
  if (!missing) return undefined;
  const baseDir = commandBaseDir(command, cwd);
  const absolute = path.isAbsolute(missing) ? missing : path.resolve(baseDir, missing);
  return dirListingHint(absolute, listDir);
}

/** 挂到 pi 会话上的扩展；主线与子会话共用（见 `pi-sdk.ts` 的 `platformGuards`）。 */
export function createToolErrorHintsExtension(options: { cwd?: string } = {}): (pi: ExtensionAPI) => void {
  const cwd = options.cwd;
  const listDirectory = (absoluteDir: string): string[] | undefined => {
    try {
      return readdirSync(absoluteDir)
        .slice(0, 40)
        .map((entry) => {
          try {
            return statSync(path.join(absoluteDir, entry)).isDirectory() ? `${entry}/` : entry;
          } catch {
            return entry;
          }
        });
    } catch {
      return undefined;
    }
  };
  return (pi: ExtensionAPI): void => {
    pi.on("tool_result", (event: ToolResultEvent): ToolResultEventResult | undefined => {
      if (!event.isError) return undefined;
      const output = textOf(event.content);
      let hint: string | undefined;
      if (event.toolName === "edit") {
        const input = (event.input ?? {}) as Record<string, unknown>;
        hint = editFailureHint(input, output, (absolute) => {
          try {
            return readFileSync(absolute, "utf8");
          } catch {
            return undefined;
          }
        }, cwd);
      } else if (event.toolName === "read") {
        hint = readEnoentHint(output, (absoluteDir) => listDirectory(absoluteDir));
      } else if (event.toolName === "bash" || event.toolName === "powershell") {
        const input = (event.input ?? {}) as Record<string, unknown>;
        if (typeof input.command === "string") {
          hint = bashMissingPathHint(input.command, output, cwd ?? process.cwd(), (absoluteDir) => listDirectory(absoluteDir));
        }
      }
      if (!hint) return undefined;
      if (event.content.some((item) => item.type === "text" && (item.text ?? "").includes(hint))) return undefined;
      const details = (event as { details?: unknown }).details;
      return {
        content: [...event.content, { type: "text" as const, text: hint }],
        details,
        ...(event.structuredContent !== undefined ? { structuredContent: event.structuredContent } : {}),
      };
    });
  };
}
