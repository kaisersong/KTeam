"""Receive messages for a paired KTeam Bot in a persistent Build ACP session."""
import fcntl
import json
import os
import queue
import re
import signal
import sqlite3
import subprocess
import sys
import tempfile
import threading
import time
from pathlib import Path

from build_primary import Primary, valid_group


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

    def call(self, method, params, while_busy=None):
        self.serial += 1
        self.write({"id": self.serial, "method": method, "params": params})
        deadline = time.monotonic() + 600
        next_poll = time.monotonic() + 5
        while True:
            now = time.monotonic()
            if while_busy and now >= next_poll:
                while_busy()
                next_poll = time.monotonic() + 5
            timeout = min(deadline, next_poll) if while_busy else deadline
            try:
                event = self.events.get(timeout=max(0, timeout - time.monotonic()))
            except queue.Empty:
                if time.monotonic() >= deadline:
                    raise InboxError("provider_timeout") from None
                continue
            deadline = time.monotonic() + 600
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


def confirmed_reply(export, session, workspace, prompt, stop_reason=None):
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
        body = message_body(final)
        if body:
            return body
    # Older workers did not persist the ACP stop reason. A recorded denial is
    # enough to report that tool outcome without assuming its actions succeeded.
    for part in final.get("parts", []):
        step = part.get("state", {})
        if (part.get("type") == "tool" and step.get("status") == "error" and
                step.get("error") == "The user rejected permission to use this specific tool call."):
            return "KTeam 收件提示：灵基开发请求的一项工具操作未获授权，本轮未返回最终答复。"
    if stop_reason and (final["info"].get("error") or final["info"].get("time", {}).get("completed")):
        return "KTeam 收件提示：灵基开发已结束本轮处理，未返回可交付的答复。"
    return ""


