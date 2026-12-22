/**
 * 把一条助手消息拆成「过程中的插话」+「末尾那段答案」。
 *
 * 为什么要拆：一轮对话在数据里是**一条**消息。模型每经一次工具往返都会说一句话（「我先读计划」、
 * 「已提交，进入后台排队」……），这些句子和最后的答案被拼接在同一个 `text` 里，只靠 `\n\n` 分隔。
 * 有过程投影（`TraceBlocks` 的 segments）时，插话本来会就地渲染成独立气泡；但投影只活在内存里
 * （最近 `LIVE_TURN_LIMIT` 轮），重新打开旧会话时它不存在，整段就退回成一整片连续文字——用户看到的
 * 是「我发过的十几条消息被合并成一条」（2026-12-08 报的就是这个）。
 *
 * 判定只用文本自身能给出的证据（没有投影可用时，文本是唯一线索）：
 * - 插话 = **短**（≤ `ASIDE_MAX_CHARS`）、**不是块级结构**（不是列表/标题/代码/表格/引用/加粗标签）；
 * - 从开头起数连续满足的块，数到第一个结构化块为止；不足 `MIN_ASIDES` 块就不拆——单独一句短结论
 *   属于答案，拎出来会让结论与正文脱节；
 * - 剩下的（含长段落、列表、代码块、表格、`**小标题**：`）全部归答案，答案保持文档流排版，长报告
 *   不会被拆碎。
 *
 * 纯函数、不碰 DOM，单测见 `common/tests/message-split.test.ts`。
 */

/** 块级结构的开头：这些块是「正文」，不是过程中的一句话。 */
const BLOCK_START = /^\s*(#{1,6}\s|[-*+]\s|\d+[.)]\s|>|\||```|~~~|\*\*)/;
/** 以冒号收尾的是「下面我要列几件事」的引子，属于紧随其后的那段正文，不是独立的一句话。 */
const LEAD_IN_END = /[：:]\s*$/;
/** 一句插话的长度上限。超过这个长度它已经有段落量了，应当留在答案里按文档流读。 */
const ASIDE_MAX_CHARS = 200;
/** 至少这么多段才拆：一段不拆，避免把「一句话结论」从答案里剥离出去。 */
const MIN_ASIDES = 2;

export interface SplitAssistantText {
  /** 过程中的插话，按时间顺序；空数组表示这条消息不做拆分。 */
  asides: string[];
  /** 交给文档流渲染的部分（可能是全文）。 */
  answer: string;
}

/**
 * @param text 落库的正文（唯一内容真源）。
 * @param steps 这一轮跑过几次工具调用。`0` = 纯聊天式回答，一句都不拆；缺省 = 旧记录/未知，
 *   按文本判定。由平台在落库时记下（`SessionMessage.steps`）。
 */
export function splitAssistantText(text: string, steps?: number): SplitAssistantText {
  if (steps === 0) return { asides: [], answer: text };
  const blocks = text.split(/\n{2,}/).map((block) => block.trim()).filter(Boolean);
  if (blocks.length < MIN_ASIDES + 1) return { asides: [], answer: text };
  const isAside = (block: string): boolean => block.length <= ASIDE_MAX_CHARS && !BLOCK_START.test(block) && !LEAD_IN_END.test(block);
  let end = 0;
  while (end < blocks.length && isAside(blocks[end])) end += 1;
  // 一路到尾都是短句：最后一段仍然是答案（一轮不可能只有插话没有答复）。
  if (end === blocks.length) end -= 1;
  if (end < MIN_ASIDES) return { asides: [], answer: text };
  return { asides: blocks.slice(0, end), answer: blocks.slice(end).join("\n\n") };
}
