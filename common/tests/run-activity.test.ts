import { setActiveLocale } from "../ui/src/i18n/index.js";
setActiveLocale("zh");
import { describe, expect, it } from "vitest";
import { elapsedLabel, formatDuration, runStage } from "../ui/src/runActivity.js";
import type { LiveSegment } from "../ui/src/types.js";

const thinking: LiveSegment = { kind: "thinking", text: "…" };
const waiting: LiveSegment = { kind: "wait" };
const notice: LiveSegment = { kind: "notice", text: "重试 1/3：connect timeout" };
const text: LiveSegment = { kind: "text", text: "…" };
const runningTool: LiveSegment = { kind: "tool", callId: "1", tool: "bash", done: false };
const doneTool: LiveSegment = { kind: "tool", callId: "1", tool: "bash", done: true };

describe("formatDuration", () => {
  it("reads as a duration, not a raw second count", () => {
    expect(formatDuration(45)).toBe("45s");
    expect(formatDuration(60)).toBe("1m");
    expect(formatDuration(133)).toBe("2m13s");
    expect(formatDuration(3900)).toBe("1h05m");
  });
});

describe("runStage", () => {
  it("reads what the run is doing off its last segment", () => {
    expect(runStage(undefined)).toEqual({ stage: "正在思考" });
    expect(runStage(thinking)).toEqual({ stage: "正在思考" });
    expect(runStage(waiting)).toEqual({ stage: "正在思考" });
    expect(runStage(text)).toEqual({ stage: "正在生成回复" });
    expect(runStage(runningTool)).toEqual({ stage: "正在执行工具", tool: "bash" });
    expect(runStage(notice)).toEqual({ stage: "正在重试" });
  });

  it("a finished tool no longer claims to be executing", () => {
    expect(runStage(doneTool)).toEqual({ stage: "正在思考" });
  });
});

describe("elapsedLabel", () => {
  it("carries a human-readable elapsed time", () => {
    expect(elapsedLabel(133)).toBe("2m13s");
    expect(elapsedLabel(1200)).toBe("20m");
  });

  it("never renders a negative clock, and floors fractional seconds", () => {
    expect(elapsedLabel(-4)).toBe("0s");
    expect(elapsedLabel(2.8)).toBe("2s");
  });
});
