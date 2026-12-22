import { mkdirSync, writeFileSync, mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { clampText, completeLineEnd, projectTranscript, resolveTranscriptFile, tailJobFile } from "../engine/job/tail.js";

/**
 * 活日志的两条核心规则：
 * 1. 只交「新增的那一段」，半行不算读过（否则下一回从中间切开，前半行就丢了）；
 * 2. 子会话 jsonl 要投影成人话——原样给界面等于没给（一行一个 JSON）。
 */

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) {
    try { rmSync(dir, { recursive: true, force: true }); } catch { /* best-effort */ }
  }
});

function tmp(): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), "job-tail-"));
  dirs.push(dir);
  return dir;
}

/** 一份 pi 形状的会话行：`type: "message"`，正文在 `message` 里。 */
function message(role: string, payload: Record<string, unknown>): string {
  return JSON.stringify({ type: "message", id: `${role}-${Math.random().toString(36).slice(2, 8)}`, timestamp: "2026-12-03T00:00:00Z", message: { role, ...payload } });
}

const jsonl = (...lines: string[]): string => `${lines.join("\n")}\n`;

/** 游标是 `off:<字节>:<指纹>`，断言只看字节那一段。 */
const offsetOf = (cursor: string): number => Number(/^off:(\d+)/.exec(cursor)?.[1] ?? -1);

describe("completeLineEnd", () => {
  it("只在换行之后算读完（半行留给下次）", () => {
    expect(completeLineEnd("")).toBe(0);
    expect(completeLineEnd("abc")).toBe(0);
    expect(completeLineEnd("abc\ndef")).toBe(4);
    expect(completeLineEnd("abc\n")).toBe(4);
  });
});

