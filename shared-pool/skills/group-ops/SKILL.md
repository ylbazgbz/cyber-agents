---
name: group-ops
version: 1.0.0
category: ops
level: L1
description: 管理平台上的 Agent 分组（把几个 Agent 归到一个组里、界面按组展示）：查某 Agent 在哪个组、某组有谁、建组、把人加进组 / 移出组、改名、删组。当用户说「把 A 和 B 放一个组」「建个 XX 组」「这个组分一下」「某某在哪个组」「把这个组解散」时用本技能。
inputs:
  - 动作：查 / 建组 / 加人 / 退组 / 改名 / 删组
  - 组名或组 id（g_ 开头；可唯一前缀）
  - Agent 名（= 工作区目录名 = 身份名，不是显示名）
outputs:
  - 变更后的分组名单（组 → 成员），或一次明确的拒绝（重名 / 组不存在 / Agent 不存在）
dependencies:
  - 只读 CLI：node "$ROOT/dist/common/server/cli/groups.js"
  - 写接口：$CYBER_AGENTS_API_BASE 的 /api/agent-ui/groups 与 /api/agent-ui/membership
next_skills:
  - create-agent
  - peer-collab
---

# Skill: Group Operations（Agent 分组）

## 0. 一句话

**分组 = 界面上的归类。** 建组一条 `curl`，加人一条 `curl`，再用只读 CLI 复核一遍。完。

不要读源码、不要查端口、不要手工改 runtime 里的 json 文件。

## 1. 先认清三件事（省掉一半探索）

1. **分组不改能力**：加了组，Agent 之间**不会**互相派活、不共享记忆/知识、不影响 runtime 与模型。要协作走 `peer-collab` / `dispatch-agent`。
2. **分组数据不在 Agent 工作区里**：它存在平台 runtime 的 UI store（同一份，全平台共用），所以 `git status` 里永远看不到某人「加了组」。
3. **没有任何写 CLI**：`groups.js` 只读；建组 / 加人 / 退组 / 改名 / 删组**只能走 HTTP**（下节命令）。

一个 Agent 可以同时在多个组；组本身有排序（`order`），新组排在最后。

## 2. 读（要动之前先看，别凭记忆）

```sh
# 我在哪些组 + 每个组的同组人（在自己的工作区里跑，缺省就是你）
node "$ROOT/dist/common/server/cli/groups.js"

# 某个组里有谁（组名 / 完整 id / 唯一 id 前缀都行）
node "$ROOT/dist/common/server/cli/groups.js" --group 研发

# 机器可读（脚本里用这个）
node "$ROOT/dist/common/server/cli/groups.js" --json
node "$ROOT/dist/common/server/cli/groups.js" --agent <agent名> --json

# 全部组与全部成员关系（原始数据：data.groups / data.membership）
curl -s "$CYBER_AGENTS_API_BASE/api/agent-ui"

# 某个 Agent 属于哪些组（带成员显示名）
curl -s "$CYBER_AGENTS_API_BASE/api/agent-ui/agents/<agent名>/groups"
```

## 3. 写：建组 → 拿 id → 加人

```sh
API="$CYBER_AGENTS_API_BASE"

# 1) 建组：回包 {"data":{"id":"g_...","name":"宣传组","order":8}}；后面都用 data.id
#    重名 → 409
curl -s -X POST "$API/api/agent-ui/groups" \
  -H 'content-type: application/json' -d '{"name":"宣传组"}'

# 2) 加人：action 省略即 add；agent 用真名（= 目录名），不是显示名
curl -s -X POST "$API/api/agent-ui/membership" \
  -H 'content-type: application/json' \
  -d '{"agent":"内容写手","groupId":"g_xxx","action":"add"}'

# 3) 退组（只退这一个组，其它组保留）
curl -s -X POST "$API/api/agent-ui/membership" \
  -H 'content-type: application/json' \
  -d '{"agent":"内容写手","groupId":"g_xxx","action":"remove"}'

# 3b) 清空该 Agent 的所有分组（groupId 传 null）—— 危险，先列名单给用户看
curl -s -X POST "$API/api/agent-ui/membership" \
  -H 'content-type: application/json' -d '{"agent":"内容写手","groupId":null}'

# 4) 改名 / 删组（删组 = 成员关系一起没，不可逆）
curl -s -X PATCH "$API/api/agent-ui/groups/g_xxx" \
  -H 'content-type: application/json' -d '{"name":"新组名"}'
curl -s -X DELETE "$API/api/agent-ui/groups/g_xxx"
```

