#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
if [[ -f ../../scripts/env.sh ]]; then source ../../scripts/env.sh; fi
unset UV_PROJECT_ENVIRONMENT
export RELATE_TELEMETRY=off RELATE_AGENT_MODE=0 RELATE_MAX_ROWS=0
mkdir -p out
uv run --locked pytest -q
uv run --locked demo --all > out/examples.txt
uv run --locked experiments/agent-lab/compare.py --self-test
node examples/10-browser-wasm/demo.mjs > out/wasm.txt
diff -u expected/wasm.txt out/wasm.txt
if git ls-files --error-unmatch -- run.sh >/dev/null 2>&1; then python3 browser/site.py; fi
