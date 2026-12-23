#!/usr/bin/env node
// dispatch-agent — point-to-point messaging with other registered Agents (over the platform's local HTTP).
//
// Why Node and not bash: the Skill has to work on **the Linux dev runtime** and **the Windows desktop build** at once.
// The old dispatch.sh depended on `python3` (for JSON parsing/escaping) — not available in Git Bash, so Windows couldn't use it at all;
// while node is guaranteed on both (the platform injects the directory of the current node into the Agent shell's PATH, see server/platform.ts).
// So this uses Node built-ins only, zero third-party dependencies.
//
// Usage:
//   dispatch.mjs --list [--port P]
//   dispatch.mjs <agent> "<prompt>" [--timeout N] [--port P] [--json] [--abort-on-timeout]
//   dispatch.mjs <agent> --prompt-file <path> [options]   # body read from a file (use this when the body has newlines/quotes)
//   dispatch.mjs --session <id> "<prompt>" [options]      # continue an existing session (multiple rounds)
//
// Why --prompt-file exists: once the body is spliced into a command line you are betting on the caller shell's quoting and newline rules.
// Windows cmd treats a newline as a command separator and does not understand POSIX single quotes — that is exactly how platform delegations failed 191 times in a row on 2026-11-10.
// Write the body to disk and pass only the path: identical on both sides.
//
// How: POST /api/sessions → POST /api/sessions/:id/messages
//       → poll GET /api/sessions/:id until executionStatus is no longer running.
// Convention: session and state go to stderr; the reply body goes to stdout only (so it can be quoted directly).
import { readFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

const HELP = `Usage:
  dispatch.mjs --list
  dispatch.mjs <agent> "<prompt>" [--timeout N] [--port P] [--json] [--abort-on-timeout]
  dispatch.mjs <agent> --prompt-file <path> [options]
  dispatch.mjs --session <id> "<prompt>" [options]
  dispatch.mjs --session <id> --prompt-file <path> [options]
  dispatch.mjs --a2a <url> "<prompt>" [--timeout N] [--json]   # call an external A2A Agent (cross-platform / cross-machine)
  dispatch.mjs --a2a-card <url> [--json]                        # just look at an external Agent's Agent Card
Options:
  --list               list the Agents available on this platform (name + description + locked or not)
  --session <id>       continue an existing session (multi-round conversation)
  --a2a <url>          call an external A2A Agent (url = site root or agent-card.json)
  --a2a-card <url>     fetch and print an external Agent's Agent Card
  --prompt-file <path> read the body from a file (UTF-8; use it instead of "<prompt>" when the body has newlines/quotes)
  --timeout <seconds>  seconds to wait for completion (default 1800)
  --port <port>        platform port (default reads CYBER_AGENTS_API_BASE / listen.json, else 12077)
  --json               print structured JSON on stdout
  --abort-on-timeout   request the target to abort when the wait times out

Exit codes: 0 success · 1 failed/incomplete · 3 wait timed out (the target may still be running)
  -h, --help           show this help`;

/**
 * Read the body from `--prompt-file`.
 *
 * A failure must **report the error and exit**: sending an unreadable file as an empty body would
 * deliver an empty message to the target Agent while the platform records one "completed" run —
 * it would look like a success, which is much harder to trace than a plain failure.
 */
function readPromptFile(file) {
  try {
    return readFileSync(file, "utf8");
  } catch (error) {
    process.stderr.write(`Cannot read --prompt-file: ${file} (${error?.code ?? error?.message ?? error})\n`);
    process.exit(2);
  }
}

function usage(code = 2) {
  process.stderr.write(`${HELP}\n`);
  process.exit(code);
}

function parseArgs(argv) {
  const opts = {
    mode: "dispatch", agent: "", prompt: "", promptFile: "", session: "", a2aUrl: "",
    timeout: Number(process.env.DISPATCH_TIMEOUT ?? 1800), port: process.env.CYBER_AGENTS_PORT ?? "",
    json: false, abortOnTimeout: false, positionals: [],
  };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    const value = (name) => {
      if (i + 1 >= argv.length) { process.stderr.write(`Missing value for ${name}\n`); usage(); }
      return argv[++i];
    };
    if (a === "--list") opts.mode = "list";
    else if (a === "--a2a") { opts.mode = "a2a"; opts.a2aUrl = value("--a2a"); }
    else if (a === "--a2a-card") { opts.mode = "a2a-card"; opts.a2aUrl = value("--a2a-card"); }
    else if (a === "--session") opts.session = value("--session");
    else if (a === "--prompt-file") opts.promptFile = value("--prompt-file");
    else if (a === "--timeout") opts.timeout = Number(value("--timeout"));
    else if (a === "--port") opts.port = value("--port");
    else if (a === "--json") opts.json = true;
    else if (a === "--abort-on-timeout") opts.abortOnTimeout = true;
    else if (a === "-h" || a === "--help") usage(0);
    else if (a === "--") opts.positionals.push(...argv.slice(i + 1)), (i = argv.length);
    else if (a.startsWith("-") && a !== "-") { process.stderr.write(`Unknown argument: ${a}\n`); usage(); }
    else opts.positionals.push(a);
  }
  if (!Number.isFinite(opts.timeout) || opts.timeout <= 0) { process.stderr.write("--timeout must be a positive number\n"); usage(); }
  return opts;
}

