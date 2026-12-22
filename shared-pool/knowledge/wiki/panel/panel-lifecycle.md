# Panel Lifecycle: When to Build One, When to Tear One Down

> Confidence: medium (design review + a few measurements) | Source: `docs/详细设计/32-抽屉交互面板设计.md` §4, `shared-pool/skills/panel-authoring/SKILL.md` | Last updated: 2026-11-16

## In One Line

The cost of a panel is not in **making** it, it is in **keeping** it. Making one takes a dozen lines of HTML; keeping ten dead panels means each of them lies in the every-turn injection eating attention.

## Build: Four Signals

One hit is enough to consider a panel; two or more and you basically should:

1. **Structure**: the content itself is a list, a table, a comparison, a timeline, a directory tree, a flowchart — not paragraphs.
2. **Reuse**: after this round is read, the next round still works against it. Something you read once and are done with is an answer, not a panel.
3. **Change**: progress, status, batch results — people want to look at them change again and again. **Things that change are the most worth a panel**, because re-telling them every time is too expensive.
4. **Can't be said**: ratios, trends, distributions, topologies — a text description would run away in length.

If none of the four hits, don't build it. "Only one data point" doesn't count either: `3 tasks right now` is not a panel, `which step each of the 3 tasks is stuck on` is.

## Don't Build: Three Cheaper Routes

- **A one-line conclusion** → leave it in the answer. Making it a panel only makes people click one more time.
- **Code or long text** → the code block in the answer is already readable; the drawer only adds value when you have to scroll to compare two passages.
- **Something a human must reply to confirm** → a panel receives no replies; ask in the answer.

## Change: Change First, Don't Create

Before touching anything, look at what already exists:

```bash
ls "$PWD/panels"
```

Apart from the `## 你的面板` section injected every turn, this is the only reliable source of the current state. **Two panels saying the same thing are the most common waste** —
one called `article-list`, one called `articles`, their content differing by one row, and both start rotting.

Three routes to change, cheapest first:

1. **Data only** → edit `data.json`, leave the HTML alone. That is also why keeping data apart from the page is recommended.
2. **Add a column / change the sort** → edit the render logic in `app.js`.
3. **Different purpose** → that is really a new panel; don't force a second purpose onto one id.

## Tear Down: Three Signals

1. **Nobody looks any more**: it stopped being useful when this task ended.
2. **Replaced**: a new panel covers its purpose.
3. **The content is elsewhere now**: this information is enough in the answer and the panel has become redundant.

Deleting is just `rm -rf panels/<id>/`; it vanishes from the drawer dropdown by itself (the list scans the directory every time, there is no registry to clean).
**An Agent deleting its own panel inside its own workspace does not need to ask a human** — it is its artifact.

## One Easily Missed Cost

The panel list in the every-turn injection lists at most 12 panels (the rest only reported as a count). That is not a platform limit (one Agent can build 50),
it is an attention limit: the longer the list, the more an Agent tends to glance and skip it, which effectively means there is none.

So "there are 30 panels in the pool" is not an achievement, it is a liability. **A panel count that stays in the single digits is a healthy state.**
