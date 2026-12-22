---
name: dispatch-agent
version: 1.6.0
category: meta
description: 与其他已注册 Agent 点对点通信——把一条消息送到目标 Agent、取回回复、多轮续聊（走平台本机 HTTP，Linux/Windows 通用）；也是协作派活（peer-collab）的底层执行器。也可调用平台外的外部 Agent（A2A 协议，出站）。当用户说「让 X 做 Y」「问问 X 怎么看」「把结果交给 X」、要接外部 A2A Agent，或某任务更该由别的领域 Agent 承担时用。
---

# Dispatch Agent —— 与其他 Agent 点对点通信

当前 Agent 当「总机」：把一个任务交给另一个已注册 Agent，拿到它的回复；需要时在**同一个会话**里继续追问，形成一次点对点对话。

> **派活不是裸发消息**：把活交给别的 Agent，一律先登记为协作批次（`peer-collab`）——单次派发就是 1 步批次，界面靠批次显示协作与进度。本技能提供的是传输与取回复（`scripts/dispatch.mjs`），PeerService 也调它当执行器。

```text
发起方(agent + prompt) → 建会话 → 发消息 → 等到结束 → 取回复 ─┐
                            ↑                                 │
                            └── --session <id> 续聊 ←──────────┘
```

## 负责 / 不负责

```text
负责    选对目标 Agent · 转交完整自包含任务 · 取回结果 · 同一会话多轮续聊
不负责  自己就能可靠完成的活（别为转发而转发）· 派活编排与进度/返工（那是 `peer-collab`，所以要先有批次再有消息）
        绕过人类批准去改其他 Agent 的资产（那是 self-improve / 平台的事）
```

## 输入

```text
Required  agent     目标 Agent 名（必须已注册；列 Agent 见下）
Required  prompt    交给它的完整任务（自包含：它看不到你的上下文）
Optional  session   已有会话 id → 续聊模式（多轮沟通）
Optional  timeout   等待完成的秒数，默认 1800（可用 DISPATCH_TIMEOUT 覆盖）
Optional  json      stdout 输出结构化 JSON：{sessionId,agent,state,reply,error}
```

## 决策：该不该派，派给谁

```text
IF  用户明确指定了 Agent（「让 comfyui专家 画…」） → 派给它
ELSE IF 任务明显属于某领域 Agent 的专长（出图→comfyui专家，磁盘→linux系统运维agent …）
        → 派给该 Agent
ELSE IF 自己直接能可靠完成、且成本相当          → 不要派，自己做
ELSE IF 目标 == 自己                            → 拒绝：会自环
ELSE IF 目标不存在 / 已锁定                      → 报错并列出可用 Agent，让用户选
```

## 执行

> **路径约定**：下文 `<池根>` = 平台共享池根（注入里「元资产引用 → 位置」那行给的绝对路径，通常是
> `<数据根>/shared-pool`）。池技能**没有副本在工作区**，所以一律用 `<池根>/skills/<name>/scripts/…`；
> 写 `node skills/<name>/scripts/…` 是相对工作区解析的，必报 `MODULE_NOT_FOUND`（2026-11-12 实测）。

实现是 `scripts/dispatch.mjs`（只用 Node 内置模块，零依赖 → Linux 的 dev 运行态与 Windows 桌面版同一份代码）。**优先用 `node` 直接跑**；`scripts/dispatch.sh` 只是一个等价的 bash 包装（给惯用 `bash` 的场景）。

```bash
# 1) 列出可用 Agent（身份名（显示名）+ 描述 + 是否锁定）
node <池根>/skills/dispatch-agent/scripts/dispatch.mjs --list

# 2) 一次性派发（回复在 stdout，状态在 stderr）
node <池根>/skills/dispatch-agent/scripts/dispatch.mjs "comfyui专家" "生成一张赛博朋克城市夜景，1024x1024"

# 2b) 正文多行/含引号 → 先写文件再传路径（**平台派活就是这么调的**）
node <池根>/skills/dispatch-agent/scripts/dispatch.mjs "comfyui专家" --prompt-file /tmp/task.md --json

# 3) 多轮：先派发，记住 stderr 里的 session=<id>，再续聊
node <池根>/skills/dispatch-agent/scripts/dispatch.mjs "linux系统运维agent" "报告根分区剩余空间" --timeout 600
node <池根>/skills/dispatch-agent/scripts/dispatch.mjs --session <id> "再看一下 inode 使用率"

# 4) 结构化输出（供程序化消费）
node <池根>/skills/dispatch-agent/scripts/dispatch.mjs "公众号运营" "整理今天的选题" --json
```

## 默认：派活一律转后台（不许前台干等）

