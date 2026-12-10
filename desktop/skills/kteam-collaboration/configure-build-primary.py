"""Attach the original desktop task to an existing macOS inbox instance."""
import hashlib
import json
import os
import plistlib
import re
import secrets
import subprocess
import sys
import tempfile
from pathlib import Path


def atomic(path, data):
    with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as f:
        f.write(data)
        f.flush()
        os.fsync(f.fileno())
    os.replace(f.name, path)


def configure(directory, session):
    os.umask(0o077)
    src = Path(__file__).resolve().parent
    cfg = json.loads((directory / "config.json").read_text())
    state = json.loads((directory / "inbox.json").read_text()) if (directory / "inbox.json").exists() else {}
    if (not re.fullmatch("ses_[a-zA-Z0-9]+", session) or session == state.get("session") or
            cfg.get("desktopSession", session) != session or not re.fullmatch("invite-[0-9a-f]{32}", cfg["link"])):
        raise ValueError("invalid_desktop_binding")
    workspace = Path(cfg["workspace"]).resolve(strict=True)
    status = subprocess.run([cfg["kteam"], "agent", "status", "--connection", cfg["connectionFile"]],
                            cwd=workspace, capture_output=True, check=True, timeout=20)
    link = json.loads(status.stdout)["connection"]
    if (link["status"], link["id"], link["roomId"], link["botId"], link["driver"],
        Path(link["candidate"]["workspace"]).resolve()) != (
            "connected", cfg["link"], cfg["room"], cfg["bot"], "lingee", workspace):
        raise ValueError("connection_changed")
    bundle = Path(cfg.get("desktopApp", "/Applications/金蝶灵基.app")).resolve(strict=True)
    with (bundle / "Contents/Info.plist").open("rb") as metadata:
        executable = plistlib.load(metadata)["CFBundleExecutable"]
    if Path(executable).name != executable:
        raise ValueError("invalid_desktop_executable")
    host = (bundle / "Contents/MacOS" / executable).resolve(strict=True)
    if cfg.get("provider"):
        # The presence of a provider is the existing opt-in for background work.
        # Use the approved Build profile with the binary shipped by this app.
        bundled = (bundle / "Contents/Resources/bin/lingeebuild").resolve(strict=True)
        if bundle not in bundled.parents or not os.access(bundled, os.X_OK) or not cfg.get("buildDir"):
            raise ValueError("desktop_fallback_profile_required")
        profile = Path(cfg["buildDir"]).resolve(strict=True)
        if not profile.is_dir():
            raise ValueError("desktop_fallback_profile_required")
        cfg.update(desktopProvider=str(bundled), buildDir=str(profile))
    else:
        cfg.pop("desktopProvider", None)
    schema = Path(cfg["kteam"]).resolve().parents[1] / "app.asar.unpacked/node_modules/zod/index.js"
    schema.resolve(strict=True)
    plugin_dir = workspace / ".lingeebuild/plugins"
    plugin_dir.mkdir(exist_ok=True, parents=True, mode=0o700)
    if plugin_dir.resolve() != plugin_dir or directory.stat().st_mode & 0o077:
        raise ValueError("private_binding_required")
    keyfile = directory / "desktop.key"
    if not keyfile.exists():
        if "desktopKeyHash" in cfg:
            raise ValueError("desktop_key_missing")
        with keyfile.open("x") as key:
            key.write(secrets.token_hex(32))
    digest = hashlib.sha256(keyfile.read_text().strip().encode()).hexdigest()
    if cfg.get("desktopKeyHash", digest) != digest:
        raise ValueError("desktop_key_changed")
    binding = {"directory": str(directory), "workspace": str(workspace), "link": cfg["link"], "session": session}
    module = (directory / "build-primary.mjs").as_uri()
    contents = ("import {desktopInbox} from " + json.dumps(module) + ";\nimport {z} from " +
                json.dumps(schema.as_uri()) + ";\nexport const KTeamDesktop = project => desktopInbox(project, " +
                json.dumps(binding) + ", z);\n").encode()
    plugin = plugin_dir / ("kteam-primary-" + cfg["link"] + ".js")
    if plugin.is_symlink() or (plugin.exists() and plugin.read_bytes() != contents):
        raise ValueError("project_plugin_conflict")
    for name in ("build-primary.mjs", "build_primary.py", "build-inbox.py"):
        atomic(directory / name, (src / name).read_bytes())
    atomic(plugin, contents)
    cfg.update(desktopSession=session, desktopKeyHash=digest, desktopExecutable=str(host))
    atomic(directory / "config.json", json.dumps(cfg).encode())


if __name__ == "__main__":
    configure(Path(sys.argv[1]).resolve(strict=True), sys.argv[2])
