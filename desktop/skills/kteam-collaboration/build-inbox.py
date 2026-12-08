"""Receive new messages for a paired KTeam DM in a persistent Build ACP session."""
import fcntl
import json
import os
import queue
import re
import signal
import subprocess
import sys
import tempfile
import threading
import time
from pathlib import Path


class InboxError(Exception):
    pass


def require(value, reason):
    if not value:
        raise InboxError(reason)


def store(path, data):
    with tempfile.NamedTemporaryFile(dir=path.parent, delete=False, mode="w") as out:
        json.dump(data, out, ensure_ascii=False)
        out.flush()
        os.fsync(out.fileno())
    os.replace(out.name, path)


def result(command, cwd, env, timeout=30):
    proc = subprocess.run(command, cwd=cwd, env=env, capture_output=True, timeout=timeout)
    require(proc.returncode == 0, "command_unavailable")
    return json.loads(proc.stdout)


class ACP:
    def __init__(self, binding, env):
        self.events = queue.Queue()
        self.serial = 0
        self.proc = subprocess.Popen(
            [binding["provider"], "acp", "--cwd", binding["workspace"]],
            cwd=binding["workspace"], env=env, stdin=subprocess.PIPE, stdout=subprocess.PIPE,
            stderr=subprocess.DEVNULL, text=True, start_new_session=True)
        threading.Thread(target=self.read, daemon=True).start()

    def read(self):
        try:
            for line in self.proc.stdout:
                self.events.put(json.loads(line))
        finally:
            self.events.put(None)

    def write(self, message):
        self.proc.stdin.write(json.dumps({"jsonrpc": "2.0", **message}) + "\n")
        self.proc.stdin.flush()

    def call(self, method, params):
        self.serial += 1
        self.write({"id": self.serial, "method": method, "params": params})
        while True:
            try:
                event = self.events.get(timeout=600)
            except queue.Empty:
                raise InboxError("provider_timeout") from None
            require(event is not None, "provider_closed")
            if "method" in event and "id" in event:
                # This client has no interactive approval UI or additional client tools.
                response = ({"result": {"outcome": {"outcome": "cancelled"}}}
                            if event["method"] == "session/request_permission"
                            else {"error": {"code": -32601, "message": "Unsupported client capability"}})
                self.write({"id": event["id"], **response})
            elif "method" not in event and event.get("id") == self.serial:
                require("result" in event, "provider_request_failed")
                return event["result"]

    def close(self):
        try:
            self.proc.stdin.close()
        except OSError:
            pass
        try:
            self.proc.wait(timeout=2)
        except subprocess.TimeoutExpired:
            self.proc.terminate()
            try:
                self.proc.wait(timeout=3)
            except subprocess.TimeoutExpired:
                self.proc.kill()
                self.proc.wait()


def message_body(message):
    return "".join(p.get("text", "") for p in message.get("parts", [])
                   if p.get("type") == "text" and not p.get("synthetic") and not p.get("ignored")).strip()


def confirmed_reply(export, session, workspace, prompt):
    info = export.get("info", {})
    require(info.get("id") == session and Path(info.get("directory", "")).resolve() == Path(workspace).resolve(),
            "session_changed")
    messages = export["messages"]
    users = [m["info"]["id"] for m in messages if m["info"]["role"] == "user" and message_body(m) == prompt]
    if len(users) != 1:
        return ""
    replies = [m for m in messages if m["info"]["role"] == "assistant" and m["info"].get("parentID") == users[0]]
    if not replies:
        return ""
    final = replies[-1]
    if final["info"].get("finish") == "stop" and not final["info"].get("error"):
        return message_body(final)
    return ""


