# A2A Protocol: Outbound and Inbound

> Confidence: high (source review on 2026-12-19 + local and cross-machine measurements) | Source: `common/engine/a2a/`, `common/server/routes/a2a.ts`, `common/tests/a2a-inbound.test.ts` | Last updated: 2026-12-19

**Read it when**: you want an Agent to call an external A2A Agent; you want to expose one Agent of this platform as an A2A server; you want an A2A conversation from another machine over an SSH tunnel; you are troubleshooting an inbound 404 / 401 / task-not-found.

## In One Line

Platform A2A has two legs, **outbound** and **inbound**: **outbound** goes through `/api/a2a/card` and `/api/a2a/send` (the platform / UI / scripts calling an external Agent); **inbound** goes through `GET /.well-known/agent-card.json` + `POST /a2a/rpc` (exposing one Agent as an A2A server; off by default, Bearer auth). The wire format stays on v0.3 (`kind` + lowercase states `working` / `completed`), while also accepting v1.0 method names (`SendMessage` / `GetTask` / `CancelTask`).

## Outbound (calling someone else)

| Entry | What it does | Source |
|---|---|---|
| `POST /api/a2a/card` | discovery: resolve the endpoint, echo the Agent Card | `common/server/routes/a2a.ts:168` |
| `POST /api/a2a/send` | send one text, return the final state, text, artifacts | `common/server/routes/a2a.ts:180` |
| `dispatch.mjs --a2a <url> "<prompt>"` / `--a2a-card <url>` | the same set from the command line (the script only carries the transport; the call happens platform-side) | `shared-pool/skills/dispatch-agent/scripts/dispatch.mjs:32` |

- Implementation: `common/engine/a2a/client.ts` — `fetchAgentCard` (`:148`), `resolveA2aAgent` (`:179`), `sendA2aMessage` (`:273`).
- `/api/a2a/send` request body: `url`, `text`, `token` (optional), `contextId` (optional, to continue a Session), `timeoutMs` / `totalTimeoutMs` / `pollIntervalMs` (see the input construction from `common/server/routes/a2a.ts:187` on).
- The outbound client speaks wire format v0.3: it sends `message/send` and polls `tasks/get`; on timeout it reports `A2A 请求超时（${timeoutMs}ms）` and `A2A 任务未在 ${totalTimeoutMs}ms 内完成`.

## Inbound (being called)

- `GET /.well-known/agent-card.json` (`common/server/routes/a2a.ts:125`): the Agent Card as bare JSON (no `{data}` envelope), `protocolVersion: "0.3.0"` (`common/engine/a2a/server.ts:57`), `url: /a2a/rpc`, `streaming: false`.
- `POST /a2a/rpc` (`common/server/routes/a2a.ts:137`–`:159`; the path constant `A2A_RPC_PATH` is at `common/engine/a2a/server.ts:29`): JSON-RPC 2.0, methods `SendMessage` / `message/send`, `GetTask` / `tasks/get`, `CancelTask` / `tasks/cancel`; parameter parsing `parseSendMessageParams` (`common/engine/a2a/server.ts:83`), state mapping `inboundTaskState` (`:114`).

**Switch and authentication**

