import { mkdtempSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { createSlackAdapter, slackInboundMeta, slackReadableText, toSlackText } from "../engine/channel/slack.js";
import { FileChannelStore } from "../engine/channel/store.js";
import type { ChannelAccount, ChannelConnState } from "../engine/channel/types.js";
import { validateAccount } from "../engine/channel/validate.js";

function tmpDir(): string {
  return mkdtempSync(path.join(os.tmpdir(), "slack-"));
}

function makeAccount(overrides: Partial<ChannelAccount> = {}): ChannelAccount {
  return {
    id: "slack-1",
    kind: "slack",
    name: "Slack 测试",
    enabled: true,
    appId: "",
    appSecret: "xoxb-test-token",
    appToken: "xapp-test-token",
    agent: "a",
    dm: { mode: "allowlist", allow: ["U1"] },
    group: { mode: "allowlist", allow: ["C1"] },
    requireMentionInGroup: true,
    rateLimitPerMinute: 6,
    createdAt: "2026-01-01T00:00:00.000Z",
    ...overrides,
  };
}

describe("toSlackText", () => {
  it("粗体与链接转成 Slack mrkdwn", () => {
    expect(toSlackText("**重要** 请看 [文档](https://example.com/a)")).toBe("*重要* 请看 <https://example.com/a|文档>");
  });

  it("标题转成粗体行", () => {
    expect(toSlackText("# 标题\n正文")).toBe("*标题*\n正文");
  });

  it("代码块原样保留：不把里面的 ** 当粗体，也不逃逸尖括号", () => {
    expect(toSlackText("```\n**x** <tag>\n```")).toBe("```\n**x** <tag>\n```");
  });

  it("正文里的实体被逃逸，免得被 Slack 当成控制序列", () => {
    expect(toSlackText("a & b < c > d")).toBe("a &amp; b &lt; c &gt; d");
  });
});

describe("slackReadableText", () => {
  it("去掉 @机器人 自己，并还原链接与实体", () => {
    expect(slackReadableText("<@UBOT> 看下 [x](https://e.com) &amp; <https://e.com/y>", "UBOT")).toBe("看下 [x](https://e.com) & https://e.com/y");
  });

  it("别人的 @ 提及与频道链接还原成可读形式", () => {
    expect(slackReadableText("<@U2> 在 <#C1|general> 里", "UBOT")).toBe("@U2 在 #general 里");
  });
});

describe("slackInboundMeta", () => {
  const ctx = { botUserId: "UBOT" };

  it("私聊：白名单里的发送者放行，会话键是 c2c:<user>", () => {
    const meta = slackInboundMeta(makeAccount(), { type: "message", channel_type: "im", channel: "D1", user: "U1", text: "你好", ts: "1.1" }, ctx);
    expect(meta).toMatchObject({ conversationKey: "c2c:U1", senderId: "U1", text: "你好", sceneLabel: "私聊" });
  });

  it("私聊：不在白名单里的人不放行", () => {
    expect(slackInboundMeta(makeAccount(), { type: "message", channel_type: "im", channel: "D1", user: "U9", text: "你好", ts: "1.1" }, ctx)).toBeNull();
  });

  it("频道：开着「必须 @」时，没 @ 的普通消息不放行", () => {
    expect(slackInboundMeta(makeAccount(), { type: "message", channel_type: "channel", channel: "C1", user: "U1", text: "随便说说", ts: "1.1" }, ctx)).toBeNull();
  });

  it("频道：正文里 <@bot> 算 @ 了，且把 @ 机器人从文本里去掉", () => {
    const meta = slackInboundMeta(makeAccount(), { type: "message", channel_type: "channel", channel: "C1", user: "U1", text: "<@UBOT> 帮我看下", ts: "1.2" }, ctx);
    expect(meta).toMatchObject({ conversationKey: "group:C1", text: "帮我看下", sceneLabel: "群聊", isGroup: true });
  });

  it("频道：app_mention 事件本身就算被 @ 了", () => {
    const meta = slackInboundMeta(makeAccount(), { type: "app_mention", channel_type: "channel", channel: "C1", user: "U1", text: "帮我看下", ts: "1.3" }, ctx);
    expect(meta?.conversationKey).toBe("group:C1");
  });

  it("频道：机器人参与过的线程里，后续回复不 @ 也放行", () => {
    const event = { type: "message", channel_type: "channel", channel: "C1", user: "U1", text: "继续", ts: "2.1", thread_ts: "1.1" };
    expect(slackInboundMeta(makeAccount(), event, ctx)).toBeNull();
    const botThreads = new Set(["C1:1.1"]);
    expect(slackInboundMeta(makeAccount(), event, { botUserId: "UBOT", botThreads })?.threadTs).toBe("1.1");
  });

  it("关掉「必须 @」时，频道里的普通消息放行", () => {
    const meta = slackInboundMeta(makeAccount({ requireMentionInGroup: false }), { type: "message", channel_type: "channel", channel: "C1", user: "U1", text: "在吗", ts: "1.4" }, ctx);
    expect(meta?.text).toBe("在吗");
  });

  it("机器人自己 / 其他机器人发的消息、编辑/删除事件都不算入站消息", () => {
    const account = makeAccount({ requireMentionInGroup: false });
    expect(slackInboundMeta(account, { type: "message", channel_type: "im", channel: "D1", user: "U1", bot_id: "B1", text: "hi", ts: "1" }, ctx)).toBeNull();
    expect(slackInboundMeta(account, { type: "message", channel_type: "im", channel: "D1", user: "UBOT", text: "hi", ts: "1" }, ctx)).toBeNull();
    expect(slackInboundMeta(account, { type: "message", subtype: "message_changed", channel_type: "im", channel: "D1", user: "U1", text: "hi", ts: "1" }, ctx)).toBeNull();
  });

  it("带文件的分享带出文件清单（没有 url_private 的丢掉）", () => {
    const meta = slackInboundMeta(makeAccount(), {
      type: "message", subtype: "file_share", channel_type: "im", channel: "D1", user: "U1", text: "", ts: "3.1",
      files: [{ url_private: "https://files.slack.com/a.png", name: "a.png", mimetype: "image/png", size: 12 }, { name: "no-url" }],
    }, ctx);
    expect(meta?.files).toEqual([{ url: "https://files.slack.com/a.png", name: "a.png", mime: "image/png", size: 12 }]);
  });
});

describe("Slack 渠道的账号校验与凭据存储", () => {
  it("validateAccount：Slack 不要求 App ID，但保留 App-Level Token", () => {
    const result = validateAccount({ id: "s1", kind: "slack", name: "S", appId: "", appSecret: "xoxb-1", appToken: "xapp-1", agent: "a" });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.account.appId).toBe("");
      expect(result.account.appToken).toBe("xapp-1");
    }
  });

  it("validateAccount：其他渠道仍要求 appId", () => {
    const result = validateAccount({ id: "f1", kind: "feishu", appId: "", appSecret: "s", agent: "a" });
    expect(result.ok).toBe(false);
  });

  it("FileChannelStore：appToken 与 appSecret 一样落盘并读回", async () => {
    const store = new FileChannelStore(tmpDir());
    await store.create(makeAccount());
    const loaded = await store.get("slack-1");
    expect(loaded?.appSecret).toBe("xoxb-test-token");
    expect(loaded?.appToken).toBe("xapp-test-token");
  });

  it("缺凭据的 Slack 账号：适配器当场进 error，不去碰网络", async () => {
    const states: Array<{ state: ChannelConnState; error?: string }> = [];
    const adapter = await createSlackAdapter(makeAccount({ appToken: "" }), {
      onMessage: () => undefined,
      onState: (state, error) => { states.push({ state, ...(error ? { error } : {}) }); },
    });
    await adapter.stop();
    expect(states.at(-1)?.state).toBe("error");
    expect(states.at(-1)?.error).toContain("App-Level Token");
  });
});
