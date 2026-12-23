---
name: market-search
version: 1.0.0
category: ops
level: L1
description: Search the Agent market for a ready-made Agent, then decide between "install one" and "build one". Use this Skill when the user says "is there something that can do X for me", "can I just install one of these", or when you first need to judge whether this goes through the market or through create-agent.
inputs:
  - query (keywords from the user's own words, shorter is better)
  - optional category (e.g. office / content / engineering / ai), tag, sort (hot|new)
outputs:
  - at most 8 candidates: title, slug, category, free or not, already installed or not, one-line summary; if there are none, say "none" explicitly
dependencies:
  - the platform service is running (address from `CYBER_AGENTS_API_BASE`, default 12077; when the desktop build uses a random port, pass `--base`)
next_skills:
  - create-agent
---

# Market Search

Search the market first, then decide whether to install or build. **The search itself is read-only**; it installs nothing.

## One Command

```sh
node <this skill dir>/scripts/search.mjs "<keyword>" [--limit 8] [--category office] [--sort hot]
```

Example: `node .../search.mjs make-ppt`, `node .../search.mjs draw --category design`.

## How to Use the Results

1. **Report the 1–3 closest matches first**: `name (slug) | category | free or not | one line`. Don't read out the whole summary.
2. Explain that "installing it locally is no different from building one yourself: it can chat, it can be changed, it can self-evolve", and point to the entry: Settings → Agent Market → search the same term → install from the detail page.
3. When the user asks "which one should I install", describe the concrete differences (one leans toward images, one toward video); don't just say "they're both good".
4. No match → search again with a shorter keyword; if still nothing, say so and move to `create-agent` to build one.
5. If a result is marked `already installed: xxx`, tell the user they already have it and what it is called, so they don't install it twice.

## Boundaries (don't cross them)

- **Don't click install for the user**: a name clash needs the user to choose replace / rename / abort / merge — that is their decision.
- Keyword match ≠ official recommendation: make it clear "these came up from a keyword search"; don't rank them, don't oversell.
- When the market is disabled the command reports `market_disabled`: tell the user to turn it on in Settings, don't say "the market is broken".
- The current unit price is 0 (free is the norm); paid features and withdrawals are not enabled, so don't pitch "making money with it".
