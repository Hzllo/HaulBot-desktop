"""Write the source and toolchain record for a locally built HaulBot installer."""

import hashlib
import json
import os
import platform
import subprocess
import sys
from datetime import UTC, datetime
from pathlib import Path

artifact = Path(sys.argv[1]).resolve()
root = Path(__file__).resolve().parent.parent
backend = root / "resources/backend"
manifest = json.loads((backend / "runtime-manifest.json").read_text(encoding="utf-8"))
python = backend / manifest["python"]
if manifest["sourceCommit"] != os.environ["ASTRBOT_SOURCE_GIT_REF"]:
    raise ValueError("Packaged Core source does not match the frozen build commit.")
with artifact.open("rb") as installer:
    artifact_sha256 = hashlib.file_digest(installer, "sha256").hexdigest()
record = {
    "product": "HaulBot",
    "version": manifest["coreVersion"],
    "environment": os.environ.get("HAULBOT_BUILD_ENV", "prod"),
    "builtAt": datetime.now(UTC).isoformat(),
    "artifact": artifact.name,
    "sha256": artifact_sha256,
    "coreCommit": manifest["sourceCommit"],
    "desktopCommit": subprocess.check_output(
        ["git", "rev-parse", "HEAD"], cwd=root, text=True
    ).strip(),
    "resourceManifest": manifest,
    "officialKnowledgeBase": manifest["officialKnowledgeBase"],
    "signing": "unsigned; internal trial"
    if artifact.suffix.lower() == ".exe"
    else "Developer ID"
    if os.environ.get("APPLE_SIGNING_IDENTITY", "-") != "-"
    else "ad-hoc; internal trial; not notarized",
    "tools": {"os": f"{platform.system()} {platform.version()}"},
    "pythonPackages": json.loads(
        subprocess.check_output(
            [str(python), "-m", "pip", "list", "--format=json"], text=True
        )
    ),
}
if employee := manifest.get("feishuEmployee"):
    digests = {item["path"]: item["sha256"] for item in employee["files"]}
    record["bundledTools"] = {
        name: {
            **employee[name],
            "platform": employee["platform"],
            "sha256": digests[employee[name]["path"]],
        }
        for name in ("node", "cli")
    }
    record["workerSource"] = employee["source"]
if embedding := manifest.get("embedding"):
    record["embeddingRuntime"] = {
        "platform": embedding["platform"],
        "model": embedding["model"],
        "inference": embedding["inference"],
    }
timings = artifact.parent / "build-timings.jsonl"
if timings.is_file():
    record["stages"] = [json.loads(line) for line in timings.read_text(encoding="utf-8").splitlines() if line]
for name, command in {
    "node": ["node", "--version"],
    "pnpm": ["pnpm", "--version"],
    "rustc": ["rustc", "--version"],
    "python": [str(python), "--version"],
}.items():
    if platform.system() == "Windows" and name == "pnpm":
        command = ["cmd.exe", "/d", "/c", "pnpm", "--version"]
    record["tools"][name] = subprocess.check_output(command, text=True).strip()
record_name = "build-record_test.json" if record["environment"] == "test" else "build-record.json"
(artifact.parent / record_name).write_text(
    json.dumps(record, indent=2) + "\n", encoding="utf-8"
)
