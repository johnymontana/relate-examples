"""Build isolated, browser-ready exercises from the CLI fixtures."""

import json
from tempfile import TemporaryDirectory
from pathlib import Path

from relate_markdown_examples.adr import REPORT, history_notes, materialize
from relate_markdown_examples.store import ROOT, files, folder, query
from relate_markdown_examples.memory import bun_edit
from relate_markdown_examples.project import project


def build():
    exercises = {}

    def add(key, title, hint, notes, focus, queries):
        exercises[key] = dict(
            id=key, title=title, hint=hint,
            files={focus: notes[focus], **notes}, queries=queries,
        )

    def change(key, label, path, before, after):
        exercises[key].setdefault("changes", []).append(
            dict(label=label, path=path, before=before, after=after)
        )

    retry = "Runbook/retry.md"
    refund = "Runbook/refund.md"
    mixed = {**files(folder(1) / "vault"), **files(folder(1) / "audit")}
    add("mixed", "Audit four runbooks",
        "Check every target catches a typo in refund. Remove it, mark queue accepted and compare the retry results with Stale runbooks and Inconsistent status.",
        mixed, refund, {
            "Check every target": query(1, "targets"),
            "Stale runbooks": query(1, "stale"),
            "Missing or inactive": query(1, "missing"),
            "Inconsistent status": query(1, "inconsistent"),
        })
    change("mixed", "Remove the typo", refund, '  - "[[Decision/queu]]"\n', "")

    change("mixed", "Mark queue accepted", "Decision/queue.md", "status: superseded", "status: accepted")

    renamed = files(folder(1) / "vault")
    renamed["Decision/payment-queue.md"] = renamed.pop("Decision/queue.md")
    add("rename", "After a rename",
        "Fix retry first. Why does Stale runbooks go quiet while Possible stubs still finds queue? Fix outbox next.",
        renamed, retry, {
            "Inspect decisions": """MATCH (d:Decision)
RETURN d.name AS decision, d.status AS status, d.body AS body
ORDER BY decision""",
            "Stale runbooks": query(1, "stale"),
            "Possible stubs": """MATCH (d:Decision)
WHERE d.status IS NULL AND d.body IS NULL
RETURN d.name AS candidate ORDER BY candidate LIMIT 20""",
        })
    for label, path in [("Fix retry", retry), ("Fix outbox", "Decision/outbox.md")]:
        change("rename", label, path, "[[Decision/queue]]", "[[Decision/payment-queue]]")

    # A real full-text index, recreated by Relate when opening the vault.
    nodes = json.loads((REPORT / "nodes.json").read_text())
    sample = {item["decision"] for item in json.loads((REPORT / "report.json").read_text())["search"]}
    sample.update(n for n in nodes if n[:4] in {"0144", "0155", "0158", "0176"})
    titles = {}
    for name, props in nodes.items():
        if name in sample:
            header = {"type": "adr", "title": props["title"], "status": props["status"]}
            if "date" in props:
                header["date"] = props["date"]
            for kind in ("REFERENCES", "SUPERSEDES"):
                links = [f"[[adr/{n}]]" for n in props[kind] if n in sample]
                if links:
                    header[kind] = links
            titles[f"adr/{name}.md"] = "---\n" + "".join(
                f"{key}: {json.dumps(val, ensure_ascii=False)}\n" for key, val in header.items()
            ) + "---\n"
    titles["ontology.yaml"] = (folder(3) / "ontology.yaml").read_text()
    reader = next(k for k in titles if k.startswith("adr/0155"))
    add("search", "The missing citation",
        "Compare Missing at least one with Missing all on 14 ADRs. Check Replacement dates, then cite ADR-0176 and repeat the first query.",
        titles, reader, {
            "Missing at least one": query(3, "omitted"),
            "Missing all": query(3, "none"),
            "Replacement dates": query(3, "chronology"),
            "ADR-0155 citations": """MATCH (a:adr)-[:REFERENCES]->(b:adr)
WHERE a.name STARTS WITH '0155-'
RETURN b.name AS citation, b.title AS title
ORDER BY citation LIMIT 20""",
            "Title index": query(3, "search").replace("$term", "'checkpoint'"),
            "All titles": "MATCH (a:adr) RETURN a.name AS decision, a.title AS title ORDER BY decision LIMIT 30",
        })
    change("search", "Cite ADR-0176", reader, 'REFERENCES: [',
           'REFERENCES: ["[[adr/0176-graph-examples-report-only-nightly]]", ')

    with TemporaryDirectory() as tmp:
        root = Path(tmp)
        materialize(history_notes(), root)
        historical = files(root)
    old = next(key for key in historical if key.startswith("adr/0144-"))
    add("history", "What changed on December 1?",
        "Run Recorded replacements. Switch to Missing at least one and run it before and after correcting ADR-0144. Only its status changes.",
        historical, old, {
            "Recorded replacements": """MATCH (n:adr)-[:SUPERSEDES]->(old:adr)
WHERE old.name STARTS WITH '0144-'
RETURN old.name AS decision, old.status AS status, n.name AS replacement
ORDER BY replacement""",
            "Missing at least one": query(3, "omitted"),
            "Missing all": query(3, "none"),
        })
    change("history", "Correct ADR-0144", old, 'status: "proposed"', 'status: "superseded"')

    chain = files(folder(2) / "vault")
    last = "Decision/ADR-19.md"
    middle = "Decision/ADR-12.md"
    chain[last] = chain[last].replace("proposed", "accepted")
    add("chain", "Follow replacements",
        "Compare one hop with up to eight. Reject ADR-12 and compare the endpoint policy with Check every step.",
        chain, middle, {
            "Up to eight hops": query(2, "chain"),
            "Applicable decision": query(2, "context").replace("$component", "'Exporter'"),
            "Check every step": query(2, "strict"),
        })
    change("chain", "Reject ADR-12", middle, "status: accepted", "status: rejected")

    aspect = files(folder(2) / "vault")
    aspect["Decision/ADR-07.md"] += "Deliver the whole region on a USB drive.\n"
    aspect[middle] = aspect[middle].replace(
        'SUPERSEDES: ["[[Decision/ADR-07]]"]',
        'SUPERSEDES:\n  - target: "[[Decision/ADR-07]]"\n    aspect: storage',
    )
    delivery = "Decision/ADR-20.md"
    aspect[delivery] = """---
type: Decision
status: accepted
SUPERSEDES:
  - target: "[[Decision/ADR-07]]"
    aspect: delivery
---
Send the update over the field office network before departure.
"""
    add("aspect", "Two parts of one decision",
        "Both decisions replace ADR-07. Which one governs delivery? Change ADR-20’s aspect to storage and rerun both queries.",
        aspect, delivery, {
            "Relationship properties": """MATCH (d:Decision)-[r:SUPERSEDES]->(old:Decision)
WHERE r.aspect IS NOT NULL
RETURN d.name AS decision, old.name AS original, r.aspect AS aspect
ORDER BY decision LIMIT 10""",
            "Delivery guidance": query(2, "delivery"),
        })
    change("aspect", "Move ADR-20 to storage", delivery, "aspect: delivery", "aspect: storage")
    exercises["aspect"]["changes"][0]["explanation"] = (
        "Only the aspect changed. ADR-20 still describes delivery over the network."
    )
    with TemporaryDirectory() as tmp:
        output = Path(tmp) / "projection"
        paths = project("obsidian", folder(7) / "notes", output)
        obs = files(output)
    notice = next(k for k, path in paths.items() if path == "Notices/Winter-closure.md")
    add("obsidian", "Which trips need review?",
        "Run Trips to review, then reopen the route. The browser reads a Python projection. Rebuild it locally to resolve edits to the original wikilinks.",
        obs, notice, {
            "Trips to review": query(7, "closures"),
            "Backlinks": query(7, "backlinks"),
            "Projected notes": "MATCH (n:Note) RETURN n.path AS path, n.tags AS tags, n.body AS body ORDER BY path LIMIT 20",
        })
    change("obsidian", "Reopen the route", notice, 'status: "closed"', 'status: "open"')
    exercises["obsidian"]["paths"] = paths
    notes = files(folder(4) / "vault")
    pnpm = "Memory/pnpm.md"
    notes[pnpm] = notes[pnpm].replace("status: proposed", "status: accepted")
    recall = query(4, "recall").replace("$scope", "'shop'")
    add("conflict", "Which test command should the agent use?",
        "Compare Recall with Omit inner scope. The Bun shortcut approves Bun and changes its target from pnpm to cli (npm). Rerun Recall and Conflicts.",
        notes, pnpm, {
            "Recall": recall,
            "Omit inner scope": recall.replace("MATCH (:Memory {scope:'shop', ", "MATCH (:Memory {"),
            "Conflicts": query(4, "conflicts").replace("$scope", "'shop'"),
        })
    exercises["conflict"]["changes"] = [bun_edit()]
    return exercises


if __name__ == "__main__":
    (ROOT / "docs/playground/exercises.json").write_text(
        json.dumps(build(), indent=2, ensure_ascii=False) + "\n", encoding="utf-8"
    )
