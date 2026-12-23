#!/usr/bin/env node
/**
 * Command-line entry point for collaborative dispatch (peer batch) — Node built-ins only (`fetch`), zero dependencies.
 *
 * Why it exists: the surface of a batch is a dozen-odd HTTP routes (`/api/peer/*`); hand-writing curl each time
 * both misses fields easily and can't be reused. This collapses "open a batch / add a step / check progress / rework / cancel / read the plan" into subcommands,
 * with argument names matching the engine fields one to one (`AddTaskInput` in `service.ts`, the validation in `routes/peer.ts`).
 *
 * Output discipline: human-readable by default (one line per step); `--json` prints the API response as-is, for programmatic use.
 * Any error exits non-zero with a one-line reason on stderr (the body of a 400 is the reason; don't swallow it).
 */
import process from "node:process";

const USAGE = `Usage: node peer.mjs <command> [arguments]

Read
  list   --owner <session id>                        which entry session this batch belongs to (the chat page reads by it)
  show   --owner <session id> [--batch <batch id>]    one line per step: status / agent / elapsed / attempts (without --batch it takes the latest batch)
  plan   --batch <batch id> [--path]                 read the task plan (division + progress + events) and write a copy to disk on the way

Write
  create --owner-agent <name> --owner-session <session id> --title <title> [--spec <absolute path to the shared requirements>]
  add    --batch <id> --agent <name> --title <title>
         [--goal <what this step should do>] [--accept <acceptance criteria>]
         [--deps <task id, task id>] [--session <sub-session id to reuse>] [--timeout-min <minutes>]
  artifact --batch <id> --task <id> --kind file --path <absolute path> [--min-bytes <n>]
           --kind text --message-id <id of the reply in that round>   |   --kind link --url <url>
  accept|reject|retry|extend|cancel|abandon --batch <id> --task <id> [--note <one line>]
  rework --batch <id> --task <id> --note <what to change> [--agent <who else should do it>]
  spec   --batch <id> [--path <new shared requirements path>]    shared requirements changed → version +1

Global
  --json     print the API JSON as-is
  Platform address: CYBER_AGENTS_API_BASE > CYBER_AGENTS_PORT > 12077 (the platform injects it, usually no need to pass)
`;

function parseArgs(argv) {
  const [command, ...rest] = argv;
  const flags = {};
  for (let i = 0; i < rest.length; i += 1) {
    const token = rest[i];
    if (!token.startsWith("--")) throw new Error(`unrecognized argument: ${token}`);
    const key = token.slice(2);
    const next = rest[i + 1];
    if (next === undefined || next.startsWith("--")) {
      flags[key] = true;
    } else {
      flags[key] = next;
      i += 1;
    }
  }
  return { command, flags };
}

function baseUrl() {
  const explicit = process.env.CYBER_AGENTS_API_BASE;
  if (explicit && explicit.trim()) return explicit.trim().replace(/\/+$/, "");
  const port = process.env.CYBER_AGENTS_PORT || "12077";
  return `http://127.0.0.1:${port}`;
}

