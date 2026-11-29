#!/usr/bin/env python3
"""Stage hash-locked A9-78 candidate inputs without downloading or enabling tools."""

import argparse
from hashlib import sha256
from io import BytesIO
import json
from pathlib import Path, PurePosixPath, PureWindowsPath
import os
import re
import shutil
import stat
import tarfile
from zipfile import ZipFile


LOCK_PATH = Path(__file__).resolve().parents[2] / "release/win7-product-v3/a9-78-office-input-lock.json"
MAX_UNPACKED = 40 * 1024 * 1024


def locked_bytes(artifacts, entry):
    source = artifacts / entry["filename"]
    with source.open("rb") as handle:
        raw = handle.read(MAX_UNPACKED + 1)
    if (len(raw) > MAX_UNPACKED or sha256(raw).hexdigest() != entry["sha256"]
            or ("bytes" in entry and len(raw) != entry["bytes"])):
        raise ValueError("A9_OFFICE_INPUT_MISMATCH: " + entry["filename"])
    return raw


def unzip_into(raw, target):
    with ZipFile(BytesIO(raw)) as archive:
        members = archive.infolist()
        if len(members) > 1600 or sum(member.file_size for member in members) > MAX_UNPACKED:
            raise ValueError("A9_OFFICE_INPUT_ARCHIVE_LIMIT")
        seen = set()
        for member in members:
            entry = member.filename
            name = PurePosixPath(entry)
            mode = member.external_attr >> 16
            if (name.is_absolute() or not name.parts or any(part in (".", "..") for part in entry.rstrip("/").split("/"))
                    or re.search(r"[\\:\x00-\x1f<>|\"?*]", entry) or entry.lower() in seen
                    or any(part.endswith((".", " ")) or re.match(r"(?i)^(CON|PRN|AUX|NUL|LPT[1-9]|COM[1-9])(?:\.|$)", part) for part in name.parts)
                    or stat.S_IFMT(mode) not in (0, stat.S_IFREG, stat.S_IFDIR)):
                raise ValueError("A9_OFFICE_INPUT_ARCHIVE_PATH")
            seen.add(entry.lower())
            output = target.joinpath(*name.parts)
            if member.is_dir():
                output.mkdir(exist_ok=True, parents=True)
                continue
            output.parent.mkdir(exist_ok=True, parents=True)
            with archive.open(member) as source, output.open("xb") as destination:
                shutil.copyfileobj(source, destination)


def stage(artifacts, output, windows_layout=False):
    lock_bytes = LOCK_PATH.read_bytes()
    lock = json.loads(lock_bytes)
    if lock.get("schemaVersion") != 1 or lock.get("status") != "PRE_ADMISSION":
        raise ValueError("A9_OFFICE_INPUT_SCHEMA_UNSUPPORTED")
    python = lock["python"]
    busybox = lock["busybox"]
    python_zip = locked_bytes(artifacts, python["archive"])
    wheels = [locked_bytes(artifacts, entry) for entry in python["wheels"]]
    shell = locked_bytes(artifacts, busybox)
    shell_source = locked_bytes(artifacts, busybox["correspondingSource"])
    with tarfile.open(fileobj=BytesIO(shell_source), mode="r:gz") as source:
        license_file = source.getmember(busybox["licenseArchivePath"])
        if not license_file.isfile() or not 0 < license_file.size < 50_000:
            raise ValueError("A9_OFFICE_INPUT_LICENSE_INVALID")
        license_bytes = source.extractfile(license_file).read()
    if output.exists() or output.is_symlink():
        raise ValueError("A9_OFFICE_OUTPUT_EXISTS")
    output.mkdir()
    completed = False
    try:
        python_root = output / "python"
        site_packages = python_root / "Lib" / "site-packages"
        unzip_into(python_zip, python_root)
        if (sha256((python_root / "python.exe").read_bytes()).hexdigest() != python["pythonExeSha256"]
                or sha256((python_root / "python38.dll").read_bytes()).hexdigest() != python["pythonDllSha256"]):
            raise ValueError("A9_OFFICE_INPUT_EXECUTABLE_MISMATCH")
        for entry, wheel in zip(python["wheels"], wheels):
            unzip_into(wheel, site_packages)
            if any(not (site_packages / name).is_file() for name in entry["licenseArchivePaths"]):
                raise ValueError("A9_OFFICE_INPUT_LICENSE_MISSING")
        (python_root / "python38._pth").write_bytes(b"python38.zip\n.\nLib\\site-packages\n")

        shell_root = output / "busybox"
        shell_root.mkdir()
        (shell_root / "busybox64.exe").write_bytes(shell)
        (shell_root / "LICENSE").write_bytes(license_bytes)
        source_entry = busybox["correspondingSource"]
        (shell_root / source_entry["filename"]).write_bytes(shell_source)
        source_notice = (
            f"BusyBox-w32 {busybox['version']}\n"
            f"Corresponding source {source_entry['filename']}\n"
            f"SHA-256 {source_entry['sha256']}\n"
            f"Upstream {source_entry['source']}\n"
        )
        newline = "\r\n" if windows_layout else os.linesep
        (shell_root / "SOURCE.txt").write_bytes(source_notice.replace("\n", newline).encode("utf-8"))

        manifest = {"schemaVersion": 1, "profileId": lock["profileId"], "status": "PRE_ADMISSION",
                    "inputLockSha256": sha256(lock_bytes).hexdigest(), "files": []}
        sort_key = (lambda file: PureWindowsPath(file.relative_to(output))) if windows_layout else None
        for file in sorted(output.rglob("*"), key=sort_key):
            if file.is_file():
                contents = file.read_bytes()
                manifest["files"].append({"path": file.relative_to(output).as_posix(),
                                          "bytes": len(contents), "sha256": sha256(contents).hexdigest()})
        (output / "a9-office-inputs-manifest.json").write_bytes((json.dumps(manifest, indent=2) + "\n").encode("utf-8"))
        completed = True
        return manifest
    finally:
        if not completed:
            shutil.rmtree(output)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--artifacts", type=Path, required=True)
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--windows-layout", action="store_true",
                        help="Reproduce the ordering and source notice bytes of the reviewed Win10 stage")
    args = parser.parse_args()
    try:
        result = stage(args.artifacts, args.output, args.windows_layout)
        print(json.dumps({"status": result["status"], "files": len(result["files"]), "inputLockSha256": result["inputLockSha256"]}))
    except (OSError, ValueError) as error:
        parser.exit(1, str(error) + "\n")
