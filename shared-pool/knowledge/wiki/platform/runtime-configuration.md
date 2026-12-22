# Runtime Configuration Guide

> Confidence: high | Source: engine/runtime/ + CLAUDE.md | Last updated: 2026-10
>
> How a runtime **becomes available** (the three connection channels, family merging, why Claude can't be pointed at a connection model, how dsh attaches platform connections) is in [Runtime Activation](runtime-activation.md).

## Concept

Runtime is the underlying harness that actually performs the LLM interaction. The platform exposes a unified interface through Runtime Adapter, but **unified Adapter, not unified Runtime**.

## Built-in Runtime Providers

| Provider | Notes | Listed by default |
|----------|------|---------|
| `pi-sdk` | Pi Coding Agent SDK (the default, **the only runtime shipped with the package**) | ✅ |
| `opencode` | OpenCode CLI (scans the CLI installed on this machine) | ✅ |
| `dsh-acp` | DSH's own ACP entry (`dsh --profile acp`): conversation / identity / tool events over JSON-RPC on stdio, **the model can be switched mid-session**; can use models from platform connections | ✅ (family default) |
| `dsh` | DSH contract CLI (`--profile headless --json` + `--patch`), all events streamed | ✅ (family bypass) |
| `claude-acp` | Claude Code's ACP entry (`@agentclientprotocol/claude-agent-acp`): prompt / identity never in argv; **installed on demand by the platform** (not pre-bundled, not in the installer) | ✅ (family default) |
| `claude` | Claude Code CLI (spawns the user's own `claude`, stream-json all-event streaming; contract-driven, identity via `--append-system-prompt-file`) | ✅ (family bypass) |
| `codex` | Codex CLI (scans the CLI installed on this machine) | ✅ |
| `pi` / `claude-headless` / `dsh-headless` | generic process fallback, **no real streaming** (a safety net for very old versions) | ❌ (needs `RUNTIME_PROVIDERS` to enable explicitly) |

Except for `pi-sdk`, all of them "scan the CLI the user installed on this machine themselves": **not installed means `healthy: false`**, which is not an error. To enable a non-default provider: set the environment variable `RUNTIME_PROVIDERS`; to add a CLI declaratively, write it to `<dataRoot>/runtime/providers.json` (or `RUNTIME_CUSTOM_PROVIDERS`).

**The catalog is merged by family** (`common/engine/runtime/families.ts`): the `claude` family = `claude-acp`(default) + `claude`(bypass), the `dsh` family = `dsh-acp`(default) + `dsh`(bypass). The UI shows one row per family; old sessions bound to the bypass channel still run. Model capability varies by channel: `claude-acp` only offers "runtime default model", `dsh-acp` can pick a model. See [Runtime Activation](runtime-activation.md).

## Model Connection Configuration

File: `runtime/model-connections.json`

```json
[
  {
    "id": "deepseek",
    "name": "DeepSeek",
    "baseUrl": "https://api.deepseek.com",
    "anthropicBaseUrl": "https://api.deepseek.com/anthropic",
    "apiKey": "sk-xxx",
    "models": ["deepseek-chat", "deepseek-reasoner"]
  }
]
```

- a single platform-level config file
- automatically merges the built-in default providers
- writing `{"id": "xxx", "removed": true}` hides a built-in provider
- `list()` only exposes `hasApiKey`, `listForRuntime()` returns the real apiKey
- **protocol compatibility decides who can use it**: a connection with `baseUrl` (OpenAI-compatible) or `anthropicBaseUrl` can be used by both `pi-sdk` and `dsh-acp`; `models` are hand-written model ids (a fallback for when the endpoint's `/models` doesn't work)
- connections **do not appear** under `claude-acp` / `claude`: Claude Code only accepts native model names, and third-party ids trigger the reduced assembly (see Runtime Activation)

## Agent Runtime Configuration

File: `agents/<name>/.agent/runtime.yaml`

```yaml
provider: pi-sdk      # Runtime provider
model: deepseek       # model ID (matches an id in model-connections.json)
permissions: workspace-write  # permission level
```

**Note**: credentials and baseUrl belong to the platform (model-connections.json), not to the Agent. A broken config only warns and falls back to the platform default.

## Thinking Effort

Platform-wide levels: `low | medium | high | max`

- when unset, no value is sent and the model default stands
- each adapter maps them to its own native levels
- **dsh and pi-sdk use different vocabulary**:
  - pi-sdk calls its top level `xhigh`
  - dsh calls its top level `max`
  - opencode's top level is also `max`
- switching thinking effort works by clearing `runtimeSessionId` and rebuilding

## Runtime Adapter Interface

```typescript
interface RuntimeAdapter {
  createSession(agent, model, thinkingLevel): Promise<RuntimeSession>
  resumeSession(sessionId): Promise<RuntimeSession>
  send(sessionId, message): AsyncIterable<RuntimeEvent>
  subscribe(sessionId, callback): void
  abort(sessionId): Promise<void>
}
```

## Native Event Mapping

| Platform event | Notes |
|---------|------|
| `agent_started` | the Agent starts executing |
| `message_delta` | message delta |
| `reasoning` | reasoning process |
| `tool_started` | tool call started |
| `tool_completed` | tool call completed |
| `agent_completed` | the Agent finished executing |
| `agent_error` | execution error |
| `run_cancelled` | execution cancelled |

## Busy Guard

Every adapter has a busy guard: calling `send` again before the previous round finished throws "session is busy".
