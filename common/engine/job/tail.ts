import { createHash } from "node:crypto";
import { open, readdir, stat } from "node:fs/promises";
import path from "node:path";
import { parseSessionEntries } from "@earendil-works/pi-coding-agent";

/**
 * 后台任务的「活日志」：一次读一小段，照原样交给界面往上贴（用户 2026-12-03：
 * 「抽屉显示动态日志」）。
 *
 * 两类目标共用一条通道，因为它们对人的意思是一样的——「这条活现在在干什么」：
 *
 * - `log`：托管命令的 `runtime/jobs/<id>.log`，一行一行往上长；
 * - `transcript`：子代理的子会话 jsonl。**不能原样给**：一行一个 JSON、里面嵌着 provider 的原始
 *   响应，人读不动。所以这里投影成人话（说了什么 / 想了什么 / 调了什么工具、成没成）。
 *
 * 增量只靠一个不透明的 `cursor`：`off:<字节>:<标记>`。末尾半行不计入 cursor（否则下次会把半行
 * 当成完整一行贴上去）。
 *
 * **标记**是「光标前面那 64 字节」的哈希（不是文件开头的！）。为什么必须有它：只比「变短了没有」漏掉了
 * 一整类重写——转后台的命令每 200ms 把日志**整份重写**成「表头 + 最新快照」，收尾时再重写一次成
 * 「表头 + 最终正文」。只要新内容不比旧的短，`size` 就不会变小，于是老光标既不清屏、又让新文件开头那段
 * **永久看不到**（2026-12-03 压测 F3）。
 *
 * 标记只看光标前面那段、不看文件开头：追加写入不会改动已经读过的那段，所以正常长大不会误判；
 * 而整份重写必然换掉了光标之前的内容，一验就知道。取文件开头反而会误判（文件从 8 字节长到 18 字节，
 * 「开头那 18 字节」自然变了，可它明明是同一个文件在变长）。
 *
 * 两类目标共用**同一种**游标：子代理的 jsonl 以前按行号计，而它只读文件前 32MB 来数行——超过 32MB 的
 * 会话会算出偏小的行号，第 N 行之后的内容**永远读不到也不报错**（压测 F2）。按字节续读没有这个上限。
 *
 * 一次给不完时（`maxChunks` 封顶）游标只推进到**真正交出去的那一行**，并置 `hasMore`：界面据此立刻
 * 再来一次，直到追平。以前是从窗口**头部**丢行、游标却照记到窗口末尾，丢掉的那段再也取不回来（压测 F1）。
 */

/** 一条可贴上去的东西。`say`/`think`/`tool` 是子代理会话投影出来的；`line` 是纯文本日志。 */
export interface JobChunk {
  t: "say" | "think" | "tool" | "line";
  text: string;
  /** 工具名（`t === "tool"` 时有）。 */
  tool?: string;
  error?: boolean;
}

export interface JobTailResult {
  kind: "log" | "transcript";
  cursor: string;
  chunks: JobChunk[];
  /** 文件变短/被重写：前端清屏后从 0 重放。 */
  reset: boolean;
  /**
   * 这一屏之后还有**已经完整写出**的内容没交出去（一屏封顶，或窗口读完仍有整行）。
   * 界面据此立刻再取一次而不是等下一个 2 秒——否则一份长日志要追几分钟，`done` 一到还会半途停住。
   */
  hasMore?: boolean;
}

/** 一次最多回多少条：界面是往上贴，一次几千条会把抽屉卡住。剩下的下次再取（`hasMore`）。 */
export const JOB_TAIL_MAX_CHUNKS = 400;
/** 单条最多多少字：一句工具输出可以是一整屏，全贴上去等于没有排版。 */
export const JOB_TAIL_MAX_TEXT = 4000;
/** 一次最多读多少字节。追平靠 `hasMore` 立刻再取，不靠一次读很大。 */
export const JOB_TAIL_WINDOW = 256 * 1024;
/** 标记取光标前多少字节：够认出「光标之前那段还是不是原来的」，又便宜。 */
const MARKER_BYTES = 64;
/** 单行读到底的窗口数上限（16 × 256KB = 4MB）：再长就只交半截，不把界面挂在同一位置。 */
const MAX_WINDOWS_PER_LINE = 16;

