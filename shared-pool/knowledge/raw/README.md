# Raw Layer Rules

This directory is the evidence layer of the knowledge base.

## Rules

1. **Immutable archive**: source material placed here is never edited. Corrections coexist as new version files; nothing is overwritten.
2. **The LLM reads, never writes**: the Agent may read and cite archived content, but must not edit, reorder, or clean it.
3. **No archive, no knowledge**: before any knowledge enters the `wiki/` compiled layer, its source material must already be archived here. A knowledge page without raw backing counts as unsourced.
4. **Query wiki, not raw**: everyday lookups always go through `wiki/wiki_index.md`. raw is read only when tracing a page's source or running lint checks.

## What Goes Here

- Archived web pages / articles that were scraped
- Original research notes
- Third-party specs and documentation snapshots
- Raw material from task retrospectives

Naming suggestion: `YYYY-MM-DD-<source>-<topic>.md`
