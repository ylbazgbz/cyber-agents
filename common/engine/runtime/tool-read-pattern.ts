import { readFileSync, statSync } from "node:fs";
import path from "node:path";
import { Type } from "typebox";
import { createReadToolDefinition, type ExtensionAPI } from "@earendil-works/pi-coding-agent";

/**
 * `read` 的**按内容定位**版本：给同一个工具加一个可选 `pattern` 参数，命中就直接回命中行附近。
 *
 * 起因（2026-11-24 实测，会话 `930cca43` 的 30 轮 / 62 次工具调用）：
 * 「先 `rg` 拿行号、再 `read offset/limit` 取那一段」是这条链路里出现最多的两趟配对（十几次），
 * 每配对一次就多一次模型往返（该会话往返占总时长 97%、每趟约 7.4s）。而这两步本来就是一步能做完的事：
 * 都是「在这个文件里找这段」。
 *
 * 为什么不是「让模型少用 sed」：`sed` 那条路其实一次都没被 8KB 闸门截过，省的是敲字不是轮次；
 * 真正的浪费是「定位 + 取段」天然分两轮。这里把第二步合成第一步。
 *
 * 做法：**注册一个同名 `read` 覆盖内置**（pi 的注册表里扩展工具在后、覆盖内置），
 * 无 `pattern` 时原样委托给内置 `read`——所以这不是第二套读文件逻辑，只是给它多一个入口参数。
 *
 * 与 `tool-read-guard` 的关系：带 `pattern` 的调用**不参与**「重复读扩展成整读」与重复去重
 * （整读会把按内容定位的意义抹掉，去重会用一个不相干的「上文已读过」替换掉命中片段）。
 */

/** 关掉这个参数的开关：`0` / `off` / `false`。缺省开。 */
export const READ_PATTERN_ENV = "CYBER_AGENTS_READ_PATTERN";

/** 每处命中回多少行上下文（命中行前后各这么多行）。 */
export const READ_PATTERN_DEFAULT_CONTEXT = 15;

/** 一条 `read pattern=…` 最多回多少处命中：再多就不是「看一眼这段」而是通读了。 */
export const READ_PATTERN_MAX_MATCHES = 8;

/**
 * 命中超过这么多处算「密集」：此时**不给上下文**，只回命中行本身。
 *
 * 起因（2026-11-24 实测会话 `bbb167af`）：`def |seller_id|app_id|verify|charset|gbk|total_amount`
 * 这种多分支正则在 64 行的文件里命中 57 处，相邻上下文全被合并成两段，等于把整篇读了回来
 * （单次 15.4KB / 11.0KB）。密集命中本来就是「列清单」，不是「看这段」。
 */
export const READ_PATTERN_DENSE_MATCHES = 20;

/**
 * 密集命中时最多回多少行。
 *
 * 跟 {@link READ_PATTERN_MAX_MATCHES} 分开：普通模式每段带 2×15 行上下文，8 段就顶到 8KB；
 * 密集模式每段只有 1 行，同样的额度能装下上百行——而「密集命中」本来就是要看清单，截到 8 行反而漏信息。
 * 真超过这个数就交给 8KB 闸门与提示去管。
 */
export const READ_PATTERN_DENSE_MAX_MATCHES = 120;

/**
 * 单段最多多少行：相邻命中合并成一段时不能无限延长。
 *
 * 同样是那次实测：两处相隔 60 行的命中、上下文各 15 行本不重叠，但合并逻辑只按 `start <= last.end + 1`
 * 判定，多分支正则一路把 85 行 27.7KB 合成了「一段整篇」。
 */
export const READ_PATTERN_MAX_SPAN_LINES = 200;

/**
 * 单文件 pattern 结果的上限是 8KB。
 *
 * 原来是 32KB——`read` 本来就是唯一不截断的工具，`pattern` 再给自己开 4 倍额度，等于这条路上
 * 唯一的闸门被绕过：同一批会话里 read 只占 17% 的调用，却吃了 45% 的输出量（82.4KB/120.2KB）。
 */
export const READ_PATTERN_MAX_BYTES = 8 * 1024;

/** 一次批量读取最多带几个文件。批量读取是减少模型往返，不是把整个仓库塞进一轮。 */
export const READ_BATCH_MAX_PATHS = 10;

