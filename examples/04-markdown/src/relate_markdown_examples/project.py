"""Generate a disposable Relate vault from one explicit, curated Markdown tree."""

import argparse
import json
import posixpath
import re
from collections import defaultdict
from pathlib import Path
from urllib.parse import unquote, urlsplit

import yaml
from markdown_it import MarkdownIt

parser = MarkdownIt("commonmark")


def read_note(path):
    text = path.read_text(encoding="utf-8")
    match = re.match(r"\A---\n(.*?)^---[ \t]*(?:\n|$)", text, re.MULTILINE | re.DOTALL)
    if not match:
        return {}, text
    meta = yaml.safe_load(match[1]) or {}
    if not isinstance(meta, dict):
        raise ValueError(f"Expected a mapping in {path}")
    return meta, text[match.end() :]


def markdown_links(body):
    for token in parser.parse(body):
        for child in token.children or []:
            if child.type == "link_open":
                yield child.attrGet("href")


def resolve(src, href):
    url = urlsplit(href)
    if url.scheme or url.netloc or not url.path:
        return None
    path = unquote(url.path)
    return posixpath.normpath(posixpath.join(posixpath.dirname(src), path)).lstrip("/")


def relations(body):
    # Small Basic Memory subset. Only explicit bullets under an H2 Relations.
    active = False
    tokens = parser.parse(body)
    for i, token in enumerate(tokens):
        if token.type == "heading_open":
            active = token.tag == "h2" and tokens[i + 1].content == "Relations"
        if active and token.type == "inline" and token.level == 3:
            match = re.fullmatch(r"([a-zA-Z_]+) +\[\[([^\]]+)\]\]", token.content)
            if match:
                yield match[1], match[2]


def project(mode, root, out):
    if root == out or root in out.parents or not root.is_dir():
        raise ValueError("Choose a source folder and a new output folder outside it")
    notes = {}
    titles = defaultdict(set)
    for path in sorted(root.rglob("*.md")):
        rel = path.relative_to(root)
        if (
            any(part.startswith(".") for part in rel.parts)
            or path.is_symlink()
            or not path.is_file()
            or path.resolve() != path
        ):
            continue
        if mode == "okf" and path.name in ("index.md", "log.md"):
            continue
        if mode == "openclaw" and not re.fullmatch(
            r"MEMORY\.md|memory/\d{4}-\d{2}-\d{2}(?:-[^/]+)?\.md", rel.as_posix()
        ):
            continue
        key = rel.as_posix()
        meta, body = read_note(path)
        notes[key] = meta, body
        aliases = meta.get("aliases") or []
        if isinstance(aliases, str):
            aliases = [aliases]
        for title in (
            *aliases,
            path.stem,
            meta.get("title"),
            meta.get("permalink"),
            key[:-3],
        ):
            if isinstance(title, str):
                titles[title].add(key)

    # Keep source paths as data. Plain synthetic keys avoid reserved filenames
    # and unsafe path characters. IDs are local to this one rebuilt snapshot.
    ids = {key: f"n{i:04d}" for i, key in enumerate(notes, 1)}
    if not notes:
        raise ValueError("No notes found")
    out.mkdir()
    (out / "Note").mkdir()
    for key, (meta, body) in notes.items():
        fields = {
            "type": "Note",
            "path": key,
            "title": str(meta.get("title") or Path(key).stem),
        }
        for field in ("status", "type", "name", "stale_after", "permalink"):
            if field in meta:
                prop = "original_" + field if field in ("name", "type") else field
                fields[prop] = str(meta[field])
        if mode == "basic":
            observations = [
                t.content
                for t in parser.parse(body)
                if t.type == "inline" and re.match(r"^\[[^\]]+\] ", t.content)
            ]
            if observations:
                fields["observations"] = observations
        links = defaultdict(set)
        for href in markdown_links(body):
            dest = resolve(key, href)
            if dest in notes:
                links["LINKS_TO"].add(dest)
        if mode == "okf":
            for source in meta.get("sources") or []:
                if isinstance(source, dict) and isinstance(source.get("resource"), str):
                    dest = resolve("", source["resource"])
                    if dest in notes:
                        links["SOURCED_FROM"].add(dest)
        if mode == "obsidian":
            if isinstance(meta.get("tags"), list):
                fields["tags"] = [str(tag) for tag in meta["tags"]]
            for token in parser.parse(body):
                for child in token.children or []:
                    if child.type != "text":
                        continue
                    for target in re.findall(r"\[\[([^\]]+)\]\]", child.content):
                        title = target.split("|")[0].split("#")[0].removesuffix(".md")
                        if len(titles[title]) == 1:
                            links["WIKILINK"].update(titles[title])
                        else:
                            print(
                                f"Skipping ambiguous or missing target {title!r} in {key}"
                            )
        if mode == "basic":
            for kind, title in relations(body):
                if len(titles[title]) == 1:
                    links["BM_" + kind.upper()].update(titles[title])
                else:
                    print(f"Skipping ambiguous or missing target {title!r} in {key}")
        for kind, targets in sorted(links.items()):
            fields[kind] = [f"[[Note/{ids[t]}]]" for t in sorted(targets)]
        header = "\n".join(
            f"{k}: {json.dumps(v, ensure_ascii=False)}" for k, v in fields.items()
        )
        (out / "Note" / (ids[key] + ".md")).write_text(
            f"---\n{header}\n---\n{body}", encoding="utf-8"
        )
    print(f"Projected {len(notes)} notes into {out}")
    return {f"Note/{node}.md": key for key, node in ids.items()}


def main():
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("mode", choices=["okf", "claude", "openclaw", "basic", "obsidian"])
    cli.add_argument("source", type=Path)
    cli.add_argument("output", type=Path)
    args = cli.parse_args()
    project(args.mode, args.source.resolve(), args.output.resolve())
