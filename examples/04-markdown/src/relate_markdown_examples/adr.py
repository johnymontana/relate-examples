"""Rebuild the bounded ADR review queue from Relate v1.6.0 or its metadata snapshot."""

import argparse
from collections import Counter
import json
import shutil
import tempfile
from pathlib import Path

import yaml

from .store import ROOT, folder, query, run, version

REPORT = ROOT / "docs" / "adr-report"


def extract(root):
    result = {}
    for path in sorted((root / "adr").glob("*.md")):
        meta = yaml.safe_load(path.read_text(encoding="utf-8").split("\n---\n", 1)[0])
        if not meta or meta.get("type") != "adr":
            continue
        entry = {k: meta[k] for k in ("title", "status", "area") if k in meta}
        if meta.get("date"):
            entry["date"] = str(meta["date"])
        for field in ("REFERENCES", "SUPERSEDES"):
            entry[field] = [link[6:-2] for link in meta.get(field, [])]
        result[path.stem] = entry
    return result


def materialize(nodes, path):
    (path / "adr").mkdir(parents=True)
    shutil.copyfile(folder(3) / "ontology.yaml", path / "ontology.yaml")
    for name, props in nodes.items():
        if Path(name).name != name:
            raise ValueError(name)
        fields = {"type": "adr", "name": name, **props}
        for field in ("REFERENCES", "SUPERSEDES"):
            links = fields.pop(field)
            if links:
                fields[field] = [f"[[adr/{target}]]" for target in links]
        header = "\n".join(
            f"{k}: {json.dumps(v, ensure_ascii=False)}" for k, v in fields.items()
        )
        (path / "adr" / (name + ".md")).write_text(
            "---\n" + header + "\n---\n", encoding="utf-8"
        )


def history_notes():
    """Four records just before the Dec 1 correction, restricted to internal links."""
    nodes = json.loads((REPORT / "nodes.json").read_text(encoding="utf-8"))
    selected = {k: v for k, v in nodes.items() if k[:4] in {"0144", "0155", "0158", "0176"}}
    for key, values in selected.items():
        if key.startswith("0144-"):
            values["status"] = "proposed"
        for field in ("REFERENCES", "SUPERSEDES"):
            values[field] = [target for target in values[field] if target in selected]
    return selected


def replay(root):
    materialize(history_notes(), root)
    before = run(root, query(3, "omitted"))
    old = next((root / "adr").glob("0144-*.md"))
    old.write_text(old.read_text().replace('status: "proposed"', 'status: "superseded"'))
    after = run(root, query(3, "omitted"))
    return {"before": before, "after": after}


def metrics(root):
    data = {
        k: run(root, query(3, k))
        for k in ("omitted", "none", "chronology", "counts", "chains", "popular", "unreferenced")
    }
    data["search"] = run(root, query(3, "search"), params={"term": "checkpoint"})
    return data


def summary(data):
    result = {
        k: {"paths": len(data[k]), "readers": len({v["reader"] for v in data[k]})}
        for k in ("omitted", "none")
    }
    result["chronology"] = dict(Counter(row["timing"] for row in data["chronology"]))
    return result


def analyze(root=None, save=False):
    with tempfile.TemporaryDirectory() as tmp:
        if root:
            nodes = extract(root)
        else:
            nodes = json.loads((REPORT / "nodes.json").read_text(encoding="utf-8"))
        compact = Path(tmp) / "docs"
        materialize(nodes, compact)
        data = metrics(compact)
        if root:
            direct = metrics(root)
            if direct != data:
                raise ValueError([k for k in data if data[k] != direct[k]])
        if save:
            if len(nodes) != 749 or summary(data)["omitted"]["paths"] != 145:
                raise ValueError("Expected the v1.6.0 docs snapshot")
            for filename, value in [("nodes", nodes), ("report", data)]:
                (REPORT / (filename + ".json")).write_text(
                    json.dumps(value, ensure_ascii=False, indent=1) + "\n",
                    encoding="utf-8",
                )
        return data


def main():
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("--docs", type=Path, help="Relate v1.6.0 docs/ directory")
    cli.add_argument("--save", action="store_true", help="Regenerate the Pages data")
    args = cli.parse_args()
    print(version())
    data = analyze(args.docs, args.save)
    print(json.dumps(summary(data), indent=2))
    for kind in ("counts", "popular", "chains", "unreferenced", "search"):
        print(kind, data[kind][:3])
