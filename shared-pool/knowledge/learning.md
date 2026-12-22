# Learning Evidence

Records whether knowledge actually holds up once it has been used.

## Core Principle

> Knowledge written into the Wiki ≠ the Agent has learned it; knowledge only earns validity evidence after it is applied in a task and its outcome is observed.

## Entry Format

```yaml
## LEARN-XXX
knowledge_id: <Knowledge identifier>
task_id: <TASK id>
trigger: self-learn | user-correction | audit
claim: <the knowledge claim being applied>
application: <how this task used it>
baseline: <baseline>
outcome:
  status: success | partial | failure | unknown
  evidence: <task artifact / Gate / test / user feedback>
correction: <if it failed, what the correction should actually be>
confidence_delta: + | 0 | -
next_action: reinforce | revalidate | revise | deprecate | research
```

## Evidence Rules

1. It must be tied to a real TASK.
2. `unknown` must not be counted toward "knowledge valid" statistics.
3. When the same knowledge fails repeatedly, lower its confidence and trigger revalidate / revise.
4. A new knowledge item's first use counts only as candidate; it may enter validated only after effective validation.
5. Record the applicability conditions tied to the task context.
