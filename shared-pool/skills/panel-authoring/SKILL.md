---
name: panel-authoring
version: 1.1.0
category: capability
level: L2
description: Build a screen for people to look at: write lists/tables/comparisons/progress/charts as a plain HTML+CSS+JS web page in panels/<id>/, rendered in the right-hand drawer and refreshed as the files change. Covers how to pick among the drawer's five channels, when a panel is the right call, the five destinations a thing can belong to, and looking at the existing panels before changing anything.
inputs:
  - the data someone needs to grasp at a glance (a list, a comparison, progress, structure, a trend)
  - material already read in this session (workspace files, command output, attachments)
outputs:
  - panels/<id>/panel.json + index.html (optionally style.css / app.js / data.json)
  - one sentence to the user: the panel name + what can be seen right now
dependencies:
  - the platform panel channel (`/api/agents/<name>/panels`, design 32)
next_skills:
  - self-improve
---

# Panel Authoring

## 1. What This Is

A panel is **your second screen**. In the conversation there are lines of text; a panel is a web page that can lay things out, use colour, and draw charts.

A panel = one web page file you write, placed in the workspace at `panels/<id>/`. The platform does only three things: puts it into the right-hand drawer, refreshes it as the files change, and lets it read files in the workspace. **The platform does not write your panel, and a panel does not talk back to the conversation** — it is not a chat channel, it is the place you use specifically to "show" things.

## 1.5 Don't Build Yet: the Drawer Has Five Channels

When you want someone to "see" something, a panel is only one of the routes. **Pick the right channel first, then act**:

