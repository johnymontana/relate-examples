"""Build Pages from the same files used by the offline tests."""
import shutil
import subprocess
from pathlib import Path
from zipfile import ZipFile, ZIP_DEFLATED, ZipInfo

root = Path(__file__).resolve().parents[1]
dist = root / "dist"
if dist.exists():
    shutil.rmtree(dist)
shutil.copytree(root / "docs", dist)
# The unbuilt docs also work inside the ZIP, without the gallery or a nested ZIP.
index = dist / "index.html"
gallery = "https://johnymontana.github.io/relate-examples/"
index.write_text(index.read_text()
                 .replace(gallery + "04-markdown/markdown.zip", "markdown.zip")
                 .replace(f'href="{gallery}"', 'href="../"'))
# Keep one versioned runtime per build, including its notices.
play = dist / "playground"
runtime = dist / "assets" / "relate-1.6.0"
runtime.mkdir(parents=True)
for name in ("vault.js", "vault.wasm.gz", "RELATE-LICENSE.txt", "THIRDPARTY-NOTICES.md"):
    (play / name).rename(runtime / name)
worker = play / "worker.js"
worker.write_text(worker.read_text().replace("./vault.", "../assets/relate-1.6.0/vault."))
shutil.copyfile(root / "examples/06-open-knowledge-format/LICENSE", runtime / "ACME-LICENSE.txt")
# Only versioned source files. Never include a reader's notes, trials or virtual environment.
tracked = subprocess.check_output(["git", "ls-files", "-z", "--", "."], cwd=root)
with ZipFile(dist / "markdown.zip", "w") as archive:
    for name in sorted(filter(None, tracked.decode().split("\0"))):
        info = ZipInfo("relate-examples/examples/04-markdown/" + name)
        info.external_attr = (0o100755 if name.endswith(".sh") else 0o100644) << 16
        archive.writestr(info, (root / name).read_bytes(), compress_type=ZIP_DEFLATED)
