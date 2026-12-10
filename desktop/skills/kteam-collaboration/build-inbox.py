"""Receive paired KTeam messages in the approved Build conversation."""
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

SCOPE_FAILURES = {
    "agent_approval_required", "agent_authentication_required", "agent_candidate_changed",
    "agent_connection_changed", "agent_invite_expired", "agent_link_not_found", "agent_link_revoked", "agent_room_forbidden",
    "conversation_identity_changed", "private_connection_required", "source_change_pending",
}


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
    if proc.returncode != 0:
        try:
            code = json.loads(proc.stderr.splitlines()[-1]).get("code")
        except (ValueError, IndexError, AttributeError):
            code = None
        scope_changed = isinstance(code, str) and code in SCOPE_FAILURES
        raise InboxError("waiting_for_binding" if scope_changed else "command_unavailable")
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


def session_messages(export, session, workspace):
    info = export.get("info", {})
    require(info.get("id") == session and Path(info.get("directory", "")).resolve() == Path(workspace).resolve(),
            "session_changed")
    return export["messages"]


def idle_session(export, session, workspace):
    messages = [m["info"] for m in session_messages(export, session, workspace)]
    latest = next((m for m in reversed(messages) if m["role"] == "user"), None)
    if latest is None:
        return True
    replies = [m for m in messages if m["role"] == "assistant" and m.get("parentID") == latest["id"]]
    return bool(replies and (replies[-1].get("finish") == "stop" or
                             (replies[-1].get("error") and replies[-1].get("time", {}).get("completed"))))


