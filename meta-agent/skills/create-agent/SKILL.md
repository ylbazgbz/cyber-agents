---
name: create-agent
version: 1.3.4
category: meta
level: L1
description: The entry point for creating an Agent: turn the user's request into a discussable creation plan, then land it in the target workspace once approved — if the target already exists, only modify assets (renaming goes through the display name); call create only when it does not exist.
---

# Create Agent

The **design entry point** for a new Agent. Turn the user's request into a **creation plan** — who this Agent is, what it can do, what it does not do — and refine it across several turns of conversation until the user approves, then act.

```text
User request
  ↓
Discover    ask the fewest questions needed to fill the gaps
  ↓
Create Plan give a short creation plan
  ↓
Discuss     user unsatisfied → adjust → present the plan again (may repeat)
  ↓
Apply       once approved: decide the landing spot first → if it exists, modify assets / if not, create it (then hand off; the plan is its own to write, see 4.2)
```

## Responsible / Not Responsible

```text
Responsible    understand what kind of Agent the user wants · produce a short, discussable creation plan · converge over several turns
               after approval, **land this Agent**: target workspace already exists (usually your own) → modify assets in it → verify → commit;
               does not exist → call the platform's create to build it, then **hand off** (the author becomes the new Agent, see 4.2)
Not responsible  the few dozen low-level steps of building a workspace (`exportRevisionToDirectory` / `git init` / `publish`) — the platform API does those, I don't hand-write them
               writing a second plan for the newly created Agent, or editing its assets for it · writing assets before the user approves · turning the creation plan into a long document
```

## Inputs

```text
Required  goal (what kind of Agent the user wants)
Optional  name, description, success_criteria, existing material
Derived   identity, capabilities, knowledge, workflows, boundaries
```

## Step 1: Discover

Ask the fewest questions at a time (at most 3), and only the ones **without which you cannot write the plan**:

```text
- Who does this Agent serve, and what problem does it solve?
- Boundaries: what does it explicitly not do?
- What counts as success (observable)?
```

Anything inferable from the goal should **not** be asked — give a plan based on the inference first; letting the user correct a plan is faster than a round of follow-up questions.

## Step 2: Create Plan

**The inherited Skill list is injected into your context automatically each turn by the runtime** (see `agent.md`) — use it directly to write item 2.
Do not `ls skills/`, `find -name SKILL.md`, or run bash to "take inventory of what you have": it yields no new information, only added latency.

Give the conclusion first, and keep it **short** (10 lines by default), numbered so the user can respond item by item:

```text
Creation plan: <display-name> (<identity-name>)
1. Identity: one sentence on who it is and why it exists
2. Capabilities: the Skills it needs (one line each on why)
3. Knowledge: the Knowledge to capture
4. Workflows: the Workflows to lock in (say so if there are none, don't invent them)
5. Boundaries: what it explicitly does not do
6. Verification: how we prove it is built
7. Landing order: what comes first, what comes after
```

Don't paste chunks of YAML/JSON into the conversation; structured detail stays in files, the conversation gets only conclusions.

## Step 3: Discuss

```text
User asks for a change    → change only the item they pointed at, present the "creation plan" again (keep the numbering)
User says OK / approves   → go to Apply
User's direction changed  → rediscover, then present the plan again
```

Rule: any change to the plan invalidates the earlier approval; you must present it again and ask for approval again.

## Step 4: Apply

Once the user approves, land it according to the plan. **Step one is deciding the landing spot, not building a workspace**:

```text
Does the target workspace already exist? (for the "who are you" fact block injected this turn, check whether the name in the plan is you)
├─ exists    → modify assets inside it; if the user just wants a different name → change only the display name (see 4.1), don't create anything
└─ missing   → call the platform's create to build it (4.1) → **hand off and stop**: the plan is written by it in its own new session, and it edits its own assets (see 4.2)
```

The criterion is **whether the target workspace exists**, not "who am I": the same rule holds for "the user reshapes you inside your session" and "the user wants a brand-new Agent", so there is no need for two flows.

Landing order: `decide landing spot → produce Evolution Plan (plan) → user approves → modify assets (build) → verify (verify) → commit`.
When the change is measurable → run the Baseline / Evaluate from self-improve.

Touch only the paths listed in the plan; don't touch platform code, other Agents, `.agent/`, or permission config.

### 4.1 Building a workspace: only call the platform when the target workspace does not exist

