# Which context helps a coding agent?

## Reproduce the isolation check

Install Docker and clone [agent-lab](https://github.com/johnymontana/agent-lab) alongside this checkout. From the example 04 directory run

```sh
bash experiments/agent-lab/lab.sh ../../../agent-lab/agent-lab
```

This builds a minimal Linux image with a checksum-verified Relate 1.6.0 CLI. It sends the three runbook notes through stdin and runs the query with `agent-lab shell`. On arm64 the first container returned `{"runbook":"retry","uses":"queue","replacement":"outbox","guidance":"Commit the event and the payment in the same transaction."}`. A second invocation printed `Fresh workspace verified`. This checks reproducibility and isolation. Neither invocation uses a model or a provider key.

## Optional controlled comparison

```sh
uv run experiments/agent-lab/compare.py --self-test
uv run experiments/agent-lab/compare.py --prepare working/trials
```

Each folder contains the same task and a deliberately broken map exporter. `code` has those files alone. `instructions` adds AGENTS.md. `records` also has the decision vault. `query` adds the Cypher files and retrieval instructions. Use a fresh workspace per trial with only its own folder visible. Give all conditions the same tools, including Relate. Keep this repository, the answer key, chat history and other trials out of the workspace.

To run a model study, use your own agent runner in a fresh sandbox. Prompt it with task.txt, record the final JSON outside its workspace and repeat with the same model, settings and budget. Randomize condition order. Attach optional measured `elapsed_s`, `tokens`, `tool_calls` and `files_read` to each JSON record. Leave missing metrics out. Model calls may cost money. The scripts here only prepare inputs and score saved responses.

```sh
uv run experiments/agent-lab/compare.py --score working/answers/*.json
```

The scorer checks stated strategy, citation, use of the retired decision and test name. A missing citation is expected when no records were supplied. Review patches separately. Check that changing tile A preserves B, that new tiles are added, that neither input mutates and that the patch works offline. The scorer never executes generated code. Compare task correctness separately from attribution. No model outcomes are claimed here.
