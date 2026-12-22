import { describe, expect, it } from "vitest";
import { decodeBase64Audio, hoverMuted, skinAllowsSfx, voiceFor } from "./src/cyber-sfx";

/**
 * 赛博音效的两处纯逻辑：素材取字节（CSP 事故的修复点）与点击落点 → 音色的映射。
 *
 * 为什么需要这份测试：2026-12-13 的线上事故是「click.mp3 被内联成 `data:` → `fetch()` 被
 * CSP 的 `connect-src` 拒掉 → 会话行、普通按钮全哑，而其它六段正常」。类型检查与全量测试
 * 都拦不住它，因为它们不碰 DOM/Fetch。所以这里钉住两件事：`data:` 必须能就地解码，
 * 以及每一类控件必须落到具体音色（不能悄悄退化成无声）。
 */

/** 最小可用的元素替身：只要能按选择器回答「我或我的祖先命中吗」。 */
type FakeEl = {
  tag: string;
  classes: string[];
  role: string;
  closest: (selector: string) => FakeEl | null;
};

function matches(el: FakeEl, selector: string): boolean {
  if (selector.startsWith(".")) {
    const [cls, not] = selector.split(":not(");
    const hit = el.classes.includes(cls.slice(1));
    return not ? hit && !el.classes.includes(not.replace(")", "").replace(/^\./, "")) : hit;
  }
  const role = /^\[role='(\w+)'\]$/.exec(selector);
  if (role) return el.role === role[1];
  return el.tag === selector.split(" ").pop();
}

function el(classes: string[], role = "", tag = "button"): FakeEl {
  const self: FakeEl = {
    tag, classes, role,
    closest(selector) {
      const hit = selector.split(",").some((part) => matches(self, part.trim()));
      return hit ? self : null;
    },
  };
  return self;
}

describe("赛博音效：落点 → 音色", () => {
  it("会话行与普通按钮走 click", () => {
    expect(voiceFor(el(["session-item"]) as Element)).toBe("click");
    expect(voiceFor(el(["session-item", "active"]) as Element)).toBe("click");
    expect(voiceFor(el(["tile"]) as Element)).toBe("click");
    expect(voiceFor(el(["icon-button"]) as Element)).toBe("click");
    expect(voiceFor(el([], "button") as Element)).toBe("click");
  });

  it("页签、图标、发送、主操作各有专属音色", () => {
    expect(voiceFor(el(["tab", "active"]) as Element)).toBe("tab");
    expect(voiceFor(el(["agent-glyph"]) as Element)).toBe("glyph");
    expect(voiceFor(el(["send"]) as Element)).toBe("cta");
    expect(voiceFor(el(["primary"]) as Element)).toBe("cta");
    expect(voiceFor(el(["new-chat"]) as Element)).toBe("cta");
  });

  it("停止键不冒充发送（`send:not(.stop)`）", () => {
    expect(voiceFor(el(["send", "stop"]) as Element)).toBe("click");
  });

  it("落在空白处不发声", () => {
    expect(voiceFor(el([], "", "div") as Element)).toBeNull();
  });
});

describe("赛博音效：悬停豁免区", () => {
  it("过程/思考类容器悬停不发声（用户反馈太频繁）", () => {
    expect(hoverMuted(el(["run-trace"]) as Element)).toBe(true);
    expect(hoverMuted(el(["run-tool-block"]) as Element)).toBe(true);
    expect(hoverMuted(el(["run-diff"]) as Element)).toBe(true);
    expect(hoverMuted(el(["run-actions"]) as Element)).toBe(true);
  });

  it("真控件不在豁免区，照旧有声", () => {
    expect(hoverMuted(el(["tab"]) as Element)).toBe(false);
    expect(hoverMuted(el(["send"]) as Element)).toBe(false);
    expect(hoverMuted(el([], "button") as Element)).toBe(false);
  });
});

describe("赛博音效：素材字节", () => {
  const payload = Buffer.from("cyber").toString("base64");

  it("就地解码 base64 的 data: URL", () => {
    const bytes = decodeBase64Audio(`data:audio/mpeg;base64,${payload}`);
    expect(bytes).not.toBeNull();
    expect(Buffer.from(new Uint8Array(bytes!)).toString()).toBe("cyber");
  });

  it("非 data:/非 base64 一律返回 null，交给调用方静默", () => {
    expect(decodeBase64Audio("/assets/click-AbCd12.mp3")).toBeNull();
    expect(decodeBase64Audio("data:audio/mpeg,plain")).toBeNull();
  });
});

describe("skinAllowsSfx", () => {
  it("只有赛博皮肤发声，其余皮肤全部静音", () => {
    expect(skinAllowsSfx("cyber")).toBe(true);
    for (const skin of ["warm", "dark", "indigo", "coral", "violet", "teal", "magenta", "midnight"]) {
      expect(skinAllowsSfx(skin)).toBe(false);
    }
    expect(skinAllowsSfx(undefined)).toBe(false);
  });
});
