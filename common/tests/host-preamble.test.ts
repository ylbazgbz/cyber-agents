import { describe, expect, it } from "vitest";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { createHostPreambleExtension, hoistAddendum, injectPrinciples, PI_HOST_PREAMBLE, PLATFORM_PREAMBLE, resolvePreambleRewriteEnabled, rewritePromptRules, stripPromptSections, swapHostPreamble } from "../engine/runtime/pi-identity-preamble.js";

/** 拼一段像真的系统提示：宿主首句 + 被 `<addendum>` 包住的 agent.md。 */
const promptWithHost = (addendum: string): string => `${PI_HOST_PREAMBLE}\n\n<tools>\n- read: Read file contents\n</tools>\n\n<addendum>\n${addendum}\n</addendum>`;

describe("swapHostPreamble", () => {
  it("drops the host identity sentence and keeps everything after it verbatim", () => {
    const input = promptWithHost("# 儿童故事王\n你是儿童故事王");
    const output = swapHostPreamble(input) as string;
    expect(output).not.toContain("expert coding assistant");
    expect(output).not.toContain("You are an agent running inside pi.");
    // 首句换成空串后只清掉它留下的空行，其余逐字未动
    expect(output).toBe(input.slice(PI_HOST_PREAMBLE.length).replace(/^\s+/, ""));
    expect(output.startsWith("<tools>")).toBe(true);
  });

  it("returns null when the host sentence is absent (nothing to rewrite, no side effect)", () => {
    expect(swapHostPreamble("<addendum>\n纯自定义系统提示\n</addendum>")).toBeNull();
  });

  it("leaves no platform-written first sentence behind: the replacement is empty", () => {
    expect(PLATFORM_PREAMBLE).toBe("");
  });
});

describe("createHostPreambleExtension", () => {
  /** 最小桩：只留 `on`，把注册的 `before_agent_start` 处理器拿回来直接调。 */
  function mount(enabled?: boolean) {
    let handler: ((event: { type: "before_agent_start"; systemPrompt: string }) => { systemPrompt?: string } | undefined) | undefined;
    const pi = {
      on: (name: string, registered: never) => {
        if (name === "before_agent_start") handler = registered;
        return () => undefined;
      },
    } as unknown as ExtensionAPI;
    createHostPreambleExtension(enabled === undefined ? {} : { enabled })(pi);
    return (systemPrompt: string) => handler?.({ type: "before_agent_start", systemPrompt });
  }

  it("forces the rewritten prompt into the next request", () => {
    const result = mount()(promptWithHost("# 身份\n我是测试智能体"));
    expect(result?.systemPrompt).toContain("我是测试智能体");
    expect(result?.systemPrompt).not.toContain("expert coding assistant");
  });

  it("still injects the principles when the host sentence is absent (custom prompt)", () => {
    const text = mount()("<addendum>自造提示</addendum>")?.systemPrompt as string;
    expect(text.startsWith("<principles>")).toBe(true);
    expect(text.endsWith("\n\n<addendum>自造提示</addendum>")).toBe(true);
  });

  it("keeps pi's own first sentence but still tidies the structure when disabled", () => {
    const text = mount(false)(promptWithHost("# 身份"))?.systemPrompt as string;
    expect(text.startsWith(PI_HOST_PREAMBLE)).toBe(true);
    expect(text.indexOf("<principles>")).toBeGreaterThan(PI_HOST_PREAMBLE.length);
    expect(text).not.toContain("expert coding assistant\n\n<tools>");
    expect(text.indexOf("# 身份")).toBeLessThan(text.indexOf("<tools>"));
  });

  it("still strips the platform-redundant sections when the preamble rewrite is off", () => {
    const input = `<cwd>\n/home/u/agents/x\n</cwd>\n\n<addendum>\n# 身份\n</addendum>`;
    const result = mount(false)(input);
    const text = result?.systemPrompt as string;
    expect(text).not.toContain("<cwd>");
    expect(text.startsWith("<principles>")).toBe(true);
    expect(text.endsWith("\n\n<addendum>\n# 身份\n</addendum>")).toBe(true);
  });

  it("hands the model its identity first, then the tool framing", () => {
    const result = mount()(`${PI_HOST_PREAMBLE}\n\n<tools>\n- read: Read file contents\n</tools>\n\n<docs>\nPi documentation\n</docs>\n\n<addendum>\n# 儿童故事王\n</addendum>`);
    const text = result?.systemPrompt as string;
    // 系统提示从第一段正文（通用原则）开始，没有任何自我介绍句
    expect(text.startsWith("<principles>")).toBe(true);
    expect(text.indexOf("# 儿童故事王")).toBeLessThan(text.indexOf("<tools>"));
    expect(text).not.toContain("<docs>");
    expect(text).not.toContain("Pi documentation");
  });

  it("puts the platform principles ahead of the agent's own contract", () => {
    const text = mount()(promptWithHost("# 儿童故事王"))?.systemPrompt as string;
    const order = ["<principles>", "\n<addendum>\n", "<tools>"];
    const positions = order.map((name) => text.indexOf(name));
    expect(positions.every((at) => at >= 0)).toBe(true);
    expect([...positions].sort((a, b) => a - b)).toEqual(positions);
    expect(text).toContain("## 优先级");
  });
});

