import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { defineTool, type ExtensionAPI, type ExtensionFactory } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";

/**
 * 显式计划：把「我打算怎么干」从聊天正文里的一句描述，变成一份**能落盘、能校验、能跨轮读回**的状态。
 *
 * 为什么需要它（2026-12-10 的决定，不是拍脑袋）：
 *
 * 平台原本只有一段提示词讲「计划要拆步骤、同时只跑一步」。当天用 96 次受控实验测过那段文字的效果
 * （`scripts/gene-ab`，tag=plan-ab）：三臂全部 100% 通过，现行文案相对「无提示词」显著更省（步数
 * 0.73×，p=0.004），而照搬 codex 那段的版本三项全不显著、输入 token 还高 9%。
 *
 * 原因当天就查清了：**codex 的规划提示词是围着这个工具写的**。「不许跳级」「不许事后批量补完」
 * 「计划过期要更新」——约束的对象是计划条目，而条目只存在于工具里。没有工具，那几句就是空规则。
 * 所以文字和工具必须一起上，单独搬文字是净负担。
 *
 * 与 codex 实现的差异（有意为之，共两处）：
 *
 * 1. **它不校验，我们校验**。「同一时刻只有一步 in_progress」在 codex 里只写在工具描述里，靠模型自觉；
 *    上一轮实验已经证明纯文字约束拦不住行为。这里改成 execute 里直接拒绝，并把原因回给模型让它改。
 * 2. **它把计划发给前端事件，我们不发送**。用户当轮明确不要界面和开关，计划只落在会话目录里，
 *    下一轮以一行摘要读回（见 {@link renderPlanLine}）。不注入整份计划：整份进上下文等于每轮多付一次
 *    token，且模型倾向于把它复述给用户。
 *
 * **和 2026-12-08 删掉的那套不是一回事**（`57a07328` 移除 `decision-control.ts`，544 行）。那套是
 * `plan_start` / `plan_done` 两个记账工具 + **强制首框**：模型动手前必须先调 `plan_start` 建框，
 * 没建框时其它工具被藏、调用被拦。它被删是因为两个真实代价——每回合先付一次额外模型往返；工具集
 * 在「建框前 / 建框后」切换，切换点之后整段提示缓存作废。
 *
 * 这一版刻意避开这两条：`update_plan` **可选**、**常驻**、**不挡任何工具**。模型不调它照样能干活；
 * 调它也不需要额外一轮，因为它是「做事过程中顺手记一笔」，不是开工前的一道闸。
 */

/** 步骤状态。与 codex `PlanItemArg.status` 的三个取值一致。 */
export type PlanStatus = "pending" | "in_progress" | "completed";

export interface PlanItem {
  step: string;
  status: PlanStatus;
}

export interface PlanState {
  explanation?: string;
  plan: PlanItem[];
  /** ISO 时间戳，只用于排查「这份计划是哪轮写的」，不注入。 */
  updatedAt: string;
}

/**
 * 注入行长度上限。
 *
 * 这行每轮都跟在用户消息末尾（`volatile-block`），不进历史也不破缓存，但**每轮都要付一次 token**。
 * 一个 20 步的计划全展开约 600 字，比整段规划提示词还长——所以超限就只报计数，让模型知道该调用
 * 工具看细节（计划本身还在历史里的上一次工具结果中）。
 */
export const PLAN_LINE_MAX_CHARS = 200;

/** 计划落盘文件名：`<sessionId>.plan.json`，与 `<id>.said.json` / `<id>.inbox.json` 同一层。 */
export function planFilePath(sessionsRoot: string, sessionId: string): string {
  return path.join(sessionsRoot, `${sessionId}.plan.json`);
}

/**
 * 校验一份提交上来的计划，返回人话错误（空数组 = 通过）。
 *
 * 纯函数，不碰磁盘：测试直接调它，不必起扩展。规则只留**能机械判定**的那些——
 * 「这步拆得够不够小」「顺序对不对」判断不了，那是提示词的事，不该伪造成校验。
 */
export function planProblems(plan: readonly PlanItem[]): string[] {
  const problems: string[] = [];
  if (plan.length === 0) {
    problems.push("plan 不能为空：至少要有一步。");
  }
  const seen = new Map<string, number>();
  for (const [index, item] of plan.entries()) {
    const text = item.step.trim();
    if (!text) {
      problems.push(`第 ${index + 1} 步的 step 是空的。`);
      continue;
    }
    const previous = seen.get(text);
    if (previous !== undefined) {
      problems.push(`第 ${previous + 1} 步与第 ${index + 1} 步文本完全相同（「${text}」）：同一步不该提交两次。`);
    }
    seen.set(text, index);
  }
  const running = plan.filter((item) => item.status === "in_progress");
  if (running.length > 1) {
    problems.push(
      `同一时刻只能有一步 in_progress，现在有 ${running.length} 步：${running.map((item) => `「${item.step.trim()}」`).join("、")}。把其余几步改回 pending。`,
    );
  }
  return problems;
}

/**
 * 把落盘的计划压成一行摘要。
 *
 * 全完成时返回空串 —— 计划结束就没有再占上下文的价值；调用方据此跳过注入。
 */
