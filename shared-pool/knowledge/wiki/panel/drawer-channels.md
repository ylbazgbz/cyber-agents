# The Drawer's Five Channels: Which Content Takes Which Route

> Confidence: high (code reading + measurements on 2026-11-16) | Source: `common/server/routes/local-file.ts`, `common/server/routes/agents.ts`, `common/server/routes/sessions.ts`, `common/server/preview.ts`, `common/server/static.ts:108-119`, `common/ui/src/components/PreviewDrawer.tsx` | Last updated: 2026-11-16

## In One Line

The right-hand drawer is one preview box, but it has **five different entries**, each with its own boundary. The typical symptom of picking the wrong channel: the thing opens but shows a blank page, or it is blocked by a "you can't view that in a browser".

| Channel | What you write in the reply | What opens | Key boundary |
| --- | --- | --- | --- |
| Panel | nothing; the Agent creates `panels/<id>/`, the user picks it from the drawer dropdown | a web page in a same-origin sandbox | single file ≤2MB, total ≤5MB, ≤40 files |
| Local file | `[name](file:///absolute/path)` | a renderer chosen by MIME | local (loopback) requests only; single file ≤2GB |
| Attachment | written into this session's attachments directory, a card appears in the chat | as left; uploads run no scripts | text shows only the first 512KB |
| Code block | a ```html code block in the reply + click "Preview" | really rendered, scripts execute | 2MB; in-memory state expires after 10 minutes |
| External URL | write `https://…` directly | an iframe embedding that site | the other side may forbid being framed |

## One by One

### 1. Panel `panels/<id>/` — structure to keep looking at

A web page the Agent wrote itself; the drawer stays open and refreshes as the file changes. Suits lists, tables, progress, charts — things that **change and need watching all along**.

Boundaries (`common/engine/agent/panels.ts`): ≤40 files per panel, ≤5MB in total, ≤2MB per file; ≤50 panels per Agent; at most 12 listed in the every-turn injection.

**The 2MB rule is the one tripped over most**: video, finished cuts and large images don't fit in a panel. They belong on the local-file or attachment channel; a panel holds only structure and small images.

### 2. Local file `file://` — any file on this computer

This is the only channel that can read **outside** the workspace (the desktop, the downloads directory, `/tmp`).

Write `[name](file:///absolute/path)`; a bare `file:///…` does not get linkified (GFM only linkifies bare http(s) links), so the user cannot click it.

Boundaries (`common/server/routes/local-file.ts`):

- **Local requests only** (loopback address). Opening the interface from the LAN or a phone makes this link fail — this is a hard boundary, not a config option. A file meant for someone else has to go into the delivery directory as an attachment.
- Single file ≤2GB.
- The type is decided server-side; when the extension is unrecognized it sniffs the content (first 8KB with no NUL, no control characters, decodable as UTF-8 → text). So `.tsx` and extensionless notes both view fine, while images / archives / GBK files come back as binary as they are.

### 3. Attachment — this session's outputs and uploads

Written into `sessions/attachments/<session id>/deliverables/`; a file card shows up in the chat and opens in the drawer on click.

Boundary: text only shows the first **512KB** (beyond that a line "only the first … is shown, download the full content" is attached); uploaded HTML **does not run scripts** in the preview (`direction: "in"` → `locksScripts`), only what the Agent itself produced does.

### 4. Code-block preview — the ```html in a reply

Click "Preview" on the code block and the platform stores that HTML in an in-memory registry, giving the drawer a real address (`common/server/preview.ts`).

Boundary: ≤2MB, in-memory, expires after 10 minutes, at most 20 at a time, lost on restart. **Nothing hits disk.** Good for "a quick look at the effect", not for delivery.

### 5. External URL — embedding someone else's page

Write `https://…` directly; clicking it embeds the page in the drawer. The platform side allows it (`static.ts`'s `frame-src https: http: data: blob:`).

**A blank frame is the other side blocking, not us**: most sites send `X-Frame-Options: DENY` or CSP `frame-ancestors`, forbidding anyone to frame them. We cannot change them; the drawer can only prompt "open in a new tab at the top right" when loading fails (or there is no response for 6 seconds).

So: sites that can be framed (some docs sites, your own sites) work well; when unsure, offer "open in a new tab" first, don't leave someone guessing at a blank frame.

External URLs also lack one permission: the iframe is not given `allow-same-origin` (it wouldn't apply cross-site anyway; a same-origin URL with it could read the platform's `localStorage`).

## How to Choose (the Criteria)

1. **A one-line conclusion, a stretch of explanation** → leave it in the reply, open nothing.
2. **Structured, changing, to keep watching** → a panel.
3. **A file already on this computer** (a finished cut, a log, someone else's code) → a `file://` link.
4. **This task's output that the user will take away** → an attachment (into the delivery directory).
5. **Just a look at what this HTML looks like** → code-block preview.
6. **Someone else's page** → a URL, but be ready to be refused framing and offer the new-tab way out.

## Common Mismatches

| Symptom | Real cause | Fix |
| --- | --- | --- |
| Video in a panel, the page errors | 2MB single-file limit | video goes through `file://` or an attachment, the panel holds only a thumbnail |
| clicking a `file://` link does nothing | bare links aren't linkified | write `[name](file:///…)` |
| the link won't open on someone else's computer | local files only accept loopback requests | put it in the delivery directory as an attachment |
| URL preview is blank | the other side's `X-Frame-Options` / `frame-ancestors` | open in a new tab; for stability capture it to a local file |
| a large md shows only half | 512KB text preview limit | that is deliberate, a download button is provided; or split the file |
| `.tsx` says "can't view" | older versions judged by extension only (fixed) | since 2026-11-16 anything unrecognized is sniffed by content |
