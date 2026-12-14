"""Build isolated, browser-ready exercises from the CLI fixtures."""

import json
from tempfile import TemporaryDirectory
from pathlib import Path

from relate_markdown_examples.adr import REPORT
from relate_markdown_examples.project import project
from relate_markdown_examples.store import ROOT, files, folder, query


def build():
    exercises = {}

    def add(key, title, hint, notes, focus, queries):
        exercises[key] = dict(
            id=key, title=title, hint=hint,
            files={focus: notes[focus], **notes}, queries=queries,
        )

    retry = "Runbook/retry.md"
    mixed = files(folder(1) / "vault")
    mixed[retry] = mixed[retry].replace(
        '  - "[[Decision/queue]]"', '  - "[[Decision/outbox]]"\n  - "[[Decision/queu]]"'
    )
    add("mixed", "Check every target",
        "Run all three queries before editing. Which finds queu? Delete USES and both entries, then rerun Check every target.",
        mixed, retry, {
            "Check every target": """MATCH (r:Runbook)
OPTIONAL MATCH (r)-[:USES]->(d:Decision)
WITH r, d
WHERE d.status IS NULL OR d.status <> 'accepted'
RETURN r.name AS runbook, d.name AS target, d.status AS status
LIMIT 20""",
            "Stale runbooks": query(1, "stale"),
            "Missing or inactive": query(1, "missing"),
        })

    renamed = files(folder(1) / "vault")
    renamed["Decision/payment-queue.md"] = renamed.pop("Decision/queue.md")
    add("rename", "After a rename",
        "Run Inspect decisions and Stale runbooks. Change queue to payment-queue in retry.md and outbox.md, then rerun both.",
        renamed, retry, {
            "Inspect decisions": """MATCH (d:Decision)
RETURN d.name AS decision, d.status AS status, d.body AS body
ORDER BY decision""",
            "Stale runbooks": query(1, "stale"),
        })

    # A real full-text index, recreated by Relate when opening the vault.
    nodes = json.loads((REPORT / "nodes.json").read_text())
    sample = {item["decision"] for item in json.loads((REPORT / "report.json").read_text())["search"]}
    sample.update(n for n in nodes if n[:4] in {"0144", "0155", "0158", "0176"})
    titles = {}
    for name, props in nodes.items():
        if name in sample:
            links = [f"[[adr/{n}]]" for n in props["REFERENCES"] if n in sample]
            header = {"type": "adr", "title": props["title"], "status": props["status"]}
            if links:
                header["REFERENCES"] = links
            titles[f"adr/{name}.md"] = "---\n" + "".join(
                f"{key}: {json.dumps(val)}\n" for key, val in header.items()
            ) + "---\n"
    titles["ontology.yaml"] = (folder(3) / "ontology.yaml").read_text()
    add("search", "Search ADR titles",
        "Run Title index. Replace checkpoint with imports in the query and look for ADR-0155.",
        titles, next(k for k in titles if k.startswith("adr/0163")), {
            "Title index": query(3, "search").replace("$term", "'checkpoint'"),
            "All titles": "MATCH (a:adr) RETURN a.name, a.title ORDER BY a.name LIMIT 30",
        })

    chain = files(folder(2) / "vault")
    last = "Decision/ADR-19.md"
    chain[last] = chain[last].replace("proposed", "accepted")
    add("chain", "Follow replacements",
        "Run Up to eight hops, then Applicable decision. Switch back to Up to eight hops. Does rejecting ADR-12 change the result?",
        chain, last, {
            "Up to eight hops": """MATCH (c:Component {name:'Exporter'})<-[:GOVERNS]-(old:Decision)
      <-[:SUPERSEDES*1..8]-(d:Decision)
WHERE d.status = 'accepted'
  AND NOT EXISTS {
    MATCH (:Decision {status:'accepted'})-[:SUPERSEDES]->(d)
  }
RETURN DISTINCT d.name AS decision, d.body AS guidance
LIMIT 10""",
            "Applicable decision": query(2, "context").replace("$component", "'Exporter'"),
        })
    aspect = files(folder(2) / "vault")
    middle = "Decision/ADR-12.md"
    aspect[middle] = aspect[middle].replace(
        'SUPERSEDES: ["[[Decision/ADR-07]]"]',
        'SUPERSEDES:\n  - target: "[[Decision/ADR-07]]"\n    aspect: storage',
    )
    add("aspect", "What changed?",
        "Run Relationship properties. Change storage to file format in the note and run again.",
        aspect, middle, {
            "Relationship properties": """MATCH (d:Decision)-[r:SUPERSEDES]->(old:Decision)
WHERE r.aspect IS NOT NULL
RETURN d.name, old.name, r.aspect""",
        })
    with TemporaryDirectory() as tmp:
        output = Path(tmp) / "projection"
        paths = project("obsidian", folder(7) / "notes", output)
        obs = files(output)
    add("obsidian", "Obsidian backlinks",
        "Run Backlinks. Select Maps/Trails.md, change routes to winter in tags and run again.",
        obs, next(k for k, path in paths.items() if path == "Maps/Atlas.md"), {
            "Backlinks": query(7, "backlinks"),
            "Projected notes": "MATCH (n:Note) RETURN n.path, n.tags, n.body ORDER BY n.path",
        })
    exercises["obsidian"]["paths"] = paths
    return exercises


if __name__ == "__main__":
    (ROOT / "docs/playground/exercises.json").write_text(
        json.dumps(build(), indent=2, ensure_ascii=False) + "\n", encoding="utf-8"
    )