- Config lives in `<data root>/runtime/a2a-inbound.json` (read at `common/server/routes/a2a.ts:43`), with fields `enabled`, `agent`, `token`, optionally `name`; parsed in `parseA2aInboundConfig` (`common/engine/a2a/server.ts:32`).
- File missing or `enabled !== true` → the endpoints are always **404** (don't leak that the endpoint exists).
- Every inbound request needs `Authorization: Bearer <token>`; constant-time comparison `tokenMatches` (`common/server/routes/a2a.ts:223`), missing / wrong → **401**.
- Only the **one** Agent named in the config is exposed; each message opens a new Session by default, and carrying the same `contextId` continues the same one.
- Routes are registered in `common/server/app.ts:47` (outbound and inbound are mounted together).

**Behavior and limits**

- The `taskId → Session + that round` mapping is in memory only (`common/server/routes/a2a.ts:34`): after a process restart, `GetTask` for an old taskId returns `Task not found` (-32001).
- `CancelTask` goes through the platform's `sessions.abort`, and the task comes back `canceled`.
- Not done: SSE streaming (`SendStreamingMessage`), the `TASK_STATE_*` state enum for pure v1.0 clients, OAuth2 / mTLS, gRPC, exposing several Agents.

## Cross-Machine Hookup (the Aliyun box is only a jump host, zero new ports)

The Aliyun box runs only sshd — no nginx changes, no new security-group ports (port 22 only) — following the same `ssh -L/-R` idea as the ops RDP setup; with `GatewayPorts no`, a forwarded opening listens only on the loopback of the Aliyun box / the target machine.

- Hang this machine's 8091 on the Aliyun loopback: `ssh -f -N -o ExitOnForwardFailure=yes -R 127.0.0.1:18491:127.0.0.1:8091 aliyun-relay`; then on the peer machine `ssh -L 127.0.0.1:18491:127.0.0.1:18491 aliyun-relay`, and call `/api/a2a/send` at `http://127.0.0.1:18491`.
- The route that interoperates today (the peer `office-relay` already ProxyJumps through aliyun-relay): on the home `14X`, run `ssh -f -N -o ExitOnForwardFailure=yes -L 127.0.0.1:18493:127.0.0.1:8091 office-relay`, then use `url: "http://127.0.0.1:18493"`.
- Measured (2026-12-19): home `14X` → office `office-host`, the A2A conversation came back `completed` (the reply carried the peer's hostname and version; taskId `e5550e8c-c151-4997-a9e3-b646f27e10d9`, contextId `28114cda-33ed-4307-8280-08b3639c28e7`; the peer persisted it and retitled it to rank first in recents); the other direction (Aliyun loopback 18491 → home 8091) also worked on its first try (about 36s).
- Calling itself inside one instance only proves the channel works (the Session lands in the same database); don't take it as cross-deployment interop.

## Enabling It (single machine)

1. Write `<data root>/runtime/a2a-inbound.json` (`chmod 600`): `{"enabled":true,"agent":"<Agent name>","token":"<random string>"}` (optionally `"name":"display name"`).
2. Restart the platform for it to take effect: `node <app dir>/common/scripts/server.mjs restart` (if dev isn't installed, follow the deployment flow).
3. Re-verify: `GET /.well-known/agent-card.json` with the token should be 200; without the token 401; after deleting the file or with `enabled:false`, both endpoints should be 404.
4. The token lives only in the config file (keep a copy in a separate 600-mode file); never write it into memory / knowledge / docs.

## Tests and Provenance

- Unit tests: 7 cases in `common/tests/a2a-inbound.test.ts` — unconfigured 404 (`:110`), 401 and the bare-JSON Card (`:121`), `message/send`→`tasks/get` (`:139`), v1.0 method names and parameter shapes (`:164`), contextId continuation and failure state (`:178`), protocol-level error codes (`:197`), `CancelTask` (`:209`).
- Implementation commit: `b1f36e73` (feat(a2a): inbound endpoints (Agent Card + JSON-RPC), off by default, Bearer auth).
- Live measurement: the evening of 2026-12-19 (Asia/Shanghai), two independent platform instances, home `14X` and office `office-host`, interoperating.

## Related

- Before changing platform A2A code, check the module map and entry points → [Platform Architecture](platform-architecture.md)
- To work out how the Shared Pool is read by all Agents (who can see a knowledge entry placed in the pool) → [How the Shared Pool Relates to Agents](shared-pool.md)
- To change runtime configuration, restart, read logs → [Runtime Configuration](runtime-configuration.md)
- To deploy / roll back / switch machines → [Service Deployment](service-deployment.md)
- To hand work to another Agent (choosing the entry among A2A / local subagent) → skill `dispatch-agent` (`shared-pool/skills/dispatch-agent/SKILL.md`)
