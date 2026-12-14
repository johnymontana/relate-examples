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
        {"runbook": "retry", "uses": "queue", "replacement": "outbox",
         "guidance": "Commit the event and the payment in the same transaction."}
    ]
    assert not data["after"]
    assert data["audit"]["stale"] == data["before"]
    assert [r["runbook"] for r in data["audit"]["missing"]] == ["retry", "settlement"]
    assert [(r["runbook"], r["target"]) for r in data["audit"]["targets"]] == [
        ("refund", "queu"), ("retry", "queue"), ("settlement", None)
    ]
    assert data["roundtrip"] == [
        {"src": "outbox", "edge": "SUPERSEDES", "dest": "queue"},
        {"src": "retry", "edge": "USES", "dest": "outbox"},
    ]


def test_inconsistent_status(tmp_path):
    data = example(1, tmp_path)["queue_still_accepted"]
    assert data["targets"] == []
    assert data["stale"][0]["runbook"] == "retry"
    assert data["inconsistent"] == [
        {"decision": "queue", "recordedStatus": "accepted", "replacement": "outbox"}
    ]
    assert not run(folder(1) / "vault", query(1, "inconsistent"))


def test_history(tmp_path):
    data = adr.replay(tmp_path)
    assert data["before"] == []
    (row,) = data["after"]
    assert [row[k][:4] for k in ("reader", "retired", "replacement")] == ["0155", "0144", "0176"]
    assert not run(tmp_path, query(3, "none"))


def test_coverage(tmp_path):
    vault = shutil.copytree(folder(1) / "vault", tmp_path / "vault")
    path = vault / "Runbook/retry.md"
    path.write_text(path.read_text().replace("queue", "queu"))
    assert not run(vault, query(1, "stale"))
    assert run(vault, query(1, "missing")) == [{"runbook": "retry"}]
    assert not (vault / "Decision/queu.md").exists()
    assert not (vault / ".relate").exists()


@pytest.mark.parametrize("exists", [False, True])
def test_audit_rejects_other_labels(tmp_path, exists):
    vault = shutil.copytree(folder(1) / "vault", tmp_path / "vault")
    path = vault / "Runbook/retry.md"
    path.write_text(path.read_text().replace(
        '  - "[[Decision/queue]]"', '  - "[[Decision/outbox]]"\n  - "[[Note/other]]"'
    ))
    if exists:
        (vault / "Note").mkdir()
        (vault / "Note/other.md").write_text("---\ntype: Note\nstatus: accepted\n---\nOther.")
    (row,) = run(vault, query(1, "targets"))
    assert row == {"runbook":"retry", "target":"other", "label":"Note",
                   "status":"accepted" if exists else None}


def test_context(tmp_path):
    data = example(2, tmp_path)
    assert [(r["decision"], r["test"]) for r in data["context"]] == [
        ("ADR-12", "Coverage")
    ]
    assert not data["untested"]
    result = data["context"][0]
    assert "offline" in result["description"] and "previously downloaded" in result["description"]
    assert "Disconnect" in result["check"] and "unchanged B" in result["check"]
    vault = shutil.copytree(folder(2) / "vault", tmp_path / "vault")
    test = vault / "Test/Coverage.md"
    test.write_text(test.read_text().replace('VERIFIES: ["[[Requirement/Offline]]"]\n', ''))
    (row,) = run(vault, query(2, "context"), params={"component": "Exporter"})
    assert row["test"] is None and row["check"] is None
    assert row["predecessor"] == "ADR-07" and row["requirement"] == "Offline"
    assert row["description"] == data["context"][0]["description"]
    assert run(vault, query(2, "untested"))[0]["requirement"] == "Offline"
    assert {r["decision"] for r in data["alternatives"]} == {"ADR-05", "ADR-19"}


def test_adr_report():
    data = adr.analyze()
    assert data == json.loads((adr.REPORT / "report.json").read_text())
    assert adr.summary(data) == {
        "omitted": {"paths": 145, "readers": 86},
        "none": {"paths": 144, "readers": 85},
        "chronology": {"later": 47, "earlier": 29, "same": 8, "unknown": 61},
    }
    keys = ("reader", "retired", "replacement")
    assert [{k: r[k] for k in keys} for r in data["chronology"]] == data["omitted"]
    (example_row,) = [r for r in data["chronology"] if r["reader"].startswith("0155-")]
    assert (example_row["citingDate"], example_row["replacementDate"], example_row["timing"]) == (
        "2026-10-01", "2026-10-07", "later"
    )
    (row,) = [r for r in data["omitted"] if r not in data["none"]]
    assert [row[k][:4] for k in ("reader", "retired", "replacement")] == [
        "0155",
        "0144",
        "0176",
    ]


