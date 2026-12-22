# Evolution evaluation log

Answers "have I actually gotten stronger?" with data.

```yaml
## EVAL-XXX

task_id: TASK-XXXX
change_id: PROP-XXXX | KNOW-XXXX | none
category: task | knowledge | skill | workflow | gate
baseline:
  metric: <metric>
  value: <value>
change: <what changed>
outcome:
  metric: <the same metric>
  value: <result>
  status: improved | unchanged | regressed | unknown
evidence: <Gate / test / artifact / user feedback>
next_action: reinforce | keep | revise | revert | research
```

Every conclusion must link back to a real task and real evidence; without baseline / outcome it cannot be called an improvement.