/**
 * 批量读取的总文本上限：**100KB**，并且按行公平分给每个文件（见 {@link allocateBatchLines}）。
 *
 * 原来是 12KB，2026-12-10 实测被它咬了一口：16.1KB + 3.1KB 两个文件，12KB 被第一个吃满、
 * 切在 `const onDoubleClick` 中间，第二个 3.1KB **一个字都没返回**。单文件上限是 50KB——
 * 多带一个文件反而读得更少，批量读的价值直接为负。
 *
 * 为什么不干脆去掉上限：进上下文的内容之后**每轮都会重发**。10 个 434KB 的源文件一次塞满约 108k
 * tokens，遇上 200k 窗口就是逼出压缩、把前文细节压掉。100KB ≈ 25k tokens 是「够判断、又不逼压缩」
 * 的量级；且只作用于多文件（单文件仍是内置 read 的 50KB）。
 */
export const READ_BATCH_MAX_BYTES = 100 * 1024;

/** 每个文件头的 `=== path ===` + 行数标注预留，从总预算里扣掉，免得标注把正文挤超总量。 */
export const READ_BATCH_ENTRY_OVERHEAD = 160;

/** 超过这个大小的文件不进批量分配：整份读进内存只为了数行不划算，提示用 pattern 或 offset/limit。 */
const READ_BATCH_MAX_FILE_BYTES = 16 * 1024 * 1024;

/** 这些扩展名走内置 `read` 拿 image block，不参与文本行分配。 */
const IMAGE_EXTENSIONS = new Set([".jpg", ".jpeg", ".png", ".gif", ".webp", ".bmp"]);

export function resolveReadPatternEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  const raw = env[READ_PATTERN_ENV]?.trim().toLowerCase();
  if (!raw) return true;
  return raw !== "0" && raw !== "off" && raw !== "false";
}

/**
 * 三层取值：**配置文件**（`runtime/settings.json` → `tools.readPattern`）> 启动期环境变量 > 缺省开。
 *
 * 优先级与 `tool-background.ts` 同口径：A/B 用配置文件切臂（改文件即下一轮生效），
 * 排障/装机用环境变量。
 */
export function resolveReadPatternEnabledOf(fromFile: boolean | undefined, env: NodeJS.ProcessEnv = process.env): boolean {
  if (typeof fromFile === "boolean") return fromFile;
  return resolveReadPatternEnabled(env);
}

export interface PatternSpan {
  /** 1-indexed 起始行。 */
  start: number;
  /** 1-indexed 结束行（含）。 */
  end: number;
  /** 本段里第一处命中的行号，做提示用。 */
  firstHit: number;
}

/**
 * 把正则命中折成若干「行段」，相邻/重叠的合并成一段（中间只隔上下文的重叠区没必要读两遍）。
 *
 * 只用 `m` 语义、不做 `g` 状态位：逐行 test 比「整篇 exec 取 index 再换算行号」更直接，也不会被
 * 多行 pattern 的 `index` 落在行中间搞错。
 *
 * 三条护栏（都是实测撞出来的，别拆）：
 * 1. **命中密集时不给上下文**（{@link READ_PATTERN_DENSE_MATCHES}）——否则等于整篇读回来。
 * 2. **单段不超过 `maxSpanLines` 行**——合并不能无限延长，超了就另起一段（段数受 `maxMatches` 限）。
 * 3. 命中行必须落在自己的段里：`context` 给得再大也从命中行往回留，不能截到命中行之前。
 */
export function findPatternSpans(
  lines: string[],
  pattern: RegExp,
  contextLines: number,
  maxMatches = READ_PATTERN_MAX_MATCHES,
  maxSpanLines = READ_PATTERN_MAX_SPAN_LINES,
): { spans: PatternSpan[]; matches: number; truncated: boolean; dense: boolean; context: number } {
  // 每行新建正则（或重置 lastIndex）：带 `g` 的 pattern 在 test 之间会串状态。
  const hit = (line: string): boolean => {
    const re = pattern.global || pattern.sticky ? new RegExp(pattern.source, pattern.flags.replace(/[gy]/g, "")) : pattern;
    return re.test(line);
  };
  // 第一遍只数命中：得先知道密不密集，才能决定给不给上下文。
  const hitLines: number[] = [];
  for (let index = 0; index < lines.length; index += 1) {
    if (hit(lines[index] ?? "")) hitLines.push(index + 1);
  }
  const dense = hitLines.length > READ_PATTERN_DENSE_MATCHES;
  const ctx = dense ? 0 : Math.max(0, Math.floor(contextLines));
  const spanCap = Math.max(1, Math.floor(maxSpanLines));
  const matchCap = dense ? Math.max(maxMatches, READ_PATTERN_DENSE_MAX_MATCHES) : maxMatches;
  const spans: PatternSpan[] = [];
  for (const firstHit of hitLines) {
    const ctxUse = Math.min(ctx, spanCap - 1);
    const start = Math.max(1, firstHit - ctxUse);
    const end = Math.min(lines.length, Math.min(firstHit + ctxUse, start + spanCap - 1));
    const last = spans[spans.length - 1];
    if (last && start <= last.end + 1 && end <= last.start + spanCap - 1) {
      last.end = Math.max(last.end, end);
    } else if (spans.length < matchCap) {
      spans.push({ start, end, firstHit });
    }
  }
  // 真正「没给出来」的命中才算截断：合并进同一段里的命中都已经在正文里了。
  const covered = hitLines.filter((line) => spans.some((span) => line >= span.start && line <= span.end)).length;
  return { spans, matches: hitLines.length, truncated: covered < hitLines.length, dense, context: ctx };
}