def confirmed_reply(export, session, workspace, prompt, stop_reason=None):
    messages = session_messages(export, session, workspace)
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
        self.root = directory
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

    def check_login(self, provider):
        require(provider and os.access(provider, os.X_OK), "fallback_unavailable")
        login = subprocess.run([provider, "auth", "status"], cwd=self.workspace,
                               env=self.env, capture_output=True, timeout=30)
        require(login.returncode == 0, "fallback_login_required")

    def reserved_sessions(self):
        paths = [self.root / "inbox.json", *(self.root / "groups").glob("room-*/inbox.json")]
        sessions = {self.config.get("desktopSession")}
        for path in paths:
            if path == self.state_path or not path.exists() or path.is_symlink() or path.parent.is_symlink():
                continue
            state = json.loads(path.read_text())
            if state.get("link") == self.config["link"]:
                sessions.add(state.get("session"))
                sessions.add(state.get("pending", {}).get("target", {}).get("session"))
        return sessions

    def open_session(self):
        self.check_login(self.config.get("provider"))
        client = ACP(self.config, self.env)
        try:
            hello = client.call("initialize", {"protocolVersion": 1, "clientCapabilities": {},
                                "clientInfo": {"name": "KTeam", "version": "1"}})
            require(hello.get("agentCapabilities", {}).get("loadSession"), "session_restore_unavailable")
            options = {"cwd": self.workspace, "mcpServers": []}
            session = self.state.get("session")
            group = self.config["room"] != self.direct_room
            reserved = self.reserved_sessions() if group else {self.config.get("desktopSession")}
            owned = not group or self.state.get("sessionRoom") == self.config["room"]
            if session and owned and session not in reserved:
                client.call("session/load", {**options, "sessionId": session})
            else:
                session = client.call("session/new", options)["sessionId"]
                require(re.fullmatch(r"ses_[a-zA-Z0-9]+", session), "invalid_session")
                require(session not in reserved, "session_room_conflict")
                self.state["session"] = session
                self.state["sessionRoom"] = self.config["room"]
                self.save()
            return client
        except BaseException:
            client.close()
            raise

    def export(self, target):
        # The CLI can exit before draining a long export into a pipe on macOS.
        # A private, unlinked regular file keeps the complete JSON on this device.
        with tempfile.TemporaryFile(dir=self.dir) as output:
            proc = subprocess.run([target["provider"], "export", target["session"]], cwd=target["workspace"],
                                  env=self.env, stdout=output, stderr=subprocess.DEVNULL, timeout=60)
            require(proc.returncode == 0, "provider_export_unavailable")
            output.seek(0)
            return json.load(output)

    def target(self, mode, session):
        require(mode in ("desktop-run", "acp"), "pending_target_unknown")
        provider = self.config.get("desktopProvider" if mode == "desktop-run" else "provider")
        require(session and provider, "pending_target_unknown")
        return {"mode": mode, "session": session, "provider": provider, "room": self.config["room"],
                "workspace": str(Path(self.workspace).resolve()), "profile": self.env.get("LINGEE_BUILD_DIR")}

    def read_reply(self):
        pending = self.state["pending"]
        target = pending.get("target")
        if target is None:
            # Older dispatched messages exported from the original persisted ACP session.
            target = self.target("acp", self.state.get("session"))
            pending["target"] = target
            self.save()
        require(target == self.target(target["mode"], target["session"]), "pending_target_changed")
        return confirmed_reply(self.export(target), target["session"], target["workspace"], pending["prompt"],
                               pending.get("stopReason"))

    def check_page(self, page):
        link = page.get("connection", {})
        require((link.get("id"), link.get("botId"), link.get("roomId"), page.get("roomId")) ==
                (self.config["link"], self.config["bot"], self.direct_room, self.config["room"]),
                "waiting_for_binding")

    def check_before_dispatch(self, item):
        page = self.agent("listen", "--room", self.config["room"], "--after", str(item["roomSequence"] - 1),
                          "--wait", "0")
        self.check_page(page)
        require(not page.get("paused", True), "paused")
        require(any(row["messageId"] == item["messageId"] and row["roomSequence"] == item["roomSequence"]
                    and row["text"] == item["text"] and not row["answered"] for row in page["requests"]),
                "origin_changed")

    def listen_while_busy(self):
        try:
            page = self.agent("listen", "--room", self.config["room"], "--after", str(self.state["cursor"]),
                              "--wait", "0")
        except InboxError as error:
            if str(error) != "command_unavailable":
                raise
            return
        except (OSError, ValueError, subprocess.SubprocessError):
            return  # Already-dispatched work can finish across a temporary host restart.
        self.check_page(page)
        require(not page.get("paused", True), "paused")

    def run_desktop(self, item, pending):
        target = self.target("desktop-run", self.config["desktopSession"])
        require(target["profile"], "desktop_fallback_profile_required")
        self.check_login(target["provider"])
        require(idle_session(self.export(target), target["session"], target["workspace"]), "desktop_session_busy")
        self.check_before_dispatch(item)
        with tempfile.NamedTemporaryFile(dir=self.dir, mode="w") as prompt, tempfile.TemporaryFile(dir=self.dir) as error:
            prompt.write(pending["prompt"])
            prompt.flush()
            pending.update(target=target, dispatched=True)
            self.save()
            self.status("processing")
            command = [target["provider"], "run", "--session", target["session"], "--dir", target["workspace"],
                       "--no-interactive", "--format", "jsonl", "--prompt-file", prompt.name]
            proc = subprocess.Popen(command, cwd=target["workspace"], env=self.env, stdin=subprocess.DEVNULL,
                                    stdout=subprocess.PIPE, stderr=error, start_new_session=True)
            progress = threading.Event()

            def read_progress():
                for line in proc.stdout:
                    try:
                        if isinstance(json.loads(line), dict):
                            progress.set()
                    except ValueError:
                        pass

            reader = threading.Thread(target=read_progress, daemon=True)
            reader.start()
            deadline = time.monotonic() + 600
            try:
                while proc.poll() is None:
                    try:
                        proc.wait(timeout=5)
                    except subprocess.TimeoutExpired:
                        self.listen_while_busy()
                        if progress.is_set():
                            progress.clear()
                            deadline = time.monotonic() + 600
                        require(time.monotonic() < deadline, "provider_timeout")
            finally:
                if proc.poll() is None:
                    try:
                        os.killpg(proc.pid, signal.SIGTERM)
                        proc.wait(timeout=3)
                    except ProcessLookupError:
                        pass
                    except subprocess.TimeoutExpired:
                        os.killpg(proc.pid, signal.SIGKILL)
                        proc.wait()
                reader.join(timeout=2)
            # An exit code or progress frame does not establish a final reply.
            # Authentication errors can also be reported with a successful exit.
            error.seek(0)
            diagnostic = error.read(65536).decode(errors="replace")
            if re.search(r"not authenticated|not logged in|login required|请.{0,16}登录|重新登录",
                         diagnostic, re.IGNORECASE):
                pending["diagnostic"] = "fallback_login_required"
                self.save()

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
            desktop_provider = self.config.get("desktopProvider")
            if (self.config["room"] == self.direct_room and desktop_provider and
                    os.path.isfile(desktop_provider) and os.access(desktop_provider, os.X_OK)):
                self.run_desktop(item, pending)
            else:
                client = self.open_session()
                try:
                    self.check_before_dispatch(item)
                    pending.update(target=self.target("acp", self.state["session"]), dispatched=True)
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
                raise InboxError(pending.get("diagnostic", "waiting_for_confirmed_result"))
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
        route = self.primary.route(item, desktop=self.config["room"] == self.direct_room)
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
        self.check_page(page)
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
