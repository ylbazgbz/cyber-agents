import type { SessionAttachment } from "./types";

/**
 * 输入框的附件草稿。
 *
 * 粘贴/选中的文件在**上传时**就把字节写进了会话目录，附件表里只剩元数据；所以草稿只需要记住
 * 这几项，切页面/切会话（`Chat` 会整个卸载）之后再读回来，附图就不会凭空消失。聊天区只靠组件
 * 状态记附件时，文字草稿能恢复、图片却没了——2026-12-13 用户报的正是这个。
 *
 * 存储按会话分开：切回来还是自己那一份，换会话也不会把上一个会话目录下的文件发出去。
 */

type DraftStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">;

export const draftAttachmentsKey = (sessionId: string | null): string | null =>
  (sessionId ? `cyber-agents:draft-attachments:${sessionId}` : null);

const isStoredAttachment = (item: unknown): item is SessionAttachment => {
  const value = item as Partial<SessionAttachment> | null | undefined;
  return !!value && typeof value.id === "string" && typeof value.name === "string" && typeof value.mime === "string";
};

/** 读回附件草稿；一份坏掉的存储只能当「没有」，不能把输入框卡死。 */
export function readDraftAttachments(storage: DraftStorage | null, key: string | null): SessionAttachment[] {
  if (!storage || !key) return [];
  try {
    const parsed: unknown = JSON.parse(storage.getItem(key) ?? "[]");
    return Array.isArray(parsed) ? parsed.filter(isStoredAttachment) : [];
  } catch { return []; }
}

export function writeDraftAttachments(storage: DraftStorage | null, key: string | null, list: SessionAttachment[]): void {
  if (!storage || !key) return;
  // 写失败（隐私模式、配额）不影响发送：内存里那份还在，只是下次切回来恢复不了。
  try { if (list.length) storage.setItem(key, JSON.stringify(list)); else storage.removeItem(key); } catch { /* 见上 */ }
}
