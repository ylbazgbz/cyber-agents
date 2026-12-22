import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

/**
 * 每轮把平台的稳定块（技能清单 + 记忆 + 工作区规则 + 契约）**投影到系统提示位**，而不是当消息发。
 *
 * 为什么要有这个文件（2026-12-07）：
 *
 * 平台原来的做法是把稳定块拼进 `prompt(text)` 一起发出去。这在 Pi 上是**一条用户消息**，发一次就在
 * transcript 里留一份，之后没有任何办法原地替换——所以只能靠「少发」（`stable` 判定：首轮/指纹变/
 * 压缩后/兜底补发）。代价有两个：一是规则会静默过期（补发前模型凭旧印象做事），二是每次补发都让
 * 历史永久变长（`STABLE_AGE_LIMIT` 调小反而更糟：补得更勤、堆得更快）。
 *
 * Pi 的 `before_agent_start` 支持返回 `systemPrompt` 整段替换本轮请求的头部——`agent-session.js`
 * 的 `_installAgentForcedPromptProjection`：那段文本投影到请求最前面，**不进 transcript**。于是每轮
 * 重算一份稳定块：模型眼前永远是最新的那份，历史里也永远只有一份（不是 N 份）。
 *
 * 与 codex 的策略一致：注入内容不进对话记录，每轮重新构建前缀。
 *
 * 位置：稳定块拼在 Pi 自己的系统提示**之后**（`base` 在前）。`agent.md` 是 Agent 自己的人设，
 * 平台规则是外挂的约束，顺序上人设先、规则后，与 `appendSystemPrompt` 的既有约定一致。
 */
export interface StableBlockOptions {
  /**
   * 取本轮稳定块正文。允许返回空串（没有记忆、没有技能的工作区）：这时不动系统提示。
   *
   * 之所以是函数而不是字符串：内容每轮都可能变（记忆被改、技能新增、池发布），钉死一份就等于
   * 回到「过期了也不知道」的老问题。
   */
  read: () => Promise<string>;
}

export function createStableBlockExtension(options: StableBlockOptions): (pi: ExtensionAPI) => void {
  return (pi: ExtensionAPI): void => {
    pi.on("before_agent_start", async (event) => {
      // 只处理用户发起的回合：`custom` 是平台内部通知（后台任务回来、定时哨兵），它们不该重算规则，
      // 也不该被规则挡住——那类回合本来就只回一句话。
      if (event.messageType !== "user") return undefined;
      const block = (await options.read()).trim();
      if (!block) return undefined;
      // 返回 `systemPrompt` 而不是 `message`：后者会作为一条消息进历史，正是这里要避免的事。
      return { systemPrompt: `${event.systemPrompt}\n\n${block}` };
    });
  };
}
