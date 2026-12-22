---
name: diagnose
version: 3.1.0
category: meta
description: First reproduce the problem reliably, then locate the capability gap and root cause from real evidence, and finally decide repair / re_plan / inconclusive.
---

# Diagnose

Do not jump from a failure straight to a fix. First prove "what happened", then judge "why it happened", and only then decide the next step.

```text
Failure / Feedback
 ↓
Reproduce (reliably, separating flakiness from a capability defect)
 ↓
Observed vs Expected
 ↓
Evidence
 ↓
Capability Gap
 ↓
Root-cause Hypothesis
 ↓
Alternative Hypotheses
 ↓
Minimal Repair Layer
 ↓
Decision (repair / re_plan / inconclusive)
```

## Reproduction

Prefer replaying the failed task with the original input, parameters, and environment; record the actual output, the errors, and any difference in conditions.

**Read the scene first, then decide whether to re-run**: the execution trace of the round is already on disk (`sessions/traces/<sessionId>.<executionId>.jsonl`, see the Skill `trace-forensics` for how to read it) and tells you directly "which tools were called, which one failed, how many retries, how it ended". When a trace exists, use it as evidence — **do not re-run the same command chain "just to reproduce it"**: that costs a round and may disturb the scene.

- This can be done without modifying any Agent asset.
- When the problem cannot be reproduced reliably, mark `not_reproduced` / `inconclusive`; treating the error message itself as the root cause, or treating a flaky failure as a capability defect, is not allowed.

## Root-Cause Categories

- Goal: the goal or the success criteria are unclear
- Knowledge: knowledge is missing, stale, conflicting, or wrong
- Skill: the method is insufficient, or the method was executed wrongly
- Workflow: steps, ordering, branching, retries, or state design are wrong
- Gate: the acceptance rule is wrong, too strict, or lacks evidence
- Runtime: a model, tool, session, or execution capability misbehaves
- Environment: a dependency, permission, network, or filesystem problem

## Decision

Choose the next step based on evidence; never force `repair` just to keep the flow moving:

- **repair**: the current goal and direction still hold, the root cause is located, and it can be fixed within the current scope
- **re_plan**: a key assumption was refuted, the root cause shows a different asset mix is needed, or patching further cannot reach the bar
- **inconclusive**: the evidence cannot separate the candidate root causes, or the environment itself is unstable

## Rules

1. Every conclusion must have evidence; speculation may only be marked as a hypothesis.
2. State **Observed / Expected / Gap / Root Cause / Evidence** explicitly.
3. Consider at least one plausible alternative root cause; if they cannot be separated, propose the smallest verification experiment.
4. Prefer the smallest repair layer that explains the phenomenon, and avoid widening the scope of change.
5. Do not accept a root cause just because "the fix might work".
6. For Evolution, root-cause diagnosis must serve a verifiable improvement hypothesis, not the production of more changes.
7. `status: supported` is allowed only when observed, expected, gap, root_cause, and evidence are all non-empty; with insufficient evidence you must return `uncertain`.
8. `inconclusive` must not be promoted to success, and must not be used as an excuse to keep editing.
9. Output a structured object; do not output a natural-language conclusion only.

## Entry Mode (when called as the first step of `self-maintain`)

When the platform calls this Skill to run the first step of `self-maintain`, **do triage only** — write the result to disk as `intake.yaml`, then stop. The plan, the change, the verification, and the commit are executed by the flow's own steps; don't rush to do them here.

Triage answers "what kind of work is this", not "let's start fixing" (the criterion in one sentence: it lands here only if this round cannot produce a before/after comparison on the same yardstick; if it can — including learning a technique — it belongs to `self-evolve`):

```yaml
# intake.yaml — missing any field fails this step (criterion: criteria/maintain_intake.yaml)
kind: create | learn | repair
# create: what is currently blocked (the capability/asset to build); learn: which factual material is being added; repair: what will definitely reproduce before the change
baseline:
evidence:      # each entry carries its source: file:line / command output / commit / external source link
claim:         # exactly one: after this round, what observable thing will be different
not_measurable:   # why this round cannot produce a before/after comparison on the same yardstick (if it can, go self-evolve)
decided_against:  # why it is not either of the other two kinds (get the kind wrong and the whole flow is wasted)
```

The three kinds differ in how they gather evidence but produce the same thing:

```text
repair  reproduce the failure (command + output), locate the exact spot, state "it always reproduces before the change"
learn   find a traceable external source and state how it differs from the Agent's existing assets (rather than duplicating them);
        factual material only — learning "a technique", or needing to prove "it can do it right after learning", belongs to self-evolve
create  state the acceptance criteria and the blast radius: which existing behavior it touches, how to verify the new capability is really there
```

When the kind is unclear, mark `uncertain` and state in `decided_against` what evidence is still missing — **do not** pick one at random just to move forward.

## Output

```yaml
status: supported | uncertain
reproduction: reproduced | not_reproduced | inconclusive
observed: ...
expected: ...
gap: ...
root_cause: ...
evidence: [...]
alternatives: [...]
verification_experiment: ...
repair_layer: goal | knowledge | skill | workflow | gate | runtime | environment
decision: repair | re_plan | inconclusive
decision_reason: ...
```
