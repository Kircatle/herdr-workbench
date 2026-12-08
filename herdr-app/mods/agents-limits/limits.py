"""Read subscription usage for the Herdr Agents panel. Stdout contains display data only."""

import datetime
import hashlib
import http.client
import json
import math
import os
from pathlib import Path
import re
import shutil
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
                        account.extend([limits.get("limit_id"), limits.get("plan_type")])
                        group = hashlib.sha256(json.dumps(account).encode()).hexdigest()
                    return {"windows": rows, "at": when.timestamp(),
                            "group": group,
                            "scope": pool if pool and pool != "codex" else "квота аккаунта"}
    return {"message": "сессия ещё не сообщила лимит"}


def codex(address, pid):
    if not pid:
        # Some versions of the window omit the foreground PID from terminals().
        p = subprocess.run(["hc", "get", address, "--json"], capture_output=True, timeout=4)
        if p.returncode == 0:
            pid = (json.loads(p.stdout).get("foreground") or {}).get("pid")
    if not isinstance(pid, int) or pid <= 0:
        return {"message": "ожидание сессии"}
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
        names = {os.fsdecode(line[1:]) for line in files.stdout.splitlines() if line.startswith(b"n/")}
    paths = {Path(name) for name in names if re.search(r"/rollout-[^/]+\.jsonl$", name)}
    if len(paths) != 1:
        return {"message": "нет данных этой сессии"}
    return latest_snapshot(paths.pop())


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
