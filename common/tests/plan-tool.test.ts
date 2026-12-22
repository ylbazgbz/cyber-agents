import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import {
  PLAN_LINE_MAX_CHARS,
  createPlanExtension,
  planFilePath,
  planProblems,
  readPlan,
  renderPlanLine,
  writePlan,
  type PlanItem,
  type PlanState,
} from "../engine/runtime/plan-tool.js";

const roots: string[] = [];

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function sandbox(): Promise<string> {
  const root = await mkdtemp(path.join(os.tmpdir(), "plan-tool-"));
  roots.push(root);
  return root;
}

type Handler = (event: any, ctx?: any) => any;

/** 与 `task-preflight.test.ts` 同一个套路：收集 handler 与工具对象，不真的起 pi 会话。 */
function fakePi() {
  const handlers = new Map<string, Handler[]>();
  const tools: Array<{ name: string; execute: (id: unknown, params: any, signal: unknown) => Promise<any> }> = [];
  const pi = {
    on(event: string, handler: Handler) {
      handlers.set(event, [...(handlers.get(event) ?? []), handler]);
      return () => undefined;
    },
    registerTool(tool: unknown) {
      tools.push(tool as never);
    },
  };
  const fire = async (event: string, payload: any = {}) => {
    const values = [];
    for (const handler of handlers.get(event) ?? []) values.push(await handler(payload));
    return values;
  };
  return { pi, tools, fire };
}

const step = (text: string, status: PlanItem["status"] = "pending"): PlanItem => ({ step: text, status });

describe("planProblems：只拦能机械判定的问题", () => {
  it("空计划被拒", () => {
    expect(planProblems([])).toContain("plan 不能为空：至少要有一步。");
  });

  it("两步同时 in_progress 被拒，并且点名是哪两步", () => {
    const problems = planProblems([step("改核心逻辑", "in_progress"), step("写测试", "in_progress")]);
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain("同一时刻只能有一步 in_progress");
    expect(problems[0]).toContain("「改核心逻辑」");
    expect(problems[0]).toContain("「写测试」");
  });

  it("一步 in_progress 是合法状态", () => {
    expect(planProblems([step("改核心逻辑", "in_progress"), step("写测试")])).toEqual([]);
  });

  it("空白 step 被拒", () => {
    expect(planProblems([step("   ")])[0]).toContain("step 是空的");
  });

  it("两条文本完全相同的步骤被拒（多半是复制粘贴漏改）", () => {
    const problems = planProblems([step("跑验收"), step("跑验收")]);
    expect(problems[0]).toContain("文本完全相同");
  });

  it("不判「拆得够不够细」「顺序对不对」——那判断不了，硬判只会误伤", () => {
    expect(planProblems([step("改代码", "completed"), step("写测试", "in_progress"), step("跑验收")])).toEqual([]);
  });
});

describe("renderPlanLine：只注入一行摘要", () => {
  const state = (plan: PlanItem[]): PlanState => ({ plan, updatedAt: "2026-12-10T00:00:00.000Z" });

  it("全完成时不注入（计划结束了就不该继续占上下文）", () => {
    expect(renderPlanLine(state([step("a", "completed"), step("b", "completed")]))).toBe("");
  });

  it("带计数与当前步骤", () => {
    const line = renderPlanLine(state([step("改核心逻辑", "in_progress"), step("写测试"), step("跑验收"), step("改文档", "completed")]));
    expect(line).toContain("已完成 1/4");
    expect(line).toContain("进行中「改核心逻辑」");
    expect(line).toContain("「写测试」");
  });

  it("超长时退化成计数，不再展开步骤名", () => {
    const many = Array.from({ length: 20 }, (_, index) => step(`很长很长的步骤名字第${index}号`, "pending"));
    const line = renderPlanLine(state(many));
    expect(line.length).toBeLessThanOrEqual(PLAN_LINE_MAX_CHARS);
    expect(line).toContain("待办 20 步");
    expect(line).not.toContain("第7号");
  });

  it("空计划不注入", () => {
    expect(renderPlanLine(state([]))).toBe("");
  });
});

