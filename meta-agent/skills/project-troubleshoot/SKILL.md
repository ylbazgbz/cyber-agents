---
name: project-troubleshoot
version: 1.0.1
category: ops
level: L1
description: Troubleshooting the Cyber Agents platform along the path "trace the chain → analyze the cause → locate the root cause → recommend a fix" for service anomalies, runtime errors, and Agent behavior problems.
inputs:
  - symptom (problem description)
  - error_message (error message, optional)
  - context (context, optional)
outputs:
  - root cause analysis
  - recommended fix
  - verification method
dependencies:
  - A Node.js runtime
next_skills:
  - project-ops
---

# Skill: Project Troubleshooting

## 1. Purpose

Troubleshoot Cyber Agents platform problems along a structured flow: trace the chain → analyze the cause → locate the root cause → recommend a fix.

## 2. Scope

Responsible for:
- diagnosing service start failures
- diagnosing abnormal API requests
- diagnosing Runtime execution errors
- diagnosing abnormal Agent behavior
- diagnosing port/process problems

Not responsible for:
- code changes (recommendations only)
- Agent asset changes (recommendations only)
- external service problems (such as an unavailable LLM API)

## 3. When to Use

- the service fails to start
- an API returns an error
- the Runtime errors out during execution
- Agent behavior does not match expectations
- a port conflict or an abnormal process

## 4. Inputs

| Parameter | Required | Description |
|------|------|------|
| symptom | yes | problem description |
| error_message | no | the error message |
| context | no | context (which Agent, what operation) |

## 5. Outputs

```markdown
## Problem Analysis

**Symptom**: <one-line description>
**Root cause**: <one-line root cause>
**Impact**: <blast radius>

## Recommended Fix

1. <concrete step>
2. <concrete step>

## Verification Method

<how to confirm the problem is fixed>
```

## 6. Core Principles

1. **Chain first**: trace the request/execution chain before analyzing
2. **Logs are evidence**: every conclusion must be backed by logs/evidence
3. **Minimal fix**: fix only the root cause, don't touch unrelated code
4. **Verifiable**: verify after the fix

## 7. Thinking Framework

```text
Collect the symptom
  ↓
Trace the chain (where the request comes from → what it passes through → where it breaks)
  ↓
Analyze the cause (layer by layer)
  ↓
Locate the root cause (find the underlying cause)
  ↓
Recommend a fix (smallest change)
  ↓
Verification method (how to confirm the fix)
```

## 8. Process

### 8.1 Collecting the symptom

Collect:
- the error message (full stack)
- when it happened
- the steps taken
- the relevant config

### 8.2 Tracing the chain

```text
User request
  ↓
HTTP API (server/)
  ↓
Route matching (server/router.ts)
  ↓
Handler (server/routes/)
  ↓
Engine (engine/)
  ↓
Runtime Adapter (engine/runtime/)
  ↓
LLM execution
```

### 8.3 Locating Common Problems

#### Service-layer problems

| Symptom | Likely cause | Command |
|------|---------|---------|
| port already in use | another process is holding it | read the port from `runtime/listen.json`: `lsof -i :$(jq -r .port <data-root>/runtime/listen.json)` |
| service fails to start | node_modules missing | `npm install` |
| TypeScript compile error | syntax error in the code | `npm run typecheck` |
| service not responding | the process crashed | `tail -50 ~/.local/state/cyber-agents/logs/api.log` |

#### Runtime-layer problems

| Symptom | Likely cause | How to check |
|------|---------|---------|
| session is busy | the previous turn has not finished | wait, or abort |
| model unavailable | model-connections config | check runtime/model-connections.json |
| thinking-effort error | provider vocabulary mismatch | check the dsh/pi-sdk mapping |
| Session rebuild anomaly | asset fingerprint changed | check agent.md/skills changes |

#### Agent-layer problems

| Symptom | Likely cause | How to check |
|------|---------|---------|
| Agent cannot see the new skill | fingerprint not updated | open a new session or wait for the next turn |
| Agent behavior is inconsistent | agent.md was modified | check the contents of agent.md |
| evolution failed | the Plan path is not clean | `git status --porcelain` |

### 8.4 Log Analysis

```bash
# API logs are in the platform state directory (.run/api.log is a leftover of the old scripts and is no longer written)
tail -100 ~/.local/state/cyber-agents/logs/api.log

# search for errors
grep -i error ~/.local/state/cyber-agents/logs/api.log

# search for a specific Agent
grep "agent-name" ~/.local/state/cyber-agents/logs/api.log

# check it is alive (don't guess the port)
curl -s "$CYBER_AGENTS_API_BASE/api/health"
```

### 8.5 Verifying the Fix

After the fix you must verify:
1. the service is reachable
2. the health check passes
3. the original operation reproduces and succeeds
4. the log has no new errors

## 9. Decision Rules

| Situation | Handling |
|------|------|
| the log has a clear error | locate the cause directly from that error |
| no error in the log but behavior is abnormal | check config and state |
| an intermittent problem | check timing and concurrency |
| an environment problem | check node/npm/the port |

## 10. Constraints

- Do not modify code files (recommendations only)
- Do not modify Agent assets (recommendations only)
- Do not modify the .agent/ directory
- Do not delete log files
- Do not kill processes that are not part of the platform

## 11. Quality Criteria

- the root cause analysis is backed by logs/evidence
- the recommended fix is concrete and executable
- the verification method is repeatable
- the problem does not come back after the fix
