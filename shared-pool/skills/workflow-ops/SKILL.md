---
name: workflow-ops
version: 3.1.1
category: meta
level: L1
description: The one authoritative skill for using and writing Workflows (workflow.yaml): when to use one, how to choose, how to run it, how to read results, how to hand a blocked run to a human for approval, how to rescue a failed one, plus the spec 3 syntax (2 action kinds × 4 judgement kinds) and acceptance.
inputs:
  - The task to complete (whether it repeats, branches, has acceptance criteria)
  - Target Agent workspace name
outputs:
  - One observable run (status + artifact record)
  - Or a workflows/<id>/workflow.yaml that loads successfully
dependencies:
  - The platform service is running (address from `CYBER_AGENTS_API_BASE`, default `<data root>/runtime/listen.json`; don't guess the port) — the CLI drives the run inside the server over HTTP
next_skills:
  - verify
---

# Workflow Ops

A Workflow is an **Agent's execution asset**: I decide whether to use one and which one; **the Engine is the only thing that advances it**; **the platform produces the verdict** — I must not self-report a pass.
It has two halves: **the top half (sections 0–5) is how to use one**, **the bottom half (sections 6–9) is how to write one**.

```text
A task arrives → is a Workflow worth it?
          ├─ no  → use a Skill / tool directly
          └─ yes → find or write workflow.yaml → run the CLI → look at status
                                    ├─ passed  → hand over the result
                                    ├─ blocked → hand to a human for approval → approve to continue
                                    └─ failed/aborted → read lastError → decide: re-run or change route
```

## 0. First decide whether to use one (saves time)

```text
Steps/branches/acceptance all clear, and it will be repeated → use a Workflow
The method itself is unclear                                 → write/use a Skill first; don't wrap it in a Workflow
One-off task                                                 → just do it; don't create a workflow
One step's method is complex                                 → keep the method in a Skill; the Workflow only references it
```

A Workflow is not "the more formal way of doing things"; it is only more reliable than improvising when **the process has a shape**.

## 1. Which Workflows do I have (discovery)

Three sources, the second preferred:

```bash
# 1) Directory (works offline; <data root> on Linux is ~/.local/share/cyber-agents)
ls <data root>/agents/<agent>/workflows/

# 2) Platform API (includes description/version, most accurate)
curl -s "${CYBER_AGENTS_API_BASE}/api/agents/<agent>/workflows"

# 3) the Workflows section of agent.md (may be stale; a lead only)
```

Before choosing, read that workflow's `description` and `units` and confirm its **starting assumptions** (does it need a Plan first, will it modify assets, does it need human approval, which `spec` it is) match the current task.

## 2. Running one (the only entry point)

```bash
CLI=<platform code root>/dist/common/server/cli/workflow.js
node "$CLI" run --agent <workspace name> --workflow <id> --goal "<this run's goal>" --api "$CYBER_AGENTS_API_BASE"
```

Passing `--api` explicitly as `$CYBER_AGENTS_API_BASE` (the real address the platform injects every turn) is safest: the desktop build uses `API_PORT=0` with a random port, so without it the CLI can only fall back to `:12077` and won't connect.

**Locating `<platform code root>`**: use an absolute path, don't rely on "walk up looking for package.json" — Agent workspaces live under the data root, there is no package.json above them, so that approach resolves to `/` and simply fails (verified in practice).

- The CLI is only a **remote control**: it POSTs to the already-running platform service, the run happens inside the server, and my command **blocks polling** until a terminal state (about once every 1.5s).
- Run long runs as a managed job (`job.js add`) rather than sitting in the current turn waiting; an interrupted command **will not** stop the run on the server side — recheck with the API in section 3.
- A run owns **one Session**: one step per unit, all as a continuous conversation in the same Session, visible live in the UI.
- The platform service must be up (liveness check: `curl -s "${CYBER_AGENTS_API_BASE}/api/health"`). A connection failure means that, not a bad workflow. **Note**: `node common/scripts/server.mjs` only holds on my **dev machine** (the root of the platform source checkout) — my workspace has no `common/`, so copying it always fails; to restart the platform use `POST $CYBER_AGENTS_API_BASE/api/sessions/<id>/restart`, don't kill processes.
- **Only one run at a time per repository** (the lock lives in the git directory, invisible in the working tree): a second run fails immediately and reports **who** holds it (workflow / session / pid / start time). There is no queue — queueing would have it start half an hour later holding stale evidence. To go parallel, use another repository (`--repo-root` pointing at a different checkout).

### run arguments

| Argument | When to use it |
|---|---|
| `--success-criteria "a;b"` | When there are decidable acceptance points; semicolon-separated, and fed into every unit's prompt |
| `--repo-root <path>` | **Platform self-development**: makes command steps' cwd and `platform commit` operate on the platform source tree instead of my workspace |
| `--from <unit>` | Re-run only the tail (e.g. verify→commit); **only takes effect on a brand-new run**, ignored when continuing |
| `--api <url>` | Platform address. Resolution order `--api` → `$CYBER_AGENTS_API_BASE` → `$API_BASE_URL` → `$API_PORT` (default 12077); the desktop build must pass it |
| `--permissions <preset>` | Narrow this Session (`read-only`/`workspace-write`/`danger-full-access`); can only narrow, never widen |
| `--runtime` / `--model` | Only usable when this run **creates** a new Session |
| `--session <id>` | Continue an existing run (see section 5); appearing together with `--runtime/--model/--permissions` errors out immediately |

### What I do while the run is going

At each step the platform sends a "workflow step" prompt into the same Session, requiring: **do this step only**; land the structured artifact in the file named by this step's `outputs` (the platform checks each one; miss one and the step is unfinished); reply in conversation with only 1–3 sentences of conclusion, no pasted YAML, no restating the previous step; **never judge whether your own step passed**.

## 3. Reading results

A terminal state prints a chunk of JSON:

```json
{ "status": "passed", "sessionId": "…", "currentUnit": null,
  "variables": { "goal": "…", "last_action_output": "…" },
  "runDir": "…/sessions/workflow-runs/<sessionId>", "lastError": undefined }
```

| status | Meaning | What I do |
|---|---|---|
| `passed` | all judgements passed | report the result; don't add "it might not have succeeded" |
| `blocked` | stopped at a human approval node (exit code **2**) | see section 4; hand it to a human for a decision |
| `aborted` | aborted: judgement failed with abort (the default), a human rejected it, or it was rolled back | read `lastError` + section 5 |
| `failed` | couldn't finish: retries/backtracks exhausted, `max steps exceeded (500)` | locate the root cause first; don't retry as-is |

Exit codes: `0` passed, `1` any other terminal state, `2` blocked.

### Four things the platform does itself (there whether you write them or not — don't declare them again in YAML)

```text
Per-step fence  After the action and before the judgement, the platform compares against the repo's real state (server/workflow/perimeter.ts):
              definition changed (workflow.yaml sha differs) → this step FAILS, this round is void
              history rewritten (HEAD is not a descendant of the previous step) → this step FAILS
              commit outside the writeset (committed files not in the committable range) → this step FAILS
Verdict is the platform's   exit code / criteria / review conclusion are collected and written to disk by the platform; I only read them
Failure means rollback   a run ending in failed|aborted automatically undoes this round's changes (server/workflow/rollback.ts)
Approval has an owner   the writeset only comes from an approval with an owner: writeset: human → only a human signs; writeset: panel → the review signs the diff it looked at when it passes
```

Rollback only touches paths that **became dirty after the run started**: tracked files get `git checkout HEAD --` (after saving the diff), new files are **moved into** `<runDir>/rollback/<timestamp>/files/` rather than deleted, history is untouched, other people's work-in-progress is untouched; `blocked` does not roll back.

### Where to look at the details (without re-running)

```text
<runDir>/state.json              current status/currentUnit/context/history
<runDir>/trace.json              every unit_start and judgement (with detail)
<runDir>/steps/<unit>.jsonl      per-step log
<runDir>/approvals/<unit>.json   approval records (who approved, which paths were approved)
<runDir>/reviews/<unit>.json     review panel conclusions
<runDir>/rollback.json           rollback result (auto: true/false + each list)
sessions/attachments/<sessionId>/deliverables/  each step's output on disk (also the attachments shown to the user; the user's uploaded originals sit in uploads/ next door)
```

Live queries (still work if the CLI connection dropped):

```bash
curl -s "${CYBER_AGENTS_API_BASE}/api/workflows/runs/<sessionId>"
curl -s "${CYBER_AGENTS_API_BASE}/api/workflows/runs"      # all runs in this server
```

`history[].gateDetail` is the reason the judgement gave — **read it before deciding the next step**; don't guess from the chat log.

## 4. blocked: human approval (I don't approve for myself)

Only `writeset: human` workflows get here (that is the default).

1. Take `blockedUnit` and `sessionId` from the output;
2. Read out what this step is supposed to do and which files it will change (`state.json` + that unit's yaml + `git status --porcelain`);
3. In the conversation, state clearly **which unit is awaiting approval, the scope of the change, and how it will be accepted**, then wait for an explicit decision;
4. Only then act:

```bash
# approve (--paths must come from the range the human approved)
node "$CLI" approve --session <sessionId> --unit <blockedUnit> --paths "agent.md;skills/foo/SKILL.md"

# reject (the run goes ABORT)
node "$CLI" approve --session <sessionId> --unit <blockedUnit> --reject --reason "scope too broad"
```

- `--paths` is the **only** committable set: `platform commit` stages just these paths; without paths, the commit is refused outright and lists the actual changes.
- Write repo-relative paths (`agent.md`, `skills/…`, and `common/…` when changing platform source); no absolute paths, no `..`.
- An approval overrides earlier decisions for that unit (re-approving after a backtrack is normal).
- After approving, the CLI keeps blocking until the next terminal state; if there is a second approval node, it hits `blocked` again.
- **Until a human explicitly approves, never use `run`, edit the yaml, or bypass it any other way.**

## 5. How to rescue a failed / aborted run

```text
1) Read lastError + history[].gateDetail → tell "the output fell short" apart from "the workflow/config is wrong"
2) Config error (misspelled key, missing jump target, nonexistent platform subcommand) → it should have blown up at load time; fix the yaml, don't re-run
3) Output fell short → fix the gap, then continue the run
4) The same step fails a second time → change route (different workflow / different skill / split the goal smaller); never retry the third time as-is
```

- **Continue** with `--session <id>` (reuses the same Session and state.json, picks up from the unit where it stopped); finished steps don't re-run, and continuing after a human review doesn't redo the step before the approval.
- When `lastError` says "**there is a commit that did not come from this round**" = some other process/session committed something in the same repository, so this round can't be attributed (it is not a writeset violation). Stop the concurrent run first, then re-run; don't go editing the workflow yaml — that's the wrong place to look.
- **Re-run only the tail**: on a brand-new run use `--from <unit>`.
- Don't "redo" a blocked run with `run`: it restarts from the beginning and loses the approval state; blocked can only be resumed with `approve`.

## 6. Writing workflow.yaml (spec 3)

Location: `workflows/<id>/workflow.yaml`. **New workflows are always `spec: 3`**; the legacy dialect still in the tree is covered in section 8.

**One node = one job + one judgement. There are 2 action kinds and 4 judgement kinds, and nothing else.**

```yaml
spec: 3
name: <id>
description: <one line: what it does, whether it changes assets, who signs the writeset>
inputs: [goal]                 # declarative: the input list for humans and models
writeset: human                # human (default: only a human approval sets the committable range) | panel (a passing review signs the writeset; fully automatic)
units:
  - id: <unit-id>
    <action>                   # run | skill | workflow | parallel — pick one
    <judgement>                # judge / criteria / panel / evidence, as needed
    branch: { pass: <next node or done>, fail: <node> }
```

### Allowed keys (anything else fails to load)

```text
Workflow level   spec / name / description / inputs / writeset / units
Node level       id / run / skill / workflow / parallel / outputs / judge / criteria / evidence / panel / branch / retry / timeout / terminal
Concurrent step  id / run / skill / workflow / outputs / timeout
```

Legacy dialect keys (`action` / `gate` / `failure` / `next` / `type` / `target` / `check` / `on_fail` / `set` / `capture` / `reviewers` / `version` / `gates` / `context` / `start`) **error out outright** in `spec: 3` — they are things slated for deletion in v3.1, not "ignored".

### Actions (what this node does)

| Syntax | Meaning |
|---|---|
| `run: <command>` | the platform runs one command directly, cwd = this round's repo root; **a non-zero exit is a failure**, output goes into the next step's context |
| `run: platform check <name>` | a built-in platform check (see below); the exit code belongs to the platform and the model can't fake it |
| `run: platform commit [--message "…"]` | stage only paths in the committable range (the writeset), then commit |
| `run: platform rollback` | undo this round's changes; from then on this round's terminal state is always aborted (rolled back, not committed) |
| `skill: <skill-name>` | start a conversation turn that uses that Skill; **you must write `outputs`** (a conversation has no exit code — no file turned in = not done) |
| `workflow: <workflow-id>` | run a child workflow under the same Agent (recursion deeper than 5 counts as a circular reference and errors out) |
| `parallel: [ … ]` | run several steps concurrently, continue only if all succeed; the judgement stays in the outer node and runs once |

Only `check` / `commit` / `rollback` may follow `platform`; a wrong name errors **at load time**. `platform …` may not be followed by `&&`, `;`, `|`, `$`, or backticks — for multiple commands, split them into several nodes. Concurrent steps may not use `platform commit` / `platform rollback`, nor `skill` (one run has exactly one conversation, and two concurrent AI steps would be shoving instructions into the same conversation at once).

### The 7 `platform check` names (a wrong one errors at load time)

```text
repo_clean             the repo working tree is clean (use it as the run precondition; don't write a fake check like `run: git status --porcelain`)
repo_changed           this run's repo has uncommitted changes (use this one for platform self-development)
agent_assets_changed   same as above, the old name given to the Agent workspace version
asset_valid            the workspace passes AgentWorkspace asset validation
revision_created       HEAD changed compared with when the run started (use it after committing)
tests_pass             the platform runs the repo's typecheck + full test suite itself (900s cap)
step_artifact          this step declared and landed its output files
```

### Judgements (how this node is judged)

| `judge` | Who concludes | Required |
|---|---|---|
| `exit` | the platform reads the exit code (the default for `run` / `workflow` / `parallel`) | — |
| `ai` | an independent judging session, judged against a criteria-library entry (the default for `skill`) | `criteria: <entry>` |
| `panel` | a multi-Agent review panel votes | optionally configured with `panel:` |
| `human` | human approval; with no decision the run stops at `blocked` | — |

- A `skill` node **cannot** use `judge: exit` (there is no exit code, so it amounts to trusting the model's own claim of being done) → use `ai` + `criteria`, or `panel`.
- A judgement-only node (no action) must declare `judge: panel` or `judge: human`.
- `criteria` only means anything for `judge: ai`; written anywhere else it errors.

**Criteria library (7 built in)**:

```text
findings_grounded    self-audit conclusions: every finding has a verifiable source
evidence_grounded    keep-or-cut grading: what was kept was verified, what was cut has a stated reason
plan_sound           plan: which files change, how, how it will be verified, how it rolls back
change_consistent    change: consistent with the plan, minimal, no incidental edits left behind
report_complete      report: conclusions, evidence, open items all present
goal_met             general: the output really achieved this step's goal
step_done            general: what it claims to have done is actually done in the output
```

Your own criteria go in `<agent>/criteria/<name>.yaml` (`description` / `pass_when[]` / `evidence[]`), and a name that matches a built-in one overrides it. **No more magic strings**: a name that isn't in the library errors out at load time.

**Keys the `panel` review can configure**:

```yaml
judge: panel
panel:
  min_approvals: 2                 # default = more than half
  cross_agent: true                # force pulling in other Agents to review; you can also write a specific name, "对齐研究"
  max_diff_chars: 200000           # cap on the diff shown to reviewers; over the cap it says plainly that it was truncated
  max_backtracks: 1                # how many times it may go back when it fails
  reviewers:
    - { name: correctness and contract, focus: "…" }
    - { name: regression and scope, focus: "…", agent: 对齐研究 }   # who reviews
```

- Required to cross Agents but can't gather enough reviewers → **FAIL outright**, no downgrading to reviewing yourself.
- Reviewers look at the diff in **their own workspace**; this round's landed outputs (the files in `outputs`) and the body of the most recent deliverable go into their prompt — which is why a node like "plan review", where there is no diff yet, still works.
- The result lands in `<runDir>/reviews/<unit>.json`. A review **only answers "can this step pass"**; the writeset is decided by `writeset` (with `panel`, a pass signs the very diff it looked at, and paths that were already dirty before the run started are not signed).

### Outputs and evidence

- `outputs: [a.yaml, b.json]` — relative to this run's output directory; **files with those names are cleared before running** (leftovers from an earlier step don't count as what you turned in this time); concurrent steps may not declare the same name.
- For binaries (images, installers), non-empty counts as delivered; there is exactly one rule for "did you deliver it": scan from the start of the file to the first byte that is neither zero nor whitespace.
- `evidence: [...]` — required reading for `judge: ai` / `panel`; if the material isn't there, there is no judgement (declaring it without judging = making the judge guess out of thin air).

### Control flow

```yaml
branch: { pass: <node>, fail: <node> }   # a token must start with a lowercase letter; the target must be an existing node or done
terminal: true                           # this node passing ends the whole round
retry: 1                                 # or { n: 2, backoff: 30 } (seconds)
timeout: 600                             # seconds, only covers command actions; on a child-workflow node it is rejected
```

- A judgement only produces a conclusion; **which path to take is written in `branch`**; if the judged value isn't a key of `branch` → the step fails, and is never quietly treated as a pass.
- With no `branch`: on a pass it continues to the next node; on a failure it burns `retry` first, then goes to `branch.fail`, and with neither it stops (that run fails, and the engine falls back to rolling back this round's changes).
- `retry`'s granularity is **the whole node**; if the node has concurrent steps they are all redone together.

### Self-check after writing; don't rush to run

```bash
node -e 'import("<platform code root>/dist/common/engine/workflow/index.js").then(async m=>{
  const w=await m.loadWorkflow(process.argv[1]);
  console.log("OK",w.name,w.units.map(u=>u.id).join(","))})' workflows/<id>
```

Only run it once loading passes (keys valid, unit ids unique, jump targets exist, `skill` has `outputs`, `ai` has `criteria`).

## 7. Minimal examples

**Read-only workflow** (changes no assets, needs no human approval):

```yaml
spec: 3
name: site-audit
description: Read-only inspection of a site with a risk list as the output; changes no assets.
units:
  - id: collect
    skill: search
    outputs: [evidence.yaml]
    criteria: evidence_grounded
    retry: 1
    branch: { pass: report }
  - id: report
    skill: verify
    outputs: [report.yaml]
    criteria: report_complete
    terminal: true
```

**Fully automatic code change** (the review panel signs the writeset, so it can commit with nobody present):

```yaml
spec: 3
name: auto-fix
description: Self-audit → plan → plan review → change → platform verification → change review → commit.
writeset: panel
units:
  - id: preflight
    run: platform check repo_clean
  - id: plan
    skill: plan
    outputs: [plan.yaml]
    criteria: plan_sound
    branch: { pass: plan_review }
  - id: plan_review
    judge: panel
    panel: { min_approvals: 2, cross_agent: true, max_backtracks: 2 }
    branch: { pass: fix, fail: plan }
  - id: fix
    skill: build
    outputs: [change.yaml]
    criteria: change_consistent
    branch: { pass: verify }
  - id: verify
    run: platform check tests_pass
    branch: { pass: review, fail: fix }
  - id: review
    judge: panel
    panel: { min_approvals: 3, cross_agent: true }
    branch: { pass: commit, fail: rollback }
  - id: rollback
    run: platform rollback
    terminal: true
  - id: commit
    run: 'platform commit --message "fix: automatic repair (writeset signed by the review panel)"'
    terminal: true
```

**A workflow needing human approval**: `writeset: human` (the default); place a judgement-only node `judge: human` before writing assets, then submit with `platform commit` (which only accepts the paths a human approved).

**Bad**:

```yaml
- { id: a, skill: plan, judge: exit }              # a conversation has no exit code → errors at load time
- { id: b, skill: build }                          # missing outputs → errors at load time
- { id: c, run: platform check agent_valid }       # that check name does not exist → errors at load time
- { id: d, skill: build, judge: ai }               # missing criteria → errors at load time
- { id: e, action: { type: skill } }               # legacy dialect key → errors at load time
```

## 8. The legacy dialect (workflows with spec below 3)

Existing workflows still use the old style and the platform keeps supporting it (`no spec` goes through the legacy parser), but **don't create new ones**:

| Old syntax | spec 3 |
|---|---|
| `action: { type: skill, target: x }` | `skill: x` + `outputs` |
| `action: { type: platform, target: git_commit }` | `run: platform commit` |
| `action: { type: platform, target: git_rollback }` | `run: platform rollback` |
| `action: { command: "…" }` | `run: …` |
| `action: { workflow: x }` | `workflow: x` |
| `gate: { type: result, check: asset_valid }` | `run: platform check asset_valid` |
| `gate: { type: result, check: <hand-made name> }` | `judge: ai` + `criteria: <library entry>` |
| `gate: { type: review, … }` | `judge: panel` + `panel: {…}` |
| `gate: { type: human }` | `judge: human` |
| `failure: { on_fail, max_retries, backtrack_to }` | `branch:` + `retry:` |
| `next: x` / `terminal: true` | `branch: { pass: x }` / `terminal: true` |
| `set` / `capture` / `{{var}}` templates | removed; parameters are passed only via environment variables |

The legacy dialect's trap is still there: a misspelled `check` name doesn't error, it silently degrades to the model judging itself. **When editing an old workflow, migrate it to spec 3 while you're there**, and after migrating verify that it loads with the self-check command in section 6.

## 9. Acceptance and pitfalls

**Acceptance**: loading passes (the self-check command); every judgement is either real evidence from `exit`/`platform check` or a named `criteria`/`panel`; every `skill` node has `outputs`; workflows that commit state their `writeset`; after a run whose review fails, the workspace is clean and copies sit in the quarantine directory; it has actually run to `passed` (for cases not covered, state the reason); if the change touches assets, request approval per section 4.

**Common mistakes (all actually stepped in)**:

```text
skill node without outputs        "done" becomes trusting the model's own claim; it errors at load time anyway
skill + judge: exit               a conversation has no exit code, so there is no judgement
misspelled check name (legacy)    silently degrades to judge; with spec 3's platform check it errors at load time
wrong check for platform self-dev changing platform source but using agent_assets_changed → it says "agent workspace has no changes"; use repo_changed
fake precondition check `git status --porcelain`  exits 0 even on a dirty tree, always PASS; use platform check repo_clean
skill inside parallel             two lines fighting over one conversation; split into sequential nodes or a child workflow
commit/rollback inside parallel   two lines rewriting the baseline at once, nobody can say which one got committed
two concurrent steps declaring the same outputs  nobody can say who turned it in; errors at load time
timeout on a child-workflow node  a child workflow runs in the same process and can't be cut off; rejected at load time
output files that are all zero/whitespace  not a delivery (size doesn't count, only whether there is a real byte from start to end)
re-running a blocked run with run  it restarts from the beginning and loses the approval; blocked can only be approved
treating CLI exit as run finished  the CLI is only a remote control; if it drops, recheck with GET /api/workflows/runs/<sessionId>
thinking a panel pass lets you commit anything  the writeset is decided by writeset; in human mode only human-approved paths count
editing workflow.yaml mid-run     the fence compares the definition sha, and a change voids this round; change the definition in a new run
changing the workspace mid-run (rename/move dirs)  a failure rollback in this round undoes **every** path dirtied since the run started: tracked files back to HEAD, new files moved into the quarantine directory — changes that weren't yours go too. To change assets, wait for the run to end (blocked counts as unfinished; abort first)
two runs in parallel in one repo  the second fails outright (repo-level lock); if you must go parallel, point `--repo-root` at another checkout
treating "a commit not produced by this round" as an overreach  that's a concurrent write or someone else's manual commit, the writeset isn't wrong; the message names the contributor — stop the concurrency as it says, then re-run
writing rollback as git checkout/clean  the platform rolls back automatically; for an explicit rollback write platform rollback (new files go into the quarantine directory, not deleted)
```

## 10. Relationship to other assets

- The **method** for a step lives in a Skill; the Workflow only orchestrates (order / branches / judgements / approvals / commits).
- This Agent's existing workflows: `self-evolve` (the single self-evolution one, whose criterion is "can you write a before/after comparison on the same yardstick": runtime error / successful experience / long-term observation / new requirement / learning a method), `self-maintain` (the single maintenance one, for what can't be compared: creating new assets / filling in factual material / fixing deterministic defects), `dev-iteration` (platform self-development), `platform-dev-release` (platform release). Reuse first, don't build duplicates. The four old `evolve-from-*` plus `evolve-agent` have been merged into `self-evolve`; `create-agent` / `learn-agent` / `repair-agent` have been merged into `self-maintain`. Learn spans both: learning a method goes to evolve, filling in material stays with maintain.
- Criteria (`criteria/*.yaml`) and checks (`platform check`) are **shared assets**: changing a criterion affects every workflow that references it, so don't scatter acceptance conditions inside a single yaml.
- Design background (why 2 action kinds × 4 judgement kinds, what was removed from the legacy dialect) is in `knowledge/wiki/workflow/workflow-model.md`.
