import { describe, expect, it } from "vitest";
import { isRelativePathSrc, localPathOf, mediaKindOf, mediaName, mediaSrc } from "./src/media-src";

/**
 * 回答里媒体地址的改写规则。
 *
 * 这批断言对应「浏览器从 http 页面读不到 file:// 子资源」这条硬事实：地址改写成平台自己的字节通道，
 * 图片/视频才真的显示得出来。相对路径**故意**不改写——没有基准目录可拼，拼出来就是 404。
 */
describe("mediaSrc（回答里的图片 / 视频地址）", () => {
  it("file:// 绝对路径 → 本机文件通道", () => {
    expect(mediaSrc("file:///tmp/x.png")).toBe("/api/local-file?path=%2Ftmp%2Fx.png");
    expect(mediaSrc("file:///data/a%20b.mp4")).toBe("/api/local-file?path=%2Fdata%2Fa%20b.mp4");
  });

  it("裸绝对路径 → 本机文件通道（POSIX 与 Windows 都认）", () => {
    expect(mediaSrc("/tmp/x.png")).toBe("/api/local-file?path=%2Ftmp%2Fx.png");
    expect(mediaSrc("C:\\x\\a.png")).toBe("/api/local-file?path=C%3A%5Cx%5Ca.png");
    expect(mediaSrc("C:/x/a.png")).toBe("/api/local-file?path=C%3A%2Fx%2Fa.png");
  });

  it("Windows 的 file:///C:/… 去掉前导斜杠再拼（否则服务端拿到 /C:/… 找不到）", () => {
    expect(mediaSrc("file:///C:/x/a.png")).toBe("/api/local-file?path=C%3A%2Fx%2Fa.png");
  });

  it("站内接口、data:、blob:、https、锚点一律原样", () => {
    for (const keep of [
      "/api/sessions/s/attachments/a.png",
      "data:image/png;base64,AAA",
      "blob:http://127.0.0.1:8091/abc",
      "https://example.com/a.png",
      "#anchor",
      "mailto:a@b.c",
    ]) {
      expect(mediaSrc(keep)).toBe(keep);
    }
  });

  /**
   * 相对路径**必须**进本机文件通道（用户 2026-12-06 报的 bug 本体）。
   *
   * 旧行为是「原样不动」——理由是“浏览器端没有基准目录可拼”。那个理由只在**浏览器端**成立：
   * 服务端知道 Agent 工作区在哪，把路径和 Agent 名一起交给 `/api/local-file` 就解得了。
   * 不改写的话，`artifacts/x.png` 会被浏览器拼成 `/artifacts/x.png` → 404，用户看到的就是
   * “Agent 说文件在这、一点却说没有”。
   */
  it("相对路径带上 agent 进本机通道：文件在工作区里存在就一定看得到", () => {
    expect(mediaSrc("artifacts/x.png", "A")).toBe("/api/local-file?path=artifacts%2Fx.png&agent=A");
    expect(mediaSrc("./x.png", "A")).toContain("/api/local-file?path=");
    // 绝对路径也带 agent：浏览器语义的 `/artifacts/x.png` 要靠它回落成工作区相对。
    expect(mediaSrc("/artifacts/x.png", "A")).toContain("&agent=A");
  });

  /**
   * 没有 agent 就不发相对路径请求（评审 A 的 P1）。
   *
   * 服务端在缺 `agent` 时把基准退到 `<数据根>/agents/`：若那里真有同名目录，界面会**静默显示别人的
   * 文件**——比 404 更糟，因为用户看不出不对。宁可返回空串，让调用方画一张「找不到」卡片。
   */
  it("没有 agent 时相对路径不产出地址（宁可不画，也不猜基准）", () => {
    expect(mediaSrc("artifacts/x.png")).toBe("");
    expect(isRelativePathSrc("artifacts/x.png")).toBe(true);
    // 绝对路径不靠 agent，照旧可用。
    expect(mediaSrc("/tmp/x.png")).toContain("/api/local-file?path=");
    expect(isRelativePathSrc("/tmp/x.png")).toBe(false);
  });

  it("空值 → 空串（别拿一个坏地址去画图）", () => {
    expect(mediaSrc(undefined)).toBe("");
    expect(mediaSrc("   ")).toBe("");
  });

  it("坏掉的百分号编码不炸，原样当路径交给服务端", () => {
    expect(mediaSrc("file:///tmp/100%.png")).toBe("/api/local-file?path=%2Ftmp%2F100%25.png");
  });

  /**
   * 回归：非 ASCII 路径被编了两次。
   *
   * `react-markdown` 先把 `![](/a/中文.png)` 的地址 `encodeURI` 一次，`src` 到 `mediaSrc` 时已是
   * `%E4%B8%AD%E6%96%87`。以前这里直接再 `encodeURIComponent`，得到 `%25E4…`，服务端解一次是字面
   * `%E4…` → stat 不到 → 400（实测 2026-12-06 破图）。所以先把已有的编码还原，再编一次。
   */
  it("已被 urlTransform 编码过的非 ASCII 路径只编一次（中文不再 400）", () => {
    const encoded = "/home/u/agents/%E8%87%AA%E5%BC%80%E5%8F%91agent/a%20b.png";
    expect(mediaSrc(encoded)).toBe("/api/local-file?path=%2Fhome%2Fu%2Fagents%2F%E8%87%AA%E5%BC%80%E5%8F%91agent%2Fa%20b.png");
    // 字面中文（未经 urlTransform 的情形，比如消息附件直接给 URL）同样只编一次。
    expect(mediaSrc("/home/u/agents/自开发agent/a b.png")).toBe("/api/local-file?path=%2Fhome%2Fu%2Fagents%2F%E8%87%AA%E5%BC%80%E5%8F%91agent%2Fa%20b.png");
  });
});

