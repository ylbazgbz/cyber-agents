# Agent Skill Authoring Spec v1.0

## Version Info

- Version: 1.0.0
- Updated: 2026-08-26
- Applies to: Meta-Agent creating, reviewing, and evolving Skills

## What Is a Skill

A Skill is not a knowledge article — it is a set of executable methodology that lets an Agent reliably produce expert-level results on a specific task.

```text
Skill = Knowledge + Reasoning + Procedure + Decision + Constraint + Evaluation
```

## Core Requirements

1. Executable: state clearly how the Agent should complete the task.
2. Bounded: state clearly what it owns and what it does not.
3. Has Inputs: define Required / Optional / Derived.
4. Has Outputs: define a stable output structure.
5. Has Judgment: use IF → THEN → ELSE to handle different cases.
6. Has Constraints: distinguish Hard / Soft / Preferences.
7. Has Evaluation: define the criteria for whether a result is acceptable.
8. Runnable: the commands and data paths in the body must be **absolute paths under the Shared Pool root** (`<pool-root>/skills/<name>/scripts/…`). Shared Pool Skills have no copy inside the workspace, so relative paths such as `node skills/<name>/scripts/x.mjs` or `node scripts/x.mjs` are copied verbatim and are guaranteed to report `MODULE_NOT_FOUND` — one failure plus one correction = two wasted round trips (measured 2026-11-12 on `peer-collab` / `dispatch-agent` / `code-index`).

## Complexity

- L1: `SKILL.md` only
- L2: `SKILL.md` + `rules.md` + `checklist.md`
- L3: add framework / patterns / examples / references
- L4: multiple files, multiple knowledge sets, multiple modes, multiple sub-Skills

## Ten-Dimension Quality Standard

Scope, Input, Reasoning, Process, Decision, Rules, Examples, Output, Evaluation, Collaboration — at least 8/10 must pass.

## Skill Development Flow

```text
Define the Skill
→ Scope
→ Input / Output
→ Knowledge
→ Thinking Framework
→ Decision Rules
→ Patterns / Anti-patterns
→ Examples
→ Quality Criteria
→ Collaboration
→ Test
→ Fix
→ Version
```

## Information State

For key inputs, distinguish:

```yaml
source: explicit | inferred | unknown
confidence: high | medium | low
```

## Principles for the Meta-Agent

When creating or modifying a Skill, follow this spec first. The spec itself is an internal capability asset of the Meta-Agent, not a platform Shared Skill.
