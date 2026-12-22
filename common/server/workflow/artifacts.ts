import path from "node:path";
import { kindDir } from "../../engine/session/attachments.js";

/**
 * Where a run's steps write their files. It is the session's deliverable directory — the same one
 * the platform already shows to the user as the Agent's output, so a structured record is
 * downloadable instead of pasted into chat. 用户上传的附件在旁边的 `uploads/`，两者不混。
 */
export function runArtifactDir(agentRoot: string, sessionId: string): string {
  return kindDir(agentRoot, sessionId, "out");
}

/**
 * The single file a step must write its structured output to.
 *
 * Derived from the unit id rather than chosen by the Agent, for two reasons: the Gate judge has to
 * find exactly THIS step's record (a free-form name would make it guess), and a retry overwrites
 * the same file instead of leaving a stale attempt behind.
 */
export function stepArtifactPath(agentRoot: string, sessionId: string, workflowId: string, unitId: string): string {
  return path.join(runArtifactDir(agentRoot, sessionId), `${workflowId}-${unitId}.yaml`);
}