@pytest.fixture
def vault(tmp_path):
    return shutil.copytree(folder(4) / "vault", tmp_path / "vault")


def test_conflict_demo(tmp_path, monkeypatch, capsys):
    data = example(4, tmp_path)
    assert data["conflicts"] == [{"original": "cli", "first": "draft", "second": "pnpm"}]
    monkeypatch.setattr("sys.argv", ["vault-memory", "--vault", str(tmp_path / "vault"),
                                     "recall", "--project", "shop"])
    with pytest.raises(SystemExit) as error:
        memory.main()
    assert error.value.code == 2
    assert data["blocked"] in capsys.readouterr().err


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
    assert run(vault, query(4, "conflicts"), params={"scope": "shop"}) == [
        {"original": "cli", "first": "other", "second": "pnpm"}
    ]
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
    result = example(7, tmp_path)
    assert result["closures"] == [
        {"plan": "Trips/Winter.md", "route": "Maps/Trails.md", "notice": "Notices/Winter-closure.md"}
    ]
    assert result["backlinks"] == [
        {"backlink": name, "destination": "Maps/Trails.md", "tags": ["routes"]}
        for name in ("Maps/Atlas.md", "Trips/Winter.md")
    ]


def test_independence(tmp_path):
    data = example(8, tmp_path)
    for step in data.values():
        assert (step["reports"], step["citedSources"]) == (3, 2)
    assert data["before"]["pairs"] == [dict(first="Alpine", second="Valley", shared="Bulletin")]
    assert data["after"]["pairs"] == [dict(first="FieldNotes", second="Valley", shared="Interview")]


def test_hybrid(tmp_path):
    data = example(9, tmp_path)
    assert not data["before"] and data["after"][0]["memory"] == "preview"
    assert "export-014" in (tmp_path / "vault/Memory/preview.md").read_text()
    assert run(tmp_path / "events.rl", "MATCH (e:Event) RETURN count(e) AS total") == [
        {"total": 3}
    ]


@pytest.mark.parametrize("original, changed", [
    ("action:'export'", "action:'import'"),
    ("action:'preview'", "action:'log'"),
    ("outcome:'fixed'", "outcome:'ignored'"),
    ("b:Event {session:$session", "b:Event {session:'other'"),
    ("c:Event {session:$session", "c:Event {session:'other'"),
    ("action:'export',outcome:'ok'", "action:'preview',outcome:'ok'"),
])
def test_hybrid_rejects_unrelated_events(tmp_path, original, changed):
    graph = tmp_path / "trace.rl"
    params = {"session": "sample"}
    events = query(9, "simulate")
    assert original in events
    run(graph, events.replace(original, changed, 1), write=True, params=params)
    assert run(graph, query(9, "events"), params=params) == []


def test_playground():
    build = runpy.run_path(str(ROOT / "browser/datasets.py"))["build"]
    assert build() == json.loads((ROOT / "docs/playground/datasets.json").read_text())


def test_disclosure_data():
    build = runpy.run_path(str(ROOT / "browser/exercises.py"))["build"]
    cases = json.loads((ROOT / "docs/playground/exercises.json").read_text())
    assert set(cases) == {"mixed", "rename", "search", "chain", "aspect", "obsidian", "history", "conflict"}
    assert build() == cases


def test_browser_recipe_without_node(tmp_path, monkeypatch):
    monkeypatch.setattr("shutil.which", lambda _: None)
    assert "Node 22+" in example(10, tmp_path)
    monkeypatch.setattr("shutil.which", lambda _: "/bin/node")
    monkeypatch.setattr("subprocess.check_output", lambda *a, **kw: "20")
    assert "Node 22+" in example(10, tmp_path)


def test_browser_queries_on_disk(tmp_path):
    """Run the same presets against real Markdown directories with the native CLI."""
    play = ROOT / "docs/playground"
    tabs = json.loads((play / "datasets.json").read_text())
    cases = tabs + [c["original"] for c in tabs if "original" in c]
    cases.extend(json.loads((play / "exercises.json").read_text()).values())
    counts = []
    for case in cases:
        vault = tmp_path / case["id"]
        for key, content in case["files"].items():
            path = vault / key
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text(content, encoding="utf-8")
        for name, statement in case["queries"].items():
            rows = run(vault, statement, sections=True)
            counts.append(f"{case['id']} {name} {len(rows)}")
    assert counts == (ROOT / "expected/wasm.txt").read_text().splitlines()