**派活默认登记成后台任务**，这一轮派完就结束——不要在前台 `dispatch.mjs` 等它回（默认等 1800 秒 = 十几分钟挂死一轮）。
平台对 shell 命令有 120 秒闸门，但那条闸门管不到「等另一个 Agent 干活」，所以这一步由本技能自己按规矩走。

```bash
# 0) 任务书写进文件（多行/引号一律走文件，见下）
cat > /tmp/task.md <<'TXT'
生成一张赛博朋克城市夜景，1024x1024，交付 png 路径。
TXT

# 1) 托管命令登记后台任务：平台自己起进程、看退出码，结束叫醒本会话（job-ops 的 A 方案）
node "<平台根>/dist/common/server/cli/job.js" add \
  --agent <本 agent 名> --session <本会话 id> \
  --title "派活:comfyui专家 夜景" \
  --command "$(command -v node) <池根>/skills/dispatch-agent/scripts/dispatch.mjs comfyui专家 --prompt-file /tmp/task.md --json" \
  --expires-in 45m
# 返回里有 job=<id> 才算登记成功；没有就是没登记上，别对用户说「跑完我回来说」
```

派完这一轮就此收尾：告诉用户「已派给 X，跑完我把结论带回来」。**不要** `sleep`、不要反复 `--list` 轮询。

```bash
# 2) 醒来（平台回插一行【后台任务】…结束）→ 一条 list 拿 logPath，再读那个日志
node "<平台根>/dist/common/server/cli/job.js" list --agent <本 agent 名>   # 取 logPath
tail -n 40 "<logPath>"     # dispatch.mjs 的 --json 输出 + stderr 的 session=<id> 都在这里
```

日志里要拿两样东西：`state=succeeded|failed|cancelled|timeout`（判断成没成）和 `session=<id>`（要追问、要返工就续聊）。

```bash
# 3) 续聊/返工仍走后台：同一条命令换个正文再登记一次
node "<平台根>/dist/common/server/cli/job.js" add --agent <本 agent 名> --session <本会话 id> \
  --title "追问:comfyui专家" --expires-in 30m \
  --command "$(command -v node) <池根>/skills/dispatch-agent/scripts/dispatch.mjs --session <目标会话 id> '换成白天场景，其余不变' --json"
```

- `<平台根>` 怎么算：`CYBER_AGENTS_HOME` → 否则该目录有 `tsconfig.json`（源码检出）就用检出根 → 否则平台数据目录（Linux `~/.local/share/cyber-agents`）。**平台根 ≠ 工作区**（工作区是 `<平台根>/agents/<名>`）。
- `--session` 必须是**本会话**的真实 id：写错 `job.js` 会以 `error: session not found` 直接拒绝，不会静默丢结果。
- **唯一允许前台等的例外**：用户当轮明确说「就等它回来再说」。其余一律后台，包括「应该很快」的活——猜快慢的代价是整轮挂死。
- `--a2a` 调外部 Agent 同样按这套走（把命令换成 `--a2a <url>`），别在前台等跨机器调用。

**正文怎么传**：一句话用位置参数没问题；**多行、带引号、带 `%` 的正文一律用 `--prompt-file`**。
位置参数会被拼进一条交给 shell 的命令行——Windows 的 `cmd` 把换行当命令分隔符、不认 POSIX 单引号，
2026-11-10 平台派活就是这么连续失败 191 次的。文件走 UTF-8，读不到时脚本以退出码 2 结束、不会发空消息。

平台地址自动解析：`--port` > `CYBER_AGENTS_API_BASE`（平台注入，最稳）> `CYBER_AGENTS_PORT` > 各平台 `runtime/listen.json` > `8091`。所以**无需手工传端口**。

长任务想先拿到会话 id、事后再取回复：先派发时给 `--abort-on-timeout` 之外的默认行为即可——超时会保留会话并在 stderr 给出 `session=<id>`，之后用 `--session <id>` 续聊。

## 调用外部 A2A Agent（出站）

