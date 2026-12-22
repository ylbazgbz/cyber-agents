---
name: llm-wiki-ops
version: 2.1.0
category: meta
description: Manage an Agent's own knowledge base (knowledge/): look things up, add entries, curate, detect conflicts, mark entries stale. Covers the two coexisting conventions (structured yaml and prose md), how the index records things, the fixed lookup order (index → matching page → the source lines the page points at), and what belongs in Memory rather than Knowledge. Use this Skill when the user says "add this to the knowledge base", "where is that document from before", "these two sources contradict each other", or "tidy up the knowledge base".
inputs:
  - The question to look up / the material to file (its original source must be citable: a URL, a file, a command output)
  - The target Agent workspace (default = yourself)
outputs:
  - A wiki document with its source and date (filed by topic), or an explicit "not filed" decision
  - One index line + one changelog line
dependencies:
  - knowledge/wiki/ (conclusions), knowledge/raw/ (originals and provenance)
  - knowledge/wiki/wiki_index.md (index), knowledge/wiki/log.md (ledger)
next_skills:
  - self-learn
  - self-audit
---

# Knowledge Ops (look up, file, curate, judge in knowledge/)

## 0. Three Sentences

- **The index is only a pointer, and it must say "read me when you ask <what>"** — an index line without a trigger condition is an index nobody uses.
- **A page must say why it is true** (`file:line` / URL / command), and link at least 3 related pages — otherwise it is an island.
- **The lookup order is fixed**: index → matching page → the source lines the page points at; grepping the whole repo with `rg` is the fallback, not the first choice.

## 1. First Know What the Platform Reads

An Agent's knowledge base lives under `knowledge/`, and **two conventions coexist — the platform reads both**:

```text
knowledge/wiki/<uuid>.yaml   structured entries the platform itself writes (id / title / statement / evidence)
knowledge/**/*.md            documents the Meta-Agent's Skills teach Agents to write (prose filed by topic, no frontmatter)
```

When a prose document has no `id` / `title`, the platform projects it into a knowledge entry by "H1 → title, first paragraph → statement, relative path → id" and marks it `kind: "doc"`.
**What this means**: the directory structure is your index and the H1 is the entry title — get those two wrong and the knowledge effectively does not exist.

## 2. Lookup (fixed order: index → matching page → the `file:line` in the page, and only then a whole-repo grep)

```sh
cd "$AG"
grep -n "<keyword>" knowledge/wiki/wiki_index.md          # 1. index: does this entry exist, which page should I read
grep -rln "<keyword>" knowledge/wiki | head              # 2. only when the index misses, search by file
sed -n '1,60p' <matched file>                            # 3. read the conclusion in the page + the file:line it gives
sed -n '<start-line>,<end-line>p' <source file the page points at>   # 4. reaching that source line is what counts as found (don't rg the whole repo on a guess)
grep -rn "<same fact>" knowledge/raw | head              # 5. only when in doubt, go back to raw for the original wording
```

**Why this fixed order**: the index does not say "when to read it" and the page gives no `file:line`, so every lookup ends up grepping the whole repo with `rg` directly — the knowledge page might as well not exist. A map you can walk is exactly those two pieces: "index carries the trigger condition + page points at the source line".

**Criterion**: knowledge that lives only in the body and not in the index cannot be found. A conclusion you look up must be traceable through steps 3 and 4 down to the source/original, otherwise mark it "unsourced".

**Budget**: locating one question takes ≤5 tool calls (1 index + ≤3 page/line reads + 1 extra check); past that, change the keyword or the word root — don't add more of the same grep and hope for luck.

## 3. Filing (three steps; skip one and it is not filed)

1. **The original goes into `knowledge/raw/`**: paste the original text when you can; when you cannot, write the source clearly (URL + fetch time + which command you used).
2. **The conclusion goes into `knowledge/wiki/<topic>/`**: one document answers one question; open with the conclusion, then the basis and its limits; put the **source and date** at the end. The body must contain at least one `file:line` (or a URL + date / a rerunnable command), otherwise it is a note and not knowledge; the end of the page must have `## Related` with at least 3 entries — each written as "when you need to do X → go to that page", not a dry list of links.
3. **Add one line each to the index and the ledger**:

```sh
# wiki_index.md: - when you ask "<what>" → <one-line conclusion (with date)> → [title](path)
# log.md:        <date> <action: added/revised/deprecated> <title> <why>
```

## 4. Judgment (three real branches)

```text
Facts, preferences, agreements that concern the user          → write memory/, not knowledge (knowledge is reusable across tasks)
Technical facts or platform behavior reusable by other tasks → knowledge/wiki
A one-off process record whose conclusion is not settled yet  → knowledge/raw or experience/, don't force it into knowledge
```

**Conflict handling**: when two sources contradict each other, silent overwriting is not allowed —
- both are credible but worded differently (different versions or environments) → keep both, each with its scope of applicability;
- one is clearly stale → mark the old entry `status: stale`, say which entry supersedes it, and keep the original for traceability;
- you cannot tell → mark `unresolved`, keep both pieces of evidence, don't guess.

## 5. Curating (periodically, not often)

```sh
ls knowledge/wiki/*/ | head -30       # is the topic split too fine (one document per directory = too fine)
grep -L "出处\|来源\|http" knowledge/wiki/*/*.md | head   # entries with no source written down
```

- Three or more documents scattered around the same topic → merge them into one, and record in `log.md` where the old ones went.
- A conclusion was refuted → mark it `stale` or just correct it; don't leave two contradictory bodies of text.
- Merging and rewriting are asset changes: go through the learn side of `self-maintain`; do not turn them into a big drive-by rewrite.

## 6. Acceptance

- Spot-check any entry: you can find it from `wiki_index.md` (by "read me when you ask <what>"), and from the source at its end you can get back to the original in `raw/` or to the source line.
- The new entry has a line in `log.md`, and its date and content are from this round.
- No user preferences were written into `knowledge/` (those belong in `memory/`).

## 7. Known Traps

- Writing the index as "title + one sentence" without "read me when you ask <what>" → lookups never check the index first and go straight to a whole-repo grep.
- A page that gives no `file:line` → the conclusion cannot be re-checked, and next time the source has to be searched all over again.
- Several writers writing the same page (several Agents sharing one directory) → they overwrite each other with no warning; one page gets one writer — quote the original instead of rewriting someone else's page.
- Writing only the conclusion and no source → nobody dares use it next time, so it might as well not exist.
- Using `wiki_index.md` as body text → once the index bloats nobody reads it; keep the index to one line per entry.
- Taking `raw/` as the conclusion → raw is evidence, not a conclusion; unresolved raw material misleads later tasks.

## 8. Evolution

- 2026-11-12: **2.1.0** based on the Claude wiki measurements (cross-document merge questions 87% vs 73%, saving about 20k tokens per question; `knowledge/wiki/platform/agent-memory-design.md`), three hard requirements were set: every index line says "read me when you ask <what>", the body must carry a `file:line`, and the page tail must have 3 cross-links; §2 fixes the lookup order at "index → matching page → source line", demotes whole-repo grep to a fallback, and sets a budget of ≤5 tool calls to locate something.
- 2026-11-07: **2.0.0** merged the two coexisting conventions (structured yaml and prose md) and the three filing steps.