describe("落盘与读回", () => {
  it("往返一致", async () => {
    const root = await sandbox();
    const file = planFilePath(root, "abc");
    const state: PlanState = { explanation: "开工", plan: [step("改核心逻辑", "in_progress")], updatedAt: "2026-12-10T00:00:00.000Z" };
    await writePlan(file, state);
    expect(await readPlan(file)).toEqual(state);
  });

  it("文件不存在 → undefined，不抛", async () => {
    const root = await sandbox();
    expect(await readPlan(planFilePath(root, "missing"))).toBeUndefined();
  });

  it("坏 JSON → undefined，不让一份坏文件把整轮弄挂", async () => {
    const root = await sandbox();
    const file = planFilePath(root, "broken");
    await writeFile(file, "{ not json", "utf8");
    expect(await readPlan(file)).toBeUndefined();
  });

  it("落盘路径主干带点号，不会被当成会话文件", async () => {
    const root = await sandbox();
    const file = planFilePath(root, "s-1");
    await writePlan(file, { plan: [step("a")], updatedAt: "2026-12-10T00:00:00.000Z" });
    const raw = await readFile(file, "utf8");
    expect(path.basename(file)).toBe("s-1.plan.json");
    expect(JSON.parse(raw).plan[0].step).toBe("a");
  });
});

describe("扩展：注册、校验、读回", () => {
  it("拿不到会话路径就不注册工具——写不进去的工具比没有更糟", () => {
    const harness = fakePi();
    createPlanExtension({ volatile: [] })(harness.pi as never);
    expect(harness.tools).toEqual([]);
  });

  it("注册 update_plan，并把它挂进工具目录需要的名字", () => {
    const harness = fakePi();
    const root = path.join(os.tmpdir(), "plan-tool-unused");
    createPlanExtension({ planPath: planFilePath(root, "s-1") })(harness.pi as never);
    expect(harness.tools.map((tool) => tool.name)).toEqual(["update_plan"]);
  });

  it("校验失败时拒绝提交，且不写盘", async () => {
    const root = await sandbox();
    const file = planFilePath(root, "s-1");
    const harness = fakePi();
    createPlanExtension({ planPath: file })(harness.pi as never);
    const result = await harness.tools[0].execute("call-1", {
      plan: [step("改核心逻辑", "in_progress"), step("写测试", "in_progress")],
    }, undefined);
    expect(result.isError).toBe(true);
    expect(result.content[0].text).toContain("计划未更新");
    expect(await readPlan(file)).toBeUndefined();
  });

  it("合法提交落盘，返回的是一句摘要而不是整份计划", async () => {
    const root = await sandbox();
    const file = planFilePath(root, "s-1");
    const harness = fakePi();
    createPlanExtension({ planPath: file })(harness.pi as never);
    const result = await harness.tools[0].execute("call-2", {
      explanation: "开工",
      plan: [step("改核心逻辑", "in_progress"), step("写测试")],
    }, undefined);
    expect(result.isError).toBeUndefined();
    expect(result.content[0].text).toBe("计划已更新：已完成 0/2，进行中「改核心逻辑」。");
    expect(await readPlan(file)).toMatchObject({ explanation: "开工" });
  });

  it("下一轮把摘要读回易变块；全完成时不再注入", async () => {
    const root = await sandbox();
    const file = planFilePath(root, "s-1");
    const volatile: string[] = [];
    const harness = fakePi();
    createPlanExtension({ planPath: file, volatile })(harness.pi as never);
    await harness.tools[0].execute("call-3", { plan: [step("改核心逻辑", "in_progress"), step("写测试")] }, undefined);
    await harness.fire("before_agent_start", {});
    expect(volatile).toHaveLength(1);
    expect(volatile[0]).toContain("进行中「改核心逻辑」");

    // 全部完成：下一轮不该再带这行
    volatile.length = 0;
    await harness.tools[0].execute("call-4", { plan: [step("改核心逻辑", "completed"), step("写测试", "completed")] }, undefined);
    await harness.fire("before_agent_start", {});
    expect(volatile).toEqual([]);
  });

  it("没有计划文件时注入为空（不额外报一行「无计划」）", async () => {
    const root = await sandbox();
    const volatile: string[] = [];
    const harness = fakePi();
    createPlanExtension({ planPath: planFilePath(root, "none"), volatile })(harness.pi as never);
    await harness.fire("before_agent_start", {});
    expect(volatile).toEqual([]);
  });
});
