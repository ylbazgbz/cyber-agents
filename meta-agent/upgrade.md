# Meta-asset upgrade notes (upgrade.md)

> The platform **updates this file with every release**. Who reads it: an agent that wants to know "what changed in the template this time, and **how do I bring myself up to date**".
> It pairs with `skills/self-upgrade/` — that Skill is "do what this file says". **Read it directly and follow it**; do not invent your own upgrade method.
> The Meta-Agent now handles only three things: upgrade itself, upgrade the Shared Pool, and do the on-machine migrations written in the **upgrade guide** (§3, §4).

## 1. General flow (applies to any agent)

**Two steps.** The criteria (innate / acquired), the baseline and the conflict decisions are already built into the tools, so you do not compare files or diff them yourself:

```bash
# Step one: innate — overwrite directly, asking nobody
node "$ROOT/dist/common/server/cli/agents.js" upgrade <your workspace name>

# Step two: acquired (you changed it, and the template changed too) — three-way merge, written straight to disk
node "$ROOT/dist/common/server/cli/agents.js" merge <your workspace name>            # preview (when you want to see the difference first)
node "$ROOT/dist/common/server/cli/agents.js" merge <your workspace name> --apply    # run this by default: writes to disk and commits
```

`$ROOT` is an environment variable injected by the platform, pointing at the platform payload root (development = the repository root; desktop install = `<install dir>/resources`). **Do not guess paths.**
The template it reads is `$ROOT/meta-agent/` — which means **a template change only counts once it has landed in the install root (`-dev`)**; if you only commit in the source repository without repackaging and installing, `upgrade`/`merge` still see the old template.

**Step one (upgrade)** does all of this for you:
1. decides for each file whether it is **innate** (comes from the template) or **acquired** (created or edited by you);
2. only **overwrites / adds** the innate part (`agent.md` goes through "keep the identity, swap the generic sections");
3. in **your own repository**, runs `git add -- <path>` path by path and lands one commit: `upgrade: sync from template <file> <old>→<new>`;
4. prints "what was upgraded, what was skipped".

