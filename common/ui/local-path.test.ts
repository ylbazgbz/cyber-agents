import { describe, expect, it } from "vitest";
import { mkdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileUriToPath, pathCandidates, resolveExisting } from "../server/local-path";

/**
 * 「路径在、一点却说文件不存在」——服务端路径解析的判定点。
 *
 * 用户 2026-12-06 报的 bug：「只要 Chat 里面输出的文件让看的话，路径只要是在机器上存在的，
 * 都必须要能看到。不要搞那种输出了路径链接，但是一点确实文件不存在了的东西。」
 *
 * 四类当初都会失败、现在必须成立的形态（每一条都对应一种 Agent 真实写出来的路径）：
 * 1. `artifacts/x.png` —— 相对 Agent 工作区（最常见，以前直接 `path must be absolute` 400）
 * 2. `/tmp/x.ts:12`   —— 编辑器行号后缀（以前 stat 一个带冒号的名字，必 404）
 * 3. `file:///abs/x`  —— 协议没剥（服务端以前要求裸路径）
 * 4. `100%.png`       —— 字面百分号（前端 decodeURIComponent 会抛，解码失败后要能落到字面名）
 */
const tmp = path.join(os.tmpdir(), `local-path-test-${process.pid}`);

async function seed(): Promise<{ root: string }> {
  const root = path.join(tmp, "agent");
  await mkdir(path.join(root, "artifacts"), { recursive: true });
  await writeFile(path.join(root, "artifacts", "图 片.png"), "png");
  await writeFile(path.join(root, "a.ts"), "code");
  await writeFile(path.join(root, "100%.png"), "pct");
  return { root };
}

describe("本机路径解析：存在的文件就一定解析得到", () => {
  it("相对路径按 Agent 工作区解析（含中文与空格）", async () => {
    const { root } = await seed();
    try {
      const hit = await resolveExisting("artifacts/图 片.png", { agentRoot: root });
      expect(hit).toBe(path.join(root, "artifacts", "图 片.png"));
    } finally {
      await rm(tmp, { recursive: true, force: true });
    }
  });

  it("行号后缀 / file:// 协议都能落到真实文件", async () => {
    const { root } = await seed();
    try {
      expect(await resolveExisting(path.join(root, "a.ts") + ":12", {})).toBe(path.join(root, "a.ts"));
      expect(await resolveExisting(`file://${path.join(root, "a.ts")}`, {})).toBe(path.join(root, "a.ts"));
    } finally {
      await rm(tmp, { recursive: true, force: true });
    }
  });

  it("字面百分号：file:// 里写成 100%25.png 也能命中磁盘上的 100%.png", async () => {
    const { root } = await seed();
    try {
      expect(await resolveExisting(`file://${path.join(root, "100%25.png")}`, {})).toBe(path.join(root, "100%.png"));
    } finally {
      await rm(tmp, { recursive: true, force: true });
    }
  });

  it("真的不在：404 并说清试过哪些路径（不吞成一个无信息的 not found）", async () => {
    const { root } = await seed();
    try {
      const error = await resolveExisting("缺失/x.png", { agentRoot: root }).catch((reason) => reason);
      expect(error.status).toBe(404);
      expect(error.tried).toEqual([path.join(root, "缺失/x.png")]);
    } finally {
      await rm(tmp, { recursive: true, force: true });
    }
  });
});

describe("候选顺序：先剥行号、再按绝对/工作区/agents 根", () => {
  it("不存在的行号形态排在后面，避免把真文件名当成行号剥掉", () => {
    expect(pathCandidates("/tmp/x.png:12")).toEqual(["/tmp/x.png", "/tmp/x.png:12"]);
    // 文件名里真有冒号数字且存在时，第一候选就是它自己（剥不出来也无所谓）
    expect(pathCandidates("/tmp/100%.png")).toEqual(["/tmp/100%.png"]);
  });

  it("相对路径同时给出工作区与 agents 根两个基准", () => {
    expect(pathCandidates("artifacts/a.png", { agentRoot: "/d/agents/A", agentsRoot: "/d/agents" }))
      .toEqual(["/d/agents/A/artifacts/a.png", "/d/agents/artifacts/a.png"]);
  });

  it("浏览器语义的 /artifacts/x.png 也回落到工作区", () => {
    expect(pathCandidates("/artifacts/x.png", { agentRoot: "/d/agents/A" }))
      .toContain("/d/agents/A/artifacts/x.png");
  });

  it("fileUriToPath：非 file: 原样，file:/// 剥协议", () => {
    expect(fileUriToPath("/tmp/a.png")).toBe("/tmp/a.png");
    expect(fileUriToPath("file:///tmp/a.png")).toBe("/tmp/a.png");
  });
});
