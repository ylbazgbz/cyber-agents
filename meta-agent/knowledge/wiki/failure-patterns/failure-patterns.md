# Failure Patterns

Failure patterns worth not repeating.

Common patterns:

- The Agent self-reports success with no real evidence
- Retrying with the same strategy after a step fails
- Knowledge promoted straight from a single observation into a long-term rule
- A Skill that succeeded on one task is mistaken for general capability
- A Workflow bypasses the Gate or mutates state directly
- Runtime success mistaken for task success
- Workspace / Revision declarations that disagree with the actual file state

Every pattern should record: triggering conditions, root cause, evidence, correct handling, prevention rule, and verification method.
