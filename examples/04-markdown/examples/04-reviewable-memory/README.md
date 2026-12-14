# Review an agent memory

From the [example 04 directory](../../) run

```sh
uv run demo --example memory
```

**npm until approval, then pnpm**

Try a persistent working copy. Initialize once. Read the note before approving. The demo command above simulates that review in a temporary folder.

```sh
uv run vault-memory init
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

[Recall](recall.cypher) checks scope and acceptance on both ends. The CLI maps sections via `--markdown-body-properties 'body;Memory=instruction,evidence'` and checks for conflicting accepted replacements and cycles before recall. History is bounded at eight hops. Review malformed links separately. This is a single-user teaching example. Use permissions, human approval and separate storage for private scopes in a real system.

## A project instruction for a coding agent

After initializing the working copy, try this in an `AGENTS.md` for a disposable checkout. Run from the example 04 directory.

> Before testing shop, run `uv run vault-memory recall --project shop`. Check the cited evidence against the current repository. If they disagree, flag the discrepancy and propose a change for human review. Leave approval to the reviewer.

`recall` determines which instructions qualify. Anyone with write access to the files can edit an approval line. In a shared project, have the agent read a reviewed revision and enforce write permissions separately.
