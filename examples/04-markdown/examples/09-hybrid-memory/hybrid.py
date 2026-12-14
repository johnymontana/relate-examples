from pathlib import Path

from relate_markdown_examples.hybrid import simulate
from relate_markdown_examples.store import version

if __name__ == "__main__":
    print(version())
    print(simulate(Path("working/hybrid")))
