"""Build the playground from the same Markdown and Cypher as the CLI."""

import json
from pathlib import Path
from tempfile import TemporaryDirectory

from relate_markdown_examples.memory import bun_edit
from relate_markdown_examples.project import project
from relate_markdown_examples.store import ROOT, files, folder, query


def build():
    source = folder(6) / "acme_retail"
    with TemporaryDirectory() as tmp:
        projection = Path(tmp) / "okf"
        paths = project("okf", source, projection)
        projected = files(projection)

    def data(key, title, hint, notes, focus, queries, **extra):
        return dict(id=key, title=title, hint=hint, files={focus: notes[focus], **notes},
                    queries=queries, **extra)

    def change(label, path, before, after):
        return dict(label=label, path=path, before=before, after=after)

    retry = "Runbook/retry.md"
    coverage = "Test/Coverage.md"
    example = "Note/Example.md"
    scalar = 'RELATED: "[[Note/Guide]]"'
    legacy = next(k for k, path in paths.items() if path == "metrics/gross-margin-legacy.md")
    size = """MATCH (n)
OPTIONAL MATCH (n)-[r]->()
RETURN count(DISTINCT n) AS notes, count(r) AS links"""
    cases = [
        data(
            "runbook", "Runbook",
            "Run Stale runbooks. Under Trace matching links, select SUPERSEDES to see the source. Then try Use outbox and run again.",
            files(folder(1) / "vault"), retry,
            {
                "Stale runbooks": query(1, "stale"),
                "Missing or inactive": query(1, "missing"),
                "Check every target": query(1, "targets"),
                "Inconsistent status": query(1, "inconsistent"),
            },
            changes=[
                change("Mark queue accepted", "Decision/queue.md", "status: superseded", "status: accepted"),
                change("Use outbox", retry, "[[Decision/queue]]", "[[Decision/outbox]]"),
                change("Add a broken link", retry, "USES:\n", 'USES:\n  - "[[Decision/queu]]"\n'),
            ],
        ),
        data(
            "links", "Link syntax",
            "Inspect links counts only the list. Change RELATED from a single value to a list and compare Inspect links with Inspect properties.",
            {
                example: f'---\ntype: Note\nLINKS: ["[[Note/Guide]]"]\n{scalar}\n---\nSee [[Note/Guide]] and [the guide](Guide.md).\n',
                "Note/Guide.md": "---\ntype: Note\n---\nOriginal guide.\n",
            }, example,
            {
                "Inspect links": """MATCH (a:Note {name:'Example'})-[r]->(b)
RETURN type(r) AS relationship, b.name AS target
ORDER BY relationship LIMIT 10""",
                "Inspect properties": """MATCH (a:Note {name:'Example'})
RETURN a.RELATED AS scalar, a.body AS body LIMIT 10""",
                "Count notes and links": size,
            },
            changes=[change("Make RELATED a list", example, scalar, 'RELATED: ["[[Note/Guide]]"]')],
        ),
        data(
            "context", "Architecture",
            "Run Applicable decision and expand Trace matching links. Remove VERIFIES and rerun. Compare the remaining path with Requirements without tests.",
            files(folder(2) / "vault"), "Decision/ADR-12.md",
            {
                "Applicable decision": query(2, "context").replace("$component", "'Exporter'"),
                "Requirements without tests": query(2, "untested"),
                "Alternatives": query(2, "alternatives"),
            },
            changes=[change("Remove VERIFIES", coverage, 'VERIFIES: ["[[Requirement/Offline]]"]\n', "")],
        ),
        data(
            "okf", "OKF",
            "Run Retired metrics, then mark the old formula stable. This Python projection is a separate copy. Rebuild locally to pick up changes to the original files.",
            projected, legacy,
            {
                "Retired metrics": query(6, "retired"),
                "Shared policy": query(6, "shared"),
                "Count notes and links": size,
            },
            paths=paths,
            changes=[change("Mark legacy metric stable", legacy, 'status: "deprecated"', 'status: "stable"')],
            original=data(
                "original", "Original",
                "17 files include seven indexes and a log. Run Metric policies to join the nine concepts by path. Compare Count notes and links in both views.",
                files(source), "metrics/gross-margin.md",
                {"Metric policies": query(6, "sources"), "Count notes and links": size},
            ),
        ),
        data(
            "memory", "Memory",
            "Run Recall before and after accepting pnpm. The Bun shortcut approves Bun and redirects it from pnpm to cli (npm). Compare Recall with Conflicts.",
            files(folder(4) / "vault"), "Memory/pnpm.md",
            {
                "Recall": query(4, "recall").replace("$scope", "'shop'"),
                "History": query(4, "history").replace("$id", "'pnpm'"),
                "Conflicts": query(4, "conflicts").replace("$scope", "'shop'"),
            },
            changes=[
                change("Accept pnpm", "Memory/pnpm.md", "status: proposed", "status: accepted"),
                bun_edit(),
            ],
        ),
    ]
    for case in [*cases, *(c["original"] for c in cases if "original" in c)]:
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
