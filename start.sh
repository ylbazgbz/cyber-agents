#!/usr/bin/env bash
# Cyber Agents 快速启动（项目根）。源码检出处与发行包（payload）两种落点通用。
#
#   ./start.sh                     起服务并打开浏览器
#   ./start.sh --port 8093         指定端口（等价 API_PORT=8093）
#   ./start.sh --no-browser        只起服务，打印 URL（服务器 / 容器 / 端口转发）
#   ./start.sh stop                停止
#   ./start.sh status              看状态
#   ./start.sh restart             重启
#   ./start.sh --port 8093 --no-browser
#
# 落点判定：有 tsconfig.json 即源码检出 —— 与 common/scripts/payload-guard.mjs 的
# CHECKOUT_MARKERS（`common/server/data-home.ts` 的 isSourceCheckout 同判据）一致。
# 两种落点的差别只有两处：
#   - 启动器位置：源码检出是 common/bin/cyber-agents，发行包是 bin/cyber-agents。
#   - 要不要先装依赖：只有源码检出需要（发行包的依赖随包发布，见 common/scripts/release.mjs）。
# 真正的启停在 common/scripts/server.mjs（跨平台）。环境变量：API_PORT（默认 12077）、CYBER_AGENTS_HOME。
set -euo pipefail

ROOT="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
cd "$ROOT"

usage() {
  echo "用法: ./start.sh [--port <port>] [--no-browser] [start|stop|status|restart]"
}

# `--port <n>` / `-p <n>` / `--port=<n>` → API_PORT（server.mjs 读它）。
# `--port` 可以放在任意位置，其余参数原样留给启动器。这里只做参数解析，不改变 server.mjs 的语义。
PORT=""
ARGS=()
while [[ $# -gt 0 ]]; do
  case "$1" in
    --port|-p)
      [[ $# -ge 2 ]] || { echo "[start.sh] $1 需要一个端口号" >&2; exit 2; }
      PORT="$2"; shift 2 ;;
    --port=*)
      PORT="${1#--port=}"; shift ;;
    -p=*)
      PORT="${1#-p=}"; shift ;;
    -h|--help)
      usage; exit 0 ;;
    *)
      ARGS+=("$1"); shift ;;
  esac
done

if [[ -n "$PORT" ]]; then
  if [[ ! "$PORT" =~ ^[1-9][0-9]{0,4}$ ]] || [ "$PORT" -gt 65535 ]; then
    echo "[start.sh] 端口必须是 1–65535 的整数：$PORT" >&2
    exit 2
  fi
  export API_PORT="$PORT"
fi

if [[ ${#ARGS[@]} -gt 0 ]]; then set -- "${ARGS[@]}"; else set --; fi

if [[ -f "$ROOT/tsconfig.json" ]]; then
  LAUNCHER="$ROOT/common/bin/cyber-agents"

  # 依赖是否就绪，判断口径与 common/scripts/server.mjs 一致：看 node_modules 里的内容指纹
  # （package.json + lock 的 sha256），不是时间戳。用 node 算，不依赖 GNU sha256sum（macOS 默认没有）。
  deps_ok() { # $1 目录
    local dir="$1" stamp="$1/node_modules/.deps-fingerprint"
    [[ -d "$dir/node_modules" && -f "$stamp" ]] || return 1
    local now
    now="$(node -e '
      const { createHash } = require("node:crypto");
      const { readFileSync } = require("node:fs");
      const path = require("node:path");
      const dir = process.argv[1];
      const hash = createHash("sha256");
      ["package.json", "package-lock.json"].forEach((file, index) => {
        if (index > 0) hash.update("\0");
        try { hash.update(readFileSync(path.join(dir, file))); } catch {}
      });
      process.stdout.write(hash.digest("hex"));
    ' "$dir")"
    [[ "$now" == "$(cat "$stamp")" ]]
  }

  # stop/status/restart 不需要依赖，直接透传。
  case "${1:-}" in
    stop|status|restart) exec bash "$LAUNCHER" "$@" ;;
  esac

  if ! deps_ok "$ROOT" || ! deps_ok "$ROOT/common/ui"; then
    echo "[start.sh] 依赖缺失或已过期，先安装…"
    bash "$ROOT/common/scripts/install.sh"
  fi
else
  # 发行包：依赖随包发布，不装；启动器在 bin/cyber-agents（stop/status/restart 也由它处理）。
  LAUNCHER="$ROOT/bin/cyber-agents"
fi

[[ -f "$LAUNCHER" ]] || { echo "[start.sh] 安装不完整：找不到启动器 $LAUNCHER" >&2; exit 1; }
exec bash "$LAUNCHER" "$@"
