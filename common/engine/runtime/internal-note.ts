/**
 * 「这句话只对模型说」的稳定记号。
 *
 * 有些工具返回的正文是**记账**，不是结果：内部核对、劝模型别逐条复述用户的规矩，
 * 都是给模型看的指令。它们必须进文本（模型看不到 `details`，只放 details 等于这条对账对它无效），
 * 但同时不该出现在用户眼前——用户看到的是「有 2 条验收条件没汇报」这种只对内行有意义的话。
 *
 * 前端拿不到 `details`（`tool_completed` 只带一段文本），所以只能靠文本里的记号区分：正文首行以
 * {@link INTERNAL_OUTPUT_MARK} 开头即视为「只给模型」，界面整段不渲染（与 `[background]` 同一套做法）。
 * 一致性由 `common/tests/internal-note.test.ts` 钉住（任一侧改词都会让隐藏静默失效）。
 */
export const INTERNAL_OUTPUT_MARK = "[internal]";

/** 给一段只给模型的正文打上记号：首行即记号，界面据此整段不渲染。 */
export function markInternal(text: string): string {
  return `${INTERNAL_OUTPUT_MARK} ${text}`;
}
