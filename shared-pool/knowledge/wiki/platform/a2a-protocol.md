# A2A 协议：出站与入站

> 置信度：高（2026-12-19 源码核对 + 单机 / 跨机器实测）| 来源：`common/engine/a2a/`、`common/server/routes/a2a.ts`、`common/tests/a2a-inbound.test.ts` | 最后更新：2026-12-19

**问什么时读它**：要让某个 Agent 调外部 A2A Agent；要把本平台一个 Agent 暴露成 A2A 服务端；要从另一台机器经 SSH 隧道做 A2A 对话；排查入站 404 / 401 / 任务查不到。

## 一句话

平台 A2A 是「出站 + 入站」两条腿：**出站**走 `/api/a2a/card`、`/api/a2a/send`（平台 / UI / 脚本调外部 Agent）；**入站**走 `GET /.well-known/agent-card.json` + `POST /a2a/rpc`（把一个 Agent 当 A2A 服务端暴露，默认关闭、Bearer 鉴权）。线格式沿用 v0.3（`kind` + 小写状态 `working` / `completed`），同时接受 v1.0 的方法名（`SendMessage` / `GetTask` / `CancelTask`）。

## 出站（调别人）

| 入口 | 做什么 | 源码 |
|---|---|---|
| `POST /api/a2a/card` | 发现：解析 endpoint、回显 Agent Card | `common/server/routes/a2a.ts:168` |
| `POST /api/a2a/send` | 发一条文本，返回终态、文本、artifacts | `common/server/routes/a2a.ts:180` |
| `dispatch.mjs --a2a <url> "<prompt>"` / `--a2a-card <url>` | 命令行同一套（脚本只做传输，调用在平台侧） | `shared-pool/skills/dispatch-agent/scripts/dispatch.mjs:32` |

- 实现：`common/engine/a2a/client.ts` —— `fetchAgentCard`（`:148`）、`resolveA2aAgent`（`:179`）、`sendA2aMessage`（`:273`）。
- `/api/a2a/send` 请求体：`url`、`text`、`token`（可选）、`contextId`（可选，续会话）、`timeoutMs` / `totalTimeoutMs` / `pollIntervalMs`（见 `common/server/routes/a2a.ts:187` 起的入参构造）。
- 出站客户端线格式是 v0.3：发 `message/send`、轮询 `tasks/get`；超时报 `A2A 请求超时（${timeoutMs}ms）`、`A2A 任务未在 ${totalTimeoutMs}ms 内完成`。

## 入站（被调）

- `GET /.well-known/agent-card.json`（`common/server/routes/a2a.ts:125`）：Agent Card 裸 JSON（不套 `{data}` 信封），`protocolVersion: "0.3.0"`（`common/engine/a2a/server.ts:57`）、`url: /a2a/rpc`、`streaming: false`。
- `POST /a2a/rpc`（`common/server/routes/a2a.ts:137`–`:159`，路径常量 `A2A_RPC_PATH` 在 `common/engine/a2a/server.ts:29`）：JSON-RPC 2.0，方法 `SendMessage` / `message/send`、`GetTask` / `tasks/get`、`CancelTask` / `tasks/cancel`；参数解析 `parseSendMessageParams`（`common/engine/a2a/server.ts:83`），状态映射 `inboundTaskState`（`:114`）。

**开关与鉴权**

- 配置在 `<数据根>/runtime/a2a-inbound.json`（`common/server/routes/a2a.ts:43` 读取），字段 `enabled`、`agent`、`token`，可加 `name`；解析在 `parseA2aInboundConfig`（`common/engine/a2a/server.ts:32`）。
- 文件不存在或 `enabled !== true` → 端点一律 **404**（不泄露端点存在）。
- 每个入站请求要 `Authorization: Bearer <token>`；常量时间比较 `tokenMatches`（`common/server/routes/a2a.ts:223`），缺 / 错 → **401**。
- 只暴露配置点名的那**一个** Agent；每条消息默认开新会话，带同一 `contextId` 则续到同一会话。
- 路由注册在 `common/server/app.ts:47`（出站 + 入站两处一起挂）。

