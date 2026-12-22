---
name: self-improve
version: 3.4.0
category: meta
description: Starting from a failure, correction, repetition, or new goal in a task, analyse the capability gap, form an Evolution Plan, and after human approval change agent.md / gene.local.md / skills / knowledge / workflows (the platform core gene.md lives in the Shared Pool, not in the Agent workspace), then complete verification and a Git commit.
---

# Self-Improve

For Agent self-evolution: find the problem → analyse → plan → human approval → change the five asset classes → verify → Git commit → return to the original task.

```text
Analyze → Plan → Human Approve
        → [Baseline] → Apply → Verify → [Evaluate]
        → Git Commit → Report

The two steps in [ ] run only when the change is quantifiable; see Step 4 / Step 7.
```

This Skill owns "how to evolve yourself"; it does not decide every evolution direction for the Agent.

## Owns / does not own

```text
Owns      Decide whether it is worth landing · analyse which asset class the gap belongs to · output a Plan that can be approved as-is
        after approval, change only the five asset classes · freeze a Benchmark and compare on the same yardstick when quantifiable · three-layer verification · one commit + a report
Does not  change .agent/ / permissions / keys / Runtime config / platform code · change other Agents' Workspaces
        change long-term assets without approval · force a Benchmark onto unquantifiable changes · dress one-off problems up as long-term capability
```

## Inputs

```text
Required  goal (what is to be solved), evidence (the failure / correction / repetition that triggered it)
Optional  candidate_paths (possibly relevant asset paths), success_criteria (the observable result the user expects)
Derived   trigger_type, asset_scope — derived in Step 1
```

## When to enter the self-evolve Workflow

For ordinary evolution, prefer using this Skill to do the analysis, plan, change, and verification on your own. When you need stricter steps, Gates, a Benchmark, or auditable execution, go into the `self-evolve` Workflow — it only executes an evolution plan that is **already settled**, and does not decide for the Agent whether to evolve.

**Choosing between them comes down to one question: can you write a "before/after comparison on the same yardstick" for this round?** If you can → `self-evolve`; if you can't → `self-maintain`.

- `self-evolve` (directory `workflows/self-evolve/`) — five triggers: runtime error / successful experience / long-term observation / new user requirement / **learning a method**. They differ only in how evidence is gathered at the entry step; the main line after that is identical. The four old `evolve-from-*` plus `evolve-agent` have been merged in — **stop choosing a workflow by source**.
- `self-maintain` (directory `workflows/self-maintain/`) — creating new assets / filling in factual material / fixing deterministic defects; the old `create-agent` / `learn-agent` / `repair-agent` have been merged in.

