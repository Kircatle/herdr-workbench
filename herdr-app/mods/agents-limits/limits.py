"""Read subscription usage for the Herdr Agents panel. Stdout contains display data only."""

from contextlib import closing
import datetime
import hashlib
import http.client
import json
import math
import os
from pathlib import Path
import re
import shutil
import sqlite3
import subprocess
import sys
import time


def number(value):
    return type(value) in (float, int) and math.isfinite(value)


def window(label, used, reset):
    if not number(used) or used < 0:
        return None
    return {"label": label, "left": max(0, 100 - used), "reset": reset}


def period(minutes):
    if not number(minutes) or minutes <= 0:
        return "период"
    if minutes % 1440 == 0:
        return f"{minutes // 1440:g} д"
    if minutes % 60 == 0:
        return f"{minutes // 60:g} ч"
    return f"{minutes:g} мин"


def latest_snapshot(path):
    # Large tool outputs can sit between two quota events. Read backwards and
    # discard long, unrelated records without loading the conversation into memory.
    with path.open("rb") as stream:
        # Recent Codex versions explicitly bind a session to an account and a user.
        # Older or unscoped sessions must keep independent observations.
        try:
            first = json.loads(stream.readline(1024 * 1024))
            meta = first.get("payload", {}) if first.get("type") == "session_meta" else {}
        except ValueError:
            meta = {}
        offset = stream.seek(0, os.SEEK_END)
        floor = max(0, offset - 16 * 1024 * 1024)
        tail = b""
        while offset > floor:
            size = min(offset - floor, 65536)
            offset -= size
            stream.seek(offset)
            lines = (stream.read(size) + tail).split(b"\n")
            tail = lines.pop(0) if offset else b""
            # A quota event is small. Keep only its possible prefix boundary.
            tail = tail[:65536]
            for line in reversed(lines):
                if b'"token_count"' not in line[:256] or b'"rate_limits"' not in line:
                    continue
                try:
                    event = json.loads(line)
                except ValueError:
                    continue
                payload = event.get("payload") or {}
                limits = payload.get("rate_limits")
                if event.get("type") != "event_msg" or payload.get("type") != "token_count" or not isinstance(limits, dict):
                    continue
                rows = []
                for name in ("primary", "secondary"):
                    item = limits.get(name) or {}
                    reset = item.get("resets_at")
                    row = window(period(item.get("window_minutes")), item.get("used_percent"),
                                 reset if number(reset) and reset > 0 else None)
                    if row:
                        rows.append(row)
                if rows:
                    when = datetime.datetime.fromisoformat(event["timestamp"].replace("Z", "+00:00"))
                    pool = limits.get("limit_name") or limits.get("limit_id")
                    account = [meta.get("creator_account_id"), meta.get("creator_user_id")]
                    group = None
                    if meta.get("account_scoped") is True and all(account):
                        account.extend([limits.get("limit_id") or limits.get("limit_name"), limits.get("plan_type")])
                        group = hashlib.sha256(json.dumps(account).encode()).hexdigest()
                    return {"windows": rows, "at": when.timestamp(),
                            "group": group,
                            "scope": pool if pool and pool != "codex" else "квота аккаунта"}
    return {"message": "сессия ещё не сообщила лимит"}


def open_names(pid):
    fd_dir = Path("/proc") / str(pid) / "fd"
    if fd_dir.is_dir():
        names = set()
        for fd in fd_dir.iterdir():
            try:
                names.add(os.readlink(fd))
            except FileNotFoundError:
                continue
    else:
        files = subprocess.run([shutil.which("lsof") or "/usr/sbin/lsof", "-nP", "-p", str(pid), "-Fn"],
                               capture_output=True, timeout=5)
        names = {os.fsdecode(line[1:]) for line in files.stdout.splitlines() if line.startswith(b"n")}
    return names


