import { describe, expect, it } from "vitest";
import { draftAttachmentsKey, readDraftAttachments, writeDraftAttachments } from "./src/composer-draft";
import type { SessionAttachment } from "./src/types";

/** sessionStorage 的最小替身：只要 get/set/remove 三件事。 */
const memoryStorage = () => {
  const map = new Map<string, string>();
  return {
    map,
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => { map.set(key, value); },
    removeItem: (key: string) => { map.delete(key); },
  };
};

const image: SessionAttachment = { id: "image.png", name: "image.png", mime: "image/png", size: 7012, direction: "in" };
const file: SessionAttachment = { id: "notes.txt", name: "notes.txt", mime: "text/plain", size: 12, direction: "in" };

describe("composer draft attachments", () => {
  it("keeps the attachments of a switched-away session so they come back with it", () => {
    const storage = memoryStorage();
    const key = draftAttachmentsKey("s1");
    writeDraftAttachments(storage, key, [image, file]);
    // A fresh component mount (switch page / agent and back) reads the same list.
    expect(readDraftAttachments(storage, key)).toEqual([image, file]);
  });

  it("scopes drafts by session id", () => {
    const storage = memoryStorage();
    writeDraftAttachments(storage, draftAttachmentsKey("s1"), [image]);
    expect(readDraftAttachments(storage, draftAttachmentsKey("s2"))).toEqual([]);
    expect(draftAttachmentsKey(null)).toBeNull();
  });

  it("drops entries a previous version could not have validated", () => {
    const storage = memoryStorage();
    const key = draftAttachmentsKey("s1")!;
    storage.setItem(key, JSON.stringify([image, { id: "x" }, null, "junk", { ...image, name: 7 }]));
    expect(readDraftAttachments(storage, key)).toEqual([image]);
  });

  it("treats an unreadable draft as empty instead of breaking the composer", () => {
    const storage = memoryStorage();
    const key = draftAttachmentsKey("s1")!;
    for (const payload of ["{not json", "{\"id\":\"image.png\"}", "42"]) {
      storage.setItem(key, payload);
      expect(readDraftAttachments(storage, key)).toEqual([]);
    }
  });

  it("clears the draft once the attachments are sent or removed", () => {
    const storage = memoryStorage();
    const key = draftAttachmentsKey("s1");
    writeDraftAttachments(storage, key, [image]);
    writeDraftAttachments(storage, key, []);
    expect(storage.map.has(key!)).toBe(false);
  });
});