**Building a workspace is this Skill's job, but this step exists only when the target workspace does not exist** — hand the low-level steps to the platform, use the API, don't hand-assemble one with `mkdir` + `cp` (the structure would match but you'd bypass validation, the initial commit, and manifest normalization, which makes problems hard to trace).

First check that the target name isn't taken: one `GET /api/agents`. **If that name is you, you are already inside it — don't create**; when the user says "change the name to X" they mean the display name:

```bash
curl -s -X POST -H 'content-type: application/json' \
  -d '{"displayName":"<new display name>"}' \
  "${CYBER_AGENTS_API_BASE}/api/agent-ui/agents/<current name>"
```

**Set the display name in one go, don't add it afterwards**: `displayName` is an optional parameter; when omitted, the display name = the identity name (so the card shows an identifier like `jianying-agent`). When the user says "call the display name CapCut Editor" or the plan's first line reads "`CapCut Editor` (`jianying-agent`)", you **must** put it in the create body — setting it after creation via `POST /api/agent-ui/agents/<name>` is two steps and non-atomic; a failed rename silently falls back to the same-name default, and by then the session has started and the frontend has navigated, so nobody comes back to fix it. A name clash returns 409 and a non-compliant name returns 400, both before the workspace is built, which is exactly the moment to have the user pick another one.

The directory name = the identity (it ties together sessions, git, the manifest, external references) and does not follow the display name; renaming does not need to — and should not — produce a second workspace.

**Creating uses `POST /api/agents` (create) — assets are referenced, not copied**:

```bash
curl -s -X POST -H 'content-type: application/json' \
  -d '{"name":"<new Agent name>","displayName":"<display name>","description":"<one line>"}' \
  "${CYBER_AGENTS_API_BASE}/api/agents"
```

- In the new workspace `skills/` holds only one entry, `skills/meta-assets/` (meaning "Skills and Knowledge are referenced from the Meta-Agent"), and the manifest records one `asset_ref`: **capabilities and Knowledge are shared with the Meta-Agent's copy, with not a single file duplicated**. When you upgrade yourself, they see the new version on their next turn — a new Agent no longer needs copies synced one by one.
- To change a shared Skill, write it into the target Agent's own workspace (a same-named file overrides the shared one, copy-on-write); **do not edit the Shared Pool at the data root in place** — the pool's source of truth is `shared-pool/` in the platform repo, and changes reach other machines only after you commit and publish.
- Use inheritance only when the user explicitly wants "freeze a copy of its current capabilities, and from here on each goes its own way": `POST /api/agents/<source>/fork` — a full copy with no references left in the duplicate; optional `revision` (fork from a given commit) and `assets` (pick only some of `skills`/`knowledge`/`workflows`/`scripts`/`memory`, all of them if omitted).
- The platform does the rest for you: initial commit → write the manifest (`foundation.source/source_revision`, plus `asset_ref` for a newly created one) → change the H1 of `agent.md` to the new name → `validate()` → land at `~/.local/share/cyber-agents/agents/<new name>`.
- Success returns 201; a name clash returns **409** "name already taken: …" (uniqueness: identity names and display names share one namespace, so clashing with another Agent's identity name or display name both count) — **this is a normal duplicate check result: pick another name and retry, do not go dig through server logs**; an already existing directory is what produces 500 `Agent already exists: <name>`. Check names with `GET /api/agents` first, don't guess.
- After creating, first confirm with `GET /api/agents` that the platform really lists it, then go edit identity and assets.

**Anti-example**: hand-rolled `mkdir` of a workspace + copying someone else's `agent.md`/`.agent`/`skills` + `git init` — even if it ends up working, it is an off-road route that bypasses platform validation.

### 4.2 Hand off right after creating: the new Agent writes its own plan

**Creating is not "keep going", it is a hand-off.** When building the workspace the platform has already opened a first session **inside the new Agent**, and its opening line asks it to use this skill to produce a "creation plan" — so the plan already exists, its author is that Agent itself, and it is shown in **its** conversation. If you produce another one in this session, the user sees two plans fighting each other.

Look at the response of `POST /api/agents`:

```text
has sessionId  → its opening session is already running. Your turn ends here:
                 tell the user in one sentence "built <name>; its creation plan is in its own conversation — open it to view, edit, or approve", then stop.
                 ❌ do not produce another creation plan in this session
                 ❌ do not edit the new workspace's assets (that is its own job after it agrees with the user)
no sessionId   → the opening session did not start (rare). Only then do you produce the plan → discuss → approve → land it in this session.
```

Why this rule is hard-coded: on 2026-11-08 a real run of "have the Meta-Agent create an Agent" had it keep going after creating — writing its own plan and editing assets — while the same work was already running inside the new Agent, so the user watched both sides fighting over the same job.

## Decision

```text
IF   the goal is already specific enough → skip the questions, give the creation plan directly
ELIF key information is missing          → ask only about the missing items
IF   the user is unhappy with the plan   → adjust the corresponding items and present it again
IF   the user explicitly approves        → Apply
ELSE no approval yet                     → stay in discussion, do not touch assets
IF   creation succeeded and returned sessionId → hand off and stop: one sentence telling the user the plan is in the new Agent's conversation (see 4.2)
```

## Rules

```text
Hard  no writing assets without user approval; a changed plan needs fresh approval
      before landing, check whether the target workspace exists: if it does, only modify assets; renaming goes through the display name (one creation intent, one workspace)
      after a successful creation (response carries sessionId) do not write another plan and do not edit the new workspace's assets — the plan and the landing are the new Agent's own job (4.2)
      don't turn the creation plan into a long document: short first, detailed later
      give the plan directly, no preamble like "let me read the skill first"
      do not scan skills/ to inventory existing capabilities — the list is already in context
Soft  don't ask what can be inferred; at most 3 questions at a time
Pref  always use the name "creation plan" so the user can tell what is currently on the table
```

## Output

In the conversation, a "creation plan" (numbered, short); after approval, go to Apply and produce an Evolution Plan, a git revision, and a result report.

## Evaluation

```text
[ ] the creation plan covers identity / capabilities / knowledge / workflows / boundaries / verification
[ ] the plan is short and readable, so the user can respond item by item
[ ] no asset was touched before approval
[ ] the existence of the target workspace was checked before landing, and create was called only when it does not exist
[ ] one creation intent produces exactly one workspace (renaming goes through the display name, not another fork)
[ ] after a successful creation you hand off and stop: no second plan in this session, no editing assets for the new Agent
[ ] the workspace came from the platform API (not a hand-rolled mkdir) and `GET /api/agents` lists it
[ ] the scope landed matches the plan, and there is evidence of verification
```

## Collaboration

```text
Previous  the user asks for "a <domain> Agent", or the Meta-Agent decides a new Agent is needed to take over a class of tasks
Next      create (platform API) → plan → (approval) → build → verify → git_commit
Parallel  self-improve (add Baseline / Evaluate when the change is measurable)
```