/** 还没写的行不能算读过了，否则下次从中间开始切，前半行就丢了。 */
export function completeLineEnd(text: string): number {
  const index = text.lastIndexOf("\n");
  return index < 0 ? 0 : index + 1;
}

/**
 * 一行的显示文本：过长截断，保留头尾、掐掉中间（中间才是最没信息的一段）。
 *
 * 头尾加起来**不超过** `limit`（省下的只是对齐代理对时退掉的那 1~2 个单元），省略号是额外的——
 * 以前从 `limit` 里再扣 20 字，实际留下的是 limit-20，与注释写的「头尾各一份」对不上（2026-12-03 压测 F4）。
 */
export function clampText(text: string, limit: number = JOB_TAIL_MAX_TEXT): string {
  if (text.length <= limit) return text;
  const head = Math.ceil(limit * 0.7);
  const tail = limit - head;
  const headEnd = floorCharBoundary(text, head);
  const tailStart = ceilCharBoundary(text, text.length - tail);
  return `${text.slice(0, headEnd)}\n…（省略 ${Math.max(0, tailStart - headEnd)} 字）…\n${text.slice(tailStart)}`;
}

/** 往下退到不切开代理对的位置（emoji 占两个 UTF-16 单元，切一半会渲染成乱码）。 */
function floorCharBoundary(text: string, index: number): number {
  if (index <= 0) return 0;
  if (index >= text.length) return text.length;
  const code = text.charCodeAt(index);
  // 低位在 [0xDC00, 0xDFFF] 说明切在了代理对中间，退一格。
  return code >= 0xdc00 && code <= 0xdfff ? index - 1 : index;
}

function ceilCharBoundary(text: string, index: number): number {
  if (index <= 0) return 0;
  if (index >= text.length) return text.length;
  const code = text.charCodeAt(index);
  return code >= 0xdc00 && code <= 0xdfff ? index + 1 : index;
}

function textOf(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  const parts: string[] = [];
  for (const block of content) {
    if (!block || typeof block !== "object") continue;
    const raw = block as Record<string, unknown>;
    if (raw.type === "text" && typeof raw.text === "string") parts.push(raw.text);
    else if (raw.type === "image") parts.push("[图片]");
  }
  return parts.join("\n");
}

/** 工具调用的参数压成一行：界面上只要「它在干什么」，不要整个 JSON。 */
function argsSummary(args: unknown): string {
  if (typeof args === "string") return args;
  if (!args || typeof args !== "object") return "";
  const raw = args as Record<string, unknown>;
  for (const key of ["command", "cmd", "path", "file_path", "filePath", "pattern", "query", "task"]) {
    const value = raw[key];
    if (typeof value === "string" && value.trim()) return value;
  }
  try {
    return JSON.stringify(args);
  } catch {
    return "";
  }
}

/**
 * 一份子会话 jsonl → 可读条目。**只读 message 条目**：模型切换、思考档位这些状态行对人没有意义。
 *
 * 每条 message 可能同时带思考与工具调用（一条 assistant 消息 = 一次模型往返的产物），所以按块拆开、
 * 各自成条——那样界面上看到的顺序就是它真实的顺序（想 → 说 → 调工具 → 看结果）。
 */
