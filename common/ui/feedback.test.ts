import { setActiveLocale } from "./src/i18n";
setActiveLocale("zh");
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { FeedbackError, submitFeedback } from "./src/feedback";
import { FeedbackPanel } from "./src/components/feedback-panel";
import { LocaleProvider } from "./src/i18n/locale";

/**
 * 反馈弹窗改造的三条验收锁：
 * 1) 分流引导与 defect 文案只描述「坏了/不对」；默认不再是 defect。
 * 2) 联系方式改为建议填写并说明「未留无法回复」。
 * 3) 失败提示能区分网络 / 400 / 体积超限(413) / 过频(429)，且都带重试指引。
 */

function response(status: number, body: unknown = null): Response {
  return new Response(body === null ? null : JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

const form = (): FormData => {
  const data = new FormData();
  data.set("message", "下载按钮没反应");
  data.set("type", "defect");
  return data;
};

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("反馈提交失败可读", () => {
  it("远程 201 成功时拿到编号，走远程回执", async () => {
    const fetchMock = vi.fn(async () => response(201, { id: "20261218-100000Z-abcdef" }));
    vi.stubGlobal("fetch", fetchMock);
    const receipt = await submitFeedback(form());
    expect(receipt).toEqual({ id: "20261218-100000Z-abcdef", remote: true });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it.each([
    [400, "提交内容不符合要求", "重试"],
    [413, "超出体积上限", "重试"],
    [429, "提交过于频繁", "重试"],
  ])("状态 %i 给出专属原因与重试指引，而不是笼统的失败", async (status, reason, retry) => {
    vi.stubGlobal("fetch", vi.fn(async () => response(status, { error: "rejected" })));
    const failure = await submitFeedback(form()).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(FeedbackError);
    expect((failure as FeedbackError).status).toBe(status);
    expect((failure as FeedbackError).message).toContain(reason);
    expect((failure as FeedbackError).message).toContain(retry);
  });

  it("远程和本机都连不上时，提示网络失败并给出检查网络/重试/邮件指引", async () => {
    vi.stubGlobal("fetch", vi.fn(() => Promise.reject(new TypeError("Failed to fetch"))));
    const failure = await submitFeedback(form()).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(FeedbackError);
    expect((failure as FeedbackError).status).toBe(0);
    expect((failure as FeedbackError).message).toContain("无法连接反馈服务");
    expect((failure as FeedbackError).message).toContain("重试");
  });

  it("四类失败文案互不相同", async () => {
    const messages = new Set<string>();
    for (const status of [400, 413, 429]) {
      vi.stubGlobal("fetch", vi.fn(async () => response(status)));
      const failure = await submitFeedback(form()).catch((error: unknown) => error as FeedbackError);
      messages.add((failure as FeedbackError).message);
    }
    vi.stubGlobal("fetch", vi.fn(() => Promise.reject(new TypeError("offline"))));
    const network = await submitFeedback(form()).catch((error: unknown) => error as FeedbackError);
    messages.add((network as FeedbackError).message);
    expect(messages.size).toBe(4);
  });
});

describe("反馈弹窗分流与联系方式文案", () => {
  const html = renderToStaticMarkup(
    createElement(LocaleProvider, { initial: "zh" }, createElement(FeedbackPanel)),
  );

  it("顶部有分流引导，defect 选项只描述坏了/不对，且默认类型不是 defect", () => {
    expect(html).toContain("功能怎么用，直接在这里问智能体；这里收问题和建议。");
    expect(html).toContain(">坏了 / 不对</option>");
    expect(html).toContain('value="suggestion" selected=""');
    expect(html).not.toContain('value="defect" selected=""');
  });

  it("联系方式标为建议填写（邮箱/微信），并说明未留无法回复", () => {
    expect(html).toContain("联系方式（建议填写：邮箱或微信）");
    expect(html).toContain("未留则无法回复你");
  });
});
