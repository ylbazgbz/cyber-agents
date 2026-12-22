import { describe, expect, it } from "vitest";
import { previewTruncated } from "../ui/src/preview.js";

/**
 * 抽屉「只显示了前 512 KB」的判据。206 本身不等于截断：服务端把 Range 的 end 夹到文件末尾，
 * 完整显示的小文件也会回 206（见 preview.ts 注释与 2026-12-19 的 agent.md 截图）。
 */
describe("previewTruncated", () => {
  it("is false when the server answered 200 (no Range)", () => {
    expect(previewTruncated(200, null)).toBe(false);
  });

  it("is false when the 206 range already covers the whole file", () => {
    expect(previewTruncated(206, "bytes 0-3174/3174")).toBe(false);
  });

  it("is true when the 206 range stops before the end of the file", () => {
    expect(previewTruncated(206, `bytes 0-${512 * 1024 - 1}/${2 * 1024 * 1024}`)).toBe(true);
  });

  it("stays conservative when Content-Range is missing or malformed", () => {
    expect(previewTruncated(206, null)).toBe(true);
    expect(previewTruncated(206, "garbage")).toBe(true);
  });
});