export function projectTranscript(jsonl: string): JobChunk[] {
  let entries: ReturnType<typeof parseSessionEntries>;
  try {
    entries = parseSessionEntries(jsonl);
  } catch {
    return [];
  }
  const chunks: JobChunk[] = [];
  for (const entry of entries) {
    if (entry.type !== "message") continue;
    const message = entry.message as unknown as Record<string, unknown>;
    const role = message.role;
    if (role === "assistant") {
      const content = Array.isArray(message.content) ? message.content : [];
      for (const block of content) {
        if (!block || typeof block !== "object") continue;
        const raw = block as Record<string, unknown>;
        if (raw.type === "thinking" && typeof raw.thinking === "string" && raw.thinking.trim()) {
          chunks.push({ t: "think", text: clampText(raw.thinking) });
        } else if (raw.type === "text" && typeof raw.text === "string" && raw.text.trim()) {
          chunks.push({ t: "say", text: clampText(raw.text) });
        } else if (raw.type === "toolCall") {
          const name = typeof raw.name === "string" ? raw.name : "tool";
          chunks.push({ t: "tool", tool: name, text: clampText(argsSummary(raw.arguments)) });
        }
      }
      continue;
    }
    if (role === "toolResult") {
      const name = typeof message.toolName === "string" ? message.toolName : "tool";
      const text = textOf(message.content).trim();
      // 结果跟工具调用同一行展示（`tool` 块里的正文就是它），所以这里只在**失败**时单独留一条：
      // 成功的结果通常是「读到了什么」，跟着工具名一起看就够了，单独占一条会把时间线撑成两倍长。
      if (message.isError === true) {
        chunks.push({ t: "tool", tool: `${name} · 失败`, text: clampText(text || "（没有输出）"), error: true });
      }
      continue;
    }
    if (role === "user") {
      const text = textOf(message.content).trim();
      // 第一条 user 就是任务书本身：开头把它贴出来，看的人才知道这个子代理在干什么。
      if (text) chunks.push({ t: "say", text: clampText(text) });
    }
  }
  return chunks;
}

/** 读一半要用的句柄：只读、位置可控。 */
async function readRange(file: string, from: number, length: number): Promise<Buffer> {
  const handle = await open(file, "r");
  try {
    const buffer = Buffer.alloc(length);
    const { bytesRead } = await handle.read(buffer, 0, length, from);
    return buffer.subarray(0, bytesRead);
  } finally {
    await handle.close();
  }
}

/**
 * 读一屏新的东西。`cursor` 传上一回拿到的那个（`off:<字节>:<标记>`），首次传空串。
 *
 * 抛错只可能是「文件读不到」，由调用方翻成 404 —— 这里不吞，因为「读不到」和「还没有内容」
 * 在界面上是两句不同的话。
 */
