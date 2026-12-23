---
name: memory-ops
version: 1.2.0
category: meta
level: L1
description: Read and write your own long-term memory (memory/): every write starts with a decision about what to keep — important things stay in L1, low-frequency ones sink into entries, anything deletable gets deleted; the default cap is 5000/5000 characters, so when it is full prune first and write after, and raising the cap is only the last resort. Every entry must carry "why it is true" (file:line / command / commit); anything that cannot show evidence may only be marked "unverified" and must not go into L1.
inputs:
  - the content to remember (the user's "remember X" / a stable preference / a long-standing agreement / a fact that has gone stale)
  - the evidence for it: `file:line` / a command and its output / a commit hash / the user's own words (with no evidence, mark it "unverified")
  - current usage: `usage` and the `memory.hot` / `memory.index` caps from GET /api/agents/<name>/settings
outputs:
  - the net change to memory/MEMORY.md (L1, injected every turn) and memory/INDEX.md + memory/entries/<name>.md (L2, read when needed)
  - one line of accounting: how many entries added, how many deleted/changed, current usage / cap
dependencies:
  - platform memory injection implementation: common/engine/agent/memory.ts, common/engine/session/injection.ts, common/engine/settings/spec.ts
next_skills:
  - self-learn
  - experience-log
---

# Memory Ops

## 1. Purpose

Keep long-term memory **filtered** rather than a running log. Memory is injected every turn and every character costs every turn; memory that only grows is equivalent to no memory — the one entry that really matters gets pushed out by truncation.

## 2. Scope

In scope: writing, rewriting, merging, deleting and demoting L1/L2, plus checking the caps (`memory.hot` / `memory.index`).
Out of scope: knowledge entries under `knowledge/wiki/` (`llm-wiki-ops`), methodological distillation of task experience (`experience-log` / `self-learn`), `agent.md` and gene.

## 3. When to Use

- the user says "remember X", "forget X", "always do it this way from now on";
- an old entry is found to be stale, or contradicts current practice (a changed mind → **rewrite**, never keep old and new side by side);
- a stable preference or long-standing agreement shows up at the end of the turn;
- `usage` is over 80% of the cap — at that point it is not "add one more", it is "prune once first".

## 4. Inputs

- Required: the content to remember or delete, and whether it is needed "every turn" or "looked up occasionally";
- Required reading: usage and the cap before writing (command in §7 step 1). Units are characters, not tokens.

## 5. Outputs

- the changed `memory/MEMORY.md`, `memory/INDEX.md`, `memory/entries/<name>.md`;
- one line of accounting: `+N / changed M / deleted K; usage hot=x/cap, index=y/cap; no-evidence (unverified) k entries`.

## 6. Core Principles

1. **Choose what to keep before you write**: a new entry either displaces an old one, or explains why memory deserves to grow.
2. **Deleting and rewriting beat appending**. Duplicates, expired facts, and facts already fixed in code or a Skill all get deleted — content fixed into an asset that also stays in memory is a second copy of the truth.
3. **L1 holds only what is needed every turn**: one-line hard constraints, paths, commands, preferences; anything with detail, process or dates sinks into the L2 body.
4. **The L2 index is a one-line signpost**, not a summary: anything longer than one line goes into the body.
5. **Going over the cap is not solved by raising the cap**: prune first; the cap is "the room set aside for content worth keeping", not a trash can's volume.
6. **One memory = one falsifiable judgment**: write "the rule + why it is true + under what conditions it stops being true". An entry that cannot show its evidence will not be trusted next time and gets re-verified over and over — exactly the cost memory was supposed to remove (basis: `knowledge/wiki/platform/agent-memory-design.md`, Anthropic 2026-11-06).
7. **Don't record what you can read right now**: ports, paths, states that a single command can look up — recording them pays the injection cost every turn and goes stale anyway.

## 7. Process

1. **Check the books**: `curl -s "http://127.0.0.1:12077/api/agents/$(node -e 'process.stdout.write(encodeURIComponent("<agent name>"))')/settings"` → take `usage.hot` / `usage.index` and `settings["memory.hot"].value` / `["memory.index"].value`.
   → output: three numbers (used / cap / headroom).
2. **Classify**: judge each pending item as `L1` (high frequency, one line) / `L2` (low frequency or bulky) / `delete` (expired, fixed in an asset, contradicts the current state).
   → output: a three-column list, with "why it stays" written down.
3. **Make room**: if the addition would go over the cap or usage >80%, first find the 1–2 least useful entries in the same layer to delete/merge/demote.
   → output: the entries moved out and the reason (one sentence for the user; no need to write it into the file).
4. **Write**: L1 appends one entry per line; for L2 write the body into `entries/<name>.md` and append the index line `- <title> — <one sentence> — entries/<name>.md`. When rewriting, replace in place and leave no old version.
   Attach evidence after each entry, one of two forms: `— evidence <file:line|command|commit>`; when there is no evidence write `— unverified <why it is still credible>`, and **that may only go into L2**.
   → output: a diff (look at it with git diff).
5. **Re-verify**: rerun the endpoint from step 1 and confirm the usage change matches expectations and the cap is not exceeded (when it is exceeded, the injected block opens with a "the last N characters did not enter this turn" note, visible in the next turn's injection).
   → output: the final line of accounting.
6. **Commit** (only when the user asks, or this turn is already within commit scope): `git add memory/MEMORY.md memory/INDEX.md memory/entries/<name>.md`; `git add -A` is forbidden.

## 8. Decision Rules

- IF the user says "remember" and the content is a one-line judgment/preference → THEN write L1.
- IF the content is a process, a case, command details, or where a number came from → THEN write the L2 body + a one-line index.
- IF an entry on the same topic already exists → THEN rewrite that entry, don't add a new one.
- IF the old entry has been fixed into code / a Skill / the knowledge base → THEN delete it and point at the path (one line).
- IF the user says "forget" → THEN delete the corresponding line; if the whole L2 fact is stale, delete the body + the index line.
- IF an item can show no evidence at all (file:line / command / commit / the user's own words) → THEN write it into L2 as "unverified"; **it must not go into L1**. L1 holds only judgments that already stand up.
- IF the evidence is "I ran it once and saw" → THEN write it together with the command so it can be rerun next time; a conclusion without the command = unverified.
- IF `usage > 80%` → THEN prune before adding; the pruning targets are details already covered by `entries/` or a Skill.
- IF you want to raise the cap for **this Agent** only → THEN go through the settings API (`PATCH /api/agents/:name/settings`, `{"memory.hot":N}`), don't touch source; range 200–20000 characters.
- IF what you want to change is the **platform-wide default** (every Agent, including newly forked ones) → THEN that is platform code, not a memory operation: change `MEMORY_HOT_BUDGET` / `MEMORY_INDEX_BUDGET` in `common/engine/agent/memory.ts` and go through `platform-dev-release` (takes effect only after rebuild + restart), asking a human first.
- ELSE (unsure whether it should be recorded) → don't record. Memory is not a log.

## 9. Information State

- known: the cap and the usage (readable from the API, in characters);
- known: when over the cap the tail is truncated by line, with a note at the start of the injected block (`truncateAtLine` / `truncationNote` in `injection.ts`);
- known: not being truncated ≠ being valuable — all of it is injected, and the cost is paid every turn;
- known: the default cap is **5000/5000 characters** (since 0.1.120; 1600/2000 before). Layer order: session > Agent (`.agent/local.json`) > platform-wide > built-in default.

## 10. Constraints

- **Hard**: user preferences go into `memory/` only, not into `agent.md` / `knowledge/`; don't change `gene.md`; don't overwrite uncommitted changes elsewhere.
- **Hard**: don't touch anything outside `memory/`. The cap is a platform setting (`memory.hot` / `memory.index`, 200–20000 characters): for a single Agent use the settings API; the platform-wide default is a source constant, and changing it needs human approval and the release loop.
- **Soft**: L1 uses one small heading per block (dev environment / boundaries / communication …), with entries of the same kind kept together.
- **Soft**: one memory must answer two questions: which action of mine changes next turn because of it? what can I show to prove it is right when in doubt? If it fails the first, delete it; if it fails the second, demote it to L2 and mark it "unverified".

## 11. Anti-Patterns

- old and new entries about the same thing side by side (especially common after the user changes their mind) → the next turn reads two contradictory lines.
- writing a whole troubleshooting session into L1 → pushes out real rules, and gets truncated anyway.
- recording again an operation that has already become a Skill → two copies of the truth: the Skill changes and the memory does not follow.
- raising the cap so as not to delete anything → the cost is paid every turn while the problem stays (5000 is not a licence to write freely).
- taking "the cap on my machine" for "the platform-wide default" → local settings do not enter export/derive, so a new Agent still gets the built-in default.
- writing only the conclusion without the evidence ("this API returns X" without saying which file, which line) → next time it cannot be re-checked and has to be verified all over again, which is the same as not recording it.
- writing a guess as if it were established → one wrong memory costs more than no memory: it gets trusted and steers actions.

## 12. Edge Cases

- usage just went over the cap and there is no time to prune: delete the least valuable entry first, don't put it off with "later".
- the L2 body goes stale before the index does: when deleting the body, delete the index line too, otherwise the index points at a file that does not exist.
- the things the user asks to remember conflict with each other: ask on the spot which one wins, don't keep both.
- the local cap was lowered below the default: first look at who lowered it (`settings["memory.hot"].source` = `session` / `agent` / `global` / `builtin`), don't take someone else's override as the platform being broken.

## 13. Quality Criteria

- after writing, `usage` does not drop, or it grows by an amount that matches the new information (which means you chose before writing);
- one entry per topic;
- every L1 entry is "one line, actionable, used next turn";
- no index line pointing at a file that does not exist.

## 14. Collaboration

- upstream: `experience-log` / `self-learn` (they produce what is worth keeping long-term);
- downstream: any task that needs to reuse these facts;
- parallel: `llm-wiki-ops` (knowledge base entries, kept separate from memory — factual knowledge goes into the wiki, personal preferences and local agreements go into memory).

## 15. Evolution

- 2026-11-12: **1.2.0** based on the Claude memory-mechanism research (`knowledge/wiki/platform/agent-memory-design.md`), two hard rules were added: every memory must carry "why it is true", and entries without evidence are marked "unverified" and must not go into L1; what can be read right now (ports/paths/command output) is not recorded.
- 2026-11-07: **1.1.0** taken into the Shared Pool from one Agent's local Skill; the default cap went from 1600/2000 to 5000/5000 (a platform default-layer change), the "raise the cap" decision rule was split into two tiers (single Agent → settings / platform-wide default → source), and the "local cap was overridden" troubleshooting point was added.
- if the same thing keeps being remembered and then forgotten → that should be fixed into a Skill or a script, not into memory;
- if errors keep coming from memory being truncated → review whether L1 is holding content that should have sunk down.
