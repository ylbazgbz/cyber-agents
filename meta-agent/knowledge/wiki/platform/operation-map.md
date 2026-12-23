# Platform Operation Map (answering questions / acting for the user)

> Confidence: high (entry points taken from real CLI `--help` runs and the runtime paths) | Last updated: 2026-11-10
> Purpose: when the user asks "what can this platform do / how do I do this", read this first; for anything not here, look it up live per the last section — never answer from memory.

## Capabilities in One Line

An Agent = one workspace directory (`agent.md` + `skills/` + `knowledge/` + `workflows/` + `memory/` + `sessions/`, managed by git). The platform creates / manages Agents, runs Sessions, connects runtimes, runs Workflows, and dispatches work across Agents; the actual work is done by each Agent itself.

## Common Questions → Entry Points

| User asks / wants | How to do it |
|---|---|
| Create a new Agent | the `create-agent` skill: draft a plan first → user approves → `POST /api/agents` (asset reference) or `POST /api/agents/<source>/fork` (copy one) |
| Agent is stuck / throwing errors | `project-troubleshoot` (reproduce first, read the logs) → `project-ops` (start/stop, status) |
| A runtime (Claude / DSH / opencode) doesn't work | `runtime-ops`: install the package / probe the contract / fill in the path, then re-verify with the platform's real probe |
| Scheduled tasks (every day / do something later) | `schedule.js` (`schedule-ops`) |
| How far along a long background job is | `job.js list --agent <name>`; logs at `runtime/jobs/<id>.log` |
| Backup / move machine / roll back a bad install | `agents.js export` / `import` (`backup-ops`) |
| Migrations needed locally after an upgrade | `agents.js guide` to look up → `guide show <version>` → once done, `guide done <version> --note "..."` |
| An Agent is behind the template | `agents.js audit` (read-only) → `upgrade <name>` (upgrades the innate part only) → `merge <name> --apply` (three-way merge of the acquired part) |
| Dispatch work to another Agent, ask for progress and rework | `peer-collab` (the `dispatch.mjs` underneath `dispatch-agent`) |
| Upgrade every Agent to the latest template | `self-upgrade` (`upgrade --all`) |
| Change an Agent's display name | `POST /api/agent-ui/agents/<identity name>` with body `{"displayName":"new name"}`; the identity name (directory name) does not change |
| Market: authors listing / users installing Agents | the market page (`/api/market*`); the author path lives in `hub` |

## Platform Layers (use these words when explaining to the user)

- Assets: `agent.md` (persona and rules), `skills/`, `knowledge/`, `workflows/`, `memory/`, `sessions/`
- Runtime layer: Runtime Adapter (Pi / DSH / opencode / Codex / Claude); one Session binds to one runtime
- Shared Pool `shared-pool`: one platform-wide copy of `gene.md` plus shared skills / knowledge / workflows / scripts; Agents reference them by default, and a local file of the same name overrides
- Data root: `~/.cyber-agents` (`agents/`, `runtime/`, `shared-pool/`, `upgrade-guides/`)

## Boundaries (the easiest place to get it wrong)

- Platform source / packaging / deployment belong to the development Agent (`自开发agent`): I don't change source and don't restart services on my own; before a restart, tell the user and go through `POST /api/sessions/<id>/restart`.
- UI port: 12077 by default in a source checkout (the runtime is governed by `listen.json`), Vite dev on 8092.

## How to Look Up What Is Not Here (never from memory)

1. CLI subcommands: `node <platform root>/dist/common/server/cli/<agents|job|schedule|workflow|groups>.js --help`
2. HTTP routes: in the platform source tree, `rg -n "\.(get|post|put|delete)\(" common/server/routes/`
3. Design details: `docs/` in the source tree
4. Reached a new conclusion → add it to this file or as a new entry, and record a line in `knowledge/wiki/wiki_index.md`