/** 按字节从尾部切且不切在多字节字符中间（与 `tool-output-budget` 同一手法）。 */
function decodePrefix(text: string, maxBytes: number): string {
  const buf = Buffer.from(text, "utf8");
  if (buf.length <= maxBytes) return text;
  const end = Math.min(maxBytes, buf.length);
  for (let cut = 0; cut <= 3 && end - cut >= 0; cut += 1) {
    const slice = buf.subarray(0, end - cut).toString("utf8");
    if (!slice.endsWith("\uFFFD")) return slice;
  }
  return buf.subarray(0, end).toString("utf8");
}

/**
 * 批量读取的预算分配：**逐行发牌**——每轮每个还没读满的文件拿一行，放不下的那一行跳过。
 *
 * 这等价于 max-min 公平（小文件先给全，余量回流给大文件），但**不按文件大小的比例分**：
 * 100KB 预算下实测「1 个 300KB + 9 个 1.2KB」，按比例分时 9 个小文件各只剩 8 行、大文件也只拿到
 * 三分之一，两头都不满意；发牌则是 9 个小文件全给、剩下的全给大的。
 *
 * 文件大小不是重要性的代理量：小文件常是入口/配置（要全文），大文件常是生成物、日志、SQL
 * （开头几十行就够判断要不要继续读）。
 *
 * 以**实际 UTF-8 字节**校验，所以长行文件（minified JSON）骗不过行数。一个文件连第一行都放不下时
 * 返回 0 行，由调用方兜底给截断版，而不是让它 0 字节返回。
 */
export function allocateBatchLines(available: number[], lineBytes: number[][], budgetBytes: number): number[] {
  const quota = available.map(() => 0);
  let used = 0;
  for (let changed = true; changed;) {
    changed = false;
    for (let index = 0; index < available.length; index += 1) {
      const already = quota[index] ?? 0;
      if (already >= (available[index] ?? 0)) continue;
      const cost = lineBytes[index]?.[already] ?? 0;
      if (used + cost > budgetBytes) continue;
      used += cost;
      quota[index] = already + 1;
      changed = true;
    }
  }
  return quota;
}

/**
 * 去掉内层 `read` 拼进来的「还有 N 行 / 用 offset=X 继续」提示。
 *
 * 实测（会话 `ed13fbe3`）：`pattern` 只命中声明行时，结果尾部带着「还有 536 行，用 offset=24 继续」，
 * 模型真的又发了一次 `read offset=240`——本来就是为了不再多跑一轮，这句提示把那一轮又拉回来了。
 */
