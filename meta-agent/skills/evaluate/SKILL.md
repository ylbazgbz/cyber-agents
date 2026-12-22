---
name: evaluate
version: 2.0.0
category: meta
description: Decide whether the result meets the bar based on Success Criteria and real evidence, and give a traceable conclusion.
---

# Evaluate

Evaluate is a decision, not a feeling. The judgment must rest on the evidence produced by Verify.

```text
Goal
 ↓
Success Criteria
 ↓
Evidence
 ↓
Compare Expected vs Actual
 ↓
Pass / Fail / Inconclusive
 ↓
Decision + Reason
```

## Rules

1. Every Success Criterion must have corresponding evidence.
2. When evidence is missing the answer can only be `inconclusive`; never guess a pass.
3. For improvement tasks, focus on Before / After; for Evolution, compare the Baseline / Candidate of the same Benchmark.
4. Any critical regression must block a "success" conclusion, even if the overall metric improved.
5. Distinguish "implementation is complete" from "the goal is achieved": the former is not evidence of the latter.
6. The conclusion must state the metric, the delta, the evidence, and the remaining risk.

## Benchmark Conventions

For Evolution, the Baseline / Candidate comparison relies on the `meta-agent/evaluation/` conventions:

- Conventions and available deterministic checks: `evaluation/README.md`
- Template: `evaluation/_template/benchmark.yaml`
- On disk: `evaluation/<name>/benchmark.yaml` (the one used for version comparison must be `frozen: true`), `result-baseline.yaml`, `result-candidate.yaml`

Rule: once a Benchmark is frozen it must not change for the rest of this evolution — if it changes, void it and start over; the Evaluator must be identical for baseline and candidate; the improvement must be clearly larger than the noise (about ±3 points for semantic review), otherwise write `inconclusive` in the conclusion, not improved.

## Output

```yaml
status: pass | fail | inconclusive
score: ...
baseline_score: ...
delta: ...
criteria: [...]
regressions: [...]
evidence: [...]
reason: ...
```