**Step two (merge)** handles what step one cannot reach: the baseline = the version of this path **last written by upstream** (taken from git history); after a three-way merge
- **clean auto-merge** (the two sides' edits do not overlap) → on `--apply` it writes to disk and commits `merge: merge template update <file> <old>→<new>`;
- **conflict** (both sides changed the same spot) → the CLI does not write that spot, it prints both sides, and **you pick using the criteria** (see below);
- **no common baseline** (both sides added the same path independently) → take the template's; the local difference stays in git history.

Step two **touches what the agent itself has written**, but it is **reversible** (one commit per file, so `git revert` takes you back),
so **run it by default** without coming back to ask the user. Conflict criteria (which one wins, asked of nobody):

1. **Version line** → take the template's (it is higher);
2. **Platform mechanics** (`skills/*`, `knowledge/wiki/platform/*`, `workflows/*`) → take the template's (the template states installed-state facts);
3. **Identity and domain content** (`agent.md`'s H1 / `## Identity`, knowledge entries of this domain, `gene.local.md`) → take the local one;
4. **Append-only** (`knowledge/wiki/log.md`, checklists/indexes) → take the union;
5. when no criterion fits → take the template's (the local difference is still in git history and can be recovered any time).

**An upgrade is not about asking, it is about running to the end**: keep going until `audit <name>` shows nothing "upgradable"; throwing a multiple-choice question at the user halfway means the homework was not done.

**Prerequisites**: none. An upgrade only writes the four asset classes and commits path by path — unrelated dirty files (`.agent/`, `memory/`, other assets) **do not matter**. Only when the **target file itself** has uncommitted changes is that one file held back (overwriting would destroy what you are in the middle of writing); the rest are still upgraded.

**It never touches**: files you deleted yourself (not resurrected), or anything outside the four asset classes; files you edited yourself only go through "merge", never a whole-file overwrite.
The full description of the scope and criteria is in `docs/详细设计/18-资产升级机制设计.md`.

> The "how to upgrade: overwrite your copy with the template's X" line in the history entries below is what was said at the time. **Now always use the two commands above** — do not copy files by hand; copying by hand bypasses per-path commits and the post-write check.


## 1.5 Referencing Agents need no upgrade

An Agent created with `POST /api/agents` **has no copy of the template**: its `skills/` / `knowledge/` / `workflows/` reference the Meta-Agent's copy (the `asset_ref` in the manifest), and locally it only has one explanatory entry at `skills/meta-assets/`. So:

- **once the Meta-Agent upgrades itself, they are on the new version next turn**; there is no need — and no way — to "sync them file by file" any more;
- `audit` marks them `referenced` and skips them (a file-by-file comparison would only lead to the false conclusion "it deleted 30 innate files");
- to have an Agent **frozen** into its own copy (each going its own way from then on) → use **inheritance** (`POST /api/agents/<source>/fork`: a full copy, with no reference left in the copy).

Details in `docs/详细设计/27-资产引用设计.md`.

## 2. Change log (new → old)

### self-upgrade 3.1.0 (2026-12-08)

- **Files**: `skills/self-upgrade/SKILL.md`; on the platform side `engine/agent/upgrade.ts` (`mergeUpgrade` / `classifyFile`)
- **Why**: for the same Agent, `audit` said "every agent is up to date" while `merge` said "5 pending merges, 1 conflict".
  Two reasons: ① `mergeUpgrade` did not read `asset_ref` and passed no roots, so the `skills/` overridden locally by a referencing Agent was treated as pending merge;
  ② `classifyFile` only compared "content differs + it was edited", without looking at versions — local `skills/dispatch-agent` was already 1.6.3 while the template was still 1.6.0,
  and it still reported a conflict, which amounts to telling someone to overwrite a new version with an old one.
- **What the new version writes down**: four hard constraints land — `merge` and `audit` use the same definition (sharing `auditScopeFor`, so referencing Agents only handle `agent.md`);
  a new verdict `local-ahead` (local front-matter `version:` higher than the template → not a conflict, not part of the merge, reported separately);
  when `audit` is clean and nothing awaits merge, `merge` prints a clean "no action" result (new fields `upToDate` / `skipped` / `reason`);
  §4 adds the **priority: a clean `audit` means done** — stale conflicts reported by `merge` just go into the report, no more manual diff expansion.
- **How to upgrade**: **overwrite** your own copy with the template's `skills/self-upgrade/SKILL.md`; the new behaviour ships with the platform release, nothing extra to install on the agent side.

### self-upgrade 3.0.0 (2026-11-04)

- **Files**: `skills/self-upgrade/SKILL.md` (also: §1/§3/§4 of this file, `upgrade-guides/README.md`, the UI entry-point prompt)
- **Why**: two incidents observed in practice — ① after the user clicked "upgradable", the Meta-Agent ran only `pool upgrade` and the upgrade guide and **never ran**
  `agents.js upgrade`, so 8 innate files were never synced and the badge on the home page stayed lit; ② the upgrade kept asking the user for confirmation ("do we delete the old gene copy",
  "whose do we keep at this conflict"), splitting one action into several rounds of conversation.
- **What the new version writes down**: §3 becomes **one five-step pipeline** (pool → guide → upgrade → merge --apply → audit),
  **asking nobody along the way**; the five built-in conflict criteria (version number takes the template's, platform mechanics take the template's, identity/domain takes the local one, append-only takes the union,
  when unsure take the template's); the **hard done condition = `audit` shows nothing "upgradable"**, and if something still is, you may not say "upgraded"; §6 makes clear that the entry-point sentence already authorises deciding for yourself.
  New anti-patterns: "turning the upgrade into a conversation", "wrapping up after just the pool and the guide".
- **How to upgrade**: **overwrite** your own copy with the template's `skills/self-upgrade/SKILL.md`.

### backup-ops 1.0.0 (new skill)

- **Files**: `skills/backup-ops/SKILL.md` (the platform side has long had `agents.js export|import`; this only adds the agent-side usage)
- **Why**: import and export have been there for ages, but **nowhere taught** "how to back up an agent, move it to another machine, and get back out if the install went wrong". The cost of missing this shows up in practice: the export package landing inside its own workspace (`--out` defaults to cwd), treating a hand-rolled `zip` as a backup (loses the executable bit, cannot be forked after import), reaching straight for `git reset --hard` to roll back.
- **What the new version writes down**: three channels share two commands (backup / migration / rollback); what is in the package and what is not (asset snapshot as a single commit / Sessions / attachments / Memory / `--with-history`, plus build outputs and dependencies that never go in); five recipes (back up, move machine, roll back, ship assets only, size it up first); a table of traps (three ways to settle a same-name conflict, `meta-agent` cannot be overwritten by a package, untracked files do not go into the package, model connections get dropped, after import it should be clean and forkable).
- **How to upgrade**: `upgrade` automatically **adds** `skills/backup-ops/SKILL.md` (a new template path); if it had edited a path of the same name itself, that one is not overwritten.

### self-upgrade 2.4.0

- **Files**: `skills/self-upgrade/SKILL.md`
- **Why**: the CLI had long supported batching (`audit` with no name = inventory everything, `upgrade --all`), but the skill only wrote "`upgrade <name...>`", so when the Meta-Agent actually did a check it ran through 12 Agents one by one — 12 runs — and a job that should be one command turned into handcraft. And that `merge <name...>` line in the old text was **wrong**: `merge` takes exactly one name.
- **What the new version writes down**: §3 adds "taking downstream with you: one command, no for loop" — the **real semantics** of the three commands (`--all` only picks those with something genuinely upgradable, naming nobody upgrades nobody, `merge` takes one name at a time), the fixed order `audit → upgrade --all → merge preview one by one`, and "the output of `audit` is already the table of buckets, don't go digging through the repo again". §5 anti-patterns gain upgrading one by one in a `for` loop.
- **How to upgrade**: **overwrite** your own copy with the template's `skills/self-upgrade/SKILL.md`.

### self-upgrade 2.3.0

- **Files**: `skills/self-upgrade/SKILL.md`; the platform side gains the CLI subcommand `agents.js merge` (`engine/agent/upgrade.ts: mergeUpgrade`)
- **Why**: the old version **reported and never touched** every file that "it had edited and the template had changed too" (pending merge), so those files stayed on the old version forever — mechanically that meant "acquired assets no longer receive platform improvements", and they are exactly the part an agent cares about most. What was missing was not a process but an action that **lands without overstepping**: merge.
- **What the new version writes down**: the upgrade becomes **two steps**. Step one `upgrade` as before (innate files overwritten automatically); step two `merge` does a **three-way merge** with the baseline taken from git history (the version of this path last written by upstream): clean ones merge straight away, **conflicting ones are laid out for the user to choose, and not a single byte is written**, and ones with no common baseline go to a human comparison. "Pending merge = never touched" is deleted and replaced by "pending merge = whether to merge is the user's call".
- **How to upgrade**: **overwrite** your own copy with the template's `skills/self-upgrade/SKILL.md`; the `merge` subcommand ships with the platform release, nothing extra to install on the agent side.

### runtime-ops 2.0.0

- **Files**: `skills/runtime-ops/SKILL.md` (new: `knowledge/wiki/platform/runtime-activation.md`; revised: `knowledge/wiki/platform/runtime-configuration.md`)
- **Why**: the old version treated "hookup" as one thing (install a CLI), while the platform now has **three completely different hookup channels**, and using the wrong one installs superfluous packages, writes contracts guessed from memory, or misjudges "unavailable". The old version also still described the removed `@anthropic-ai/claude-agent-sdk` install method, and claimed "there is no hookup button in the UI" — which stopped being true long ago.
- **What the new version writes down**:
  - a table of the three channels: **install on demand** (`claude-acp`, the platform npm-installs it into `<runtimeRoot>/deps`, no restart needed) / **contract hookup** (`claude`, `dsh`: the platform opens a Meta-Agent Session to probe the parameters on the spot and write `contract.json`; the prerequisite must already be healthy) / **path card** (`runtime-commands.json`, takes effect at the next start).
  - **`healthy` is the only truth**: `install.state: "available"` only means "installable"; after installing it is still available.
  - Runtimes are **merged by family** (`claude-acp`+`claude`, `dsh-acp`+`dsh`), and model capability differs by channel: Claude only has "the Runtime default model" (a third-party id triggers a reduced build, and the cache hit rate drops from ~90% to single digits), while `dsh-acp` can name a model.
  - how dsh hooks up the platform connection and its **compatibility boundary** (needs `baseUrl` or `anthropicBaseUrl`; `/models` 401 = expired key; `--patch` replaces the whole tree, skipped when the user has built their own providers).
  - the hard-coded `8091` is fixed: it becomes the order `CYBER_AGENTS_API_BASE` → `runtime/listen.json` under the data root.
- **How to upgrade**: **overwrite** your own copy with the template's `skills/runtime-ops/SKILL.md`; the two files under `knowledge/wiki/platform/` are synced on the "add only / overwrite what was never edited" principle.

### self-upgrade 2.2.0

- **Files**: `skills/self-upgrade/SKILL.md`
- **Why**: the "check and upgrade" entry point in the product UI should hand the user just one gentle sentence they can follow; execution contracts such as the audit, the innate/acquired classification and the report fields, stuffed into a user-facing prompt, are both long-winded and quick to drift away from the execution details.
- **What changed in the new version**: §6 "The platform upgrade entry point" is added — defining the one-sentence user request, the matching `audit`/`upgrade` execution contract, the file-level report table, and the de-jargoned wording for the user; version 2.1.0 → 2.2.0.
- **How to upgrade**: overwrite your own copy with the template's `skills/self-upgrade/SKILL.md`.

### self-upgrade 2.1.0

- **Files**: `skills/self-upgrade/SKILL.md` (also: §1/§3 of this file)
- **What changed**: an upgrade no longer **skips everything** because of **unrelated dirty files** — it decides **file by file**: only those where "the target file itself has uncommitted changes" are skipped (a dirty `.agent/runtime.yaml` or `memory/` no longer drags others down with it); the commit message carries the version (`2.0.0 → 2.1.0`); after merging `agent.md` the H1/Identity hard boundary is checked, and if it fails, it rolls back.
- **Why**: the old version looked at whether **the whole repository** was dirty, which in practice let one user change to `.agent/runtime.yaml` take 25–28 **innate** assets down with it — violating "upgrade innate assets wherever possible".
- **How to upgrade**: overwrite your own copy with the template's `skills/self-upgrade/SKILL.md`.

### self-upgrade 2.0.0

- **Files**: `skills/self-upgrade/SKILL.md` (also: §1/§3 of this file, one prohibition line in `agent.md`)
- **Why**: the old version had the agent **itself** read upgrade.md, diff by itself and overwrite by itself — a rerun of the same ailment as "overthinking a scheduled job": **criteria that could plainly be written as a tool were left for it to dig through repo after repo**.
- **The new version**: becomes **one command**, `node "$ROOT/dist/common/server/cli/agents.js" upgrade <workspace name>`. The scope is written as **five asset classes** (`agent.md`/`gene.md`/`skills`/`knowledge`/`workflows`; `gene.local.md` is not included); the criterion is written as "only **innate** assets are upgraded, **acquired** ones are never touched"; and for `agent.md` it says outright that **only the generic sections are swapped, the H1 and `## Identity` never change**.
- **While at it**: the `agent.md` line "must not modify other Agents" is narrowed to "**may upgrade their innate assets**" (`upgrade.md` §3).
- **How to upgrade**: overwrite your own copy with the template's `skills/self-upgrade/SKILL.md`.

### schedule-ops 2.1.1

- **Files**: `skills/schedule-ops/SKILL.md`
- **What changed**: one decision rule is added — when the user says "don't run it for now / pause it", use `update <id> --enabled false`, **do not delete** (they may only want it off for a while). The old version did not say this, and an agent easily takes "pause" for "delete".
- **How to upgrade**: **overwrite** your own copy with the template's `skills/schedule-ops/SKILL.md`.

### schedule-ops 2.1.0

- **Files**: `skills/schedule-ops/SKILL.md`
- **Why**: the old version taught the agent to use `curl http://localhost:8091/api/schedules` — **that road is dead**. The desktop build picks a random port (`API_PORT=0`, and the real port is only written in `runtime/listen.json` under the data directory), and nobody tells the agent what the port is. The result: the agent cannot connect and has to feel its way around the world for a way through, so **creating a scheduled job takes "a long think"**.
- **What changed in the new version**: it switches to the platform's built-in local CLI — `node "$ROOT/dist/common/server/cli/schedule.js" list|add|update|remove` (no HTTP, no port needed). It also adds several things that were never written down and made agents fumble over and over:
  - **how to do a one-off job** (the platform **has no one-shot**: pin minute/hour/day/month + have the job delete itself once it has run)
  - **one `list` to confirm registration** (look at `nextRunAt`), do not `sleep` waiting for the trigger
  - **schedule only, do not do the work for it** — what the job should do when it fires goes into the prompt for the Session started at that moment; **do not go and do it now**
  - **timezone**: without `--timezone` it is the **system timezone**, **not UTC**
- **How to upgrade**: **overwrite** your own copy with the template's `skills/schedule-ops/SKILL.md`.

### Not fixed yet (don't assume it is)

The same kind of problem (**taking the development-checkout point of view** for a release fact) **is not finished being fixed in the template**, so this file does **not** list them as upgrade items:

- the hard-coded `8091` in `skills/project-ops`, `project-troubleshoot` and `knowledge/wiki/platform/*` (`runtime-ops` already fixed it in 2.0.0: `CYBER_AGENTS_API_BASE` → `runtime/listen.json`);
- the `scripts/server.sh` referenced in the files above and in `agent.md` (a release has no `scripts/`);
- the Workflow "execution entry point" in `agent.md`, which locates `$ROOT` by "walking up to find package.json" (you will not find it in a release) — in fact `$ROOT` is **already injected** by the platform; just use it.

**These are not in this upgrade's scope.** When you run into them, go through `self-improve` (or wait for a later template release); do not fix them on the side inside this skill — this skill only does "sync what this file names".

## 3. What the Meta-Agent upgrades: **itself + the Shared Pool + the upgrade guide**

As of 2026-11-03 the Meta-Agent **no longer rolls template updates down to downstream Agents one by one**. The source of truth for capability assets is the Shared Pool (`<data root>/shared-pool/`);
Agents reference it instead of copying it, so "pushing the template to each Agent" should not exist in the first place.

All it has to do is three things:

| What | Entry point | When |
|---|---|---|
| Upgrade **its own** four asset classes | `agents.js upgrade <own name>`, `merge` (see §1) | the template changed |
| Upgrade the **Shared Pool** | `agents.js pool`, `pool upgrade --dry-run` → `pool upgrade` | the pool version or content in the installer package differs |
| Do **this release's migrations** | `agents.js guide`, `guide show <version>`, `guide done <version>` (see §4) | when the per-round injection says "N are still outstanding" |

**What about downstream**:

- Agents that are referencing-type: once the Meta-Agent upgrades itself / upgrades the pool, they are **on the new version next turn**, and syncing them file by file is neither needed nor possible any more (§1.5);
- old machines still on the copying model: run `pool adopt` once (with `--dry-run` first, shown to the user) to bring them back to referencing — that is a migration,
  written in that release's upgrade guide; or the user can name an Agent and have it run `upgrade` / `merge` (see below).
- `meta-agent` itself is the seed of the pool and is not brought back to referencing (its skill is the authoritative version).

### A channel used only when the user names it: bringing template updates to a given Agent

The following is **no longer routine operations**; do it only when the user says explicitly "upgrade such-and-such an Agent".

### What gets upgraded: **innate** — never **acquired**

An agent's assets split in two:

| | What it is | Upgraded? |
|---|---|---|
| **Innate = meta assets** | copied from the parent at fork time, plus whatever the platform / upgrade wrote in afterwards | **yes** |
| **Acquired** | created or edited by the agent itself | **never** — that is it, not the platform's |

The scope is exactly the **four asset classes**: `agent.md`, `skills/`, `knowledge/`, `workflows/`.
(`scripts/`, `memory/`, `experience/`, `tasks/`, `sessions/`, `.agent/`, `evaluation/` are **never looked at at all**.)

`gene.md` is **not included** (as of 2026-11-03): the core gene is platform-level, the single copy for the whole platform living at the root of the Shared Pool
(`<data root>/shared-pool/gene.md`), shipped with platform releases and distributed by `agents.js pool upgrade`; changing it needs human approval.
Each Agent keeps only its own domain landing layer, `gene.local.md` (also outside the upgrade scope, always its acquired asset).

### How to tell whether a file is innate or acquired

Look at **who wrote the commits that touched this file**:

```bash
git -C <that agent's directory> log --format=%s -- <file>
```

| Commits you see | Verdict | Action |
|---|---|---|
| All written by upstream (`fork … from …` / `seed meta-agent` / `update meta-agent from template` / `upgrade: …` / `adopt legacy meta-agent`) | still **innate** | **upgradable** |
| Some other commit is there | already **acquired** | **do not touch**; report "pending merge" |

**When the file does not exist, split two ways again** (mixing them up misses the most common upgrade scenario — a release added a new skill):

| | Verdict | Action |
|---|---|---|
| That path has **no history** in that repository | **newly added by the template** | **add it** |
| It has history | **it deleted it itself** | do not resurrect; report it |

### How to do it

```bash
node "$ROOT/dist/common/server/cli/agents.js" audit              # first look: who is behind, what they missed, which ones they edited themselves (no name = all)
node "$ROOT/dist/common/server/cli/agents.js" upgrade --all      # step one: touch only its innate assets (you can also name them: upgrade <name...>)
node "$ROOT/dist/common/server/cli/agents.js" merge   <name>     # step two: list the pending merges to the user, --apply once they agree (one name at a time)
```

One command gives you the table — **do not go digging through repository after repository yourself** (that is the old "long think" ailment).

### Four lines you must not cross

1. **`agent.md` only swaps sections**: keep `# name` and `## Identity`, and replace only the sections that exist in the template with the template's version; sections it added itself stay. (The CLI already does this; do not edit by hand.)
2. **Only the target file is held back**: when a file awaiting upgrade has uncommitted changes **itself**, skip just that one (the rest are still upgraded); unrelated dirty files do not drag others down.
3. **Never delete** — only overwrite, only add.
4. **Merging runs by default, nobody asked**: files it edited go straight through `merge --apply`; conflicts are settled by yourself using the five criteria in §1, and you commit after fixing them.
   Throwing internal trade-offs such as "whose do we keep here / should these 15 Agents be migrated" at the user is unfinished homework.

### After the upgrade

One commit lands in **that agent's own repository** (the CLI does it): `upgrade: sync from template <file> <old>→<new>`.
Then **report faithfully**: who had what upgraded, who has pending merges, who deleted something itself.


## 4. The upgrade guide: migrations each release requires this machine to do itself

The only things the platform can upgrade by itself are **code** and **shared assets**. The remaining actions do not happen on their own after an install — deleting an old copy, switching Agents from "each holding a copy" to "referencing the pool", migrating the format of some directory. Such actions had nowhere to live before: nobody was told to do them, so one release missed a migration, the next release stepped into a half-migrated state, and the symptom only surfaced much later.

Now they are written as an **upgrade guide**, one file per release: `$ROOT/upgrade-guides/<version>.md`, shipped with the installer package and copied into `<data root>/upgrade-guides/` at install / start.

### How to know whether anything is outstanding

This block appears in the per-round injection (**only when there are unexecuted guides, and only for you**):

```
## Platform upgrade guide (N on this machine still outstanding)
- Directory: `<data root>/upgrade-guides/` (one `<version>.md` each)
- Outstanding: `0.1.113` (title), …
- List and text: `agents.js guide` / `agents.js guide show <version>`
- Follow the guide, then record it: `agents.js guide done <version> --note "<what was done>"`
```

Not seeing this block means nothing is outstanding on this machine; no need to go looking.

### How to do it

1. `agents.js guide` lists all guides and their status (✔ done / ✗ not done); start from the **oldest** one;
2. `agents.js guide show <version>` reads the text — **follow its steps**; every step carries a "has this been done already" check command, so skip it if it has (re-running is normal; guides are idempotent);
3. if any step fails, stop and do not go on to the next one; report what was completed, where it got stuck, and what condition is missing to the user;
4. **no multiple-choice questions and no per-action confirmation anywhere**: every step of a guide comes with its own check command, so decide by the criterion what to delete, what to keep, which side to take.
   Every upgrade action lands as a git commit (reversible), so it needs no nodding beforehand; the only genuinely irreversible thing is "overwriting someone else's uncommitted changes",
   and in that case the tool blocks it as `blocked` — just report it faithfully. Turning "how do we merge these 8 files / should these 15 Agents be migrated" into an A/B choice
   for the user is unfinished homework; what the user wants is a **results list**, not a plan awaiting approval.
5. when done, record it: `agents.js guide done <version> --note "<one sentence>"` — recording it is the **only** way to make this reminder go away,
   so do not skip recording when you are done, and do not record when you have not done it.

### What does not go into a guide

- things the platform does itself (installing packages, copying the pool, deciding whether pool content should be upgraded) — that is code's business, and writing it as a guide would only create two sources of truth;
- per-Agent template upgrades (§3) — those are done by naming an Agent when the need arises, not a migration every machine must do every release;
- work with no check criterion ("take a look and see whether something is wrong" and the like).

Format and the four rules are in `$ROOT/upgrade-guides/README.md`.
