import { describe, expect, it } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { Markdown } from "./src/components/Markdown";
import { fixSpaceTargets } from "./src/md-space-targets";

/**
 * 地址里带空格的媒体/链接必须能渲染（2026-12-06 用户实测：`file:///tmp/中文路径测试/图 片.png`
 * 渲染出来是那串字符本身，不是图）。
 *
 * 根因在 Markdown 语法层，不在取字节：CommonMark 规定 `![](…)` 的目的地遇空白就结束，
 * 于是整段退化成纯文本。标准写法是加尖括号 `![](<a b.png>)`，实测能渲染且 `src` 正常改写。
 */
const html = (text: string, agent?: string): string =>
  renderToStaticMarkup(createElement(Markdown, { text, ...(agent === undefined ? {} : { agent }) }));

describe("fixSpaceTargets：只补尖括号，不改别处", () => {
  it("图片与普通链接都补上", () => {
    expect(fixSpaceTargets("![外部](file:///tmp/图 片.png)")).toBe("![外部](<file:///tmp/图 片.png>)");
    expect(fixSpaceTargets("[看这个](/tmp/我的 报告.pdf)")).toBe("[看这个](</tmp/我的 报告.pdf>)");
  });

  it("已经带尖括号的不动（幂等）", () => {
    const once = fixSpaceTargets("![a](file:///tmp/a b.png)");
    expect(fixSpaceTargets(once)).toBe(once);
  });

  it("围栏代码块与行内代码不动：那里是在讲语法，不是要执行", () => {
    const fenced = "```\n![](a b.png)\n```";
    expect(fixSpaceTargets(fenced)).toBe(fenced);
    const inline = "写法是 `![](a b.png)`";
    expect(fixSpaceTargets(inline)).toBe(inline);
  });

  it("标题语法保留在尖括号外面", () => {
    expect(fixSpaceTargets('![a](/tmp/a b.png "标题")')).toBe('![a](</tmp/a b.png> "标题")');
  });

  it("没有空格的地址、普通句子逐字不变", () => {
    for (const text of ["![a](/tmp/ok.png)", "普通一句话，没有链接。", "a [b](c) d"]) {
      expect(fixSpaceTargets(text)).toBe(text);
    }
  });
});

describe("带空格的本机路径在渲染结果里真的是图片", () => {
  it("绝对路径带空格：产出 <img>，不再退化成文字", () => {
    const out = html("![外部](file:///tmp/中文路径测试/图 片.png)", "自开发agent");
    expect(out).toContain("<img");
    expect(out).toContain("/api/local-file?path=");
    expect(out).not.toContain("](file:///tmp/中文路径测试/图 片.png)");
  });

  it("相对路径带空格：地址带上 agent，服务端才知道去哪找", () => {
    const out = html("![报告](artifacts/my report.png)", "A");
    expect(out).toContain("<img");
    expect(out).toContain("agent=A");
  });
});
