---
name: replan
version: 2.0.0
category: meta
description: Revise the original plan when execution drifts away from expectations — change only the steps that went stale, keep the parts that still hold, and write the new verification method down. Use this Skill when diagnose calls for re_plan, when a step is refuted but the goal still holds, or when a scope change by the user makes the original plan unworkable.
inputs:
  - The original Plan (each step's hypothesis and verification method)
  - Failure evidence: which step, what happened, the command output
outputs:
  - The revised Plan (which steps changed, why, and why the rest did not)
  - The new verification method and acceptance criteria
dependencies:
  - The conclusion from diagnose (root cause, whether to re_plan)
next_skills:
  - plan
  - build
  - repair
---

# Replan

## 1. What It Is / Is Not

```text
Responsible    revise "how to do it" while the goal still holds
Not responsible  re-diagnosing the root cause (hand to diagnose) · editing assets directly (hand to build / repair) · using the occasion to widen scope
```

## 2. When Replanning Is the Right Call

```text
the goal is unchanged, but a step's hypothesis was refuted / is unworkable / costs more than expected  → replan
the root cause is not pinned down yet and you merely "tried it and it didn't work"                  → go back to diagnose, don't revise the plan
the goal itself changed (the user changed the requirements)                                         → re-run understand_goal / plan
the approach is right and only the execution slipped (a typo, a bad command)                        → just redo that step, that is not a replan
```

## 3. Steps

1. **Write down the failing cell**: which step, what was expected, what actually happened (paste the command and output, not "it felt wrong").
2. **Locate the stale assumption**: is it "this premise does not hold", or "this method is not viable in this environment".
3. **Change only the affected steps**: keep the rest as they are and mark them `unchanged` in the plan, so the blast radius is obvious at a glance.
4. **Add the new verification method**: change the method and you must change the yardstick; do not accept the new approach with the old criteria.
5. **Get approval again**: the plan changed, so the earlier approval is void (a hard rule, not process fastidiousness).

## 4. Hard Constraints

- Do not smuggle in changes that are not in the plan (drive-by refactoring makes this round's conclusion unattributable).
- Do not throw over the whole plan because of one failure (that is starting from scratch and loses the parts already verified).
- If two replans later it still does not work → stop, hand the blocker, the known results, and the missing conditions to a human; do not keep trying.

## 5. Acceptance

- You can state clearly "which steps changed, why, and why the rest stayed".
- Every step has a re-runnable verification method, not "it looks fine now".
- The failure evidence is still kept (you need it for a rollback or another failure).

## 6. Collaboration

Previous: `diagnose` (decides re_plan). Next: human approval → `build` / `repair` → `evaluate`.