export function renderPlanLine(state: PlanState, maxChars = PLAN_LINE_MAX_CHARS): string {
  if (state.plan.length === 0) return "";
  const done = state.plan.filter((item) => item.status === "completed").length;
  if (done === state.plan.length) return "";

  const running = state.plan.filter((item) => item.status === "in_progress").map((item) => item.step.trim());
  const pending = state.plan.filter((item) => item.status === "pending").map((item) => item.step.trim());
  const parts = [`计划：已完成 ${done}/${state.plan.length}`];
  if (running.length > 0) parts.push(`进行中「${running.join("」「")}」`);
  if (pending.length > 0) parts.push(`待办：${pending.map((step) => `「${step}」`).join("、")}`);
  const line = parts.join("；");
  if (line.length <= maxChars) return line;
  return `计划：已完成 ${done}/${state.plan.length}，进行中 ${running.length} 步，待办 ${pending.length} 步（细节见上一次 update_plan 的提交）。`;
}

/** 读盘。文件不存在或内容坏了都当「没有计划」，不让一份坏 JSON 把整轮弄挂。 */
export async function readPlan(file: string): Promise<PlanState | undefined> {
  try {
    const raw = await readFile(file, "utf8");
    const parsed = JSON.parse(raw) as Partial<PlanState>;
    if (!Array.isArray(parsed.plan)) return undefined;
    const plan = parsed.plan
      .filter((item): item is PlanItem => typeof item?.step === "string" && isPlanStatus(item?.status))
      .map((item) => ({ step: item.step, status: item.status }));
    if (plan.length === 0) return undefined;
    return { explanation: typeof parsed.explanation === "string" ? parsed.explanation : undefined, plan, updatedAt: String(parsed.updatedAt ?? "") };
  } catch {
    return undefined;
  }
}

function isPlanStatus(value: unknown): value is PlanStatus {
  return value === "pending" || value === "in_progress" || value === "completed";
}

/**
 * 原子写：先写同目录临时文件再 rename。
 *
 * 不 rename 的话，写到一半被中止会留下半截 JSON；`readPlan` 容错成「没有计划」，
 * 表现为计划**静默消失**——这比报错更难查。
 */
export async function writePlan(file: string, state: PlanState): Promise<void> {
  await mkdir(path.dirname(file), { recursive: true });
  const tmp = `${file}.${randomUUID().slice(0, 8)}.tmp`;
  await writeFile(tmp, `${JSON.stringify(state, null, 2)}\n`, "utf8");
  await rename(tmp, file);
}

const updatePlanTool = (options: { planPath: string }) => defineTool({
  name: "update_plan",
  label: "update_plan",
  description: [
    "提交（整份替换）当前任务的执行计划，平台会落盘并在下一轮重新把它读给你。",
    "每次提交完整列表，不是增量：没变化的步骤也要照原样再写一遍，漏掉的步骤等于删除。",
    "同一时刻最多一步 in_progress，违反会被拒绝。",
  ].join(" "),
  promptSnippet: "Track multi-step work as an explicit plan the platform persists across turns",
  parameters: Type.Object({
    explanation: Type.Optional(Type.String({ description: "这次更新为什么发生（可选）" })),
    plan: Type.Array(Type.Object({
      step: Type.String({ description: "这一步做什么，一句话，可独立验证" }),
      status: Type.Union([
        Type.Literal("pending"),
        Type.Literal("in_progress"),
        Type.Literal("completed"),
      ], { description: "pending 未开始 / in_progress 进行中 / completed 已完成" }),
    }), { minItems: 1 }),
  }),
  async execute(_toolCallId, params) {
    const plan: PlanItem[] = params.plan.map((item) => ({ step: item.step, status: item.status }));
    const problems = planProblems(plan);
    if (problems.length > 0) {
      return {
        content: [{ type: "text" as const, text: `计划未更新：\n- ${problems.join("\n- ")}` }],
        details: { plan },
        isError: true,
      };
    }
    const state: PlanState = { explanation: params.explanation, plan, updatedAt: new Date().toISOString() };
    await writePlan(options.planPath, state);
    const done = plan.filter((item) => item.status === "completed").length;
    const running = plan.filter((item) => item.status === "in_progress").map((item) => item.step.trim());
    // 只回一句摘要，不回整份计划：把全文塞进工具结果，模型下一句就会原样复述给用户。
    const tail = running.length > 0 ? `，进行中「${running.join("」「")}」` : "";
    return {
      content: [{ type: "text" as const, text: `计划已更新：已完成 ${done}/${plan.length}${tail}。` }],
      details: { plan },
    };
  },
});

/**
 * 挂到扩展链上。
 *
 * 没有 `planPath`（拿不到会话 id 的场合、CLI 直跑）就**不注册工具**：一个写不进去的计划工具
 * 比没有更糟——模型会以为自己记下了，实际上下一轮什么都读不到。
 */
export function createPlanExtension(options: { planPath?: string; volatile?: string[] }): ExtensionFactory {
  return (pi: ExtensionAPI): void => {
    const { planPath } = options;
    if (!planPath) return;
    pi.registerTool(updatePlanTool({ planPath }));

    const volatile = options.volatile;
    if (!volatile) return;
    // 读回走 `before_agent_start`：内容进本轮易变块（跟着用户消息走），不进系统提示。
    // 系统提示里放任何每轮会变的东西，都会让后面整段历史失去前缀缓存（见 volatile-block.ts）。
    pi.on("before_agent_start", async () => {
      const state = await readPlan(planPath);
      if (!state) return undefined;
      const line = renderPlanLine(state);
      if (line) volatile.push(line);
      return undefined;
    });
  };
}
