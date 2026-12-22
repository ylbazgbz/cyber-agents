---
name: code-index
version: 1.3.1
category: capability
description: Builds a maintainable content index inside any (large) project, in the project's own directory. The main path: the Agent first reads the project digest (brief), turns the question into 2~5 probes itself (plan) and runs them in one go, then teaches the answer into the map (teach) — any feature or UI element lands on a file and line in ≤5 tool calls.
---

# Code Index

## Scope

**Does**: map "one line of plain-language request" to "file + line + symbol" in a single tool call; the index lives in the project's own `.codeindex/` (travels with the repo, can be committed to git) and supports incremental maintenance.

**Does not**:

- cross-file semantic reasoning ("why is it designed this way", "what is the root cause of this bug") → use `diagnose` / `understanding` Skills;
- verifying whether a change is correct → use `verify` / tests;
- replace a compiler, type checker or LSP for exact jumps (it returns **candidates**, accurate to file+line, with no type resolution).

Test: if the question looks like "where is X / which files change to change X / who calls X", use it; if it looks like "why is X broken", locate first, then switch Skills.

## Input

| Kind | Content | Notes |
|---|---|---|
| Required | `--root <project root>`, or cwd is the project root | With `.git` it follows `git ls-files` (honours `.gitignore` automatically); without git it walks by built-in rules |
| Required | One line of request (Chinese/English/mixed) | The more human it sounds the better, `find "how does a finished background job call back into the session"` |
| Optional | `--in PATH` / `--limit N` / `--json` / `--no-map` | Narrow the scope, machine-readable output, skip the semantic map for attribution |
| Optional (plan) | repeated `--p <kind>:<value>` / `--q "<original question>"` / `--ctx N` / `--file plan.json` | probe list, used for scoring penalties and map matching, context lines around hits, JSON batch |
| Derived | language, routes, i18n copy table | Inferred automatically from file extensions, paths and locale files; no configuration needed |

**Index coverage**: 30+ language extensions (ts/tsx/js/mjs/py/go/rs/java/kt/swift/cs/rb/php/vue/astro/md…); binaries and directories like `node_modules/dist/.git` are skipped.

## One-time setup (Process 0)

> **Path convention**: `<pool-root>` below = the platform Shared Pool root (the absolute path given by the "meta-asset reference → location" line in your injection, usually
> `<data-root>/shared-pool`). Pool Skills have **no copy in the workspace**, so always use `<pool-root>/skills/<name>/scripts/…`;
> writing `node skills/<name>/scripts/…` resolves relative to the workspace and always ends in `MODULE_NOT_FOUND` (observed 2026-11-12).

```bash
node <pool-root>/skills/code-index/scripts/code-index.mjs init --root <project root>     # idempotent; ~1.7s for 702 files
```

`init` does two things at once: builds the index, and writes the rule "check the index first + teach when it misses" into the repo's `AGENTS.md` (also into `CLAUDE.md` / `.github/copilot-instructions.md` when present). The marker block can be refreshed repeatedly; `--no-hook` turns it off and `hook --check` verifies it. **This step decides whether the Agent knows the index exists**: if it isn't written into the project, only Agents that have read this Skill will use it.

Outputs:

```
<project>/.codeindex/
  files.json  post.json  graph.json   # machine part, rebuildable at any time (ignored by .gitignore by default)
  map.md        # human/AI-curated "request → file", **commit it**
  aliases.json  # project slang → English identifiers, **commit it**
```

