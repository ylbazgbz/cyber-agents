<div align="center">

# Cyber Agents

### File-first agent engineering architecture

**Files + Git: a platform for agents that execute, evolve, and work together.**

</div>

---

Cyber Agents is a local-first multi-agent platform. Every agent is a workspace of plain files, and Git records every change. Agents run on your machine, use whichever model provider and runtime you configure, and improve themselves by editing their own assets.

## Core design

An agent workspace has five parts:

```text
Agent
├── agent.md     # system prompt: who I am, the rules I follow, what I can do
├── skills/      # what I can do (one SKILL.md per skill)
├── knowledge/   # what I know (wiki entries)
├── workflows/   # how I get things done (one workflow.yaml per workflow)
└── memory/      # what I remember over time
```

```text
Knowledge  → what the agent knows
Skill      → what the agent can do
Workflow   → how the agent gets things done
agent.md   → system prompt (self definition)
Memory     → long-term state
```

Platform mechanisms depend only on these assets, multi-agent management, and Git. There is no evolution state machine, no benchmark service, and no separate experience store.

## Workflow execution skeleton

A workflow is a reusable capability of an agent:

```text
Unit
 ↓
Action (skill → runtime execution)
 ↓
Gate
 ├─ PASS → next Unit
 └─ FAIL → retry / roll back / abort
```

The workflow engine only executes the workflow that has already been selected. Understanding intent and choosing skills are the agent's job.

## Evolution

Agents are self-evolving: when they lack a capability, they change their own core assets (`agent.md` / `skills` / `knowledge` / `workflows`) through a skill such as `self-improve`. Git records versions and supports rollback. There is no separate evolution module — evolution is the agent editing its own assets.

---

## Repository layout

```text
cyber-agents/
├── common/                    # platform code
│   ├── engine/                # agents, workflows, knowledge, runtime, sessions, storage
│   ├── server/                # HTTP API + static serving (UI and API share one port)
│   ├── ui/                    # Web UI
│   ├── desktop/               # Electron shell (Windows / macOS)
│   ├── scripts/               # install / start / package
│   └── tests/
│
├── platforms/                 # the only place that talks to the operating system
│   ├── index.ts
│   └── linux / macos / windows
│
├── meta-agent/                # meta agent template: agent.md + skills/ + knowledge/ + workflows/
├── shared-pool/               # shared skills, knowledge, workflows and gene
├── brand/                     # icons and brand assets
├── package.json
└── tsconfig.json
```

## Meta-Agent

`meta-agent/` is the template meta agent, responsible for creating and repairing agents. New agents fork from the meta agent: they inherit its core assets, then evolve independently.

## Design principles

### File-first

```text
Filesystem = Source of Truth
Git        = Version / History / Rollback
```

### Two roles

```text
Agent → executes
Gate  → verifies
```

### Minimal core

The platform provides only: multi-agent management, runtime execution, workflow scheduling, knowledge storage, sessions, and Git. No database, no separate benchmark service, no separate asset registry.

---

## Development

Requirements: Node.js >= 22.19 and git.

```bash
npm install
npm test
npm run typecheck
```

## Running

```bash
npm start                 # start API + UI in the background (= node common/scripts/server.mjs start, cross-platform)
npm status                # show status and health
npm restart               # restart
npm stop                  # stop

npm run serve             # build and serve UI + API on one port: http://localhost:8091
npm run api               # build, then run only the API in the foreground (8091)
```

After starting in the background, API pid/log files live under `$XDG_RUNTIME_DIR/cyber-agents/` and `~/.local/state/cyber-agents/logs/` (POSIX). Processes are stopped by PID only.

| Service | Port | Override |
|---|---|---|
| Agent API (backend) | `8091` | `API_PORT` |
| Web UI (Vite dev server, proxies `/api` → `8091`) | `8092` | `UI_PORT` |

- Single-port mode (`npm run serve`, packaged builds): UI and API share `http://localhost:8091`.
- Development mode: Vite dev server on `http://localhost:8092`, proxying `/api` to `8091`.
- Health check: `curl http://localhost:8091/api/runtime`

## Defaults

- Data directory: `~/.cyber-agents` (override with `CYBER_AGENTS_HOME`)
- UI language: English by default; Chinese is available in the language switcher
- Skin: `cyber` by default; other skins can be selected in settings

## License

Licensed under the [Apache License, Version 2.0](LICENSE).
