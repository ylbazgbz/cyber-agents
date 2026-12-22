# Agent Market (install an Agent someone else built)

> Confidence: high (API and copy taken from the platform source + local verification on 2026-11-10) | Last updated: 2026-11-10
> Purpose: when the user wants something done, first check whether "the market already has one"; if it does, point them at installing it; if not, use `create-agent` to build one.

## In One Line

The market is the platform's **agent store**: other people (authors) package finished Agents and put them on the shelf, and the user installs one onto this machine in a single click; **an installed Agent is no different from one built locally** — it shows up in the list, it can be chatted with, and it keeps self-evolving.

## Facts

- Address: `https://putongagent.com` (a local config item, the `baseUrl` of `GET/PUT /api/market/config`).
- Switch: `enabled`. Once off, the platform stops contacting the market, and **Agents already installed keep working as usual** (settings shows "market closed").
- Entry point: Settings → Agent Market (`#/market`); the home page has an entry too, and an empty agent list page links to "Agent Market".
- Browsing: search + tags + categories. Existing categories: office productivity, content & new media, growth marketing, R&D engineering, cloud & ops, data analytics, AI agents, research…
- Search yourself (don't wait for the user to click through the UI): `skills/market-search`'s `search.mjs "<keyword>"` — read-only, installs nothing, returns name / category / free or paid / already installed.
- Install: `POST /api/market/agents/:slug/install`. When it collides with an Agent of the same name on this machine, the UI asks the user to choose `replace / rename / abort / merge` (`market_conflict`).
- Update: the detail page tells you "you have vX, the market has vY" — installing again is the update.
- Privacy: the browser does not talk to the market directly; requests are proxied by the local platform (carrying the local IP, search terms, and the listing you opened), and **agent content is never uploaded**.
- Author side: after signing in to a market account you can submit a local Agent for listing (upload package → create listing → review → live). Revenue share is 70%, but **the payout path is not open yet**; that is the author's concern, not the regular user's path.

## When to Point the User at the Market (criteria)

1. The user says "I want to make an X / is there something that can do X for me" → search the market once by category or keyword, and **report what exists first** (name + what it does in one line + free/paid + installing it is no different from building one).
2. The user wants general capability (drawing, writing, scraping data, making slides, code review) → most likely available; the user wants something specific to this machine (watch my project, run my scheduled tasks) → the market can't help, build it locally.
3. The user explicitly says "I don't want to install someone else's / I want to raise my own" → don't pitch the market, go straight to `create-agent`.
4. When you mention it, give the next step: click "Agent Market" → search / browse by category → click install on the detail page; if the name collides, ask which one to keep.

## Where Not to Get It Wrong

- An Agent installed locally **is not read-only**: it has its own workspace, it can self-evolve, and it can be edited.
- Market off ≠ uninstalled: the platform just stops fetching the listing over the network.
- Free is the norm right now (`priceCents=0`); paid and withdrawals are not enabled yet, so don't say "you can make money with this".
