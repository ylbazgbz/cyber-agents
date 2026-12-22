# Binary Division of Labor: Agent Executes, Script Judges

## Source

- Origin: the step-by-step pipeline of wechat-public-agent.
- Confidence: high.

## Content

In an automated task pipeline, LLM and script responsibilities split in two:

| Role | Held by | Owns |
|---|---|---|
| Executor | Agent (LLM) | work that needs methodology and creativity |
| Judge | Script / Gate | mechanically decidable acceptance |

In one line: **the Agent does the work, the Gate does the checking.**

Core mechanism:

```text
Unit
 ↓
Action
 ↓
Agent produces a real artifact
 ↓
Gate checks
 ├─ PASS → next Unit
 └─ FAIL → fix / retry in the current Unit
```

Persisted artifacts are the source of truth; the Agent's own claim of completion cannot replace the Gate. An empty response counts as failure; fixing a failure should reuse the same Session wherever possible.

Subjective quality judgments are not forced into mechanical checks; keep a human final review where needed.
