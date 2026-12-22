import type { ExtensionAPI, ExtensionFactory } from "@earendil-works/pi-coding-agent";
import { taskFromPrompt } from "./prompt-envelope.js";

const URGENT_DELIVERY = /(太慢|太久了|好了(?:没有|没)|别(?:再)?检查|不要(?:再)?检查|先给我|先发我|先交|直接给|赶紧|马上给|快一点|快点|不要继续|别弄了|停(?:下|止))/i;

/** 用户已经催交付时，当前最佳成果优先于继续验证或继续优化。 */
export function wantsImmediateDelivery(prompt: string): boolean {
  return URGENT_DELIVERY.test(taskFromPrompt(prompt));
}

export function urgentDeliveryInstruction(): string {
  return [
    "## 立即交付模式",
    "",
    "用户已明确催促交付。停止开启新的优化方向，优先给出当前最佳结果。",
    "只有缺少文件路径、链接或交付所必需的证据时，才做最少必要检查。",
    "回复要给文件或链接、完成项和已知问题；不要把“再确认一下”排在交付前面。",
  ].join("\n");
}

export function createUrgentDeliveryExtension(): ExtensionFactory {
  return (pi: ExtensionAPI): void => {
    let urgent = false;

    pi.on("before_agent_start", (event) => {
      urgent = event.messageType === "user" && wantsImmediateDelivery(event.prompt);
      if (!urgent) return;
      return { systemPrompt: `${event.systemPrompt}\n\n${urgentDeliveryInstruction()}` };
    });

  };
}
