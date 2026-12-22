---
name: search
version: 2.5.2
category: capability
description: Search external material or existing knowledge to fill in the information the current Goal / Plan needs, and verify the sources.
---

# Search

Use when the current task really needs outside information, or when local knowledge is not enough.

## Process

1. Check the Meta-Agent's `memory/` and `knowledge/wiki/` first.
2. Go online only when local material is insufficient, stale, or contradictory.
3. Prefer official / first-hand sources for key conclusions, and cross-check them.
4. Record the source, the time, and the confidence.
5. Valuable knowledge goes into `knowledge/raw/` → `knowledge/wiki/`.

## Executor: `webcli` (built into the platform — check it is in place first)

Search is no longer a job for an external global CLI like opencli: the platform ships `common/webcli/` (zero dependencies, it travels with the package).
**Confirm it is in place first**, then talk about calling it:

```bash
# platform root = the level that contains common/webcli/ (the source tree or the install directory)
cd /path/to/cyber-agents && node common/webcli/cli.mjs doctor
cd /path/to/cyber-agents && node common/webcli/cli.mjs sites    # exiting within 1 second = usable
```

Two equivalent entry points:

- **MCP tool `web_search`** (`query` / `site` / `limit` / `human`): injected into every Agent by `common/engine/runtime/pi-mcp-config.ts` from platform `0.1.121` on; `web_read` and `web_sites` need `tool_search` to load them first.
- **Command line**: `node common/webcli/cli.mjs search "keyword" --site bing --limit 5`; also `read <url> --chars 4000`, `read --current` (read the current tab), `sites`, `validate <site>`, `doctor`, `bind`.

**If `web_search` is not in the tool list** (an older runtime that does not ship this platform version, or it has not been restarted), use the command line — don't assume "the tool should exist";
if `common/webcli/cli.mjs` cannot be found either, this machine's platform version does not ship it yet: fall back to `curl` / an installed opencli and record the gap.

Discipline (all measured; breaking it only makes things slower):

1. **bing by default**. Anonymous baidu gets pulled into `wappass.baidu.com` security checks easily; on a hit (exit code 4) stop immediately and hand it to a human to pass the slider once — no repeated tries, no retries. Leave ≥30~60s of cooling between commercial queries on the same topic; don't fire several sites or several queries in parallel.
2. **5-minute cache**: `~/.webcli/cache`, the key includes `site + limit + query` (changing `--limit` makes it a different entry), TTL defaults to 300s, `--no-cache` bypasses it. Don't hammer it to "make sure it is the latest".
3. **`limit`**: the MCP tool hard-caps at 10; the command line `--limit` is not clamped, but anonymous bing only gives 10 per page. baidu, after ad filtering, gives about 6~10 per page (measured: `--limit 10` got 7), so asking for more just wastes the wait — to get more, change the query words, not the limit.
4. **For a logged-in session, rely on the user's own browser**: it bridges the user's already-logged-in Chrome (the same cookies), not a fresh profile. `--bind` borrows the user's currently focused tab; `--human` opens a **visible window and steals focus** (slower, interrupts the user; whether it trips anti-bot less often is not measured). Don't start a headless browser yourself — baidu always pops the slider.
5. **20 sites covered**: bing/baidu/google/duckduckgo/sogou/weibo/bilibili/xiaohongshu/douban/toutiao/douyin/36kr/github/npm/reddit/hackernews/youtube/wikipedia/x/stackoverflow. **Only bing, baidu, toutiao (Toutiao Search), douyin (Douyin, client-side rendered, wait 15s) are actually measured as passing**; the other 16 are "written against the page structure, the first run will tell" — run `validate <site>` before using them, don't treat them as known-good.
   `x` is the exception: besides the site structure, the browser also has to be able to reach x.com (a proxy is required in mainland China) and be logged in — miss one of those and you get 0 results; don't take that as a broken adapter. Toutiao and douyin return redirect links, and the adapter already resolves them into clean addresses like `toutiao.com/group/<id>` and `douyin.com/video/<id>`.
