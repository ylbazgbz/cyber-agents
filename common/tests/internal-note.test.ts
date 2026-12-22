import { describe, expect, it } from "vitest";
import { INTERNAL_OUTPUT_MARK, markInternal } from "../engine/runtime/internal-note.js";
import { INTERNAL_OUTPUT_MARK as UI_MARK, isInternalOutput } from "../ui/src/toolPreview.js";

/**
 * 「只对模型说」的记号必须两侧一致。
 *
 * 引擎侧在正文首行写记号，界面侧靠同一个字符串认它并整段不画。任一侧改词不会报错，只会让
 * 「用户已要求不要看到的行话」重新出现在屏幕上——所以钉在这里。
 */
describe("INTERNAL_OUTPUT_MARK 与界面认的记号必须一致", () => {
  it("两端是同一个字符串", () => {
    expect(INTERNAL_OUTPUT_MARK).toBe(UI_MARK);
  });

  it("引擎侧打上记号，界面侧就认得出（含前导空白）", () => {
    const text = markInternal("验收缺口（自己看，别逐条复述给用户）：\n有 2 条验收条件没汇报");
    expect(isInternalOutput(text)).toBe(true);
    expect(isInternalOutput(`\n  ${text}`)).toBe(true);
  });

  it("普通工具输出不会被误判成内部记账", () => {
    expect(isInternalOutput("total 12\ndrwxr-xr-x")).toBe(false);
    expect(isInternalOutput("")).toBe(false);
    expect(isInternalOutput(undefined)).toBe(false);
    // 只认首行：[internal] 出现在正文中间不算（那是用户自己的文字）。
    expect(isInternalOutput("说明：\n[internal] 这是用户写的")).toBe(false);
  });
});
