import { describe, expect, it } from "vitest";
import { panelPageRef } from "./src/panel-url";

/**
 * 「这段地址是不是平台自己的面板页面」。
 *
 * 钉住的是**边界**：同源 + `/api/agents/<agent>/panels/<panel>/<file>` 才算；跨站、`file://`、
 * 目录穿越、编码过的分隔符一律不算（那种地址当网址打开，比误判成面板安全）。
 */
const ORIGIN = "http://127.0.0.1:8091";
const AGENT = encodeURIComponent("自开发agent");

describe("panelPageRef：认出平台自己的面板地址", () => {
  it("同源面板入口 → 三段；文件缺省 index.html", () => {
    expect(panelPageRef(`${ORIGIN}/api/agents/${AGENT}/panels/snake/index.html`, ORIGIN))
      .toEqual({ agent: "自开发agent", panel: "snake", file: "index.html" });
    expect(panelPageRef(`${ORIGIN}/api/agents/bob/panels/board`, ORIGIN))
      .toEqual({ agent: "bob", panel: "board", file: "index.html" });
  });

  it("面板里的兄弟文件（样式/脚本/数据）同样认出来", () => {
    expect(panelPageRef(`${ORIGIN}/api/agents/bob/panels/board/app.js`, ORIGIN)?.file).toBe("app.js");
    expect(panelPageRef(`${ORIGIN}/api/agents/bob/panels/board/style.css`, ORIGIN)?.file).toBe("style.css");
  });

  it("查询串与锚点不影响判定", () => {
    expect(panelPageRef(`${ORIGIN}/api/agents/bob/panels/b/index.html?v=3#top`, ORIGIN))
      .toEqual({ agent: "bob", panel: "b", file: "index.html" });
  });

  it("跨站地址一律不认：origin 不同就不是我们的面板", () => {
    expect(panelPageRef("https://evil.example/api/agents/bob/panels/b/index.html", ORIGIN)).toBeNull();
    expect(panelPageRef("http://127.0.0.1:9999/api/agents/bob/panels/b/index.html", ORIGIN)).toBeNull();
    // 子域名不同也算不同源。
    expect(panelPageRef("http://evil.127.0.0.1:8091/api/agents/bob/panels/b/index.html", ORIGIN)).toBeNull();
  });

  it("file:// 打开时 origin 是 null → 不认（本机文件走它自己那条路）", () => {
    expect(panelPageRef("file:///tmp/panels/b/index.html", "null")).toBeNull();
  });

  it("不是面板路由的地址不认", () => {
    expect(panelPageRef(`${ORIGIN}/api/agents/bob`, ORIGIN)).toBeNull();
    expect(panelPageRef(`${ORIGIN}/api/agents/bob/panels`, ORIGIN)).toBeNull();
    expect(panelPageRef(`${ORIGIN}/api/sessions/s1/attachments/a.html`, ORIGIN)).toBeNull();
    expect(panelPageRef(`${ORIGIN}/`, ORIGIN)).toBeNull();
    expect(panelPageRef("https://example.com/", ORIGIN)).toBeNull();
  });

  it("目录穿越与编码过的分隔符不认（那些地址服务端本来就会拒）", () => {
    expect(panelPageRef(`${ORIGIN}/api/agents/bob/panels/b/..%2F..%2Fetc%2Fpasswd`, ORIGIN)).toBeNull();
    expect(panelPageRef(`${ORIGIN}/api/agents/bob/panels/b/..`, ORIGIN)).toBeNull();
    expect(panelPageRef(`${ORIGIN}/api/agents/bob/panels/%2E%2E/index.html`, ORIGIN)).toBeNull();
    // 坏百分号不抛异常，只是不认。
    expect(panelPageRef(`${ORIGIN}/api/agents/bob/panels/b/100%25.html`, ORIGIN)?.file).toBe("100%.html");
    expect(panelPageRef(`${ORIGIN}/api/agents/bob/panels/b/100%.html`, ORIGIN)).toBeNull();
  });

  it("空地址、坏地址不抛异常", () => {
    expect(panelPageRef("", ORIGIN)).toBeNull();
    expect(panelPageRef("   ", ORIGIN)).toBeNull();
    expect(panelPageRef("not a url", ORIGIN)).toBeNull();
    expect(panelPageRef(`${ORIGIN}/api/agents/bob/panels/b/index.html`, "")).toBeNull();
  });
});

/**
 * 接入点：`urlTarget` 把面板地址交给面板那一条通道。
 *
 * 不钉这条的话，纯函数测得再好也可能没被接上（改回普通网址那条路，抽屉给的就是跨站沙箱，
 * 存档与 `window.origin` 全失效，用户看到的是"能看但点不了"）。
 */
describe("urlTarget：面板地址走面板通道", () => {
  it("同源面板地址 → source=panel，可点开；不同源仍是 url", async () => {
    const { urlTarget } = await import("./src/preview-store");
    const realLocation = globalThis.location;
    Object.defineProperty(globalThis, "location", { value: { origin: "http://127.0.0.1:8091" }, configurable: true });
    try {
      expect(urlTarget(`${ORIGIN}/api/agents/${AGENT}/panels/snake/index.html`)).toMatchObject({
        source: "panel", agent: "自开发agent", id: "snake", entry: "index.html",
      });
      expect(urlTarget(`${ORIGIN}/api/agents/${AGENT}/panels/snake`)).toMatchObject({ source: "panel", entry: "index.html" });
      expect(urlTarget(`${ORIGIN}/api/agents/${AGENT}/panels/snake/app.js`)).toMatchObject({ source: "panel", entry: "app.js" });
      // 普通网址不受影响。
      expect(urlTarget("https://www.baidu.com/")).toMatchObject({ source: "url" });
      expect(urlTarget("http://evil.example/api/agents/bob/panels/b/index.html")).toMatchObject({ source: "url" });
    } finally {
      Object.defineProperty(globalThis, "location", { value: realLocation, configurable: true });
    }
  });
});