export async function tailJobFile(
  file: string,
  kind: JobTailResult["kind"],
  cursor: string | undefined,
  maxChunks: number = JOB_TAIL_MAX_CHUNKS,
): Promise<JobTailResult> {
  const info = await stat(file);
  const size = info.size;
  const requested = parseCursor(cursor);
  // 光标处的「前一段」标记：与上次记下的一致才能接着读。
  const mark = requested ? await markerAt(file, requested.offset) : undefined;

  // 不是我上次读的那个文件（变短了，或光标之前那段被换掉）→ 清屏重放。
  // 除了「变短」，还得比对标记：转后台的日志是**整份重写**成「表头 + 最新快照」的，只要新内容
  // 不比旧的长，光比 size 什么都看不出来（压测 F3）。
  if (requested && (requested.offset > size || (requested.mark !== undefined && requested.mark !== mark))) {
    return { kind, cursor: await cursorAt(file, 0), chunks: [], reset: true };
  }
  const offset = requested?.offset ?? 0;
  if (offset === size) return { kind, cursor: `off:${size}:${mark ?? ""}`, chunks: [], reset: false };

  // 只读到行的边界：末尾那半行留给下次（它可能正被写）。
  // **按字节算**：光标是字节偏移，而一行中文的字节数是字符数的 3 倍——拿字符数当光标，
  // 下一回就会从某行中间开始切，拼出一屏乱码（本文件的单测钉着这一条）。
  const read = await readToLineEnd(file, offset, size);
  // 整份尾部都没有换行：还没写完（等下次），或这一行比读上限还大。
  if (read.body === undefined) {
    // 单行超过读上限：交半截，光标只推到**真正读过的那里**（不是文件末尾——那样会把后面的行整段跳过，
    // 压测里一份 33MB 的会话就是因为这里跳到末尾，「最后一句话」永远读不到）。
    // `hasMore` 让界面立刻接着取，于是这一行会被分成几段读完，后面的行照旧能读到。
    const partial = read.truncated ? [{ t: "line" as const, text: clampText(read.text) }] : [];
    // 没交内容就别动光标（写了一半的一行，下次重新从头算）；交了就只推进到「完整字符」为止，
    // 免得下一回从多字节字符中间切进去，前半个字节被解成乱码。
    const advanced = read.truncated ? Buffer.byteLength(read.text.replace(/\uFFFD+$/, ""), "utf8") : 0;
    return {
      kind,
      cursor: await cursorAt(file, offset + advanced),
      chunks: partial,
      reset: false,
      ...(read.truncated ? { hasMore: true } : {}),
    };
  }
  // 每行带上「含换行的字节数」：光标要落在**精确的**行边界上，多算一个字节下一回就会从行中间开始切。
  const rows = splitLines(read.body);

  const chunks: JobChunk[] = [];
  let end = offset;
  for (const row of rows) {
    if (row.text.length > 0) {
      const projected = kind === "log"
        ? [{ t: "line" as const, text: clampText(row.text) }]
        : projectTranscript(row.text);
      // 装不下就**停在这一行之前**：游标只记真正交出去的字节，剩下的下一回接着给。
      // 以前是从窗口头部丢行、游标却照记到窗口末尾，丢掉的那段再也取不回来（压测 F1）。
      if (chunks.length + projected.length > maxChunks) break;
      chunks.push(...projected);
    }
    end += row.bytes;
  }
  return {
    kind,
    cursor: await cursorAt(file, end),
    chunks,
    reset: false,
    ...(end < size ? { hasMore: true } : {}),
  };
}

/**
 * 按行切开，每行带上「含换行符」的字节数。空行也留在里面（`text` 为空、`bytes` 为 1）：
 * 它们不产生条目，却真实占着字节——跳过它们，游标就会一路漂移，最后从行中间切开。
 */
function splitLines(body: string): Array<{ text: string; bytes: number }> {
  const pieces = body.split("\n");
  const rows: Array<{ text: string; bytes: number }> = [];
  for (let index = 0; index < pieces.length; index += 1) {
    const line = pieces[index]!;
    const last = index === pieces.length - 1;
    // 末尾那段是最后一个换行之后的残留（通常为空），没有换行符可算。
    rows.push({ text: line, bytes: last ? Buffer.byteLength(line, "utf8") : Buffer.byteLength(line, "utf8") + 1 });
  }
  return rows;
}

/**
 * 从 `offset` 读到第一个换行之后。
 *
 * 为什么要循环读：一行可以比一个窗口大得多（工具输出一整屏、内联的 base64）。一窗没找到换行就
 * 往下再读一窗，**但封一个硬顶**——不然遇到一份无换行的大文件（或永远写不完的一行）会一直读下去。
 * 到了硬顶就交半截并标记 `truncated`，由调用方把光标推到末尾，不把界面卡在同一个位置。
 */
async function readToLineEnd(
  file: string,
  offset: number,
  size: number,
): Promise<{ body?: string; text: string; truncated: boolean; read: number }> {
  const hardCap = JOB_TAIL_WINDOW * MAX_WINDOWS_PER_LINE;
  const parts: Buffer[] = [];
  let read = 0;
  while (read < Math.min(size - offset, hardCap)) {
    const want = Math.min(JOB_TAIL_WINDOW, size - offset - read);
    const buffer = await readRange(file, offset + read, want);
    if (buffer.length === 0) break;
    parts.push(buffer);
    read += buffer.length;
    if (buffer.lastIndexOf(0x0a) >= 0) {
      const joined = Buffer.concat(parts);
      const newline = joined.lastIndexOf(0x0a);
      // 切点落在换行之后，所以解码不会把一个多字节字符切开。
      return { body: joined.subarray(0, newline + 1).toString("utf8"), text: "", truncated: false, read: read - (joined.length - (newline + 1)) };
    }
  }
  const whole = Buffer.concat(parts).toString("utf8");
  if (read < size - offset) return { text: whole, truncated: true, read };
  // 真的是末尾半行：还没写完，留给下次。
  return { text: whole, truncated: false, read };
}

