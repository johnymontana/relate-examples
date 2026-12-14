"""Build the playground from the same Markdown and Cypher as the CLI."""

import json
from pathlib import Path
from tempfile import TemporaryDirectory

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
            "Run Stale runbooks. Select Decision/queue.md to see both incoming links. Point retry at outbox and run again. What if a second link has a typo?",
            files(folder(1) / "vault"), retry,
            {
                "Stale runbooks": query(1, "stale"),
                "Missing or inactive": query(1, "missing"),
                "Check every target": query(1, "targets"),
            },
            changes=[
                change("Use outbox", retry, "[[Decision/queue]]", "[[Decision/outbox]]"),
                change("Add a broken link", retry, "USES:\n", 'USES:\n  - "[[Decision/queu]]"\n'),
            ],
        ),
        data(
            "links", "Link syntax",
            "Run Inspect links. Which of the four references becomes an edge? Make RELATED a list, rerun and compare with Inspect properties.",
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
            "Run Applicable decision. Remove the verification link, rerun and compare with Requirements without tests. Which information survives?",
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
            "In this Python projection, run Retired metrics. Change the legacy status to stable and rerun. Compare the link count with Original. Edits stay separate.",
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
                "Join the original sources by resource path, then count notes and links. Switch to Projected to traverse edges. The browser keeps two independent copies.",
                files(source), "metrics/gross-margin.md",
                {"Metric policies": query(6, "sources"), "Count notes and links": size},
            ),
        ),
        data(
            "memory", "Memory",
            "Run Recall before and after accepting pnpm. Inspect History, then accept a competing Bun proposal and compare Recall with Conflicts.",
            files(folder(4) / "vault"), "Memory/pnpm.md",
            {
                "Recall": query(4, "recall").replace("$scope", "'shop'"),
                "History": query(4, "history").replace("$id", "'pnpm'"),
                "Conflicts": query(4, "conflicts").replace("$scope", "'shop'"),
            },
            changes=[
                change("Accept pnpm", "Memory/pnpm.md", "status: proposed", "status: accepted"),
                change("Accept Bun for the same job", "Memory/draft.md",
                       'status: proposed\nREPLACES:\n  - "[[Memory/pnpm]]"',
                       'status: accepted\nREPLACES:\n  - "[[Memory/cli]]"'),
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
