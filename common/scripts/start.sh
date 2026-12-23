#!/usr/bin/env bash
# Quick start: compile and run API server in foreground (default port 12077)
#   common/scripts/start.sh [--port <port>]
set -euo pipefail
ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
cd "$ROOT_DIR"

PORT=""
while [[ $# -gt 0 ]]; do
  case "$1" in
    --port|-p)
      [[ $# -ge 2 ]] || { echo "用法: common/scripts/start.sh [--port <port>]" >&2; exit 2; }
      PORT="$2"; shift 2 ;;
    --port=*)
      PORT="${1#--port=}"; shift ;;
    -h|--help)
      echo "用法: common/scripts/start.sh [--port <port>]（默认端口 12077）"; exit 0 ;;
    *)
      echo "未知参数: $1" >&2; exit 2 ;;
  esac
done
if [[ -n "$PORT" ]]; then
  if [[ ! "$PORT" =~ ^[1-9][0-9]{0,4}$ ]] || [ "$PORT" -gt 65535 ]; then
    echo "[start.sh] 端口必须是 1–65535 的整数：$PORT" >&2
    exit 2
  fi
  export API_PORT="$PORT"
fi

echo "Building..."
npm run build 2>&1

echo "Starting API server..."
exec node dist/common/server/main.js
