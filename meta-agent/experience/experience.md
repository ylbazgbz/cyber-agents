# Experience

Transferable rules distilled from projects. One entry per section, appended over time.

## Usage rules

- Record rules in the shape "problem → cause → fix → prevention".
- Lifecycle: `draft` → `validated` → `deprecated`.
- A correction entry that came out of user feedback is marked validated straight away.

## EXP-004: Content-generation tasks should search from several angles and then filter, not walk through one figure after another

- Source: TASK-20260827 (generating posts about tech figures)
- Status: validated
- Category: pattern
- Rule:
  - Problem: searching each figure's latest posts one by one is slow, and easily misses events that span several figures
  - Cause: searching per person misses the whole picture of several figures speaking up on the same topic
  - Fix: scan the whole topic first, then deep-search the most valuable posts
  - Prevention: for content-generation tasks, search by topic first and follow up per person afterwards
- Related: [[skills/search/SKILL.md]]

## EXP-001: Two parallel execution entry points inevitably let Gates get bypassed

- Source: TASK-0001 (mechanism review)
- Status: validated
- Category: pitfall
- Rule: when an entry point exists without a Gate, automated runs easily bypass the judge; any new entry point must state its Gate relationship and default to the controlled entry point.

## EXP-002: A config written in two places always drifts

- Source: TASK-0001
- Status: validated
- Category: pattern
- Rule: the same config may have only one source, so default values never drift between scripts.

## EXP-003: A rework repair round must keep its session context

- Source: TASK-0001
- Status: validated
- Category: correction
- Rule: multi-round repair must reuse the same Session, otherwise the Agent loses the context from the previous round.
