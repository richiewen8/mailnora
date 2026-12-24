"""Cold snapshots for the bundled Compose service with local RocksDB storage."""
import argparse
import hashlib
import hmac
import json
import os
from pathlib import Path
import re
import subprocess
import tarfile
import tempfile


def run(*args, **kwargs):
    return subprocess.run(args, check=True, **kwargs)


def output(*args):
    return run(*args, stdout=subprocess.PIPE, text=True).stdout.strip()


def container(project):
    cid = output("docker", "compose", "-p", project, "ps", "-aq", "mail")
    if len(cid.splitlines()) != 1:
        raise ValueError("Expected exactly one mail container")
    info = json.loads(output("docker", "inspect", cid))[0]
    mounts = {m["Destination"]: m.get("Name") for m in info["Mounts"]}
    for path, volume in (("/etc/mailnora", "config"), ("/var/lib/mailnora", "data")):
        if mounts.get(path) != f"{project}_{volume}":
            raise ValueError(f"Unexpected volume at {path}")
    return info


def helper(info, mode, user="2000:2000"):
    return ["docker", "run", "--rm", "-i", "--network", "none",
            "--volumes-from", info["Id"] + ":" + mode,
            "--user", user, "--entrypoint", "sh", info["Image"], "-ec"]


def checksum(path):
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def validate(path):
    found_config = False
    manifest = None
    manifests = set()
    with tarfile.open(path, "r|gz") as archive:
        for item in archive:
            parts = Path(item.name).parts
            if (".." in parts or not (item.isfile() or item.isdir()) or
                    parts[:2] != ("etc", "mailnora") and parts[:3] != ("var", "lib", "mailnora")):
                raise ValueError(f"Unexpected archive entry {item.name!r}")
            if item.isfile() and item.size:
                if item.name == "etc/mailnora/config.json":
                    config = json.loads(archive.extractfile(item).read(1024 * 1024))
                    found_config = (config.get("@type") == "RocksDb" and
                                    config.get("path", "").rstrip("/") in ("/var/lib/mailnora", "/var/lib/stalwart"))
                elif item.name == "var/lib/mailnora/CURRENT":
                    manifest = archive.extractfile(item).read(128).decode("ascii").strip()
                elif re.fullmatch(r"var/lib/mailnora/MANIFEST-[0-9]+", item.name):
                    manifests.add(parts[-1])
    if not found_config or manifest not in manifests:
        raise ValueError("Expected local RocksDB config, CURRENT and its manifest")


def backup(project, path):
    digest = Path(str(path) + ".sha256")
    if path.exists() or digest.exists():
        raise FileExistsError("Choose a new backup filename")
    info = container(project)
    if info["State"]["Status"] != "running":
        raise ValueError("Start the mail service before taking a snapshot")
    with tempfile.TemporaryDirectory(dir=path.parent) as staging:
        tmp = Path(staging) / "snapshot"
        with tmp.open("xb") as stream:
            try:
                run("docker", "stop", "-t", "120", info["Id"])
                state = json.loads(output("docker", "inspect", info["Id"]))[0]["State"]
                if state["Status"] != "exited" or state["ExitCode"] != 0:
                    raise RuntimeError("Mail service did not shut down cleanly")
                run(*helper(info, "ro"), "cd / && tar czf - etc/mailnora var/lib/mailnora",
                    stdin=subprocess.DEVNULL, stdout=stream)
                stream.flush()
                os.fsync(stream.fileno())
            finally:
                run("docker", "start", info["Id"])
        validate(tmp)
        sha = checksum(tmp)
        os.link(tmp, path)
        with digest.open("x") as out:
            out.write(sha + "\n")
        print("Snapshot complete. Save the matching image", info["Image"])


def verify(path):
    expected = Path(str(path) + ".sha256").read_text().strip()
    if not hmac.compare_digest(expected, checksum(path)):
        raise ValueError("SHA-256 mismatch")
    validate(path)


def fresh_destination(project):
    if output("docker", "compose", "-p", project, "ps", "-aq"):
        raise ValueError("Restore requires a new Compose project")
    volumes = output("docker", "volume", "ls", "-q").splitlines()
    if any(f"{project}_{name}" in volumes for name in ("config", "data", "logs")):
        raise ValueError("Destination volumes already exist")
    run("docker", "compose", "-p", project, "create", "--no-build", "mail")
    info = container(project)
    run(*helper(info, "rw", "0:0"), """
        for dir in /etc/mailnora /var/lib/mailnora; do
            test -z "$(ls -A "$dir")"
            chown 2000:2000 "$dir"
            chmod 0750 "$dir"
        done
    """, stdin=subprocess.DEVNULL)
    return info


def restore(project, path):
    verify(path)
    info = fresh_destination(project)
    with path.open("rb") as stream:
        run(*helper(info, "rw"), """
            cd /
            test -z "$(ls -A etc/mailnora)"
            test -z "$(ls -A var/lib/mailnora)"
            tar xzf - --no-same-owner --no-overwrite-dir
            test -s etc/mailnora/config.json
        """, stdin=stream)
    print("Restored to", project, "without starting the service")


def restore_native(project, path, config, key):
    """Use the server's own RocksDB backup reader in a disposable offline container."""
    source = path.resolve(strict=True)
    if not source.is_dir() or not config or not config.is_file():
        raise ValueError("Provide a native backup directory and --config FILE")
    settings = json.loads(config.read_bytes())
    if (settings.get("@type") != "RocksDb" or
            settings.get("path", "").rstrip("/") not in ("/var/lib/mailnora", "/var/lib/stalwart")):
        raise ValueError("Only local RocksDB is supported")
    args = ["--config", "/etc/mailnora/config.json", "--restore-backup", "/snapshot"]
    mounts = ["--mount", f"type=bind,src={source},dst=/snapshot,readonly"]
    if key:
        mounts += ["--mount", f"type=bind,src={key.resolve(strict=True)},dst=/key,readonly"]
        args += ["--backup-key-file", "/key"]
    info = fresh_destination(project)
    run(*helper(info, "rw"), "umask 077; cat > /etc/mailnora/config.json",
        input=json.dumps(settings).encode())
    run("docker", "run", "--rm", "--network", "none", "--volumes-from", info["Id"],
        "--user", "2000:2000", *mounts, info["Image"], *args)
    print("Restored native backup to", project, "without starting the service")


def main():
    os.umask(0o077)
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("action", choices=["backup", "verify", "restore", "restore-native"])
    parser.add_argument("path", type=Path)
    parser.add_argument("--project", default="mailnora")
    parser.add_argument("--config", type=Path, help="Saved config.json for native restore")
    parser.add_argument("--key", type=Path, help="Base64 key file for encrypted native backups")
    args = parser.parse_args()
    if not re.fullmatch("[a-z0-9][a-z0-9_-]*", args.project):
        parser.error("Invalid Compose project name")
    if args.action == "verify":
        verify(args.path)
        print("Checksum and contents verified")
    elif args.action == "backup":
        backup(args.project, args.path)
    elif args.action == "restore-native":
        restore_native(args.project, args.path, args.config, args.key)
    else:
        restore(args.project, args.path)


if __name__ == "__main__":
    main()
