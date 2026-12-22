/**
 * The Pi hook receives the complete platform-rendered prompt, not only the words the user typed.
 * Keep a stable marker around the task body so policy guards never classify rules, memory or tool
 * descriptions as if the user had asked for them.
 */
export const USER_TASK_MARKER = "<!-- cyber-agents:user-task -->";
export const USER_TASK_END_MARKER = "<!-- /cyber-agents:user-task -->";

export function taskFromPrompt(prompt: string): string {
  const text = prompt.trim();
  const marker = text.lastIndexOf(USER_TASK_MARKER);
  if (marker >= 0) {
    const body = text.slice(marker + USER_TASK_MARKER.length);
    const end = body.indexOf(USER_TASK_END_MARKER);
    return (end >= 0 ? body.slice(0, end) : body).trim();
  }
  return text.slice(-1_200);
}

export type TaskIntent = "answer" | "review" | "change" | "external";

const EXTERNAL_ACTION = /(部署|发布|上线|重启|安装服务|deploy|release|restart|rollout)/i;
const CHANGE_ACTION = /(修改|改成|改一下|修复|修好|实现|创建|新建|生成|写一个|优化|重构|调整|继续改|处理掉|做完|完成|继续处理|\bfix\b|\bimplement\b|\bbuild\b|\bcreate\b|\bedit\b|\bmodify\b|\bwrite\b|\brefactor\b|\boptimize\b|\brepair\b)/i;
const REVIEW_ACTION = /(review|审查|评审|检查|定位|排查|评估|分析|\bcheck\b|\binspect\b|\bdiagnose\b)/i;
const NEGATED_ACTION = /(不要|别|无需|不用|禁止|不能|不准)(?:再)?(?:修改|改|改动|编辑|修复|实现|新建|创建|生成|写入|调整|优化|重构|部署|发布|重启|fix|edit|modify|write|deploy|restart)/gi;

/**
 * Coarse intent classification for side-effect policy. Ambiguity resolves to the safer mode:
 * explicit external work > change > review > ordinary answer.
 */
export function inferTaskIntent(task: string): TaskIntent {
  // “只读检查，不要修改”仍包含动作词；先剥掉明确否定的动作，避免把禁令误判成授权。
  const text = task.replace(NEGATED_ACTION, " ").trim();
  if (EXTERNAL_ACTION.test(text)) return "external";
  if (CHANGE_ACTION.test(text)) return "change";
  if (REVIEW_ACTION.test(text)) return "review";
  return "answer";
}
