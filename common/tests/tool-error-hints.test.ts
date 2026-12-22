import { describe, expect, it } from "vitest";

import { bashMissingPathHint, editFailureHint, lineSimilarity, missingPathFromBashOutput, nearestLine, readEnoentHint } from "../engine/runtime/tool-error-hints.js";

const fileText = [
  "export function add(a: number, b: number) {",
  "  return a + b;",
  "}",
  "",
  "const config = { name: \"proto\", retries: 3 };",
].join("\n");

describe("lineSimilarity / nearestLine", () => {
  it("空白与引号差别不大时仍能找到最接近的行", () => {
    expect(lineSimilarity("  return a + b;", "return a + b;")).toBe(1);
    expect(lineSimilarity('const config = { name: "proto", retries: 3 };', "const config = { name: 'proto', retries: 3 };")).toBeGreaterThan(0.8);
  });

  it("返回 1-based 行号与原文；找不到相近行返回 undefined", () => {
    expect(nearestLine(fileText, "return a + b;")).toEqual({ line: 2, text: "  return a + b;", score: 1 });
    expect(nearestLine(fileText, "const config = { name: 'proto', retries: 3 };")?.line).toBe(5);
    expect(nearestLine(fileText, "zzzzzzzz qqqqqqqq")).toBeUndefined();
  });
});

describe("editFailureHint", () => {
  const readFile = (absolutePath: string) => (absolutePath.endsWith("src/util.ts") ? fileText : undefined);

  it("oldText 不匹配 → 指出最相近的一行与行号", () => {
    const input = { path: "src/util.ts", edits: [{ oldText: "return a - b;", newText: "return a - b;" }] };
    const output = "Could not find edits[0] in src/util.ts. The oldText must match exactly including all whitespace and newlines.";
    const hint = editFailureHint(input, output, readFile, "/tmp/ws");
    expect(hint).toContain("第 2 行");
    expect(hint).toContain("return a + b;");
    expect(hint).toContain("read");
  });

  it("单一 edit 的 exact text 报错也认", () => {
    const input = { path: "src/util.ts", oldText: "const config = { name: 'proto', retries: 3 };", newText: "x" };
    const output = "Could not find the exact text in src/util.ts. The old text must match exactly including all whitespace and newlines.";
    expect(editFailureHint(input, output, readFile, "/tmp/ws")).toContain("第 5 行");
  });

  it("重复出现 → 列出命中行号并提示多带上下文", () => {
    const input = { path: "src/util.ts", edits: [{ oldText: "return a + b;", newText: "x" }] };
    const output = "Found 2 occurrences of edits[0] in src/util.ts. Each oldText must be unique. Please provide more context to make it unique.";
    const hint = editFailureHint(input, output, readFile, "/tmp/ws");
    expect(hint).toContain("出现 2 次");
    expect(hint).toContain("第 2 行");
  });

  it("重叠 / 无变化 → 固定提示", () => {
    const input = { path: "src/util.ts", edits: [{ oldText: "a", newText: "b" }] };
    expect(editFailureHint(input, "edits[0] and edits[1] overlap in src/util.ts. Merge them into one edit or target disjoint regions.", readFile)).toContain("重叠");
    expect(editFailureHint(input, "No changes made to src/util.ts. The replacement produced identical content. This might indicate an issue with special characters or the text not existing as expected.", readFile)).toContain("相同");
  });

  it("文件读不到 / 非已知错误 → 不造提示", () => {
    const input = { path: "missing.ts", edits: [{ oldText: "x", newText: "y" }] };
    expect(editFailureHint(input, "Could not find edits[0] in missing.ts.", readFile)).toBeUndefined();
    expect(editFailureHint({ edits: [] }, "Could not find", readFile)).toBeUndefined();
    expect(editFailureHint({ path: "src/util.ts", edits: [] }, "别的错误", readFile)).toBeUndefined();
  });
});

describe("readEnoentHint", () => {
  it("列出父目录条目，近似名排前面", () => {
    const output = "ENOENT: no such file or directory, access '/tmp/ws/artifacts/report-2026.md'";
    const hint = readEnoentHint(output, () => ["report-2026.md.bak", "notes.md", "shots/", "report.md"]);
    expect(hint).toContain("/tmp/ws/artifacts 下现有（4 项）");
    expect(hint).toContain("report.md");
  });

  it("父目录也不存在 / 空目录 / 非 ENOENT → 各自的话", () => {
    expect(readEnoentHint("ENOENT: no such file or directory, access '/tmp/ws/nope/a.md'", () => undefined)).toContain("父目录也不存在");
    expect(readEnoentHint("ENOENT: no such file or directory, access '/tmp/ws/empty/a.md'", () => [])).toContain("空目录");
    expect(readEnoentHint("EACCES: permission denied", () => [])).toBeUndefined();
  });
});

describe("missingPathFromBashOutput / bashMissingPathHint", () => {
  it("从常见 shell 报错里抽出不存在的路径", () => {
    expect(missingPathFromBashOutput("ls: cannot access 'none.md': No such file or directory")).toBe("none.md");
    expect(missingPathFromBashOutput("Traceback\nFileNotFoundError: [Errno 2] No such file or directory: 'runtime/schedules.json'")).toBe("runtime/schedules.json");
    expect(missingPathFromBashOutput("grep: /tmp/polish_prompt.txt: 没有那个文件或目录")).toBe("/tmp/polish_prompt.txt");
    expect(missingPathFromBashOutput("/bin/bash: 第 1 行： cd: /x/y: 没有那个文件或目录")).toBe("/x/y");
    expect(missingPathFromBashOutput("Command exited with code 1")).toBeUndefined();
  });

  it("按 cd 前缀解析相对路径，并给出父目录现有条目", () => {
    const hint = bashMissingPathHint(
      "cd /ws/artifacts && ls none.md",
      "ls: cannot access 'none.md': No such file or directory",
      "/ws",
      (dir) => (dir === "/ws/artifacts" ? ["note.md", "none.md.bak", "img/"] : undefined),
    );
    expect(hint).toContain("/ws/artifacts 下现有（3 项）");
    expect(hint).toContain("none.md.bak");
    const parentMissing = bashMissingPathHint("python3 x.py", "FileNotFoundError: [Errno 2] No such file or directory: 'runtime/schedules.json'", "/ws", () => undefined);
    expect(parentMissing).toContain("父目录也不存在：/ws/runtime");
  });
});