class Inbox:
    def __init__(self, directory):
        self.dir = directory
        self.config = json.loads((directory / "config.json").read_text())
        self.env = {**os.environ, "LINGEE_BUILD_DIR": self.config["buildDir"]}
        self.workspace = self.config["workspace"]
        self.state_path = directory / "inbox.json"
        self.state = (json.loads(self.state_path.read_text()) if self.state_path.exists()
                      else {"cursor": self.config["cutover"], "link": self.config["link"]})
        require(self.state["link"] == self.config["link"] and self.state["cursor"] >= self.config["cutover"],
                "cutover_changed")
        self.last_status = None

    def status(self, phase):
        if self.last_status != phase:
            store(self.dir / "status.json", {"phase": phase, "at": int(time.time())})
            self.last_status = phase

    def save(self):
        store(self.state_path, self.state)

    def agent(self, command, *args):
        return result([self.config["kteam"], "agent", command, "--connection", self.config["connectionFile"], *args],
                      self.workspace, os.environ)

    def open_session(self):
        client = ACP(self.config, self.env)
        try:
            hello = client.call("initialize", {"protocolVersion": 1, "clientCapabilities": {},
                                "clientInfo": {"name": "KTeam", "version": "1"}})
            require(hello.get("agentCapabilities", {}).get("loadSession"), "session_restore_unavailable")
            options = {"cwd": self.workspace, "mcpServers": []}
            if "session" in self.state:
                client.call("session/load", {**options, "sessionId": self.state["session"]})
            else:
                session = client.call("session/new", options)["sessionId"]
                require(re.fullmatch(r"ses_[a-zA-Z0-9]+", session), "invalid_session")
                self.state["session"] = session
                self.save()
            return client
        except BaseException:
            client.close()
            raise

    def read_reply(self):
        session = self.state["session"]
        export = result([self.config["provider"], "export", session], self.workspace, self.env)
        return confirmed_reply(export, session, self.workspace, self.state["pending"]["prompt"])

    def handle(self, item):
        pending = self.state.get("pending")
        if pending is None:
            pending = {"origin": item["messageId"], "sequence": item["roomSequence"],
                       "prompt": "KTeam 单聊来信（" + item["messageId"] + "）\n" + item["text"].strip()}
            self.state["pending"] = pending
            self.save()
        require(pending["origin"] == item["messageId"], "pending_origin_changed")
        if not pending.get("dispatched"):
            client = self.open_session()
            try:
                # After this point recovery checks the provider's record before taking any other action.
                pending["dispatched"] = True
                self.save()
                self.status("processing")
                client.call("session/prompt", {"sessionId": self.state["session"],
                            "prompt": [{"type": "text", "text": pending["prompt"]}]})
            finally:
                client.close()
        if "answer" not in pending:
            pending["answer"] = self.read_reply()
            if not pending["answer"]:
                del pending["answer"]
                raise InboxError("waiting_for_confirmed_result")
            self.save()
        with tempfile.NamedTemporaryFile(dir=self.dir, mode="w") as body:
            body.write(pending["answer"])
            body.flush()
            receipt = self.agent("reply", "--room", self.config["room"], "--origin", pending["origin"],
                                 "--text-file", body.name)
            require(receipt.get("ok") and receipt.get("messageId"), "receipt_unconfirmed")
        self.state["cursor"] = pending["sequence"]
        del self.state["pending"]
        self.save()

    def poll(self):
        page = self.agent("listen", "--room", self.config["room"], "--after", str(self.state["cursor"]),
                          "--wait", "8")
        link = page.get("connection", {})
        require((link.get("id"), link.get("botId"), link.get("roomId"), page.get("roomId")) ==
                (self.config["link"], self.config["bot"], self.config["room"], self.config["room"]),
                "waiting_for_binding")
        if page["paused"]:
            self.status("paused")
            time.sleep(2)
            return
        requests = sorted((r for r in page["requests"] if r["roomSequence"] > self.state["cursor"]),
                          key=lambda r: r["roomSequence"])
        for item in requests:
            if item["answered"]:
                pending = self.state.get("pending")
                require(not pending or pending["origin"] == item["messageId"], "pending_origin_changed")
                self.state.pop("pending", None)
                self.state["cursor"] = item["roomSequence"]
                self.save()
            else:
                # A new listen rechecks pause, revocation, and prior receipts before each next item.
                self.handle(item)
                break
        else:
            require(not self.state.get("pending"), "pending_origin_missing")
            cursor = max([self.state["cursor"]] + [m["roomSequence"] for m in page["messages"]])
            if cursor > self.state["cursor"]:
                self.state["cursor"] = cursor
                self.save()
        self.status("listening")

    def serve(self):
        logged_in = subprocess.run([self.config["provider"], "auth", "status"], cwd=self.workspace, env=self.env,
                                   capture_output=True, timeout=30)
        require(logged_in.returncode == 0, "provider_login_required")
        self.open_session().close()
        self.status("session_ready")
        while True:
            try:
                self.poll()
            except (InboxError, ValueError, OSError, subprocess.SubprocessError) as error:
                self.status(str(error) if isinstance(error, InboxError) else "service_unavailable")
                time.sleep(5)


def main():
    os.umask(0o077)
    directory = Path(sys.argv[1]).resolve()
    with (directory / "owner.lock").open("a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        worker = Inbox(directory)
        try:
            worker.serve()
        except (InboxError, ValueError, OSError, subprocess.SubprocessError) as error:
            worker.status(str(error) if isinstance(error, InboxError) else "service_unavailable")
            raise SystemExit(1) from None


if __name__ == "__main__":
    signal.signal(signal.SIGTERM, lambda *_: sys.exit(0))
    main()
