---
name: search
version: 2.1.0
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

## E-commerce / browser scraping route (mandatory for hard targets)

When scraping e-commerce pages with opencli, pick the route by site category first:

| Target site | Route |
|---|---|
| Taobao / Tmall / **1688** / Alibaba properties (hard anti-bot) | **read `opencli-humanize` first, use `humanize search`**; a bare `opencli <site> search` is forbidden |
| Deterministic sites such as JD / google / bing | bare `opencli <site> <command>` |

Three rules:

1. **Serial + cool-down**: two e-commerce queries in the same Chrome must be at least 30–60s apart; never fire queries for several sites or several queries in parallel.
2. **Stop the moment a block page appears**: when a URL contains `_____tmd_____/punish` or `x5sec`, or a call returns `AUTH_REQUIRED` / `EMPTY_RESULT`, first run `opencli <site> whoami` to determine the session state; **`AUTH_REQUIRED` ≠ not logged in**, and must not be reported as "not logged in". Slider-style challenges go to a human to pass; do not keep trying, do not retry.
3. **Not found means record the gap**: do not hammer another site for the same fact, and do not invent prices or supply.

## Failure

When a search returns nothing, sources conflict, or the tool is unavailable, record the gap explicitly; do not fabricate results.

## Changelog

- 2.1.0 — added the "e-commerce / browser scraping route": hard targets must go through `humanize`, serial queries with cool-down, anti-bot triage (`AUTH_REQUIRED` ≠ not logged in).
- 2.0.0 — baseline search flow.
