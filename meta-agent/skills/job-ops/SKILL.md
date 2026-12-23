---
name: job-ops
version: 1.0.0
category: ops
level: L1
description: Look up everything about a background job — status, exit code, log, artifacts. One list merges definition + runtime state into JSON (including logPath), then tail that log; don't guess paths, don't read source, don't spin waiting. Use this Skill when the user asks "what happened to that background job / how far along is it / where's the log", or when you wake up to report a background result, or suspect a job is stuck.
inputs:
  - agent (which Agent's jobs to look up; default = all)
  - session_id (optional, use jq to filter when you only care about this session)
  - job_id (optional, for a single entry, a unique prefix is enough)
outputs:
  - per job: id / title / phase / exitCode / logPath / reason / detail
  - the tail of the log and the artifact path
dependencies:
  - the platform is running (address from `CYBER_AGENTS_API_BASE`; when unset read `<data-root>/runtime/listen.json` — the desktop build picks a random port, don't guess 12077)
next_skills:
  - project-ops
  - project-troubleshoot
---

# Skill: Job Operations (getting background job information)

## 0. In One Sentence

**One `list` gets everything (definition + runtime state + logPath), then `tail` that logPath. Done.**
Don't guess paths, don't say "it should still be running" from memory, don't `sleep` waiting for it.

## 1. Three Datasets, One Entry Point

| Data | Location (relative to the **platform root**) | Written by |
|---|---|---|
| Definition | `runtime/jobs.json` | written at registration (`job.js add` / `POST /api/jobs`) |
| Runtime state | `runtime/job-state.json` | written by JobWaiter: phase / pid / startedAt / exitCode / logPath / reason / detail / attempts |
| Log | `runtime/jobs/<id>.log` | stdout + stderr of the managed process, appended |

`list` merges the first two by id into one JSON — **that is the only entry point worth remembering**.

**How the platform root is computed** (tried and burned, don't guess): `CYBER_AGENTS_HOME` → otherwise, if that directory has a `tsconfig.json` (a source checkout) use the checkout root → otherwise the platform data directory (Linux `~/.local/share/cyber-agents`).
**The platform root ≠ the Agent workspace**: the workspace is `<platform-root>/agents/<name>`, two levels down. In dev mode (source checkout) the data root is the checkout itself, so `runtime/` sits under the checkout root.

## 2. Four Paths (equivalent; pick whatever you have at hand)

**① Full list (recommended, `--agent` optional)**

```sh
node "<platform-root>/dist/common/server/cli/job.js" list --agent <agent-name> \
  | jq '.[] | {id, title, phase, exitCode, logPath}'
```

**② This session only**: the CLI has no `--session`, filter with jq (don't open a new tool for it):

```sh
node "<platform-root>/dist/common/server/cli/job.js" list --agent <agent-name> \
  | jq --arg s "<sessionId>" '.[] | select(.sessionId == $s)'
```

**③ HTTP** (the platform is running; this is what the desktop UI uses, no node needed):

```sh
curl -s "$CYBER_AGENTS_API_BASE/api/jobs?agent=<url-encoded agent name>"   # list (definition + state merged)
curl -s "$CYBER_AGENTS_API_BASE/api/jobs/<id>"                            # single entry (with state)
```

**④ Intermediate results = the log**: the field already gives you an absolute path, don't stitch one yourself:

```sh
tail -n 50 "<logPath from the list result>"
```

## 3. phase → Next Action

| phase | Meaning | What you do |
|---|---|---|
| `pending` / `running` / `firing` | not finished yet (`firing` = the session is being woken up) | Don't conclude anything. Either wait for the platform to wake you, or tell the user "still running" |
| `fired` | finished, the real exit code is in `exitCode` | Read the log → report from exitCode + the log's conclusion |
| `failed` | the wait condition was never met / the process got lost (see `reason`, `detail`) | Say where it is stuck + the next step; if a rerun is needed, **register a new job**, don't wait in place |
| `cancelled` | cancelled | One sentence to account for it; don't rerun |

**exitCode=0 is only the command's exit code**, not proof the artifact is right: look at the artifact / test conclusion when that is what matters; don't let the exit code stand in for the conclusion.

## 4. Hard Constraints

- **The id is an internal credential**: don't write it in the reply, don't read it out to the user (the UI shows "N background jobs" by itself).
- **Register before promising for cross-turn work**: run `job.js add` first (see the background job contract injected each turn), then say "I'll report back when it finishes".
- **The call-back turn reports the conclusion only**: read the log, state the conclusion; don't rerun the job, don't start a new one on the side.
- **Suspect it is stuck**: check the tail of `<id>.log` + whether the process is still alive (`kill -0 <pid>`, the pid is in the state), then consider `cancel`; don't loop on `list`.
- **Anything that finishes in a few seconds does not need a job**; for periodic work use `schedule-ops` (the Scheduler owns "when to start", a Job only owns "when it ends and whom to wake").

## 5. Anti-Examples

- ✗ Guessing `<platform-root>/runtime/jobs/<id>.log` from the id → wrong as soon as the platform root differs (installed vs source checkout); **use the logPath the list gave you**.
- ✗ Reading `job-state.json` with `jq` and stitching the root yourself → it reads, but you lose `title`/`command` from the definition, and a wrongly stitched root is a high-frequency incident.
- ✗ "Let me check the progress" followed by `sleep 30` / `timeout 120` → the platform wakes you; if waiting is needed, tell the user it is running.
- ✗ On waking up, treating "it has ended" as "it should have ended" → phase is the only criterion; while `pending` the log may not exist yet.

## 6. Acceptance

- [ ] got `id / title / phase / exitCode / logPath` (one command, no path stitching)
- [ ] the conclusion has log or artifact evidence, not "it should have succeeded"
- [ ] the reply contains no job id and no blow-by-blow log of the process