/** Platform data root: CYBER_AGENTS_DATA > CYBER_AGENTS_HOME > each platform's default (aligned with server/data-home.ts). */
function dataRootCandidates() {
  const out = [];
  if (process.env.CYBER_AGENTS_DATA) out.push(process.env.CYBER_AGENTS_DATA);
  if (process.env.CYBER_AGENTS_HOME) out.push(process.env.CYBER_AGENTS_HOME);
  if (process.platform === "win32" && process.env.APPDATA) out.push(path.join(process.env.APPDATA, "cyber-agents-desktop"));
  if (process.platform === "darwin") out.push(path.join(os.homedir(), "Library", "Application Support", "cyber-agents-desktop"));
  out.push(path.join(os.homedir(), ".local", "share", "cyber-agents"));
  return out;
}

/** Resolve the platform base URL: --port > CYBER_AGENTS_API_BASE > CYBER_AGENTS_PORT > listen.json > 12077. */
function resolveBase(explicitPort) {
  if (explicitPort) return `http://127.0.0.1:${explicitPort}`;
  const apiBase = process.env.CYBER_AGENTS_API_BASE?.trim();
  if (apiBase) return apiBase.replace(/\/$/, "");
  for (const root of dataRootCandidates()) {
    try {
      const info = JSON.parse(readFileSync(path.join(root, "runtime", "listen.json"), "utf8"));
      if (info?.port) return `http://127.0.0.1:${info.port}`;
    } catch { /* next candidate */ }
  }
  return "http://127.0.0.1:12077";
}

