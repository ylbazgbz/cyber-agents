---
name: peer-collab
version: 1.1.2
category: meta
level: L2
description: Cross-Agent dispatch (peer batch): **every single** dispatch must be registered here — even a one-step one — so the platform can show the collaboration in the UI, track progress, rework locally by artifact, and generate a plan.md anyone can read. Use it when the user says "have X do Y", "split this across several Agents", "get several people on it at once", "where is each Agent up to", or "rework this step".
inputs:
  - The breakdown of one job (steps + executing Agent + dependencies + deliverables + acceptance criteria) — my judgement, the platform doesn't think it up for me
  - The shared requirements spec.md (frame size/length/word count/definitions/acceptance criteria); write it only for stable constraints
  - The entry session id (which session started it; both the UI and the API read by it)
outputs:
  - One batch (`runtime/peer-batches/<batch id>.json`) + one dedicated sub-session per step
  - plan.md (division of work + progress + artifact fingerprints + event log + rework record), read by every participant
  - Each step's real artifact (file with sha256 / reply id / link) + the verification conclusion
  - One collapsed row in the UI saying "N/M steps done", expanding to one line per Agent
dependencies:
  - The platform service is running (`/api/peer/*`); command wrapper: `scripts/peer.mjs`
  - Engine facts: `common/engine/peer/{model,derive,service,plan,store}.ts`, route `common/server/routes/peer.ts`
  - The dispatch execution carrier: `skills/dispatch-agent/scripts/dispatch.mjs` (registered as a silent job by the engine)
next_skills:
  - dispatch-agent
  - background-run
  - job-ops
  - new-requirement
---

# Peer Collab — multi-Agent collaborative dispatch

I am the **entry point**: split one job into steps, hand each step to a domain Agent, and the platform registers it, tracks it, judges "is this step really done", and reworks locally by artifact. The user always faces one single entry point and never has to learn "who should I pull in".

```text
User → I break it down → batch (shared requirements spec.md + steps DAG)
                   ├─ step 1 → Agent A's dedicated session → artifact (verified)
                   ├─ step 2 → Agent B's dedicated session → artifact (verified)   ← released only once dependencies are met
                   └─ step 3 → Agent C's dedicated session → artifact (verified)
                   → plan.md (division + progress + fingerprints + event log) → I aggregate and deliver
```

## 1. What it is / what it is not

```text
Responsible  **every single** time work is handed to another Agent, register it here — even a single step (the UI only knows batches: no batch = no collaboration to show)
      splitting one job into steps with dependencies · one Agent + one dedicated session per step · parallel or serial decided by dependencies
      progress and failure reasons visible (artifact verification, exit code, expiry) · local rework by artifact (redo only this step and its downstream)
      generating plan.md for every participant to read and the user to look back on · aggregate and deliver
Not responsible  multi-Agent group chat / negotiating among Agents (the platform doesn't do it; don't pretend it does) · automatic planning of who does what (the breakdown is my judgement)
      Workflow-style deterministic processes and approval Gates (that's skills/workflow-ops)
      the low-level transport that delivers a message to another Agent (that's the script in skills/dispatch-agent; this Skill calls it as its executor)
```

## 2. Nine facts you must know first (all from the source, not impressions)

1. **One step = one ordinary job** (carrying `batchId` / `taskId` / `silent`) + the batch file `runtime/peer-batches/<id>.json`. The job structure is unchanged, so one going wrong doesn't drag the others down.
2. **State is not stored, it is derived** (`derive.ts`): job terminal state + artifact verification + whether dependencies are done → state. The only basis for "done" is **the artifact passing verification**, not the model's own claim.
3. **With no artifact registered there is an automatic fallback**: the last assistant reply of that round serves as a text artifact (the UI marks it "auto-registered"). So "wrote the report but forgot to register it" is not judged failed; but **a task delivering a file does not get a file artifact that way** — you must register `kind:file`.
4. **One dedicated session per step**: a new one by default (`sessions.create(...)`), isolated from the user's own conversation; **one session must not carry two unfinished tasks at the same time** (`assertSessionFree`), and a clash returns 400.
5. **`add`-ing a step whose dependencies are already met = it starts running at once**. That is not a bug, it is the contract: think the dependency chain through first, then add one by one.
6. **Settlement does not depend on anyone looking at the UI**: `settle` runs on the read path, with a 30-second timer as a backstop (a lesson from practice: with only the read path hooked in, a downstream step sat waiting 33 minutes for nothing).
7. **An artifact's identity is its content fingerprint**: `sha256` + size; it also checks for old files dated before this run started (`cp -p` keeps the old timestamp and gets judged failed). **The path is only an address, the fingerprint is the identity**.
8. **The plan file is part of the dispatch instruction**: rewrite `plan.md` before every dispatch and give its absolute path in the prompt, requiring it to be read first — it is the only physical carrier for "every Agent reads the same division of work".
9. **Budgets and caps** (`model.ts`): ≤ 12 steps per batch; 60 minutes per step by default, adjustable with `--timeout-min`; rework capped at 2 (the 3rd → `stuck` waiting for a human); expiry has its own exit code `3`, kept apart from "really failed 1".