**Learn spans both, split by output**: learning a "method" (after learning you get a class of tasks right, where before the change you got them wrong or couldn't do them, so you can produce a comparison) → `self-evolve`; merely "filling in factual material" (before and after is just a 0→1 existence check) → `self-maintain`. If unsure, see whether you can write the comparison; if you can, go to evolve.

## Entry mode (when called as the first step of `self-evolve`)

When the platform calls this Skill to run the first step of `self-evolve`, **do only the Step 1 triage**, write the result to `intake.yaml`, and stop — the baseline, plan, change, verification, and commit that follow are executed by the workflow's own steps; don't grab that work in this step.

```yaml
# intake.yaml — four fields; miss one and this step fails (criteria criteria/intake_complete.yaml)
trigger: error | experience | observation | requirement | learn
evidence:      # every entry carries its source: file:line / command output / commit / trace / a run-data time window
hypothesis:    # exactly one, falsifiable: "remove X and Y goes from A to B"
acceptance:    # what counts as success; it must line up with the B in hypothesis
baseline:      # what serves as the baseline: error = it necessarily reproduces before the change; experience/observation = the current metric; requirement = existing behaviour; learn = the record of same-class tasks that went wrong or could not be done before the change
```

The five triggers gather evidence differently but produce the same thing:

```text
error         reproduce the failure → locate the exact file and line        baseline = necessarily fails before the change
observation   check run data → give statistics and a time window            baseline = the metric's current value
experience    extract a repeated pattern → cite N successful instances      baseline = current success rate on same-class tasks
requirement   analyse the impact surface and compatibility boundary → list the affected existing contracts  baseline = relevant existing behaviour
learn         establish where the old behaviour went wrong or fell short on that class of task → learn/patch the method  baseline = the actual result on same-class tasks before the change
```

## Overall flow

```text
1. Analyze        What is the problem? Which asset class? Is it worth it?
2. Plan           exact paths + changes + how to verify + quantifiable or not
3. Human Approve  no touching assets without approval
4. [Baseline]     freeze the Benchmark, record the pre-change score
5. Apply          change only the paths listed in the Plan
6. Verify         structure + consistency + behaviour retest
7. [Evaluate]     retest the candidate on the same Benchmark and compare
8. Commit         stage only the Plan paths; report, then return to the original task
```

The two steps in `[ ]` run only when the change is quantifiable. Whether it is quantifiable is declared by the Agent in the Plan and confirmed at human approval; if you can't tell, treat it as not quantifiable.

## Step 1: Analyze

Change no assets; answer four questions:

```text
1. Is it a long-term capability problem?   Recurring? Likely to happen again? A capability problem rather than an environmental fluke?
2. Which asset class is the gap in?        missing method → skills; missing fact → knowledge;
                          unstable process → workflows; inconsistent behaviour → agent.md;
                          pits this domain keeps stepping in → gene.local.md (next section; highest bar)
3. What is the minimal change?        If one file can change, don't change three; if one section can be added, don't rewrite the whole Skill
4. What happens if we don't?          keep improvising workarounds, repeat the failure, get corrected by the user again and again
```

Output: `root_cause` (one-line root cause), `asset_scope`, `worthiness` (worth it / not worth it / unsure); when running as the `self-evolve` entry, also hand in `intake.yaml` (see "Entry mode" above)

Decision:

```text
One-off, environmental fluke, no reuse value → change no assets; write experience/improvement-backlog.md if needed; return to the original task
Worth it but evidence is thin               → get the minimal validation first or ask the user; don't change assets directly
Worth it and evidence is sufficient         → go to Plan
```

## Step 2: Plan

The output must use the numbered structure below, so a human can approve or reject without asking anything further:

```markdown
## Evolution Plan

1. 🎯 **Problem**: <one line> (trigger: failure / repetition / correction / new-goal / inefficiency / environment-change)
2. 🏁 **Goal**: <one line>
3. 📝 **Change**: `<path>` — <one line>
4. 📝 **Change**: `<path>` — <one line>
5. ✅ **Verify**: structure + consistency + <how behaviour is retested>
6. 📊 **Measure**: quantifiable → freeze `evaluation/<name>` and compare before and after; not quantifiable → <one line saying why>
7. ⚠️ **Risk**: <one line; write "none" if there is none>

If that looks right, reply "approve" and I'll make the change; to adjust, say "change 3".
```

Output constraints:

```text
15 lines maximum
one item per line, no long paragraphs
change items must carry exact paths
use the emoji set above; don't invent any and don't omit any
item 1 must carry its trigger prefix
item 6 must give a conclusion, never left empty; if unsure write "not quantifiable"
compress "is it worth it" into the problem/goal; don't expand it separately
don't expand internal reasoning or the full evidence
write "none" when there is no risk; never leave it empty
```

Plan rules:

```text
one Plan solves one main problem only
minimal change first
no hidden extra changes
don't modify paths that aren't listed in the Plan
when unsure, ask first instead of changing first
high-risk changes (agent.md, deleting assets, anything permission-related) must be flagged explicitly
```

## Step 3: Human Approve

Show the Plan in full and wait for the user to say explicitly "approve / OK / go ahead". What gets approved is **this specific Plan**, not the act of "you may continue".

None of the following count as approval:

```text
the user did not respond · "use your judgement" · the Agent deciding for itself that "it should be fine"
a vague yes to a similar change in an earlier task · approval of an older version of the Plan
```

The approval invariant:

```text
any change to the Plan (paths, scope, goal, verification method) voids the existing approval immediately;
you must show it again and ask for approval again; an old approval must not cover a new Plan, and you must not "change while going".
```

Decision:

```text
approved         → Apply
rejected         → change no assets; you may write it into the backlog marked "rejected"; return to the original task
asks for changes → update the Plan and request approval again
```

## Step 4: Baseline (quantifiable only)

It must be done **before changing anything**, otherwise there is nothing to compare against.

```text
1. Pick / build a Benchmark
   existing → use it as-is, confirm frozen: true
   new → first verify that it really separates good from bad, then freeze it (frozen: true)

2. Record the pre-change capability score
   write it to evaluation/<name>/result-baseline.yaml
   for revision use git rev-parse --short HEAD
```

The Benchmark file format and the available checks are in `evaluation/README.md`.

Rules:

```text
a frozen Benchmark must not be changed again during this evolution; if it changes, scrap it and start over
the Benchmark and Evaluator must be identical for baseline and candidate
semantic reviewers are noisy: record the fluctuation across repeated scores, and the improvement must be clearly larger than the noise to count
```

Skip this step when the change is not quantifiable — item 6 of the Plan already states the reason.

## gene governance (platform core / local layer)

The gene has two layers with **different ownership** — this changed on 2026-11-03:

```text
gene.md        platform core (one copy platform-wide, at the root of the Shared Pool: <data root>/shared-pool/gene.md, ≤700 characters)
               holds only axioms that are true for every action; it travels with no Agent and should not appear in any Agent workspace
               changing it = changing platform-wide axioms: needs human approval; after the change every Agent reads the new version next turn

gene.local.md  local layer (written by this Agent itself, optional, ≤300 characters)
               holds only principles that are true for every action in this domain; not preset, and costs no budget if it doesn't exist
```

Every turn the platform injects them in "core → local layer" order and states in the local layer's heading that "the core wins on conflict", so the local layer **cannot**:

```text
restate a sentence from the core             → rephrasing it is still repetition; costs budget and adds no capability
declare the core inapplicable / redefine it  → domain habits must not weaken a hard boundary (stricter than the core is fine, looser is not)
add a new cross-domain axiom                 → that's platform core; needs human approval and one single version platform-wide
write numbers, thresholds, tool names, commands, parameters → that's the "domain hard rules" in agent.md or a skill's parameter table
write a one-off task's procedure or the history of an incident → that's the content of experience/ or a skill
```

Admission (only write when all three hold; once written, apply rule 2 to strip the numbers and restate it once more):

```text
1 Reusable     recurs in this domain (≥2 times) and will still hold the next time it comes up; not a patch for a one-off incident
2 A principle  the sentence still holds after removing numbers, tool names, parameters; written as a "must / must not" judgement; no how-to
3 Not duplicate no clause in the platform core or the existing local layer can be applied directly
```

One line decides where it goes: **if the sentence still holds after the numbers are removed → a principle, into the local layer; if it doesn't → a parameter, into `agent.md` or a skill**.
Neither `gene.md` nor `gene.local.md` contains things like "≤N seconds / N times / a threshold": the gene sets judgement, and parameters are carried by domain assets.

Budget: the local layer is ≤300 characters (the platform counts the **injected body**; comments and markers don't count); going over makes the prefix reply "over by N/300" instead of silently truncating.
`common/tests/gene.test.ts` in `npm test` guards three things: the platform core is ≤700, the pool copy takes precedence over a leftover copy in the workspace, and the upgrade never touches the local layer.

**The core gene is outside what this Agent may change**: it is not in `ASSET_PATHS` (`git_commit` rejects the whole thing), and it should not exist in the workspace either.
To change the core, go through the platform side: after human approval, change the copy in the Shared Pool (locally `<data root>/shared-pool/gene.md`, effective platform-wide next turn),
and also sync `shared-pool/gene.md` in the platform repository (without syncing, the next `pool upgrade` will treat it as "modified locally" and report a conflict awaiting merge).
Only when the same guideline shows up in the local layer of ≥2 Agents should you consider promoting it into the platform core (it squeezes the budget, so merge and compress first).

The local layer is **not** in `self-upgrade`'s upgrade scope (not in `UPGRADE_ROOTS`) and is always this Agent's acquired asset.

## Step 5: Apply

Allowed: `agent.md`, `gene.local.md`, `skills/**`, `knowledge/**`, `workflows/**` (the platform core `gene.md` is not here: it lives in the Shared Pool, and changing it goes through human approval + the platform side)
Forbidden: `.agent/**`, the platform repository, other Agents, keys and credentials, paths outside the Workspace

Preconditions (don't start if any fails):

```text
1. git rev-parse HEAD                             # note the base revision
2. git status --porcelain -- <each of the Plan's paths>     # must be empty
   non-empty → stop, tell the user to commit or stash first, then ask for approval to execute again
```

Why it must be clean: only if the Plan paths have no diff before you touch them does the later diff come 100% from this Evolution, and only then can a rollback avoid overwriting the user's existing modifications.

Rules:

```text
change only the paths listed in the Plan; on any substantive deviation, stop and request approval again
any change to the Plan voids the approval

right after editing, record changed_paths:
  compare git status --porcelain against the clean baseline to get this run's added / modified / deleted path set
  → this is the only range you may stage and roll back
  → if a path outside the Plan appears, stop immediately and roll back by changed_paths

Verify first, don't Commit straight away
```

## Step 6: Verify

All three layers are mandatory; for details you may reuse the `verify` Skill.

```text
Structure    frontmatter / workflow.yaml parse, paths are valid, Skill names match their directories
Consistency  does agent.md have the added / removed Skills and Workflows in sync, do the references exist,
        are there same-name collisions, were files outside the Plan changed by accident
Behaviour    retest preferably with the original scenario that triggered this evolution (re-run the original task / workflow smoke test / minimal example for a new Skill)
```

Structure / consistency happen on the spot; **the behaviour retest has to wait for the next turn** — the Runtime Session is rebuilt at the start of each turn:

```text
agent.md / skills / gene changes → at the start of the next turn the platform rebuilds the Runtime Session and reads the new assets
                            (after gene.local.md is added or changed, the next turn of this session carries the new local layer;
                              the platform core in the Shared Pool changes the fingerprint too, again effective next turn)
knowledge / workflows changes    → the model reads the files on the spot, so they are already in effect

Able to keep talking      → report the behaviour result after retesting in the next turn
This turn is the last one → write truthfully "structure / consistency passed, behaviour to be confirmed next turn"
```

Do not retest against the old assets just to tick the behaviour box — that verifies the pre-change capability.

Decision:

```text
passed → if quantifiable go to Evaluate (Step 7), otherwise straight to Commit (Step 8)
failed → roll back only this run's changed_paths: tracked files via git restore -- <changed_paths>,
       newly added untracked files deleted outright; git restore . / git checkout . / git reset --hard are forbidden
       → report the failure reason; do not produce an Evolution commit
```

## Step 7: Evaluate (quantifiable only)

Retest the candidate on **the same** Benchmark, write it to `evaluation/<name>/result-candidate.yaml`, then compare.

```text
candidate mean > baseline mean, and Δ ≥ promotion.minDelta
no single-task regression beyond promotion.maxAllowedTaskRegression
no deterministic check failures (requireNoDeterministicFailure)
```

Decision:

```text
all three hold → verdict: improved → Commit
any one fails  → verdict: regressed / inconclusive
             → no Commit; go back to Plan and redesign, or roll back by changed_paths
```

A critical regression always blocks a "success" conclusion; a good overall mean must never hide a single failure. For the details reuse the `evaluate` Skill.

## Step 8: Git Commit + Report

Before committing: `git status --porcelain`, then check each changed path back against the Plan. Anything not in the Plan means stop, roll those paths back first, and request approval again.

Commit: **stage only the exact paths listed one by one in the Plan**, no directory-level whitelists.

```text
git add -- <paths from items 3~n of the Plan>        # one per line, e.g. git add -- agent.md

banned  git add -A / git add . / git add -- agent.md skills knowledge workflows
      ↑ a directory-level whitelist stages the user's other uncommitted changes in those directories too

check  git diff --cached --name-only must match the Plan's path set exactly (additions and deletions both count)
      any extra path → git restore --staged -- <the extra path>, then go back to the Plan and reconfirm
```

Commit message:

```text
self-evolve: <one-line goal>

trigger: failure / repetition / correction / new-goal / ...
problem: ...
changes: <list of Plan paths>
verify: ...
```

After committing, report with the numbered structure below, kept within 20 lines:

```markdown
## Evolution complete

📦 **Commit**  `<short-hash>` (<n> files, +<add>/-<del>)

📝 **Changes**
1. `<path>` — <one line on what changed>
2. `<path>` — <one line on what changed>

✅ **Verification**
1. Structure PASS — <one line of evidence>
2. Consistency PASS — <one line of evidence>
3. Behaviour PASS / INCONCLUSIVE — <one line of explanation>
4. Measurement — `evaluation/<name>` baseline <score> → candidate <score> (only when quantifiable; otherwise omit the whole line)

👉 **Next** (reply with a number to continue)
1. <action>
2. <action>

🔄 **Takes effect**  next turn of this session.
```

Report constraints:

```text
20 lines maximum
one file change per line, numbered
use the emoji set above; don't invent any and don't omit any
at most 4 verification items, one per line
Next must be numbered, allowing the user to reply with just a number
don't dump the full verification log, restate requirements, or add unnecessary boundary notes
details belong in the Git commit, in files, or in artifacts — not piled into the chat reply
```

## Hard Rules

1. No Apply without explicit human approval.
2. An approval is valid only for the current version of the Plan; once the Plan is modified, the original approval is void and approval must be obtained again.
3. Modify only `agent.md`, `skills/`, `knowledge/`, `workflows/`.
4. Before Apply, confirm the Plan paths are clean; if they already have uncommitted changes, have the user commit or stash first.
5. Stage path by path only: `git add -- <path>`. `git add -A` / `git add .` / directory-level whitelists are banned.
6. Roll back only this run's changed_paths; `git restore .` / `git checkout .` / `git reset --hard` are banned.
7. No Commit unless verification passes.
8. Quantifiable changes must be proven with a Benchmark / Baseline: freeze the Benchmark, record the Baseline, and retest with the same Benchmark after the change. Never edit the frozen Benchmark in the same round to inflate your own score.
9. When a change is not quantifiable, skip the Benchmark, but state the reason in item 6 of the Plan; if unsure, treat it as not quantifiable.
10. A critical regression always blocks a "success" conclusion; a good overall mean must never mask a single failure.
11. Never delete or weaken your own self-evolution entry point: the Self-Evolution section of `agent.md` and `skills/self-improve/`.
12. Don't dress one-off problems up as long-term capability.
13. Don't modify `.agent/`, permissions, keys, platform code, or other Agents.
14. After the Evolution is done, return to the original user task.
15. A regression found after committing: `git revert`, and record the reason.

## Output

Internal state, not shown to the user directly; what the user sees is the "Evolution Plan / Evolution complete" template above.

```yaml
status:       applied | rejected | not_worthy | failed
trigger_type: failure | repetition | correction | new-goal | inefficiency | environment-change
root_cause:   <one line>
measurable:   true | false
changes:      [<path>, ...]                      # paths approved by the Plan
verify:       {structure, consistency, behavior} # each pass | fail | not_possible
benchmark:    <name>@<version> | null            # null when measurable: false
scores:       {baseline, candidate, delta}       # same as above
verdict:      improved | regressed | inconclusive | not_measured
commit:       <hash or null>
next:         return to the original task | awaiting approval | rolled back
```

## Done criteria

```text
You spotted an opportunity worth evolving, and did not dress a one-off problem up as long-term capability
There is a Plan and explicit approval before changing anything; approval is obtained again after any Plan change
Plan paths are clean before Apply; only the five asset classes are changed
Only Plan paths are staged / rolled back, with no collateral damage to other uncommitted changes
Quantifiable: the Benchmark is frozen, baseline and candidate use the same yardstick, and it only Commits when the bar is met
Not quantifiable: the reason is stated in the Plan
Verification covers structure / consistency / behaviour; failures can be rolled back
You did not delete your own self-evolution entry point, and returned to the original task when done
```

## Collaboration

Previous: any ordinary task's end-of-task self-check, user corrections, failure reviews, noticing a trigger.

Next: `verify` (verification), `evaluate` (comparing Benchmarks when quantifiable), Git commit, return to the original task.

Parallel: `diagnose`, `plan`, `build`, `repair` may be used as sub-capabilities, but this Skill owns the final path scope, approval, and commit constraints.

Version history is in `CHANGELOG.md` in the same directory.
