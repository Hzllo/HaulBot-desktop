import hashlib
import json
import runpy
import tempfile
import unittest
from pathlib import Path
from zipfile import ZipFile

prepare_release = runpy.run_path(Path(__file__).with_name("prepare-release.py"))["prepare_release"]
CORE = "a" * 40
DESKTOP = "b" * 40
NOTES = "## HaulBot v4.30.4\n\n- 版本说明\n"


class ReleaseTest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.mac = self.root / "HaulBot-macos-arm64-trial"
        self.windows = self.root / "HaulBot-windows-x64-trial"
        self.installers = []
        for folder, suffix in ((self.mac, "macos_arm64.dmg"), (self.windows, "windows_x64_setup.exe")):
            folder.mkdir()
            name = f"HaulBot_4.30.4_{suffix}"
            self.installers.append(name)
            (folder / name).write_bytes(name.encode())
            digest = hashlib.sha256(name.encode()).hexdigest()
            (folder / f"{name}.sha256").write_text(f"{digest}  {name}\n")
            (folder / "build-record.json").write_text(json.dumps({
                "product": "HaulBot", "environment": "prod", "version": "4.30.4",
                "artifact": name, "sha256": digest, "desktopCommit": DESKTOP, "coreCommit": CORE,
            }))
            (folder / "build-source.json").write_text("internal")
        with ZipFile(self.mac / "HaulBot-core-source.zip", "w") as archive:
            archive.comment = CORE.encode()
            archive.writestr("HaulBot-core/changelogs/haulbot/v4.30.4.md", NOTES)
            archive.writestr("HaulBot-core/changelogs/haulbot/v4.30.5.md", "different version")
        with ZipFile(self.mac / "HaulBot-desktop-source.zip", "w") as archive:
            archive.comment = DESKTOP.encode()
            archive.writestr("HaulBot-desktop/package.json", "{}")

    def test_stages_only_matching_files_and_notes(self):
        self.assertEqual(prepare_release(self.root, "4.30.4", CORE, DESKTOP), "v4.30.4")
        self.assertEqual((self.root / "notes.md").read_text(), NOTES)
        self.assertEqual({file.name for file in (self.root / "release").iterdir()}, {
            *self.installers, *(name + ".sha256" for name in self.installers),
            "HaulBot-core-source.zip", "HaulBot-desktop-source.zip",
            "build-record-macos-arm64.json", "build-record-windows-x64.json",
        })

    def test_rejects_mixed_builds_before_staging(self):
        record = self.windows / "build-record.json"
        original = json.loads(record.read_text())
        for key, value in (("coreCommit", DESKTOP), ("desktopCommit", CORE), ("environment", "test"),
                           ("version", "4.30.3"), ("artifact", "other.exe"), ("sha256", "0" * 64)):
            with self.subTest(key=key):
                record.write_text(json.dumps({**original, key: value}))
                with self.assertRaises(ValueError):
                    prepare_release(self.root, "4.30.4", CORE, DESKTOP)
                self.assertFalse((self.root / "release").exists())

    def test_rejects_damaged_or_incomplete_distribution(self):
        with self.assertRaises(ValueError):
            prepare_release(self.root, "4.30.4-rc.1", CORE, DESKTOP)
        with ZipFile(self.mac / "HaulBot-core-source.zip", "w") as archive:
            archive.comment = CORE.encode()
            archive.writestr("HaulBot-core/changelogs/haulbot/v4.30.5.md", "wrong version")
        with self.assertRaises(KeyError):
            prepare_release(self.root, "4.30.4", CORE, DESKTOP)
        with ZipFile(self.mac / "HaulBot-core-source.zip", "a") as archive:
            archive.comment = DESKTOP.encode()
        with self.assertRaisesRegex(ValueError, "Wrong core"):
            prepare_release(self.root, "4.30.4", CORE, DESKTOP)
        installer = self.windows / self.installers[1]
        installer.write_bytes(b"corrupt")
        with self.assertRaisesRegex(ValueError, "checksum"):
            prepare_release(self.root, "4.30.4", CORE, DESKTOP)
        installer.unlink()
        with self.assertRaises(FileNotFoundError):
            prepare_release(self.root, "4.30.4", CORE, DESKTOP)


if __name__ == "__main__":
    unittest.main()
