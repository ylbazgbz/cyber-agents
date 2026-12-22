# How the Shared Pool Relates to Agents

> Confidence: high (code + local measurement) | Source: `common/engine/agent/reference.ts`, `shared-pool.ts`, `session/injection.ts`, `docs/详细设计/27-资产引用设计.md` | Last updated: 2026-11-06

## In One Line

Platform-level capability (`skills` / `knowledge` / `workflows` / `scripts` + the platform gene `gene.md`) exists exactly once, in the Shared Pool;
every Agent **references it by default** — what isn't local is read from the pool, a local copy of the same name overrides the pool, and one change to the pool takes effect platform-wide on the next round.
Identity (`agent.md`) and memory (`memory/`) are not shared.

## What the Pool Holds

`<data root>/shared-pool/` (the source of truth is the platform repo's `shared-pool/`, distributed with the release bundle):

```text
shared-pool/
  shared-pool.yaml       # only the version: N line is metadata (content changes bump it; the criterion is still content)
  gene.md                # the platform gene: one copy for the whole platform, injected every turn before any action
  skills/<name>/SKILL.md
  workflows/<id>/workflow.yaml
  knowledge/wiki|raw/    # general knowledge (project-private facts don't go into the pool)
  scripts/
  .pool-state.json       # factory baseline: version + per-file sha256 (not in git, not part of the fingerprint)
```

Whatever the directory holds is what there is: no manifest file, no `pool publish`. Adding one shared capability = putting it in the directory, committing, releasing;
deleting = removing it from the directory and committing. `skills` enter the every-turn injection list, so they have to be picked over; `workflows` / `knowledge` / `scripts`
are read on demand and are taken wholesale by default.

## Read Side: Inheritance by Default + Local First

| Asset group | Resolution | When a local name collides |
| --- | --- | --- |
| `skills` | local ∪ pool (entry by entry) | local overrides; the pool copy is not listed |
| `workflows` | local ∪ pool (entry by entry) | local overrides |
| `knowledge` | the local root and the pool root coexist | no override; both roots are readable |
| `scripts` | the pool root | a local file of the same name takes precedence |

- **Inheritance works without declaring `asset_ref`**: `effectiveReference()` returns "the whole group references shared-pool" by default
  (`reference.ts`). Only an explicit `asset_ref` has two further effects: recording the pool fingerprint at the moment the reference was withdrawn (for display), and
  actually bundling the pool assets into an exported package.
- The listing, the body, execution and the interface all go through the same resolution (`resolveSkillDirs` / `resolveWorkflowDir` /
  `resolveKnowledgeRoots`); there is no second implementation.
- **Injection gives only "name + 20-character summary + real path"**, never the body (`referenceSection` in `injection.ts`): the list is a
  discovery index, the body is read on demand. A skill that already has a local copy of the same name does not appear in the "meta-asset reference" section.
- Pool content enters the injection fingerprint (`poolInjectionSignature` in `session/assets.ts`): when the pool changes a `SKILL.md`, adds a workflow,
  or adds one more line of "these in the pool have been updated", the capability list is re-sent on the next round — nobody has to run a sync command.
- **When a local copy lags behind the pool** it says so plainly: "these in the pool have been updated; your local copy is still the old version". Whether to follow is its own decision
  (`pool follow`).

## Write Side: Change the Repo + Release; an Upgrade Is a Merge

```bash
agents.js pool                          # look: location, local version, bundle version, content fingerprint, listing
agents.js pool upgrade [--dry-run]      # upgrade: bundle → data root (the Meta-Agent decides; a dry run first is fine)
agents.js pool upgrade --theirs         # with no local baseline, trust the bundle (the user confirms nothing was hand-edited)
agents.js pool follow <agent> [name...] # switch one Agent's local copy to the pool version (explicit override)
agents.js pool adopt <agent>|--all      # withdraw a reference: delete only copies byte-identical to the pool
```

- **Install**: if the data root has no pool yet, copy the whole thing and record the baseline (`installSharedPool`, on the startup path). Once it has one, don't touch it.
- **Upgrade**: file by file, compare "baseline / local current / new version" — whatever local never changed is overwritten, added or deleted; whatever local changed or only local has
  is kept as-is and listed under `kept` (a conflict for a human to decide). The write is "assemble in a temp directory + one rename"; the whole old pool is backed up to
  `runtime/pool-backups/` (3 kept), and `runtime/shared-pool.lock` guards against concurrency.
- **The criterion is content, not the version number**: even if `version` forgot to bump, an upgrade still happens; the version is only used for display and drift hints.

## Three Boundaries

1. **References are one level deep**: `asset_ref.pool` always points at the pool (the pool is not itself an Agent), so there is no A→B→C and no cycle.
   At fork time `materializeReference` writes the pool assets out as real files and drops the reference ("a full copy; from then on each goes its own way").
   **Export / import semantics are the reverse (decided 2026-11-06)**: a package carries only this Agent's own domain assets; platform capability (`self-improve`
   and the like) does not go into the package, nor is a copy left inside each Agent; the installing machine has the pool and self-evolves just the same after install. The import gate looks at
   "can it be obtained after resolution" (in the package or in the pool), and `asset_ref` is kept as it is. Only whole-machine migrations / offline machines use `includeSystemAssets`
   explicitly; that kind of package is self-contained.
