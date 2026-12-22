#!/usr/bin/env bash
# Single source of truth for the Meta-Agent's runtime config
export AGENT_MODEL="${AGENT_MODEL:-mimo-v2.5}"
export AGENT_TIMEOUT="${AGENT_TIMEOUT:-3600}"
export AGENT_CLI_TEMPLATE="${AGENT_CLI_TEMPLATE:-claude -p {prompt} --model {model} --dangerously-skip-permissions --max-turns 100}"
export AGENT_RESUME_FLAG="${AGENT_RESUME_FLAG:---resume}"
