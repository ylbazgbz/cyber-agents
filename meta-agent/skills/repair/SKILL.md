---
name: repair
version: 1.0.0
category: meta
description: When the root cause is confirmed and the plan still holds, fix the Candidate with the smallest possible change and verify again.
---

# Repair

Repair is not a re-development, and it is not a re-plan.

```text
Confirmed Cause
 ↓
Minimal Fix
 ↓
Scope Check
 ↓
Verify
 ↓
Re-evaluate
```

## Rules

1. Fix only the confirmed cause of the failure.
2. Do not change the current Goal, Success Criteria, Benchmark, or core Plan unless evidence shows the problem is in them; in that case return `re_plan`.
3. Prefer modifying the current Candidate, keeping the identity and context of the same Attempt.
4. No drive-by refactoring, unrelated optimization, or out-of-scope changes.
5. After the fix you must re-run Verify and Evaluation; the Agent cannot self-report a successful repair.
6. If the fix introduces a new problem, exceeds the Plan's scope, or the cause is not backed by evidence, stop and return `re_plan` or `inconclusive`.

## Output

```text
What was changed
Why this is the minimal fix
What it verifies
```

It must be possible to trace Failure Evidence → Root Cause → Repair → Verification end to end.
