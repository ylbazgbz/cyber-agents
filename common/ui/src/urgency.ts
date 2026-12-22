/**
 * 与 Runtime 侧的 `urgent-delivery.ts` 保持同一口径。放在 UI 里是为了在发送前决定要不要打断当前
 * 用户回合；只重复这一条短规则，避免让浏览器包 import 服务端引擎。
 */
const URGENT_DELIVERY = /(\u592a\u6162|\u592a\u4e45\u4e86|\u597d\u4e86(?:\u6ca1\u6709|\u6ca1)|\u522b(?:\u518d)?\u68c0\u67e5|\u4e0d\u8981(?:\u518d)?\u68c0\u67e5|\u5148\u7ed9\u6211|\u5148\u53d1\u6211|\u5148\u4ea4|\u76f4\u63a5\u7ed9|\u8d76\u7d27|\u9a6c\u4e0a\u7ed9|\u5feb\u4e00\u70b9|\u5feb\u70b9|\u4e0d\u8981\u7ee7\u7eed|\u522b\u5f04\u4e86|\u505c(?:\u4e0b|\u6b62))/i;

export function wantsUrgentDelivery(text: string): boolean {
  return URGENT_DELIVERY.test(text.trim());
}