describe("localPathOf（点开时该走哪条路）", () => {
  it("本机路径返回路径本身，其它返回 null", () => {
    expect(localPathOf("file:///tmp/x.png")).toBe("/tmp/x.png");
    expect(localPathOf("/tmp/x.png")).toBe("/tmp/x.png");
    expect(localPathOf("C:/x/a.png")).toBe("C:/x/a.png");
    expect(localPathOf("https://example.com/a.png")).toBe(null);
    expect(localPathOf("/api/local-file?path=%2Ftmp%2Fx.png")).toBe(null);
    // 相对路径也算本机文件（服务端按 Agent 工作区解析）：否则图片只能看、点不进抽屉。
    expect(localPathOf("artifacts/x.png")).toBe("artifacts/x.png");
    expect(localPathOf("https://example.com/a.png")).toBe(null);
  });

  it("编码过的非 ASCII 路径还原成字面路径（查看器标题、抽屉地址要的是真路径）", () => {
    expect(localPathOf("/home/u/agents/%E8%87%AA%E5%BC%80%E5%8F%91agent/a.png")).toBe("/home/u/agents/自开发agent/a.png");
  });
});

describe("mediaKindOf（Markdown 只有 ![]() 一种媒体语法，只能靠地址形状认类型）", () => {
  it("认已知的视频容器格式，大小写与查询串都吃", () => {
    for (const v of ["/data/a.mp4", "file:///tmp/b.webm", "/x/c.MOV", "https://e.com/d.m4v?x=1"]) {
      expect(mediaKindOf(v)).toBe("video");
    }
  });

  it("图片、目录、无扩展名一律认不出（交给 onError 精判，不预先判死）", () => {
    expect(mediaKindOf("/data/a.png")).toBe("image");
    for (const v of ["/data/noext", "/data/", "/data/a.pdf"]) expect(mediaKindOf(v)).toBe("unknown");
  });

  it("音频不会被当成图片画成破图", () => {
    for (const v of ["/data/a.mp3", "artifacts/x.m4a", "/x/播客.WAV", "/x/a.ogg"]) expect(mediaKindOf(v)).toBe("audio");
    expect(mediaKindOf("/x/a.ogv")).toBe("video");
  });

  it("data: 自带类型就按它认（data:video/mp4 就是视频）", () => {
    expect(mediaKindOf("data:video/mp4;base64,AAA")).toBe("video");
    expect(mediaKindOf("data:audio/mpeg;base64,AAA")).toBe("audio");
    expect(mediaKindOf("data:image/png;base64,AAA")).toBe("image");
    // `blob:` 地址本身看不出类型（要看 blob 自身）→ unknown。
    expect(mediaKindOf("blob:http://127.0.0.1:8091/x")).toBe("unknown");
  });
});
