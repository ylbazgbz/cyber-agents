# OpenCLI Search Adapters (including the private bing / baidu adapters)

> Confidence: high (local measurements) | Source: `~/.opencli/clis/{bing,baidu}/search.js` + `~/.opencli/sites/{bing,baidu}/notes.md` + actual run output | Last updated: 2026-11-06

> **Scope (added 2026-11-08)**: this page covers **opencli** only (`~/.opencli/clis/`, 176 sites). The platform already ships its own `common/webcli/` (20 sites, zero dependencies, MCP tool `web_search`), and the two adapter formats are **mutually incompatible** — copying the `scripts/opencli/*.js` from here into `~/.webcli/clis/` only reports `Cannot find package '@jackwener/opencli'`. For the webcli side see `skills/search/SKILL.md` 2.5.2+.

## Two-Layer Structure

- **opencli itself**: one CLI; site capability is split by adapter into `~/.opencli/clis/<site>/<command>.js`; `opencli list -f yaml` shows which sites exist, `opencli <site> <command> -h` shows the live parameters.
- **Search routing**: which sites in-site search uses, and the call budget, are decided by `search` / `smart-search` (if the user names a site, use it; if not, pick 1 AI source + 1–2 dedicated sources when needed).

The general search engines: `google`, `duckduckgo`, `brave`, `yahoo`, `web`, `bing`, `baidu` (the last two are private adapters built on this machine).

## Private Adapters: Why They Stay Out of the Official opencli Package

`~/.opencli/clis/` is a user-private directory that **an opencli upgrade never overwrites**, which makes it the right place for self-built sites. When changing machines or handing this to another Agent, copy from the Shared Pool's `scripts/opencli/` back to `~/.opencli/clis/<site>/search.js`; site notes (`notes.md`, `endpoints.json`, `verify/`) live in `~/.opencli/sites/<site>/`.

## bing search

```bash
opencli bing search "关键词" --limit 10 -f yaml
```

- Anonymous sessions get **exactly 10 results per page**: `count=` / `first=` are ignored by the site and paging bounces back to page 1, so the ceiling for `--limit` is 10. That is a site-side limit, not an implementation trade-off.

## baidu search

```bash
opencli baidu search "关键词" --limit 20 --time w --resolve-url -f yaml
```

- `--limit` ≤ 30 (10 per page, paged via `pn=0,10,20`); `--time d|w|m|y` time filter; `--resolve-url` resolves `www.baidu.com/link?url=` into the real address (off by default — saves time and trips less risk control).
- Pitfall: the `gpc` time parameter wants a **second-level** epoch; a millisecond value silently filters out almost every result.

### Ad Filtering (three kinds, all filtered by default)

Baidu mixes paid units into the same `#content_left` stream, and **only some of them carry `data-tuiguang`**, so blocking just that one leaks. Measured (query=`英语培训班 价格`), three kinds leaked through:

| Kind | Identifying trait | Measured sample |
|---|---|---|
| Old-style promotion | `[data-tuiguang]`, `[class*=tuiguang|ec_ad|ec-ad]`, a small "广告/推广" label | — |
| Baidu's own commercial cards | the `tpl` marker: `note_lead` (featured notes), `fw_*` (featured services); plus `recommend_list`, `brand_*`, `ad_*`, `ec_*` | id=1 `tpl=note_lead`, id=4 `tpl=fw_on_newsite_three_san` |
| Commercial landing domains | `localsite.baidu.com` (tutoring / merchant pages), `mbd.baidu.com/newspage/data/dtlanding*` (feed landing pages), `recommend_list.baidu.com` | id=6 dtlanding, id=7 localsite/site |

- Everything is filtered by default; `--include-ads` keeps them (for checking false positives).
- Bad rows fixed along the way: a card's `mu` attribute literal `"null"` is no longer treated as a URL (it used to spit out `url: "null"`).

### Risk Control: the `wappass` Security Check

- On ad-heavy terms (English training, IELTS prep, renovation quotes and the like), several queries in a row make Baidu bounce the page to the `wappass.baidu.com` security check.
- The symptom is easily misread as "the adapter's parsing broke": the page has `#content_left` but no parseable result. The criterion is `location.href` / the body hitting `wappass`, `安全验证`, `请输入验证码`.
- Handling: the error message names wappass outright; hand it to a human to clear the slider in a browser and then retry; **no repeated tries, no retries**. Leave tens of seconds between commercial terms on the same topic.

## Related

- For the e-commerce hard anti-bot route (Taobao / Tmall / 1688) see the "E-commerce / Hard Anti-Bot" section of `skills/search`.
- For the adapter repair flow see `opencli-autofix` (`--trace retain-on-failure` to produce a trace, then change the code).