## 3. Inputs

```text
Required  the breakdown: step titles, executing Agent, dependencies (no dependency = parallel), deliverables, acceptance criteria
Required  the entry session id (both the UI's collapsed row and "open" hang under it)
Required  the shared requirements spec.md: stable constraints only (length/frame size/word count/definitions/acceptance), no progress
Optional  per-step budget (--timeout-min), reuse an existing sub-session (--session), change the Agent (--agent on rework)
Derived   the plan file path (same directory as spec.md; with no spec it lands at `runtime/peer-plans/<batch id>.md`)
```

## 4. The flow (seven steps, each with a command)

> **Path convention**: `<pool-root>` below = the platform Shared Pool root (the absolute path given by the "meta-asset reference → location" line in your injection, usually
> `<data root>/shared-pool`). Pool Skills have **no copy in the workspace**, so always use `<pool-root>/skills/<name>/scripts/…`;
> writing `node skills/<name>/scripts/…` resolves relative to the workspace and always ends in `MODULE_NOT_FOUND` (observed 2026-11-12).

Check the arguments with `--help` first: `node <pool-root>/skills/peer-collab/scripts/peer.mjs --help`. The platform address is resolved automatically from `CYBER_AGENTS_API_BASE`/`CYBER_AGENTS_PORT` — **don't hard-code the port**.

### 4.1 Write the shared requirements first

```bash
mkdir -p <artifact directory>
# write spec.md: one-line goal, audience, delivery spec (length/resolution/word count/font/terminology), acceptance criteria, known limits
```
A batch without a spec = no criteria: every Agent downstream does it to its own taste, and at rework time there is no "original standard" to refer to.

### 4.2 Breaking it into steps (my own judgement; the platform doesn't do it)

**Before choosing the executing Agent, read its `agent.md`**: the H1 and Responsibilities section of `<data root>/agents/<name>/agent.md` are the authoritative description (`<data root>` is usually `~/.local/share/cyber-agents`). Don't guess from the name or the `description` line in `.agent/manifest.yaml` — some are written in full, some are a couple of words. The platform keeps no Agent registry and injects no peer roster, so to find out who can do what, read that Agent's `agent.md`.

Spell out four things for each step; miss one and it bites back at rework time:

| Field | What to write | Anti-example |
|---|---|---|
| `--title` | what this step does, in one line | "deal with the material" |
| `--goal` | what it must do when handed the job (goes into the prompt) | repeating the title, no extra information |
| `--accept` | what counts as done (handed back verbatim at rework time) | "good quality" |
| deliverable | the concrete absolute file path (goes into `--accept`) | "produce audio" |

**Dependency criterion**: B needs only one artifact from A → `--deps A`; needs both → `--deps A,B`; no dependency → parallel, pass nothing. Serial is not conservative, it is wasteful: in a real pipeline "narration TTS" and "material generation" are parallel anyway.

### 4.3 Open a batch

```bash
P="node <pool-root>/skills/peer-collab/scripts/peer.mjs"
$P create --owner-agent <my name> --owner-session <entry session id> \
  --title "<one job>" --spec <artifact directory>/spec.md
```

### 4.4 Add step by step (roots first, downstream after)

```bash
$P add --batch <batch id> --agent content-writer --title "write a 30-second storyboard script" \
  --goal "six shots of 5 seconds each, closing 112-character narration read in one go" \
  --accept "out/script.md exists, all six shots present, narration 100~130 characters" --timeout-min 20
$P add --batch <batch id> --agent voice-studio --title "voice the narration script" --deps <previous step task id> \
  --accept "out/voice.mp3 exists and is ≥ 30 seconds"
$P add --batch <batch id> --agent video-studio --title "assemble the final cut" --deps <script id>,<voice id>,<material id> \
  --accept "out/demo.mp4 exists, 1600x900, runs 25~35 seconds"
```
What `add` prints — "dispatched" / "queued (waiting on upstream)" — and the task id and sub-session id must all be noted down: rework, cancellation, and artifact registration all rely on them.

