---
name: self-upgrade
version: 3.1.0
category: meta
description: Bring assets up to the latest platform template, overwriting only the part that was never touched according to the "innate/acquired" criterion; conflicts are decided by built-in criteria on your own, **never asking the user for confirmation along the way**, and you keep going until the recheck is clean. Use this skill when the user says "upgrade yourself", "sync the template", "apply the platform update", or (as the Meta-Agent, and only when the user names them) when downstream agents need to be brought up to the latest template.
inputs:
  - None (optional: name the agent to upgrade — Meta-Agent only)
outputs:
  - Upgrade report: what was upgraded; what stayed as-is; what was blocked by local changes
dependencies:
  - Access to the platform payload (environment variable $ROOT)
next_skills:
  - self-improve
---

# Skill: Self-Upgrade (upgrading from the template)

## 1. What this is / what it is not

- **It is**: moving updates from the **template published by the platform** (`$ROOT/meta-agent/`) onto the agent.
- **It is not** `self-improve`: that one is "evolve yourself from failures/experience". The two relay — **first** use this skill to catch up to the latest template, then take **missing capabilities** through `self-improve`.
- **It is not a conversation**: an upgrade is a **run-to-completion** action, from the first command to a clean recheck, **without coming back to ask the user** halfway.
  When the user clicks "upgradable", what they want back is "it's done + a list" — not a pile of "should this be merged / whose version wins / do we delete it".

## 2. What gets upgraded: the "innate" part of the four asset classes

```text
agent.md     skills/     knowledge/     workflows/     ← these four, nothing else
```

`gene.md` is **not included** (as of 2026-11-03): the core gene is platform-level, a single copy for the whole platform living at the root of the Shared Pool, shipped with platform releases and distributed by `agents.js pool upgrade`. `gene.local.md` is not included either: it is this agent's own domain landing layer, an acquired asset by nature, and the upgrade never touches or deletes it.

| | What it is | Upgraded? |
|---|---|---|
| **Innate = meta assets** | copied from the parent at fork time, plus whatever the platform/upgrade wrote in afterwards | **yes** |
| **Acquired** | created or edited by the agent itself | **not overwritten**; edited *and* carrying new template content goes to "merge" (§3 step 4) |

`scripts/`, `memory/`, `experience/`, `tasks/`, `sessions/`, `.agent/`, `evaluation/` are **never looked at at all**.

Criterion (**the tool already implements it, you compare nothing yourself**): look at **who wrote the commits that touched this file** —

| Situation | Verdict | Action |
|---|---|---|
| All commits are from upstream (`fork …` / `seed meta-agent` / `update meta-agent from template` / `upgrade: …`) | still **innate** | **upgradable** |
| Some other commit exists | already **acquired** | the innate overwrite skips it; leave it to the merge in step 4 |
| Content is **word-for-word identical** to the template (even if it was committed) | **already up to date** | no action |
| That path has **no history at all** in this repo | **newly added by the template** | **add it** |
| Had history but the file is gone now | **it deleted it itself** | don't resurrect; report it |

## 3. How to do it: one pipeline, start to finish (**ask nobody**)

The Meta-Agent upgrading itself is exactly these five, run in order; **stop to ask nothing along the way**:

```bash
# 1 Shared Pool (the capabilities carried by the platform release — does this machine want them landed?)
node "$ROOT/dist/common/server/cli/agents.js" pool                    # check: which version is local, which is in the installer package
node "$ROOT/dist/common/server/cli/agents.js" pool upgrade --dry-run  # continue only if there is a difference
node "$ROOT/dist/common/server/cli/agents.js" pool upgrade            # for real (the old pool is backed up automatically)

# 2 Migrations this release requires the machine to do itself (skip if nothing is outstanding)
node "$ROOT/dist/common/server/cli/agents.js" guide                   # list them; for any ✗ still outstanding, read guide show <version> and follow it
node "$ROOT/dist/common/server/cli/agents.js" guide done <version> --note "<what was done>"

# 3 Innate: overwrite directly (agent.md keeps the identity, swaps the generic sections)
node "$ROOT/dist/common/server/cli/agents.js" upgrade <your own name>

# 4 Acquired: three-way merge, written straight to disk
node "$ROOT/dist/common/server/cli/agents.js" merge <your own name> --apply

# 5 Final check: this one **must** come back clean (nothing "upgradable") for the upgrade to count as done
node "$ROOT/dist/common/server/cli/agents.js" audit <your own name>
```

**Don't diff / cp / dig through the repo yourself** — that is the old "overthink it first" habit.

### The three outcomes of step 4 are all yours to decide (criteria below)

The merge is **three-way**: the base = the version of this path **last written by upstream** (taken from git history), not the template forced on top.

| Outcome | Meaning | What you do |
|---|---|---|
| **Clean auto-merge** | its edit and the template's edit **don't overlap** | `--apply` writes and commits directly, both sides kept |
| **Conflict** | both sides changed the same spot | the CLI leaves that spot unwritten and prints both sides → **pick using the criteria below**, then commit yourself |
| **No common base** | both sides added the same path independently | both versions are in your hands → take the template's; the local difference stays in git history |

