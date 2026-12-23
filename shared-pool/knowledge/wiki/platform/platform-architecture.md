# Platform Architecture Overview

> Confidence: high | Source: CLAUDE.md + docs/整体设计.md + code analysis | Last updated: 2026-09

## In One Line

Cyber Agents is a self-evolving multi-Agent platform whose core idea is **Agent = one Workspace directory**. The platform provides execution facilities (Agent management / Runtime / Workflow Engine / Knowledge / Session / Git) and does not orchestrate tasks on the Agent's behalf.

## Layered Architecture

```text
User → HTTP API / UI (port decided by listen.json; 12077 by default in a source checkout, Vite dev 8092)
         │
    ┌────┼────┐
    ▼    ▼    ▼
Agent  Session  Asset (Skill/Workflow/Knowledge)
manage         run
    │         │
    ▼         ▼
Filesystem  Runtime Adapter → LLM (Pi/DSH/OpenCode/Codex/Claude)
+ Git
```

## Core Directory Layout

```text
cyber-agents/
├── engine/           # platform core code
│   ├── agent/        # Agent management (Repository, Workspace checks)
│   ├── session/      # Session management (the platform's single source of truth)
│   ├── runtime/      # Runtime Adapter (unified interface, not unified Runtime)
│   ├── workflow/     # Workflow Engine (Unit = Action + Gate)
│   ├── knowledge/    # Knowledge Store (plain files, no index)
│   ├── storage/      # file storage
│   └── model-connections/ # model connection management
├── server/           # HTTP API service
├── ui/               # Web UI (Vite dev server)
├── meta-agent/       # the Meta-Agent (at the repo root, not under agents/)
├── agents/           # Agents created by the user
├── runtime/          # runtime binaries and config
├── scripts/          # start/stop scripts
├── tests/            # tests (vitest)
└── docs/             # design docs
```

## Key Path Rules

| Path | Notes |
|------|------|
| `cyber-agents/meta-agent/` | the Meta-Agent (tracked by the platform repo) |
| `cyber-agents/agents/<name>/` | Agents created by the user (each with its own git) |
| `engine/agent/repository.ts` | resolves the meta-agent to `dirname(agentsRoot)/meta-agent` |
| `runtime/model-connections.json` | platform-level model connection config |
| `$XDG_RUNTIME_DIR/cyber-agents/api.pid` | API process PID (not the `.run/` inside the repo) |
| `~/.local/state/cyber-agents/logs/api.log` | API log, 5MB rotation |

## Layer Boundaries

| Layer | Path | Notes |
|---|---|---|
| Platform code | `engine/` `server/` `ui/` `docs/` `tests/` | the platform repo's own git |
| The platform's Meta-Agent | `meta-agent/` (repo root) | tracked by the platform repo |
| User Agents | `agents/<name>/` | each its own git, excluded by `.gitignore` |

**Key constraint**: when changing platform code, don't touch `agents/` — what lives there does not belong to the platform repo.