describe("stripPromptSections", () => {
  const prompt = [
    "<tools>\n- read: Read file contents\n</tools>",
    "<cwd>\n/home/u/agents/自开发agent\n</cwd>",
    "<mcp_servers>\n- mcp__webcli (tool_search): 浏览器\n</mcp_servers>",
    "<addendum>\n# 身份\n</addendum>",
  ].join("\n\n");

  it("drops <cwd>, <mcp_servers> and <docs> and keeps one blank line between neighbours", () => {
    const out = stripPromptSections([prompt.slice(0, prompt.lastIndexOf("<addendum>")), "<docs>\nPi documentation (read only when the user asks about pi itself)\n- Main documentation: /x/README.md\n</docs>", "<addendum>\n# 身份\n</addendum>"].join("\n\n"));
    expect(out).not.toContain("<cwd>");
    expect(out).not.toContain("<mcp_servers>");
    expect(out).not.toContain("<docs>");
    expect(out).not.toContain("Pi documentation");
    expect(out).toBe(["<tools>\n- read: Read file contents\n</tools>", "<addendum>\n# 身份\n</addendum>"].join("\n\n"));
  });

  it("returns the input unchanged when neither section is present", () => {
    const input = "<tools>\n- read\n</tools>\n\n<addendum>\n# 身份\n</addendum>";
    expect(stripPromptSections(input)).toBe(input);
  });

  it("only touches the requested section names", () => {
    const out = stripPromptSections("<cwd>\n/a\n</cwd>\n\n<mcp_servers>\n- x\n</mcp_servers>", ["cwd"]);
    expect(out).not.toContain("<cwd>");
    expect(out).toContain("<mcp_servers>");
  });
});

describe("rewritePromptRules", () => {
  const prompt = [
    "<tools>\n- read: Read file contents\n</tools>",
    "<rules>\n- Use bash for file operations\n- Be concise in your responses\n- Show file paths clearly when working with files\n</rules>",
    "<addendum>\n- Be concise in your responses\n- Show file paths clearly when working with files\n</addendum>",
  ].join("\n\n");

  it("drops the named rule and swaps the file-path rule in place, leaving the addendum untouched", () => {
    const out = rewritePromptRules(prompt);
    expect(out).toBe([
      "<tools>\n- read: Read file contents\n</tools>",
      "<rules>\n- Use bash for file operations\n- When file paths help verification or delivery, make them clear; keep them out of prose unless asked.\n</rules>",
      "<addendum>\n- Be concise in your responses\n- Show file paths clearly when working with files\n</addendum>",
    ].join("\n\n"));
  });

  it("does not add lines: the swapped rule keeps its original position", () => {
    const rules = rewritePromptRules(prompt).split("\n\n")[1].split("\n");
    expect(rules).toHaveLength(4);
    expect(rules[2]).toBe("- When file paths help verification or delivery, make them clear; keep them out of prose unless asked.");
  });

  it("returns the input unchanged when neither rule is present or no <rules> block exists", () => {
    const input = "<rules>\n- Use bash for file operations\n</rules>";
    expect(rewritePromptRules(input)).toBe(input);
    expect(rewritePromptRules("<addendum>无规则段</addendum>")).toBe("<addendum>无规则段</addendum>");
  });

  it("drops the whole section when it was the only rule", () => {
    const out = rewritePromptRules("<tools>\n- read\n</tools>\n\n<rules>\n- Be concise in your responses\n</rules>\n\n<addendum>\n# 身份\n</addendum>");
    expect(out).toBe("<tools>\n- read\n</tools>\n\n<addendum>\n# 身份\n</addendum>");
  });
});