def connected_server(names, home):
    # A profile identifies a candidate daemon. Only use it if this client is
    # actually connected to its control socket.
    try:
        pid = json.loads((home / "app-server-daemon/daemon.pid").read_bytes())["pid"]
        control = home / "app-server-control/app-server-control.sock"
        paths = {str(control), str(control.resolve(strict=True))}
    except (OSError, KeyError, ValueError):
        return None
    if type(pid) is not int or pid <= 0:
        return None
    if sys.platform == "darwin":
        peers = {n[2:] for n in names if n.startswith("->0x")}
        files = subprocess.run([shutil.which("lsof") or "/usr/sbin/lsof", "-nP", "-a", "-U",
                                "-p", str(pid), "-Ffdn"], capture_output=True, timeout=4)
        device = None
        for line in os.fsdecode(files.stdout).splitlines():
            if line.startswith("f"):
                device = None
            elif line.startswith("d"):
                device = line[1:]
            elif line.startswith("n") and device in peers and line[1:] in paths:
                return pid
    elif sys.platform.startswith("linux") and shutil.which("ss"):
        # ss gives both Unix socket inodes. Match the unnamed client end and
        # the named server end, including ownership of the latter.
        sockets = subprocess.run(["ss", "-xHn"], capture_output=True, text=True, timeout=4)
        server_names = open_names(pid)
        for line in sockets.stdout.splitlines():
            fields = line.split()
            if (len(fields) >= 8 and fields[4] in paths and
                    f"socket:[{fields[5]}]" in server_names and f"socket:[{fields[7]}]" in names):
                return pid
    return None


def rollout_paths(names):
    return {Path(n) for n in names if re.search(r"/rollout-[^/]+\.jsonl$", n)}


def terminal_info(address):
    result = subprocess.run(["hc", "get", address, "--json"], capture_output=True, timeout=4)
    return json.loads(result.stdout) if result.returncode == 0 else {}


def titled_rollout(state_db, title, paths):
    # The Codex terminal title can include a status mark and a project suffix.
    # Compare complete thread names and require a unique, currently open file.
    clean = re.sub(r"^(?:[\u2800-\u28ff✋⏳✓✔✦●]\ufe0f?|\[ [!.] \])\s+", "", title)
    titles = {title, clean}
    titles.update(t.rsplit(" | ", 1)[0] for t in (title, clean))
    try:
        with closing(sqlite3.connect(state_db.as_uri() + "?mode=ro", uri=True, timeout=0.5)) as db:
            matches = {Path(path) for (path,) in db.execute(
                "SELECT rollout_path FROM threads WHERE name IN (%s)" % ",".join("?" for _ in titles),
                tuple(titles),
            ) if path} & paths
    except sqlite3.Error:
        return None
    return matches.pop() if len(matches) == 1 else None


def codex(address, pid):
    terminal = None
    if not pid:
        # Some versions of the window omit the foreground PID from terminals().
        terminal = terminal_info(address)
        pid = (terminal.get("foreground") or {}).get("pid")
    if not isinstance(pid, int) or pid <= 0:
        return {"message": "ожидание сессии"}
    names = open_names(pid)
    paths = rollout_paths(names)
    if len(paths) == 1:
        return latest_snapshot(paths.pop())
    if not paths:
        # Idle clients can close state.sqlite while retaining the log DB and
        # the CLI's per-process arg0 lock, even with a custom Codex home.
        homes = {Path(n).parent for n in names if re.search(r"/(?:state|logs)_\d+\.sqlite$", n)}
        homes.update(Path(n).parents[3] for n in names if re.search(r"/tmp/arg0[^/]*/codex-arg0[^/]*/\.lock$", n))
        for home in homes:
            server = connected_server(names, home)
            if server:
                names = open_names(server)
                paths = rollout_paths(names)
                break

    # A shared server can own several threads. Its latest observation is
    # usable only when every open rollout identifies the same account quota.
    snapshots = {}
    for path in paths:
        try:
            snapshots[path] = latest_snapshot(path)
        except FileNotFoundError:
            continue  # The daemon closed or archived this thread during the poll.
    groups = {s.get("group") for s in snapshots.values()}
    if len(groups) == 1 and None not in groups:
        return max(snapshots.values(), key=lambda s: s["at"])
    databases = {Path(n) for n in names if re.search(r"/state_\d+\.sqlite$", n)}
    if snapshots and len(databases) == 1:
        if terminal is None:
            terminal = terminal_info(address)
        if (terminal.get("foreground") or {}).get("pid") == pid and terminal.get("title"):
            path = titled_rollout(databases.pop(), terminal["title"], snapshots.keys())
            if path:
                return snapshots[path]
    return {"message": "нет данных этой сессии"}


