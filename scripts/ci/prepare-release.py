"""Stage only the matched HaulBot installers and corresponding distribution files."""

import hashlib
import json
import re
import shutil
import sys
from pathlib import Path
from zipfile import ZipFile


def prepare_release(artifacts: Path, version: str, core: str, desktop: str) -> str:
    if not re.fullmatch(r"(0|[1-9][0-9]*)(\.(0|[1-9][0-9]*)){2}", version):
        raise ValueError("A release requires a stable X.Y.Z version.")
    if not all(re.fullmatch("[0-9a-f]{40}", sha) for sha in (core, desktop)):
        raise ValueError("Both commits must be frozen before release.")

    assets = {}
    for platform, suffix in (
        ("macos-arm64", "macos_arm64.dmg"),
        ("windows-x64", "windows_x64_setup.exe"),
    ):
        folder = artifacts / f"HaulBot-{platform}-trial"
        installer = folder / f"HaulBot_{version}_{suffix}"
        checksum = folder / f"{installer.name}.sha256"
        record = folder / "build-record.json"
        metadata = json.loads(record.read_text(encoding="utf-8"))
        expected = {
            "product": "HaulBot",
            "version": version,
            "environment": "prod",
            "artifact": installer.name,
            "coreCommit": core,
            "desktopCommit": desktop,
        }
        if any(metadata.get(key) != value for key, value in expected.items()):
            raise ValueError(f"Unexpected build identity for {platform}.")
        if not 0 < installer.stat().st_size < 2**31:
            raise ValueError(f"Invalid GitHub asset size for {platform}.")
        with installer.open("rb") as stream:
            digest = hashlib.file_digest(stream, "sha256").hexdigest()
        if metadata["sha256"] != digest or checksum.read_text().strip() != f"{digest}  {installer.name}":
            raise ValueError(f"Installer checksum mismatch for {platform}.")
        assets[installer.name] = installer
        assets[checksum.name] = checksum
        assets[f"build-record-{platform}.json"] = record

    source = artifacts / "HaulBot-macos-arm64-trial"
    for component, commit in (("core", core), ("desktop", desktop)):
        archive = source / f"HaulBot-{component}-source.zip"
        with ZipFile(archive) as package:
            # git archive embeds the exact commit ID in the ZIP comment.
            if package.comment != commit.encode("ascii"):
                raise ValueError(f"Wrong {component} source archive.")
            if component == "core":
                notes = package.read(f"HaulBot-core/changelogs/haulbot/v{version}.md").decode("utf-8")
                if not notes.strip():
                    raise ValueError("Release notes are empty.")
        assets[archive.name] = archive

    output = artifacts / "release"
    output.mkdir()
    (artifacts / "notes.md").write_text(notes, encoding="utf-8")
    for name, path in assets.items():
        shutil.move(path, output / name)
    return f"v{version}"


if __name__ == "__main__":
    version = json.loads(Path("package.json").read_text(encoding="utf-8"))["version"]
    print(prepare_release(Path(sys.argv[1]), version, sys.argv[2], sys.argv[3]))