2. **Local first = copy-on-write**: to change a shared skill, copy it locally and edit there; from then on the local copy is responsible and pool updates don't overwrite it.
   There is no route to "edit the Shared Pool in place" (that would pour one Agent's domain habits into the whole platform).
3. **Memory is not shared**: memory is facts about this user; the injected memory section reads only its own `memory/`.

## Lifecycle at a Glance

| Action | Result |
| --- | --- |
| New Agent (`POST /api/agents`) | reference style: locally only `skills/meta-assets/` + `asset_ref`; if the pool is missing, creation fails outright |
| fork (inherit) | a full copy + pool assets materialized as real copies; the copy has no `asset_ref` |
| export / import | the package carries only its own domain assets; platform capability comes from the installing machine's pool, references are kept as they are (only a whole-machine migration is self-contained) |
| `pool adopt` | copy style → reference style: byte-identical copies are deleted and inheritance from the pool resumes |
| `pool follow` | explicitly switch a local copy to the pool version (the name is printed on screen before overwriting) |
| `pool upgrade` | the pool releases a new version: platform-wide effect on the next round |
| per-Agent upgrade (`agents.js upgrade`) | **a referencing Agent syncs only `agent.md`** (the identity file is not in the pool); skills / knowledge / workflows ride the pool and don't go through per-file upgrades |

## When the Pool Is Absent

Reference resolution returns null, the local copy keeps working as usual, the injection section falls back, nothing is thrown. **A missing pool = an incomplete platform install**: such a machine
will be refused by the gate when importing a market package that "carries no self-evolution" (it genuinely has no self-evolution entry point); the right fix is to put the pool back (reinstall, or copy
`shared-pool/` from the platform repo to the data root), not to make every package carry its own copy. A pool name may not be a path fragment (`../..`, an absolute path, `.`,
`..`): `asset_ref` travels with packages and forks.

## Troubleshooting

| Symptom | Cause / what to do |
| --- | --- |
| A new skill in the pool doesn't show up | an older local copy of the same name exists (local first) → `pool adopt` removes the byte-identical ones, `pool follow` follows explicitly |
| The pool section is missing from the injection | the pool directory is missing → reinstall or copy `shared-pool/` from the repo (in that state a market package that "carries no self-evolution" is refused) |
| The pool was changed but the Agent didn't change | what was changed is the pool under the data root rather than in the repo (or `pool upgrade` wasn't run) → `agents.js pool` shows both versions and fingerprints |
| After an upgrade a local change got overwritten | shouldn't happen: anything changed locally always goes into `kept`. If it does happen, restore the whole thing from `runtime/pool-backups/` |
