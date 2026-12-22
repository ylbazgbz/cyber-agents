# Runtime Activation — how a runtime becomes "available"

> Confidence: high (every point is backed by local verification or a code location) | Source: `common/engine/runtime/` + `common/server/routes/runtime.ts` + `common/server/runtime-install.ts` | Last updated: 2026-10

## In One Line

**Availability is not a switch, it is a probe result.** Every time the platform lists runtimes it calls that runtime's `healthCheck()` live (usually `<cmd> --version`) — installed means `healthy: true`, otherwise `false`. "Connecting" a runtime means making whatever that health check needs come true, and there are **three completely different ways** to do it.

## The Three Connection Channels (don't use the wrong one)

| Channel | Applies to | Who runs it | API / landing spot | Platform restart needed |
|---|---|---|---|---|
| On-demand install | `claude-acp` (the only runtime that declares `install`) | the platform | `POST /api/runtime/:name/install` → `<runtimeRoot>/deps/<dir>` | **No** (the command is resolved fresh each time) |
| Contract connection | `claude` / `dsh` (`contractDriven`) | the Meta-Agent (the platform opens a Session) | `POST /api/runtime/:name/activate` → `<runtimeRoot>/<name>/contract.json` | No (the contract is read and used immediately) |
| Path card | any CLI not found on PATH | a human | "Settings → Runtime" → `runtime/runtime-commands.json` | **Yes** (takes effect on next start) |

### Why contract connection is handed to the Meta-Agent

The platform code holds **no parameter knowledge tied to any CLI version**: how the flags are assembled (non-interactive, task over stdin, model, thinking effort, permission level, resuming a session) depends on that CLI's actual version. So the platform delegates "probe once" to the Meta-Agent: probe `--version` → read `--help` → **run it once for real and capture stdout** → write the contract. From then on the platform only reads the contract.

- Hard precondition: it **must already be `healthy`**. If it isn't installed the version can't be probed, and the contract written could only be guesswork — and guesswork is exactly what the contract exists to eliminate (the API returns 409 right away).
- The contract session runs on the platform's **default runtime** (falling back to `pi-sdk` if the default is the one being activated), with permissions `danger-full-access` (it has to write to `runtimeRoot`, which is outside the Meta-Agent workspace).
- `dsh` is marked `outputMappingInAdapter`: output interpretation already lives in its dedicated adapter, so the contract only answers how the flags are assembled and does not write `stream` rules.

### Why `claude-acp` is "on-demand install" rather than pre-bundled

- The package is `@agentclientprotocol/claude-agent-acp@0.93.0`, **~70MB** unpacked; its optional dependencies also carry Anthropic's 255MB platform-specific CLI (install with `--omit=optional`, then point `CLAUDE_CODE_EXECUTABLE` back at the `claude` the user already installed).
- Pre-bundling = paying the size on every machine for a channel most people never use; shipping it in the installer would also run into Anthropic's "All rights reserved" licensing.
- So: it isn't in the installer, `install.state: "available"` only means "can be installed", and **`healthy` is the only judge of "actually installed"**.
- Installation is a background job (202 + polling); on exit code 0 it also confirms `node_modules/.bin/<bin>` exists, and a failure comes back as the `error` of `install.state: "failed"`.

## Runtimes Are Merged by "Family"

`claude` / `claude-acp` drive **the same CLI the user installed**; the only difference is the protocol the platform talks to it with (contract CLI vs ACP). Showing the user four near-identical options asks them to understand platform internals, so the catalog merges them into one row:

```text
claude family:  claude-acp (preferred)  ←→  claude  (bypass, old sessions still bound)
dsh    family:  dsh-acp    (preferred)  ←→  dsh
```

- `preferred` criteria: fuller capability (ACP can push model / thinking effort down to the session), and the prompt never enters argv (ACP uses a first-turn prefix, the CLI uses `--append-system-prompt-file`).
- A merged entry's name, capability flags, model list, and install state all come from the preferred channel; the other channels appear only in `channels`, used to "re-adopt old sessions" and as the "use the CLI" bypass.
- When the default channel can't start but a sibling channel is healthy, the row **is still listed** (to keep the bypass) — it never disappears entirely.

## Model Capability: the real difference between the two channels

| Runtime | `connectionModels` | Model dropdown | Mechanism |
|---|---|---|---|
| `claude-acp` / `claude` | `false` | only "runtime default model" | the platform passes no `--model` and injects no connection model |
| `dsh-acp` | `true` | default + platform connection models + dsh's own routed models | pushed via ACP `session/set_config_option` |
| `pi-sdk` | `true` (openai+anthropic) | the connected models | direct in-platform SDK connection |
| `opencode` | — | its own model list | the CLI's own provider config |