6. **When a fetch fails, read the hint first**: on 0 results `webcli` gives a hint (needs login / the page was redesigned / how long it waited). `read` that page once to confirm the structure, then fix the adapter — don't guess selectors blindly.
   When going through the MCP `web_search`, **both `isError: true` and a `"ok": false` in the returned body count as a failure**: record the `error` text verbatim in the gap, don't treat it as "0 results".
   A `read` result whose `url` is `chrome-error://chromewebdata/`, or whose body starts with 「无法访问此网站」 (Chrome's Chinese-locale error page, "this site can't be reached") = the fetch failed (the site is unreachable); don't cite it as the body.

## Writing Your Own Adapter (site not covered / redesigned)

```bash
cd <platform-root> && node common/webcli/cli.mjs init mysite/search   # generates ~/.webcli/clis/mysite/search.mjs
# edit these five fields: entry (home page), input (search box), resultsUrl (results page), waitFor (results-area marker), extract (optional, extraction expression)
node common/webcli/cli.mjs validate mysite --query "try it"
```

`~/.webcli/clis/<site>/<command>.mjs` takes precedence over the built-in adapters, and a platform upgrade does not overwrite them.

**Portable copies**: the Shared Pool's `scripts/opencli/{bing,baidu}-search.js` are in **opencli format** (`import … from '@jackwener/opencli/registry'`) and webcli cannot load them — copying them into `~/.webcli/clis/` only errors with `Cannot find package '@jackwener/opencli'`. To reuse them, rewrite them as `.mjs` on the `init` scaffold and put them in the Shared Pool at `scripts/webcli/<site>/search.mjs` (that directory does not exist yet; create it yourself the first time you need it).

## E-commerce / Hard Anti-Bot (Taobao / Tmall / 1688 / JD)

These sites are not in webcli's built-in list, and the Alibaba family actively blocks automation:

| Target | Route |
|---|---|
| Taobao / Tmall / 1688 / Alibaba family | with opencli available, go through `humanize search` from `opencli-humanize`; without it, `webcli open <url>` + `read`/`eval` to fetch by hand, and **a human login is required first**. Bare shots at the search API are forbidden. |
| Deterministic sites such as JD / google / bing | `webcli search --site <site>`, or `read <url>` |

Three rules (they do not change when the executor changes):

1. **Serial + cool-down**: two e-commerce queries in the same Chrome are at least 30~60s apart; never fire queries for several sites or several queries in parallel.
2. **Stop the moment a block is hit**: when a URL contains `_____tmd_____/punish` or `x5sec`, or webcli reports `captcha` (exit code 4), hand it to a human to pass the check — no repeated tries, no retries. webcli has no dedicated "login" error code — a login-state problem shows up as **0 results + a hint**; don't report 0 results as "not logged in", `read` the page once first (`AUTH_REQUIRED`/`EMPTY_RESULT` are codes from the opencli generation; webcli never returns them).
3. **Not found means record the gap**: don't hammer another site for the same fact, and don't invent prices or supply.

## Failure and Prerequisites

- **The prerequisite is that Chrome has the extension installed** (`ildkmabpimmkaediidaifkhjpohdnifk`, opencli's Browser Bridge). Chrome has closed the `--load-extension` bypass, so on a new machine a human has to install it once from the Web Store; without it `doctor` only says "extension not connected" and every search is unavailable.
- `doctor`'s three verdicts: the daemon is not up (`daemon start`); the extension is not connected (go look in Chrome whether it is enabled); the port is taken and the liveness probe returns `Forbidden: missing X-OpenCLI header` = that is opencli's daemon, `webcli daemon takeover` makes it step aside.
- **Don't change `WEBCLI_PORT`**: the extension has the daemon address compiled in, so changing the port breaks the bridge.
- **webcli's real errors (handle by code, don't guess)**: `captcha` (exit code 4, stop and hand to a human) · `extension_disconnected` / `daemon did not start` (run `daemon status` + `doctor` and look at `extensionConnected`, then try **once**) · `command_timeout` / `dispatch_failed` (don't fire repeatedly; lower the limit and try again) · `daemon_shutdown` (`daemon start`).
- When a search finds nothing, sources conflict, or the tool is unavailable, record the gap explicitly; do not fabricate results.
- `knowledge/wiki/topics/opencli-search-adapters.md` is material from the **opencli era** (`~/.opencli/clis/`, 176 sites, `--resolve-url`): it is valid for opencli only, don't use it to guide webcli.

## Changelog

- 2.5.1 — dropped the built-in `zhihu` (the site returns a blank page, measured 0 results, keeping it only misleads): 19 sites, 17 remaining untested sites; the site list is synced with webcli's `builtin.mjs` / `README` / MCP tool description.
- 2.5.0 — fixed again from the review measurements: the `baidu` limit claim changed to "6~10 per page after filtering" (webcli's duplicate `const isAd` declaration bug is fixed, `--limit 10` measured 7 results); `AUTH_REQUIRED`/`EMPTY_RESULT` marked as opencli legacy codes and replaced by webcli's real error code table; added the MCP `ok:false`/`isError` check and the `read` `chrome-error://` failure check; dropped the unmeasured "less likely to be blocked" claim from `--human`.
- 2.4.0 — corrected from three reviews: added the "check the executor is in place" self-check (the MCP tool only exists in the 0.1.121+ runtime; without it use the CLI), changed `<repo>` into a copyable "platform root" recipe, fixed the adapter field names (`entry/input/resultsUrl/waitFor/extract`), stated clearly that the Shared Pool's `scripts/opencli/*` are in opencli format and cannot be reused directly, split the `limit` numbers apart (MCP hard cap 10 / CLI unclamped / dropped baidu's 30), noted "only bing+baidu measured" for the 20 sites, put limit into the cache key, and added the extension prerequisite and the `WEBCLI_PORT` do-not-change note.
- 2.3.0 — the executor switched from opencli to the platform's built-in `webcli` (MCP tool `web_search` + `cli.mjs`): the 20-site list, the 5-minute cache, limit ≤10, the adapter location changed to `~/.webcli/clis/` with `init`/`validate`; made clear that Taobao/1688/JD are not built in and still need a human login and serial queries with cooling.
- 2.2.0 — added "private search adapters (bing/baidu)": where the portable copies live, bing's 10-results-per-page cap, baidu's three kinds of ad filtering and `wappass` risk-control detection.
- 2.1.0 — added the "e-commerce / browser scraping route": hard targets must go through `humanize`, serial queries with cool-down, anti-bot triage (`AUTH_REQUIRED` ≠ not logged in).
- 2.0.0 — baseline search flow.
