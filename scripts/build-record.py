"""Write the source and toolchain record for a locally built HaulBot installer."""

import hashlib
import json
import os
import subprocess
import sys
from datetime import UTC, datetime
from pathlib import Path

artifact = Path(sys.argv[1]).resolve()
root = Path(__file__).resolve().parent.parent
backend = root / "resources/backend"
manifest = json.loads((backend / "runtime-manifest.json").read_text())
python = backend / manifest["python"]
with artifact.open("rb") as installer:
    artifact_sha256 = hashlib.file_digest(installer, "sha256").hexdigest()
record = {
    "product": "HaulBot",
    "build": 1,
    "builtAt": datetime.now(UTC).isoformat(),
    "artifact": artifact.name,
    "sha256": artifact_sha256,
    "coreCommit": os.environ["ASTRBOT_SOURCE_GIT_REF"],
    "desktopCommit": subprocess.check_output(
        ["git", "rev-parse", "HEAD"], cwd=root, text=True
    ).strip(),
    "resourceManifest": manifest,
    "signing": "Developer ID"
    if os.environ.get("APPLE_SIGNING_IDENTITY", "-") != "-"
    else "ad-hoc; internal trial; not notarized",
    "tools": {},
    "pythonPackages": json.loads(
        subprocess.check_output(
            [str(python), "-m", "pip", "list", "--format=json"], text=True
        )
    ),
}
for name, command in {
    "node": ["node", "--version"],
    "pnpm": ["pnpm", "--version"],
    "rustc": ["rustc", "--version"],
    "python": [str(python), "--version"],
    "macOS": ["sw_vers", "-productVersion"],
}.items():
    record["tools"][name] = subprocess.check_output(command, text=True).strip()
(artifact.parent / "build-record.json").write_text(
    json.dumps(record, indent=2) + "\n", encoding="utf-8"
)
