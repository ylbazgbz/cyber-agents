# Workflow Model

A Workflow is an executable process; it answers "what comes first, what comes next, and what to do when something fails".

```text
Unit (one node)
 ├ Action (2 kinds)   run: command | skill: session (must deliver outputs)
 └ Judge (4 kinds)    exit (exit code) | ai (criteria library) | panel (review panel) | human (human approval)
        ↓
   branch { pass, fail } → node | done
```

YAML is the auditable definition, the Engine is the only driver, and **the verdict comes from the platform** — an Agent must not report its own pass.

> Confidence: high | Source: `common/engine/workflow/spec3.ts`, `checks.ts`, `criteria.ts`, `common/server/workflow/{runner,perimeter,rollback,review,approvals}.ts` | Last updated: 2026-10-31 (0.1.110)

## Syntax (spec 3, available since 0.1.108)

```yaml
spec: 3
name: <id>
description: …
inputs: [goal]          # declarative input list
writeset: human         # human (default, only a human approval can define the commit scope) | panel (a passing review signs the writeset)
units:
  - id: <id>
    run: <command> | skill: <skill name> | workflow: <sub-workflow> | parallel: [ … ]
    outputs: [a.yaml]   # required on skill nodes; relative to this run's output directory
    judge: exit | ai | panel | human
    criteria: <criteria name>   # judge: ai only
    evidence: [ … ]      # material the judge must read
    panel: { reviewers, min_approvals, cross_agent, max_diff_chars, max_backtracks }
    branch: { pass: <node|done>, fail: <node> }
    retry: 1 | { n, backoff }
    timeout: 600         # seconds, applies to command actions only (a sub-workflow node rejects it)
    terminal: true
```

**Get it wrong and it errors out — no more silent downgrade**: old-dialect keys (`action`/`gate`/`failure`/`next`/`type`/`target`/`check`/`on_fail`/`set`/`capture`/`reviewers`/`version`), unknown keys, a `skill` missing `outputs`, `skill` + `judge: exit`, `judge: ai` missing `criteria`, a nonexistent `platform check` name, a `skill` or `commit`/`rollback` inside `parallel` — all of them fail **at load time**.

The old syntax (no `spec`) is still supported, but read-only compatible; when you touch an old workflow, migrate it to spec 3 while you're there. The mapping table is section 8 of `skills/workflow-ops/SKILL.md`.

## Where Verdicts Come From: only the platform can produce evidence

```text
run: platform check <name>   platform-provided checks; the exit code belongs to the platform
  repo_clean / repo_changed / agent_assets_changed / asset_valid
  revision_created / tests_pass / step_artifact
judge: ai + criteria         criteria library entries (7 built-in + <agent>/criteria/<name>.yaml)
judge: panel                 multi-Agent review panel, optionally cross_agent; falling short means FAIL, never self-assessment
judge: human                 the only verdict that can end up blocked
```

The old dialect's "a misspelled `check` name quietly turns into the model judging for itself" is gone: an unrecognized name is a load failure now. The criteria library gathers acceptance conditions into one place, so changing a criterion doesn't mean editing dozens of yaml files.

## Enforced by the Platform, Not Written in the YAML

```text
perimeter (per step)   after the action and before the judge, compare once against the real repo state:
                        definition changed (workflow.yaml sha differs)  → this round is invalidated
                        history rewritten (HEAD is not a descendant of the previous step) → this step FAILs
                        commit exceeds the writeset                     → this step FAILs
                        commit was not produced by this round           → this step FAILs ("unattributable", not an overrun)
verdicts are the platform's    exit codes / criteria verdicts / review verdicts are collected and written by the platform; the Agent only reads them
rollback on failure     a run ending in failed|aborted automatically undoes this round's changes:
                        tracked files restored from HEAD (diff saved first), new files moved to a quarantine directory rather than deleted,
                        history untouched, other people's half-finished work untouched
                        blocked is not rolled back (those changes are exactly what a human needs to see)
approval has a subject  writeset: human → only a human-signed approval produces the writeset
                        writeset: panel → a passing review signs the diff it actually looked at
```

So "may I commit, and which files" is not declared by the workflow author — the engine asserts it from the real repo state.

## Failure Semantics

```text
judge FAIL  → consume retry first (covers transient failures only) → then take branch.fail (backtracking, capped)
            → with neither, stop: this round is failed and the platform rolls back as a safety net
verdict value not among the branch keys → this step fails (never treated as a pass)
human undecided                         → blocked
a rolled-back run                       → aborted (rolled back, not committed), never reported as passed
max steps 500                           → failed
```

## Concurrency and Sub-workflows

- **Only one run per repository at a time** (since 0.1.111): the lock file lives in the git directory (`<git-dir>/cyber-agents-workflow.lock`), not in the work tree, so it never enters a commit and is never rolled back; failing to take the lock fails immediately and reports the holder (workflow / Session / pid / start time), no queueing. If the holder process is dead (local pid liveness probe) or on another machine and older than 6 hours → reclaimed as a stale lock.
- **Commit attribution**: the perimeter counts only revisions produced by this round's `platform commit` as its own; another commit showing up in the range is judged "unattributable" (another process acting in the same repository), not "overrun" — different responsible parties, different fixes.
- `parallel:` runs several steps at once and continues only if all succeed; **the judge stays at the outer level and runs only once**.
- Inside `parallel`, a `skill` is not allowed (a run has only one Session and they would fight over it), commit / rollback are not allowed (changing the baseline concurrently is impossible to reason about), and two steps may not declare the same `outputs`.
- `workflow:` runs a sub-workflow of the same Agent; recursion deeper than 5 levels is reported as a circular reference; sub-workflow nodes don't support `timeout`.

## Artifact Contract

- `outputs` are relative to this run's output directory; **files of the same name are cleared before running** (leftovers from a previous step don't count as delivered this time).
- There is exactly one rule for judging "delivered or not": scan from start to end for the first non-zero, non-whitespace byte. No sampling, no size checks; binary files (images, installers) count as delivered if non-empty.
- When command output exceeds 4MB, both head and tail are kept; the failure reason takes head + tail, never just one side.

## Design Background

v3.1 final: one node does one thing and is judged once; the judge only returns a verdict, routing is written in the workflow file, hard constraints belong to the engine. What it fixes is the most expensive problem of the old mechanism — **mistakes that made no sound** (a misspelled check name silently downgrading to the model judging itself, AI steps with no success signal and only self-reports to go on, approvals an Agent could write for itself). The design doc is at `sessions/attachments/<session>/工作流架构v3.1-定稿.md`, read only when changing the engine.
