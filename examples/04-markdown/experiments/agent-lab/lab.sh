#!/usr/bin/env bash
# Usage: bash lab.sh /path/to/agent-lab/agent-lab
# The launcher supplies its usual container isolation. No provider keys or host mounts.
set -euo pipefail
launcher=${1:?Pass the path to the agent-lab launcher}
launcher="$(cd "$(dirname "$launcher")" && pwd)/$(basename "$launcher")"
cd "$(dirname "$0")/../../examples/01-fundamentals"
image=relate-markdown-lab:1.7.0
docker build -t "$image" - <<'DOCKER'
FROM python:3.13-slim-trixie
ARG TARGETARCH
ADD https://github.com/relatedb/relate/releases/download/v1.7.0/relate-linux-${TARGETARCH} /usr/local/bin/relate
RUN case "$TARGETARCH" in \
    arm64) sha=92b8f4236cc878a214eee591e9c483e9b78ca74d15d32ebbe9e27c11af8c7024 ;; \
    amd64) sha=9568b11f59f7755b77d0d4cb631d221cddedec65c47a3e3d287fa5d2dd5ca1e1 ;; \
    *) exit 1 ;; esac && \
    echo "$sha  /usr/local/bin/relate" | sha256sum -c - && \
    chmod 755 /usr/local/bin/relate && useradd -m agent
USER agent
WORKDIR /home/agent
RUN relate --version
DOCKER
empty=$(mktemp)
trap 'rm -f "$empty"' EXIT
lab() {
  env -i PATH="$PATH" HOME="$HOME" AGENT_LAB_IMAGE="$image" AGENT_LAB_ENV_FILE="$empty" "$launcher" shell "$@"
}
# Pass only the sample Markdown and query across the container boundary.
python3 -c 'import json, pathlib
vault=pathlib.Path("vault")
print(json.dumps({str(p.relative_to(vault)):p.read_text() for p in vault.rglob("*.md")}))' |
lab -c 'set -eu; relate --version; python -c "import json, pathlib, sys
for path, text in json.load(sys.stdin).items():
    p = pathlib.Path(path)
    p.parent.mkdir(exist_ok=True)
    p.write_text(text)"
relate query -d . --snapshot-format markdown --read-only --mode jsonl "$1"
test ! -e .relate' lab "$(cat stale.cypher)"
lab -c 'test ! -e Runbook/retry.md && echo "Fresh workspace verified"' </dev/null