### Why Claude can't be pointed at a platform connection model (this is design, not a defect)

Measured (fake `/v1/messages` capture, claude 2.1.263, same endpoint, same prompt):

| How it was passed | `model` in the request | system prompt | Cache behavior |
|---|---|---|---|
| `--model claude-sonnet-4-6` | native name | ~28,110 chars | 90%+ hit |
| `--model deepseek-chat` | third-party id | **~6,367 chars** | hit rate drops to single digits |
| `--settings '{"model":"deepseek-chat"}'` | third-party id | 6,367 (same assembly) | same as above |
| `ANTHROPIC_MODEL=…` / `ANTHROPIC_DEFAULT_SONNET_MODEL=…` | third-party id | same as above | same as above |

As soon as the final model name is not in Claude Code's own catalog, it cuts the system prompt by ~77% and pushes context into messages — this is **an upstream assembly decision keyed on the model name**, and switching entry points (`--settings` / env vars) cannot get around it.

So the right move is **gateway mapping**: the CLI keeps sending its native name and a proxy / gateway translates it to the target model. That gets you "correct upstream model + full assembly + high cache hit" all at once.

### Why dsh can pick platform connection models

dsh's models come only from routes declared in its own profile (`llm-pi-ai.providers`); it has no notion of "sharing platform connections". Here is what the platform does:

1. Render every **protocol-compatible** connection as a dsh route (`connection-<sanitized connection id>`): an OpenAI-compatible `baseUrl` → `openai-completions`; only `anthropicBaseUrl` → `anthropic-messages`; neither → not connected.
2. A route's model list = what the endpoint's `/models` reports + ids the user typed in; if both are empty the connection generates no route (no models that "can be picked but don't work").
3. The overlay is written to `<runtimeRoot>/dsh-acp/connections.yml` (0600, **no keys in it**) and injected with `dsh --profile acp --patch <file>`.
4. Keys travel only through the **child process environment** `CYBER_DSH_CONN_<ID>_KEY` (dsh's credential lookup order: startup environment → stored file → `.env`, startup environment first).
5. Model ids use dsh's own `<route>/<model>` directly; the platform **does not translate them** — once the overlay is attached, dsh reports them as its own models in `session/new`.

**Two known boundaries**:

- `--patch` **replaces the whole plugin `config`**; it is not a deep merge. When the user has declared `llm-pi-ai.providers` in their own profile, the platform skips the overlay and warns once (better to lose a few models than to silently wreck the user's config).
- `reasoningEfforts` is not declared: the platform doesn't know whether the endpoint accepts a thinking parameter, and a wrong declaration makes the whole round fail; left undeclared, dsh treats the model as an ordinary one.

## Diagnostic Table

| Symptom | Real cause | Handling |
|---|---|---|
| The whole row is missing | neither channel of that family qualifies (not installed + no install declaration + no contract) | install the CLI, or fill in the path card |
| `healthy: false` + `install.state: available` | installable but not installed | click "Connect" (the platform installs via npm), or `POST …/install` |
| `install.state: blocked` | **a precondition is unmet** (`blockedBy.missing` = `claude` or `npm`): installing it would still leave it unusable | install the `claude` CLI / npm first, the state flips back to `available` by itself; the UI withholding the button is by design, don't work around it |
| `healthy: false`, no `install` | the CLI isn't installed / not on PATH | the user installs the CLI or fills in an absolute path (a PATH missing nvm on desktop auto-start is a common root cause) |
| `healthy: true` but the Session won't start | contract missing / expired | `POST …/activate` (the contract session) |
| 409 when connecting | connecting before it's installed / no install declaration | fix "won't run" first; or that runtime simply isn't installed by the platform |
| still `false` right after installing | the list cache is ~30s and is **stale-while-revalidate**: the first call after expiry still returns the old value (rebuilding only starts in the background), the second one returns the new value; the frontend fetches once on open | refresh the page → wait one cycle → query the API a **second** time; **don't reinstall or change config because of this** |
| a connection model doesn't show up in dsh | that connection has no baseUrl/anthropicBaseUrl, or both `/models` and the typed-in ids are empty, or the profile declares its own providers | check the connection config and key; `/models` 401 = expired key |
| a group name like `CONNECTION 2617…` shows up in the dsh dropdown | the UI treats dsh route ids as "the runtime's own models" | that's a UI display-mapping issue (`catalog.ts` route reverse lookup), not the runtime being unavailable |

## Related

- The full provider table and `RUNTIME_PROVIDERS`: `runtime-configuration.md`
- How to do it step by step (with plan template and prohibitions): `skills/runtime-ops/SKILL.md`
