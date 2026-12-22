# Evolution Evaluation Records

Using data to answer "did I actually get stronger".

## Rules of Use

- Every data point must link back to a real Task / Gate / test / user feedback.
- An improvement must have baseline → change → outcome; otherwise it is only a modification, not getting stronger.

## Data Point Format

```yaml
## EVAL-XXX

task_id: TASK-XXXX
change_id: PROP-XXXX | KNOW-XXXX | none
category: task | knowledge | skill | workflow | gate
baseline:
  metric: <metric>
  value: <number or explicit state>
change: <what changed>
outcome:
  metric: <the same metric>
  value: <result>
  status: improved | unchanged | regressed | unknown
evidence: <Gate / test / artifact / user feedback>
next_action: reinforce | keep | revise | revert | research
```

## 2026-08

- Tasks: 1 (TASK-0001 mechanism review and alignment fixes)
- User correction rate: 100% (1/1; that task required fixing everything)
- Critical first-pass rate: N/A
- Improvement Rate: N/A
- Regression Rate: N/A
- Knowledge Validation Rate: N/A
- Knowledge Failure Rate: N/A
- Notes: historical record of the prototype end-to-end loop; baselines must be established from real tasks going forward.
