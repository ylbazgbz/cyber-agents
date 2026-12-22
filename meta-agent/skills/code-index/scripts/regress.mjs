#!/usr/bin/env node
/**
 * code-index acceptance regression: turns "how a human would ask" into a hit rate.
 *
 *   node regress.mjs [--cases <file>] [--root DIR] [--top 3] [--verbose] [--no-map]
 *   node regress.mjs --learn        # cold start → teach only the failing cases → run again (verifies the "sharper with use" loop)
 *
 * Each case: { id, query, expect }, where expect is the correct file path (or a fragment/directory prefix of it).
 * Verdict: expect showing up within the top --top results passes (default 3, the "found within 3 steps" acceptance line).
 * --learn temporarily rewrites <root>/.codeindex/map.md and restores it afterwards (leaves no pollution).
 * Exit code 0 all pass / 1 any failure. Failures print the actual topN, so you can tell an index gap from a ranking problem.
 */
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const argv = process.argv.slice(2);
const val = (k, d) => { const i = argv.indexOf(k); return i >= 0 && argv[i + 1] ? argv[i + 1] : d; };
const here = path.dirname(fileURLToPath(import.meta.url));
const casesFile = path.resolve(val("--cases", path.join(here, "..", "cases", "cyber-agents.json")));
const topN = Number(val("--top", "3"));
const verbose = argv.includes("--verbose");
const cli = path.join(here, "code-index.mjs");

const data = JSON.parse(fs.readFileSync(casesFile, "utf8"));
const rawRoot = val("--root", data._root ?? process.cwd());
const root = path.isAbsolute(rawRoot) ? rawRoot : path.resolve(path.dirname(casesFile), rawRoot);
const cases = data.cases ?? data;
const hit = (p, expect) => (Array.isArray(expect) ? expect : [expect]).some((x) => p === x || p.endsWith("/" + x) || p.includes(x));

function runCase(c, { noMap = false } = {}) {
  const t0 = Date.now();
  // Cases with probes → go through plan (the Agent writes its own probes); otherwise find (pure lexical baseline)
  const isPlan = Array.isArray(c.probes) && c.probes.length > 0;
  const args = isPlan
    ? [cli, "plan", "--json", "--no-sync", "--no-usage", "--limit", "10", "--root", root, ...(c.query ? ["--q", c.query] : []), ...c.probes.flatMap((p) => ["--p", p]), ...(noMap ? ["--no-map"] : [])]
    : [cli, "find", c.query, "--json", "--no-sync", "--no-usage", "--limit", "10", "--root", root, ...(noMap ? ["--no-map"] : [])];
  const r = spawnSync(process.execPath, args, { encoding: "utf8" });
  let res;
  try { res = JSON.parse(r.stdout); } catch { res = { top: [] }; }
  const paths = (res.top ?? []).map((x) => x.p);
  const rank = paths.findIndex((p) => hit(p, c.expect)) + 1;
  return { id: c.id ?? c.query, query: c.query || c.id, mode: isPlan ? "plan" : "find", expect: c.expect, rank, top: paths.slice(0, topN), why: res.top?.[0]?.probe ? [res.top[0].probe] : res.top?.[0]?.why ?? [], ms: Date.now() - t0, ok: rank > 0 && rank <= topN };
}

const runAll = (opts) => cases.map((c) => runCase(c, opts));
const at = (rows, k) => rows.filter((x) => x.rank > 0 && x.rank <= k).length;
const report = (rows, label) => {
  const n = rows.length;
  for (const r of rows) {
    if (!r.ok || verbose) console.log(`${r.ok ? "✅" : "❌"} ${String(r.rank || "-").padStart(2)}  [${r.mode}] ${r.query}  → ${[].concat(r.expect).join(" | ")}`);
    if (!r.ok) { for (const p of r.top) console.log(`      got: ${p}`); console.log(`      expected: ${[].concat(r.expect).join(" | ")}`); }
  }
  const seg = (m) => {
    const rs = rows.filter((x) => x.mode === m);
    if (!rs.length) return "";
    return ` · ${m} ${at(rs, 1)}/${rs.length} top1 · ${at(rs, 3)}/${rs.length} top3`;
  };
  console.log(`\n${label}hits ${at(rows, 1)}/${n} #1 · ${at(rows, 3)}/${n} top3 · ${at(rows, 5)}/${n} top5 · avg ${Math.round(rows.reduce((a, x) => a + x.ms, 0) / n)}ms/query${seg("plan")}${seg("find")}`);
  return at(rows, topN);
};

// Build the index once if it is missing (fixture projects only become runnable through this step)
if (!fs.existsSync(path.join(root, ".codeindex", "files.json"))) {
  spawnSync(process.execPath, [cli, "init", "--root", root, "--no-hook"], { encoding: "utf8" });
  console.log(`(built an index for ${root})`);
}

const learn = argv.includes("--learn");
let exitCode = 0;
const mapFile = path.join(root, ".codeindex", "map.md");
const backup = fs.existsSync(mapFile) ? fs.readFileSync(mapFile, "utf8") : null;

// --learn only makes sense for find cases (it teaches "question → file"; plan cases are already model translations)
const learnCases = cases.filter((c) => !(Array.isArray(c.probes) && c.probes.length));

try {
  // The --learn cold start deliberately skips the map (like a new project's first use of an index); the map opens after teaching
  const cold = runAll({ noMap: learn || argv.includes("--no-map") });
  const coldPass = report(cold, learn ? "[cold start] " : "");
  if (!learn) {
    console.log(coldPass === cold.length ? `PASS: ${cold.length}/${cold.length} within ${topN} steps` : `FAIL: ${cold.length - coldPass} case(s) outside the top ${topN}`);
    exitCode = coldPass === cold.length ? 0 : 1;
  } else {
    const fails = cold.filter((r) => !r.ok && r.mode === "find");
    const teach = (query, file, note) => spawnSync(process.execPath, [cli, "teach", query, file, note, "--root", root, "--no-usage"], { encoding: "utf8" });
    for (const f of fails) teach(f.query, [].concat(f.expect)[0], "row added after a cold-start failure in regress");
    console.log(`\nTaught ${fails.length} line(s); rerunning the same queries:`);
    const warm = runAll();
    const warmPass = report(warm, "[after teaching] ");
    const ok = warmPass === warm.length;
    console.log(ok ? `Loop closed: ${fails.length} map rows pulled every failure back into the top ${topN}` : `Loop not closed: ${warm.length - warmPass} still missing`);
    console.log(`(teach writes from this run were rolled back)`);
    exitCode = ok ? 0 : 1;
  }
} finally {
  if (backup !== null) fs.writeFileSync(mapFile, backup);
}
process.exit(exitCode);

