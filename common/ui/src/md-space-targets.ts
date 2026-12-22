/**
 * 把 Markdown 里「目标地址带空格」的图片/链接补上尖括号，让它们真的能渲染。
 *
 * 为什么需要（2026-12-06 用户实测）：Agent 给出的本机路径经常带空格——
 * `/tmp/中文路径测试/图 片.png`、`artifacts/my report.pdf`。CommonMark 规定
 * `![](…)` / `[…](…)` 的目的地遇到空白就**结束**，于是整段退化成纯文本：
 * `![外部](file:///tmp/中文路径测试/图 片.png)` 渲染出来就是这串字符本身，用户看到的是
 * 「一句话，不是图」。这不是取字节的问题（`/api/local-file` 对带空格路径返回 200，已实测），
 * 而是 Markdown 语法层根本没认出这是图片。
 *
 * 标准写法是 `![alt](<带 空格 的路径>)`（尖括号包起来）。实测这样渲染正常（`src` 会被改写成
 * 本机文件通道）。用户/AI 都不会主动写尖括号，所以这里在解析前补上。
 *
 * 三条克制：
 * - **围栏代码块内不动**：那里的内容是「要显示的代码」，改一个字都是错的；
 * - **行内代码不动**：`\`![](a b.png)\`` 是在讲语法，不该被执行；
 * - **已经带尖括号的、或引号标题解析不出来的，原样返回**——宁可不修，也不要改坏一句正常的话。
 *
 * 不变式：对无需修复的文本，返回值与输入逐字相同。
 */

/** 围栏代码块的开合标记（与 markdown-blocks.ts 同一套判定）。 */
const FENCE = /^(```+|~~~+)/;
/** 行内链接/图片：`![alt](dest)` 与 `[text](dest)`，alt/text 内不允许出现 `]`。 */
const INLINE = /(!?\[[^\]]*\]\()([^)\n]+)(\))/g;
/** 目的地址后面还跟着 `"title"` 的形态：把标题剥出来再处理路径部分。 */
const WITH_TITLE = /^(.*?)(\s+"[^"]*")$/;

function fixTarget(dest: string): string | null {
  if (!dest.trim()) return null;
  // 已经是 `<...>` 标准写法：不动。
  if (dest.startsWith("<")) return null;
  const titled = WITH_TITLE.exec(dest);
  const path = titled?.[1] ?? dest;
  const title = titled?.[2] ?? "";
  // 没有空白就没有这个问题；也避开 `[text](a b "t")` 这类本来就该由作者写清的歧义。
  if (!/\s/.test(path.trim())) return null;
  return `<${path.trim()}>${title}`;
}

function fixLine(line: string): string {
  // 行内代码先摘出来（用占位符换回），否则 `![](a b.png)` 这种讲语法的示例会被改写。
  const spans: string[] = [];
  const masked = line.replace(/`[^`]*`/g, (code) => {
    spans.push(code);
    return `\u0000${spans.length - 1}\u0000`;
  });
  const fixed = masked.replace(INLINE, (whole, head: string, dest: string, tail: string) => {
    const next = fixTarget(dest);
    return next === null ? whole : `${head}${next}${tail}`;
  });
  return fixed.replace(/\u0000(\d+)\u0000/g, (_m, index: string) => spans[Number(index)] ?? "");
}

export function fixSpaceTargets(text: string): string {
  if (!text || !/\[[^\]]*\]\(/.test(text)) return text;
  const lines = text.split("\n");
  let fence: string | null = null;
  let changed = false;
  const out = lines.map((line) => {
    const opening = FENCE.exec(line.trimStart());
    if (opening) {
      const marker = opening[1]![0]!;
      if (fence === null) fence = marker;
      else if (fence === marker) fence = null;
      return line;
    }
    if (fence !== null) return line;
    const fixed = fixLine(line);
    if (fixed !== line) changed = true;
    return fixed;
  });
  return changed ? out.join("\n") : text;
}
