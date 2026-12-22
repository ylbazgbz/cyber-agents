# Common Troubleshooting Patterns

> Confidence: high | Source: CLAUDE.md known pitfalls + code analysis | Last updated: 2026-09

## Service Startup Problems

### Problem: port already in use

```bash
# The port is not hardcoded: the real port is written only to <data root>/runtime/listen.json (desktop build API_PORT=0, random)
DATA="${CYBER_AGENTS_HOME:-$HOME/.local/share/cyber-agents}"
lsof -i :$(jq -r .port "$DATA/runtime/listen.json")
lsof -i :8092          # only the Vite dev server is fixed at 8092

# Kill the process holding it (first confirm it is an orphan of this platform, not some other service)
kill $(lsof -t -i :$(jq -r .port "$DATA/runtime/listen.json"))
```

### Problem: node_modules missing

```bash
npm install
npm --prefix common/ui install
npm run build
```

### Problem: TypeScript compilation fails

```bash
npm run typecheck   # check only, no output
npm run build       # compile to dist/
```

## Runtime Problems

### Problem: session is busy

Cause: a new message was sent before the previous round finished executing.

Fix: wait for the previous round to finish, or abort the current execution.

### Problem: Runtime Session rebuild

Symptom: after switching model / provider / permissions, the session behaves oddly.

Cause: switching runtime / model / permissions clears `runtimeSessionId`, so it is rebuilt on the next send.

Fix: normal behavior; the rebuild injects the projected context.

### Problem: the Agent can't see a new skill

Symptom: a skill was added or changed, but the Agent shows no reaction.

Cause: changes to `agent.md` / `skills/` take effect only on the **next round** (the platform's fingerprint comparison triggers a runtime session rebuild).

Fix: open a new session, or wait for the next round of the current session.

## Known Pitfalls

| Problem | Location | Notes |
|------|------|------|
| Unresolved merge conflict markers | `README.md:79-82` | historical leftover |
| Outdated meta-agent path | `README.md` + older versions | wrote the meta-agent as `agents/meta-agent/` |
| UI won't open (blank / 404) | `common/ui/dist` | the UI is served by the API on the **same port** out of `common/ui/dist`; a missing directory means it was never built (`npm run build`), not "nobody is serving the static assets" |
| .gitignore coverage | repo root | `dist/` `node_modules/` `/runtime/` `/agents/` `sessions/` `.run/` |

## Test Problems

### Problem: tests fail but the code didn't change

Check: is it a flaky test. The slower / more flaky tests:
- `agent.test.ts` (runs real git)
- `storage.test.ts` (runs real git)
- `runtime.test.ts` (starts a real Node process + polling)
- `runtime-pi.test.ts`, `runtime-dsh-sdk.test.ts` (timing sensitive)

### Problem: running a single test file

```bash
npx vitest run tests/session.test.ts
npx vitest run -t "rejects malformed JSON"
```

## File Sandbox Problems

Symptom: writing a file returns `权限不够` or `sandbox: file access denied`.

Cause: the DSH file sandbox. Writes outside the session workspace are blocked.

Fix:
1. Work inside the session workspace
2. Or run the install script by hand
3. Or escalate in a session that has an approval channel
