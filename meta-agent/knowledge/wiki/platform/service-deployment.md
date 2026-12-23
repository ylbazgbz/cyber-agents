# Service Deployment & Management

> Confidence: high | Source: scripts/ + server/ | Last updated: 2026-11
>
> **Two kinds of reader, and the commands are not interchangeable**: the `node common/scripts/server.mjs …` in this document only holds for **a platform source checkout** (cwd must be the checkout root). An Agent workspace lives under the data root and has no `common/`; to locate or restart the platform, an Agent always goes through `CYBER_AGENTS_API_BASE` (by default read from `<data root>/runtime/listen.json`).

## Prerequisites

```bash
cd <repository checkout root>
npm install                        # install server dependencies
npm --prefix common/ui install     # install UI dependencies (the UI lives in common/ui; there is no ui/ at the root)
npm run build                      # tsc to dist/ + build the UI into common/ui/dist (common/scripts/build-ui.mjs)
```

## Starting and Stopping

### Option 1: foreground (development debugging)

```bash
# One command starts everything: build first (UI included), then the API in the foreground — the UI is served by the API on the same port, no second terminal needed
npm run serve

# API only (foreground, Ctrl-C to exit); requires common/ui/dist to be built already (npm run build)
npm run api

# Only when editing the frontend and you need hot reload, start a separate Vite dev server (8092, /api proxied to $API_PORT, 12077 by default in a source checkout)
npm --prefix common/ui run dev
```

> `npm start` is not foreground: it equals `node common/scripts/server.mjs start` (a daemon, see option 2).

### Option 2: daemon (recommended)

> All four commands below run at the **platform source checkout root** (the `npm start` family are aliases). An installed build has no `common/scripts/`; there the desktop app / service manager starts it.

```bash
node common/scripts/server.mjs start     # start the API (the API hosts the UI)
node common/scripts/server.mjs stop      # stop
node common/scripts/server.mjs restart   # restart
node common/scripts/server.mjs status    # show status
# Aliases: npm start / npm stop / npm restart / npm status
# common/scripts/server.sh exists but is only a thin shell around server.mjs (the api still belongs to server.mjs, and it additionally starts the vite dev server); there is no scripts/server.sh without the common/ prefix (running it gives exit code 127)
```

The API's PID and log are not in the repository (the in-repo `.run/` only holds the vite dev server's `ui.pid`/`ui.log` when using `common/scripts/server.sh`; the old `api.pid`/`api.log` are no longer written):

```text
$XDG_RUNTIME_DIR/cyber-agents/api.pid          # default /run/user/<uid>/cyber-agents/api.pid
~/.local/state/cyber-agents/logs/api.log       # 5MB rotation: api.log.1 … .3
```

## Port Configuration

| Service | Default port | Env var / notes |
|------|---------|---------|
| API | 12077 (**default in a source checkout only**) | `API_PORT` (`common/server/platform.ts:88`); with `API_PORT=0` the port is random and the real port is written only to `<data root>/runtime/listen.json` |
| Web UI (served by the API on the **same port** out of `common/ui/dist`) | same as above | follows `API_PORT`; to change only the directory use `UI_DIST_DIR` |
| Vite dev server (started by hand only when editing the frontend) | 8092 | the port is hardcoded to 8092 in `common/ui/vite.config.ts:62` (the old `common/scripts/server.sh` overrides it with `--port $UI_PORT`); `UI_PORT` is also read by the API's cross-origin allowlist (`common/server/http.ts:150`, default 8092) |

## Health Check

```bash
# Locate the platform first (the platform-injected CYBER_AGENTS_API_BASE is the most reliable; the desktop build's port is random, so don't guess)
BASE="${CYBER_AGENTS_API_BASE:-http://127.0.0.1:$(jq -r .port "${CYBER_AGENTS_HOME:-$HOME/.local/share/cyber-agents}/runtime/listen.json")}"

# API health check
curl -s "$BASE/api/runtime"

# UI health check (same port as the API; 8092 only when a separate Vite dev server was started)
curl -s "$BASE/"
```

## Common Operations

```bash
# Show status (run at the source checkout root)
node common/scripts/server.mjs status

# Read the API log
tail -f ~/.local/state/cyber-agents/logs/api.log

# Stop (internally sends SIGTERM via the pid file; don't kill by hand)
node common/scripts/server.mjs stop
```

## Things to Watch Out For

- `./start.sh` is the interactive launcher at the root (starts the service and opens the browser); for scripted start/stop use `node common/scripts/server.mjs start|stop|restart|status` (**source checkout only**)
- The Agent side has no start/stop rights: to restart, go through `POST $CYBER_AGENTS_API_BASE/api/sessions/<id>/restart` (the platform restarts once this round ends and resumes the work), don't kill the process
- UI and API are served on the **same port**: `common/server/static.ts` serves `GET /`, `/assets/*` out of `common/ui/dist` (the directory comes from `uiDir` at `common/server/main.ts:122`); when the UI isn't built the static layer is simply absent and only the API remains. The Vite dev server (8092) is only for pure frontend iteration. `CLAUDE.md` "known pitfalls" is the authority — stop writing it as "the UI can only be served through Vite"
- The service binds `127.0.0.1`, has no authentication, and opens CORS wide — never treat it as an externally exposed service