describe("clampText", () => {
  it("短的照原样，长的保留头尾并标出省略了多少", () => {
    expect(clampText("hi", 10)).toBe("hi");
    const long = "a".repeat(100);
    const clamped = clampText(long, 40);
    expect(clamped).toContain("省略");
    expect(clamped.length).toBeLessThan(long.length);
  });

  it("头尾加起来就是 limit，不多扣 20 字", () => {
    const clamped = clampText("a".repeat(200), 100);
    const [head, middle, tail] = clamped.split("\n");
    expect(middle).toContain("省略");
    expect(head!.length + tail!.length).toBe(100);
  });

  it("按 emoji 边界对齐时头尾合计只少 ≤1 个单元（不切出乱码，也不悄悄扣 20 字）", () => {
    const clamped = clampText("🚀".repeat(200), 41);
    const [head, , tail] = clamped.split("\n");
    expect(head!.length + tail!.length).toBeGreaterThanOrEqual(40);
    expect(head!.length + tail!.length).toBeLessThanOrEqual(41);
  });

  it("不在 emoji 中间切（不留乱码）", () => {
    const clamped = clampText(`${"🚀".repeat(200)}`, 41);
    expect(clamped).not.toMatch(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/);
    expect(clamped).not.toMatch(/(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/);
  });
});

describe("projectTranscript", () => {
  it("把一条 message 里的思考 / 正文 / 工具调用拆成三条，顺序不变", () => {
    const chunks = projectTranscript(jsonl(
      message("user", { content: [{ type: "text", text: "去数文件" }] }),
      message("assistant", {
        content: [
          { type: "thinking", thinking: "先看看目录" },
          { type: "text", text: "我去数一下" },
          { type: "toolCall", id: "c1", name: "bash", arguments: { command: "ls | wc -l" } },
        ],
      }),
      message("toolResult", { toolCallId: "c1", toolName: "bash", content: [{ type: "text", text: "42" }], isError: false }),
      message("assistant", { content: [{ type: "text", text: "status: ok" }] }),
    ));
    expect(chunks.map((chunk) => chunk.t)).toEqual(["say", "think", "say", "tool", "say"]);
    expect(chunks[1]!.text).toBe("先看看目录");
    expect(chunks[3]).toMatchObject({ tool: "bash", text: "ls | wc -l" });
  });

  it("成功的工具结果不单独占一条（跟着工具调用看就够了），失败的单独标出来", () => {
    const ok = projectTranscript(jsonl(
      message("assistant", { content: [{ type: "toolCall", id: "c1", name: "read", arguments: { path: "a.ts" } }] }),
      message("toolResult", { toolCallId: "c1", toolName: "read", content: [{ type: "text", text: "文件内容" }], isError: false }),
    ));
    expect(ok.filter((chunk) => chunk.t === "tool")).toHaveLength(1);

    const bad = projectTranscript(jsonl(
      message("assistant", { content: [{ type: "toolCall", id: "c2", name: "bash", arguments: { command: "false" } }] }),
      message("toolResult", { toolCallId: "c2", toolName: "bash", content: [{ type: "text", text: "exit 1" }], isError: true }),
    ));
    const tools = bad.filter((chunk) => chunk.t === "tool");
    expect(tools).toHaveLength(2);
    expect(tools[1]).toMatchObject({ error: true, text: "exit 1" });
    expect(tools[1]!.tool).toContain("失败");
  });

  it("跳过坏行与非 message 条目，不整份失败", () => {
    const chunks = projectTranscript([
      '{"type":"session","id":"x"}',
      "not json at all",
      message("assistant", { content: [{ type: "text", text: "还在" }] }),
    ].join("\n"));
    expect(chunks).toHaveLength(1);
    expect(chunks[0]!.text).toBe("还在");
  });

  it("空输入给空数组，不抛", () => {
    expect(projectTranscript("")).toEqual([]);
  });
});

describe("tailJobFile · log", () => {
  it("只读新增的行，末尾半行不算读过（下次能接上）", async () => {
    const dir = tmp();
    const file = path.join(dir, "a.log");
    writeFileSync(file, "one\ntwo\n", "utf8");
    const first = await tailJobFile(file, "log", undefined);
    expect(first.chunks.map((chunk) => chunk.text)).toEqual(["one", "two"]);
    expect(offsetOf(first.cursor)).toBe(8);

    // 追加一整行 + 半行：只交出整行那一条。
    writeFileSync(file, "one\ntwo\nthree\nhal", "utf8");
    const second = await tailJobFile(file, "log", first.cursor);
    expect(second.chunks.map((chunk) => chunk.text)).toEqual(["three"]);
    expect(offsetOf(second.cursor)).toBe(14);

    // 半行写完了：这一回它才出现。
    writeFileSync(file, "one\ntwo\nthree\nhalf\n", "utf8");
    const third = await tailJobFile(file, "log", second.cursor);
    expect(third.chunks.map((chunk) => chunk.text)).toEqual(["half"]);
  });

  it("没有新内容时给空数组，光标不动", async () => {
    const dir = tmp();
    const file = path.join(dir, "b.log");
    writeFileSync(file, "same\n", "utf8");
    const first = await tailJobFile(file, "log", undefined);
    const second = await tailJobFile(file, "log", first.cursor);
    expect(second.chunks).toEqual([]);
    expect(second.cursor).toBe(first.cursor);
    expect(second.reset).toBe(false);
  });

  it("文件被整份重写（变短）→ reset，让界面清屏重放", async () => {
    const dir = tmp();
    const file = path.join(dir, "c.log");
    writeFileSync(file, "一行很长的旧内容\n还有一行\n", "utf8");
    const first = await tailJobFile(file, "log", undefined);
    expect(offsetOf(first.cursor)).toBe(Buffer.byteLength("一行很长的旧内容\n还有一行\n"));

    // 收尾时 rewrite 成「表头 + 最终正文」：比之前短。
    writeFileSync(file, "# 头\nok\n", "utf8");
    const after = await tailJobFile(file, "log", first.cursor);
    expect(after.reset).toBe(true);
    expect(offsetOf(after.cursor)).toBe(0);
    // 下一轮从 0 读，能把重写后的内容完整重放出来。
    const replay = await tailJobFile(file, "log", after.cursor);
    expect(replay.chunks.map((chunk) => chunk.text)).toEqual(["# 头", "ok"]);
  });

  it("重写成更长的新内容也 reset（只看 size 看不出来，靠指纹）", async () => {
    // 压测 F3b：转后台的命令每 200ms 把日志整份重写成「表头 + 最新快照」，新内容**不一定更短**。
    const dir = tmp();
    const file = path.join(dir, "d.log");
    writeFileSync(file, "半", "utf8"); // 末尾半行，光标停在 0
    const first = await tailJobFile(file, "log", undefined);
    expect(first.chunks).toEqual([]);
    expect(offsetOf(first.cursor)).toBe(0);

    // 整份换成更长的、开头完全不同的内容。
    writeFileSync(file, "# 命令已转到后台\n42 个文件\n没有报错\n", "utf8");
    const after = await tailJobFile(file, "log", first.cursor);
    expect(after.reset).toBe(true);
    const replay = await tailJobFile(file, "log", after.cursor);
    expect(replay.chunks.map((chunk) => chunk.text)).toEqual(["# 命令已转到后台", "42 个文件", "没有报错"]);
  });

  it("一屏装不下时从头部开始给，游标停在实际交出的那一行（不静默丢行）", async () => {
    // 压测 F1：以前 `.slice(-maxChunks)` 从头部丢行，游标却记到窗口末尾。
    const dir = tmp();
    const file = path.join(dir, "e.log");
    const all = Array.from({ length: 1000 }, (_, index) => `l${index}`);
    writeFileSync(file, `${all.join("\n")}\n`, "utf8");

    const first = await tailJobFile(file, "log", undefined, 400);
    expect(first.chunks[0]!.text).toBe("l0");
    expect(first.chunks).toHaveLength(400);
    expect(first.hasMore).toBe(true);

    // 接着读，一直读到尾：拼起来必须是完整的 1000 行，一行不差。
    const seen = first.chunks.map((chunk) => chunk.text);
    let cursor = first.cursor;
    for (let round = 0; round < 10; round += 1) {
      const next = await tailJobFile(file, "log", cursor, 400);
      seen.push(...next.chunks.map((chunk) => chunk.text));
      cursor = next.cursor;
      if (!next.hasMore) break;
    }
    expect(seen).toEqual(all);
  });

  it("单行超过读上限时分成几段读完，后面的行照样读得到（不在同一位置空转）", async () => {
    const dir = tmp();
    const file = path.join(dir, "f.log");
    // 5MB 的单行 + 一行正常内容：以前光标会直接跳到文件末尾，最后那行永远看不到。
    writeFileSync(file, `${"x".repeat(5 * 1024 * 1024)}\n最后一行\n`, "utf8");

    const seen: string[] = [];
    let cursor = "";
    for (let round = 0; round < 10; round += 1) {
      const page = await tailJobFile(file, "log", cursor);
      seen.push(...page.chunks.map((chunk) => chunk.text));
      cursor = page.cursor;
      if (!page.hasMore && page.chunks.length === 0) break;
    }
    // 每条都还在上限内，且最后一行确实拿到了。
    expect(Math.max(...seen.slice(0, -1).map((text) => text.length))).toBeLessThan(5000);
    expect(seen.at(-1)).toBe("最后一行");
  });
});

describe("tailJobFile · transcript", () => {
  it("按行增量：第二次只给新增的条目", async () => {
    const dir = tmp();
    const file = path.join(dir, "s.jsonl");
    writeFileSync(file, jsonl(message("user", { content: [{ type: "text", text: "第一件事" }] })), "utf8");
    const first = await tailJobFile(file, "transcript", undefined);
    expect(first.chunks.map((chunk) => chunk.text)).toEqual(["第一件事"]);

    writeFileSync(file, jsonl(
      message("user", { content: [{ type: "text", text: "第一件事" }] }),
      message("assistant", { content: [{ type: "text", text: "干完了" }] }),
    ), "utf8");
    const second = await tailJobFile(file, "transcript", first.cursor);
    expect(second.chunks.map((chunk) => chunk.text)).toEqual(["干完了"]);
  });

  it("末行还没写完（半截 JSON）不算读过", async () => {
    const dir = tmp();
    const file = path.join(dir, "t.jsonl");
    const complete = jsonl(message("assistant", { content: [{ type: "text", text: "完整的" }] }));
    writeFileSync(file, `${complete}{"type":"message","message":{"role":"assis`, "utf8");
    const first = await tailJobFile(file, "transcript", undefined);
    expect(first.chunks.map((chunk) => chunk.text)).toEqual(["完整的"]);

    writeFileSync(file, `${complete}{"type":"message","id":"x","message":{"role":"assistant","content":[{"type":"text","text":"补完的"}]}}\n`, "utf8");
    const second = await tailJobFile(file, "transcript", first.cursor);
    expect(second.chunks.map((chunk) => chunk.text)).toEqual(["补完的"]);
  });

  it("文件被换成别的内容（变短）→ reset", async () => {
    const dir = tmp();
    const file = path.join(dir, "u.jsonl");
    writeFileSync(file, jsonl(
      message("assistant", { content: [{ type: "text", text: "a" }] }),
      message("assistant", { content: [{ type: "text", text: "b" }] }),
    ), "utf8");
    const first = await tailJobFile(file, "transcript", undefined);
    expect(first.chunks.map((chunk) => chunk.text)).toEqual(["a", "b"]);

    writeFileSync(file, jsonl(message("assistant", { content: [{ type: "text", text: "重来" }] })), "utf8");
    const after = await tailJobFile(file, "transcript", first.cursor);
    expect(after.reset).toBe(true);
    expect(offsetOf(after.cursor)).toBe(0);
  });

  it("超过 32MB 的会话也能继续读到尾部（以前行号算不准会永久丢）", async () => {
    // 压测 F2：以前只读前 32MB 数行号，游标停在偏小的行号上，后面的内容永不出现。
    const dir = tmp();
    const file = path.join(dir, "big.jsonl");
    const filler = JSON.stringify({ type: "filler", pad: "x".repeat(1024 * 1024) });
    const lines: string[] = [];
    for (let index = 0; index < 33; index += 1) lines.push(filler);
    lines.push(message("assistant", { content: [{ type: "text", text: "最后一句话" }] }));
    writeFileSync(file, `${lines.join("\n")}\n`, "utf8");

    const seen: string[] = [];
    let cursor = "";
    for (let round = 0; round < 40; round += 1) {
      const page = await tailJobFile(file, "transcript", cursor);
      seen.push(...page.chunks.map((chunk) => chunk.text));
      cursor = page.cursor;
      if (!page.hasMore && page.chunks.length === 0) break;
    }
    expect(seen).toContain("最后一句话");
  });
});

describe("resolveTranscriptFile", () => {
  it("登记的 file 优先，且只认 .jsonl", async () => {
    const dir = tmp();
    mkdirSync(dir, { recursive: true });
    writeFileSync(path.join(dir, "a.jsonl"), "", "utf8");
    expect(await resolveTranscriptFile(dir, path.join(dir, "a.jsonl"))).toBe(path.join(dir, "a.jsonl"));
    expect(await resolveTranscriptFile(dir, path.join(dir, "notes.txt"))).toBeUndefined();
  });

  it("登记的 file 跑到 dir 之外就拒绝（后缀对也不认）", async () => {
    const dir = tmp();
    const outside = tmp();
    writeFileSync(path.join(outside, "secret.jsonl"), "", "utf8");
    expect(await resolveTranscriptFile(dir, path.join(outside, "secret.jsonl"))).toBeUndefined();
    expect(await resolveTranscriptFile(dir, path.join(dir, "..", path.basename(outside), "secret.jsonl"))).toBeUndefined();
  });

  it("还不知道 file 时扫目录取最新那份", async () => {
    const dir = tmp();
    writeFileSync(path.join(dir, "2026-01-01_old.jsonl"), "", "utf8");
    writeFileSync(path.join(dir, "2026-12-03_new.jsonl"), "", "utf8");
    writeFileSync(path.join(dir, "ignore.txt"), "", "utf8");
    expect(await resolveTranscriptFile(dir)).toBe(path.join(dir, "2026-12-03_new.jsonl"));
  });

  it("目录不存在 / 里面没有 jsonl → undefined（界面继续轮询，不报错）", async () => {
    expect(await resolveTranscriptFile(path.join(tmp(), "nope"))).toBeUndefined();
    expect(await resolveTranscriptFile(tmp())).toBeUndefined();
  });
});
