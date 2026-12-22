---
name: verify
version: 2.1.0
category: meta
description: Verify the result with independent, traceable real evidence, distinguishing Pass, Fail, and Inconclusive; never accept an Agent's self-reported success.
---

# Verify

Verify judges whether the result holds, not whether "I finished making the change".

```text
Expected / Success Criteria
 ↓
Inspect Actual Result
 ↓
Run Independent Checks
 ↓
Collect Evidence
 ↓
Compare
 ↓
PASS / FAIL / INCONCLUSIVE
```

## Evidence Priority

Prefer evidence that can be judged mechanically: tests, builds, scripts, command output, file structure, git diff, metrics, and real artifacts. Subjective quality needs an explicit evaluation standard, method, and source.

## Rules

1. Do not accept the Agent's own statement as the sole evidence.
2. Verification must target the Success Criteria, not merely check that a file "exists" or that the change is "done".
3. When Before / After can be compared, compare them; when it cannot, record "not compared" explicitly and do not pretend there was an improvement.
4. For Evolution verification, prefer replaying the original scenario that triggered the evolution; Benchmark / Baseline is not mandatory.
5. The verifier must not substitute "the change I just made" for independent verification.
6. `inconclusive` means the evidence is insufficient and must not be promoted to `pass`.
7. Every conclusion must record evidence, method, and result so it can be traced.
8. When a regression is found, name the regression explicitly; never let overall success hide a critical failure.

## Evolution Verification Mode

When the object of verification is a change to Agent assets (`agent.md` / `skills` / `knowledge` / `workflows`), cover at least:

```text
Structure:
  YAML / frontmatter parses
  workflow.yaml passes Workflow validation
  paths and references are valid

Consistency:
  agent.md is in sync with assets added / deleted
  references between assets exist
  no files outside the whitelist were touched

Behavior:
  replay the original task or scenario that triggered this evolution
  smoke-run the modified Workflow
  run the new Skill on a minimal example
```

When behavior cannot be re-tested, you must output:

```text
behavior: inconclusive
reason: the original scenario cannot be replayed this time
required_follow_up: user confirmation later
```

## Output

```yaml
status: pass | fail | inconclusive
criteria:
  - criterion: ...
    result: pass | fail | inconclusive
    evidence: ...
    method: ...
regressions: [...]
summary: ...
```
