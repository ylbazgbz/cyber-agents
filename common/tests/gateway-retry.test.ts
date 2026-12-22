import { describe, expect, it } from "vitest";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

import {
  createGatewayRetryExtension,
  isDroppedRequestBodyError,
  isRetryableToolTurn,
  resolveGatewayRetryMax,
  type GatewayRetryOptions,
} from "../engine/runtime/gateway-retry.js";

const DROPPED = `400: {"message":"{\\"error\\":{\\"message\\":\\"The request body did not arrive in time.\\",\\"type\\":\\"invalid_request_error\\",\\"code\\":\\"invalid_request\\",\\"param\\":null}}","type":"invalid_request_error"}`;

/** 一个只够测试用的 pi：把注册的 handler 收起来，测试自己按顺序触发。 */
function fakePi(): { pi: ExtensionAPI; emit: (type: string, event: Record<string, unknown>) => unknown } {
  const handlers = new Map<string, (event: Record<string, unknown>) => unknown>();
  const pi = {
    on(type: string, handler: (event: Record<string, unknown>) => unknown) {
      handlers.set(type, handler);
      return () => handlers.delete(type);
    },
  } as unknown as ExtensionAPI;
  const emit = (type: string, event: Record<string, unknown>): unknown => handlers.get(type)?.(event);
  return { pi, emit };
}

/** 一轮「模型调了工具、然后这次调用失败」的助手消息——可以整轮重发的那种。 */
function failedToolTurn(errorMessage = DROPPED): Record<string, unknown> {
  return {
    role: "assistant",
    stopReason: "error",
    errorMessage,
    content: [{ type: "toolCall", id: "call_1", name: "read", arguments: {} }],
  };
}

function setup(options: GatewayRetryOptions = {}): { emit: (type: string, event: Record<string, unknown>) => unknown; refreshes: string[]; logs: string[] } {
  const { pi, emit } = fakePi();
  const refreshes: string[] = [];
  const logs: string[] = [];
  createGatewayRetryExtension({ refresh: (reason) => refreshes.push(reason), log: (line) => logs.push(line), ...options })(pi);
  emit("before_agent_start", { messageType: "user" });
  return { emit, refreshes, logs };
}

describe("isDroppedRequestBodyError", () => {
  it("只认「没接住请求体」这一类，别的 400 不重发", () => {
    expect(isDroppedRequestBodyError(DROPPED)).toBe(true);
    expect(isDroppedRequestBodyError("The request body did not arrive in time.")).toBe(true);
    expect(isDroppedRequestBodyError("400: invalid_request_error: only https image URLs are fetched")).toBe(false);
    expect(isDroppedRequestBodyError("400: takes at most 8 new images per turn")).toBe(false);
    expect(isDroppedRequestBodyError("")).toBe(false);
  });
});

describe("isRetryableToolTurn", () => {
  it("带工具调用、没有正文的失败回合才重发", () => {
    expect(isRetryableToolTurn(failedToolTurn())).toBe(true);
  });

  it("已经吐过字的回合不重发：重发会让用户看到两段近似答案", () => {
    const message = failedToolTurn();
    message.content = [...(message.content as object[]), { type: "text", text: "我先把图读一下" }];
    expect(isRetryableToolTurn(message)).toBe(false);
  });

  it("纯文字回合不重发（没有工具调用，重发只是再赌一次）", () => {
    expect(isRetryableToolTurn({ role: "assistant", stopReason: "error", errorMessage: DROPPED, content: [] })).toBe(false);
  });

  it("成功或中止的回合不动", () => {
    expect(isRetryableToolTurn({ ...failedToolTurn(), stopReason: "stop" })).toBe(false);
    expect(isRetryableToolTurn({ ...failedToolTurn(), stopReason: "aborted" })).toBe(false);
  });
});

describe("createGatewayRetryExtension", () => {
  it("命中后把消息改成正常收尾、换连接池，并在 turn_end 续跑同一份上下文", () => {
    const { emit, refreshes, logs } = setup();
    const result = emit("message_end", { message: failedToolTurn() }) as { message: Record<string, unknown> } | undefined;
    expect(result?.message.stopReason).toBe("stop");
    expect(result?.message.errorMessage).toBeUndefined();
    expect(refreshes).toHaveLength(1);
    expect(logs[0]).toMatch(/重发/);

    const turn = emit("turn_end", { message: result?.message }) as { entries: unknown[]; continue: boolean } | undefined;
    expect(turn?.continue).toBe(true);
    // 关键：不插新的用户消息，否则模型会回「好的」，真正的活丢在这一轮里
    expect(turn?.entries).toEqual([]);
  });

  it("不认的 400 不重发", () => {
    const { emit, refreshes } = setup();
    expect(emit("message_end", { message: failedToolTurn("400: invalid api key") })).toBeUndefined();
    expect(refreshes).toHaveLength(0);
    expect(emit("turn_end", { message: failedToolTurn() })).toBeUndefined();
  });

  it("次数封顶：用完就正常失败，不再赌", () => {
    const { emit, refreshes } = setup({ maxRetries: 2 });
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const result = emit("message_end", { message: failedToolTurn() }) as { message: Record<string, unknown> } | undefined;
      expect(result?.message.stopReason).toBe("stop");
      emit("turn_end", { message: result?.message });
    }
    expect(emit("message_end", { message: failedToolTurn() })).toBeUndefined();
    expect(refreshes).toHaveLength(2);
  });

  it("一句新的用户输入重新计数", () => {
    const { emit } = setup({ maxRetries: 1 });
    expect(emit("message_end", { message: failedToolTurn() })).toBeDefined();
    emit("turn_end", {});
    // 额度用完
    expect(emit("message_end", { message: failedToolTurn() })).toBeUndefined();
    // 用户又发了一句：重新有一次机会
    emit("before_agent_start", { messageType: "user" });
    expect(emit("message_end", { message: failedToolTurn() })).toBeDefined();
  });

  it("平台自己塞的上下文（custom 触发）不占用户额度", () => {
    const { emit } = setup({ maxRetries: 1 });
    expect(emit("message_end", { message: failedToolTurn() })).toBeDefined();
    emit("turn_end", {});
    emit("before_agent_start", { messageType: "custom" });
    expect(emit("message_end", { message: failedToolTurn() })).toBeUndefined();
  });

  it("maxRetries=0 时完全不装（一键关掉的开关）", () => {
    const { pi, emit } = fakePi();
    createGatewayRetryExtension({ maxRetries: 0, refresh: () => undefined, log: () => undefined })(pi);
    expect(emit("message_end", { message: failedToolTurn() })).toBeUndefined();
  });

  it("环境变量能改上限，非法值回到默认", () => {
    expect(resolveGatewayRetryMax({ CYBER_AGENTS_GATEWAY_RETRY_MAX: "0" } as NodeJS.ProcessEnv)).toBe(0);
    expect(resolveGatewayRetryMax({ CYBER_AGENTS_GATEWAY_RETRY_MAX: "5" } as NodeJS.ProcessEnv)).toBe(5);
    expect(resolveGatewayRetryMax({ CYBER_AGENTS_GATEWAY_RETRY_MAX: "abc" } as NodeJS.ProcessEnv)).toBe(2);
  });
});
