---
name: runtime-ops
version: 2.0.1
category: ops
level: L1
description: Onboard a runtime into the platform — work out whether "onboarding" actually means installing a package, probing a contract, or filling in a path, execute along the matching channel, and finish by re-verifying against the platform's real probe. Use this skill when the user clicks "onboard" in the runtime list, asks "why is a runtime unavailable / how do I get Claude, DSH, or opencode working", or needs to confirm whether a runtime can pick the models from a platform connection.
inputs:
  - runtime (runtime id, e.g. claude-acp | claude | dsh-acp | dsh | opencode | codex | pi-sdk)
outputs:
  - The runtime's real state (healthy / install / contract / available models), plus the next step to make it available (already available / installed / awaiting approval / hand to a human)
dependencies:
  - The platform service is running (address from `CYBER_AGENTS_API_BASE`, default `<data root>/runtime/listen.json`; the desktop build uses a random port, don't hardcode it)
  - On-demand install and contract onboarding need node / npm on this machine
next_skills:
  - project-ops
  - project-troubleshoot
---

# Skill: Runtime Operations (runtime onboarding)

## 1. Purpose

Answer "why can't this runtime be used / how do I get it working" clearly, and turn it into something usable.

Key insight: **"onboarding" is not one action but three completely different channels.**

| Channel | Applies to | Who does it | Platform API |
|---|---|---|---|
| **On-demand install** | `claude-acp` (currently the only one) | **the platform itself** (npm into the data directory) | `POST /api/runtime/:name/install` |
| **Contract onboarding** | `claude`, `dsh` (`contractDriven`) | **the Meta-Agent** (probe the CLI's arguments live, write the contract file) | `POST /api/runtime/:name/activate` → opens a session |
| **Path card** | any CLI that can't be discovered | **a human** (enter the absolute path on the settings page) | `runtime/runtime-commands.json` |

Decide which one it is before acting — the wrong channel turns into "installed something nobody needed" or "guessed a fake contract".

## 2. Scope

Owns:
- Read the platform's real state (`/api/runtime/runtimes`) and explain what `healthy` / `install.state` / contract / model list each mean
- Decide which channel applies, give a plan, and wait for approval
- During contract onboarding, **follow the instructions the platform hands you** to probe and write the contract (that one file only)
- Re-verify: it really becomes available in the platform

Does not own:
- **Configuring model connections (provider / baseURL / key)** — that is root platform config, done by a human in "Model Providers"
- Starting/stopping the platform or changing startup variables (`RUNTIME_*`)
- Running `npm i -g` for anything on the user's behalf (`claude-acp` is installed by the platform; `claude` / `dsh` / `opencode` / `codex` are **the user's own CLIs**, which the platform does not distribute)

## 3. When to Use

- "Onboard" is clicked in the runtime list (the UI opens a session, or arrives as "I want to onboard runtime `<id>`")
- The user asks "why is some runtime unavailable / fix it for me / can I use Claude or DSH"
- The user asks "can this runtime pick the models from a platform connection"

## 4. Inputs

| Parameter | Required | Notes |
|---|---|---|
| runtime | yes | Runtime id. After the UI merges the display, one row represents one **family** (see §7.1) |

## 5. Core Principles

1. **`healthy` is the only truth** — every time the platform lists runtimes it runs that runtime's health check live. There is no such thing as "flip a switch".
2. **Verify before planning, get approval before acting** — don't change the environment or install anything unless the user explicitly approves.
3. **Installed ≠ able to chat** — the model side is still missing (login / connection / default model). Say so plainly and separately.
4. **Don't guess** — for a runtime that isn't in the recipe, ask the user how to install it; don't try installing.

## 6. Three-minute verification

```bash
# Platform address: both dev and desktop builds get CYBER_AGENTS_API_BASE injected by the platform; without it, read runtime/listen.json under the data root
BASE="${CYBER_AGENTS_API_BASE:-$(node -e 'const fs=require("fs"),p=require("path");const r=process.env.CYBER_AGENTS_HOME||p.join(require("os").homedir(),".local/share/cyber-agents");try{console.log("http://127.0.0.1:"+JSON.parse(fs.readFileSync(p.join(r,"runtime","listen.json"),"utf8")).port)}catch{}')}"
[ -n "$BASE" ] || { echo "cannot get the platform address: the platform is not running, or this shell did not inherit CYBER_AGENTS_API_BASE" >&2; }
curl -s "$BASE/api/runtime/runtimes" | head -c 4000
```

Each entry looks like this (after family merging):

```json
{ "runtime": "dsh-acp", "healthy": true,
  "models": [{ "id": "default", "name": "runtime default model" }, { "id": "connection-deepseek/deepseek-flash", "name": "…" }],
  "capabilities": { "connectionModels": true, ... },
  "install": { "package": "…", "version": "…", "state": "available" },
  "channels": [ { "runtime": "dsh-acp", "healthy": true, "preferred": true },
                { "runtime": "dsh",     "healthy": true, "preferred": false } ] }
```

Criteria:

- `healthy: true` → available, **don't install again**.
- `healthy: false` + `install.state: "available"` → use **on-demand install** (§7.2).
- `install.state: "blocked"` → **preconditions are not met (no `claude` CLI or no `npm` on this machine); installing would be pointless**. Such rows are **not in the catalog at all** (`keep` in `runtime.ts`, since 0.1.43) — what the user sees as "there is no such row" is exactly this case. Don't POST install (it will just return `blocked` as-is), and don't invent a button for it.
- `healthy: false` with `install` empty → this machine doesn't have that CLI, or PATH can't find it → have the user install it / fill in the path (§7.4).
- **The row being absent from the list** is itself "unavailable": the row is guaranteed to appear when any channel in the family is available or **the platform can install it itself** (`install.state ≠ blocked`); the whole row disappearing = it can't be discovered and the platform can't supply it either.

> **The list is cached, and it is not "fresh as soon as it expires":** the server cache is about 30s, and **the first request after expiry still returns the old value** while the rebuild runs in the background (a rebuild runs each runtime's health check and model discovery live, taking a few seconds); **the second request is the new value**. The frontend (top-right switcher / runtime picker) caches this list too, and only fetches it once when opened.
>
> So when a fresh install still shows `healthy: false`, the right order is: **have the user refresh the page → wait one cycle, then query the API a second time → only then consider a restart**. **Do not reinstall because of a cached value.**

## 7. Knowledge

### 7.1 Runtimes are merged into families

| family | Default channel (that UI row) | Fallback channel | Whose CLI |
|---|---|---|---|
| `claude` | `claude-acp` (ACP protocol) | `claude` (contract CLI) | the `claude` the user installed themselves |
| `dsh` | `dsh-acp` (`dsh --profile acp`) | `dsh` (contract CLI) | the `dsh` the user installed themselves |
| — | `pi-sdk` (shipped with the platform, always available) | — | built into the platform |
| — | `opencode`, `codex` | — | CLIs the user installed themselves |

What the merging means in a few points:

- `claude` and `claude-acp` **never** appear in the catalog at the same time; choosing Claude uses `claude-acp`.
- Old sessions bound to the fallback channel still run (they map back to the same row via `channels`, so they don't show as "unavailable").
- When the default channel can't run but the fallback can, the UI offers a "use the CLI" side path — that is an **action**, not a label.
- **Model capability differs per channel** (this is the price of merging — make sure to say it clearly):
  - `claude-acp` / `claude`: the model list has **only one entry, "runtime default model"**, with `connectionModels: false`. The platform **does not pass** `--model`, and does not push connection models into Claude Code. This is **by design**, not a missing feature — third-party model names make Claude Code run a reduced setup (the system prompt drops from ~28k to ~6.4k) and cache hit rates fall from ~90% to single digits. To change models, map on the **gateway/proxy** side (the CLI emits the native name, the gateway rewrites it into the target model).
  - `dsh-acp`: `connectionModels: true`. The model list = "runtime default model" + the models from platform connections + dsh's own routing models; picking one pushes it down through ACP's `session/set_config_option`, and **switching models mid-session does not restart the process**.

### 7.2 On-demand install (`claude-acp`, done by the platform)

```bash
curl -s -X POST "$BASE/api/runtime/claude-acp/install"      # 202 → {"state":"installing"}
curl -s "$BASE/api/runtime/runtimes" | grep -o '"runtime":"claude-acp"[^}]*'
```

- Package: `@agentclientprotocol/claude-agent-acp@0.93.0`, landing at `<runtimeRoot>/deps/claude-agent-acp` (about **68–71MB**).
- It uses `--omit=optional`: that package's optional dependency drags in Anthropic's 255MB platform-specific CLI; the platform points `CLAUDE_CODE_EXECUTABLE` back at **the `claude` the user already installed**, so only a quarter gets installed.
- **Usable the moment it's installed, no platform restart needed** (the command is looked up fresh each time: absolute path from settings → the copy in `deps` → PATH).
- Exit code 0 isn't enough: the platform also confirms `node_modules/.bin/claude-agent-acp` really exists; the failure reason is in the `error` of `install.state=failed`.
- **Not preinstalled and not bundled**: `install.state:"available"` is the normal steady state meaning "installable", and it stays `available` after installing — **judge installed-or-not by `healthy`, not by state**.
- 409 = this runtime has no install declaration (don't force an install; see §7.4); 503 = this instance has no data root.

### 7.3 Contract onboarding (`claude` / `dsh`, done by the Meta-Agent)

"How do this CLI's arguments go together" can only be probed live, so the platform doesn't hardcode arguments; it opens a **Meta-Agent session** to probe once and freeze the conclusion as a contract:

```bash
curl -s -X POST "$BASE/api/runtime/dsh/activate"   # 201 → {"sessionId": "…"}
```

- Prerequisite: the runtime **must already be `healthy`** (if it isn't installed you can't even probe `--version`, and all you'll write is a guessed contract) → otherwise 409; install it / fill in the path per §7.4 first.
- The prompt the platform gives you asks you to: probe `--version`, read `--help`, **actually run it once** to capture stdout, then write `<runtimeRoot>/<runtime>/contract.json`.
- **Write that one file only**; don't change platform code, don't change config, and clean up temp files.
- From then on the platform only reads this contract (models / thinking effort / permissions / identity / session resumption all build argv from it). So "the actual output is the authority" — don't write from memory.
- `dsh`'s output interpretation lives in its dedicated adapter (`outputMappingInAdapter`); the contract only needs to answer "how do the arguments go together" and doesn't need `stream` rules.

### 7.4 Can't install / can't discover: the path card

A platform launched from a desktop icon or at boot often has a process PATH without the nvm / bun directories → it can't discover the CLI the user installed, and the UI just shows "unavailable".

```bash
# Settings → Runtimes → enter the absolute path of that runtime's executable
cat "$DATA_ROOT/runtime/runtime-commands.json"    # {"claude": "/home/u/.nvm/…/bin/claude", "dsh": "…"}
```

- Resolution order: **settings → `RUNTIME_<NAME>_COMMAND` → PATH**.
- **Takes effect on the next start** (the adapter only gets the command once, at construction).
- Installing a CLI is **the user's business** (`npm i -g @anthropic-ai/claude-code` / `@openai/codex` / `opencode-ai` / dsh): that is a machine-level action and needs the user's approval; never add `sudo`.

### 7.5 Why dsh can pick the models from platform connections (where nothing is guessed)

The platform renders each **protocol-compatible** connection as a provider route of dsh's own and writes them into a temporary `--patch` overlay (`<runtimeRoot>/dsh-acp/connections.yml`, 0600):

- Has an OpenAI-compatible `baseUrl` → `openai-completions`; only `anthropicBaseUrl` → `anthropic-messages`; a connection with neither is **not connected**.
- Model list = the connection endpoint's `/models` + ids the user typed in by hand; if both are empty → no route is generated for that connection (the dropdown won't pretend to have any).
- Keys are passed only through the **child process environment** `CYBER_DSH_CONN_<ID>_KEY`: never written to disk, never in argv.
- The model id is dsh's own `<route>/<model>` (e.g. `connection-deepseek/deepseek-flash`); the platform **does not translate** ids.
- `--patch` is a **whole-tree replacement**, not a deep merge: when the user declared `llm-pi-ai.providers` in their own dsh profile, the platform **skips the overlay** and only warns once (better a few models short than destroying the user's config).
- When none of the connection models show up, check the connection itself first: `/models` 401 = expired key (this is exactly the GLM / Xiaomi MiMo case), not a dsh problem.

## 8. Process

```text
Get "onboard <id>" or "why is it unavailable"
   ↓
① Verify: read /api/runtime/runtimes and find that row (not found ≠ the platform doesn't support it, see §7.1)
   ↓ healthy=true → say plainly "already available", and stop (don't reinstall)
② Classify:
   ├ install.state = blocked → this row does not appear in the list; when the user asks "why is there no Claude", have them install the CLI that blockedBy says is missing (`claude` / `npm`), don't force an install (§13)
   ├ install.state has a value (available/installing/failed) → on-demand install (the platform can do it: one click / one POST)
   ├ contractDriven and healthy → contract onboarding (the platform opens a session so **you** probe the arguments and write the contract)
   └ anything else → the user installs the CLI or fills in the path card
③ Give a plan (what to install / why / how to verify / how to back out) → **stop and wait for approval**
④ Execute (after approval)
⑤ Re-verify: healthy=true (**query twice**: with the SWR cache, the first request after expiry still returns the old value)
⑥ Report: it works now + what is still missing (the model side)
```

## 9. Decision Rules

| Situation | How to handle |
|---|---|
| Already `healthy: true` | Don't install, don't onboard; say plainly that it's already available |
| Has `install` but `healthy: false` | Use on-demand install (here `install.state` is always `available`/`failed`); **do not** `npm i -g` that package |
| `install.state: "blocked"` | The row **is not in the list**: first have the user install the missing CLI (`claude` / `npm`); once installed it turns `available` automatically and appears in the catalog; **do not** bypass the UI to POST install |
| Has `install` and `healthy: true` | Already installed; `install.state` is still `available`, no need to click again |
| `contractDriven` and `healthy` but the contract is missing/expired | Use contract onboarding; the contract is written **only** under `runtimeRoot` |
| `contractDriven` but `healthy: false` | Fix "won't run" first (install the CLI / fill in the path); **do not** attempt onboarding (it would write a guessed contract) |
| Freshly installed but still `false` (no error) | List cache is 30s + stale-while-revalidate: the first request after expiry still returns the old value | refresh the page → wait one cycle → query the API a **second** time; **don't reinstall** |
| The whole row is absent | Can't be discovered and the platform can't supply it (`blocked` counts here too) → ask the user whether it's installed, and fill in the path |
| The user hasn't approved | Give the plan only, execute nothing |
| Insufficient permissions (EACCES) | No `sudo`; offer a user-level install or a prefix change |

## 10. Anti-Patterns

- ❌ Reinstalling / editing config the moment `healthy: false` shows after an install (rule out the SWR cache first: the first request after expiry returns the old value by design)
- ❌ Reading `install.state: "available"` as "not installed properly" (judge by `healthy` only)
- ❌ `npm i -g @agentclientprotocol/claude-agent-acp` (the platform installs on demand into deps; a global install lets versions drift)
- ❌ Passing `--model <third-party id>` to Claude so that "models can be picked" (the cache collapses; to change models, map at the gateway)
- ❌ Editing `runtime-commands.json` and calling it a failure before the restart (it only takes effect on the next start)
- ❌ Editing platform code or other config while doing contract onboarding (write that one file only)
- ❌ Declaring "you can chat now" because the CLI got installed (login / connection / default model are still missing)
- ❌ Installing anything with `sudo`

## 11. Constraints

**Hard**
- Without the user's **explicit approval**, don't install, don't write to system directories, don't touch `runtime-commands.json`.
- Don't configure model connections (provider / baseURL / key) — that is the human's root config.
- Never add `sudo`; don't guess install commands (if it isn't in the recipe, say you're not sure).
- Contract onboarding writes only the one `contract.json` the platform specifies; no platform code changes, no other config changes.
- Don't change the internal config of the runtime under test (dsh's profile especially): better a few models short than destroying the user's config.

**Soft**
- `claude-acp` goes through the platform's on-demand install (never a global install); the other CLIs are the user's machine-level choice — hand over the command and let the user run it.
- State the costs clearly in the report: size (~70MB), whether a restart is needed, model capability limits.

## 12. Examples

### Example 1: the user clicks "onboard" for Claude (the family default, ACP)

1. Verify: `claude-acp healthy=false`, `install.state=available` — this only says **the ACP entry point is not installed** (nothing to do with the `claude` CLI itself)
2. First confirm whether the user's own `claude` is there: `claude --version`, or look at the `healthy` of the `claude` entry in that family's `channels`
   - Present → click "onboard" (the platform npm-installs the ACP entry point, ~70MB, no restart after installing)
   - Absent → have the user install the Claude Code CLI first (or fill in the path card); otherwise even with the ACP entry point installed it won't start
3. After approval, `POST /api/runtime/claude-acp/install` → poll until `healthy=true`
4. Report: Claude is available; the model is fixed to "runtime default model"; to change models, map at the gateway

### Example 2: the user asks "can dsh use the DeepSeek configured in the platform"

→ Not an "onboard" case. Look straight at `dsh-acp`'s `models`: if `connection-deepseek/…` appears, it is already using the platform connection (§7.5). If it doesn't appear, walk §7.5's boundaries one by one: does the connection have a baseUrl, does `/models` return 401, does the profile declare its own providers.

### Example 3: a runtime works on Linux but the desktop build can't discover it

→ Path card (§7.4): have the user enter the absolute path under "Settings → Runtimes", then restart the platform and re-verify.

### Example 4 (counter-example): "fixing" Claude's connection models

The user complains "I can't pick my DeepSeek in Claude". The counter-example is adding a "connect third-party models directly" argument to the platform — upstream runs a reduced setup and the cache falls off a cliff. The right reply: Claude only accepts native model names; map native names like `sonnet` to the target model at the **gateway**; nothing changes on the platform side.

## 13. Failure Handling

| Symptom | How to handle |
|---|---|
| Install request returns 409 | This runtime doesn't support platform install → install the CLI / use the path card; don't force it |
| Install request returns 503 | The instance has no data-root info (rare) → hand to a human to restart an instance that has a data root |
| `blockedBy.missing = npm` | Only visible in the POST response (the catalog no longer lists such rows): this machine has no npm (the slim package bundles it; older packages / self-built ones don't) → install Node.js, or run `npm i` manually and then fill in the absolute path |
| `blockedBy.missing = claude` | Same: `claude-acp` is only a **driver layer**; what actually runs is the user's own Claude Code → install the `claude` CLI first (the platform does not distribute it), and only then does the row reappear in the catalog |
| `install.state=failed` | Quote the `error` **verbatim** (network / permission / version), offer an alternative path; no sugar-coating |
| Still unavailable after contract onboarding | Read `<runtimeRoot>/<runtime>/contract.json` and check whether `cliVersion` / `helpFingerprint` match; a contract goes stale once the CLI is upgraded — re-onboard instead of hand-editing |
| Still `false` after install, no error | Rule out the cache first (§6), then confirm the package is really in `node_modules` |
| Everything looks fine but the user says they can't pick models | Check that channel's `connectionModels` (§7.1) — not supporting it is by design, not a fault |

## 14. Collaboration

| Scenario | Go to |
|---|---|
| The runtime itself errors / a session won't start | `project-troubleshoot` (look at the real logs along the chain first) |
| Platform service start/stop, ports, logs | `project-ops` |
| Connection / key / provider config | Hand to a human (the "Model Providers" page) |
| Probing and writing the contract during contract onboarding | this skill (the platform sends you the instructions inside the session) |
| A pit you keep stepping into | `self-improve` (fix this skill or `knowledge/wiki/platform/runtime-activation.md`) |

## 15. Quality Criteria

- You said which channel it is, why, and what it costs (size / cache / restart needed)
- Re-verification has evidence (`healthy` false → true), not "should be fine by now"; **when in doubt, query a second time** (the SWR cache returns the old value first)
- No machine-level action without approval
- You honestly separate "the runtime is lit up" from "you can chat and pick the model you want"
