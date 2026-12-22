# Development Workflow Guide

> Confidence: high | Source: CLAUDE.md + code conventions | Last updated: 2026-09

## Setting Up the Dev Environment

```bash
# 1. Clone the repository
git clone <repo-url> cyber-agents
cd cyber-agents

# 2. Install dependencies
npm install
npm --prefix common/ui install

# 3. Build
npm run build

# 4. Start the dev server
node common/scripts/server.mjs start   # run at the platform source root; common/scripts/server.sh is only a thin shell around it
# The address is not hardcoded: the API uses $CYBER_AGENTS_API_BASE (by default read from <data root>/runtime/listen.json), UI and API share the port
# Only the Vite dev server is 8092
```

## Common Commands

| Command | Notes |
|------|------|
| `npm run build` | tsc compile to dist/ |
| `npm run typecheck` | type-check only, no output |
| `npm test` | vitest run (all) |
| `npm run test:watch` | vitest watch mode |
| `npm run api` | build first, then run the API (foreground) |
| `npm start` | = scripts/start.sh, foreground, API only |

## Code Layers

| Layer | Path | Responsibility |
|---|---|---|
| engine/ | core logic | Agent/Session/Runtime/Workflow/Knowledge/Storage |
| server/ | HTTP API | routes, responses, SSE |
| ui/ | Web UI | Vite dev server |
| tests/ | tests | vitest |
| meta-agent/ | the Meta-Agent | platform assets |
| agents/ | user Agents | each with its own git |

## Development Principles

1. **Don't touch agents/ when changing platform code**: what's under `agents/` does not belong to the platform repo
2. **Dependency direction**: `server → agent / session / runtime → workflow / knowledge / storage`
3. **Hand-written routing**: `server/router.ts`, no framework
4. **Tests don't touch the network**: no API key needed; runtime adapters are tested against fake executables
5. **No vitest config file**: relies on the default glob `**/*.test.ts`

## Adding a Runtime Provider

Shortest path:
1. Create an adapter under `engine/runtime/`
2. Implement the `RuntimeAdapter` interface
3. Register it with `defineProvider()` + `registerProvider()` in `engine/runtime/provider-api.ts`

Detailed guide: `docs/runtime-provider-guide.md`

## Workflow Development

Workflow file location: `workflows/<name>/workflow.yaml`; **new workflows always use `spec: 3`** (since 0.1.108):

```yaml
spec: 3
name: <workflow-name>
description: …
writeset: human            # human = only a human approval can define the commit scope; panel = a passing review signs the writeset
units:
  - id: <unit-id>
    run: <command> | skill: <skill name> | workflow: <sub-workflow> | parallel: [ … ]
    outputs: [<output file>]   # required on skill nodes, the platform verifies each one
    judge: exit | ai | panel | human
    criteria: <criteria name>      # judge: ai only, from the criteria library
    branch: { pass: <node|done>, fail: <node> }
```

- Only 2 kinds of Action and 4 kinds of judge; a misspelled key, a `skill` missing `outputs`, or a nonexistent `platform check` name **fails at load time** (no more silent downgrade to the model judging itself).
- The platform ships three commands `platform check / commit / rollback`; check names and criteria names both come from fixed lists.
- commit ⊆ writeset, append-only history, definition change invalidates, failure rolls back: the engine does these four, they are not written in the YAML.
- The old dialect (no `spec`) is still supported, read-only compatible; the mapping table is section 8 of `skills/workflow-ops/SKILL.md`.

Design and usage: `knowledge/wiki/workflow/workflow-model.md`, `skills/workflow-ops/SKILL.md`

## Skill Development

Reference: `meta-agent/skills/_spec/`

- `SKILL_SPEC.md`: ten-dimension quality standard
- `SKILL_TEMPLATE.md`: standard template
- `VERSIONING.md`: semantic versioning
- `QUALITY_CHECKLIST.md`: quality checklist

## Git Workflow

- Platform code: managed by the platform repo's own git
- User Agents: each its own git, excluded by `.gitignore`
- meta-agent: tracked by the platform repo

## Tests

```bash
# All tests
npm test

# A single file
npx vitest run tests/session.test.ts

# By test name
npx vitest run -t "rejects malformed JSON"

# watch mode
npm run test:watch
```

Notes:
- no unit / integration directory split; tests sit flat under tests/
- no shared fixture directory; each file creates its own mkdtemp
- slower / flaky tests: agent.test.ts, storage.test.ts, runtime.test.ts, runtime-pi.test.ts, runtime-dsh-sdk.test.ts
