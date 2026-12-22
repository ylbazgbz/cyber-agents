import { setActiveLocale } from "./src/i18n";
setActiveLocale("zh");
import { describe, expect, it } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { Markdown } from "./src/components/Markdown";
import { parseMediaSrc, mediaKindOf } from "./src/media-src";

/**
 * 消息里「显示类」内容的渲染结果（设计 34）。
 *
 * 这些断言回答的是用户当时提的三个具体问题，不是内部实现偏好：
 * 1. 相对路径的图在**首帧**就得指向带 `agent` 的地址（否则服务端找不到基准目录 → 破图）；
 * 2. `![](...mp3)` 要能听，不能画成一张破图；
 * 3. 显示出来的东西都带「在右侧打开」的入口。
 *
 * 用 `renderToStaticMarkup`（没有 DOM）：能验到的是「首帧产出的 HTML 长什么样」，
 * 这正是当初那个破图 bug 的现场——不是交互，而是产出的 `src` 里少了参数。
 */
const html = (text: string, agent?: string): string =>
  renderToStaticMarkup(createElement(Markdown, { text, ...(agent === undefined ? {} : { agent }) }));

const count = (haystack: string, needle: string): number => haystack.split(needle).length - 1;

describe("相对路径：首帧就要带 agent", () => {
  it("传了 agent 就带上参数，不再产出没有基准目录的地址", () => {
    const out = html("![](artifacts/media-test/poster.png)", "自开发agent");
    expect(out).toContain(`agent=${encodeURIComponent("自开发agent")}`);
    expect(out).toContain(encodeURIComponent("artifacts/media-test/poster.png"));
  });

  it("绝对路径不需要 agent 也能解析", () => {
    const out = html("![](/tmp/工作区外/外部图片.png)", "自开发agent");
    expect(out).toContain("/api/local-file?path=");
    expect(out).toContain(encodeURIComponent("/tmp/工作区外/外部图片.png"));
  });
});

describe("媒体类型：按地址形状一次判对", () => {
  it("mp3 画成音频，不是破图", () => {
    const out = html("![](artifacts/media-test/test-audio.mp3)", "A");
    expect(out).toContain("<audio");
    expect(out).not.toContain("<img");
  });

  it("mp4 画成视频", () => {
    const out = html("![](artifacts/media-test/test-video.mp4)", "A");
    expect(out).toContain("<video");
  });

  it("ogg 归音频（前后端表差集里最容易错的那个，评审 B）", () => {
    expect(mediaKindOf("a.ogg")).toBe("audio");
    expect(mediaKindOf("a.oga")).toBe("audio");
  });

  it("png 仍是图片", () => {
    const out = html("![海报](artifacts/media-test/poster.png)", "A");
    expect(out).toContain("<img");
    expect(out).not.toContain("<audio");
  });
});

describe("每个显示出来的媒体都有「在右侧打开」", () => {
  it("图片、视频、音频各一个图注，各带一个抽屉入口", () => {
    const out = html([
      "![](artifacts/media-test/poster.png)",
      "![](artifacts/media-test/test-video.mp4)",
      "![](artifacts/media-test/test-audio.mp3)",
    ].join("\n\n"), "A");
    // 三个图注容器（`media-caption-actions` 是里面的按钮组，不能算进来），三个抽屉按钮
    // （每个按钮上文案出现两次：title 与 aria-label）。
    expect(count(out, `class="media-caption"`)).toBe(3);
    expect(count(out, `aria-label="在右侧打开`)).toBe(3);
  });

  it("http 图片也给抽屉入口（评审 C 的 P0：抽屉本来就能显示网页）", () => {
    const out = html("![远程](https://example.com/a.png)", "A");
    expect(out).toContain("在右侧打开");
  });

  it("data: 与 blob: 没有抽屉可言，不给一个点了没反应的按钮", () => {
    const out = html("![内嵌](data:image/png;base64,iVBORw0KGgo=)", "A");
    expect(out).not.toContain("在右侧打开");
  });
});

describe("图注只留图标，名字进悬停提示", () => {
  /**
   * 2026-12-06 用户看素材右侧截图后要求「去掉文字」：原来图注里竖排着文件名与大小，窄栏里折成好几列。
   * 现在屏幕上只有两个图标，名字与大小放到 `title`（悬停可见）与按钮的 `aria-label`（读屏可见）。
   */
  it("文件名不再作为可见文字出现，但悬停提示里还有", () => {
    const out = html("![海报](artifacts/media-test/poster.png)", "A");
    expect(out).toContain(`title="海报"`);
    // 可见文字那条通路（`.attachment-chip-name` 的文本节点）不能有了。
    expect(out).not.toContain(`class="attachment-chip-name"`);
  });

  it("没有抽屉也没有下载时不渲染空容器", () => {
    const out = html("![](data:image/png;base64,iVBORw0KGgo=)", "A");
    expect(out).not.toContain(`class="media-caption"`);
  });

  /**
   * 媒体包层不能用 `<figure>` / `<div>`：它被 `<p>` 包着，那是非法嵌套（浏览器会把 `<p>`
   * 提前闭合，React 开发模式报 validateDOMNesting，布局也会碎）。这条钉住「别改回去」。
   */
  it("媒体包层在段落里是合法的（不是 figure/div）", () => {
    const out = html("前文\n\n![](artifacts/a.png)\n\n后文", "A");
    expect(out).not.toContain("<figure");
    expect(out).not.toContain("<figcaption");
    expect(out).not.toMatch(/<p>[^]*?<div[^]*?<\/p>/);
  });
});

describe("parseMediaSrc：精判时不能丢掉 agent", () => {
  it("从本机通道地址里同时解出路径与 agent", () => {
    expect(parseMediaSrc(`/api/local-file?path=${encodeURIComponent("artifacts/x.png")}&agent=A`))
      .toEqual({ path: "artifacts/x.png", agent: "A" });
  });

  it("附件通道与远程地址没有本机路径", () => {
    expect(parseMediaSrc("/api/sessions/s1/attachments/a1")).toBe(null);
    expect(parseMediaSrc("https://example.com/a.png")).toBe(null);
    expect(parseMediaSrc("data:image/png;base64,AAA")).toBe(null);
  });

  it("裸绝对路径也认（Agent 直接写 /tmp/x.png）", () => {
    expect(parseMediaSrc("/tmp/x.png")).toEqual({ path: "/tmp/x.png" });
  });
});
