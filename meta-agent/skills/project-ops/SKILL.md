---
name: project-ops
version: 1.0.1
category: ops
level: L1
description: Cyber Agents platform project operations: starting and stopping services, status checks, log inspection, config management, health checks. For day-to-day maintenance and management of the platform service.
inputs:
  - action (status|restart|logs|health|config; start/stop only work on a platform source checkout)
  - target (api|ui|all, optional, default all)
outputs:
  - service status information
  - log content
  - config information
dependencies:
  - A Node.js runtime
  - npm
next_skills:
  - project-troubleshoot
---

# Skill: Project Operations

## 1. Purpose

Day-to-day operations for the Cyber Agents platform: starting and stopping services, status checks, log inspection, config management.

## 2. Scope

Responsible for:
- starting and stopping services (API + UI)
- status checks and health checks
- log inspection and analysis
- config file management
- port and process management

Not responsible for:
- code changes and debugging (see project-troubleshoot)
- Agent asset management (see skill-ops)
- Runtime config changes (see runtime-configuration.md)

## 3. When to Use

- you need to start, stop, or restart the platform service
- you need to check whether the service is running
- you need to look at service logs
- you need to verify service health
- you need to manage ports and processes

## 4. Inputs

| Parameter | Required | Description |
|------|------|------|
| action | yes | start / stop / restart / status / logs / health / config |
| target | no | api / ui / all (default all) |

## 5. Outputs

Structured status information, containing:
- service status (running/stopped)
- PID information
- health check result
- log content (last N lines)

## 6. Core Principles

1. **Minimal action**: do only what is necessary, no unrelated refactoring
2. **Verifiable**: verify the result after every action
3. **Safety first**: avoid killing the wrong process, avoid port conflicts
4. **Log-driven**: check the log first; don't guess

## 7. Knowledge

Operations knowledge lives in the `knowledge/wiki/platform/` directory:
- `service-deployment.md` — deployment and start/stop
- `troubleshooting.md` — common problems
- `runtime-configuration.md` — runtime configuration

## 8. Thinking Framework

```text
User request
  ↓
Identify the operation type (start/stop/restart/status/logs/health/config)
  ↓
Check the current state
  ↓
Perform the operation
  ↓
Verify the result
  ↓
Report
```

## 9. Process

> **Locate the platform first; don't guess paths.** My cwd is my own Agent workspace (`<data-root>/agents/<name>`), which has **no** `common/` — `node common/scripts/server.mjs …` only holds in a platform source checkout, so copying it blindly ends in `Cannot find module`.
> The platform injects the real address into the environment variable `CYBER_AGENTS_API_BASE` each turn; the desktop build uses `API_PORT=0`, so the real port is only written in `<data-root>/runtime/listen.json`. So always resolve it first and never hard-code the port:

```bash
BASE="${CYBER_AGENTS_API_BASE:-$(node -e 'const fs=require("fs"),p=require("path");const r=process.env.CYBER_AGENTS_HOME||p.join(require("os").homedir(),".local/share/cyber-agents");try{const j=JSON.parse(fs.readFileSync(p.join(r,"runtime","listen.json"),"utf8"));console.log("http://127.0.0.1:"+j.port)}catch{}')}"
```

### 9.1 Checking service status

```bash
curl -s "$BASE/api/health"                 # a response means it is alive
curl -s "$BASE/api/runtime" | head -c 200  # the runtime and the actual port
```

An empty `$BASE` means the platform is not up or its environment is unavailable: ask the user "is the platform running?" first; don't go rummaging for ports yourself.

### 9.2 Starting the service

**Starting the process is not my action**: in an installed setup the desktop app / service manager starts it, and starting another one myself would collide on the same data root. Just ask the user to start the app.
Only a **platform source checkout** (my dev machine) uses the command below, and it must run from the checkout root:

```bash
cd <platform source root> && node common/scripts/server.mjs start   # npm start is its alias
```

### 9.3 Restarting / stopping the service

To restart, **do not kill the process**: first tell the user in this turn's reply "restarting now", then ask the platform to restart after this turn ends and continue this session afterwards:

```bash
curl -s -X POST -H 'content-type: application/json' -d '{"reason":"<reason>"}' \
  "$BASE/api/sessions/<session-id>/restart"
```

Stopping the service = have the user quit the app; I don't do it unprompted. To check start/stop status in a source checkout: `cd <platform source root> && node common/scripts/server.mjs status`.

### 9.4 Looking at the logs

The logs are in the platform state directory — not in the Agent workspace, and not in the repo's `.run/`:

```bash
tail -50 ~/.local/state/cyber-agents/logs/api.log     # follow live: tail -f
tail -f ~/.local/state/cyber-agents/logs/api.log
```

Rotated at 5MB (`api.log.1`…`.3`); the API's pid is in `<data-root>/runtime/listen.json` under `pid`.
`.run/api.log` and `$XDG_RUNTIME_DIR/cyber-agents/api.pid` are leftovers of the old scripts and are no longer written — looking there always comes up empty.

### 9.5 Viewing config

```bash
# port: don't guess, read listen.json or the API
cat "${CYBER_AGENTS_HOME:-$HOME/.local/share/cyber-agents}/runtime/listen.json"
curl -s "$BASE/api/runtime" | head -c 400

# model connections
cat "${CYBER_AGENTS_HOME:-$HOME/.local/share/cyber-agents}/runtime/model-connections.json" | head -20
```

## 10. Decision Rules

| Situation | Handling |
|------|------|
| service already running + a start request | say it is already running; don't start it twice |
| service not running + a stop request | say it is not running; don't error |
| port already in use | find the occupying process first, ask whether to kill it |
| health check fails | read the log, hand over to troubleshoot |
| PID file exists but the process does not | clean up the PID file |

## 11. Constraints

- Do not modify code files
- Do not modify Agent assets
- Do not modify the .agent/ directory
- Do not expose the service externally (bind 127.0.0.1 only)

## 12. Quality Criteria

- reachable within 30s of the service starting
- health check returns 200
- no ERROR-level output in the log
- the status check accurately reflects the actual process state
