"""Propose Markdown, review the file, then retrieve accepted instructions with Cypher."""

import argparse
import json
import re
import shlex
import shutil
from pathlib import Path

from .project import read_note
from .store import folder, query, run, version


def bun_edit():
    return dict(label="Accept Bun for the same job", path="Memory/draft.md",
                explanation="Bun now replaces cli (npm) instead of pnpm. Its status is accepted.",
                before='status: proposed\nREPLACES:\n  - "[[Memory/pnpm]]"',
                after='status: accepted\nREPLACES:\n  - "[[Memory/cli]]"')


def note_path(root, key):
    if not re.fullmatch(r"[a-z0-9][a-z0-9_-]{0,63}", key) or key in ("index", "log"):
        raise ValueError("Use a short lowercase note ID without spaces")
    directory = root / "Memory"
    path = directory / f"{key}.md"
    if directory.is_symlink() or path.is_symlink():
        raise ValueError("Use ordinary files in a trusted working copy")
    return path


def propose(root, key, project, instruction, evidence, replaces=None, session=None):
    dest = note_path(root, key)
    if not re.fullmatch(r"[a-z][a-z0-9_-]*", project):
        raise ValueError("Use a lowercase project ID")
    if (
        not instruction.strip()
        or not evidence.strip()
        or any("\n" in v or "\r" in v for v in (instruction, evidence))
    ):
        raise ValueError("Supply a single line each for instruction and evidence")
    fields = ["type: Memory", "scope: " + json.dumps(project), "status: proposed"]
    if replaces:
        previous, _ = read_note(note_path(root, replaces))
        if previous.get("scope") != project or previous.get("status") != "accepted":
            raise ValueError("Can only replace an accepted memory in this project")
        fields.append(f'REPLACES: ["[[Memory/{replaces}]]"]')
    if session:
        if not re.fullmatch(r"[A-Za-z0-9_-]+", session):
            raise ValueError("Invalid session ID")
        fields.append("session: " + json.dumps(session))
    dest.parent.mkdir(parents=True, exist_ok=True)
    with dest.open("x", encoding="utf-8") as out:
        out.write(
            "\n".join(
                [
                    "---",
                    *fields,
                    "---",
                    instruction,
                    "",
                    "## evidence",
                    "",
                    evidence,
                    "",
                ]
            )
        )
    return dest


def review(root, key, decision):
    path = note_path(root, key)
    fields, _ = read_note(path)
    if fields.get("status") != "proposed" or decision not in {"accepted", "rejected"}:
        raise ValueError("Review proposed notes only")
    original = path.read_text(encoding="utf-8")
    header, body = original[4:].split("\n---\n", 1)
    changed, n = re.subn(r"(?m)^status: proposed$", f"status: {decision}", header)
    if n != 1:
        raise ValueError("Review a custom header in your editor")
    path.write_text(f"---\n{changed}\n---\n{body}", encoding="utf-8")


def validate(root, scope):
    """Detect cycles and competing accepted replacements, including hand edits."""
    active = {}
    for path in (root / "Memory").glob("*.md"):
        fields, _ = read_note(path)
        if fields.get("scope") == scope and fields.get("status") == "accepted":
            active[path.stem] = fields.get("REPLACES", [])
    newer = {}
    for key, targets in active.items():
        for target in targets:
            match = re.fullmatch(r"\[\[Memory/([a-z0-9_-]+)\]\]", target)
            if not match or match[1] not in active:
                continue
            old = match[1]
            if old in newer and newer[old] != key:
                raise ValueError(f"Competing replacements for {old}")
            newer[old] = key
    for current in newer:
        seen = set()
        while current in newer:
            if current in seen:
                raise ValueError("Cycle in accepted replacements")
            seen.add(current)
            current = newer[current]


def recall(root, project):
    validate(root, project)
    return run(root, query(4, "recall"), sections=True, params={"scope": project})


def lifecycle(root):
    shutil.copytree(folder(4) / "vault", root)
    before = recall(root, "shop")
    review(root, "pnpm", "accepted")
    after = recall(root, "shop")
    draft = root / "Memory/draft.md"
    edit = bun_edit()
    draft.write_text(draft.read_text().replace(edit["before"], edit["after"]))
    conflicts = run(root, query(4, "conflicts"), params={"scope": "shop"})
    try:
        recall(root, "shop")
    except ValueError as exc:
        if str(exc) != "Competing replacements for cli":
            raise
        return {"proposed": before, "accepted": after, "conflicts": conflicts, "blocked": str(exc)}
    raise AssertionError("Recall should refuse two competing replacements")


def main():
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("--vault", type=Path)
    actions = cli.add_subparsers(dest="command", required=True)
    actions.add_parser("init")
    p = actions.add_parser("propose")
    p.add_argument("id")
    for key in ("project", "instruction", "evidence"):
        p.add_argument("--" + key, required=True)
    p.add_argument("--replaces")
    for action in ("approve", "reject", "history"):
        actions.add_parser(action).add_argument("id")
    actions.add_parser("recall").add_argument("--project", required=True)
    actions.add_parser("list").add_argument("--status", default="proposed")
    args = cli.parse_args()
    version()
    root = args.vault or Path("working/memory")
    if args.command == "init":
        if root.exists():
            cli.error(f"{root} already exists. Choose a new --vault path to start over.")
        print(shutil.copytree(folder(4) / "vault", root))
    elif not root.is_dir():
        option = f" --vault {shlex.quote(str(root))}" if args.vault else ""
        cli.error(
            f"No memory vault at {root}. Check the path or create a sample copy "
            f"with: uv run vault-memory{option} init"
        )
    elif args.command == "propose":
        print(
            propose(
                root,
                args.id,
                args.project,
                args.instruction,
                args.evidence,
                args.replaces,
            )
        )
    elif args.command in ("approve", "reject"):
        review(root, args.id, "accepted" if args.command == "approve" else "rejected")
        print(args.id, args.command)
    elif args.command == "recall":
        try:
            rows = recall(root, args.project)
        except ValueError as exc:
            cli.error(str(exc))
        print(json.dumps(rows, indent=2))
    elif args.command == "list":
        print(
            json.dumps(
                run(
                    root,
                    "MATCH (m:Memory {status:$status}) RETURN m.name, m.scope, m.instruction ORDER BY m.name LIMIT 50",
                    sections=True,
                    params={"status": args.status},
                ),
                indent=2,
            )
        )
    else:
        print(
            json.dumps(
                run(root, query(4, "history"), sections=True, params={"id": args.id}),
                indent=2,
            )
        )