**行为与限制**

- `taskId → 会话 + 那一轮` 的映射只在内存（`common/server/routes/a2a.ts:34`）：进程重启后旧 taskId 的 `GetTask` 回 `Task not found`（-32001）。
- `CancelTask` 走平台 `sessions.abort`，任务回 `canceled`。
- 未做：SSE 流式（`SendStreamingMessage`）、纯 v1.0 客户端的 `TASK_STATE_*` 状态枚举、OAuth2 / mTLS、gRPC、多 Agent 暴露。

## 跨机怎么接（阿里云只当跳板，零新端口）

阿里云只跑 sshd，不改 nginx、不开新安全组端口（只走 22），沿用系统运维 RDP 的 `ssh -L/-R` 思路；`GatewayPorts no`，所以转出去的口子只在阿里云 / 目标机回环上。

- 把本机 8091 挂到阿里云回环：`ssh -f -N -o ExitOnForwardFailure=yes -R 127.0.0.1:18491:127.0.0.1:8091 aliyun-relay`；对端机器再 `ssh -L 127.0.0.1:18491:127.0.0.1:18491 aliyun-relay`，用 `http://127.0.0.1:18491` 调 `/api/a2a/send`。
- 现行互通的走法（对端 `office-relay` 的 ProxyJump 本身就是 aliyun-relay）：家里 `14X` 执行 `ssh -f -N -o ExitOnForwardFailure=yes -L 127.0.0.1:18493:127.0.0.1:8091 office-relay`，然后 `url: "http://127.0.0.1:18493"`。
- 实测（2026-12-19）：家里 `14X` → 办公室 `office-host` 的 A2A 对话 `completed`（回复带对端 hostname 与版本号，taskId `e5550e8c-c151-4997-a9e3-b646f27e10d9`、contextId `28114cda-33ed-4307-8280-08b3639c28e7`，对端落库并改标题排在最近第 1）；另一方向（阿里云回环 18491 → 家里 8091）首测也通（约 36s）。
- 同实例调自己只能证明通道通（会话落在同一个库），别当跨部署互通。

## 开启步骤（单机）

1. 写 `<数据根>/runtime/a2a-inbound.json`（`chmod 600`）：`{"enabled":true,"agent":"<Agent名>","token":"<随机串>"}`（可选 `"name":"显示名"`）。
2. 重启平台生效：`node <程序目录>/common/scripts/server.mjs restart`（没装 dev 的话按部署流程）。
3. 复验：带 token `GET /.well-known/agent-card.json` 应 200；不带 token 应 401；删文件或 `enabled:false` 后两个端点都应 404。
4. token 只住配置文件（副本另放 600 权限文件），不写进记忆 / 知识 / 文档。

## 测试与出处

- 单测：`common/tests/a2a-inbound.test.ts` 7 条 —— 未配置 404（`:110`）、401 与 Card 裸 JSON（`:121`）、`message/send`→`tasks/get`（`:139`）、v1.0 方法名与参数形状（`:164`）、contextId 续聊与失败态（`:178`）、协议级错误码（`:197`）、`CancelTask`（`:209`）。
- 实现提交：`b1f36e73`（feat(a2a): 入站端点（Agent Card + JSON-RPC），默认关、Bearer 鉴权）。
- 运行态实测：2026-12-19 晚（Asia/Shanghai），家里 `14X` 与办公室 `office-host` 两个独立平台实例互通。

## 相关

- 要改平台 A2A 代码前先查模块地图与入口 → [Platform Architecture](platform-architecture.md)
- 要弄清共享池怎么被所有 Agent 读取（知识条目放进池谁能看到）→ [共享池与 Agent 的关系](shared-pool.md)
- 要改运行态配置、重启、看日志 → [Runtime Configuration](runtime-configuration.md)
- 要部署 / 回退 / 换机 → [Service Deployment](service-deployment.md)
- 要给另一个 Agent 派活（A2A / 本机 subagent 的入口选择）→ 技能 `dispatch-agent`（`shared-pool/skills/dispatch-agent/SKILL.md`）