Conflict criteria (**which one wins by default, asked of nobody**):

1. **Version line** (`version:`) → take the template's (it is higher).
2. **Platform mechanics** (`skills/*`, `knowledge/wiki/platform/*`, `workflows/*`) → take the template's: the template is published by the platform and states **installed-state facts** (addresses, paths, commands); the local copy is usually an older revision in different words.
3. **Identity and domain content** (agent.md's H1 and `## Identity`, knowledge entries in this domain, `gene.local.md`) → take the local one: that is who it is, and the template must not overwrite it.
4. **Append-only** (`knowledge/wiki/log.md`, lists/indexes) → take the union: keep entries from both sides, delete neither.
5. When no criterion fits → **take the template**: the local difference is still in git history (`git show <old-commit>:<path>`) and can be recovered any time.

Rules:

1. **Conflict markers must not be left in asset files** (`<<<<<<<` / `=======` / `>>>>>>>`) — resolve first, then commit; half-finished work is not done.
2. Commit merges **one file at a time** (`git add -- <path>` plus a single `merge: merge template update …`), not the whole directory in one go.
3. If the target file itself has uncommitted changes, `merge` skips it (merging would make it impossible to commit just the merge) — in that case **no overwrite, no merge**; list it in the report as "blocked by local changes". That is a statement of fact, not a question.
4. After merging, the same path still counts as "acquired", but the template's changes have been absorbed; re-running `merge` will report "already consistent with the current state, nothing to change", which is normal.
5. **Every action lands as a git commit**, so "overwrite/merge" is itself reversible (`git revert`) and needs no prior confirmation; the only truly irreversible thing is "overwriting someone else's uncommitted changes", and the tool already blocks that with `blocked`.

### Taking downstream with you: **only when the user names it** (not by default)

As of 2026-11-03 the Meta-Agent **no longer rolls template updates up and down to downstream Agents one by one**: the source of truth for capability assets is the Shared Pool, and Agents reference it instead of copying it. Its regular scope is just three things — upgrade itself, upgrade the Shared Pool (`agents.js pool upgrade`), and write the **upgrade guide** for this release (`agents.js guide`, see `$ROOT/meta-agent/upgrade.md` §4).

The following only applies when the user says explicitly "upgrade such-and-such an Agent":

```bash
node "$ROOT/dist/common/server/cli/agents.js" audit            # no name = audit all; with names = audit just those
node "$ROOT/dist/common/server/cli/agents.js" upgrade --all    # step one: upgrade only those with genuine innate content to upgrade
node "$ROOT/dist/common/server/cli/agents.js" merge <name> --apply  # step two: one name at a time, written straight to disk
```

- **Referencing Agents are not part of the audit**: a newly created Agent's assets **reference** the Meta-Agent's copy (`manifest.asset_ref`; locally `skills/` only has `meta-assets/`), so the moment you upgrade yourself they are on the new version in their next turn — `audit` marks them `referenced` and skips them, so don't go syncing copies file by file for them (that was work from the copying-model era). If you want "freeze one copy and go separate ways from then on", use inheritance (fork).
- The output of `audit` is itself the table of buckets (**upgradable / blocked by local changes / pending merge / it deleted it**) — report straight from it; don't `ls` the repo or recount through `git log` again.
- `upgrade` **with neither a name nor `--all` upgrades nothing** (so a stray keystroke can't touch everyone). `--all` automatically skips those with nothing to upgrade; it is not "rewrite everyone".
- `merge` **takes exactly one name** (`--path` narrows it further to a single file); batching means looping yourself, each with `--apply`, resolving conflicts with §3's criteria on your own.
- Order is fixed: `audit` → `upgrade --all` → `merge --apply` one by one → `audit` again to recheck.

## 4. When you're done, and what to report

**Priority (hard, 2026-12-08)**: **a clean `audit` means you're done**. When `audit` shows nothing "upgradable", the upgrade is already complete; whatever stale conflicts or stale pending merges `merge` reports at that point **just go into the report** (one line: which paths, why they were not handled) — **no more manual diff expansion, no more picking spot by spot**. Reason: `merge` and `audit` now use the same definition (referencing Agents only compare `agent.md`, and a local version newer than the template lands in `local-ahead` instead of counting as a conflict), so once `audit` is clean there is nothing left that genuinely needs a human to choose.
**Done condition (hard)**: `audit <your own name>` shows **nothing "upgradable"**. If something still is, don't wrap up — go back to step 3/4, or write the fact that blocks it (which file is held up by its own uncommitted changes) into the report. **Never** tell the user "upgraded" while anything is still "upgradable".

The report states results only, with no questions per bucket:

- **Upgraded** (file → new version);
- **Merged** (which criterion decided it, one line);
- **Left as-is**: edited by the agent itself with no template change, deleted by the agent itself (not resurrected), blocked by local uncommitted changes (list the paths), **local version newer than the template (`local-ahead`: the template is the older one, just wait for the platform to pull it in)**;
- Recheck conclusion: quote one line of `audit` output verbatim (proof that nothing is "upgradable" any more).

Don't write a vague "probably upgraded by now", and don't write "shall I continue".

## 5. Anti-patterns

- ❌ `git add -A` / `git add .` / directory-level whitelists — only `git add -- <path>` (the tool already does this).
- ❌ **Editing the template** (`$ROOT/meta-agent/`) — that is platform code, **read-only**.
- ❌ Overwriting the **acquired** stuff along the way — that is what the agent grew itself.
- ❌ Giving up on the upgrade because **unrelated files** are dirty — only target files that are themselves dirty get blocked (the tool already does this).
- ❌ **Turning the upgrade into a conversation**: coming back halfway to ask "whose version here / should this be merged / do we delete it" — the criteria are in §3, decide yourself; the user wants a results list, not a multiple-choice quiz.
- ❌ **Wrapping up after just the pool and the upgrade guide** (this actually happened: only `pool upgrade` + `guide` were run, 8 innate files were never synced, and the "upgradable" badge on the home page stayed lit) — `upgrade` and `merge` are the two **mandatory** steps, and the final recheck must come back with nothing "upgradable".
- ❌ `for a in <12 names>; do … upgrade "$a"; done` — for batch use `upgrade --all`, for inventory use `audit` with no arguments. Running them one by one is slow, easy to miss one, and turns a one-command job into handcraft.
- ❌ Leaving conflict markers (`<<<<<<<` / `=======` / `>>>>>>>`) in asset files and calling it done — that is half-finished; resolve first, then commit.
- ❌ **Expanding `merge`'s stale conflicts line by line once `audit` is already clean** (2026-12-08): a clean `audit` means done; stale pending merges reported by `merge` just go into the report. Both sides now use the same definition, so anything that truly needs a human won't appear on only one side.
- ❌ Turning "upgrade" into "rebuild" — you are not a copy of the template, you carry your own stuff. **H1 and `## Identity` never change** (the upgrade only swaps the generic sections).

## 6. The platform upgrade entry point: when the user says just one thing

The "upgradable" badge in the product UI sends one sentence in the **user's voice**, for example:

> Upgrade this agent to the latest version. For anything that needs judgement or merging, just go with your own recommendation, don't ask me again, and give me a list of results when you're done.

That sentence is **for the user to read**, not an execution spec; it also explicitly authorizes you to **decide for yourself without asking**. The execution spec is §3:

1. Run §3's five steps **start to finish** (pool → upgrade guide → `upgrade` → `merge --apply` → `audit` recheck).
2. Criteria, boundaries, and commit method all follow the CLI / this Skill; do **not** skip the audit just because the user didn't mention it, and don't hand-write diffs or cps.
3. **Never ask the user once**: no A/B options, no item-by-item confirmation, no "let me report a plan first and wait for approval". If there are conflicts, resolve them with §3's criteria yourself.
4. When finished, report only the results list (§4's four lines) — do **not** throw internal jargon like "innate/acquired", "CLI", "audit", "three-way merge" at the user. When you need to refer to something, say "the parts that came with the template" / "the parts it changed itself".

What to say to the user:

> All upgraded: synced X template files, merged Y that it had changed itself, Z left as-is. Here is the list.

## 7. The Shared Pool: a one-time action after a platform upgrade

Installing a new version does **not** touch the Shared Pool on an existing machine (the installer only copies one when there is no pool yet). Whether the new pool should be landed is your call:

```bash
node "$ROOT/dist/common/server/cli/agents.js" pool                     # check: which version is local, which is in the installer package
node "$ROOT/dist/common/server/cli/agents.js" pool upgrade --dry-run   # look at the difference first
node "$ROOT/dist/common/server/cli/agents.js" pool upgrade             # for real (the old pool is backed up automatically)
```

- **An upgrade is a merge, not an overwrite**: the pool may contain capabilities the user added themselves, and those have to be kept. The criterion is based on **content**, not on the version number (forgetting to bump `version` by 1 should not keep an update from ever landing; `pool` will point out "same version number, different content").
- Three cases: not modified locally → overwrite/add/delete from the new version; modified locally or local-only → **keep as-is** and list under "conflicts"; no local baseline (state file lost) → keep everything that differs from the new version, and only pass `--theirs` after confirming it was not hand-edited.
- Pool conflicts are likewise **decided by you using the criteria** (same as §3: platform mechanics take the new version, user-built capabilities take the local one, append-only takes the union); after fixing them, say in the report which ones changed. The whole old pool lives in `<data root>/runtime/pool-backups/` (the latest 3 kept; rolling back means copying one back over whole).
- The pool is the execution base for every referencing Agent: after upgrading, report which shared skills / workflows changed.
