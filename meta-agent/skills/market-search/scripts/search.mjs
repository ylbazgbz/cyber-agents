#!/usr/bin/env node
/**
 * Search the market for Agents: one command gets "name / slug / category / installed or not / free or not / one line".
 *
 * Address: --base > CYBER_AGENTS_API_BASE > http://127.0.0.1:12077 (on the desktop build with a random port, use --base or the env var).
 * Exit codes: 0 has results (including 0 items), 1 the call failed (market disabled, unreachable, upstream error), 2 bad arguments.
 */
import { readFileSync } from "node:fs";

const argv = process.argv.slice(2);
const flag = (name) => {
  const i = argv.indexOf(name);
  if (i < 0) return undefined;
  const value = argv[i + 1];
  argv.splice(i, 2);
  return value;
};

const base = (flag("--base") ?? process.env.CYBER_AGENTS_API_BASE ?? defaultBase()).replace(/\/+$/, "");
const limit = Number(flag("--limit") ?? 8);
const category = flag("--category");
const tag = flag("--tag");
const sort = flag("--sort") ?? "hot";
const query = argv.join(" ").trim();

function defaultBase() {
  // The service writes its listen address into <data-root>/runtime/listen.json; on Linux/macOS the data root is ~/.local/share/cyber-agents.
  const home = process.env.HOME ?? process.env.USERPROFILE ?? "";
  const candidates = [
    `${home}/.local/share/cyber-agents/runtime/listen.json`,
    process.env.APPDATA ? `${process.env.APPDATA}/cyber-agents/runtime/listen.json` : "",
  ].filter(Boolean);
  for (const file of candidates) {
    try {
      const info = JSON.parse(readFileSync(file, "utf8"));
      const port = info.port ?? info.PORT ?? info.httpPort;
      if (port) return `http://127.0.0.1:${port}`;
    } catch {
      /* unreadable, try the next one */
    }
  }
  return "http://127.0.0.1:12077";
}

if (!query && !category && !tag) {
  console.error("Usage: search.mjs <keyword> [--limit 8] [--category office] [--tag drawing] [--sort hot|new] [--base URL]");
  process.exit(2);
}

const qs = new URLSearchParams({ sort });
if (query) qs.set("q", query);
if (category) qs.set("category", category);
if (tag) qs.set("tag", tag);

let payload;
try {
  const res = await fetch(`${base}/api/market/agents?${qs}`);
  payload = await res.json().catch(() => null);
  if (!res.ok) {
    const code = payload?.data?.code ?? payload?.code ?? res.status;
    const message = payload?.data?.error ?? payload?.data?.message ?? payload?.error ?? `HTTP ${res.status}`;
    console.error(`Search failed (${code}): ${message}`);
    if (String(code).includes("market_disabled")) console.error("The market is switched off in settings: Settings -> Agent Market -> enable the market.");
    process.exit(1);
  }
} catch (error) {
  console.error(`Cannot reach the platform service ${base}: ${error instanceof Error ? error.message : error}`);
  process.exit(1);
}

const data = payload?.data ?? payload ?? {};
const items = Array.isArray(data.items) ? data.items.slice(0, limit) : [];
if (!items.length) {
  console.log(`No match (keyword "${query || category || tag}"). Try a shorter keyword, or browse the categories: /api/market/categories`);
  process.exit(0);
}

const money = (item) => (item.free || !item.priceCents ? "free" : `¥${(item.priceCents / 100).toFixed(2)}`);
for (const item of items) {
  const installed = item.installed?.installedName ? `installed: ${item.installed.installedName}` : "not installed";
  const summary = String(item.summary ?? "").replace(/\s+/g, " ").slice(0, 60);
  console.log(`- ${item.title}（${item.slug}）｜${item.categoryName ?? "uncategorized"}｜${money(item)}｜${installed}｜${summary}`);
}
if (data.stale) console.log(`! Cannot reach the market; this is the last snapshot (${data.fetchedAt ?? "time unknown"}) and may be out of date.`);
if (data.nextCursor) console.log(`(there is more: add --limit ${limit * 2}, or use a more precise keyword)`);
