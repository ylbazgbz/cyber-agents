import { describe, expect, it } from "vitest";
import { addTally, countChars, estimateContextTokens, estimateMessageTokens, estimateStreamTokens, formatUsageMeter, messageSpeed, streamSpeed, STREAM_WINDOW_MS } from "../engine/session/usage-meter.js";
import type { RuntimeMeter } from "../engine/runtime/types.js";

/**
 * 这一行每轮都在上下文里，所以每个边界都值得钉住：数字读不动（`1160000`）、假数据（除不尽的百分比、
 * 算不出价格却报 `$0.00`）、缺失项被折成 0，三种都会让模型把「省着用」这件事判断错。
 */
describe("formatUsageMeter", () => {
  it("报上下文占用、累计 token、花费与已跑时长，一行读完", () => {
    const meter: RuntimeMeter = {
      tokens: { input: 1_160_000, output: 12_000, cacheRead: 900_000, cacheWrite: 0 },
      cost: 2.66,
      context: { tokens: 84_000, contextWindow: 200_000, percent: 42 },
    };
    expect(formatUsageMeter({ meter, elapsedMs: 31 * 60_000 })).toBe(
      "[用量] 上下文 84k/200k（42%） · 累计 in 1.16M（缓存 900k） out 12k · $2.66 · 已跑 31 分",
    );
  });

  it("窗口未知时不编百分比，只报占用", () => {
    const meter: RuntimeMeter = { tokens: { input: 0, output: 0 }, context: { tokens: 60_000 } };
    expect(formatUsageMeter({ meter })).toBe("[用量] 上下文 60k");
  });

  it("价格与缓存都算不出来时整项省略，不写 $0.00", () => {
    const meter: RuntimeMeter = { tokens: { input: 50_000, output: 10_000 } };
    expect(formatUsageMeter({ meter })).toBe("[用量] 累计 in 50k out 10k");
  });

  it("刚压缩完没有任何数字：返回 null，调用方就不发这一段", () => {
    expect(formatUsageMeter({ meter: { tokens: { input: 0, output: 0 } } })).toBeNull();
  });

  it("一小时以上给小时+分，30 秒内的早轮按 1 分", () => {
    const meter: RuntimeMeter = { tokens: { input: 1_000, output: 100 } };
    expect(formatUsageMeter({ meter, elapsedMs: 125 * 60_000 })).toContain("已跑 2 小时 5 分");
    expect(formatUsageMeter({ meter, elapsedMs: 5_000 })).toContain("已跑 1 分");
  });

  it("小额花费保留四位小数，否则一律两位", () => {
    expect(formatUsageMeter({ meter: { tokens: { input: 10, output: 1 }, cost: 0.0042 } })).toContain("$0.0042");
    expect(formatUsageMeter({ meter: { tokens: { input: 10, output: 1 }, cost: 12.3456 } })).toContain("$12.35");
  });

  it("没有真实 usage 的估算值标 ≈", () => {
    const meter: RuntimeMeter = { tokens: { input: 0, output: 0 }, context: { tokens: 60_000, estimated: true } };
    expect(formatUsageMeter({ meter })).toBe("[用量] 上下文 ≈60k");
  });
});

/**
 * 界面那一行的速率：只报**量出来的**速度（真实 token ÷ 真生成时长）。算不出的情形必须返回 undefined
 * 而不是 0 或估算值——用户会拿这个数字判断「模型卡了没有」。
 */
describe("messageSpeed", () => {
  it("真实产出除真实时长", () => {
    expect(messageSpeed({ output: 600, elapsedMs: 15_000 })).toEqual({ tokensPerSecond: 40, elapsedMs: 15_000 });
  });

  it("没 token（纯工具轮、被立即停掉）不报", () => {
    expect(messageSpeed({ output: 0, elapsedMs: 10_000 })).toBeUndefined();
  });

  it("没时长（没看到首个内容块）不报", () => {
    expect(messageSpeed({ output: 600 })).toBeUndefined();
  });

  it("短于 250ms 的按门槛时长计：给下界，不出假峰值也不消失", () => {
    expect(messageSpeed({ output: 25, elapsedMs: 1 })).toEqual({ tokensPerSecond: 100, elapsedMs: 250 });
    expect(messageSpeed({ output: 600, elapsedMs: 249 })).toEqual({ tokensPerSecond: 2_400, elapsedMs: 250 });
  });
});