### 4.5 Observe (don't poll in a loop)

```bash
$P show --owner <entry session id>            # the latest batch, one line per step: status/agent/elapsed/attempts
$P show --owner <entry session id> --batch <batch id>
$P plan --batch <batch id>                # division + progress + fingerprints + event log (written to disk on the way)
```
Results that only arrive across turns → register a managed job with `background-run` (or tell the user to come back later), **don't sleep-poll inside the turn**.
For waiting on dispatch results **you do not register a job yourself**: when the whole batch lands, the platform wakes the originating session once (since 2026-11-09).
If you really do want to watch it yourself (say, waiting on one step only), the registration must carry `--batch <batch id>`: without the marker the UI will repeat further down
"1 background task running", and the user sees the same thing said twice.

### 4.6 State → action (decision table; the only basis is the real state from `show`)

| State | Meaning (fact) | Action |
|---|---|---|
| `queued` | upstream isn't done, not dispatched yet | do nothing; look at `blockedBy` for which step |
| `pending` | the job is registered, not started yet | wait; if it is still pending after 1 minute, check the job log (`job-ops`) |
| `running` | running | wait; the UI shows how long it has been running |
| `done` | artifact verified | no need to click "pass"; the platform releases the downstream automatically |
| `rejected` | re-running after I explicitly rejected it | it redoes the work carrying the requirement in `--note` |
| `failed` | process exit code non-zero | look at `failureDetail` → `retry` (re-run as-is) or `rework` (change the requirement / the Agent) |
| `expired` | stopped at the budget cap | `extend` (re-dispatch with budget ×1.5) or `rework` to narrow the scope |
| `noOutput` | finished, but no artifact and no reply | look at its session first: really didn't do it vs forgot to register; if it forgot, register it via `artifact`; if it really didn't, `rework` |
| `stuck` | reworked more than twice | stop automatic retries and hand it to a human: `retry` (clear the rework count and re-dispatch) / `abandon` |
| `sessionGone` | the sub-session is gone | `abandon` (or add a new step); don't retry a session that no longer exists |
| `cancelled` | cancelled / abandoned | to carry on, add a new step — don't reuse this one |

### 4.7 Rework (when the user says "this detail needs changing")

```bash
# redo only this step + its downstream; upstream artifacts are reused as-is, never re-run the whole chain
$P rework --batch <batch id> --task <step id> \
  --note "swap the voice for a creator read with an accent, a touch faster" [--agent creator-voiceover]
```
- `--note` is **mandatory**: re-running with no "what to change" = betting again on the same spec.
- Cascading is a hard constraint: after the voice is redone the final cut must be scrapped and redone, otherwise you get the fake completion "new voice, old cut".
- The rework context is handed over whole by the platform in one go: what this step was originally meant to do, the acceptance criteria, the files handed in last time (paths unchanged), the upstream artifacts (with fingerprints, use them directly), the other artifacts it must not touch, and which steps get voided along with it.
- **`reject` and `rework` are not the same thing**: `reject` re-runs only this step and **does not touch the downstream**; use `reject` only when the downstream genuinely does not depend on its artifact.

### 4.8 Wrapping up and delivering

```bash
$P plan --batch <batch id>     # the basis for the report: who did each step, the method in their own words, artifact path + fingerprint, elapsed, rework record
```
When delivering, give the user: the absolute path of the finished product (or the attachment) + one line on the result + the `plan.md` path. **Do not** treat "a step is done" as "the job is done" — the user wants the finished product, and only the final step (usually review/assembly) produces it.

## 5. Deciding: which form of collaboration

```text
IF  work is being handed to another Agent (even a single step) → peer-collab (this Skill): a single step is a 1-step batch
ELSE IF the steps and their order are fixed up front and each step needs human approval → Workflow (workflow-ops)
ELSE IF it is one thing you can reliably do yourself → do it yourself; don't collaborate for collaboration's sake
```

`dispatch-agent` **is not** "a lighter dispatch channel": it is the executor this Skill calls (send one message, fetch one reply).
Once the target is another Agent, the batch comes before the message — otherwise the UI has no collaboration row and rework has no basis.

