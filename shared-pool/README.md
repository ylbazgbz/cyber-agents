# Shared Pool (shared-pool)

One set of capability assets shared by the whole platform: `skills/`, `knowledge/`, `workflows/`, `scripts/`, plus the **platform gene** `gene.md`.

Identity (`agent.md`) and memory (`memory/`) are **not here** — they always belong to each Agent itself.
The gene runs the other way: the core `gene.md` sits at the pool root, one copy for the whole platform (injected every turn, see `common/engine/session/injection.ts`),
and each Agent keeps only its own domain layer `gene.local.md`.

## How it flows

1. It is this directory: committed, reviewed and released together with the platform code;
2. It ships inside the release bundle (`COPY` in `common/scripts/release.mjs`);
3. At install time (when the data root has no pool yet) the whole thing is copied to `<data root>/shared-pool/`; machines that already have one are **left untouched**;
4. Later, a platform upgrade brings a newer pool, and the **Meta-Agent** decides whether to upgrade: `agents.js pool upgrade` (take `--dry-run` first to see the diff);
5. When a referencing Agent resolves a capability, **a local copy of the same name wins, everything else falls back to here**.

Upgrades are judged on the `version` in `shared-pool.yaml`: this machine is on v32; a higher one in the install bundle shows "upgradable" and the Meta-Agent runs
`pool upgrade`. The actual merge is a per-file three-way comparison: files this machine never changed get overwritten with the new version, changed ones are
left as they are and listed in the report for the Meta-Agent to merge (the whole old pool is backed up at `<data root>/runtime/pool-backups/`).

At runtime there is no scanning, no publishing, no migration: there is no second source of truth, so changing one shared capability means changing the file here and committing it.

## How each Agent uses it

- Use directly: nothing to do; anything missing locally falls back to here automatically;
- To change one entry: copy it into its own `skills/<name>/` and edit there (a local copy of the same name overrides), and from then on that entry is its own responsibility;
- To catch up with a newer version in the pool: delete its own local copy (`agents.js pool follow <agent> <name>`).

## Rules for adding things

- The platform gene `gene.md` sits at the pool root and is **injected into every Agent every turn**: change one character and the whole platform reads it at once; changing it needs human approval, plus a run of `npm test` (`gene.test.ts` guards the budget and the completeness of every clause).
- Add only what works the moment it is added and is useful to any Agent: platform-wide mechanisms (self-evolution, retrieval, how to write assets, platform-wide operations).
- Do not add one Agent's domain assets (vendor adapters, one product's methodology): they would enter every Agent's injection list, while most Agents never need them.
- After the change, bump `version` in `shared-pool.yaml` by 1, or already-installed machines will not upgrade (forgetting that also will not leak out: three packaging
  entry points bump it automatically before packing, see the bullet below).
- **The criterion for `version` is "did the content change", not "was anything added"**: fixing one character, deleting one skill, changing one line of `gene.md`
  all count as a change and all need +1; only when truly no file moved can you leave it alone. Forgetting is silent — that machine's badge stays dark, nobody
  runs the merge, the new content never arrives, and no error is raised (checked 2026-11-20: of the last 28 commits that touched the pool, 8 forgot it, all of them
  "edits" and "deletions").
- Forgetting it will not leak out today: the three packaging entry points (`common/scripts/release.mjs`, `package.mjs`,
  `common/desktop/lite/build.mjs`) all run `ensurePoolVersionBumped()` before packing — if the pool content changed while the version number did not,
  it **bumps `version` by 1 automatically** and tells whoever packs which places changed, then packing continues as usual.
  You do not need to work the number out by hand; but if you edit after syncing to HEAD: the version line has to be committed along with it (`git archive HEAD` only takes committed content).
- When done, say in the PR who this affects — it is the execution base of every referencing Agent, and one break hits everybody.