describe("estimateContextTokens（上下文长度 = 真正发送给 LLM 的内容）", () => {
  it("以上一次回复的真实 usage 为基准，其后的消息按平台比例估算", () => {
    const messages = [
      { role: "user", content: "hi" },
      { role: "assistant", content: [{ type: "text", text: "done" }], usage: { input: 1_000, output: 500, cacheRead: 200, cacheWrite: 0 } },
      // 30 个汉字：chars/4 只算 7.5，平台比例（宽字符 1.25 字符/token）是 24。
      { role: "toolResult", content: [{ type: "text", text: "中".repeat(30) }] },
    ];
    expect(estimateContextTokens(messages)).toEqual({ tokens: 1_700 + 24, measured: true });
  });

  it("压缩之后不再信任压缩前的 usage，退回逐条估算", () => {
    const messages = [
      { role: "assistant", content: [], usage: { input: 90_000, output: 1_000 } },
      { role: "compactionSummary", summary: "摘要" },
      { role: "user", content: "继续" },
    ];
    const estimate = estimateContextTokens(messages);
    expect(estimate.measured).toBe(false);
    expect(estimate.tokens).toBeLessThan(100);
  });

  it("没有 usage 时也给出估算：中文按 1.25 字符/token，不再低估 2–3 倍", () => {
    const messages = [
      { role: "system", content: "s".repeat(300), sections: { rules: "规".repeat(25) } },
      { role: "user", content: "字".repeat(50) },
    ];
    // 300/3 + 25/1.25 + 50/1.25 = 100 + 20 + 40
    expect(estimateContextTokens(messages)).toEqual({ tokens: 160, measured: false });
  });

  it("工具调用参数按工具比例（2.4 字符/token）计，认不出的形状按 0 计", () => {
    expect(estimateMessageTokens({ role: "assistant", content: [{ type: "toolCall", name: "bash", arguments: { command: "a".repeat(24) } }] })).toBeGreaterThan(0);
    expect(estimateContextTokens([{ role: "assistant", content: [], usage: { input: 100, output: 50, cacheRead: 0, cacheWrite: 0 } }, null, 42])).toEqual({ tokens: 150, measured: true });
  });
});

/**
 * 流式期的估算速率：提供方不给逐块 usage 时，只能按字符估——但必须分清窄/宽字符（中英混排下同一个
 * 字符代表的 token 差几倍），并且用滑动窗口而不是总量平均（停滞时要能归零，猛吐时不能被前段摊平）。
 */
describe("countChars / estimateStreamTokens", () => {
  it("窄字符与宽字符分开计数", () => {
    expect(countChars("ab中文")).toEqual({ ascii: 2, wide: 2 });
    expect(countChars("")).toEqual({ ascii: 0, wide: 0 });
  });

  it("累计两条 tally", () => {
    expect(addTally({ ascii: 1, wide: 2 }, { ascii: 3, wide: 4 })).toEqual({ ascii: 4, wide: 6 });
  });

  it("字符 → token：正文/思考与工具参数用不同比例（工具参数是 JSON，token 密度更高）", () => {
    expect(estimateStreamTokens({ ascii: 300, wide: 125 }, { ascii: 0, wide: 0 })).toBeCloseTo(200, 5);
    expect(estimateStreamTokens({ ascii: 0, wide: 0 }, { ascii: 240, wide: 140 })).toBeCloseTo(200, 5);
  });
});

describe("streamSpeed", () => {
  const sample = (at: number, tokens: number) => ({ at, tokens });

  it("窗口内的增量 ÷ 跨度", () => {
    const samples = [sample(0, 0), sample(1_000, 50), sample(2_000, 100)];
    expect(streamSpeed(samples, 2_000)).toBeCloseTo(50, 5);
  });

  it("停滞：最后一条样本出了窗口，速率归零（而不是保持上一个值）", () => {
    const samples = [sample(0, 0), sample(1_000, 50), sample(2_000, 100)];
    expect(streamSpeed(samples, 2_000 + STREAM_WINDOW_MS + 1)).toBe(0);
  });

  it("样本不足或跨度太短：不报，避免除以毫秒得到假峰值", () => {
    expect(streamSpeed([sample(0, 0)], 1_000)).toBeUndefined();
    expect(streamSpeed([sample(0, 0), sample(100, 50)], 100)).toBeUndefined();
  });

  it("窗口外的左边界样本被用作左端点，不会被窗口外的老数据稀释", () => {
    // 0s 开始，每 500ms 50 token；到 6s 时左端点落在窗口外的最后一个样本（3.0s）。
    const samples = Array.from({ length: 13 }, (_, index) => sample(index * 500, index * 50));
    // [3.0s, 6.0s]：300 token / 3s = 100 tok/s。
    expect(streamSpeed(samples, 6_000)).toBeCloseTo(100, 5);
  });
});
