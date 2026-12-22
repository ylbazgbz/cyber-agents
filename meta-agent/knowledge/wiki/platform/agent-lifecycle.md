# Agent Lifecycle Management

> Confidence: high | Source: engine/agent/ + CLAUDE.md | Last updated: 2026-09

## What an Agent Is

An Agent = one Workspace directory:

```text
agent/
├── agent.md           # system prompt (who I am, which rules I follow)
├── skills/            # what I can do
├── knowledge/         # what I know
├── workflows/         # how I do it
└── .agent/
    ├── manifest.yaml  # metadata such as name
    └── runtime.yaml   # provider / model / permissions
```

## Creation Flow

```text
Meta-Agent → Fork (snapshot copy of core assets) → New Agent Workspace
```

- A new Agent **always forks from the meta-agent**, never an empty directory
- The fork exports from a **committed revision** via `git archive`
- The source repository must be clean
- `.git` and `sessions/` are excluded from the copy
- The fork rewrites the self-reference in the first paragraph of agent.md (the H1 and the identity block)

## Inheritance Rules

- Inheritance happens **only at creation time** (a fork snapshot copy)
- After that the downstream Agent stays independent for life and does not sync with the source
- The platform has no mechanism to sync shared assets at runtime

## Required Assets

- `agent.md`: must exist
- `.agent/manifest.yaml`: must have a non-empty `name`
- `.git/HEAD` is required by default as well

## Evolution Constraints

An Agent may only modify these four asset classes of its own (plus its own local layer `gene.local.md`):

```text
agent.md / gene.local.md / skills/ / knowledge/ / workflows/
```

The platform core gene `gene.md` **is not here**: there is exactly one for the whole platform, at the Shared Pool root (`<data root>/shared-pool/gene.md`), changed only after a human approves it and taking effect platform-wide on the next round (switched from "one per Agent" on 2026-11-03). If a file of the same name is still sitting in a workspace, it is only a leftover copy from before the migration; once the pool holds the platform gene, that copy is no longer read, and running `git_commit` on it is not allowed either.

Forbidden to modify:
```text
.agent/ / permissions / keys / Runtime config / platform code / other Agents
```

## Key Invariants

| Invariant | Notes |
|--------|------|
| The meta-agent can be neither created nor deleted | hardcoded in the platform |
| A new Agent always forks from the meta-agent | never an empty directory |
| The fork source must be clean | git status shows no uncommitted changes |
| Evolution must not delete its own self-evolution entry point | the Self-Evolution section of `agent.md` + `skills/self-improve/` |

## Session and Asset Fingerprint

- `agent.md` / `skills/` are baked into the system prompt at creation time
- Every round starts by comparing `Session.assetsFingerprint`
- If it changed, dispose + rebuild the runtime session
- This is how "self-evolution takes effect on the next round of this Session" is implemented
- `knowledge/` / `workflows/` are read live by the model, so they are deliberately left out of the fingerprint
