---
name: understand_goal
version: 3.0.0
category: meta
description: Turn user intent (including added or changed requirements) into an executable, verifiable Goal, with scope, constraints, success criteria, and capability impact spelled out.
---

# Understand Goal

Do not parrot the user's request. Turn the request into a Goal that downstream Agents can execute against and accept.

```text
User Intent / Requirement Change
 ↓
Objective
 ↓
Scope + Constraints
 ↓
Success Criteria
 ↓
Observable Evidence
 ↓
Structured Goal
```

## Must Be Explicit

- **Objective**: what is ultimately going to change
- **Scope**: what you may work on, and what you may not
- **Constraints**: resources, time, technology, compatibility, and the change boundary
- **Success Criteria**: what outcome counts as success, as measurable as possible
- **Evidence**: what real evidence should prove success

## Agent Improvement Tasks

When the request is about the Agent itself (adding or changing a capability), also make explicit:

- **Capability Gap**: the distance between the current capability and the target capability
- **Affected Assets**: which of the `agent.md` / `skills` / `knowledge` / `workflows` assets are involved
- **Preserved Capabilities**: which existing capabilities must stay unchanged

Do not interpret the user's request as being wrong; do not propose refactors that were not asked for and are not necessary.

## Rules

1. Do not mistake the means for the goal.
2. Do not accept vague judgments like "looks good" or "should work" as success criteria; convert them into observable outcomes.
3. When key information is missing, mark it `unclear`; do not invent it.
4. The output must be enough for Diagnose / Plan to continue without guessing the goal again.
5. `status: clear` is allowed only when objective, scope, success_criteria, and evidence are all non-empty.
6. Output a structured object; do not output a natural-language conclusion only.

## Output

```yaml
objective: ...
scope: [...]
constraints: [...]
success_criteria: [...]
evidence: [...]
status: clear | unclear
# Agent improvement tasks only:
capability_gap: ...
affected_assets: [...]
preserved_capabilities: [...]
```
