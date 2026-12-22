import { mkdtemp, mkdir, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { assetContract } from "../engine/session/injection.js";

/**
 * 「我的资产与活路」（2026-12-09）：把「工作区里有什么、怎么用、什么活走哪条路」固化在平台注入里，
 * 而不是散在各 Agent 的 `agent.md`——那是每个 Agent 自己会改写的地方，写完就漂。
 *
 * 守两件事：
 * 1. 工作目录必须是**绝对路径**（2026-12-07 实测：相对路径猜错不是报错，是静默写到别的树里）；
 * 2. 技能名是硬编码的契约，改名没同步这里就会静默失效——所以把名字钉进断言。
 */

async function fixture(withPool: boolean): Promise<{ agentRoot: string; poolRoot: string }> {
  const dataRoot = await mkdtemp(path.join(os.tmpdir(), "asset-block-"));
  const agentRoot = path.join(dataRoot, "agents", "demo");
  await mkdir(agentRoot, { recursive: true });
  const poolRoot = path.join(dataRoot, "shared-pool");
  if (withPool) {
    await mkdir(poolRoot, { recursive: true });
    await writeFile(path.join(poolRoot, "shared-pool.yaml"), "version: 1\n", "utf8");
  }
  return { agentRoot, poolRoot };
}

describe("assetContract", () => {
  it("工作目录给绝对路径，不是相对名", async () => {
    const { agentRoot } = await fixture(false);
    const text = await assetContract(agentRoot);
    expect(text).toContain(`- **工作目录** — \`${path.resolve(agentRoot)}\``);
  });

  it("技能名与技能入口都在（改名要同步这里，否则静默失效）", async () => {
    const { agentRoot } = await fixture(false);
    const text = await assetContract(agentRoot);
    for (const name of ["skill-ops", "llm-wiki-ops", "workflow-ops", "memory-ops", "job-ops", "dispatch-agent", "subagent"]) {
      expect(text).toContain(`\`${name}\``);
    }
    // 附件目录的语义也在这里说一次（workspaceContract 讲「写到哪一档」，这里讲「它是什么」）：
    // 用户传的在 uploads/，Agent 交付的在 deliverables/，两个目录分开。
    expect(text).toContain("uploads/");
    expect(text).toContain("deliverables/");
    // assetContract 与 workspaceContract 不得重复描述同一条收益：挂附件只在目录规则里讲。
    expect(text).not.toContain("自动挂到回答上");
  });

  it("有共享池时给池根绝对路径，并说明「改共用资产先复制到本地」", async () => {
    const { agentRoot, poolRoot } = await fixture(true);
    const text = await assetContract(agentRoot);
    expect(text).toContain(`- **shared-pool** — 共享池 \`${poolRoot}\``);
    expect(text).toContain("改共用资产先复制到本地");
  });

  it("没有池（半残目录或测试工作区）就不报这一行：不制造幻觉路径", async () => {
    const { agentRoot } = await fixture(false);
    const text = await assetContract(agentRoot);
    expect(text).not.toContain("**shared-pool**");
  });
});
