import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

/**
 * 用户看得见的文字里不该出现计划内部术语。
 *
 * 为什么需要这一层（2026-12-07 用户两次纠正）：计划表是**给平台看的**结构（层、步、完成判据），
 * 但模型很自然会把内部词汇直接说给用户听——「第一步完成」「第 2/3 步」。规则写在注入里只能算提醒，
 * 模型每一轮都可能忘；而用户看到的是结果，不是它内部的记账方式。
 *
 * 所以这里做一次机械清理：**只删进度前缀**，不动结论、不动事实。宁可少说一句内部
 * 进度，也不能让它漏到用户眼前。
 *
 * 保守起见只处理明确指向计划结构的写法：正常表达（例如「分三层意思」「第一步先备份」里的「第一步」）
 * 也一并去掉「第 N 步」——那确实也是计划用词，界面上照说人话即可。
 */

/**
 * 计划结构里才会出现的词：命中就按人话替换或直接删掉。
 *
 * 两类分开处理，因为它们性质不同：
 * - **阿拉伯数字编号**（`第 2 层`、`第 2/3 步`）是内部记账，删掉——用户不需要看我跑到第几步。
 * - **中文序数**（`第一层`、`第二层`）是 2026-12-07 用户点名要改的说法：昨天我只写了 `\\d+`，中文数字
 *   全漏网，于是「第一层 第二层」原样漏到眼前。中文序数**改写**成「第一步 第二步」——那就是人话。
 */
const NUM = "[0-9]+";
const CN_ORDINAL_LAYER = /第([一二三四五六七八九十百两]+)层/g;
const TERM_REWRITES: Array<[RegExp, string]> = [
  // 路径表 → 计划（同义，用户更熟）
  [/路径表/g, "计划"],
  // `第一层` / `第二层` → `第一步` / `第二步`：换词，保留序数
  [CN_ORDINAL_LAYER, "第$1步"],
  // `第 2/3 层`、`第 2/3 步`、`第 1 层`、`第 1 步`：内部记账，删掉
  [new RegExp(`第\\s*${NUM}\\s*\\/\\s*${NUM}\\s*[层步]`, "g"), ""],
  [new RegExp(`第\\s*${NUM}\\s*[层步]`, "g"), ""],
];

/** 清掉术语前缀后只剩标点、或只剩一句「完成」的空壳行。 */
const EMPTY_SHELL = /^[\s，,。.、:：\-—]*(?:已完成|完成|好了|做完了)?[\s。．.！!，,、:：\-—]*$/;

function tidy(line: string): string {
  let out = line;
  for (const [pattern, replacement] of TERM_REWRITES) out = out.replace(pattern, replacement);
  out = out.replace(/^[\s，,。.、:：\-—]+/, "");
  // 步号被删后常见的空壳开头：`完成。结论：…` → `结论：…`（只在句首、且后面还有内容时）
  out = out.replace(/^(?:已完成|完成)(?=[\s。．.！!，,、:：\-—])[\s，,。.、:：\-—]*/, "");
  return out.replace(/[ \t]{2,}/g, " ");
}

/**
 * 把一段给用户看的文字里的计划术语清掉。整行只剩标点或一句「完成」时直接丢掉，不留下空行。
 * 纯函数、可单测：这是机制里唯一会改写用户可见内容的地方，行为必须可复现。
 *
 * **代码块与行内代码原样保留**（2026-12-07 实测：文档里引用「第 1 步先备份」被改成「先备份」，
 * 引用就失真了）。围栏代码（``` / ~~~）跨行跟踪，行内 `code` 只跳过那一小段。
 */
export function stripPlanJargon(text: string): string {
  if (!text) return text;
  const kept: string[] = [];
  let inFence = false;
  for (const line of text.split("\n")) {
    // 围栏边界行原样保留，并翻转状态。
    if (/^\s*(?:```|~~~)/.test(line)) {
      inFence = !inFence;
      kept.push(line);
      continue;
    }
    if (inFence) {
      kept.push(line);
      continue;
    }
    // 不碰缩进：代码块与列表的层级要保留，只清理正文里的术语。
    const indent = line.match(/^(\s*)/)?.[1] ?? "";
    const body = line.slice(indent.length);
    const cleaned = tidyPreservingInlineCode(body);
    if (EMPTY_SHELL.test(cleaned)) {
      // 原本就是空行 → 保留（段落分隔）；被清理成空壳 → 整行丢弃
      if (!body.trim()) kept.push("");
      continue;
    }
    kept.push(indent + cleaned);
  }
  return kept.join("\n").replace(/\n{3,}/g, "\n\n").replace(/^\n+/, "").replace(/\s+$/, "");
}

/** 只清理行内代码之外的部分，`` `code` `` 原样保留。 */
function tidyPreservingInlineCode(line: string): string {
  let out = "";
  let index = 0;
  while (index < line.length) {
    const tick = line.indexOf("`", index);
    if (tick < 0) {
      out += tidy(line.slice(index));
      break;
    }
    const close = line.indexOf("`", tick + 1);
    if (close < 0) {
      // 未闭合的反引号：剩下的当普通文字处理（宁可清理也不整行跳过）。
      out += tidy(line.slice(index));
      break;
    }
    out += tidy(line.slice(index, tick));
    out += line.slice(tick, close + 1);
    index = close + 1;
  }
  return out;
}

/** 判断这段文字里是否真的出现了计划术语（用来决定要不要改写）。 */
export function hasPlanJargon(text: string): boolean {
  return TERM_REWRITES.some(([pattern]) => {
    pattern.lastIndex = 0;
    return pattern.test(text);
  });
}

/**
 * Clean only the finalized assistant text. This is independent of planning tools: the model can still
 * mention internal step numbers, but the user never needs to see them.
 */
export function createPlanJargonCleanupExtension(): (pi: ExtensionAPI) => void {
  return (pi: ExtensionAPI): void => {
    pi.on("message_end", (event) => {
      const message = event.message as { role?: string; content?: unknown };
      if (message?.role !== "assistant" || !Array.isArray(message.content)) return undefined;
      let changed = false;
      const content = message.content.map((part: unknown) => {
        const item = part as { type?: string; text?: string };
        if (item?.type !== "text" || typeof item.text !== "string" || !hasPlanJargon(item.text)) return part;
        changed = true;
        return { ...item, text: stripPlanJargon(item.text) };
      });
      return changed ? { message: { ...message, content } as never } : undefined;
    });
  };
}