class Inbox:
    def __init__(self, directory, group=None):
        self.config = json.loads((directory / "config.json").read_text())
        self.direct_room = self.config["room"]
        self.dir = directory
        if group is not None:
            require(valid_group(group) and group != self.direct_room, "invalid_group")
            group_root = directory / "groups"
            require(not group_root.is_symlink(), "invalid_group_directory")
            self.dir = group_root / group
            self.dir.mkdir(mode=0o700, parents=True, exist_ok=True)
            require(not self.dir.is_symlink(), "invalid_group_directory")
            self.config.update(room=group, cutover=0)
        self.env = {**os.environ, "KTEAM_BUILD_CLI_FALLBACK": "1"}
        if self.config.get("buildDir"):
            self.env["LINGEE_BUILD_DIR"] = self.config["buildDir"]
        if self.config.get("toolBin"):
            tool_bin = Path(self.config["toolBin"])
            require(tool_bin.is_absolute(), "invalid_tool_directory")
            paths = [part for part in self.env.get("PATH", os.defpath).split(os.pathsep) if part]
            self.env["PATH"] = os.pathsep.join(dict.fromkeys([*paths, str(tool_bin)]))
        self.workspace = self.config["workspace"]
        self.state_path = self.dir / "inbox.json"
        self.state = (json.loads(self.state_path.read_text()) if self.state_path.exists()
                      else {"cursor": self.config["cutover"], "link": self.config["link"]})
        require(self.state["link"] == self.config["link"] and self.state["cursor"] >= self.config["cutover"],
                "cutover_changed")
        direct_state = directory / "inbox.json"
        if group is not None and "session" not in self.state and direct_state.exists():
            direct = json.loads(direct_state.read_text())
            if direct.get("link") == self.config["link"] and direct.get("session"):
                self.state["session"] = direct["session"]
        self.last_status = None
        self.primary = Primary(self.dir, self.config) if self.config.get("desktopSession") else None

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
        require(self.config.get("provider") and os.access(self.config["provider"], os.X_OK), "fallback_unavailable")
        login = subprocess.run([self.config["provider"], "auth", "status"], cwd=self.workspace,
                               env=self.env, capture_output=True, timeout=30)
        require(login.returncode == 0, "fallback_login_required")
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
        # The CLI can exit before draining a long export into a pipe on macOS.
        # A private, unlinked regular file keeps the complete JSON on this device.
        pending = self.state["pending"]
        with tempfile.TemporaryFile(dir=self.dir) as output:
            proc = subprocess.run([self.config["provider"], "export", session], cwd=self.workspace,
                                  env=self.env, stdout=output, stderr=subprocess.DEVNULL, timeout=60)
            require(proc.returncode == 0, "provider_export_unavailable")
            output.seek(0)
            export = json.load(output)
        return confirmed_reply(export, session, self.workspace, pending["prompt"], pending.get("stopReason"))

    def listen_while_busy(self):
        try:
            page = self.agent("listen", "--room", self.config["room"], "--after", str(self.state["cursor"]),
                              "--wait", "0")
        except (InboxError, OSError, ValueError, subprocess.SubprocessError):
            return  # Already-dispatched work can finish across a temporary host restart.
        require(page.get("connection", {}).get("id") == self.config["link"] and
                page.get("roomId") == self.config["room"], "waiting_for_binding")
        require(not page.get("paused"), "paused")

    def handle(self, item):
        pending = self.state.get("pending")
        if pending is None:
            destination = "原单聊" if self.config["room"] == self.direct_room else "原群聊"
            source = "群内 Bot 的点名" if item.get("sender", {}).get("kind") == "agent" else "用户消息"
            pending = {"origin": item["messageId"], "sequence": item["roomSequence"],
                       "prompt": (f"请直接在当前对话回复下面的{source}，收件进程会把最终正文送回{destination}。"
                                  "无需配置消息连接、查找连接文件或调用收发工具。\n"
                                  f"来信编号：{item['messageId']}\n{source}：\n{item['text'].strip()}")}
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
                turn = client.call("session/prompt", {"sessionId": self.state["session"],
                                   "prompt": [{"type": "text", "text": pending["prompt"]}]}, self.listen_while_busy)
                pending["stopReason"] = turn.get("stopReason")
                self.save()
            finally:
                client.close()
        if "answer" not in pending:
            pending["answer"] = self.read_reply()
            if not pending["answer"]:
                del pending["answer"]
                raise InboxError("waiting_for_confirmed_result")
            self.save()
        self.send_answer(item, pending["answer"], "cli")

    def send_answer(self, item, answer, owner):
        origin = item["messageId"]
        with tempfile.NamedTemporaryFile(dir=self.dir, mode="w") as body:
            body.write(answer)
            body.flush()
            receipt = self.agent("reply", "--room", self.config["room"], "--origin", origin,
                                 "--text-file", body.name)
            require(receipt.get("ok") and receipt.get("messageId"), "receipt_unconfirmed")
        if self.primary:
            self.primary.finish(origin, receipt["messageId"])
        self.state["cursor"] = item["roomSequence"]
        self.state["lastDelivery"] = {"origin": origin, "owner": owner, "receipt": receipt["messageId"]}
        self.state.pop("pending", None)
        self.save()
        self.status("listening")

    def route_item(self, item):
        require(self.primary is not None, "desktop_binding_required")
        origin = item["messageId"]
        pending = self.state.get("pending", {})
        require(not pending or pending["origin"] == origin, "pending_origin_changed")
        if pending.get("dispatched"):
            self.handle(item)  # Includes work started before desktop-first routing was installed.
            return
        route = self.primary.route(item)
        if route["owner"] == "cli":
            try:
                self.handle(item)
            except Exception:
                if not self.state.get("pending", {}).get("dispatched"):
                    self.primary.release_unstarted_cli(origin)
                raise
        elif route["answer"] is not None:
            self.send_answer(item, route["answer"], "desktop")
        else:
            self.status("desktop_processing" if route["owner"] else "waiting_for_desktop")
            time.sleep(1)

    def poll(self, wait="8"):
        page = self.agent("listen", "--room", self.config["room"], "--after", str(self.state["cursor"]),
                          "--wait", wait)
        link = page.get("connection", {})
        require((link.get("id"), link.get("botId"), link.get("roomId"), page.get("roomId")) ==
                (self.config["link"], self.config["bot"], self.direct_room, self.config["room"]),
                "waiting_for_binding")
        if page["paused"]:
            self.status("paused")
            if wait != "0":
                time.sleep(2)
            return
        if self.primary and self.last_status == "paused":
            self.reopen_routes()
            self.status("listening")
        requests = sorted((r for r in page["requests"] if r["roomSequence"] > self.state["cursor"]),
                          key=lambda r: r["roomSequence"])
        for item in requests:
            if item["answered"]:
                pending = self.state.get("pending")
                require(not pending or pending["origin"] == item["messageId"], "pending_origin_changed")
                self.state.pop("pending", None)
                if self.primary:
                    self.primary.finish(item["messageId"], "already_delivered")
                self.state["cursor"] = item["roomSequence"]
                self.save()
            else:
                # A new listen rechecks pause, revocation, and prior receipts before each next item.
                self.route_item(item)
                return
        else:
            require(not self.state.get("pending"), "pending_origin_missing")
            cursor = max([self.state["cursor"]] + [m["roomSequence"] for m in page["messages"]])
            if cursor > self.state["cursor"]:
                self.state["cursor"] = cursor
                self.save()
        self.status("listening")

    def reopen_routes(self):
        pending = self.state.get("pending", {})
        self.primary.reopen(pending.get("origin") if pending.get("dispatched") else None)

    def refresh_groups(self, previous):
        rooms = self.agent("rooms")["rooms"]
        groups = {}
        for room in rooms:
            room_id = room.get("roomId")
            if room.get("kind") == "group" and valid_group(room_id) and room_id != self.direct_room:
                group = previous.get(room_id)
                if group is None:
                    group = Inbox(self.dir, group=room_id)
                    group.reopen_routes()
                groups[room_id] = group
        return groups

    def serve(self):
        require(self.primary is not None, "desktop_binding_required")
        self.reopen_routes()
        self.status("listening")
        groups = {}
        refresh_at = 0
        while True:
            try:
                self.poll("0" if groups else "8")
            except (InboxError, ValueError, OSError, sqlite3.Error, subprocess.SubprocessError) as error:
                self.status(str(error) if isinstance(error, InboxError) else "service_unavailable")
                time.sleep(5)
            if time.monotonic() >= refresh_at:
                try:
                    groups = self.refresh_groups(groups)
                except (InboxError, ValueError, OSError, sqlite3.Error, subprocess.SubprocessError):
                    refresh_at = time.monotonic() + 5
                else:
                    refresh_at = time.monotonic() + 10
            for group in groups.values():
                try:
                    group.poll("0")
                except (InboxError, ValueError, OSError, sqlite3.Error, subprocess.SubprocessError) as error:
                    group.status(str(error) if isinstance(error, InboxError) else "service_unavailable")
            if groups:
                time.sleep(1)


def main():
    os.umask(0o077)
    directory = Path(sys.argv[1]).resolve()
    with (directory / "owner.lock").open("a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        worker = Inbox(directory)
        try:
            worker.serve()
        except (InboxError, ValueError, OSError, sqlite3.Error, subprocess.SubprocessError) as error:
            worker.status(str(error) if isinstance(error, InboxError) else "service_unavailable")
            raise SystemExit(1) from None


if __name__ == "__main__":
    signal.signal(signal.SIGTERM, lambda *_: sys.exit(0))
    main()
