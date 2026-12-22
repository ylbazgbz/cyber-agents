# Platform Known Issues

> Confidence: high | Source: platform source + local runtime measurements | Last updated: 2026-10-14

This page records **platform-level leftover issues that have been located but not fixed yet**, for later decisions / self-evolution to draw on.

## 1. Optional runtime dependencies don't persist: a claude "activation" is wiped by the next release

- **Symptom**: after `npm i @anthropic-ai/claude-agent-sdk` in the platform install directory, `claude healthy=true`; after one `platform-dev-release` run (pack → install `-dev` → restart), `claude` is back to `healthy=false`.
- **Root cause**:
  - `pruneDeps()` in the packaging scripts `common/scripts/package.mjs` / `release.mjs`, on top of `npm prune --omit=dev`, **deletes `@anthropic-ai/claude-agent-sdk*` explicitly by name** (it is the platform's only optionalDependency and carries a ~254MB `claude-agent-sdk-linux-x64` binary).
  - `-dev` is an **installed-state payload directory** (no `tsconfig.json`); every deployment **replaces the whole package**, so anything installed by hand is overwritten with it.
  - The platform **has no "activate / install a runtime" layer**: `common/server/routes/runtime.ts` only has the read-only `GET /api/runtime(_/runtimes)`; the adapter's `loadSdk()` resolves straight out of the install directory's `node_modules`; and there is neither a runtime deps directory nor an "enabled" state file under dataRoot.
- **Impact**: the claude runtime breaks on every platform upgrade. Adapters like `dsh-sdk` that likewise `import` bare survive only because their dependency happens to be an ordinary dependency — what is missing is the whole layer of "optional runtime dependencies".
- **Conclusion**: **"activated" ≠ persistent**. The dependency was installed in a place an upgrade deletes, and the platform doesn't know it should put it back for you.
- **Candidate fixes** (change platform source, via `platform-dev-release`, needs separate approval):
  1. Stop deleting the SDK by name when packaging — cost: the install package grows by about +113MB (compressed), disk by about +259MB.
  2. Add a persistence mechanism — `dataRoot/runtime/deps/` as the install point for optional runtime dependencies, adapters resolving from there first (`createRequire`), recording "enabled runtimes", and reinstalling automatically at start / upgrade. Package size stays ~10MB, downloaded only on first enable.
- **Current state**: **unfixed, leftover** (no platform file was touched this round).

## 2. The dsh runtime has no per-turn timeout: a stuck model step hangs forever

- **Symptom**: a dsh Session produces no output for a long time on some step and the UI keeps spinning, only ending as `aborted` when the Session is destroyed (restart / manual stop).
- **Measured**: of the meta-agent's 5 dsh Sessions, 4 were normal (largest in-turn event gap 11–32s) and 1, `b7ca818f`, **sat empty for 717s (about 12 minutes)** between `step/start → assistant/message`, finally `turn/end reason={kind: aborted, reason: {kind: disposed}}`.
- **Root cause** (adapter `common/engine/runtime/adapters/dsh-sdk.js`):
  - The turn watchdog is `timeoutSeconds` = `DEFAULT_TIMEOUT_SECONDS` = **86400s (24 hours)**, which amounts to no timeout.
  - A turn only settles on `session.status idle` / `turn/end`; a hung turn never settles → `expectingTurn` stays true forever, and every later `send` throws `Dsh SDK session is busy`, **only a platform restart clears it**.
- **Aggravating factors**:
  - dsh keeps one full harness child process per Session (about 150MB, about 11 threads); starting it loads about 180 plugins + rebuilds a profile of about 187 junctions; measured cold start about 10s, warm start 1.5–2.5s, handshake timeout set to 120s (one retry allowed).
  - The adapter's `DEFAULT_IDLE_SECONDS = 300`: after 5 idle minutes the harness is reclaimed, and the next message pays another cold start.
  - Local memory: 27/31GB used, only 3.8GB free; model calls all go through the local proxy `127.0.0.1:1083` — one slow proxy or upstream shows up directly as "stuck".
- **Current state**: **unfixed, leftover** (under observation).

## 3. An empty reply counts as "completed" — what the user sees is no reaction

- **Symptom**: after the user sends an instruction the Agent doesn't reply, and the platform records the round as `completed`. The user has to send another "hello？" to get an answer.
- **Measured**: `自开发agent` Session `e3774256` — right after the user's "ok, 开干" came an **assistant message with empty `text` and `status=completed`**; the next user message was "hello？".
- **Root cause**: the platform has no "empty output" guard. Searching `dist/common/engine/session/` and `adapters/pi-sdk.js`, `adapters/dsh-sdk.js` finds no check for empty content on `agent_completed`; the adapter emits `agent_completed` (empty content) all the same when the model returns nothing.
- **Current state**: **unfixed, leftover**. Suggestion: when `agent_completed` has empty content, make it a retryable failure, or state plainly "the model returned empty content".

## 4. The model gateway is unstable + the platform is blind to retries/hangs and has no safety net

- **Symptom**: a turn produces no output and no hint for a long time; sometimes it just fails after several retries.
- **Measured** (the `自开发agent` dsh Sessions):
  - `8c47dea9`: all 23 `assistant/attempt` were **0-token empty responses**, triggering 22 `llm/retry-started`; turn 4 ended with `Connection error. TRANSPORT`.
  - `55f0afc0`: step 8 had an **interval of 845s (about 14 minutes)** from `step/start` to the first `assistant/attempt`.
  - `7c4cb21a`: failed with `Connection error. TRANSPORT` after 5 retries in a row.
- **Root cause (platform side)**: the dsh adapter's `onSessionEvent` maps only `assistant/message` / `assistant/chunk` / `tool/*` / `turn/end` and **does not map `assistant/attempt` / `llm/retry-started`** → zero UI feedback during retries; the turn watchdog is `DEFAULT_TIMEOUT_SECONDS` = 86400s, i.e. no safety net (same as §2).
- **Note**: the gateway is third-party (the connection goes through `api.commandcode.ai` + the local proxy `127.0.0.1:1083`), so instability is an external factor; but **not noticing, not hinting, not timing out** is a platform problem.
- **Current state**: **unfixed, leftover**. Suggestion: map `llm/retry-started` into a displayable "retrying" event, and give turns a real ceiling.

## 5. A deployment restart cuts every running turn; recovery keeps the `active + failed` combination and a synthesized message

- **Symptom**: on every `platform-dev-release` / restart, running tasks are cut off in place.
- **Measured**: `自开发agent`'s `eccc4fb3` and `5d31f5b5` are both `status=active, executionStatus=failed`; the assistant message is either the platform-synthesized text "（本轮被服务器重启打断，未产出正式回复…）" or just half a sentence (`I'll start by reading the task file.`, `status=cancelled`). The log line `Recovered N session(s) interrupted by a server restart` shows up again and again (dozens of times).
- **Root cause**: `recoverStaleExecutions()` → `settleStaleExecution()` sets `executionStatus` to `failed`, marks the user message that started the turn `failed`, and writes the leftover draft as an assistant message with `status=cancelled`, but **does not change `status`** (it stays `active`). That is in-design behavior, but opaque to the user.
- **Current state**: **watch item** (not a plain bug). The real question is: can a deployment avoid cutting off running tasks.

## 6. Failed model connections are probed repeatedly, flooding the logs

- **Symptom**: the log repeats `Pi SDK model discovery failed for CC-Switch … HTTP 404` and `Xiaomi MiMo … HTTP 401`, retried on every model listing, with no backoff and no suppression.
- **Source**: model discovery in `dist/common/engine/runtime/model-catalog.js` throws directly, and the caller retries each time.
- **Current state**: **unfixed, leftover** (low severity). Suggestion: suppress / back off for a while on known-failed connections, or let the user mark a connection "disabled".

## Appendix: global Session state distribution (2026-10-14 snapshot)

- Scanning every Agent's `sessions/*.json`: `(active, succeeded)` 75, `(active, failed)` 15, `(aborted, cancelled)` 4, `(active, idle)` 4, `(active, running)` 2.
- `status` (Session lifecycle) and `executionStatus` (the latest round's result) are two dimensions; if the UI doesn't tell them apart, it reads as "shown as active, actually this round has failed".
