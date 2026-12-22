#!/usr/bin/env bash
# dispatch-agent — the bash entry point (for Unix/Git Bash habits). The real implementation is in dispatch.mjs (zero dependencies, cross-platform).
#
# Why so thin: the old version wrote all the logic in bash and used python3 — Git Bash doesn't have it, so Windows couldn't use it at all.
# Now the logic lives only in .mjs; this script just **finds node** and execs over to it.
#
# node resolution order: $NODE > node on PATH > the platform-bundled $ROOT/node/node(.exe) (the Windows fallback).
set -euo pipefail
DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
NODE_BIN="${NODE:-node}"
if ! command -v "$NODE_BIN" >/dev/null 2>&1; then
  for candidate in "${ROOT:-}/node/node.exe" "${ROOT:-}/node/node"; do
    [ -n "${ROOT:-}" ] && [ -x "$candidate" ] && NODE_BIN="$candidate" && break
  done
fi
if ! command -v "$NODE_BIN" >/dev/null 2>&1; then
  echo "✗ Cannot find node (set $NODE or put node on PATH)" >&2
  exit 1
fi
exec "$NODE_BIN" "$DIR/dispatch.mjs" "$@"
