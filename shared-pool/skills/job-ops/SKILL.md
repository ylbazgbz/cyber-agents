---
name: job-ops
version: 1.2.0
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
| Log | `runtime/jobs/<id>.log` | stdout + stderr of the managed process, appended; **while the job is running, going over the cap (2MB) truncates it in place**, keeping only the tail and one marker line at the top |

All three datasets have a lifetime: once a job in a terminal state (`fired`/`failed`/`cancelled`) passes the retention period (default 7 days, tunable with `CYBER_AGENTS_JOB_RETENTION_DAYS`, 0 = off), its definition/state/log are cleaned up automatically; removing a job (`job.js remove` / `DELETE /api/jobs/<id>`) deletes the log along with it. So when "the record vanished out of nowhere", check the expiry sweep first — it is not a lost job.

`list` merges the first two by id into one JSON — **that is the only entry point worth remembering**.

**Always copy the `…Local` time fields**: `createdAt` / `expiresAt` / `startedAt` / `firedAt` are UTC (`…Z`), and the same JSON also carries `createdAtLocal` / `expiresAtLocal` / `startedAtLocal` / `firedAtLocal` (such as `2026-11-17 12:23:04+08:00`, already converted to the user's timezone with an offset). **When reporting a time to the user, copy the `…Local` field — do not subtract eight hours from `…Z` yourself**: that is exactly where 2026-11-17 went wrong, `04:23:04Z` was read out verbatim as "ran from 04:23:04 to 04:28:03" when it was really 12:23–12:28 local. A missing `…Local` field = that value could not be parsed, and then don't guess a time.

**How the platform root is computed** (tried and burned, don't guess): `CYBER_AGENTS_HOME` → otherwise, if that directory has a `tsconfig.json` (a source checkout) use the checkout root → otherwise the platform data directory (Linux `~/.local/share/cyber-agents`).
**The platform root ≠ the Agent workspace**: the workspace is `<platform-root>/agents/<name>`, two levels down. In dev mode (source checkout) the data root is the checkout itself, so `runtime/` sits under the checkout root.

## 2. Four Paths (equivalent; pick whatever you have at hand)

**① Full list (recommended, `--agent` optional)**

```sh
node "<platform-root>/dist/common/server/cli/job.js" list --agent <agent-name> \
  | jq '.[] | {id, title, phase, exitCode, logPath, createdAtLocal, startedAtLocal, firedAtLocal}'
```

**② This session only**: the CLI has no `--session`, filter with jq (don't open a new tool for it):

```sh
node "<platform-root>/dist/common/server/cli/job.js" list --agent <agent-name> \
  | jq --arg s "<sessionId>" '.[] | select(.sessionId == $s)'
```

**③ HTTP** (the platform is running; no need to start the CLI):

```sh
curl -s "$CYBER_AGENTS_API_BASE/api/jobs?agent=<url-encoded agent name>"   # list (definition + state merged)
```

**There is no single-entry query API**: `GET /api/jobs/<id>` does not exist; it comes back as the router's fallback `404 {"error":"Not found"}`.
So "404 / Not found" **does not mean the job does not exist** (a wrong address, a wrong port, a service that is restarting all look the same). For a single entry, use the list from ①/② with an `--id` filter; on any 404 treat it as "this lookup did not work", and **never re-register on that basis** (that is where running the same build twice comes from).

**④ Intermediate results = the log**: the field already gives you an absolute path, don't stitch one yourself:

```sh
tail -n 50 "<logPath from the list result>"
```

## Registration: `job.js add` parameters and which to pick

Scheduling (when it starts) belongs to `schedule-ops`; this Skill only registers "when it ends and whom to wake at the end". **Pick only one of the two registration flavors**:

**A. Managed command (recommended, cross-platform)** — the platform starts the process itself and watches the exit code itself; the moment the process ends it wakes the session, and the command needs to do nothing special.

```sh
node "<platform-root>/dist/common/server/cli/job.js" add --agent <agent-name> --session <session id> \
  --command "<command>" [--cwd <working directory>] [--title "<one line>"] [--expires-in 45m]
```

**B. Run it yourself, register only the watch condition** — the command is already in your hands (nohup, another machine, external CI), the platform only watches the condition:

```sh
node "<platform-root>/dist/common/server/cli/job.js" add --agent <agent-name> --session <session id> \
  [--file <path>] [--pid <n>] [--after 30m] [--hook] [--expires-in 45m]
```

| Flag | Meaning | When to use | Don't use it for |
|---|---|---|---|
| `--command` / `--cwd` | the platform spawns this command (`--cwd` is the working directory) | build / package / deploy / long tests — the recommended path | a command already running in the session (that goes to the background by itself; no need to register it again) |
| `--file <path>` | satisfied as soon as that path **appears** | artifacts, a done marker file | waiting for "the process to exit" — the file may show up before the process ends |
| `--pid <n>` | satisfied as soon as that pid **disappears** (judged by `kill(pid,0)`) | a command you started with nohup where you can get the pid | the pid belongs to a shell, or the command forks and exits at once (the pid is gone in a second) |
| `--after 30m` | satisfied once that long has passed since registration (`30s`/`5m`/`2h`/`1d`, a bare number = seconds) | "come back and check in a while" | using it as polling — the platform wakes you; don't wait by yourself |
| `--hook` | **only waits for the job to tick the box itself**, joins no polling | an external system that calls `POST /api/jobs/<id>/complete` or `job.js complete <id>` when it finishes | waiting on something that will never tick the box — it sits until `--expires-in` |
| `--expires-in 45m` | the backstop deadline (default 30m): if it has not ended by then, kill the process and notify once (`--hook` only notifies, does not kill) | always give one, to prevent a stuck job | setting it shorter than the real runtime (it gets killed early) |
| `--instruction "<text>"` | on waking, use this text instead of the one-line fact the platform composes | when the woken turn needs to know what to do next | writing phrasing like "please paste the result to the user" — the reporting tone is yours to handle |
| `--title` / `--batch` | a one-line label for humans / the display marker for a collaboration step (does not change job behavior) | so the UI and the receipt read properly | putting the job id in the title |
| `--id <id>` | specify the id (default a random UUID) | re-registering the same entry (to complete a definition), tests | using it to "rerun" under the same id — the state gets reset |

- `--pid` and `--hook` are the easiest to confuse: the former waits for **the process to disappear** (the platform probes it itself), the latter waits for **someone else to say it is done** (the platform does not probe).
- only if the response contains `job=<id>` was it registered; if not, it was not — don't tell the user "I'll report back when it finishes".
- every `add` writes to disk and the running platform picks it up within 5s; `--expires-in` is only a backstop, not "how often it runs" (that is schedule).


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
- **Suspect it is stuck**: check the tail of `<id>.log` + whether the process is still alive (`kill -0 <pid>`, the pid is in the state), then consider `cancel`; don't loop on `list` doing nothing.
- **`404` / `Not found` is not a criterion**: the single-entry query API does not exist, so seeing it means "this lookup did not work" — run `list` again per ①/② first, and never re-register on that basis.
- **Don't `job.js remove` a job that is still running**: it deletes the definition/state/log together and kills the process too — to stop it, `cancel` first and explain clearly to the user.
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

## 7. Anti-Example Quick Reference (two new ones)

- ✗ Seeing `404 Not found` and saying "the job can't be found" and re-registering → the single-entry API never existed; filter the list first.
- ✗ Using `--hook` to wait on a command that will never tick the box itself → the platform does not poll it, so it only notifies once `--expires-in` is reached.
