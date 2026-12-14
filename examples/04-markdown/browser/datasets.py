"""Build the playground from the same Markdown and Cypher as the CLI."""

import json
from pathlib import Path
from tempfile import TemporaryDirectory

from relate_markdown_examples.project import project
from relate_markdown_examples.store import ROOT, files, folder, query


def build():
    with TemporaryDirectory() as tmp:
        projection = Path(tmp) / "okf"
        project("okf", folder(6) / "acme_retail", projection)
        projected = files(projection)

    def data(key, title, hint, notes, queries):
        return {
            "id": key,
            "title": title,
            "hint": hint,
            "files": notes,
            "queries": queries,
        }

    def first(notes, path):
        return {path: notes[path], **notes}

    notes = files(folder(1) / "vault")
    cases = [
        data(
            "runbook",
            "Runbook",
            "Change queue to outbox in the USES link, then run the query again.",
            first(notes, "Runbook/retry.md"),
            {
                "Stale runbooks": query(1, "stale"),
                "Missing or inactive": query(1, "missing"),
            },
        ),
        data(
            "context",
            "Architecture",
            "Which decision applies to Exporter? Make ADR-19 accepted and inspect the assumptions in this one-hop replacement query.",
            first(files(folder(2) / "vault"), "Decision/ADR-12.md"),
            {
                "Applicable decision": query(2, "context").replace(
                    "$component", "'Exporter'"
                ),
                "Alternatives": query(2, "alternatives"),
            },
        ),
        data(
            "memory",
            "Memory",
            "Change the pnpm note from proposed to accepted. Run again to see the new command and evidence.",
            first(files(folder(4) / "vault"), "Memory/pnpm.md"),
            {
                "Recall": query(4, "recall").replace("$scope", "'shop'"),
                "History": query(4, "history").replace("$id", "'pnpm'"),
            },
        ),
        data(
            "links",
            "Link syntax",
            "Compare a list, a scalar and a body link. Change Guide to a missing name to make a stub.",
            {
                "Note/Example.md": '---\ntype: Note\nLINKS: ["[[Note/Guide]]"]\nscalar: "[[Note/Guide]]"\n---\nSee [[Note/Guide]].\n',
                "Note/Guide.md": "---\ntype: Note\n---\nOriginal guide.\n",
            },
            {
                "Inspect": "MATCH (a:Note {name:'Example'})\nOPTIONAL MATCH (a)-[:LINKS]->(b)\nRETURN a.scalar, a.body, b.name, b.body LIMIT 10"
            },
        ),
        data(
            "okf",
            "OKF",
            "These are projected Acme Retail notes. Which documents cite a retired metric? Inspect their source paths.",
            first(
                projected,
                next(
                    k
                    for k, v in projected.items()
                    if 'path: "metrics/gross-margin.md"' in v
                ),
            ),
            {
                "Retired metrics": query(6, "retired"),
                "Shared policy": query(6, "shared"),
            },
        ),
    ]
    for case in cases:
        case["queries"]["All links"] = (
            "MATCH (a)-[r]->(b)\nRETURN coalesce(a.path,a.name) AS source, type(r) AS link,\n       coalesce(b.path,b.name) AS target ORDER BY source,link,target LIMIT 30"
        )
        case["queries"]["Note contents"] = (
            "MATCH (n) RETURN labels(n)[0] AS folder, n.name AS note,\ncoalesce(n.instruction,n.body) AS text ORDER BY note LIMIT 20"
        )
    return cases


if __name__ == "__main__":
    (ROOT / "docs/playground/datasets.json").write_text(
        json.dumps(build(), indent=2, ensure_ascii=False) + "\n", encoding="utf-8"
    )