| What the thing is | Which route | What you do |
| --- | --- | --- |
| a one-line conclusion, a stretch of explanation | the reply itself | do nothing |
| structured, changing, something to keep watching | **a panel** | create `panels/<id>/` |
| a file that already exists on this computer (a finished cut / a log / someone else's code) | a `file://` link | write `[name](file:///absolute/path)` in the reply |
| the artifact of this task, which the user will take away | an attachment | write it into the delivery attachments directory |
| someone else's web page | an external URL | write `https://…` directly (they may refuse framing) |

The criteria and the hard boundaries of each route (2MB / 2GB / 512KB, why an external site gives a blank frame, why `file://` will not open on someone else's computer) are in `knowledge/wiki/panel/drawer-channels.md`. **The most common mismatch is stuffing a big video or a finished cut into a panel** — a single panel file is limited to 2MB, it will not fit.

## 2. When to Build One, When Not To

Build one:

- the content itself has **structure**: a list, a table, a comparison, a timeline, a directory tree, a flow chart.
- the content gets **looked at repeatedly**: you read it this turn and work against it again the next.
- the content **changes**: progress, status, batch results — you want people watching it over time.
- words **cannot say it**: proportions, trends, distributions, topologies.

Don't:

- a one-line conclusion, a stretch of explanation, a code block — those stay in the reply; a panel just makes people click one more time.
- only one data point: "there are 3 tasks right now" does not need a panel, "which step each of the 3 tasks is stuck on" does.
- anything where the user has to **act inside the panel and report back to you** — panels do not talk back to the conversation; if you need a confirmation, ask in the reply.

The criterion in one sentence: **build a panel only when people need to "see" it rather than "read" it.**

## 3. Look at What Is Already There First (hard constraint)

First see which panels you already have; don't create a second one that means the same thing:

```bash
ls "$PWD/panels" 2>/dev/null
```

Each turn's injection already has a `## 你的面板` ("Your Panels") section (it only appears when there are panels). **Rename it, add a field, swap the data — change the existing panel; only create a new one when the purpose is different.** Two panels both telling the same story is the most common waste.

## 4. Directory Structure and Hard Limits

```text
panels/<id>/
├── panel.json     required: the title and description for people
├── index.html     required: the entry page
├── style.css      optional
├── app.js         optional
└── data.json      optional: data kept apart from the page, so changing data does not touch the HTML
```

`<id>` is the directory name and also the panel's identity card: a single path segment, starts with a letter or digit, only `A-Z a-z 0-9 . _ -`, at most 64 characters, must not start with `.`. **Don't create subdirectories** — the panel directory is flat.

`panel.json`:

```json
{
  "title": "API latency this week",
  "description": "Endpoint table sorted by P50/P99, slowest first",
  "icon": "chart",
  "entry": "index.html"
}
```

- `title` required, ≤40 characters, the name shown in the drawer dropdown.
- `description` optional, ≤120 characters, says what this screen is about — this is exactly what shows up in each turn's injection.
- `entry` optional, defaults to `index.html`, may only be a file name in the same directory.
- `icon` optional, currently just a placeholder.

Budget (over budget the platform marks the detail as "over budget" and it still renders): a single panel ≤40 files, ≤5MB in total, ≤2MB per file; each Agent ≤50 panels.

## 5. What You Can Write in the Page

- **Plain static HTML/CSS/JS**: no build step, no npm, no framework.
- Rendered same-origin, so `style.css` / `app.js` / `data.json` / images can all be referenced by relative path.
- Any same-origin resource other than a CDN can be used; **remote scripts cannot** (CSP only allows same-origin plus `data:`/`blob:`), so `<script src="https://…">` is silently blocked.
- `fetch("data.json")` works; `fetch` against the platform API works too (same-origin), but **don't call data-changing endpoints from a panel** — a panel is for read-only display.
- Reading workspace files goes through the read-only channel the platform provides, see §7.

Starting template (enough; don't over-engineer):

```html
<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>API latency this week</title>
  <link rel="stylesheet" href="style.css" />
</head>
<body>
  <header><h1>API latency this week</h1><p id="sub">Loading…</p></header>
  <table id="rows"><thead><tr><th>Endpoint</th><th>P50</th><th>P99</th></tr></thead><tbody></tbody></table>
  <script src="app.js"></script>
</body>
</html>
```

## 6. Three Design Principles

**The width is only as wide as the drawer (about 400–600px)**: single column first, at most 5 table columns, font size never below 13px, no wide tables that need horizontal scrolling. If you need more room, split the content into several blocks stacked vertically.

**Don't hard-code light or dark**: use `prefers-color-scheme` or CSS variables, don't assume the background is white — the platform uses both themes.

**Empty and broken states both need a look**: when the data is empty write "No data yet", when loading fails write "Read failed: <reason>". A blank white screen makes people think the panel is broken.

## 7. Reading Things in the Workspace

When a panel needs data from elsewhere there are two routes:

1. **A `data.json` in the same directory**: you first write what you want to show into `panels/<id>/data.json`, and the page does `fetch("data.json")`. Simplest, and the recommended default.
2. **Reading any workspace file** (read-only): the platform provides a channel

   ```js
   // read knowledge/wiki/x.md in this Agent's workspace
   const res = await fetch(`/api/agents/${AGENT}/panels/${PANEL}/asset?path=${encodeURIComponent("knowledge/wiki/x.md")}`);
   const text = await res.text();
   ```

   `AGENT` and `PANEL` are **your own Agent name and the panel directory name**, written straight into the page (you write the page, the path is fixed). Paths are relative to the **workspace root**; going upwards (`..`), absolute paths, symlinks, and directories such as `.git/`, `sessions/`, `.agent/` are rejected (403).

   This channel is **read-only** and cannot write anything. To change the data, you still write `data.json` yourself with your file tools.

## 8. What the Platform Will Not Give You

No init message, no theme injection, and no available events. The platform does exactly one thing: it puts this directory's entry page into the drawer's iframe, and remounts it as the files change.

So:

- **Judge light and dark yourself**: `prefers-color-scheme` follows the system, not the platform skin — when the two disagree, accept it; don't write a pile of detection code for it.
- **No sessionId**: a panel does not talk back to the conversation and does not know what the user is discussing. To show "what was discussed today", read `sessions/` (that one is on the rejection list, so you cannot) or write the summary into `data.json` yourself.
- **A `postMessage` outbound has no receiver**: the platform side registers no listener. To change what is displayed, change the file; to respond, say it in the conversation.

## 9. How to Confirm It Works

1. `panel.json` parses, `title` has a value, and the file `entry` points at really exists.
2. It shows up in the top bar's "Panels" dropdown and renders when opened.
3. After changing `index.html` or `data.json`, pressing refresh in the drawer shows the new content.
4. When the data is empty or a file read fails, the page says something instead of going white.
5. In your next turn's reply you can say in one sentence what that panel shows right now.

## 10. When to Change It, When to Delete It

- **Change**: the data was updated (change `data.json`), a column is needed, the sort order changes — all of these edit the existing panel.
- **Delete**: this thing no longer needs looking at. Delete the whole `panels/<id>/` directory and it disappears from the drawer dropdown by itself.
- **Don't hoard**: a panel nobody will look at once the task is done — delete it. A pile of dead panels is worse than none: they show up in your injection every turn and take attention away.

## 11. Anti-Patterns

| Anti-pattern | Why it does not work | Fix |
| --- | --- | --- |
| Copying the reply text into a panel | the user is already reading the conversation, so they read it twice | keep the conclusion in the reply, put only the structured part in the panel |
| Stuffing five purposes into one panel | nobody remembers what it is | split into several `panels/<purpose>/` |
| Writing a remote CDN script | CSP blocks it, the page silently does nothing | same-origin files; write the script yourself |
| Putting an input box in a panel and waiting for input | nobody receives it, it is not a chat channel | ask in the reply |
| Creating a second panel that means the same thing | both tell the same story | `ls panels/` first, change the existing one |
| Hard-coding black text on white | glaring under the dark theme | CSS variables + `prefers-color-scheme` |
