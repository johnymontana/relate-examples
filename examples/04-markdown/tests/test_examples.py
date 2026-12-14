import json
import runpy
import shutil

import pytest

from relate_markdown_examples import adr, memory
from relate_markdown_examples.cli import example
from relate_markdown_examples.project import project
from relate_markdown_examples.store import ROOT, files, folder, query, run


def test_roundtrip(tmp_path):
    data = example(1, tmp_path)
    assert data["before"] == [
        {"runbook": "retry", "uses": "queue", "replacement": "outbox"}
    ]
    assert not data["after"]
    assert data["roundtrip"] == [
        {"src": "outbox", "edge": "SUPERSEDES", "dest": "queue"},
        {"src": "retry", "edge": "USES", "dest": "outbox"},
    ]


def test_coverage(tmp_path):
    vault = shutil.copytree(folder(1) / "vault", tmp_path / "vault")
    path = vault / "Runbook/retry.md"
    path.write_text(path.read_text().replace("queue", "queu"))
    assert not run(vault, query(1, "stale"))
    assert run(vault, query(1, "missing")) == [{"runbook": "retry"}]
    assert not (vault / "Decision/queu.md").exists()
    assert not (vault / ".relate").exists()


def test_context(tmp_path):
    data = example(2, tmp_path)
    assert [(r["decision"], r["test"]) for r in data["context"]] == [
        ("ADR-12", "Coverage")
    ]
    assert {r["decision"] for r in data["alternatives"]} == {"ADR-05", "ADR-19"}


def test_adr_report():
    data = adr.analyze()
    assert data == json.loads((adr.REPORT / "report.json").read_text())
    assert adr.summary(data) == {
        "omitted": {"paths": 145, "readers": 86},
        "none": {"paths": 144, "readers": 85},
    }
    (row,) = [r for r in data["omitted"] if r not in data["none"]]
    assert [row[k][:4] for k in ("reader", "retired", "replacement")] == [
        "0155",
        "0144",
        "0176",
    ]


@pytest.fixture
def vault(tmp_path):
    return shutil.copytree(folder(4) / "vault", tmp_path / "vault")


def test_memory_quick_start(tmp_path, monkeypatch, capsys):
    monkeypatch.chdir(tmp_path)

    def cli(*args):
        monkeypatch.setattr("sys.argv", ["vault-memory", *args])
        memory.main()

    with pytest.raises(SystemExit, match="2"):
        cli("recall", "--project", "shop")
    assert "uv run vault-memory init" in capsys.readouterr().err
    assert not (tmp_path / "working").exists()

    cli("init")
    capsys.readouterr()
    cli("recall", "--project", "shop")
    assert json.loads(capsys.readouterr().out)[0]["instruction"] == "Use npm to run the shop tests."
    cli("approve", "pnpm")
    with pytest.raises(SystemExit, match="2"):
        cli("init")
    assert "already exists" in capsys.readouterr().err
    cli("recall", "--project", "shop")
    assert json.loads(capsys.readouterr().out)[0]["memory"] == "pnpm"


def test_recall(vault):
    assert [m["memory"] for m in memory.recall(vault, "shop")] == ["cli"]
    memory.review(vault, "pnpm", "accepted")
    (row,) = memory.recall(vault, "shop")
    assert (
        row["source"] == "ci"
        and "lockfile" in row["evidence"]
        and "pnpm" in row["instruction"]
    )
    assert not memory.recall(vault, "empty")
    (history,) = run(vault, query(4, "history"), sections=True, params={"id": "pnpm"})
    assert "cli" in history.values()


def test_rejection(vault):
    memory.propose(vault, "try", "shop", "Try it", "Evidence", "cli")
    memory.review(vault, "try", "rejected")
    with pytest.raises(ValueError):
        memory.review(vault, "try", "accepted")
    assert memory.recall(vault, "shop")[0]["memory"] == "cli"