平台内的 Agent 走上面的本机 HTTP；**平台之外**的 Agent（跨框架/跨厂商/跨机器）走 [A2A](https://a2a-protocol.org) 协议。同一个脚本，加 `--a2a`：

```bash
# 看外部 Agent 声明了什么能力（拉 Agent Card）
node <池根>/skills/dispatch-agent/scripts/dispatch.mjs --a2a-card https://agent.example.com

# 发一条消息并取回结果（自动 message/send + tasks/get 轮询到终态）
node <池根>/skills/dispatch-agent/scripts/dispatch.mjs --a2a https://agent.example.com "总结这份合同的风险" --timeout 600
```

- 地址给**站点根**（自动发现 `/.well-known/agent-card.json`）或直接给卡片 JSON；端点优先用卡片里的 `url`。
- 真正的协议交互在平台侧完成（`POST /api/a2a/card`、`POST /api/a2a/send`），脚本只做传输 → 鉴权令牌/超时策略由平台统一管。
- 需要鉴权的 Agent：目前用平台侧 `token`（作为 `Authorization: Bearer`）；更复杂的 OAuth2/OIDC/mTLS 未实现。
- 这是**出站**（我们调别人）；把本平台 Agent 暴露成 A2A 端点（入站）不在本技能范围。

## 输出与状态

```text
stdout  成功时：目标 Agent 本轮回复正文（--json 时为结构化 JSON）
stderr  session=<id> agent=<name> … state=succeeded|failed|cancelled|timeout
```

- `state=failed/cancelled/timeout` → **stdout 为空**，如实告诉用户「目标 Agent 未成功」，不要编造结果。
- 需要接着追问 → 用 stderr 里的 `session=<id>` 续聊（多轮）。
- 超时默认**只停止等待**（任务仍在后台跑）；要中止目标执行就加 `--abort-on-timeout`。

## 约束

```text
Hard  目标 Agent 必须存在；目标不能是自己
Hard  被密码锁定的 Agent 会被平台拦下 → 报错，不要试图绕过
Hard  派发会真实消耗目标 Agent 一次运行（时间/额度）→ 必须设超时
Soft  转交的 prompt 要自包含，带上必要背景与期望产物
Soft  派活要平台可见：交给别的 Agent 一律先登记协作批次（`peer-collab`），单次派发就是 1 步
Soft  与目标 Agent 也可以共享文件系统交接产物，但不得改它的「后天」资产
Hard  派活默认转后台（job 托管 dispatch.mjs），前台干等要等用户当轮明确要求
```

## 验证

```text
结构     --list 能列出 Agent、能建会话、脚本可执行（bash -n 通过）
成功判据 脚本退出码 0，且 stdout 有非空回复（state=succeeded）
失败处理 state=failed/cancelled/timeout → 明确报错，绝不冒充实测到的结果
```

## 协作

```text
Previous  用户要求跨 Agent 调用 / 任务属其他 Agent 专长
Next      把结果转达给用户；同一会话可继续追问；要长期沉淀某 Agent 经验 → self-improve
Related   schedule-ops（定时任务）、create-agent（造新 Agent）
```

## 变更记录

- 1.0.0 — 首版：一次性派发 + 取回回复（本机 HTTP，无新依赖）。
- 1.1.0 — 点对点通信：新增 `--session` 多轮续聊、`--list` 列 Agent、`--json` 结构化输出、`--abort-on-timeout`；回复按本轮 executionId 精确匹配，失败不再回落到旧回复。
- 1.2.0 — **跨平台**：实现改为 `scripts/dispatch.mjs`（纯 Node 内置模块，零依赖）；不再依赖 `python3`，Windows（Git Bash + 平台捆绑 node）可用。`dispatch.sh` 降级为找 node 的包装。
- 1.3.0 — **A2A 出站**：新增 `--a2a <url>` / `--a2a-card <url>`，经平台 `POST /api/a2a/*` 发现（Agent Card）并调用**平台外部**的 A2A Agent（`message/send` + `tasks/get` 轮询，取 artifacts/status/history 文本）。内部点对点保持不变，A2A 是并列的另一条路。
- 1.5.0 — **正文可走文件**：新增 `--prompt-file <路径>`（与位置参数互斥；读不到就退出码 2、不发空消息）。多行/含引号/含 `%` 的正文必须用它，别再拼命令行——Windows `cmd` 会把换行当命令分隔符。平台派活已切到这条路（2026-11-10）。
- 1.4.0 — **派活归协作**：把活交给别的 Agent 一律先登记批次（`peer-collab`），单次派发就是 1 步；本技能降级为协作的执行器（传输 + 取回复）。2026-11-06 用户要求：派活的决策写在提示词里，不写死在注入代码里。
- 1.6.0 — **派活默认转后台**：新增「默认：派活一律转后台」一节——用 `job.js add --command` 托管 `dispatch.mjs`，派完这一轮就结束，平台在结束后叫醒会话；醒来读 `job list` 的 `logPath` 取 `state` 与 `session=<id>`，续聊/返工同样转后台。前台干等只允许用户当轮明确要求（2026-12-08 用户要求）。
- 1.4.1 — 命令示例改成池根绝对路径（`node <池根>/skills/dispatch-agent/scripts/dispatch.mjs`）。原文 `node skills/dispatch-agent/scripts/dispatch.mjs` 相对工作区解析，池技能无本地副本 → `MODULE_NOT_FOUND`（2026-11-12）。
