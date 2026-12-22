# Private opencli adapter copies

Self-built opencli site adapters, portable copies (the official opencli package does not include them).

Install on a new machine / into a new data root:

```bash
mkdir -p ~/.opencli/clis/bing ~/.opencli/clis/baidu
cp bing-search.js   ~/.opencli/clis/bing/search.js
cp baidu-search.js  ~/.opencli/clis/baidu/search.js
opencli list -f yaml | grep -E 'bing|baidu'
```

- The directory must be `~/.opencli/clis/<site>/<command>.js`, and the file name = the command name (here `search`).
- `~/.opencli/clis/` is a user-private directory; an `npm i -g @jackwener/opencli` upgrade does not overwrite it.
- Site notes (`notes.md` / `endpoints.json` / `verify/`) are written to `~/.opencli/sites/<site>/` and do not go into the pool.
- For the parameters, the limits, and the three kinds of Baidu ad-filter traits see `knowledge/wiki/topics/opencli-search-adapters.md`.