async function call(method, path, body) {
  const response = await fetch(`${baseUrl()}${path}`, {
    method,
    ...(body === undefined ? {} : { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
  });
  const text = await response.text();
  let data;
  try {
    data = text ? JSON.parse(text) : {};
  } catch {
    data = { raw: text };
  }
  if (!response.ok) {
    // the body of a 400 is the reason (the Error.message the engine threw); throw it straight out, don't wrap it in another "request failed" layer.
    const reason = data?.error ?? data?.data?.error ?? data?.message ?? text;
    throw new Error(`${response.status} ${reason}`);
  }
  // platform success responses are all wrapped in `{data: ...}` (see `http.ts`); unwrap uniformly here so callers only see the business body.
  if (data && typeof data === "object" && "data" in data) return data.data;
  return data;
}

function need(flags, key) {
  const value = flags[key];
  if (typeof value !== "string" || !value.trim()) throw new Error(`missing --${key}`);
  return value.trim();
}

function duration(ms) {
  if (typeof ms !== "number" || !Number.isFinite(ms) || ms < 0) return "—";
  const sec = Math.max(1, Math.round(ms / 1000));
  if (sec < 60) return `${sec}s`;
  const min = Math.floor(sec / 60);
  if (min < 60) return sec % 60 ? `${min}m ${sec % 60}s` : `${min}m`;
  return `${Math.floor(min / 60)}h ${min % 60}m`;
}

function taskIdOf(flags) {
  return flags.task ?? flags.taskId ?? need(flags, "task");
}

function printRows(batch) {
  const rows = batch.rows ?? [];
  if (!rows.length) {
    console.log("(this batch has no steps yet)");
    return;
  }
  console.log(`${batch.title} · ${batch.doneCount}/${batch.total} done${batch.failedCount ? ` · ${batch.failedCount} unsuccessful` : ""}`);
  rows.forEach((row, index) => {
    const blocked = row.blockedBy ? `  ← waiting on "${row.blockedBy.title}"` : "";
    const artifact = row.artifact?.path ?? row.artifact?.url ?? (row.artifact?.messageId ? "(reply)" : "");
    const where = artifact ? `  → ${artifact}` : "";
    const fail = row.failureDetail ? `  （${row.failureDetail}）` : "";
    console.log(
      `${index + 1}. ${row.status.padEnd(9)} ${row.agent}  ${duration(row.elapsedMs)}  attempt ${row.attempts}  ${row.title}${blocked}${where}${fail}`,
    );
    console.log(`   task ${row.taskId} · session ${row.peerSessionId}`);
  });
}

async function main() {
  const argv = process.argv.slice(2);
  if (!argv.length || argv[0] === "--help" || argv[0] === "-h") {
    process.stdout.write(USAGE);
    return;
  }
  const { command, flags } = parseArgs(argv);
  const json = flags.json === true;
  const batchId = typeof flags.batch === "string" ? flags.batch : "";

  switch (command) {
    case "list": {
      const owner = need(flags, "owner");
      const data = await call("GET", `/api/peer/batches?ownerSessionId=${encodeURIComponent(owner)}`);
      if (json) return console.log(JSON.stringify(data, null, 2));
      const batches = data.batches ?? [];
      if (!batches.length) return console.log("(this session has never dispatched work)");
      for (const batch of batches) {
        console.log(`${batch.id}  ${batch.title}  ${batch.doneCount}/${batch.total}${batch.failedCount ? ` · ${batch.failedCount} unsuccessful` : ""}  ${batch.createdAt}`);
      }
      return;
    }
    case "get":
    case "show": {
      // there is no "batch detail" route: details can only be fetched from the originating session side (`GET /api/peer/batches?ownerSessionId=`),
      // so `show` needs `--owner`; without `--batch` it takes the latest batch (same rule as the UI).
      const owner = need(flags, "owner");
      const data = await call("GET", `/api/peer/batches?ownerSessionId=${encodeURIComponent(owner)}`);
      const batches = data.batches ?? [];
      const picked = batchId ? batches.find((item) => item.id === batchId) : batches.reduce((best, item) => (!best || item.createdAt > best.createdAt ? item : best), null);
      if (!picked) throw new Error(batchId ? `no batch ${batchId} under this session` : "this session has never dispatched work");
      if (json) return console.log(JSON.stringify(picked, null, 2));
      return printRows(picked);
    }
    case "plan": {
      const data = await call("GET", `/api/peer/batches/${encodeURIComponent(batchId)}/plan`);
      if (json) return console.log(JSON.stringify(data, null, 2));
      if (flags.path === true) return console.log(data.path);
      console.log(`(plan written to: ${data.path})\n`);
      return console.log(data.markdown);
    }
    case "brief": {
      // old name: the brief has been merged into the plan; equivalent to plan.
      const data = await call("GET", `/api/peer/batches/${encodeURIComponent(batchId)}/plan`);
      if (json) return console.log(JSON.stringify(data, null, 2));
      return console.log(data.markdown);
    }
    case "create": {
      const body = {
        ownerAgent: need(flags, "owner-agent"),
        ownerSessionId: need(flags, "owner-session"),
        title: need(flags, "title"),
        ...(typeof flags.spec === "string" ? { specPath: flags.spec } : {}),
      };
      const batch = await call("POST", "/api/peer/batches", body);
      if (json) return console.log(JSON.stringify(batch, null, 2));
      return console.log(`batch ${batch.id} (${batch.title}) created; shared requirements version v${batch.specVersion}`);
    }
    case "add": {
      const body = {
        title: need(flags, "title"),
        agent: need(flags, "agent"),
        ...(typeof flags.session === "string" ? { peerSessionId: flags.session } : {}),
        ...(typeof flags.deps === "string" ? { deps: flags.deps.split(",").map((item) => item.trim()).filter(Boolean) } : {}),
        ...(typeof flags.goal === "string" ? { goal: flags.goal } : {}),
        ...(typeof flags.accept === "string" ? { accept: flags.accept } : {}),
        ...(typeof flags["timeout-min"] === "string" ? { timeoutMs: Math.round(Number(flags["timeout-min"]) * 60000) } : {}),
      };
      const row = await call("POST", `/api/peer/batches/${encodeURIComponent(batchId)}/tasks`, body);
      if (json) return console.log(JSON.stringify(row, null, 2));
      return console.log(
        `${row.status === "queued" ? "queued (waiting on upstream)" : "dispatched"}: ${row.title} → ${row.agent}\ntask ${row.taskId} · session ${row.peerSessionId}`,
      );
    }
    case "artifact": {
      const kind = need(flags, "kind");
      const body = {
        kind,
        ...(typeof flags.path === "string" && kind === "file" ? { path: flags.path } : {}),
        ...(typeof flags["message-id"] === "string" && kind === "text" ? { messageId: flags["message-id"] } : {}),
        ...(typeof flags.url === "string" && kind === "link" ? { url: flags.url } : {}),
        ...(typeof flags["min-bytes"] === "string" ? { minBytes: Number(flags["min-bytes"]) } : {}),
      };
      const artifact = await call(
        "POST",
        `/api/peer/batches/${encodeURIComponent(batchId)}/tasks/${encodeURIComponent(taskIdOf(flags))}/artifacts`,
        body,
      );
      if (json) return console.log(JSON.stringify(artifact, null, 2));
      const where = artifact.path ?? artifact.url ?? artifact.messageId;
      return console.log(`${artifact.verified ? "verified" : `verification failed: ${artifact.verifyNote}`} · ${where}${artifact.sha256 ? ` · sha256 ${artifact.sha256.slice(0, 12)}` : ""}`);
    }
    case "rework": {
      const body = { note: need(flags, "note"), ...(typeof flags.agent === "string" ? { agent: flags.agent } : {}) };
      const data = await call("POST", `/api/peer/batches/${encodeURIComponent(batchId)}/tasks/${encodeURIComponent(taskIdOf(flags))}/rework`, body);
      if (json) return console.log(JSON.stringify(data, null, 2));
      return console.log(`reworked: ${data.row.title} → ${data.row.agent} (redone as well: ${data.redone.length ? data.redone.join(", ") : "no downstream"})`);
    }
    case "accept":
    case "reject":
    case "retry":
    case "extend":
    case "cancel":
    case "abandon": {
      const body = typeof flags.note === "string" ? { note: flags.note } : undefined;
      const data = await call(
        "POST",
        `/api/peer/batches/${encodeURIComponent(batchId)}/tasks/${encodeURIComponent(taskIdOf(flags))}/${command}`,
        body,
      );
      if (json) return console.log(JSON.stringify(data, null, 2));
      const row = data.row ?? data;
      return console.log(`${command} → ${row.status}${row.title ? ` · ${row.title}` : ""}`);
    }
    case "spec": {
      const data = await call("POST", `/api/peer/batches/${encodeURIComponent(batchId)}/spec`, typeof flags.path === "string" ? { path: flags.path } : {});
      if (json) return console.log(JSON.stringify(data, null, 2));
      return console.log(`shared requirements → v${data.specVersion}${data.specPath ? `: ${data.specPath}` : ""}`);
    }
    default:
      throw new Error(`unknown command: ${command} (see --help)`);
  }
}

main().catch((error) => {
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
  process.exit(1);
});
