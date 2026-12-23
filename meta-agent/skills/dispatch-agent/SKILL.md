---
name: dispatch-agent
version: 1.6.0
category: meta
description: Point-to-point messaging with other registered Agents — send a message to a target Agent, get the reply back, and continue the thread over several rounds (over the platform's local HTTP, works on Linux and Windows); also the low-level executor for delegated peer-collab work. Can also call external Agents outside the platform (A2A protocol, outbound). Use when the user says "have X do Y", "ask X what it thinks", "hand the result to X", wants to hook up an external A2A Agent, or when a task is clearly better owned by another domain Agent.
---

# Dispatch Agent — point-to-point messaging with other Agents

The current Agent plays the switchboard: hand a task to another registered Agent, get its reply back, and when needed keep asking follow-ups in the **same session**, forming a point-to-point conversation.

> **Delegating is not just sending a message**: whenever work is handed to another Agent, register a collaboration batch (`peer-collab`) first — a single dispatch is a 1-step batch, and the UI uses batches to show collaboration and progress. This Skill provides the transport and the reply retrieval (`scripts/dispatch.mjs`), and PeerService also calls it as its executor.

```text
sender(agent + prompt) → create session → send message → wait for the end → get reply ─┐
                            ↑                                                        │
                            └── --session <id> follow-up ←───────────────────────────┘
```

## Responsible / Not Responsible

```text
Responsible      pick the right target Agent · hand over a complete, self-contained task · bring the result back · keep a multi-round thread in the same session
Not responsible  work you can reliably do yourself (don't forward just to forward) · delegation orchestration with progress/rework (that is `peer-collab`, which is why the batch comes before the message)
                 bypassing human approval to edit another Agent's assets (that is self-improve / the platform)
```

## Inputs

```text
Required  agent     target Agent name (must be registered; to list Agents see below)
Required  prompt    the complete task for it (self-contained: it cannot see your context)
Optional  session   an existing session id → follow-up mode (multi-round conversation)
Optional  timeout   seconds to wait for completion, default 1800 (override with DISPATCH_TIMEOUT)
Optional  json      print structured JSON on stdout: {sessionId,agent,state,reply,error}
```

## Decision: Should You Delegate, and to Whom

```text
IF   the user names a specific Agent ("have comfyui专家 draw…") → delegate to it
ELSE IF the task clearly belongs to a domain Agent's expertise (images → comfyui专家, disks → linux系统运维agent …)
        → delegate to that Agent
ELSE IF you can reliably do it yourself at comparable cost   → don't delegate, do it yourself
ELSE IF the target == yourself                              → refuse: that would be a loop
ELSE IF the target does not exist / is locked              → error out and list the available Agents so the user can pick
```

## Execution

> **Path convention**: `<pool-root>` below = the platform Shared Pool root (the absolute path given by the "meta-asset reference → location" line in your injection, usually
> `<data-root>/shared-pool`). Pool Skills have **no copy in the workspace**, so always use `<pool-root>/skills/<name>/scripts/…`;
> writing `node skills/<name>/scripts/…` resolves relative to the workspace and always ends in `MODULE_NOT_FOUND` (observed 2026-11-12).

The implementation is `scripts/dispatch.mjs` (Node built-ins only, zero dependencies → the same code on the Linux dev runtime and the Windows desktop build). **Prefer running it with `node`**; `scripts/dispatch.sh` is just an equivalent bash wrapper (for people who reach for `bash`).

```bash
# 1) list the available Agents (identity name (display name) + description + locked or not)
node <pool-root>/skills/dispatch-agent/scripts/dispatch.mjs --list

# 2) one-shot dispatch (the reply goes to stdout, state to stderr)
node <pool-root>/skills/dispatch-agent/scripts/dispatch.mjs "comfyui专家" "Generate a cyberpunk city night scene, 1024x1024"

# 2b) multi-line / quoted body → write a file first and pass the path (**this is how the platform dispatches work**)
node <pool-root>/skills/dispatch-agent/scripts/dispatch.mjs "comfyui专家" --prompt-file /tmp/task.md --json

# 3) multiple rounds: dispatch first, remember session=<id> from stderr, then follow up
node <pool-root>/skills/dispatch-agent/scripts/dispatch.mjs "linux系统运维agent" "Report the free space on the root partition" --timeout 600
node <pool-root>/skills/dispatch-agent/scripts/dispatch.mjs --session <id> "Now check the inode usage too"

# 4) structured output (for programmatic consumption)
node <pool-root>/skills/dispatch-agent/scripts/dispatch.mjs "公众号运营" "Pick today's topics" --json
```

## Default: Delegation Always Goes to the Background (no synchronous waiting)

**By default a delegation is registered as a background job**, and this turn ends right after dispatching — do not sit in the foreground waiting on `dispatch.mjs` (the default wait is 1800 seconds = a dozen-plus minutes of a hung turn).
The platform has a 120-second gate for shell commands, but that gate does not cover "waiting for another Agent to work", so this Skill applies the rule itself.

```bash
# 0) write the task brief to a file (multi-line / quoted text always goes through a file, see below)
cat > /tmp/task.md <<'TXT'
Generate a cyberpunk city night scene, 1024x1024, deliver the png path.
TXT

# 1) register the managed command as a background job: the platform starts the process, watches the exit code, and wakes this session when it ends (plan A of job-ops)
node "<platform-root>/dist/common/server/cli/job.js" add \
  --agent <this agent name> --session <this session id> \
  --title "dispatch:comfyui专家 night scene" \
  --command "$(command -v node) <pool-root>/skills/dispatch-agent/scripts/dispatch.mjs comfyui专家 --prompt-file /tmp/task.md --json" \
  --expires-in 45m
# only if the response contains job=<id> was it registered; if not, it was not —
# don't tell the user "I'll report back when it finishes"
```

Wrap up the turn here: tell the user "delegated to X; I'll bring the conclusion back when it finishes". **Do not** `sleep`, and do not poll `--list` over and over.

```bash
# 2) wake up (the platform injects a line starting with the literal marker 【后台任务】) → one list gets the logPath, then read that log
node "<platform-root>/dist/common/server/cli/job.js" list --agent <this agent name>   # get the logPath
tail -n 40 "<logPath>"     # dispatch.mjs's --json output and the stderr session=<id> are both here
```

You need two things from the log: `state=succeeded|failed|cancelled|timeout` (did it work) and `session=<id>` (use it to follow up or send the work back).

```bash
# 3) follow-up / rework still goes through the background: register the same command again with a different body
node "<platform-root>/dist/common/server/cli/job.js" add --agent <this agent name> --session <this session id> \
  --title "follow-up: comfyui专家" --expires-in 30m \
  --command "$(command -v node) <pool-root>/skills/dispatch-agent/scripts/dispatch.mjs --session <target session id> 'Switch to a daytime scene, everything else unchanged' --json"
```

- How `<platform-root>` is computed: `CYBER_AGENTS_HOME` → otherwise, if that directory has a `tsconfig.json` (a source checkout) use the checkout root → otherwise the platform data directory (Linux `~/.local/share/cyber-agents`). **The platform root ≠ the workspace** (the workspace is `<platform-root>/agents/<name>`).
- `--session` must be a **real id of this session**: get it wrong and `job.js` rejects it outright with `error: session not found` rather than silently dropping the result.
- **The only allowed exception to foreground waiting**: the user explicitly says this turn "I'll wait for it to come back". Everything else goes to the background, including work that "should be quick" — guessing at the speed costs you a hung turn.
- `--a2a` calls to external Agents follow the same pattern (swap the command to `--a2a <url>`); don't wait in the foreground for a cross-machine call.

**How to pass the body**: a single line works fine as a positional argument; **multi-line bodies, bodies with quotes, and bodies with `%` always go through `--prompt-file`**.
A positional argument gets spliced into a command line handed to a shell — Windows `cmd` treats a newline as a command separator and does not understand POSIX single quotes, which is exactly how platform delegations failed 191 times in a row on 2026-11-10. Files are read as UTF-8; when it cannot be read the script exits with code 2 and sends no empty message.

The platform address is resolved automatically: `--port` > `CYBER_AGENTS_API_BASE` (injected by the platform, the most reliable) > `CYBER_AGENTS_PORT` > each platform's `runtime/listen.json` > `12077`. So **you never need to pass a port by hand**.

For a long task where you want the session id first and the reply later: just use the default behavior (as opposed to `--abort-on-timeout`) — on timeout the session is kept and `session=<id>` is printed on stderr, and you continue with `--session <id>`.

## Calling an External A2A Agent (outbound)

Agents inside the platform go over the local HTTP above; Agents **outside the platform** (across frameworks / vendors / machines) go over the [A2A](https://a2a-protocol.org) protocol. Same script, add `--a2a`:

```bash
# see what an external Agent declares it can do (fetch the Agent Card)
node <pool-root>/skills/dispatch-agent/scripts/dispatch.mjs --a2a-card https://agent.example.com

# send a message and get the result back (automatically message/send + tasks/get polling until terminal)
node <pool-root>/skills/dispatch-agent/scripts/dispatch.mjs --a2a https://agent.example.com "Summarize the risks in this contract" --timeout 600
```

- Give the **site root** as the address (it discovers `/.well-known/agent-card.json`) or the card JSON directly; the endpoint prefers the `url` in the card.
- The actual protocol interaction happens on the platform side (`POST /api/a2a/card`, `POST /api/a2a/send`); the script only does transport → auth tokens and timeout policy are managed centrally by the platform.
- For Agents that need auth: currently the platform-side `token` is used (as `Authorization: Bearer`); the more complex OAuth2/OIDC/mTLS is not implemented.
- This is **outbound** (we call others); exposing this platform's Agents as A2A endpoints (inbound) is out of scope for this Skill.

## Output and State

```text
stdout  on success: the target Agent's reply body for this round (structured JSON when --json)
stderr  session=<id> agent=<name> … state=succeeded|failed|cancelled|timeout
```

- `state=failed/cancelled/timeout` → **stdout is empty**; tell the user honestly that "the target Agent did not succeed", and never make up a result.
- Need a follow-up → continue with the `session=<id>` from stderr (multiple rounds).
- On timeout the default is **to stop waiting only** (the task keeps running in the background); to abort the target's execution add `--abort-on-timeout`.

## Constraints

```text
Hard  the target Agent must exist; the target cannot be yourself
Hard  an Agent locked by password is blocked by the platform → report the error, don't try to get around it
Hard  a dispatch really consumes one run of the target Agent (time/quota) → always set a timeout
Soft  the prompt you hand over must be self-contained, with the necessary background and the expected artifact
Soft  delegations must be visible to the platform: hand work to another Agent only after registering a collaboration batch (`peer-collab`); a single dispatch is 1 step
Soft  you may hand off artifacts with the target Agent through the shared filesystem, but must not change its "later" assets
Hard  delegation goes to the background by default (a job hosts dispatch.mjs); foreground waiting needs the user to ask for it explicitly this turn
```

## Verification

```text
Structure  --list lists Agents, a session can be created, the script is runnable (bash -n passes)
Success    the script exits with 0 and stdout carries a non-empty reply (state=succeeded)
Failure    state=failed/cancelled/timeout → report the error explicitly, never pass it off as a measured result
```

## Collaboration

```text
Previous  the user asks for a cross-Agent call / the task belongs to another Agent's expertise
Next      relay the result to the user; keep asking follow-ups in the same session; to capture an Agent's experience long-term → self-improve
Related   schedule-ops (scheduled jobs), create-agent (create a new Agent)
```

## Changelog

- 1.0.0 — first version: one-shot dispatch + reply retrieval (local HTTP, no new dependencies).
- 1.1.0 — point-to-point messaging: added `--session` multi-round follow-ups, `--list` to list Agents, `--json` structured output, `--abort-on-timeout`; the reply is matched exactly by this round's executionId, and a failure no longer falls back to an old reply.
- 1.2.0 — **cross-platform**: the implementation moved to `scripts/dispatch.mjs` (pure Node built-ins, zero dependencies); no longer depends on `python3`, so Windows (Git Bash + the node bundled with the platform) works. `dispatch.sh` was demoted to a wrapper that finds node.
- 1.3.0 — **A2A outbound**: added `--a2a <url>` / `--a2a-card <url>`, discovering (Agent Card) and calling **external** A2A Agents via the platform's `POST /api/a2a/*` (`message/send` + `tasks/get` polling, pulling artifacts/status/history text). Internal point-to-point is unchanged; A2A is a parallel second path.
- 1.5.0 — **body can go through a file**: added `--prompt-file <path>` (mutually exclusive with positional arguments; exit code 2 and no empty message when it cannot be read). Multi-line / quoted / `%` bodies must use it — stop stitching command lines, since Windows `cmd` treats newlines as command separators. Platform delegations have switched to this path (2026-11-10).
- 1.4.0 — **delegation belongs to collaboration**: hand work to another Agent only after registering a batch (`peer-collab`); a single dispatch is 1 step. This Skill is demoted to the collaboration executor (transport + reply retrieval). User requirement, 2026-11-06: the delegation decision belongs in the prompt, not hard-coded in the injection code.
- 1.6.0 — **delegation goes to the background by default**: added the "Default: delegation always goes to the background" section — use `job.js add --command` to host `dispatch.mjs`, end the turn after dispatching, and let the platform wake the session when it finishes; on waking, read the `logPath` from `job list` for `state` and `session=<id>`, and route follow-ups/rework to the background the same way. Foreground waiting is allowed only when the user asks for it explicitly this turn (user requirement, 2026-12-08).
- 1.4.1 — command examples switched to the absolute pool-root path (`node <pool-root>/skills/dispatch-agent/scripts/dispatch.mjs`). The original `node skills/dispatch-agent/scripts/dispatch.mjs` resolved relative to the workspace, and pool Skills have no local copy → `MODULE_NOT_FOUND` (2026-11-12).