## 6. Hard constraints

1. **"Done" recognises only artifact verification**: no credence to "I have finished", and no success declared just because the exit code is 0.
2. **For steps that deliver files, hard-code the path in the acceptance criteria**; otherwise the automatic text fallback makes "no file handed in" look finished.
3. **One session carries one active task**: parallelism comes from more sessions, not from reusing one.
4. **Rework must carry a sentence**; re-running without requirements is rolling dice.
5. **Don't make up a conclusion for a failure**: when a step fails, say plainly "stuck at step N + the real reason"; never write "completed (partly)".
6. **When the shared requirements change, bump the `spec` version**: old artifacts must be treated as suspect, otherwise the downstream keeps working to the old spec.
7. **Don't silently edit artifact files someone else is working on**: to stop, `cancel` first (which also aborts the current turn of the target session).
8. **Dispatch must be registered**: hand work to another Agent only after registering a batch (one step is still one step); unregistered = invisible in the UI, no basis for rework.

## 7. Anti-patterns

```text
add a pile first and think about dependencies later → the first step with no dependency starts running at once; you find out the order is wrong afterwards
write "good quality" as accept                      → it can't be verified, and at rework time you yourself can't say what was originally asked for
append to spec as if it were a progress log          → the version loses meaning; progress goes only into plan.md
use reject on something whose downstream also changes → the downstream reports "done" against the stale artifact
treat expired as a failure                           → both the button and the judgement are wrong (that's the budget running out, not it doing wrong)
sleep inside the turn waiting for a long task        → use background-run + a callback; don't burn the round-trip budget
```

## 8. Acceptance (criteria that can really be run)

- In `show`, every step has `status` and `elapsedMs`; there is no "progress out of thin air".
- Take any step: in `plan.md` you can see who did it, what it handed in (absolute path + first 12 chars of sha256), and the verification conclusion.
- A step whose dependencies aren't met shows `queued` and names which step it is waiting on, rather than showing "running".
- After reworking a step: the upstream artifact files' sha256 stay the same, while the downstream is reset and re-run.
- A step that ran out of time shows `expired` (not `failed`), and can be `extend`ed.
- At the end of a batch you can give the finished product's path; on failure you can point at the step it stopped at and the real reason.

## 9. Known limits (the honest version; don't pretend in front of the user)

1. **There is no batch detail route**: details can only be fetched from the originating session side → `show` must take `--owner`.
2. **There is no "stop the whole batch at once"**: `cancel` them one by one (`cancel` does its best to abort the target session's current turn; the abort is best-effort, not a guaranteed kill).
3. **Dependencies can only be set at add time**: changing them afterwards means adding another step or going through rework; they can't be edited in place.
4. **The UI shows only the latest batch**: old batches aren't deleted; look back through `plan.md`.
5. **File artifacts are not checked for whether the content is right** (there is sha256 and size and duration, but no "is the content correct"). Whether the content is right is judged by the final review step, and the review conclusion is itself a text artifact — **a human still has to look at the finished product in the end**.
6. **The user's own conversation in a sub-session competes with the task for the execution slot**: sending it a message while that session is running a task gives `Session is busy` (that is the platform contract).

## 10. Collaboration

```text
before  dispatch-agent (a single point-to-point dispatch) · new-requirement (when design comes before acting)
during  background-run (hosting long tasks + callbacks) · job-ops (checking job logs and artifacts)
after   llm-wiki-ops (landing reusable conclusions as Knowledge) · self-improve (changing the mechanism when this kind of collaboration keeps going wrong)
```

## 11. Versions

- v1.0.0 (2026-11-03): distilled from two real collaborations ("product demo video" / "teaching promo video"); includes the `scripts/peer.mjs` command wrapper (list/show/plan/create/add/artifact/rework/retry/extend/cancel/abandon/spec).
- v1.1.1 (2026-11-12): command examples switched to the absolute pool-root path (`node <pool-root>/skills/peer-collab/scripts/peer.mjs`). The original wrote `node skills/peer-collab/scripts/peer.mjs`, which resolves relative to the workspace — pool skills have no copy in the workspace, so copying it always gives `MODULE_NOT_FOUND`, one extra failed round-trip every time.
- v1.1.2 (2026-12-19): §4.2 adds the basis for picking who does it — to learn what a given Agent actually does, read its `agent.md` (the manifest's `description` is one sentence and not necessarily accurate); the platform keeps no registry.
