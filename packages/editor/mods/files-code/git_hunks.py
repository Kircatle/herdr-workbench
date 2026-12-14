"""Report zero-context Git hunk coordinates for two normalized editor buffers.

Each hunk is [old count, new start, new count, old start] in Git's numbering.
"""
import json
from pathlib import Path
import re
import subprocess
import sys
import tempfile


def hunks(before, after):
    with tempfile.TemporaryDirectory(prefix="herdr-git-lines-") as folder:
        base = Path(folder) / "base"
        base.write_bytes(before.encode("utf-8"))
        result = subprocess.run(
            ["git", "diff", "--no-index", "--no-ext-diff", "--no-textconv", "--no-color",
             "--no-indent-heuristic", "--inter-hunk-context=0", "--unified=0", "--text", "--", "base", "-"],
            cwd=folder, input=after.encode("utf-8"), stdout=subprocess.PIPE, check=False,
        )
    if result.returncode not in (0, 1):
        raise RuntimeError("Cannot compare editor text")
    header = rb"^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@"
    return [[int(old or 1), int(start), int(new or 1), int(old_start)]
            for old_start, old, start, new in re.findall(header, result.stdout, re.MULTILINE)]


if __name__ == "__main__":
    snapshot = Path(sys.argv[1])
    before, after = json.loads(snapshot.read_bytes())
    snapshot.unlink()
    print(json.dumps(hunks(before, after)))