async function request(url, init = {}, timeoutMs = 15_000) {
  const res = await fetch(url, { ...init, signal: AbortSignal.timeout(timeoutMs) });
  const text = await res.text();
  let body;
  try { body = text ? JSON.parse(text) : undefined; } catch { body = text; }
  return { status: res.status, body };
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const errText = (body) => (typeof body === "string" ? body : JSON.stringify(body ?? ""));

/**
 * Hint when dispatching with a display name: the server resolves a unique display name back to the
 * identity name (`agents.load()`), so dispatch normally just works; here we only say what to do when
 * several display names collide or on an older server, and never substitute the name ourselves.
 */
async function displayNameHint(base, agent) {
  if (!agent) return "";
  const { status, body } = await request(`${base}/api/agents`).catch(() => ({ status: 0, body: null }));
  if (status !== 200) return "";
  // Same comparison basis as the server: NFKC normalize + strip invisible chars + trim + case-insensitive.
  const key = (value) => String(value ?? "").normalize("NFKC").replace(/[\u200b-\u200f\u202a-\u202e\u2060-\u2064\ufeff]/g, "").trim().toLowerCase();
  const wanted = key(agent);
  const hit = (body?.data ?? []).filter((item) => key(item.displayName) === wanted);
  if (hit.length === 1) return `\nHint: "${agent}" is a display name; the identity name is "${hit[0].name}" (both work, the identity name is the safest).`;
  if (hit.length > 1) return `\nHint: "${agent}" is the display name of several Agents (${hit.map((item) => item.name).join(", ")}); use the identity name.`;
  return "";
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const base = resolveBase(opts.port);

  if (opts.mode === "list") {
    if (opts.positionals.length) { process.stderr.write("--list takes no positional arguments\n"); usage(); }
    const { status, body } = await request(`${base}/api/agents`).catch((e) => ({ status: 0, body: e.message }));
    if (status !== 200) { process.stderr.write(`✗ Cannot reach the platform ${base} (${status}): ${errText(body)}\n`); process.exit(1); }
    for (const a of body?.data ?? []) {
      // What is in parentheses is the display name for humans (stored in the Agent's own manifest); dispatch uses the identity name in front.
      const display = a.displayName && a.displayName !== a.name ? ` (${a.displayName})` : "";
      process.stdout.write(`- ${a.name ?? ""}${display}${a.locked ? " [locked]" : ""}  ${a.description ?? ""}\n`);
    }
    process.stderr.write("Hint: what is in parentheses is the display name (for humans). Dispatching with the identity name is safest; a display name also dispatches when it matches exactly one Agent.\n");
    return;
  }

  // External A2A Agent: discover the card / send a message. The real call happens on the platform side (/api/a2a/*); the script only does transport.
  if (opts.mode === "a2a" || opts.mode === "a2a-card") {
    const url = opts.a2aUrl;
    if (!url) { process.stderr.write("Missing A2A address\n"); usage(); }
    if (opts.mode === "a2a-card") {
      const { status, body } = await request(`${base}/api/a2a/card`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ url }) }).catch((e) => ({ status: 0, body: e.message }));
      if (status !== 200) { process.stderr.write(`✗ Failed to fetch the Agent Card (HTTP ${status}): ${errText(body)}\n`); process.exit(1); }
      const card = body?.data?.card ?? {};
      if (opts.json) { process.stdout.write(`${JSON.stringify({ endpoint: body?.data?.endpoint ?? null, card })}\n`); return; }
      process.stdout.write(`${card.name ?? "(unnamed)"}  ${card.version ? `v${card.version}` : ""}\n`);
      if (card.description) process.stdout.write(`${card.description}\n`);
      process.stdout.write(`endpoint: ${body?.data?.endpoint ?? url}\n`);
      for (const s of card.skills ?? []) process.stdout.write(`- ${s.id ?? s.name ?? ""}  ${s.description ?? s.name ?? ""}\n`);
      return;
    }
    if (opts.positionals.length !== 1) { process.stderr.write('Usage: dispatch.mjs --a2a <url> "<prompt>"\n'); usage(); }
    const [text] = opts.positionals;
    // The platform side folds the overall time limit into the polling; here we leave headroom for the HTTP request.
    const { status, body } = await request(`${base}/api/a2a/send`, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ url, text, totalTimeoutMs: opts.timeout * 1000 }),
    }, (opts.timeout + 30) * 1000).catch((e) => ({ status: 0, body: e.message }));
    const data = body?.data ?? {};
    if (status !== 200) {
      process.stderr.write(`✗ A2A call failed (HTTP ${status}): ${errText(body)}\n`);
      if (opts.json) process.stdout.write(`${JSON.stringify({ endpoint: url, state: "failed", text: "", error: errText(body) })}\n`);
      process.exit(1);
    }
    process.stderr.write(`a2a=${data.agentName ?? "?"} endpoint=${data.endpoint ?? url} state=${data.state}\n`);
    if (opts.json) {
      process.stdout.write(`${JSON.stringify({ endpoint: data.endpoint ?? url, agent: data.agentName ?? null, state: data.state, taskId: data.taskId ?? null, contextId: data.contextId ?? null, reply: data.text ?? "" })}\n`);
    } else if (data.text) {
      process.stdout.write(data.text.endsWith("\n") ? data.text : `${data.text}\n`);
    }
    if (data.state !== "completed" && data.state !== "message") process.exit(1);
    return;
  }

  let { agent, session } = opts;
  let prompt = opts.prompt;
  // The body has only two sources: a positional argument, or --prompt-file (mutually exclusive, never both).
  if (opts.promptFile) {
    prompt = readPromptFile(opts.promptFile);
    if (session) {
      if (opts.positionals.length !== 0) { process.stderr.write("Don't pass positional arguments as well when --prompt-file is given\n"); usage(); }
    } else if (opts.positionals.length === 1) {
      [agent] = opts.positionals;
    } else {
      usage();
    }
  } else if (session) {
    if (opts.positionals.length !== 1) { process.stderr.write('Usage: dispatch.mjs --session <id> "<prompt>"\n'); usage(); }
    [prompt] = opts.positionals;
  } else {
    if (opts.positionals.length !== 2) usage();
    [agent, prompt] = opts.positionals;
  }
  if (prompt.trim() === "") { process.stderr.write("The body is empty: neither the positional argument nor --prompt-file gave any content\n"); usage(); }

  let sid = session;
  if (!sid) {
    const { status, body } = await request(`${base}/api/sessions`, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ agent }),
    }).catch((e) => ({ status: 0, body: e.message }));
    sid = body?.data?.id ?? "";
    if (status !== 200 && status !== 201 || !sid) {
      const hint = await displayNameHint(base, agent);
      process.stderr.write(`✗ Failed to create a session (agent=${agent}): ${errText(body)}${hint}\n`);
      if (opts.json) process.stdout.write(`${JSON.stringify({ sessionId: null, agent, state: "failed", reply: "", error: `session creation failed: ${errText(body)}` })}\n`);
      process.exit(1);
    }
  }
  process.stderr.write(`session=${sid} agent=${agent || "?"}\n`);

  const posted = await request(`${base}/api/sessions/${sid}/messages`, {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ prompt }),
  }).catch((e) => ({ status: 0, body: e.message }));
  if (posted.status !== 202 && posted.status !== 200) {
    process.stderr.write(`✗ Failed to send the message (HTTP ${posted.status}): ${errText(posted.body)}\n`);
    if (opts.json) process.stdout.write(`${JSON.stringify({ sessionId: sid, agent, state: "failed", reply: "", error: `HTTP ${posted.status}: ${errText(posted.body)}` })}\n`);
    process.exit(1);
  }

  const deadline = Date.now() + opts.timeout * 1000;
  let detail = {};
  let state = "";
  let agentName = "";
  for (;;) {
    detail = await request(`${base}/api/sessions/${sid}`).then((r) => r.body?.data ?? {}).catch(() => ({}));
    state = detail.executionStatus ?? "";
    agentName = detail.agent ?? "";
    if (state !== "running") break;
    if (Date.now() >= deadline) {
      process.stderr.write(`✗ Timed out (${opts.timeout}s): the target Agent is still running (session=${sid})\n`);
      if (opts.abortOnTimeout) {
        await request(`${base}/api/sessions/${sid}/abort`, { method: "POST" }).catch(() => undefined);
        process.stderr.write(`  Abort requested (session=${sid})\n`);
      } else {
        process.stderr.write(`  The task is still running in the background; continue later with --session ${sid} to follow up / get the reply\n`);
      }
      if (opts.json) process.stdout.write(`${JSON.stringify({ sessionId: sid, agent: agentName || agent, state: "timeout", reply: "", error: `wait timed out after ${opts.timeout}s` })}\n`);
      // Timeout uses its own exit code 3: the caller (such as the peer panel of a background job) must be able to tell
      // "hit the time limit" apart from "really failed", otherwise one message like "the run failed (exit code 1)" conflates two different things.
      process.exit(3);
    }
    await sleep(2000);
  }

  const messages = Array.isArray(detail.messages) ? detail.messages : [];
  let reply = "";
  let errorMessage = detail.lastError ?? "";
  if (state === "succeeded") {
    // Match this round's user message executionId exactly; if there is none, only fall back to the case of "no executionId",
    // and never fall back to an older reply (otherwise a historical result would be taken as this round's result).
    let exid;
    for (let i = messages.length - 1; i >= 0; i -= 1) {
      if (messages[i]?.role === "user") { exid = messages[i].executionId; break; }
    }
    if (exid) {
      for (let i = messages.length - 1; i >= 0; i -= 1) {
        const m = messages[i];
        if (m?.role === "assistant" && m.executionId === exid) { reply = m.text ?? ""; break; }
      }
    } else {
      for (let i = messages.length - 1; i >= 0; i -= 1) {
        const m = messages[i];
        if (m?.role === "assistant" && m.text) { reply = m.text; break; }
      }
    }
  }

  process.stderr.write(`state=${state} agent=${agentName || agent} session=${sid}\n`);
  if (opts.json) {
    process.stdout.write(`${JSON.stringify({ sessionId: sid, agent: agentName || agent, state, reply, error: errorMessage || null })}\n`);
  } else if (reply) {
    process.stdout.write(reply.endsWith("\n") ? reply : `${reply}\n`);
  }
  if (state !== "succeeded") process.exit(1);
}

main().catch((e) => { process.stderr.write(`✗ ${e?.stack ?? e}\n`); process.exit(1); });
