# Review an agent memory

From the [example 04 directory](../../) run

```sh
uv run demo --example memory
```

**npm until approval, then pnpm**

## Create a working copy

Both the command above and `uv run demo --all` use temporary directories. To keep edits between commands, run this once from the example 04 directory.

```sh
uv run vault-memory init
```

This copies the sample notes to `working/memory/`. Read the proposal before approving it. The first recall should return npm and the second should return pnpm with the CI evidence.

```sh
uv run vault-memory list
uv run vault-memory recall --project shop
cat working/memory/Memory/pnpm.md
uv run vault-memory approve pnpm
uv run vault-memory recall --project shop
uv run vault-memory history pnpm
uv run vault-memory propose frozen --project shop --replaces pnpm \
  --instruction 'Use pnpm test after a frozen install.' --evidence 'See the CI configuration.'
uv run vault-memory reject frozen
```

## How the query reads the note

The CLI and [browser playground](https://johnymontana.github.io/relate-examples/04-markdown/playground/#memory) map the opening paragraph to `instruction` and the `## evidence` section to `evidence`. To run [recall.cypher](recall.cypher) yourself, pass that mapping to Relate.

```sh
relate query -d working/memory --read-only --mode table \
  --markdown-body-properties 'body;Memory=instruction,evidence' \
  --param 'scope="shop"' "$(cat examples/04-reviewable-memory/recall.cypher)"
```

The query checks scope and acceptance on both ends. The Python wrapper also checks for conflicting accepted replacements and cycles before recall. History is bounded at eight hops. Validation follows well-formed `[[Memory/id]]` entries between accepted memories in this project. It skips unknown IDs, out-of-scope targets and unaccepted notes. Check those references separately before using the vault.

In the browser, accept pnpm and run **History** to compare the new evidence with the previous instruction. [Conflicts](conflicts.cypher) finds competing replacements for the same instruction.

## Compare scope and conflict handling

The [conflict exercise](https://johnymontana.github.io/relate-examples/04-markdown/playground/?exercise=conflict) starts with pnpm approved. **Omit inner scope** lets an unrelated docs instruction hide it. Return to **Recall** and compare these two edits, using **Reset** between them.

| Edit to `Memory/draft.md` | What Bun replaces | Recall | Conflicts |
| --- | --- | --- | --- |
| Change only `status` to `accepted` | pnpm | Bun | 0 |
| Choose **Accept Bun for the same job** | cli (npm) | Bun and pnpm | 1 |

The manual edit extends the replacement chain. The shortcut also redirects `REPLACES` from `[[Memory/pnpm]]` to `[[Memory/cli]]`, so two accepted instructions now replace npm.

The last step of `uv run demo --example memory` applies the shortcut in a temporary copy. Compare the pair under `conflicts` with the CLI refusal under `blocked`. In a working vault, review the competing changes and keep only the intended replacement accepted.

## A project instruction for a coding agent

After initializing the working copy, try this in an `AGENTS.md` for a disposable checkout. Run from the example 04 directory.

> Before testing shop, run `uv run vault-memory recall --project shop`. Check the cited evidence against the current repository. If they disagree, flag the discrepancy and propose a change for human review. Leave approval to the reviewer.

`recall` determines which instructions qualify. Anyone with write access to the files can edit an approval line. In a shared project, have the agent read a reviewed revision and enforce write permissions separately.