`.codeindex/.gitignore` is generated: it lets in only `map.md` / `aliases.json`; everything else stays out of git (so each commit doesn't churn megabytes of binary).

## The loop: faster the more you use it (core)

All three together are what "faster the more you use it" means; drop one and it degrades into a one-off grep substitute:

| Stage | Who | How it is guaranteed |
|---|---|---|
| Use | Agent | The first move of a lookup is `brief` → `plan` (its own probes); on a hit, stop and read those lines instead of grepping the whole repo first |
| Fresh | machine | Automatic incremental sync before `brief`/`plan`/`find`/`explain`/`impact` (mtime+size comparison), **no manual `sync`**; deleted files are dropped automatically too |
| Accurate | Agent, one line | Miss or wrong answer → `teach "<how you asked>" <file>[:line] "note"`: writes into `map.md` and **re-ranks on the spot**; the same question goes straight to the top next time |

Two keys to `teach`:

- The key is **how you would ask** ("that settings popover that pops up on click"), not a description of the file; teaching the same phrase again means "changed my mind" and overwrites the old row;
- Only `.codeindex/map.md` and `aliases.json` need to go into git — they are the only part that "gets sharper every time you use it"; the machine part is rebuildable at any time.

**What really does get faster**: hit rate and step count. Measured on the platform repo with 21 real questions: cold start 20/21 in the top three, teach 1 line → 21/21 (reproducible with `regress.mjs --learn`); on the same questions with `plan`, #1 hits went from 4/10 to 8/10. What you save is model round trips (≈8s each) and the file-reading step (`--ctx`), not the 0.2s query.

**What does not get faster**: the latency of a single `plan`/`find` (~150–300ms, including process start, essentially constant). It scales linearly with repo size, not with how often you use it; expecting it to get "faster with use" down to milliseconds is the wrong direction.

## Main path: the Agent decides how to search (brief → plan → teach)

Pure lexical retrieval has a hard ceiling: the question says "package and export", the code calls it `exportAgent`, zero overlap on the surface, so `find` can only offer a pile of weak candidates.
What is missing is not a word list but **translation**: only the model knows "package and export" = `export` + `zip` + `transfer`.
That is why the main path hands translation to the Agent and retrieval to the index — which is also what sets this Skill apart from grep.

| Step | Who | Command | Cost |
|---|---|---|---|
| 1 | Agent reads the digest | `brief --q "<question>"` | 0.1s · 2~4KB |
| 2 | Agent writes 2~5 probes; one command runs them in parallel | `plan --q "<question>" --p sym:… --p path:… --p word:… --ctx 3` | 0.1~0.3s |
| 3 | read the hit line/context, teach one line once confirmed | `teach "<how you asked>" <file>:<line> "note"` | 0.05s |

**Budget: ≤5 tool calls per lookup** (1 brief + ≤3 plan + 1 read). If the 3rd plan still misses, narrow with `brief --in <dir>` or **switch probe kind**; don't add more probes of the same kind and hope.

### Probes: break the question into "clues the index can find"

| kind | When to use | Example | Weight |
|---|---|---|---|
| `pin` | You already know roughly which file (cheapest step) | `pin:common/server/restart.ts:88` | 6 |
| `sym` | You can guess the function/class/method name | `sym:retitleAgent` | 3 |
| `ident` | You remember an exact literal (punctuation is fine, matches on word boundaries) | `ident:session-search` | 2 |
| `regex` | You remember the naming pattern but not the full name | `regex:(notify|resume)\w*Session` | 1.8 |
| `path` | You only know the module/directory | `path:engine/job` | 1.5 |
| `word` | Plain words / Chinese (i18n copy reverse lookup applies automatically) | `word:background job finished callback session` | 1.2 |
| `route` | Asking about an API/endpoint | `route:sessions` | 2.2 |
| `map` | Added automatically: the question hit a confirmed answer in `map.md` | — | 3.5 |

Merge rules: normalize within each probe → sum by weight → multiply by **probe coverage** (several probes pointing at the same file > one probe's top score); tests/docs/config are down-weighted according to the question type.
One `plan` equals 5 greps run in parallel, but costs a single round trip.

### Choosing probes (the Agent's decision steps)

1. The question contains an English identifier/camelCase → go straight to `sym` + `ident` (most precise); for Chinese slang first think what it is called in the code ("hand out work" → `dispatch`/`peer`/`delegate`).
2. UI element → use the on-screen words for `word` (i18n turns them into a key and English copy), then add an `ident` probe guessing the class name (`session-search`).
3. You know the module but not the file → `path:<dir>` + `word:<feature word>`, cross the two.
4. Asking about an API → `route:<path fragment>`, or `path:server/routes`.
5. You already got a filename from `ls`/`rg` → `pin:<file>:<line>` to pin the line; stop guessing.
6. First step and no idea where to start → `brief --q` to see "map hits" and "directory clusters" and get structural clues first.

### What the output looks like

```
$ node <pool-root>/skills/code-index/scripts/code-index.mjs plan --q "where is the inherited agent's name changed" \
    --p sym:retitle --p ident:retitleAgentMarkdown --p path:engine/agent --p word:name rename --ctx 2
q: where is the inherited agent's name changed   5 probes · 706 files · 143ms
probes: sym「retitle」→1 file(s) · ident「retitleAgentMarkdown」→5 file(s) · path「engine/agent」→250 file(s) · word「name rename」→201 file(s)
1. common/engine/agent/repository.ts:503  retitleAgentMarkdown  [12.79]  sym:sym~ ident:def word:word
      502:  */
   >  503: export function retitleAgentMarkdown(content: string, name: string): string {
      504:   const sourceTitle = /^# (.+)$/m.exec(content)?.[1]?.trim();
```

- Each hit shows which probes hit it (`sym:sym~` = symbol prefix hit, `ident:def` = literal on a definition line);
- `--ctx N` prints N lines above and below the hit directly, saving one file read;
- The probes line gives the hit file count for each probe, to tell "which probe did nothing".

### Batch/script form

`plan` also accepts JSON (`--file plan.json` or `--file -` from stdin), handy for writing a batch of questions at once:

```json
{ "q": "which files get overwritten on upgrade", "ctx": 2, "limit": 8,
  "probes": [{"kind":"sym","v":"isUpstreamCommit"},{"kind":"word","v":"upgrade overwrite keep"},{"kind":"path","v":"engine/agent","w":1}] }
```

## Fallback path: `find` (no model / scripts / CI)

This is the single-command path when **no Agent is involved**: query straight from plain words; the hit rate is lower than plan (measurements in "Evaluation"), but it makes no decisions and scripts easily.

## Daily loop (Process 1)

**Step 1 · Ask once**

```bash
node <pool-root>/skills/code-index/scripts/code-index.mjs find "session search box" --root <project root>
```

Prints `file:line [score] symbol` + the raw hit line + next-step suggestions (`explain` / `impact`). 6 results by default; stop on a hit.

**Step 2 · Read the hit line; if it's wrong, narrow**

```bash
find "job log" --in common/engine/job     # rough scope already known
find "restart" --limit 10 --json          # machine-readable, sort it yourself
```

**Step 3 · Teach it (when it misses or the answer is wrong, add just one line)**

```bash
node <pool-root>/skills/code-index/scripts/code-index.mjs teach "how does a finished background job call back into the session" common/engine/job/waiter.ts "poll process exit→build notification→callback"
node <pool-root>/skills/code-index/scripts/code-index.mjs teach "session search box" common/ui/src/app.tsx:1355 "sidebar search box"   # with :line it pins to that exact line
node <pool-root>/skills/code-index/scripts/code-index.mjs alias-add "hand out work" "dispatch,peer,delegate,task"    # only needed for domain slang (a word the code doesn't use at all)
```

The key of `teach` is **how you would ask**, not a description of the file; teaching the same phrase again means "changed my mind", and it overwrites the old row instead of stacking two; it re-ranks on the spot and says so plainly when the result is poor. A map hit jumps straight to the top (+45 points), so 3~5 rows lock in the things you ask about most. `map-add` still exists (writes without re-ranking, for batch backfilling in scripts).

**Step 4 · Re-check**

```bash
node <pool-root>/skills/code-index/scripts/regress.mjs --cases <pool-root>/skills/code-index/cases/<project>.json --top 3   # current hit rate
node <pool-root>/skills/code-index/scripts/regress.mjs --learn                             # verifies the "teach one line, get accurate" loop
```

## Other commands (on demand, not part of the flow)

| Command | Purpose |
|---|---|
| `brief [--q "question"] [--in DIR] [--depth 2]` | **main path step 1**: project digest (directory clusters/high-frequency identifiers/routes/confirmed map answers), 2~4KB, 0.1s |
| `plan --q … --p <kind>:<value> … [--ctx N] [--file plan.json]` | **main path step 2**: run several probes at once and merge the ranking (also `--file -` for JSON from stdin) |
| `explain <symbol\|file>` | Definition location + who references it + what it references + recent git commits |
| `impact <file\|symbol>` | Which files changing this affects, grouped by hop count, listing which tests to run first |
| `routes [substring]` | Route/endpoint table (method + path + definition site); query it directly for "where is the API" |
| `probe <file> [line]` | Show the tokens and weights a chunk actually indexed — use it when hits look wrong, to tell extraction from ranking |
| `teach "<how you asked>" <file>[:line] ["note"]` | **Teach one line**: writes `map.md` and re-ranks immediately (the "gets sharper with use" entry point; equals `map-add` + verification) |
| `hook [--file F] [--check]` | Writes the "check the index first" rule into `AGENTS.md`/`CLAUDE.md` (idempotent, only edits the marker block); `--check` for CI |
| `stats` | `doctor` + usage stats: what was asked, which repeats still miss, which lines to teach |
| `doctor` | Size/storage/freshness/files without symbols/language distribution checkup |
| `check` | Same as `doctor`, but exits 1 when the index is stale (for CI or git hooks) |
| `sync` / `build [--full]` | Manual incremental/full rebuild (`find` syncs incrementally before it runs) |

## Output

`plan`'s human-readable output: `q: … 5 probes · 706 files · 143ms` + per-probe hit stats → each hit as `file:line symbol [score] probe evidence` → the hit line (a context block with `--ctx`) → `next:` suggestion (teach a line / add which probe).

`find`'s human-readable output, a fixed three-line structure:

```
q: where are scheduled tasks created   702 files / 5958 chunks · 158ms
1. common/ui/src/views/schedules.tsx:14  [152.2]  path~schedule path~schedules sym~schedule
   101: * Per-Agent scheduled tasks. The page owns its data (like `Overview`) …
next: read the hit line above → for global relations use explain <file> / impact <file>
```

- Leading `file:line` — the jump target; only look at `[score]` when the ranking looks suspicious (it is only meaningful between files);
- `why` — what kind of evidence produced the score (`path~` path / `sym=` symbol / `route` route / `map「」` map); when a hit is wrong this tells you whether you lack words or a map row;
- `--json` outputs `{ query, files, chunks, ms, top: [{ p, at, sym, score, why, lines }] }` for scripts/other Agents.

Exit codes: `0` candidates / `2` no candidates / `3` no index / `64` usage error.

## Examples

**Example 1 · One-shot hit (colloquial question)**

```
$ node <pool-root>/skills/code-index/scripts/code-index.mjs find "where are scheduled tasks created"
1. common/ui/src/views/schedules.tsx:14  [152.2]  path~schedule sym~schedule
2. common/engine/schedule/scheduler.ts:7 [149.5]  path~schedule path~scheduler sym~schedule
```

Both layers come back together: UI page first, engine second; one glance tells you which layer to touch.

**Example 2 · Miss → teach one line → pin to the line**

```
$ node <pool-root>/skills/code-index/scripts/code-index.mjs find "session search box"          # cold start: only #3, and the line is wrong
3. common/ui/src/app.tsx:74  [38.4]  sym~session
$ node <pool-root>/skills/code-index/scripts/code-index.mjs teach "session search box" common/ui/src/app.tsx:1355 "sidebar search box"
Recorded a map row: session search box → common/ui/src/app.tsx:1355
Re-ranked: #1 common/ui/src/app.tsx:1355 · 96ms — the same question hits directly next time
$ node <pool-root>/skills/code-index/scripts/code-index.mjs find "session search box"
1. common/ui/src/app.tsx:1355  [83.4]  map「session search box」
   1355: <div className="session-search">
```

`teach` accepts `path:line`: once pinned it always returns that line, no more scrolling through a 3000-line component; if the re-rank is poor it says so (add `alias-add` or rephrase), never letting you think the teach worked.

**Example 3 · The question is about impact, not location**

```
$ node <pool-root>/skills/code-index/scripts/code-index.mjs impact common/server/restart.ts
start: common/server/restart.ts
affects 1 hop (4) · tests 1: common/server/http.ts common/server/main.ts ...
run first: common/tests/restart.test.ts ...
```

## Decision rules

**IF this is the first time on this project** → `brief --q "<question>"`: look at directory clusters, high-frequency identifiers, and whether the map already has an answer (0.1s, one command).

**IF the question has translatable clues** (English concepts, module names, UI copy, API paths) → one `plan` with 2~5 probes, `--ctx 3` to pull the context along; on a hit stop at that line and add no more calls.

**IF it hit and the line content matches** → read the file and get to work, and `teach` a line along the way (costs 1 call, buys a 1-step hit next time).

**ELSE IF the hit is in the right kind of directory but imprecise** (e.g. `router.ts` vs `app.ts`) → look again with `--in <dir>`; don't rush to change the words.

**ELSE IF nothing is even close** → check in this order, and don't retry the same word:

1. `doctor`: is the index stale / can the file not yield symbols (the `no symbols` list) → `sync` if stale;
2. `probe <file> <line>`: the target line has content but search cannot find it → extraction/tokenization problem (a bug, write it down);
3. `alias-add`: it hits, but clearly "a synonym was not translated" (slang like hand-out-work / rename / assemble);
4. `map-add`: the words and evidence are all there, but ranking pushed the answer down (**this is the most common case — one map row fixes it immediately**).

**ELSE** → fall back to `rg` (`rg -l "keyword" | head`), then `map-add` so the next time costs 1 call again.

**IF the question is "who uses this line / what breaks if I change it"** → don't use `find`; go straight to `explain` / `impact`.

## Rules

**Hard**

- Keep the index **inside the project directory**, `<project>/.codeindex/`; don't write to the user's home directory or `/tmp` (otherwise it is lost when you change machines or Agents).
- Depend only on the Node standard library (optional `git`/`rg`); no npm packages, no external services, no vector store.
- Do not commit the machine index to git; `map.md` / `aliases.json` must be committed.
- Answers added with `map-add` must be files **a human has confirmed** (don't record mappings you haven't verified, or the map pollutes the ranking).
- A single `find` uses one tool call; don't `find` and then `grep` for the same thing.

**Soft**

- Phrase questions the way you really talk ("where is XX", "I need to change XX"); don't pile up keywords — Chinese bigrams + the dictionary + copy reverse lookup are built for colloquial speech.
- In a Chinese project, first check whether i18n locale files exist: if so, the chain "Chinese question → key → component that uses the key" works automatically, and UI questions hit noticeably better.
- When the first index build of a big repo (>5000 files) is slow, partition it with `--root <subdir>`, or add `.codeignore`.

## Evaluation

`scripts/regress.mjs` turns "how a human would ask" into a hit rate; the criterion is **a hit within the top 3** (= "found within 3 steps"):

```bash
node <pool-root>/skills/code-index/scripts/regress.mjs --cases <pool-root>/skills/code-index/cases/cyber-agents.json --top 3          # with the semantic map
node <pool-root>/skills/code-index/scripts/regress.mjs --cases <pool-root>/skills/code-index/cases/cyber-agents.json --top 3 --no-map # cold start (for attribution)
```

Measured on Cyber Agents (706 files / 6699 chunks), **the same 10 questions**, map turned off (cold start) in both cases:

```bash
node <pool-root>/skills/code-index/scripts/regress.mjs --cases <pool-root>/skills/code-index/cases/plan-cyber-agents.json --top 3 --no-map  # main path (Agent writes probes)
node <pool-root>/skills/code-index/scripts/regress.mjs --cases <pool-root>/skills/code-index/cases/cyber-agents.json --top 3 --no-map        # fallback path (pure lexical)
```

| Scenario | #1 | top 3 | top 5 |
|---|---|---|---|
| **plan** (10 questions + probes written by the Agent, cold start) | 8/10 | **10/10** | 10/10 |
| find (same 10 questions, cold start) | 4/10 | 8/10 | 8/10 |
| find (21 real questions, cold start) | 11/21 | 20/21 | 21/21 |
| find (21 questions, 6 map rows taught) | 15/21 | 21/21 | 21/21 |
| find (9 multi-language fixtures: Java/C#/Kotlin/Go/C/Python, cold start) | 4/9 | 9/9 | 9/9 |

**Conclusion**: handing the "plain words → code words" step to the model moves top-3 hits from 8/10 to 10/10 and #1 hits from 4/10 to 8/10;
what it saves is **round trips** (one plan replaces 5 greps, and `--ctx` folds the file read in too), not the 0.2s of a single query.

Timing: one `plan` takes 0.15~0.3s (3~5 probes + process start); `brief` about 0.1s; a full index build 1.7s, incremental sync recomputes only changed files by mtime+size.

**Pass line**: common questions (the 20~30 things the team asks over and over) hit within the top 3; if they don't, the map has not been taught enough — don't keep tuning scores.

Multi-language method-level cases (`cases/multilang.json`, one small fixture each in Java/C#/Kotlin/Go/C/Python):

```bash
node <pool-root>/skills/code-index/scripts/code-index.mjs init --root <pool-root>/skills/code-index/cases/fixture-multilang   # first time
node <pool-root>/skills/code-index/scripts/regress.mjs --cases <pool-root>/skills/code-index/cases/multilang.json --top 3 --no-map
```

`cases/fixture-multilang/` is only a test fixture and **does not ship with templates/release packages** (it is test data output, not capability): build a small fixture yourself before running this case, or take it from the Skill source.

Measured 9/9 in the top 3, with the hit symbol being a **method name** (`CheckStock` / `refund_order`), not a file header.

## Loop acceptance (sharper-with-use must be verifiable)

```bash
node <pool-root>/skills/code-index/scripts/regress.mjs --learn            # cold start (no map) → auto-teach the failing cases → rerun
# output: taught N lines, cold start x/n top3 → after teaching y/n top3; the map is restored when it finishes (no pollution)
```

Criterion: `y = n` (every failing case pulled back into the top 3) means the loop is closed; if a case is still outside the top 3 after `teach`, the question's wording is too far from the code's words — add `alias-add` or rephrase the question, don't keep teaching.

## Generality

No assumptions about language, project layout, or git. The only hard dependency is a filesystem + Node ≥18 (GBK/Big5 decoding uses `TextDecoder`; official Node builds ship full ICU).

| Dimension | Support | How / evidence |
|---|---|---|
| Languages | 30+ extensions; **method-level** symbols for TS/JS (`function`/arrow), Python (`def`), Go (including `func (r *T) M` receivers), Rust (`fn`/`impl`), Java/C#/Scala (modifier+return type+method, including C# `[Attr]` and single-line method bodies), Kotlin (`fun`/`constructor`), C/C++ (definition-style functions), Ruby/PHP/Swift/Elixir | `DEF_RE` + `LANGSYM_RES`; `explain <file>` verifies directly whether a symbol was extracted |
| Encoding | UTF-8 first; invalid bytes fall back to GB18030 / Big5 / latin1 | Chinese comments in legacy GBK projects are still searchable (measured: even Chinese that exists only in GBK comments hits) |
| Version control | With `.git` it uses `git ls-files` (honours `.gitignore` automatically); without git it uses the built-in walk + blacklist | Run on a 19-file no-git project, an 800-file repo and an 8500-file repo |
| Scale | 8500 files / 59300 chunks: index build 17s, `find` 0.2~0.4s, 46MB index; cap 60000 files | Per-file cap 1.5MB; big files are chunked at 250 lines, leaving no gaps |
| Question language | Chinese/English/mixed; Chinese relies on bigrams + the built-in slang table + **project i18n copy reverse lookup** (projects with locale files get "Chinese → English" for free) | Without i18n, slang can only be taught with `alias-add` |
| Directory layout | Single repo, monorepo, partitioned subdirectories (`--root <subdir>`), narrowing with `--in` | Platform repo = monorepo (common/ui/server/engine, four layers), measured |
| Non-code content | Markdown sectioned by heading, JSON/YAML/TOML config, SQL/Proto/GraphQL/Terraform | Doc chunks are down-weighted by default (not when the question says doc/readme), so docs don't outrank code |
| Probes across languages | `sym`/`ident`/`regex`/`path`/`route`/`word` all work by the same logic; the language only affects symbol extraction | Multi-language fixtures measured: `sym:CheckStock`→C# method line, `sym:total`→C function, `word:refund`→Go `RefundOrder` |

**What does not generalise and needs a human fallback** (spelling it out beats hiding it):

- **Semantics**: no vector embeddings, no model calls. When the question's words and the code share nothing ("streaming output" vs `streaming`) only bigrams and the alias table are left, and cold start will miss. That is the price of "zero dependencies + local + 0.2s".
- **Heavy dialects**: C++ template metaprogramming, macro-generated code, complex OCaml/Haskell declarations only reach file level; dynamically assembled imports/routes are not followed.
- **Huge monoliths**: >60k files get truncated; single files >1.5MB are skipped — partition with `--root`.
- **Custom output directories**: only common names like `node_modules/dist/build/target/vendor` are skipped; add `.codeignore` for project-specific directories.
- **Ranking preference**: favours answers whose path/file name resembles the question; if your team's convention is modules with unrelated names, you must `map-add` once.

## Meta-Skill usage (porting this to non-code assets)

This method is not tied to code: the index only understands "file + chunk + token + symbol", so `--root` can point at any directory (doc library, config repo, log archive, Knowledge base).
Changing domain only changes the probe words: docs → `word` with heading words, `ident` with filename fragments; config → `path` + `ident` (key names); logs → `ident` (error codes) + `word` (symptom descriptions).
The three steps don't change: `brief` to see the structure → `plan` with words you translated yourself → `teach` to write the answer back into the map. **The essence of "faster the more you use it" is this map growing, not the retrieval algorithm changing** —
so before reusing this in any domain, ask yourself two questions: ① can the answer land on "file:line"? ② are you willing to commit confirmed answers back to the repo? If both are yes, copy these three steps.

## Collaboration

| Scenario | Use |
|---|---|
| First-time locating of "where is this feature" | **this Skill** (machine index + semantic map) |
| Finding **resources** like files/models/logs (not code) | `smart-locate` |
| It hit, but you must judge "is this really the place to change" | `entity-evidence` / read the code |
| Explaining a call chain / impact across files | this Skill's `explain` / `impact`, then hand over to `diagnose` |
| Recording "why is this feature implemented this way" | `knowledge/wiki` (the index records locations, not reasons) |

## Failures and known limits

- **The ceiling of pure lexical retrieval**: when Chinese slang ("hand out work", "assemble", "rename") is not in the word list, cold start misses; patch it with `alias-add` / `map-add`; don't expect it to "understand".
- **Ranking is heuristic**: evidence of the same kind (symbol/path/route/copy) is scored together, so occasionally "the answer is #4"; a `map-add` row is cheaper than tuning parameters.
- **No type resolution**: same-named symbols, dynamic imports and reflection-built paths are not followed; `impact` is only "text-level reverse dependency".
- **A broken index does not hurt the repo**: delete `.codeindex/*.json` and rerun `init`; don't delete `map.md`.
- Index files are JSON and can reach tens of MB on big repos — the price of "zero dependencies, rebuildable"; if that bothers you, index in partitions.

## Changelog

- 1.3.0 — **main path becomes "the Agent decides how to search"**: added `brief` (project digest + confirmed map answers + high-frequency identifiers, 2~4KB) and `plan` (the Agent writes 2~5 probes itself; one command runs them in parallel and merges the ranking by weight and probe coverage; `--ctx` brings the context along; supports `--file plan.json` / stdin). The lookup budget is now explicitly ≤5 tool calls. Fixed two real bugs along the way: `find` threw `TypeError` outright since 1.2.x because of a `terms` type mismatch (every `find` failed); the `ident` probe did not match on word boundaries (`JobWaiter` hit `JobWaiterOptions`). Symbol extraction now covers TS/JS **class methods** (`async forkFromRoot(...)` was missed entirely before and only landed on the class line). Acceptance: 10 real questions, cold start, top 3 went 8/10 → 10/10.
- 1.0.0 — first version: four kinds of evidence (symbol/path/body/i18n copy) scored + inverted index + semantic map + incremental sync + regression script; supports 30+ languages and any project root.
- 1.2.1 — map-hit priority fix: taught files stay candidates even with zero lexical hits (previously `teach` had no effect when the question and the code shared no words); sorting changed to "taught files always first, scores only compared within the same kind"; `teach` refuses to write a path that is not in the index (exit code 2).
- 1.2.0 — closed the loop ("Agent knows + auto-fresh + one line makes it accurate"): added `teach` (writes the map and re-ranks on the spot), `hook` (writes the rule into `AGENTS.md`/`CLAUDE.md`, run automatically by `init`), `stats` (usage stats + which lines to teach); `usage.jsonl` records every query (not committed, auto-truncated above 512KB); map key matching now normalizes (strips spaces/case, so long Chinese questions no longer miss); `regress.mjs --learn` verifies cold start→teach→recheck in one command; a map hit no longer prompts for teach again.
- 1.1.0 — generality fixes: method-level symbol extraction for Java/C#/Scala/Kotlin methods, Go receivers and C/C++ functions (these projects previously only landed on the class line); non-UTF-8 source falls back to GBK/Big5 automatically; same-line candidates are named by "method > type > declaration"; `pickChunkSymbol` prefers the chunk name; `regress.mjs` supports a relative `_root`; added the multi-language fixture cases `cases/multilang.json`.
- 1.3.1 — command examples and the `--cases/--root` fixture paths now all use pool-root absolute paths (`<pool-root>/skills/code-index/…`). The earlier `node scripts/x.mjs` and `--cases cases/x.json` resolve relative to the workspace, and pool Skills have no local copy → they fail outright (both forms failed once each, observed 2026-11-12).
