import argparse
import importlib.machinery
import importlib.metadata
import importlib.util
import io
import json
import os
import subprocess
import tempfile
import unittest
from contextlib import redirect_stderr, redirect_stdout
from pathlib import Path
from types import SimpleNamespace
from unittest import mock

SPEC = importlib.util.spec_from_file_location(
    "verify_packaged_core", Path(__file__).with_name("verify-packaged-core.py")
)
verify = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(verify)
COMMIT = "a" * 40


class PackagedCoreTests(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory(prefix="packaged-core-tests-")
        self.addCleanup(self.temporary.cleanup)
        self.root = Path(self.temporary.name).resolve()
        self.backend = self.root / "backend"
        self.source = self.root / "core"
        self.tooling = self.root / "test-site-packages"
        for root, files in (
            (
                self.backend,
                [
                    "python/bin/python3",
                    "python/bin/python",
                    "app/astrbot/__init__.py",
                    "memory/site-packages/openviking/__init__.py",
                    "memory/site-packages/openviking_cli/__init__.py",
                ],
            ),
            (self.source, ["tests/unit/test_fixture.py"]),
            (
                self.tooling,
                [
                    "pytest/__init__.py",
                    "pytest_asyncio/__init__.py",
                    "openai/__init__.py",
                ],
            ),
        ):
            for file in files:
                path = root / file
                path.parent.mkdir(parents=True, exist_ok=True)
                path.write_text("", encoding="utf-8")
        self.manifest = self.backend / "runtime-manifest.json"
        self.manifest.write_text(
            json.dumps({"python": "python/bin/python3", "sourceCommit": COMMIT}),
            encoding="utf-8",
        )
        self.args = argparse.Namespace(
            backend=self.backend,
            core_source=self.source,
            test_site_packages=self.tooling,
            commit=COMMIT,
            tests=["tests/unit/test_fixture.py::test_case"],
            report=self.root / "report.json",
        )

    def git_result(self, root=None, commit=COMMIT, status=""):
        return [
            SimpleNamespace(stdout=str(root or self.source)),
            SimpleNamespace(stdout=commit),
            SimpleNamespace(stdout=status),
            SimpleNamespace(stdout=b"", returncode=0),
        ]

    def argv(self, **overrides):
        values = vars(self.args) | overrides
        result = []
        for name, value in values.items():
            result.append("--" + name.replace("_", "-"))
            result.extend(value if isinstance(value, list) else [str(value)])
        return result

    def test_preflight_requires_matching_manifest_and_clean_pinned_source(self):
        with mock.patch.object(
            verify.subprocess, "run", side_effect=self.git_result()
        ) as run:
            python, tests = verify.preflight(self.args)
        self.assertEqual(python, self.backend / "python/bin/python3")
        self.assertEqual(
            tests, [str(self.source / "tests/unit/test_fixture.py") + "::test_case"]
        )
        self.assertEqual(run.call_count, 4)
        self.assertEqual(
            run.call_args_list[2].args[0][-3:],
            ["status", "--porcelain", "--untracked-files=all"],
        )
        self.assertEqual(
            run.call_args.args[0][-3:],
            ["cat-file", "blob", f"{COMMIT}:tests/unit/test_fixture.py"],
        )
        for result in (
            self.git_result(commit="b" * 40),
            self.git_result(status=" M tests/unit/test_fixture.py"),
            self.git_result(root=self.root),
        ):
            with (
                self.subTest(result=result),
                mock.patch.object(verify.subprocess, "run", side_effect=result),
            ):
                with self.assertRaisesRegex(
                    verify.VerificationError, "clean repository root"
                ):
                    verify.preflight(self.args)

    def test_clean_status_cannot_admit_ignored_tests_or_changed_test_bytes(self):
        ignored = self.source / "tests/unit/ignored.py"
        ignored.write_text("fixture contents", encoding="utf-8")
        self.args.tests = ["tests/unit/ignored.py"]
        for blob in (
            SimpleNamespace(stdout=b"", returncode=128),
            SimpleNamespace(stdout=b"different committed contents", returncode=0),
        ):
            with (
                self.subTest(blob=blob),
                mock.patch.object(
                    verify.subprocess, "run", side_effect=[*self.git_result()[:3], blob]
                ),
            ):
                with self.assertRaisesRegex(
                    verify.VerificationError, "match a tracked file"
                ):
                    verify.preflight(self.args)

    def test_preflight_rejects_short_refs_and_manifest_commit_mismatch(self):
        for commit in ("main", "a" * 7, "A" * 40, "a" * 41):
            with self.subTest(commit=commit):
                self.args.commit = commit
                with self.assertRaisesRegex(
                    verify.VerificationError, "complete lowercase"
                ):
                    verify.preflight(self.args)
        self.args.commit = "b" * 40
        with self.assertRaisesRegex(verify.VerificationError, "sourceCommit"):
            verify.preflight(self.args)

    def test_paths_require_explicit_test_files_and_nonempty_selectors(self):
        for case in (
            "tests",
            "tests/unit",
            "tests/unit/test_fixture.py::",
            "tests/unit/test_fixture.py::Case::::test",
            "tests/../outside.py",
            "tests//unit/test_fixture.py",
            "tests/./unit/test_fixture.py",
            "/tests/unit/test_fixture.py",
            "C:/tests/unit/test_fixture.py",
            "tests\\unit\\test_fixture.py",
            "--pyargs",
        ):
            with self.subTest(case=case), self.assertRaises(verify.VerificationError):
                verify.test_arguments(self.source, [case])
        self.assertEqual(
            verify.test_arguments(
                self.source, ["tests/unit/test_fixture.py::Case::test[value]"]
            ),
            [str(self.source / "tests/unit/test_fixture.py") + "::Case::test[value]"],
        )

    def test_symlink_test_cannot_escape_tests_directory(self):
        outside = self.source / "outside.py"
        outside.write_text("", encoding="utf-8")
        link = self.source / "tests/linked.py"
        try:
            link.symlink_to(outside)
        except OSError as exc:
            if getattr(exc, "winerror", None) == 1314:
                self.skipTest("Symlinks require Windows developer mode")
            raise
        with self.assertRaisesRegex(verify.VerificationError, "outside the Core tests"):
            verify.test_arguments(self.source, ["tests/linked.py"])

    def test_manifest_interpreter_must_use_a_canonical_packaged_python_path(self):
        for value in (
            "../python",
            "/python",
            "C:/python.exe",
            "python/../python/bin/python3",
            "app/astrbot/__init__.py",
            None,
        ):
            with self.subTest(value=value):
                self.manifest.write_text(
                    json.dumps({"python": value, "sourceCommit": COMMIT}),
                    encoding="utf-8",
                )
                with self.assertRaises(verify.VerificationError):
                    verify.preflight(self.args)

    def test_environment_removes_host_python_plugins_credentials_and_data_root(self):
        inherited = {
            "PATH": "/system-bin",
            "SYSTEMROOT": "system",
            "PYTHONHOME": "host",
            "PYTHONPATH": "host",
            "VIRTUAL_ENV": "host",
            "PYTEST_PLUGINS": "external.plugin",
            "OPENAI_API_KEY": "fixture-secret",
            "SSLKEYLOGFILE": "fixture-key-log",
            "ASTRBOT_ROOT": "existing-data",
            "HAULBOT_MEMORY_TEST_RUNTIME": "external-memory",
        }
        environment = verify.clean_environment(
            self.backend, self.root / "isolated", inherited
        )
        for name in (
            "PYTHONHOME",
            "PYTHONPATH",
            "VIRTUAL_ENV",
            "PYTEST_PLUGINS",
            "OPENAI_API_KEY",
            "SSLKEYLOGFILE",
        ):
            self.assertNotIn(name, environment)
        self.assertEqual(
            environment["PATH"].split(os.pathsep)[:3],
            [
                str(self.backend / "python/bin"),
                str(self.backend / "python/Scripts"),
                str(self.backend / "python"),
            ],
        )
        self.assertEqual(environment["ASTRBOT_ROOT"], str(self.root / "isolated"))
        self.assertEqual(environment["PYTEST_DISABLE_PLUGIN_AUTOLOAD"], "1")
        self.assertEqual(environment["ASTRBOT_DISABLE_METRICS"], "1")
        self.assertEqual(
            environment["HAULBOT_MEMORY_TEST_RUNTIME"], str(self.backend / "memory")
        )

    def test_external_site_packages_exposes_only_test_dependencies(self):
        finder = verify.TestDependencyFinder(self.tooling)
        self.assertEqual(
            Path(finder.find_spec("pytest").origin), self.tooling / "pytest/__init__.py"
        )
        self.assertIsNone(finder.find_spec("openai"))
        self.assertIsNone(finder.find_spec("astrbot"))
        self.assertIsNone(finder.find_spec("pytest.fake", [str(self.tooling)]))
        metadata = self.tooling / "pytest_asyncio-1.0.dist-info/METADATA"
        metadata.parent.mkdir()
        metadata.write_text(
            "Metadata-Version: 2.1\nName: pytest-asyncio\nVersion: 1.0\n",
            encoding="utf-8",
        )
        distributions = list(
            finder.find_distributions(
                importlib.metadata.DistributionFinder.Context(name="pytest_asyncio")
            )
        )
        self.assertEqual(
            [distribution.version for distribution in distributions], ["1.0"]
        )
        self.assertEqual(
            list(
                finder.find_distributions(
                    importlib.metadata.DistributionFinder.Context(name="openai")
                )
            ),
            [],
        )

    def test_origins_check_all_owned_packages_and_native_extensions(self):
        native = (
            self.backend / "memory/site-packages/openviking/lib/ragfs_python.abi3.so"
        )
        modules = {
            "astrbot": SimpleNamespace(
                __file__=str(self.backend / "app/astrbot/__init__.py")
            ),
            "openviking.storage.fake": SimpleNamespace(
                __file__=str(self.backend / "memory/site-packages/openviking/fake.py")
            ),
            "ragfs_python": SimpleNamespace(__file__=str(native)),
            "unrelated": SimpleNamespace(__file__=str(self.root / "unrelated.py")),
        }
        with mock.patch.dict(verify.sys.modules, modules, clear=True):
            self.assertEqual(verify.verify_origins(self.backend), (2, 1))
            for name in ("astrbot", "openviking.storage.fake", "ragfs_python"):
                original = modules[name].__file__
                modules[name].__file__ = str(self.root / "backend-outside/module.so")
                with (
                    self.subTest(name=name),
                    self.assertRaisesRegex(
                        verify.VerificationError, "outside the packaged"
                    ),
                ):
                    verify.verify_origins(self.backend)
                modules[name].__file__ = original

    def test_namespace_package_paths_cannot_hide_external_origins(self):
        module = SimpleNamespace(
            __path__=[
                str(self.backend / "memory/site-packages/openviking"),
                str(self.source),
            ]
        )
        with mock.patch.dict(verify.sys.modules, {"openviking": module}, clear=True):
            with self.assertRaises(verify.VerificationError):
                verify.verify_origins(self.backend)

    def test_main_reexecutes_isolated_packaged_python_and_preserves_failure(self):
        python = self.backend / "python/bin/python3"

        def launch(command, **kwargs):
            self.assertEqual(command[:3], [str(python), "-I", "-B"])
            self.assertEqual(command[4:], self.argv())
            self.assertTrue(Path(kwargs["env"]["ASTRBOT_ROOT"]).is_dir())
            self.assertFalse(
                Path(kwargs["env"]["ASTRBOT_ROOT"]).is_relative_to(self.source)
            )
            self.assertNotIn("PYTHONPATH", kwargs["env"])
            self.args.report.write_text(json.dumps({"exit_code": 7}), encoding="utf-8")
            return subprocess.CompletedProcess(command, 7)

        with (
            mock.patch.object(verify, "preflight", return_value=(python, [])),
            mock.patch.object(verify.shutil, "which", return_value=str(python)),
            mock.patch.object(verify.subprocess, "run", side_effect=launch),
            mock.patch.object(verify.os, "getcwd", return_value=str(self.root)),
        ):
            self.assertEqual(
                verify.main(
                    self.argv(
                        backend="backend",
                        core_source="core",
                        test_site_packages="test-site-packages",
                        report="report.json",
                    )
                ),
                7,
            )

    def test_main_reports_early_path_failure_without_starting_tests(self):
        with (
            mock.patch.object(
                verify,
                "preflight",
                return_value=(self.backend / "python/bin/python3", []),
            ),
            mock.patch.object(verify.shutil, "which", return_value="/outside/python"),
            mock.patch.object(verify, "run_tests") as tests,
            redirect_stderr(io.StringIO()),
            redirect_stdout(io.StringIO()),
        ):
            self.assertEqual(verify.main(self.argv()), 1)
        tests.assert_not_called()
        report = json.loads(self.args.report.read_text(encoding="utf-8"))
        self.assertEqual(report["exit_code"], 1)
        self.assertEqual(report["stage"], "preflight")
        self.assertEqual(report["selected_tests"], self.args.tests)
        self.assertNotIn("environment", report)

    def test_success_without_a_child_report_is_a_failed_verification(self):
        python = self.backend / "python/bin/python3"
        with (
            mock.patch.object(verify, "preflight", return_value=(python, [])),
            mock.patch.object(verify.shutil, "which", return_value=str(python)),
            mock.patch.object(
                verify.subprocess, "run", return_value=SimpleNamespace(returncode=0)
            ),
            redirect_stdout(io.StringIO()),
        ):
            self.assertEqual(verify.main(self.argv()), 1)
        report = json.loads(self.args.report.read_text(encoding="utf-8"))
        self.assertEqual(report["exit_code"], 1)
        self.assertEqual(report["stage"], "interpreter")
        self.assertEqual(report["error_type"], "MissingVerificationReport")

    def test_report_cannot_write_into_backend_source_or_tooling(self):
        for path in (self.backend, self.source, self.tooling):
            report = path / "report.json"
            with self.subTest(path=path), redirect_stderr(io.StringIO()):
                with self.assertRaises(SystemExit) as raised:
                    verify.main(self.argv(report=report))
            self.assertEqual(raised.exception.code, 2)
            self.assertFalse(report.exists())


if __name__ == "__main__":
    unittest.main()
