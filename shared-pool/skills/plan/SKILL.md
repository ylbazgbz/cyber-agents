---
name: plan
version: 2.2.1
category: meta
description: Turn the Goal and the root-cause diagnosis into the smallest executable, verifiable Agent change plan.
---

# Plan

Plan is not a task list; it is a verifiable change hypothesis: **what changes, why it changes, what improvement is expected, and how to prove it.**

```text
Goal + Diagnosis
 ↓
Change Hypothesis
 ↓
Affected Assets
 ↓
Minimal Changes
 ↓
Risks / Regressions
 ↓
Verification Method
 ↓
Plan
```

## Every Change Must State

- `type`: agent | skill | knowledge | workflow
- `target`: the asset's name relative to its directory; do not repeat the `skills/`, `knowledge/`, `workflows/` prefix. The `agent` type is always `agent.md`
- `action`: create | modify | retire
- `reason`: why the change is needed
- `expected_improvement`: what is expected to improve
- `verification`: how to prove the change works

## Rules

1. Solve only the diagnosed problem; no drive-by refactoring.
2. Follow the minimal-change principle: modify existing assets rather than adding new ones; add a Skill rather than change a Workflow.
3. State explicitly which assets may be modified; Build must not cross this boundary.
4. Every change must map to at least one success criterion and piece of verification evidence.
5. State the risks and possible regressions; a change without a verification method must not enter Build.
6. In Evolution, produce a comparable Candidate; do not treat "the change is done" as "the capability improved".
7. `steps` describes the implementation order; `steps[].changes` must be an array of complete Change objects, not numeric indexes.
8. `risks` and `rollback` belong to the whole Plan; do not repeat them inside every Change.
9. **Identity is itself an asset**: when the Goal concerns this Agent's positioning / domain / identity — including "build yourself into a <domain> Agent" after creation — `changes` must contain an entry with `type: agent / target: agent.md` that rewrites Identity from the inherited generic wording into the domain wording. Change only the Identity section; keep the Self-Evolution section and the rest of the structure. When the Goal has nothing to do with identity, do not add this entry reflexively.

## Output

```yaml
steps:
  - id: step-1
    description: ...
    workflow: self-evolve
    changes:
      - type: skill
        target: video-editing
        action: create
        reason: ...
        expected_improvement: ...
        verification: ...
changes:
  - type: skill
    target: video-editing
    action: create | modify | retire
    reason: ...
    expected_improvement: ...
    verification: ...
benchmark: ...
risks: [...]
rollback: ...
```