export function stripReadNotices(text: string): string {
  return text
    .split("\n")
    .filter((line) => !/^\[?\d+ more lines in file\. Use offset=\d+ to continue\.\]?$/.test(line.trim()))
    .filter((line) => !/^\[Showing lines [\d-]+ of \d+/.test(line.trim()))
    .join("\n")
    .replace(/\n+$/, "");
}

/** 读出来的正文拼成一段可读的结果：每段前面标行号范围，段间用省略号隔开。 */
export function formatPatternResult(rawPath: string, pattern: string, parts: Array<{ text: string; span: PatternSpan }>, matches: number, trashed: boolean, dense = false): string {
  const denseNote = dense ? `，命中密集（>${READ_PATTERN_DENSE_MATCHES} 处）只回命中行、不带上下文` : "";
  const head = `[pattern ${JSON.stringify(pattern)} · ${rawPath} · 命中 ${matches} 处${trashed ? `，只回前 ${parts.length} 段` : ""}${denseNote}]`;
  const body = parts.map(({ text, span }) => `--- ${span.start}-${span.end} 行（首处命中 ${span.firstHit}）---\n${text}`).join("\n\n");
  const joined = `${head}\n${body}`;
  const clipped = decodePrefix(joined, READ_PATTERN_MAX_BYTES);
  if (clipped.length === joined.length) return joined;
  return `${clipped}\n\n[命中片段太大，已按 ${Math.round(READ_PATTERN_MAX_BYTES / 1024)}KB 截断：把 pattern 写更具体，或改用 offset/limit 取整段。]`;
}

/** 内置 `read` 的参数（`pattern` / `context` 之外的一切保持原样）。 */
const READ_PATTERN_PARAMS = Type.Object({
  path: Type.Optional(Type.String({ description: "Path to the file to read (relative or absolute). Use either path or paths." })),
  paths: Type.Optional(Type.Array(Type.String(), {
    minItems: 1,
    maxItems: READ_BATCH_MAX_PATHS,
    description: "Read multiple text files in one call. Use either path or paths; pattern/context/offset/limit apply to every file.",
  })),
  offset: Type.Optional(Type.Number({ description: "Line number to start reading from (1-indexed). Ignored when `pattern` is given." })),
  limit: Type.Optional(Type.Number({ description: "Maximum number of lines to read. Ignored when `pattern` is given." })),
  pattern: Type.Optional(
    Type.String({
      description:
        "Regex to search for in the file. When given, returns the matched lines plus surrounding context instead of a line range — use this instead of running grep/sed and then reading the hit lines. Prefer a specific pattern (a field name, an error string).",
    }),
  ),
  context: Type.Optional(Type.Number({ description: `Lines of context around each match (default ${READ_PATTERN_DEFAULT_CONTEXT}). Only used with \`pattern\`.` })),
});

export function createToolReadPatternExtension(options: { cwd?: string; enabled?: boolean; context?: number } = {}): (pi: ExtensionAPI) => void {
  const enabled = options.enabled ?? resolveReadPatternEnabled();
  return (pi: ExtensionAPI): void => {
    if (!enabled) return;
    let base: ReturnType<typeof createReadToolDefinition> | undefined;
    const baseOf = (cwd: string): ReturnType<typeof createReadToolDefinition> => {
      base ??= createReadToolDefinition(cwd);
      return base;
    };
    pi.registerTool({
      name: "read",
      label: "read",
      description:
        `Read one file with \`path\`, or several text files with \`paths\` in one call. Supports text files and images (jpg, png, gif, webp, bmp). Images are sent as attachments. ` +
        `For text files, pass \`pattern\` (a regex) to get the matched lines with surrounding context — that replaces "grep for the line number, then read it". ` +
        `Without \`pattern\`, returns a line range via offset/limit (output truncated to 2000 lines or 50KB).`,
      promptSnippet: "Read file contents",
      promptGuidelines: [
        "Use read to examine files instead of cat or sed.",
        "To find a specific place in a file, pass `pattern` to read instead of grepping and then reading the hit range.",
        "When checking several candidate files, pass `paths` in one read call instead of issuing one read per file.",
      ],
      parameters: READ_PATTERN_PARAMS,
      async execute(toolCallId, params, signal, onUpdate, ctx) {
        const cwd = ctx?.cwd ?? options.cwd ?? process.cwd();
        const tool = baseOf(cwd);
        const rawPattern = typeof params.pattern === "string" ? params.pattern : "";
        if (params.path && params.paths?.length) {
          return { content: [{ type: "text" as const, text: "`path` 与 `paths` 二选一：批量读取请只传 `paths`。" }], details: { isError: true } };
        }
        const requestedPaths = params.paths?.length ? params.paths : params.path ? [params.path] : [];
        if (!requestedPaths.length) {
          return { content: [{ type: "text" as const, text: "读文件需要传 `path` 或 `paths`。" }], details: { isError: true } };
        }
        let pattern: RegExp;
        if (rawPattern.trim()) {
          try {
            pattern = new RegExp(rawPattern, "m");
          } catch (error) {
            return { content: [{ type: "text" as const, text: `无效的正则 ${JSON.stringify(rawPattern)}：${error instanceof Error ? error.message : String(error)}` }], details: { isError: true } };
          }
        }
        const ctxLines = typeof params.context === "number" && params.context >= 0 ? params.context : (options.context ?? READ_PATTERN_DEFAULT_CONTEXT);
        const readOne = async (rawPath: string, id: string) => {
          if (!rawPattern.trim()) {
            // 没给 pattern：与内置 read 完全一致（一行都不改，避免「加了参数反而读错」）。
            return tool.execute(id, { path: rawPath, offset: params.offset, limit: params.limit }, signal, onUpdate, ctx);
          }
          const absolutePath = path.resolve(cwd, rawPath);
          let text: string;
          try {
            text = readFileSync(absolutePath, "utf8");
          } catch (error) {
            return { content: [{ type: "text" as const, text: `读不到 ${rawPath}：${error instanceof Error ? error.message : String(error)}` }], details: { isError: true } };
          }
          const lines = text.split("\n");
          const { spans, matches, truncated, dense } = findPatternSpans(lines, pattern, ctxLines);
          if (!spans.length) {
            return {
              content: [{
                type: "text" as const,
                text: `[pattern ${JSON.stringify(rawPattern)} · ${rawPath} · 0 处命中]（没有匹配行。也许该换 pattern，或这个文件本来就没这段内容。）`,
              }],
              details: { matches: 0, spans: [] },
            };
          }
          const parts: Array<{ text: string; span: PatternSpan }> = [];
          for (const span of spans) {
            const result = await tool.execute(`${id}/${span.start}`, { path: rawPath, offset: span.start, limit: span.end - span.start + 1 }, signal, undefined, ctx);
            const body = result.content.find((block) => block.type === "text");
            parts.push({ text: stripReadNotices(body?.type === "text" ? body.text : ""), span });
          }
          return { content: [{ type: "text" as const, text: formatPatternResult(rawPath, rawPattern, parts, matches, truncated, dense) }], details: { matches, spans, dense } };
        };

        if (requestedPaths.length === 1) return readOne(requestedPaths[0]!, toolCallId);

        // 带 pattern 的批量：每个文件各回自己的命中片段（单份已受 8KB 限），最后按总预算兜一次底。
        if (rawPattern.trim()) {
          const sections: string[] = [];
          const blocks: Array<{ type: "image"; data: string; mimeType: string }> = [];
          let failed = 0;
          for (const [index, rawPath] of requestedPaths.entries()) {
            const result = await readOne(rawPath, `${toolCallId}/${index}`);
            if ((result.details as { isError?: boolean } | undefined)?.isError) failed += 1;
            const text = result.content.filter((block) => block.type === "text").map((block) => block.text).join("\n");
            sections.push(`=== ${rawPath} ===\n${text || "(无文本输出)"}`);
            for (const block of result.content) if (block.type === "image") blocks.push(block);
          }
          const joined = sections.join("\n\n");
          const clipped = decodePrefix(joined, READ_BATCH_MAX_BYTES);
          const clippedText = clipped === joined
            ? joined
            : `${clipped}\n\n[批量读取已按 ${Math.round(READ_BATCH_MAX_BYTES / 1024)}KB 截断：把 pattern 写更具体，或单独 read 某个 path。]`;
          return {
            content: [{ type: "text" as const, text: clippedText }, ...blocks],
            details: { paths: requestedPaths, isError: failed === requestedPaths.length },
          };
        }

        // 无 pattern 的批量：**按行分配预算**，每个文件都拿到一段，切点落在行边界。
        //
        // 旧实现是「每个文件读全文 → 拼起来 → 按字节切前缀」：预算按顺序分配，谁排前面谁活，
        // 后面的文件读了、算了、整个丢掉（2026-12-10：第二个 3.1KB 文件 0 字节返回）；切点还会落
        // 在 `const onDoubleClick` 这种半行上，模型既不知道还剩多少行、也不知道该用哪个 offset 续读。
        const startLine = typeof params.offset === "number" && params.offset >= 1 ? Math.floor(params.offset) : 1;
        const limitCap = typeof params.limit === "number" && params.limit > 0 ? Math.floor(params.limit) : Number.POSITIVE_INFINITY;
        type BatchEntry =
          | { kind: "image"; rawPath: string }
          | { kind: "text"; rawPath: string; total: number; lines: string[]; available: number; quota: number }
          | { kind: "error"; rawPath: string; message: string };
        const entries: BatchEntry[] = [];
        for (const rawPath of requestedPaths) {
          if (IMAGE_EXTENSIONS.has(path.extname(rawPath).toLowerCase())) {
            entries.push({ kind: "image", rawPath });
            continue;
          }
          try {
            const absolutePath = path.resolve(cwd, rawPath);
            const size = statSync(absolutePath).size;
            if (size > READ_BATCH_MAX_FILE_BYTES) {
              entries.push({ kind: "error", rawPath, message: `${rawPath} 有 ${(size / 1024 / 1024).toFixed(1)}MB，超出批量读取的单文件上限：请用 \`pattern\` 定位，或 \`offset\`/\`limit\` 取一段。` });
              continue;
            }
            const lines = readFileSync(absolutePath, "utf8").split("\n");
            const available = Math.max(0, Math.min(limitCap, lines.length - (startLine - 1)));
            entries.push({ kind: "text", rawPath, total: lines.length, lines, available, quota: 0 });
          } catch (error) {
            entries.push({ kind: "error", rawPath, message: `读不到 ${rawPath}：${error instanceof Error ? error.message : String(error)}` });
          }
        }
        const textEntries = entries.filter((entry): entry is Extract<BatchEntry, { kind: "text" }> => entry.kind === "text");
        const textBudget = Math.max(4 * 1024, READ_BATCH_MAX_BYTES - textEntries.length * READ_BATCH_ENTRY_OVERHEAD);
        const quotas = allocateBatchLines(
          textEntries.map((entry) => entry.available),
          textEntries.map((entry) => entry.lines.slice(startLine - 1, startLine - 1 + entry.available).map((line) => Buffer.byteLength(line, "utf8") + 1)),
          textBudget,
        );
        textEntries.forEach((entry, index) => { entry.quota = quotas[index] ?? 0; });

        const textParts: string[] = [];
        const extraBlocks: Array<{ type: "image"; data: string; mimeType: string }> = [];
        let failures = 0;
        for (const entry of entries) {
          if (entry.kind === "error") {
            failures += 1;
            textParts.push(`=== ${entry.rawPath} ===\n${entry.message}`);
            continue;
          }
          if (entry.kind === "image") {
            const result = await baseOf(cwd).execute(`${toolCallId}/${entry.rawPath}`, { path: entry.rawPath }, signal, undefined, ctx);
            if ((result.details as { isError?: boolean } | undefined)?.isError) failures += 1;
            const text = result.content.filter((block) => block.type === "text").map((block) => block.text).join("\n");
            textParts.push(`=== ${entry.rawPath} ===\n${text || "(图片)"}`);
            for (const block of result.content) if (block.type === "image") extraBlocks.push(block);
            continue;
          }
          if (entry.available <= 0) {
            textParts.push(`=== ${entry.rawPath} ===\n[共 ${entry.total} 行，offset=${startLine} 已超出文件末尾]`);
            continue;
          }
          if (entry.quota <= 0) {
            // 兜底：第一行就超过整批预算（minified JSON / 单行 SQL）。给截断版，而不是 0 字节。
            const first = entry.lines[startLine - 1] ?? "";
            const room = Math.max(512, Math.min(4096, Math.floor(textBudget / Math.max(1, textEntries.length))));
            textParts.push(`=== ${entry.rawPath} ===\n[共 ${entry.total} 行，首行 ${Buffer.byteLength(first, "utf8")} 字节超过本批预算，只给截断版]\n${decodePrefix(first, room)}`);
            continue;
          }
          const from = startLine;
          const to = from + entry.quota - 1;
          // 每个文件都自己说清「共多少行、给了哪几行、从哪续读」：模型不用再从缺失的线索里猜。
          const note = to >= entry.total
            ? `[共 ${entry.total} 行${from > 1 ? `，本次给了 ${from}-${to} 行` : "，全文"}]`
            : `[共 ${entry.total} 行，本次给了 ${from}-${to} 行；续读 offset=${to + 1}]`;
          textParts.push(`=== ${entry.rawPath} ===\n${note}\n${entry.lines.slice(from - 1, to).join("\n")}`);
        }

        const joined = textParts.join("\n\n");
        // 行粒度 + 标注开销可能让结果略微越过硬顶：真超了就按字节切（极少发生）。
        const clipped = decodePrefix(joined, READ_BATCH_MAX_BYTES);
        const text = clipped === joined
          ? joined
          : `${clipped}\n\n[批量读取已按 ${Math.round(READ_BATCH_MAX_BYTES / 1024)}KB 截断：减少 paths。]`;
        return {
          content: [{ type: "text" as const, text }, ...extraBlocks],
          details: { paths: requestedPaths, isError: failures === requestedPaths.length },
        };
      },
    });
  };
}
