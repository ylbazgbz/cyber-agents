# Panel: the Agent's Second Screen

> Confidence: high (code + design review) | Source: `common/engine/agent/panels.ts`, `common/server/routes/agents.ts`, `docs/详细设计/32-抽屉交互面板设计.md` | Last updated: 2026-11-16

## In One Line

Conversation is "saying", a panel is "looking". The same Agent, besides writing line after line in the chat box, can also write a
plain HTML page under `panels/<id>/` in its workspace, and the platform puts it in the right-hand drawer to render — people don't have to scroll down, they can keep it in view.

## Why It Exists

Text is serial. A 20-row checklist has to be read row by row; the same checklist laid out as a table is scanned in one glance. The difference is not the amount of information, it is the **presentation**.

Before this, an Agent that wanted the user to "see" structure had only two routes:

- stuff a markdown table into the answer — workable, but it sits in the conversation stream and is gone after two rounds;
- generate an HTML file as an attachment — the user has to download it, save it, open it in a browser; the cost is high enough that nobody bothers.

A panel pushes that route to zero cost: the file just sits in the workspace, the drawer stays open, and a few seconds after the file changes the picture changes.

## It Is a File, Not a Message

This is the most critical point. A panel **is not** a feature module of the platform; it is a file of the Agent's own:

- the Agent builds panels with the file-writing ability it already has (`write` / `edit`) — no new tool, no new API;
- the platform **only reads** the panel directory and does just two things: put it in the drawer, refresh it as the file changes;
- a panel **does not interact with the conversation**: it never fills the input box, sends a message, or triggers a turn; the platform registers no listener for panel messages at all.

So "the Agent can write a web page" directly equals "the Agent can build an interface", with no adapter layer in between.

## The Three Pieces: Skill / Knowledge / Injection

Giving the Agent a place to write panels is not enough — it first has to **know** it can write them, **know** how, and **know** when it should. The work splits across three layers:

| Layer | Location | What it answers | When it reaches the Agent |
| --- | --- | --- | --- |
| Fact | the `## 你的面板` section injected every turn | which panels I have | injected only when there are panels; otherwise not a line appears |
| Method | `skills/panel-authoring/SKILL.md` | how to write a good panel | the Agent reads it when it decides to build one |
| Judgment | this page and `panel-lifecycle.md` | when to build one, when to delete it | read when the topic comes up |

Why the fact has to be in the every-turn injection: a Skill only helps when the Agent **goes and reads it**, while "do I open a panel this round" is a decision every round. An Agent that wrote a panel yesterday and today has forgotten its name — that is where this feature dies most easily (a panel built, nobody uses it). The platform's existing division of labor already works this way: what is in the `skills/` directory is **a fact the platform can state directly**, and the body of `skills/<name>/SKILL.md` is **method the Agent goes and reads**. Panels follow the same split.

## Difference from an Artifact

A panel is an **asset**, not an artifact:

| | Panel `panels/<id>/` | Artifact `artifacts/` |
| --- | --- | --- |
| Goes into git | yes | no |
| Travels with an export | yes | no |
| Stays around | yes, until the Agent deletes it | yes, but it isn't capability |
| Who looks | the user, in real time | the user, afterwards (drafts, comparison images) |

Criterion: **will this screen still be useful next time?** If yes it is a panel; a one-off rendering nobody looks at once it is written goes in `artifacts/`.

## Known Trade-offs

- **Same origin, not fully isolated** (decided by the user on 2026-11-16). A panel shares the origin with the platform page, so it can pull in `style.css` and `fetch` same-origin
  APIs, but it can also read `parent.document` and the platform's `localStorage`. The reason this cost is accepted: the panel was written by the Agent on this machine itself,
  at the same trust level as the local Agent — what is being guarded against is not the Agent but accidents like "a panel can load a remote script".
- **No writes**. A panel `fetch`ing a write API is technically possible (same origin), but that is not what it is for; an Agent that wants to change data changes the file itself.
- **The drawer is narrow** (about 400–600px). This is a "second screen", not a "second window"; wide tables have to be split.
