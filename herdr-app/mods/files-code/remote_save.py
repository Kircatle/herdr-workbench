"""Transport editor buffers over stdin for saving or source analysis."""
import json
import os
import shutil
import stat
import subprocess
import sys
import tempfile
from pathlib import Path


def replace_file(payload):
    target = Path(payload["path"]).resolve(strict=True)
    expected = payload["expected"].encode("utf-8")
    data = payload["text"].encode("utf-8")
    # Opening for update also checks file permissions before replacing it.
    with target.open("r+b") as current:
        if os.name == "posix":
            import fcntl
            fcntl.flock(current, fcntl.LOCK_EX)
        info = os.fstat(current.fileno())
        if not stat.S_ISREG(info.st_mode):
            raise ValueError("Only regular text files can be saved")
        if current.read() != expected:
            raise ValueError("File changed on disk")
        with tempfile.NamedTemporaryFile(dir=target.parent, delete=False) as out:
            temporary = Path(out.name)
        try:
            temporary.write_bytes(data)
            if hasattr(os, "chown"):
                staged = temporary.stat()
                if (staged.st_uid, staged.st_gid) != (info.st_uid, info.st_gid):
                    os.chown(temporary, info.st_uid, info.st_gid)
            shutil.copymode(target, temporary)
            current.seek(0)
            if not os.path.samestat(info, target.stat()) or current.read() != expected:
                raise ValueError("File changed on disk")
            if os.name == "nt":
                current.close()  # Windows cannot replace a file we still hold open.
            os.replace(temporary, target)
        finally:
            temporary.unlink(missing_ok=True)


def core_cli():
    return shutil.which("hc") or shutil.which("herdr-core") or str(Path.home() / ".local/bin/hc")


def main():
    op = sys.argv[1]
    if op == "receive":
        replace_file(json.load(sys.stdin.buffer))
    elif op == "stage":
        directory = Path(tempfile.mkdtemp(prefix="herdr-edit-"))
        stage = directory / "payload"
        stage.touch(mode=0o600)
        print(stage)
    elif op == "clean":
        stage = Path(sys.argv[2])
        stage.unlink(missing_ok=True)
        if stage.parent.exists():
            stage.parent.rmdir()
    elif op == "analyze":
        stage, machine, cwd, timeout, *args = sys.argv[2:]
        if machine:
            cmd = [core_cli(), "exec", "-i", "--on", machine, "--cwd", cwd,
                   "--timeout", timeout, "--", "python3", *args]
        else:
            cmd = [sys.executable, *args]
        # The view can close while the language server runs. Consume its private
        # snapshot before starting the subprocess, so cancellation leaves no copy.
        snapshot = Path(stage)
        source = snapshot.read_bytes()
        snapshot.unlink()
        snapshot.parent.rmdir()
        sys.exit(subprocess.run(cmd, cwd=None if machine else cwd, input=source).returncode)
    elif op == "send":
        machine, stage = sys.argv[2:]
        # Only the receiver code travels in argv. The user's file travels on stdin.
        with open(stage, "rb") as payload:
            result = subprocess.run([core_cli(), "exec", "-i", "--on", machine, "--", "python3", "-IBc",
                                     Path(__file__).read_text(), "receive"], stdin=payload)
        sys.exit(result.returncode)


if __name__ == "__main__":
    try:
        main()
    except (OSError, ValueError) as error:
        sys.exit(str(error))
