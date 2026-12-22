import { describe, expect, it } from "vitest";
import { splitAssistantText } from "../ui/src/message-split.js";

/**
 * 真实样本（comfyui专家 2026-12-08 07:14 那一轮，缩写）：一轮对话在数据里是一条消息，模型每经一次
 * 工具往返说的一句话都拼在同一个 `text` 里，界面原来整段当文档流渲染——十几句话读成一坨「被合并的
 * 消息」。
 */
const REAL = `并行做三件事：用 ASR 取前 10 秒真实台词、裁参考图、写提示词。

台词已取得。我看一眼参考图确认场景与服装，同时写提示词。

已提交，进入后台排队。等待加载时我写核验脚本。

**正在做的事**：用参考图生成 768×1152 的说话视频。

**已经准备的依据**：
- 音频截断到 10.125 秒，正好 243 帧，落在合法取值上，不用凑。
- 提示词已通过官方格式检查。`;

describe("splitAssistantText", () => {
  it("把过程中的一句话拆成插话，长段与列表留在答案里", () => {
    const { asides, answer } = splitAssistantText(REAL);
    expect(asides).toEqual([
      "并行做三件事：用 ASR 取前 10 秒真实台词、裁参考图、写提示词。",
      "台词已取得。我看一眼参考图确认场景与服装，同时写提示词。",
      "已提交，进入后台排队。等待加载时我写核验脚本。",
    ]);
    expect(answer.startsWith("**正在做的事**")).toBe(true);
    expect(answer).toContain("- 提示词已通过官方格式检查。");
  });

  it("只有一个短句的回答不拆", () => {
    const text = "只有一句结论。";
    expect(splitAssistantText(text)).toEqual({ asides: [], answer: text });
  });

  it("一段短句 + 一段答案也不拆（只有一块不算过程插话）", () => {
    const text = "先看一眼。\n\n参考图是室内白墙、红裙黑长直发半身，写官方六段式提示词。";
    expect(splitAssistantText(text)).toEqual({ asides: [], answer: text });
  });

  it("列表/标题/代码/引用不进插话", () => {
    const text = `## 结论\n\n- 甲\n- 乙\n\n\`\`\`bash\nls\n\`\`\`\n\n> 备注\n\n收尾。`;
    expect(splitAssistantText(text).asides).toEqual([]);
  });

  it("过长的段落不算插话——已经有段落量的话属于正文", () => {
    const long = "很".repeat(201);
    const text = `${long}\n\n${long}\n\n答案。`;
    expect(splitAssistantText(text).asides).toEqual([]);
  });

  it("通篇都是短句时最后一段仍是答案", () => {
    const { asides, answer } = splitAssistantText("第一句。\n\n第二句。\n\n第三句。");
    expect(asides).toEqual(["第一句。", "第二句。"]);
    expect(answer).toBe("第三句。");
  });

  it("答案之后不再有插话：只从开头数连续满足的块", () => {
    const text = `甲说过的话。\n\n乙说过的话。\n\n${"正".repeat(210)}\n\n尾巴短句。`;
    const { asides, answer } = splitAssistantText(text);
    expect(asides).toEqual(["甲说过的话。", "乙说过的话。"]);
    expect(answer.endsWith("尾巴短句。")).toBe(true);
  });
});
