---
name: group-ops
version: 1.0.0
category: ops
level: L1
description: Manage Agent groups on the platform (put several Agents into one group, shown grouped in the UI): check which group an Agent is in, who is in a group, create a group, add / remove members, rename, delete a group. Use this Skill when the user says "put A and B in one group", "create an XX group", "split this group up", "which group is so-and-so in", or "dissolve this group".
inputs:
  - Action: inspect / create group / add member / leave group / rename / delete
  - Group name or group id (starts with g_; a unique prefix works)
  - Agent name (= workspace directory name = identity name, not the display name)
outputs:
  - The updated group roster (group → members), or an explicit refusal (duplicate name / no such group / no such Agent)
dependencies:
  - Read-only CLI: node "$ROOT/dist/common/server/cli/groups.js"
  - Write endpoints: /api/agent-ui/groups and /api/agent-ui/membership on $CYBER_AGENTS_API_BASE
next_skills:
  - create-agent
  - peer-collab
---

# Skill: Group Operations (Agent Groups)

## 0. In One Sentence

**A group = a UI-level classification.** Create a group with one `curl`, add a member with one `curl`, then re-check with the read-only CLI. Done.

Do not read source code, do not probe ports, do not hand-edit json files in the runtime.

## 1. Three Things to Know Up Front (saves half the exploration)

1. **A group does not change capability**: once grouped, Agents **do not** dispatch work to each other, do not share memory/knowledge, and are unaffected in runtime or model. For collaboration use `peer-collab` / `dispatch-agent`.
2. **Group data is not in the Agent workspace**: it lives in the platform runtime's UI store (one copy, shared platform-wide), so `git status` never shows that someone "was added to a group".
3. **There is no write CLI**: `groups.js` is read-only; creating a group / adding a member / leaving a group / renaming / deleting **only go over HTTP** (commands in the next section).

An Agent can be in several groups at once; groups themselves are ordered (`order`), and new groups go last.

## 2. Read (look before you touch, don't go by memory)

```sh
# which groups I am in + who else is in each group (run inside your own workspace; default = yourself)
node "$ROOT/dist/common/server/cli/groups.js"

# who is in a given group (group name / full id / unique id prefix all work)
node "$ROOT/dist/common/server/cli/groups.js" --group rd

# machine-readable (use this in scripts)
node "$ROOT/dist/common/server/cli/groups.js" --json
node "$ROOT/dist/common/server/cli/groups.js" --agent <agent-name> --json

# all groups and all memberships (raw data: data.groups / data.membership)
curl -s "$CYBER_AGENTS_API_BASE/api/agent-ui"

# which groups an Agent belongs to (with member display names)
curl -s "$CYBER_AGENTS_API_BASE/api/agent-ui/agents/<agent-name>/groups"
```

## 3. Write: create a group → grab the id → add members

```sh
API="$CYBER_AGENTS_API_BASE"

# 1) create a group: the response is {"data":{"id":"g_...","name":"promo","order":8}}; use data.id everywhere after
#    duplicate name → 409
curl -s -X POST "$API/api/agent-ui/groups" \
  -H 'content-type: application/json' -d '{"name":"promo"}'

# 2) add a member: omitting action means add; agent takes the real name (= directory name), not the display name
curl -s -X POST "$API/api/agent-ui/membership" \
  -H 'content-type: application/json' \
  -d '{"agent":"content-writer","groupId":"g_xxx","action":"add"}'

# 3) leave a group (only this one group; other groups stay)
curl -s -X POST "$API/api/agent-ui/membership" \
  -H 'content-type: application/json' \
  -d '{"agent":"content-writer","groupId":"g_xxx","action":"remove"}'

# 3b) clear all groups of that Agent (pass groupId as null) — dangerous, list the roster for the user first
curl -s -X POST "$API/api/agent-ui/membership" \
  -H 'content-type: application/json' -d '{"agent":"content-writer","groupId":null}'

# 4) rename / delete a group (deleting a group drops the memberships too, irreversible)
curl -s -X PATCH "$API/api/agent-ui/groups/g_xxx" \
  -H 'content-type: application/json' -d '{"name":"new-group-name"}'
curl -s -X DELETE "$API/api/agent-ui/groups/g_xxx"
```

Every `/api/agent-ui*` response wraps its payload in a `data` layer (`{"data":{...}}`), so take the id from `data.id`; **pick it from the wrong level and you get an empty string**, after which every following command silently turns into 400/404. Don't trust the response body to confirm — use the CLI in the next section.

## 4. Confirm Step by Step (HTTP 200 does not mean it took effect)

```sh
node "$ROOT/dist/common/server/cli/groups.js" --group <group-name>
```

Seeing the name you added = it really took effect; if it is missing, quote the `error` / status code from the response body and fix it before saying anything else.

## 5. Judgment Calls

| Situation | What to do |
|---|---|
| The user only says "put these together" without a group name | First run `groups.js --json` to see whether a suitable group already exists; **reuse it if there is one** (a duplicate entrance costs more than a missing one), otherwise create one |
| The group name already exists (409, group already exists) | Use the existing id; do not create "XX-group-2" or "XX-group-new" |
| `400 agent is required` / no such Agent | The Agent name is wrong or unregistered: run `curl -s "$API/api/agents"` to see the real name (= directory name) |
| `400` about groupId | The group does not exist: `curl -s "$API/api/agent-ui"` to get the id first |
| The CLI reports `ambiguous group id prefix` | The prefix collides; write the full `g_...` id |
| The user says "dissolve this group" | First list the members with `--group` and report them to the user, then DELETE, and note that these Agents' other groups are unaffected |
| The user is right there at the UI | Groups can also be added / removed from the card menu, which beats making them wait for your curl |

## 6. Hard Constraints

- Change group membership only; do **not** touch any Agent's `agent.md`, skills, or memory because of it.
- Handle only the Agents that were named; no "tidy up the whole platform while I'm here".
- Deleting a group and clearing all memberships are irreversible actions: list the current members first and confirm that this is exactly the scope the user wants.
- Do not hand-edit the UI store json in the runtime (it has a concurrent-write guard; hand edits get overwritten or corrupt the file); all writes go through the endpoints.

## 7. Acceptance

- The roster from `groups.js --group <group-name>` matches the user's request item by item;
- when several groups are involved, add one `groups.js --agent <a> --json` to confirm no other group membership was changed;
- no `error:` / 4xx / 5xx responses showed up.

## 8. Traps / Anti-Examples

- **Anti-example: reading "group" as collaboration.** After grouping, the Agents still know nothing of each other; to really dispatch work it is `POST /api/agents/<name>/dispatch` (see `dispatch-agent`).
- **Anti-example: looking for group config inside the Agent workspace.** It is not there; `grep -r <group-name> .` only wastes time.
- **Anti-example: assuming the CLI can create groups.** `groups.js` is explicitly read-only; any flag other than `--group` reports `unknown flag`.
- **Anti-example: DELETE before confirming.** Once deleted the memberships are gone and cannot be recovered; the order is always "list first, delete second".
- **Anti-example: taking the id from the top level of the response.** Measured: the response is `{"data":{"id":"g_f00f..."}}`; taking it from the top level yields an empty string, so `groupId:""` → `400`, and on the CLI side it just looks like an "empty group", easy to misjudge as the endpoint not working.
- **Measured record (2026-11-09)**: create group → add members → CLI check shows the members → remove → check shows empty → delete group → CLI reports `no such group`; creating a duplicate-name group returns 409. The whole command set reproduces by copying it straight from this document.
