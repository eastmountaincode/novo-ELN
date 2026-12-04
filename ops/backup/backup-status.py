"""Publish success receipts from the Novo backup and mirror jobs."""

import argparse
import fcntl
import json
import os
import re
import subprocess
import sys
import tempfile
from datetime import datetime, timedelta, timezone
from pathlib import Path


BASE = Path(__file__).resolve().parent
ARCHIVE_NAME = re.compile(r"novo-backup1-20260930-\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z")
RECEIVE_COMMAND = "novo-publish-backup-status"


def load(path):
    return json.loads(path.read_text())


def utc_now():
    return datetime.now(timezone.utc)


def receipt(archive, at):
    if not isinstance(archive, str) or not ARCHIVE_NAME.fullmatch(archive):
        raise ValueError("Invalid Novo archive name")
    if not isinstance(at, str) or len(at) > 40:
        raise ValueError("Invalid receipt timestamp")
    timestamp = datetime.fromisoformat(at.replace("Z", "+00:00"))
    if timestamp.tzinfo is None or timestamp > utc_now() + timedelta(minutes=5):
        raise ValueError("Invalid receipt timestamp")
    return {"archive": archive, "at": timestamp.astimezone(timezone.utc).isoformat(timespec="microseconds")}


def update_status(path, receipts):
    with (BASE / "backup-status.lock").open("a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        status = load(path) if path.exists() else {}
        for field, value in receipts.items():
            previous = status.get(field)
            if previous is None or value["at"] >= previous["at"]:
                status[field] = value
        status["checkedAt"] = utc_now().isoformat()
        pending = None
        try:
            with tempfile.NamedTemporaryFile(mode="w", dir=path.parent, prefix=".backup-status-", delete=False) as handle:
                pending = Path(handle.name)
                json.dump(status, handle)
            pending.replace(path)
        finally:
            if pending is not None:
                pending.unlink(missing_ok=True)


def publish_local(path):
    completed = load(BASE / "last-success.json")
    update_status(path, {"local": receipt(completed["archive"], completed["completed_at"])})


def send_mirror():
    config = load(BASE / "status-sender.json")
    completed = load(BASE / "last-success.json")
    payload = {"mirror": receipt(completed["latest_archive"], completed["completed_at"])}
    verification = BASE / "last-integrity-check.json"
    if verification.is_file():
        check = load(verification)
        if check.get("full_archive_read") is True and check.get("matches_production") is True:
            payload["verified"] = receipt(check["archive"], check["verified_at"])
    ssh = [
        "ssh", "-i", config["key"], "-o", "IdentitiesOnly=yes", "-o", "BatchMode=yes",
        "-o", "StrictHostKeyChecking=yes", "-o", "UserKnownHostsFile=" + str(BASE / "known_hosts"),
        "-o", "HostKeyAlias=novo-backup1-20260930", "-o", "ConnectTimeout=10",
        config["destination"], RECEIVE_COMMAND,
    ]
    subprocess.run(ssh, input=json.dumps(payload), text=True, check=True, timeout=30)


def receive_mirror(path):
    if os.environ.get("SSH_ORIGINAL_COMMAND") != RECEIVE_COMMAND:
        raise ValueError("Only backup status publication is allowed")
    source = sys.stdin.buffer.read(8193)
    if len(source) > 8192:
        raise ValueError("Backup status receipt is too large")
    payload = json.loads(source)
    if not isinstance(payload, dict) or "mirror" not in payload or payload.keys() - {"mirror", "verified"}:
        raise ValueError("Invalid mirror status receipt")
    receipts = {key: receipt(value["archive"], value["at"]) for key, value in payload.items()}
    update_status(path, receipts)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("command", choices=("publish-local", "send-mirror", "receive-mirror"))
    parser.add_argument("--output", type=Path)
    args = parser.parse_args()
    os.umask(0o077)
    if args.command == "send-mirror":
        send_mirror()
    elif args.output is None or not args.output.is_absolute():
        parser.error("an absolute --output path is required")
    elif args.command == "publish-local":
        publish_local(args.output)
    else:
        receive_mirror(args.output)
    print("Novo backup status published", flush=True)


if __name__ == "__main__":
    try:
        main()
    except (OSError, ValueError, KeyError, TypeError, subprocess.SubprocessError) as error:
        sys.exit(f"Novo backup status publication failed ({type(error).__name__})")
