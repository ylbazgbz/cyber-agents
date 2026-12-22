import { describe, expect, it } from "vitest";

import {
  argumentsTextFromError,
  closeUnclosedBrackets,
  firstBalancedEnd,
  repairArgumentsText,
  repairToolCallArgumentsInMessage,
  stripTrailingCommas,
} from "../engine/runtime/tool-args-repair.js";

/** 2026-12-09 实盘里那一刻的形状：对象已闭合，尾部多一个 `}`。 */
function validProbeArgs(): Record<string, unknown> {
  return {
    probes: [
      { command: "bash", args: ["-lc", 'node -e \'console.log("hi")\''], label: "带引号的命令" },
      { command: "rg", args: ["-n", "关键词", "src"], label: "搜索" },
    ],
    maxItems: 2,
  };
}

function argumentsErrorFor(text: string, message = "Unexpected non-whitespace character after JSON at position 1459"): string {
  return `${message} (line 1 column 1460)\n\nReceived arguments:\n${text}`;
}

describe("argumentsTextFromError", () => {
  it("取出模型原样发出的参数文本", () => {
    const text = '{"a": 1}';
    expect(argumentsTextFromError(argumentsErrorFor(text))).toBe(text);
  });

  it("没有那句提示时返回 undefined", () => {
    expect(argumentsTextFromError("Tool arguments must be a JSON object")).toBeUndefined();
  });

  it("提示后面是空白时返回 undefined", () => {
    expect(argumentsTextFromError("boom\n\nReceived arguments:\n   ")).toBeUndefined();
  });
});

describe("repairArgumentsText", () => {
  it("尾部多一个右括号 → 只取已闭合的那一段", () => {
    const text = `${JSON.stringify(validProbeArgs())}}`;
    expect(repairArgumentsText(text)).toEqual(validProbeArgs());
  });

  it("尾部多一段杂字符 → 只取已闭合的那一段", () => {
    const text = `${JSON.stringify(validProbeArgs())}] trailing`;
    expect(repairArgumentsText(text)).toEqual(validProbeArgs());
  });

  it("字符串里的括号与转义引号不参与配平", () => {
    const text = `${JSON.stringify({ cmd: 'echo "}}]{"', other: "a\\\"b" })}}`;
    expect(repairArgumentsText(text)).toEqual({ cmd: 'echo "}}]{"', other: 'a\\"b' });
  });

  it("尾逗号被去掉", () => {
    expect(repairArgumentsText('{"a": 1, }')).toEqual({ a: 1 });
    expect(repairArgumentsText('{"a": [1, 2, ], }')).toEqual({ a: [1, 2] });
  });

  it("只有括号没闭合（字符串都已闭合）→ 只补右括号，不改字符", () => {
    // 2026-12-19 审计里 16/18 次 Invalid arguments 的真实形状：字符串吞掉 `}]` 后漏了末尾 `]}`。
    const text = '{"probes": [{"command": "bash", "args": ["-lc", "ls"], "label": "a"}, {"command": "rg", "args": ["-n", "x"]';
    expect(repairArgumentsText(text)).toEqual({
      probes: [
        { command: "bash", args: ["-lc", "ls"], label: "a" },
        { command: "rg", args: ["-n", "x"] },
      ],
    });
  });

  it("字符串没闭合 / 括号错配 → 不补全，原样判失败", () => {
    expect(repairArgumentsText('{"probes": [{"command": "ba')).toBeUndefined();
    expect(repairArgumentsText('{"a": 1]')).toBeUndefined();
    expect(repairArgumentsText('{"a": 1}}')).toEqual({ a: 1 });
  });

  it("非对象字面量不当作参数", () => {
    expect(repairArgumentsText("[1, 2]")).toBeUndefined();
    expect(repairArgumentsText("not json")).toBeUndefined();
  });

  it("本来合法的参数原样返回", () => {
    const text = JSON.stringify(validProbeArgs());
    expect(repairArgumentsText(text)).toEqual(validProbeArgs());
  });
});

describe("closeUnclosedBrackets", () => {
  it("按嵌套顺序补右括号", () => {
    expect(closeUnclosedBrackets('{"a": [1, 2')).toBe('{"a": [1, 2]}');
    expect(closeUnclosedBrackets('{"a": 1')).toBe('{"a": 1}');
    expect(closeUnclosedBrackets('{"a": 1}')).toBeUndefined();
  });

  it("字符串内的括号不算数；字符串没闭合或错配就放弃", () => {
    expect(closeUnclosedBrackets('{"a": "}}", "b": [1')).toBe('{"a": "}}", "b": [1]}');
    expect(closeUnclosedBrackets('{"a": "x')).toBeUndefined();
    expect(closeUnclosedBrackets('{"a": [1}')).toBeUndefined();
    expect(closeUnclosedBrackets('}')).toBeUndefined();
  });
});

describe("firstBalancedEnd / stripTrailingCommas", () => {
  it("找到第一个配平位置", () => {
    expect(firstBalancedEnd('{"a": 1}}')).toBe(7);
    expect(firstBalancedEnd('{"a": 1')).toBeUndefined();
  });

  it("先出现多余右括号时放弃", () => {
    expect(firstBalancedEnd('} {"a": 1}')).toBeUndefined();
  });

  it("字符串内的尾逗号不动", () => {
    expect(stripTrailingCommas('{"a": ", }"}')).toBe('{"a": ", }"}');
  });
});

describe("repairToolCallArgumentsInMessage", () => {
  const repairedArgs = validProbeArgs();

  it("助手消息里那条坏掉的 toolCall 被修好，argumentsError 去掉", () => {
    const broken = {
      type: "toolCall",
      id: "call_1",
      name: "parallel_probe",
      arguments: {},
      argumentsError: argumentsErrorFor(`${JSON.stringify(repairedArgs)}}`),
    };
    const message = { role: "assistant", content: [broken], stopReason: "stop" };

    const repaired = repairToolCallArgumentsInMessage(message) as typeof message;
    expect(repaired).toBeDefined();
    expect(repaired.role).toBe("assistant");
    expect(repaired.content).toHaveLength(1);
    const [call] = repaired.content as Array<Record<string, unknown>>;
    expect(call!.arguments).toEqual(repairedArgs);
    expect(call!.argumentsError).toBeUndefined();
    expect(call!.name).toBe("parallel_probe");
    // 其它字段随消息一起保留（pi 会用这份替换整条消息）。
    expect((repaired as unknown as { stopReason: string }).stopReason).toBe("stop");
  });

  it("正常的 toolCall 不动（没有可修的就不替换）", () => {
    const message = {
      role: "assistant",
      content: [{ type: "toolCall", id: "call_1", name: "read", arguments: { path: "/tmp/a" } }],
    };
    expect(repairToolCallArgumentsInMessage(message)).toBeUndefined();
  });

  it("修不了（截断）时不动，让 pi 照常报错", () => {
    const message = {
      role: "assistant",
      content: [
        {
          type: "toolCall",
          id: "call_1",
          name: "bash",
          arguments: {},
          argumentsError: argumentsErrorFor('{"command": "ls '),
        },
      ],
    };
    expect(repairToolCallArgumentsInMessage(message)).toBeUndefined();
  });

  it("非助手消息 / 非消息对象一律不动", () => {
    expect(repairToolCallArgumentsInMessage({ role: "user", content: [] })).toBeUndefined();
    expect(repairToolCallArgumentsInMessage(null)).toBeUndefined();
    expect(repairToolCallArgumentsInMessage("x")).toBeUndefined();
  });
});
