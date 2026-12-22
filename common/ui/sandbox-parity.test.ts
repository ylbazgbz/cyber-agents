import { describe, expect, it } from "vitest";
import { panelCsp } from "../engine/agent/panels.js";
import { PREVIEW_RICH_SANDBOX, previewCsp } from "../server/preview.js";
import { frameSandbox } from "./src/preview.js";

/**
 * 抽屉沙箱三层必须一致（2026-12-06 用户要求「把抽屉的限制去掉」时踩过的坑）。
 *
 * 一个页面能不能用键盘、能不能读 `localStorage`、能不能开弹窗，由**三处同时**决定，而浏览器取
 * **交集**：
 *
 * 1. 服务端响应头里的 CSP `sandbox`（`previewCsp()` / `panelCsp()`）；
 * 2. 界面 `<iframe sandbox="…">` 属性（`frameSandbox()`）；
 * 3. 浏览器对不透明源的限制（不给 `allow-same-origin` 就没有同源存储）。
 *
 * 只改一处等于没改——这正是当时「界面改了 sandbox、页面里 `localStorage` 还是抛 SecurityError」的原因。
 * 这条测试把三处的 token 钉在一起，下次想给某一类页面多加权限时，必须同时改三处。
 */
describe("抽屉沙箱三层一致", () => {
  /** 从 CSP（`sandbox a b c; …`）或 `iframe` 属性（`a b c`）里取出 token 集合。 */
  const tokens = (value: string) => {
    const matched = value.match(/\bsandbox\b([^;]*)/);
    return new Set(
      (matched ? matched[1]! : value)
        .split(/\s+/)
        .map((token) => token.trim())
        .filter(Boolean),
    );
  };

  it("本机 HTML 预览与面板、界面 iframe 给同一套 token", () => {
    const fromServer = tokens(previewCsp(true));
    const fromPanel = tokens(panelCsp());
    const fromFrame = tokens(frameSandbox("panel"));

    expect(fromServer).toEqual(fromFrame);
    expect(fromPanel).toEqual(fromFrame);
    // 常量与函数不能各说各话
    expect(tokens(PREVIEW_RICH_SANDBOX)).toEqual(fromFrame);
  });

  it("Agent 自己写的页面要能存档、开弹窗、拿指针", () => {
    for (const csp of [previewCsp(true), panelCsp(), frameSandbox("file")]) {
      const set = tokens(csp);
      expect(set.has("allow-same-origin")).toBe(true);
      expect(set.has("allow-scripts")).toBe(true);
      expect(set.has("allow-modals")).toBe(true);
      expect(set.has("allow-downloads")).toBe(true);
      expect(set.has("allow-pointer-lock")).toBe(true);
    }
  });

  it("上传来的页面仍然跑不了脚本、拿不到同源", () => {
    const preview = previewCsp(false);
    expect(preview).toContain("sandbox");
    expect(preview).not.toContain("allow-scripts");
    expect(preview).not.toContain("allow-same-origin");
    expect(preview).toContain("script-src 'none'");
    expect(preview).toContain("connect-src 'none'");
    // 界面对这一档也不能比服务端多给
    expect(frameSandbox("attachment", true)).not.toContain("allow-scripts");
    expect(frameSandbox("attachment", true)).not.toContain("allow-same-origin");
  });

  it("跨站网址不给 allow-same-origin（否则同源网址能读平台存储）", () => {
    expect(frameSandbox("url")).not.toContain("allow-same-origin");
    expect(frameSandbox("url")).toContain("allow-scripts");
  });
});
