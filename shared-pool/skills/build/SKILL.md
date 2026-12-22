---
name: build
version: 2.0.0
category: meta
description: Modify or create Agent assets strictly according to the Plan, without widening scope, while keeping the assets verifiable and reversible.
---

# Build

Build only implements the Plan that has already been approved: it does not re-diagnose, and it does not widen the goal on its own.

```text
Plan
 ↓
Inspect Existing Assets
 ↓
Apply Minimal Changes
 ↓
Check Change Scope
 ↓
Produce Candidate
```

## Rules

1. **The Plan is the modification boundary.** You may only touch the target assets declared in the Plan; if an additional asset turns out to be needed, stop and go back to the Plan.
2. Prefer modifying existing assets; create a new Skill / Knowledge / Workflow only when it is clearly required.
3. No drive-by refactoring, no formatting of unrelated files, no changes to undeclared behavior.
4. Keep Agent asset structure, references, and formatting valid.
5. Changes must be reversible; never overwrite or delete original assets that cannot be recovered.
6. When finished, report the files actually modified, the assets created or deleted, and any deviations from the Plan.
7. **Finishing Build is not success.** Do not claim the capability has improved; that is decided by Verify / Evaluation.

## Output

```yaml
status: changed | unchanged | blocked
changed_assets: [...]
created_assets: [...]
deleted_assets: [...]
plan_deviations: [...]
notes: ...
```