所有 `/api/agent-ui*` 的回包都套了一层 `data`（`{"data":{...}}`），取 id 要取 `data.id`；**取错位置会得到空串**，然后后面每条命令都静默变 400/404。核对别靠回包，靠下一节那条 CLI。

## 4. 一步步确认（HTTP 200 不等于生效）

```sh
node "$ROOT/dist/common/server/cli/groups.js" --group <组名>
```

看到要加的名字 = 真生效；没看到就把接口回包里的 `error` / 状态码贴出来，先修再说话。

## 5. 判断

| 情况 | 怎么做 |
|---|---|
| 用户只说「把这几个放一起」，没给组名 | 先 `groups.js --json` 看有没有现成合适的组；**有就复用**（重复入口比缺入口贵），没有再建 |
| 组名已存在（409 分组已存在） | 用现有的那个 id，别建「XX组2」「XX组-新」 |
| `400 agent is required` / Agent 不存在 | Agent 名写错或没注册：`curl -s "$API/api/agents"` 看真名（= 目录名） |
| `400` groupId 相关 | 组不存在：先 `curl -s "$API/api/agent-ui"` 取 id |
| CLI 报 `ambiguous group id prefix` | 前缀撞了，写完整 `g_...` id |
| 用户说「解散这个组」 | 先 `--group` 列出成员报给用户，再 DELETE，并说明这些 Agent 的其它组不受影响 |
| 用户就在界面旁边 | 卡片菜单里也能加组/退组，比让 Ta 等你跑 curl 快 |

## 6. 硬约束

- 只改分组关系；**不**因此去动任何 Agent 的 `agent.md`、技能、记忆。
- 只处理被点名的那几个 Agent；不做「顺手把全平台整理一遍」。
- 删组、清空分组属于不可逆动作：先列出当前成员，确认对方要的正是这个范围。
- 不手改 runtime 里的 UI store json（有并发写保护，手改会被覆盖或把文件写坏）；一切写走接口。

## 7. 验收

- `groups.js --group <组名>` 的名单与用户要求逐一对上；
- 涉及多个组时补一次 `groups.js --agent <a> --json`，确认没把别的组关系改掉；
- 没有出现 `error:` / 4xx / 5xx 回包。

## 8. 坑 / 反例

- **反例：把「分组」理解成协作**。加完组 Agent 之间依旧互不相识；要真派活是 `POST /api/agents/<name>/dispatch`（见 `dispatch-agent`）。
- **反例：跑到 Agent 工作区里找分组配置**。工作区里没有；`grep -r 组名 .` 只会白花时间。
- **反例：以为 CLI 能建组**。`groups.js` 明确只读，`--group` 之外的旗标会报 `unknown flag`。
- **反例：先 DELETE 再核对**。删完成员关系就没了，回收不了；顺序永远是「先列后删」。
- **反例：从回包顶层取 id**。实测过一遍：回包是 `{"data":{"id":"g_f00f..."}}`，从顶层取拿到空串，于是 `groupId:""` → `400`，CLI 那边看起来只是「空组」，很容易误判成接口没生效。
- **实测记录（2026-11-09）**：建组 → 加人 → CLI 复核看到成员 → 退组 → 复核为空 → 删组 → CLI 报 `no such group`；重名建组返回 409。整套命令按本文档照抄即可复现。