/**
 * 光标前那 64 字节的哈希：认「光标之前的还是不是原来的」。（为空 = 0 字节处的空哈希。）
 * 读不到就拿不到标记，不因为标记读不到而报错。
 */
async function markerAt(file: string, offset: number): Promise<string | undefined> {
  // 0 字节处也取文件开头一小段：空串标记在「还没读过任何东西」时无法分辨「重写了没有」，
  // 而这时正是最该重放的时候（转后台的命令第一次落盘就是整份写）。
  if (offset <= 0) {
    try {
      const head = await readRange(file, 0, MARKER_BYTES);
      return `h${createHash("sha1").update(head).digest("hex").slice(0, 12)}`;
    } catch {
      return "";
    }
  }
  try {
    const from = Math.max(0, offset - MARKER_BYTES);
    const buffer = await readRange(file, from, offset - from);
    return createHash("sha1").update(buffer).digest("hex").slice(0, 12);
  } catch {
    return undefined;
  }
}

/** 组一个光标：`off:<字节>:<光标处标记>`。 */
/** 组一个光标：`off:<字节>:<光标处标记>`。标记必须按**当前**位置算——复用上一个位置的标记会让光标自相矛盾。 */
async function cursorAt(file: string, offset: number): Promise<string> {
  const mark = (await markerAt(file, offset)) ?? "";
  return `off:${offset}:${mark}`;
}

/** 游标：`off:<字节>:<标记>`。老格式（`off:<字节>` / `line:<行号>`）能进进兼容，只是不再有标记保护。 */
function parseCursor(cursor: string | undefined): { offset: number; mark?: string } | undefined {
  const text = cursor ?? "";
  const off = /^off:(\d+)(?::([a-z0-9]*))?$/.exec(text);
  if (!off) return undefined;
  const offset = Number(off[1]);
  if (!Number.isFinite(offset) || offset < 0) return undefined;
  // 空标记视为「没有标记」（0 字节处的光标就是这样）。
  return off[2] ? { offset, mark: off[2] } : { offset };
}

/**
 * 子代理目录里当前那份 jsonl：登记里已有 `file` 就用它（跑完那一刻回写的精确路径），
 * 否则扫一次目录取最新的一份（还在跑的时候 `file` 还不存在）。
 *
 * 只在 `dir` 内取，且必须是我们认识的文件名形态（`*.jsonl`）——这个函数的入参来自服务端登记的
 * 任务定义，但路径收口只做一次，别让「将来有别的写入方」把它变成任意文件读。
 */
export async function resolveTranscriptFile(dir: string, file?: string): Promise<string | undefined> {
  if (file) {
    if (!file.endsWith(".jsonl")) return undefined;
    // 必须真的在 `dir` 里：光看后缀不够，一个 `../..` 就能把它变成任意文件读（2026-12-03 压测指出的
    // 注释与实现不一致）。比较用 resolve 后的路径，符号链接那一层交给调用方（本函数只认登记值）。
    const base = path.resolve(dir);
    const target = path.resolve(file);
    return target.startsWith(`${base}${path.sep}`) ? target : undefined;
  }
  try {
    const names = (await readdir(dir)).filter((name) => name.endsWith(".jsonl")).sort();
    const last = names[names.length - 1];
    return last ? path.join(dir, last) : undefined;
  } catch {
    return undefined;
  }
}
