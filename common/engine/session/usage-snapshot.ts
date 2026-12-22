import { readFile } from "node:fs/promises";
import path from "node:path";
import { writeFileAtomic } from "../agent/atomic-write.js";
import type { SessionUsage } from "./types.js";

/**
 * 读数快照（`<id>.usage.json`）：最后一次算出来的上下文 / 速率落一份盘。
 *
 * 为什么要有它：读数来自运行时的内存句柄，平台重启、或会话的运行时句柄已经不在了（空闲重开、
 * 换了运行时）就再也读不到——界面下方那行读数时有时无。用户要求「一直显示」，所以每轮收尾把
 * 最后一刻的读数存下来，句柄不在时补上。
 *
 * 与会话快照同目录、同样是旁路文件（主干带点，`isSessionFile` 不会把它当会话）。
 */
export function usageSnapshotPath(agentRoot: string, sessionId: string): string {
  return path.join(agentRoot, "sessions", `${sessionId}.usage.json`);
}

/** 读快照；没有、坏了都返回 `undefined`（读数缺失不是错误）。`running` 一律按空闲。 */
export async function readUsageSnapshot(agentRoot: string, sessionId: string): Promise<SessionUsage | undefined> {
  try {
    const raw = await readFile(usageSnapshotPath(agentRoot, sessionId), "utf8");
    const usage = (JSON.parse(raw) as { usage?: SessionUsage } | null)?.usage;
    if (!usage || typeof usage !== "object") return undefined;
    return { ...usage, running: false, ...(usage.speed ? { speed: { ...usage.speed, live: false } } : {}) };
  } catch { return undefined; }
}

/** 写快照（临时文件 + rename，读者永远看到完整 JSON）。落盘前把「此刻」的 `running`/`live` 落成静态值。 */
export async function writeUsageSnapshot(agentRoot: string, sessionId: string, usage: SessionUsage): Promise<void> {
  const stored: SessionUsage = { ...usage, running: false, ...(usage.speed ? { speed: { ...usage.speed, live: false } } : {}) };
  await writeFileAtomic(usageSnapshotPath(agentRoot, sessionId), `${JSON.stringify({ savedAt: new Date().toISOString(), usage: stored }, null, 2)}\n`);
}
