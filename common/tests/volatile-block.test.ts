import { describe, expect, it } from "vitest";
import { createVolatileBlockExtension, injectVolatile } from "../engine/runtime/volatile-block.js";

/**
 * 2026-12-08：每轮会变的内容（时钟行 / 现场包）必须进本轮用户消息，不能进系统提示。
 *
 * 这些断言守的是**缓存契约**而不是文案：系统提示是请求的第一条消息，它里面只要有一个字节每轮变化，
 * 后面那 260K 历史虽然一字未改也无法命中前缀缓存（实测：11 次连续请求的系统提示每次重算）。
 */

function payload(messages: Array<{ role: string; content: unknown }>) {
  return { model: "m", messages };
}

describe("injectVolatile", () => {
  it("把可变内容接到**最后一条 user 消息的末尾**：用户原话不被切碎，注入点稳定", () => {
    const before = payload([
      { role: "system", content: "SYS" },
      { role: "user", content: "第一轮" },
      { role: "assistant", content: "回应" },
      { role: "user", content: "第二轮" },
    ]);
    const after = injectVolatile(before, "时钟行") as typeof before;
    expect(after.messages[3]!.content).toBe("第二轮\n\n时钟行");
    // 前面那几条一个字不动：它们才是缓存命中的部分。
    expect(after.messages.slice(0, 3)).toEqual(before.messages.slice(0, 3));
    expect(after.messages[0]!.content).toBe("SYS");
  });

  it("不改原对象（重试会再变一次，原地改会叠成两份）", () => {
    const before = payload([{ role: "user", content: "原话" }]);
    const snapshot = JSON.stringify(before);
    injectVolatile(before, "A");
    injectVolatile(before, "A");
    expect(JSON.stringify(before)).toBe(snapshot);
  });

  it("内容为空时原样返回：没有可追加的东西就不碰请求体", () => {
    const before = payload([{ role: "user", content: "原话" }]);
    expect(injectVolatile(before, "   ")).toBe(before);
  });

  it("没有 user 消息时原样返回，不新增一条（新增会改变消息序列）", () => {
    const before = payload([{ role: "system", content: "SYS" }]);
    expect(injectVolatile(before, "时钟行")).toBe(before);
  });

  it("content 是数组（多模态）时插在最前面，其余块顺序不变", () => {
    const before = payload([
      { role: "user", content: [{ type: "text", text: "看这张图" }, { type: "image", data: "x" }] },
    ]);
    const after = injectVolatile(before, "时钟行") as typeof before;
    const parts = after.messages[0]!.content as Array<{ type: string; text?: string }>;
    expect(parts[0]).toEqual({ type: "text", text: "看这张图" });
    expect(parts[1]).toEqual({ type: "image", data: "x" });
    expect(parts[2]).toEqual({ type: "text", text: "时钟行" });
  });
});

function fakePi() {
  const handlers = new Map<string, Array<(event: any) => any>>();
  const pi = {
    on(event: string, handler: (event: any) => any) {
      handlers.set(event, [...(handlers.get(event) ?? []), handler]);
      return () => undefined;
    },
  };
  const fire = async (event: string, body: any) => {
    let last: any;
    for (const handler of handlers.get(event) ?? []) last = await handler(body);
    return last;
  };
  return { pi, fire };
}

describe("createVolatileBlockExtension", () => {
  it("每轮先清空再收集：不清就会把上一轮的现场包也带上", async () => {
    const parts: string[] = [];
    const { pi, fire } = fakePi();
    createVolatileBlockExtension({
      begin: () => { parts.length = 0; },
      read: () => ["时钟A", ...parts].join("\n\n"),
    })(pi as never);

    // 第 1 轮：先收集，再发请求。
    await fire("before_agent_start", { messageType: "user" });
    parts.push("第1轮现场包");
    const first = await fire("before_provider_request", { payload: payload([{ role: "user", content: "一" }]) });
    expect(JSON.stringify(first)).toContain("第1轮现场包");

    // 第 2 轮：begin 必须把上一轮的清掉。
    await fire("before_agent_start", { messageType: "user" });
    parts.push("第2轮现场包");
    const second = await fire("before_provider_request", { payload: payload([{ role: "user", content: "二" }]) });
    expect(JSON.stringify(second)).toContain("第2轮现场包");
    expect(JSON.stringify(second)).not.toContain("第1轮现场包");
  });

  it("平台内部通知（custom）不注入：那种回合不需要现场包", async () => {
    const { pi, fire } = fakePi();
    createVolatileBlockExtension({ read: () => "时钟" })(pi as never);
    await fire("before_agent_start", { messageType: "custom" });
    const out = await fire("before_provider_request", { payload: payload([{ role: "user", content: "背景" }]) });
    expect(out).toBeUndefined();
  });

  it("不改系统提示：那正是这一段存在的理由", async () => {
    const { pi, fire } = fakePi();
    createVolatileBlockExtension({ read: () => "时钟行" })(pi as never);
    const started = await fire("before_agent_start", { messageType: "user", systemPrompt: "SYS" });
    expect(started).toBeUndefined();
  });

  it("一轮里冻结：时钟跨分钟不能变，否则它后面的工具结果全部重新 prefill", async () => {
    let reads = 0;
    const { pi, fire } = fakePi();
    createVolatileBlockExtension({
      // 每次 read 都假装“时钟走了一分钟”：真实情况就是 `new Date()` 每分钟不一样。
      read: () => `时钟-${++reads}`,
    })(pi as never);

    await fire("before_agent_start", { messageType: "user" });
    const first = await fire("before_provider_request", { payload: payload([{ role: "user", content: "问" }]) });
    // 同一轮内又发了两次请求（工具往返）。
    const second = await fire("before_provider_request", { payload: payload([{ role: "user", content: "问" }]) });
    const third = await fire("before_provider_request", { payload: payload([{ role: "user", content: "问" }]) });
    expect(JSON.stringify(second)).toBe(JSON.stringify(first));
    expect(JSON.stringify(third)).toBe(JSON.stringify(first));
    expect(reads).toBe(1);

    // 下一轮必须重新读：冻结的只是本轮。
    await fire("before_agent_start", { messageType: "user" });
    const next = await fire("before_provider_request", { payload: payload([{ role: "user", content: "问" }]) });
    expect(JSON.stringify(next)).not.toBe(JSON.stringify(first));
    expect(reads).toBe(2);
  });
});
