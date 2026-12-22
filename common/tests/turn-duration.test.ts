import { describe, expect, it } from "vitest";
import { turnDurationLabel, turnSeconds } from "../ui/src/turnDuration.js";

const asked = { role: "user" as const, createdAt: "2026-12-07T06:00:00.000Z", executionId: "exec-1" };
const answer = { createdAt: "2026-12-07T06:02:13.000Z", executionId: "exec-1" };

describe("turnSeconds", () => {
  it("同一轮：用户发起到回答落地之间的真实秒数", () => {
    expect(turnSeconds([asked, { role: "assistant", ...answer }], answer)).toBe(133);
  });

  it("只说人话，不露秒以下的精度", () => {
    const quick = { createdAt: "2026-12-07T06:00:00.400Z", executionId: "exec-1" };
    expect(turnSeconds([asked, { role: "assistant", ...quick }], quick)).toBe(0);
    // 界面至少说 1s：0s 读起来像没跑
    expect(turnDurationLabel([asked, { role: "assistant", ...quick }], quick, "用时")).toBe("用时 1s");
  });

  it("取的是同一 executionId 的那条，不串到上一轮", () => {
    const otherRound = { role: "user" as const, createdAt: "2026-12-07T05:00:00.000Z", executionId: "exec-0" };
    expect(turnSeconds([otherRound, asked, { role: "assistant", ...answer }], answer)).toBe(133);
  });

  it("对不上执行 id / 没有执行 id / 时间倒挂时不给数（宁可不显示，也不给假数字）", () => {
    expect(turnSeconds([{ ...asked, executionId: "exec-x" }], answer)).toBeUndefined();
    expect(turnSeconds([asked], { createdAt: asked.createdAt })).toBeUndefined();
    const backwards = { createdAt: "2026-12-07T05:59:00.000Z", executionId: "exec-1" };
    expect(turnSeconds([asked, { role: "assistant", ...backwards }], backwards)).toBeUndefined();
    expect(turnDurationLabel([asked], { createdAt: asked.createdAt }, "用时")).toBeUndefined();
  });

  it("时长按人话格式，而不是裸秒数", () => {
    expect(turnDurationLabel([asked, { role: "assistant", ...answer }], answer, "用时")).toBe("用时 2m13s");
  });
});
