"""Arbitrate KTeam messages between the approved desktop task and a last-resort CLI."""
import fcntl
import hashlib
import hmac
import json
import os
import re
import sqlite3
import subprocess
import sys
import time
from contextlib import closing
from pathlib import Path


def valid_group(room):
    return isinstance(room, str) and re.fullmatch(r"room-[A-Za-z0-9_-]{1,100}", room) is not None


def joined_routes(directory, config, routes):
    yield config["room"], routes[config["room"]]
    for path in sorted((directory / "groups").glob("room-*")):
        if path.is_dir() and not path.is_symlink() and valid_group(path.name) and path.name != config["room"]:
            if path.name not in routes:
                routes[path.name] = Primary(path, {**config, "room": path.name})
            yield path.name, routes[path.name]


class Primary:
    def __init__(self, directory, config):
        self.config = config
        stamp = json.dumps([config["link"], config["room"], config["desktopSession"]]).encode()
        self.path = directory / ("delivery-" + hashlib.sha256(stamp).hexdigest()[:24] + ".sqlite")
        with closing(self.connect()) as db:
            db.execute("BEGIN IMMEDIATE")
            db.execute("""CREATE TABLE IF NOT EXISTS delivery (
                origin TEXT PRIMARY KEY, seq INTEGER NOT NULL UNIQUE, body TEXT,
                deadline REAL NOT NULL, owner TEXT, invocation TEXT, answer TEXT, receipt TEXT)""")
            if "answer_hash" not in {col["name"] for col in db.execute("PRAGMA table_info(delivery)")}:
                db.execute("ALTER TABLE delivery ADD COLUMN answer_hash TEXT")
            db.commit()

    def connect(self):
        db = sqlite3.connect(self.path, timeout=5, isolation_level=None)
        db.row_factory = sqlite3.Row
        return db

    def route(self, item, now=None):
        now = time.time() if now is None else now
        origin = item["messageId"]
        body = item["text"]
        if item.get("sender", {}).get("kind") == "agent":
            body = "群内 Bot 点名你的消息：\n" + body
        with closing(self.connect()) as db:
            db.execute("BEGIN IMMEDIATE")
            db.execute("INSERT OR IGNORE INTO delivery(origin,seq,body,deadline) VALUES(?,?,?,?)",
                       (origin, item["roomSequence"], body, now + 20))
            row = db.execute("SELECT * FROM delivery WHERE origin=? AND seq=?", (origin, item["roomSequence"])).fetchone()
            if row is None or (row["body"] != body and not row["receipt"]):
                raise ValueError("different_message")
            if row["owner"] is None and now >= row["deadline"]:
                db.execute("UPDATE delivery SET owner='cli' WHERE origin=?", (origin,))
            row = db.execute("SELECT owner, answer, receipt FROM delivery WHERE origin=?", (origin,)).fetchone()
            db.commit()
            return dict(row)

    def reopen(self, dispatched=None):
        # A service outage or a paused room must not count as the desktop's
        # opportunity to claim. Only release CLI reservations that never dispatched.
        with closing(self.connect()) as db:
            db.execute("""UPDATE delivery SET owner=NULL, deadline=? WHERE receipt IS NULL AND
                       (owner IS NULL OR (owner='cli' AND origin IS NOT ?))""", (time.time() + 20, dispatched))

    def release_unstarted_cli(self, origin):
        with closing(self.connect()) as db:
            db.execute("UPDATE delivery SET owner=NULL, deadline=? WHERE origin=? AND owner='cli' AND receipt IS NULL",
                       (time.time() + 20, origin))

    def claim(self, invocation, authorized):
        with closing(self.connect()) as db:
            row = db.execute("""SELECT origin,seq FROM delivery WHERE receipt IS NULL AND
                             (owner IS NULL OR (owner='desktop' AND invocation=? AND answer IS NULL))
                             ORDER BY seq LIMIT 1""", (invocation,)).fetchone()
            if row is None or not authorized(row["origin"], row["seq"]):
                return None
            # The permission check can overlap the fallback deadline or another
            # waiter. Compare and assign in one transaction before disclosing text.
            db.execute("BEGIN IMMEDIATE")
            db.execute("UPDATE delivery SET owner='desktop', invocation=? WHERE origin=? AND owner IS NULL",
                       (invocation, row["origin"]))
            result = db.execute("""SELECT origin,body FROM delivery WHERE origin=? AND owner='desktop'
                                AND invocation=? AND answer IS NULL AND receipt IS NULL""",
                                (row["origin"], invocation)).fetchone()
            db.commit()
            return dict(result) if result is not None else None

    def submit(self, origin, answer):
        if not isinstance(answer, str) or not answer.strip() or len(answer) > 32768:
            raise ValueError("invalid_answer")
        digest = hashlib.sha256(answer.encode()).hexdigest()
        with closing(self.connect()) as db:
            db.execute("BEGIN IMMEDIATE")
            row = db.execute("SELECT owner,answer,answer_hash,receipt FROM delivery WHERE origin=?", (origin,)).fetchone()
            if row is None or row["owner"] != "desktop":
                raise ValueError("different_owner")
            if ((row["answer_hash"] is not None and row["answer_hash"] != digest) or
                    (row["answer"] is not None and row["answer"] != answer)):
                raise ValueError("answer_changed")
            if row["receipt"] is None:
                db.execute("UPDATE delivery SET answer=?, answer_hash=? WHERE origin=?", (answer, digest, origin))
            db.commit()
            return row["receipt"]

    def has_origin(self, origin):
        with closing(self.connect()) as db:
            return db.execute("SELECT 1 FROM delivery WHERE origin=?", (origin,)).fetchone() is not None

    def finish(self, origin, receipt):
        with closing(self.connect()) as db:
            db.execute("BEGIN IMMEDIATE")
            db.execute("UPDATE delivery SET receipt=COALESCE(receipt,?),body=NULL,answer=NULL WHERE origin=?",
                       (receipt, origin))
            db.execute("""DELETE FROM delivery WHERE receipt IS NOT NULL AND seq NOT IN
                       (SELECT seq FROM delivery WHERE receipt IS NOT NULL ORDER BY seq DESC LIMIT 32)""")
            db.commit()