def test_guardrails(vault):
    for key, old in [("../other", "cli"), ("try", "docs"), ("try", "pnpm")]:
        with pytest.raises(ValueError):
            memory.propose(vault, key, "shop", "x", "y", old)
    with pytest.raises(FileExistsError):
        memory.propose(vault, "cli", "shop", "x", "y")


def test_cycle(vault):
    memory.review(vault, "pnpm", "accepted")
    path = vault / "Memory/cli.md"
    path.write_text(
        path.read_text().replace(
            "type: Memory", 'type: Memory\nREPLACES: ["[[Memory/pnpm]]"]'
        )
    )
    with pytest.raises(ValueError, match="Cycle"):
        memory.recall(vault, "shop")


def test_competing(vault):
    memory.propose(vault, "other", "shop", "x", "y", "cli")
    for name in ["pnpm", "other"]:
        memory.review(vault, name, "accepted")
    with pytest.raises(ValueError, match="Competing"):
        memory.recall(vault, "shop")


def test_adapters(tmp_path):
    before = files(folder(5))
    data = example(5, tmp_path)
    assert files(folder(5)) == before
    assert "mismatch" in data["claude"]["direct"]
    assert data["openclaw"]["projected"] == [
        {"src": "MEMORY.md", "edge": "LINKS_TO", "dest": "memory/2026-12-10.md"}
    ]
    assert len(files(tmp_path / "openclaw")) == 2
    assert data["basic"]["projected"] == [
        {"src": "Payments.md", "edge": "BM_DEPENDS_ON", "dest": "Ledger.md"}
    ]
    with pytest.raises(ValueError):
        project("basic", folder(5), folder(5) / "out")
    with pytest.raises(FileExistsError):
        project("basic", folder(5) / "basic", tmp_path)


def test_acme(tmp_path):
    data = example(6, tmp_path)
    assert data["notes"] == [{"notes": 9}] and data["native"] == [{"edges": 0}]
    assert [(row["metric"], row["policy"]) for row in data["policies"]] == [
        ("gross-margin", "margin-standard"),
        ("gross-margin", "revenue-recognition"),
        ("revenue", "revenue-recognition"),
    ]
    assert data["edges"] == [
        {"edge": "LINKS_TO", "n": 14},
        {"edge": "SOURCED_FROM", "n": 8},
    ]
    assert data["shared"][0]["policy"] == "policies/revenue-recognition.md"
    assert len(data["retired"]) == 2


def test_alias(tmp_path):
    assert example(7, tmp_path) == [
        {
            "backlink": "Maps/Atlas.md",
            "destination": "Maps/Trails.md",
            "tags": ["routes"],
        }
    ]


def test_independence(tmp_path):
    assert example(8, tmp_path) == [
        {"first": "Alpine", "second": "Valley", "shared": "Bulletin"}
    ]


def test_hybrid(tmp_path):
    data = example(9, tmp_path)
    assert not data["before"] and data["after"][0]["memory"] == "preview"
    assert "export-014" in (tmp_path / "vault/Memory/preview.md").read_text()
    assert run(tmp_path / "events.rl", "MATCH (e:Event) RETURN count(e) AS total") == [
        {"total": 3}
    ]


def test_playground():
    build = runpy.run_path(str(ROOT / "browser/datasets.py"))["build"]
    assert build() == json.loads((ROOT / "docs/playground/datasets.json").read_text())


def test_disclosure_data():
    build = runpy.run_path(str(ROOT / "browser/exercises.py"))["build"]
    cases = json.loads((ROOT / "docs/playground/exercises.json").read_text())
    assert set(cases) == {"mixed", "rename", "search", "chain", "aspect", "obsidian"}
    assert build() == cases


def test_browser_recipe_without_node(tmp_path, monkeypatch):
    monkeypatch.setattr("shutil.which", lambda _: None)
    assert "Node 22+" in example(10, tmp_path)
    monkeypatch.setattr("shutil.which", lambda _: "/bin/node")
    monkeypatch.setattr("subprocess.check_output", lambda *a, **kw: "20")
    assert "Node 22+" in example(10, tmp_path)
