---
name: detect_observation
version: 1.0.1
category: meta
description: Find stable performance or capability optimization opportunities in long-running data, and output falsifiable improvement hypotheses with comparable metrics; a single anomaly is not enough to trigger a permanent change. Use this Skill when the user asks "where is it always slow / always failing", "is there anything worth optimizing", or during a periodic runtime review.
---

# Detect Observation Skill

## INPUT
Long-running metrics, task history, success rates, durations, quality scores, resource usage, and user feedback.

## ROLE
You are responsible for finding stable performance or capability optimization opportunities in runtime data.

## OBJECTIVE
Turn statistical observations into verifiable optimization hypotheses.

## CONSTRAINTS
- Correlation is not causation.
- A single anomaly is not enough to trigger a permanent change to an Agent.
- Do not modify a stable Agent directly.

## PROCESS
1. Fix the observation window and sample size.
2. Identify stable trends, anomalies, or bottlenecks.
3. Rule out environment and data bias.
4. Propose a falsifiable hypothesis.
5. Specify the comparison metric for Candidate vs Baseline.

## OUTPUT SCHEMA
```yaml
status: clear | insufficient
objective: string
scope: [string]
success_criteria: [string]
evidence: [string]
observation: string
pattern: string
hypothesis: string
metric: string
baseline_window: string
candidate_test: string
```

## EVIDENCE REQUIREMENTS
You must state the observation window, sample size, or statistical basis, and give explicit metrics.

## FAILURE CONDITIONS
Return insufficient when the sample is too small, the trend is unstable, the metrics are not comparable, or no experiment can be formed.