def desktop_parent(pid, executable):
    expected = Path(executable).resolve(strict=True)
    for _ in range(12):
        if pid <= 1:
            return False
        process = subprocess.run(["/bin/ps", "-p", str(pid), "-o", "ppid=,comm="],
                                 capture_output=True, text=True, timeout=3)
        fields = process.stdout.strip().split(None, 1)
        if process.returncode or len(fields) != 2:
            return False
        if Path(fields[1]).resolve() == expected:
            return True
        pid = int(fields[0])
    return False


def tool(directory, request):
    cfg = json.loads((directory / "config.json").read_text())
    token = request["key"]
    if (request["session"] != cfg["desktopSession"] or request["link"] != cfg["link"] or
            not hmac.compare_digest(hashlib.sha256(token.encode()).hexdigest(), cfg["desktopKeyHash"])):
        raise ValueError("binding_changed")
    parent = os.getppid()
    if not desktop_parent(parent, cfg["desktopExecutable"]):
        raise ValueError("desktop_host_required")
    routes = Primary(directory, cfg)
    routes_by_room = {cfg["room"]: routes}

    def parent_alive():
        return parent > 1 and os.getppid() == parent

    def authorized(room, origin, seq):
        cmd = [cfg["kteam"], "agent", "listen", "--connection", cfg["connectionFile"],
               "--room", room, "--after", str(seq - 1), "--wait", "0"]
        check = subprocess.run(cmd, cwd=cfg["workspace"], capture_output=True, timeout=20)
        if check.returncode:
            return False
        page = json.loads(check.stdout)
        link = page.get("connection", {})
        return (parent_alive() and link.get("id") == cfg["link"] and link.get("botId") == cfg["bot"] and
                link.get("roomId") == cfg["room"] and page.get("roomId") == room and not page.get("paused", True) and
                any(item["messageId"] == origin and not item["answered"] for item in page.get("requests", [])))

    def submit_answer():
        for _, route in joined_routes(directory, cfg, routes_by_room):
            if route.has_origin(request["origin"]):
                return route.submit(request["origin"], request["answer"])
        raise ValueError("unknown_origin")

    if request["action"] in ("wait", "reply_and_wait"):
        invocation = request["invocation"]
        if not isinstance(invocation, str) or not 1 <= len(invocation) <= 200:
            raise ValueError("invalid_invocation")
        # Persist the answer before waiting. The inbox delivers it independently;
        # cancellation of this wait must not roll back a submitted reply.
        if request["action"] == "reply_and_wait":
            submit_answer()
        # Keep presence in the kernel. An idle desktop should not fsync a
        # heartbeat every second, and closing the task must release presence.
        with routes.path.with_suffix(".wait").open("a") as waiter:
            fcntl.flock(waiter, fcntl.LOCK_EX | fcntl.LOCK_NB)
            while parent_alive():
                for room, route in joined_routes(directory, cfg, routes_by_room):
                    result = route.claim(invocation, lambda origin, seq: authorized(room, origin, seq))
                    if result is not None:
                        return {**result, "roomId": room}
                time.sleep(1)
            raise ValueError("desktop_parent_closed")
    if request["action"] == "reply":
        receipt = submit_answer()
        return {"accepted": True, "receipt": receipt}
    raise ValueError("invalid_action")


if __name__ == "__main__":
    os.umask(0o077)
    try:
        print(json.dumps(tool(Path(sys.argv[1]), json.load(sys.stdin)), ensure_ascii=False))
    except (KeyError, ValueError, OSError, sqlite3.Error, subprocess.SubprocessError):
        sys.exit("desktop_inbox_unavailable")