describe("hoistAddendum", () => {
  it("moves the addendum to the very top, ahead of <tools> and <rules>", () => {
    const input = ["<tools>\n- read: Read file contents\n</tools>", "<rules>\n- Use bash\n</rules>", "<addendum>\n# 儿童故事王\n你是儿童故事王\n</addendum>"].join("\n\n");
    const out = hoistAddendum(input);
    expect(out.startsWith("<addendum>\n# 儿童故事王\n你是儿童故事王\n</addendum>")).toBe(true);
    expect(out.endsWith("<rules>\n- Use bash\n</rules>")).toBe(true);
    // 逐字保留，只是位置变了：把 addendum 从两边都抽掉后，剩下的文字与空白完全一致
    const rest = (s: string) => s.replace(/<addendum>\n[\s\S]*?\n<\/addendum>/g, "").replace(/\s+/g, " ").trim();
    expect(rest(out)).toBe(rest(input));
  });

  it("keeps working when the host sentence is still the original one", () => {
    const out = hoistAddendum(`${PI_HOST_PREAMBLE}\n\n<tools>\n- read\n</tools>\n\n<addendum>\n# 身份\n</addendum>`);
    expect(out.startsWith(`${PI_HOST_PREAMBLE}\n\n<addendum>`)).toBe(true);
  });

  it("returns the input unchanged when there is no addendum", () => {
    const noAddendum = "<tools>\n- read\n</tools>";
    expect(hoistAddendum(noAddendum)).toBe(noAddendum);
    expect(hoistAddendum("<addendum>\n# 身份\n</addendum>")).toBe("<addendum>\n# 身份\n</addendum>");
  });
});

describe("injectPrinciples", () => {
  const prompt = "<addendum>\n# 身份\n</addendum>\n\n<tools>\n- read\n</tools>";

  it("inserts the principles at the very top, before the addendum", () => {
    const out = injectPrinciples(prompt, "## 优先级\n1. 平台安全");
    expect(out.startsWith("<principles>\n## 优先级\n1. 平台安全\n</principles>\n\n<addendum>")).toBe(true);
    expect(out.indexOf("<principles>")).toBeLessThan(out.indexOf("\n<addendum>\n"));
  });

  it("absorbs the full platform text by default", () => {
    const out = injectPrinciples(prompt);
    expect(out).toContain("你是 CyberAgents 平台上的智能体");
    expect(out).toContain("## 最终交付");
    // 2026-12-12 18:00 用户换了一整版原文：这句结尾改成了「优先表达结论和关键信息…」。
    expect(out).toContain("优先表达结论和关键信息，避免重复、冗长和无实际价值的铺垫。");
  });

  it("does not insert twice when the hook runs again on the same prompt", () => {
    const once = injectPrinciples(prompt);
    expect(injectPrinciples(once)).toBe(once);
    expect(once.split("<principles>").length - 1).toBe(1);
  });

  it("inserts even when the prompt has no head sentence of its own", () => {
    const custom = "<addendum>\n# 身份\n</addendum>";
    expect(injectPrinciples(custom)).toContain("你是 CyberAgents 平台上的智能体");
  });
});

describe("resolvePreambleRewriteEnabled", () => {
  it("defaults on and honours the off switches", () => {
    expect(resolvePreambleRewriteEnabled({})).toBe(true);
    for (const value of ["0", "off", "false", "FALSE"]) expect(resolvePreambleRewriteEnabled({ CYBER_AGENTS_HOST_PREAMBLE: value })).toBe(false);
    expect(resolvePreambleRewriteEnabled({ CYBER_AGENTS_HOST_PREAMBLE: "1" })).toBe(true);
  });
});
