import { describe, expect, it } from "vitest";
import { createPlanJargonCleanupExtension, hasPlanJargon, stripPlanJargon } from "../engine/runtime/plan-jargon.js";

/**
 * 2026-12-07 用户连着纠正两次：界面上不要出现「第 1 层完成」这种内部说法。
 * 注入里写规矩只能算提醒，所以这里验证机械清理：层号/步号被删掉，结论与事实一字不动。
 */
describe("计划术语清理", () => {
  it("进度行里的分数记账删掉，层说成步", () => {
    expect(stripPlanJargon("第 1 层完成。结论：复制按钮在 chat.tsx。")).toBe("结论：复制按钮在 chat.tsx。");
    expect(stripPlanJargon("第 2/3 层：改代码")).toBe("改代码");
  });

  it("只剩一句「完成」的行整行丢掉，不留空壳", () => {
    expect(stripPlanJargon("第 1 层完成。")).toBe("");
    expect(stripPlanJargon("第 3 步已完成")).toBe("");
  });

  it("改计划时说的「第 2 层要先跑测试」也能落到人话", () => {
    expect(stripPlanJargon("第 2 层要先跑现有测试才知道改哪里")).toBe("要先跑现有测试才知道改哪里");
  });

  it("路径表这个内部叫法换成「计划」", () => {
    expect(stripPlanJargon("路径表不成立，原因是层号断档")).toBe("计划不成立，原因是层号断档");
  });

  it("正文与代码块不动：只清前缀，不碰缩进与结论", () => {
    const text = "结论先说：已修好。\n\n```bash\nnpm test\n```\n\n第 2 层：跑测试";
    expect(stripPlanJargon(text)).toBe("结论先说：已修好。\n\n```bash\nnpm test\n```\n\n跑测试");
  });

  it("正常表达不被误伤", () => {
    expect(stripPlanJargon("分三层意思：效率、质量、成本")).toBe("分三层意思：效率、质量、成本");
    expect(stripPlanJargon("第一步要先备份")).toBe("第一步要先备份");
    // 用户要的说法：说「步」，不说「层」
    expect(stripPlanJargon("接下来第二层再看")).toBe("接下来第二步再看");
    // 阿拉伯编号是内部记账，直接删；中文序数是用户要的说法，换词保留
    expect(stripPlanJargon("第一步完成，接下来第二步")).toBe("第一步完成，接下来第二步");
  });

  it("没有术语时不改写（调用方据此决定要不要替换消息）", () => {
    expect(hasPlanJargon("结论：已部署，版本 0.1.134")).toBe(false);
    expect(hasPlanJargon("第 1 层完成。")).toBe(true);
    expect(hasPlanJargon("路径表为空")).toBe(true);
    // 反复调用结论稳定（不是有状态的全局正则）
    expect(hasPlanJargon("第 1 层完成。")).toBe(true);
  });

  it("代码块与行内代码里的原文一字不动", () => {
    const fenced = "说明如下：\n```md\n第 1 步先备份，第 2 步再迁移。\n```\n然后继续";
    expect(stripPlanJargon(fenced)).toBe(fenced);
    const inline = "命令是 `git log --oneline`，文档说「第 1 步先备份」。";
    // 行内代码保留；正文里的「第 1 步」照常按规则删掉
    expect(stripPlanJargon(inline)).toContain("`git log --oneline`");
    expect(stripPlanJargon(inline)).not.toContain("第 1 步先备份");
  });

  it("扩展只改写助手定稿，不动用户输入", async () => {
    const handlers = new Map<string, (event: any) => any>();
    createPlanJargonCleanupExtension()({
      on: (event: string, handler: (payload: any) => any) => handlers.set(event, handler),
    } as never);
    const handler = handlers.get("message_end")!;
    const assistant = await handler({
      message: { role: "assistant", content: [{ type: "text", text: "第 1 步完成：已修好。" }] },
    });
    expect(assistant.message.content[0].text).toBe("已修好。");
    expect(await handler({
      message: { role: "user", content: [{ type: "text", text: "第 1 步完成了吗？" }] },
    })).toBeUndefined();
  });
});
