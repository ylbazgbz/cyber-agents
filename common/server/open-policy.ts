import path from "node:path";

/**
 * 「这个文件能不能交给本机系统程序打开」——唯一判定点。
 *
 * 背景（用户 2026-12-06 报的问题）：`POST /api/local-file/open` 与
 * `POST /api/sessions/:id/attachments/:file/open` 都是把路径直接交给 `xdg-open` / `open` / `cmd start`。
 * 对 `.docx`、`.pdf` 这是「用默认程序打开」，但对面如果是一个 `.exe`、`.bat`、`.desktop`，同一条命令
 * 就变成了**执行**它。这条通路等于「让服务端运行某个文件」，而它的输入来自回答里的一个链接。
 *
 * 所以改成白名单：**只有「用桌面程序看」的那几类文档可以打开，其余一律只提供下载**。
 * 用户 2026-12-06 的原话：「常见的文档类可以直接打开，其他的只能下载」。
 *
 * 三道口子，缺一条都不算数：
 *
 * 1. **扩展名白名单**（{@link OPENABLE_EXTENSIONS}）：认不出的就没有「打开」，只有下载。默认拒绝，
 *    因为这张表的反面是「我没想到的后缀」——那正是最危险的一侧。
 * 2. **可执行位**：带 `x` 位的文件即便是 `.py` / `.sh` 改名过来的，也一律不下发。扩展名能骗人，
 *    权限位骗不了（`stat` 走符号链接，看的是真实目标）。
 * 3. **本机请求**：这一条不在本文件里，两条路由各自先把住（远程访问时系统窗口会开在服务器上）。
 */

/**
 * 允许「用本机程序打开」的扩展名：文档、图片、音视频、纯文本/代码。
 *
 * **刻意不收**：`exe/msi/bat/cmd/ps1/vbs/desktop/jar/lnk/scr/com/reg/hta` 这些会被系统**执行**的；
 * `zip/7z/rar/tar/gz` 这些「打开」等于解压一堆东西出来的（用户的边界是「文档类」）。
 * 要放宽就往这里加一个后缀，别去改路由。
 */
export const OPENABLE_EXTENSIONS: ReadonlySet<string> = new Set([
  // 文档
  ".pdf", ".doc", ".docx", ".xls", ".xlsx", ".ppt", ".pptx",
  ".odt", ".ods", ".odp", ".rtf", ".csv", ".tsv",
  // 纯文本 / 代码 / 配置（用编辑器打开，不执行）
  ".txt", ".log", ".md", ".markdown", ".json", ".jsonc", ".json5",
  ".yaml", ".yml", ".xml", ".toml", ".ini", ".cfg", ".conf",
  ".css", ".html", ".htm", ".js", ".mjs", ".cjs", ".ts", ".tsx", ".jsx",
  ".py", ".java", ".c", ".h", ".cpp", ".hpp", ".cs", ".go", ".rs", ".rb", ".php",
  ".sql", ".diff", ".patch",
  // 图片
  ".png", ".jpg", ".jpeg", ".gif", ".webp", ".bmp", ".svg", ".ico",
  ".tif", ".tiff", ".heic", ".heif", ".avif",
  // 音视频
  ".mp3", ".wav", ".m4a", ".flac", ".ogg", ".aac", ".opus", ".wma",
  ".mp4", ".webm", ".mov", ".mkv", ".avi", ".m4v",
]);

/** 明确「绝不下发给桌面程序」的一类，只为了给出更准的一句话（不在表里的都算这一类）。 */
const EXECUTABLE_EXTENSIONS: ReadonlySet<string> = new Set([
  ".exe", ".msi", ".msp", ".msix", ".appx", ".bat", ".cmd", ".com", ".scr", ".pif", ".cpl",
  ".ps1", ".psm1", ".vbs", ".vbe", ".wsf", ".wsh", ".hta", ".reg", ".lnk", ".url", ".desktop",
  ".app", ".run", ".bin", ".jar", ".apk", ".dmg", ".pkg", ".deb", ".rpm", ".appimage",
  ".sh", ".bash", ".zsh", ".fish", ".command", ".service",
]);

export type OpenRefusal =
  /** 会被系统执行的一类（exe/bat/desktop/…），界面要说「这类不打开，已改为下载」。 */
  | "executable"
  /** 认不出的后缀：可能是任何东西，不放行。 */
  | "unknown-type"
  /** 扩展名在白名单里，但文件带可执行位——内容可疑，同样不放行。 */
  | "executable-bit";

export interface Openability {
  /** 能不能交给本机桌面程序。false 时界面只给下载，不装作能打开。 */
  openable: boolean;
  /** 不能打开的原因（给界面挑一句话用；能打开时为 undefined）。 */
  refusal?: OpenRefusal;
}

/**
 * 判一个真实文件能不能交给系统程序打开。
 *
 * `mode` 是 `stat` 的 `mode`（含权限位）。传 `undefined` 表示还没 stat 到——这里按「能打开」返回，
 * 由调用方自己保证文件存在（路由里都是先 stat 再判）。
 */
export function openabilityOf(filePath: string, mode?: number): Openability {
  const ext = path.extname(path.basename(filePath)).toLowerCase();
  // 可执行位优先判：一个 `.py` 带 `x` 位就是「能跑的程序」而不是「一份代码」。
  if (mode !== undefined && (mode & 0o111) !== 0) return { openable: false, refusal: "executable-bit" };
  if (EXECUTABLE_EXTENSIONS.has(ext)) return { openable: false, refusal: "executable" };
  if (!OPENABLE_EXTENSIONS.has(ext)) return { openable: false, refusal: "unknown-type" };
  return { openable: true };
}
