---
name: schedule-ops
version: 2.1.3
category: ops
level: L1
description: Manage platform scheduled jobs: create, query, update, delete. One local CLI command (schedule.js) does it all — no HTTP, no ports, no need to read source or docs. Use this Skill when the user says "every day / tomorrow / in X minutes have some Agent do something", or wants to view, change, or delete a scheduled job.
inputs:
  - action (list|create|update|delete)
  - task_id (required for update/delete; a unique id prefix works)
  - agent (required for create)
  - schedule (cron expression)
  - prompt (the task prompt)
  - enabled (optional, default true)
  - timezone (optional; unset = system timezone)
outputs:
  - The job list (with next run time and last result) or a single job
dependencies:
  - node available on this machine (bundled with the platform)
next_skills:
  - project-ops
---

# Skill: Schedule Operations

## 0. In One Sentence

**Turn the user's words into one `add` command → run it → confirm with `list`. Done.**

Don't read croner, don't look up ports, don't open `schedules.json`, don't `sleep` waiting for it to fire.

> **Schedule only, don't do the work yourself.** What the job does when it fires is a piece of text you write into `prompt`, executed by **the brand-new session started at that moment** — **you do not need to do that work now**, nor to prepare its artifacts (pages, scripts, directories) in advance. Unless the user explicitly says "just do it now while you're at it".

The command itself:

```bash
node "$ROOT/dist/common/server/cli/schedule.js" <list|add|update|remove> …
```

`$ROOT` is an environment variable injected by the platform, pointing at the payload root (dev = repo root, installed = `<install-dir>/resources`). **Don't guess paths, and even less the port.**

**Runtime / model**: a job follows the target Agent's `.agent/runtime.yaml` by default; to pin them for this job, add `--runtime <id> --model <id>` (both `add` and `update` support it; leave them out and it follows the Agent).

**Changing an existing job**: `update <id> [--cron "<new expression>"] [--prompt <text>] [--timezone <tz>] [--runtime <id>] [--model <id>] [--enabled false]`, where `<id>` may be a unique prefix.
To change the time use **`--cron`** (same name as in `add`); **only the fields you write out change**, the rest stay as they are.
If not a single changeable field is given (or a flag name is misspelled), it reports `error:` — it will not pretend to succeed; if it says success but nothing seems to have changed, double-check with `list`.

## 1. Turn the User's Words Straight into a Command

