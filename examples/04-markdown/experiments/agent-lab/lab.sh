#!/usr/bin/env bash
# Usage: bash lab.sh /path/to/agent-lab/agent-lab
# The launcher supplies its usual container isolation. No provider keys or host mounts.
set -euo pipefail
launcher=${1:?Pass the path to the agent-lab launcher}
launcher="$(cd "$(dirname "$launcher")" && pwd)/$(basename "$launcher")"
cd "$(dirname "$0")/../../examples/01-fundamentals"
image=relate-markdown-lab:1.6.0
docker build -t "$image" - <<'DOCKER'
FROM python:3.13-slim-trixie
ARG TARGETARCH
ADD https://github.com/relatedb/relate/releases/download/v1.6.0/relate-linux-${TARGETARCH} /usr/local/bin/relate
RUN case "$TARGETARCH" in \
    arm64) sha=166cdc73305e44ec147217394dba749cb5d70b38be22118ade14ad6459ca4193 ;; \
    amd64) sha=b4c5e0884d93d4ecc4af15e4e618dc3750814c7861f021aa60dcf13b7ff90c93 ;; \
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