def dollars(cents):
    whole, fraction = divmod(int(round(cents)), 100)
    return f"${whole},{fraction:02d}" if fraction else f"${whole}"


def additional_spending(used, limit):
    if not number(used) or used < 0:
        return "Доп. расходы · нет данных"
    text = f"Доп. расходы · потрачено {dollars(used)}"
    if number(limit) and limit > 0:
        text += f" из {dollars(limit)}"
    return text


def cursor_snapshot(data, member=None, included_reset=None, team=False):
    plan = data.get("planUsage") or {}
    member = member or {}
    used = member.get("includedPercentUsed")
    reset = included_reset if number(used) else None
    if not number(used):
        used = plan.get("totalPercentUsed")
    if used is None and number(plan.get("limit")) and plan["limit"] > 0 and number(plan.get("includedSpend")):
        used = 100 * plan["includedSpend"] / plan["limit"]
    reset = int(reset or data.get("billingCycleEnd") or 0) / 1000 or None
    buckets = [("Включено в тариф", used)] if number(used) else [
        ("Auto", plan.get("autoPercentUsed")), ("API", plan.get("apiPercentUsed"))]
    rows = [row for label, value in buckets if (row := window(label, value, reset))]
    if team:
        # Only the signed-in member's row measures their actual additional spend.
        # The generic CLI allowance can still show the full cap after usage.
        cap = member.get("effectivePerUserLimitDollars")
        extra = additional_spending(member.get("spendCents", 0) if member else None,
                                    cap * 100 if number(cap) else None)
    else:
        spend = data.get("spendLimitUsage") or {}
        extra = additional_spending(spend.get("individualUsed"), spend.get("individualLimit"))
    if not rows:
        return {"message": "план не сообщает процент", "extra": extra}
    return {"windows": rows, "at": time.time(), "scope": "текущий аккаунт Cursor CLI", "extra": extra}


def cursor():
    login = subprocess.run(["/usr/bin/security", "find-generic-password", "-s", "cursor-access-token",
                            "-a", "cursor-user", "-w"], capture_output=True, timeout=5)
    if login.returncode or not login.stdout.strip():
        return {"message": "вход Cursor CLI недоступен"}
    config_dir = Path(os.environ.get("CURSOR_CONFIG_DIR") or Path.home() / ".cursor")
    config = json.loads((config_dir / "cli-config.json").read_text())
    account = config.get("authInfo") or {}
    team = account.get("activeTeamId")
    user = account.get("userId")
    headers = {"Authorization": "Bearer " + login.stdout.decode().strip(), "Content-Type": "application/json",
               "Connect-Protocol-Version": "1", "x-cursor-client-type": "cli"}
    if type(team) is int and team > 0:
        headers["x-cursor-team-id"] = str(team)

    def report(method, query):
        conn = http.client.HTTPSConnection("api2.cursor.sh", timeout=5)
        try:
            conn.request("POST", "/aiserver.v1.DashboardService/" + method, body=json.dumps(query), headers=headers)
            response = conn.getresponse()
            return json.loads(response.read(1024 * 1024)) if response.status == 200 else {}
        except (OSError, ValueError, http.client.HTTPException):
            return {}
        finally:
            conn.close()

    members = {}
    member = None
    if team and user and account.get("email"):
        members = report("GetTeamSpend", {"teamId": team, "userId": user, "searchTerm": account["email"],
                                          "page": 1, "pageSize": 1})
        member = next((r for r in members.get("teamMemberSpend", []) if r.get("userId") == user), None)
    usage = {} if member and number(member.get("includedPercentUsed")) else report("GetCurrentPeriodUsage", {})
    return cursor_snapshot(usage, member, members.get("includedUsageResetsAt"), team=bool(team))


if __name__ == "__main__":
    try:
        if sys.argv[1:] == ["cursor"]:
            result = cursor()
        else:
            _, kind, address, pid = sys.argv
            if kind != "codex" or not re.fullmatch(r"t[a-z0-9]+", address):
                raise ValueError("invalid terminal")
            result = codex(address, int(pid))
    except (ValueError, KeyError, TypeError, OSError, subprocess.SubprocessError, http.client.HTTPException):
        result = {"message": "не удалось обновить лимит"}
    print(json.dumps(result, ensure_ascii=False))
