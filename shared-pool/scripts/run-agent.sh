#!/usr/bin/env bash
set -euo pipefail
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
source "$SCRIPT_DIR/env.sh"
AGENT_DIR="$(dirname "$SCRIPT_DIR")"
prompt="${*:-Run the current task}"
exec claude -p "$prompt" --model "$AGENT_MODEL" --add-dir "$AGENT_DIR"