| What the user says | What you run |
|---|---|
| "Every day at 9, have X do Y" | `add --agent X --cron "0 9 * * *" --prompt "Y"` |
| "Weekdays at 9…" | `--cron "0 9 * * 1-5"` |
| "Every 30 minutes…" | `--cron "*/30 * * * *"` |
| "Mondays at 8…" | `--cron "0 8 * * 1"` |
| **"In 3 minutes / today at 18:39 / tomorrow at 9, do Y once"** | see §2 — the platform **has no one-shot jobs**; pin the time and have the job delete itself |
| "What scheduled jobs do I have" | `list` |
| "Use runtime X / pin a model" | `add … --runtime <id> --model <id>` (optional; omit and it follows the Agent's `runtime.yaml`) |
| "Change it / delete it" | `update <id>` / `remove <id>` (`<id>` may be a unique prefix; use `--cron` to change the time) |

## 2. One-Shot Jobs (the platform has no one-shot — use what you have)

Put the target moment into **minute hour day month**, then have the job **delete itself when it is done**:

```bash
# compute the moment: date -d '+3 minutes' '+%M %H %d %m'   ← one line gives it
node "$ROOT/dist/common/server/cli/schedule.js" add --agent <A> \
  --cron "<minute> <hour> <day> <month> *" --id <short-id> \
  --prompt "<what to do>. When done run: node \"$ROOT/dist/common/server/cli/schedule.js\" remove <short-id> — this is a one-shot job; if it isn't removed it will run again next year on the same date."
```

- **`--id <short-id>`** (e.g. `clock-once`) gives it a recognizable name so the self-delete command can reference it.
- **No need to pass `--timezone`** — unset means the system timezone (see §4).
- Pinning "day + month" is itself a safeguard: even if the self-delete fails, it only runs again **next year**, not tomorrow.

## 3. Confirm It Took Effect (one command, don't sleep-wait)

```bash
node "$ROOT/dist/common/server/cli/schedule.js" list
```

Seeing `nextRunAt` with the right time → **it is registered** (the scheduler picks it up within one reconciliation cycle). **Do not `sleep` until it fires** — that just burns your time. To verify right now, have the user click "Run now" in the UI.

**When reporting a time to the user, copy `nextRunAtLocal` / `lastRunAtLocal`**: `nextRunAt` is UTC, and the same JSON also carries the local form (such as `2026-11-18 09:00:00+08:00`). Don't convert from `…Z` yourself — that is the step that went wrong (see the 2026-11-17 incident in `job-ops`).

## 4. What You Don't Need to Do (skip these detours)

- **No need to read croner's source / check what it supports** — the above is the entire usage.
- **No need to look up the port** — the CLI does not touch HTTP.
- **No need to open `schedules.json`** — the CLI owns the format; a bad write errors out and writes nothing.
- **No need to reason about "will the background process be killed / DISPLAY / port conflicts"** — that is the job's content, handled by the session that fires; if it really fails, it reports it itself.
- **Timezone**: unset → **system timezone** (the local timezone of the machine running the platform), **not UTC**. Don't go reading source over it.

## 5. Cron Cheat Sheet

```text
┌──────────── minute (0-59)
│ ┌──────────── hour (0-23)
│ │ ┌──────────── day (1-31)
│ │ │ ┌──────────── month (1-12)
│ │ │ │ ┌──────────── weekday (0-7, both 0 and 7 are Sunday)
│ │ │ │ │
* * * * *
```

`0 9 * * *` every day at 9:00 ｜ `0 9 * * 1-5` weekdays at 9:00 ｜ `*/30 * * * *` every 30 minutes ｜ `0 9,18 * * *` every day at 9:00 and 18:00 ｜ `0 0 1 * *` the 1st of every month.

**Granularity is minutes** (no seconds). "In 3 minutes" means the next minute mark.

## 6. Rules for Writing the Prompt

The session that fires is **brand new and has no context**: the prompt must be **self-contained** — who, what to do, what counts as success, and what to do afterwards (such as the self-delete in §2). Don't expect it to know what you were just talking about.

## 7. Decision Rules

| Situation | Handling |
|---|---|
| invalid cron | The CLI errors out and **writes nothing**; fix it and run again |
| the user only says "do XXX every day" | translate it per §1 directly, don't ask follow-ups; unless the Agent name or the "what to do" is genuinely unclear |
| the user says "run it once now" | have them click "Run now" in the UI (the CLI won't — that would start a Session) |
| the job does not exist | `list` and let the user pick; don't guess the id |
| the user says "hold off / pause" | `update <id> --enabled false` — **don't delete**; they may only want it paused for now |
| change / delete | `update` / `remove`; `list` first to find the id prefix, and run it **after confirming** |

## 8. Anti-Patterns

- ❌ **Doing the job's content right now** (writing the page, starting the service, testing it) — that is the firing session's job. You only write the prompt.
- ❌ **`sleep`ing until it fires** to "verify" — reading `nextRunAt` via `list` is enough.
- ❌ Hand-rolling `curl http://localhost:<port>/api/schedules` — the port is random, and the whole point of this Skill is not touching it.
- ❌ Editing `runtime/schedules.json` directly, or editing `schedule-state.json` (the latter is written by the scheduler).
- ❌ Creating without validating the cron; deleting without confirming.

## 9. Examples

**Daily** (user: "every morning at 9, have wechat-agent search AI news")

```bash
node "$ROOT/dist/common/server/cli/schedule.js" add \
  --agent wechat-agent --cron "0 9 * * *" --prompt "Search and summarize today's latest AI news"
```
→ then `list` to confirm `nextRunAt` is tomorrow 09:00. Report: "Created; next run tomorrow at 09:00."

**One-shot** (user: "in 3 minutes start a web digital clock")

```bash
# date -d '+3 minutes' '+%M %H %d %m'  →  39 18 24 09
node "$ROOT/dist/common/server/cli/schedule.js" add --agent meta-agent \
  --cron "39 18 24 09 *" --id clock-once \
  --prompt "Start a local web digital clock (write an HTML page showing the current time and keep it running in the background with python3 http.server on 127.0.0.1:8899); once it is reachable run: node \"$ROOT/dist/common/server/cli/schedule.js\" remove clock-once (one-shot job, must be deleted)."
```
→ confirm with `list`; report the URL and the firing time. **Do not go build that clock right now.**

**Viewing**: `list` → for each job give the first 8 characters of the id, the agent, the cron in plain words, the enabled state, `nextRunAt`, and the last result.
