#!/usr/bin/env python3
"""Run pinned Core tests with packaged CPython, Core and native OpenViking."""

from __future__ import annotations

import argparse
import importlib
import importlib.machinery
import importlib.metadata
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import time
import traceback
from pathlib import Path, PurePosixPath, PureWindowsPath

TEST_DEPENDENCIES = {
    "pytest",
    "_pytest",
    "pytest_asyncio",
    "pluggy",
    "iniconfig",
    "packaging",
    "pygments",
    "typing_extensions",
    "exceptiongroup",
    "colorama",
}
ENVIRONMENT_KEYS = {
    "PATH",
    "SYSTEMROOT",
    "WINDIR",
    "COMSPEC",
    "PATHEXT",
    "SYSTEMDRIVE",
    "TEMP",
    "TMP",
    "TMPDIR",
    "LANG",
    "LC_ALL",
    "LC_CTYPE",
}
MODULE_ROOTS = ("astrbot", "openviking", "openviking_cli")


class VerificationError(RuntimeError):
    pass


def relative_file(root: Path, value: str) -> Path:
    if not isinstance(value, str):
        raise VerificationError("Expected a relative file path string")
    parts = value.split("/")
    if (
        not value
        or "\\" in value
        or "\0" in value
        or PurePosixPath(value).is_absolute()
        or PureWindowsPath(value).drive
        or any(part in {"", ".", ".."} for part in parts)
    ):
        raise VerificationError("Expected a canonical relative file path")
    path = (root / value).resolve()
    if not path.is_relative_to(root) or not path.is_file():
        raise VerificationError("Required file is missing or outside its input root")
    return path


def test_arguments(source: Path, cases: list[str]) -> list[str]:
    result = []
    for case in cases:
        path, separator, selector = case.partition("::")
        if not path.startswith("tests/") or not path.endswith(".py"):
            raise VerificationError("Each test must name a relative tests/*.py file")
        resolved = relative_file(source, path)
        if not resolved.is_relative_to(source / "tests"):
            raise VerificationError(
                "Test file resolves outside the Core tests directory"
            )
        if separator and (
            not selector or any(not part for part in selector.split("::"))
        ):
            raise VerificationError("Test selectors must not be empty")
        result.append(str(resolved) + (separator + selector if separator else ""))
    return result


def clean_environment(
    backend: Path, root: Path, inherited: dict[str, str]
) -> dict[str, str]:
    environment = {
        key: value
        for key, value in inherited.items()
        if key.upper() in ENVIRONMENT_KEYS
    }
    python = backend / "python"
    executable_dirs = [python / "bin", python / "Scripts", python]
    environment.update(
        {
            "PATH": os.pathsep.join(
                [*[str(path) for path in executable_dirs], environment.get("PATH", "")]
            ),
            "ASTRBOT_ROOT": str(root),
            "ASTRBOT_DISABLE_METRICS": "1",
            "ASTRBOT_TEST_MODE": "true",
            "TESTING": "true",
            "PYTEST_DISABLE_PLUGIN_AUTOLOAD": "1",
            "PYTHONDONTWRITEBYTECODE": "1",
            "PYTHONUTF8": "1",
            "HAULBOT_MEMORY_TEST_RUNTIME": str(backend / "memory"),
            "HAULBOT_MEMORY_RUNTIME_DIR": str(backend / "memory"),
            "HAULBOT_EMBEDDING_MODEL_PATH": str(
                backend / "models/bge-small-zh-v1.5-f16.gguf"
            ),
        }
    )
    return environment


def preflight(args: argparse.Namespace) -> tuple[Path, list[str]]:
    if re.fullmatch(r"[0-9a-f]{40}", args.commit) is None:
        raise VerificationError(
            "--commit must be a complete lowercase 40-character Git SHA"
        )
    manifest = json.loads(
        relative_file(args.backend, "runtime-manifest.json").read_text(encoding="utf-8")
    )
    if manifest.get("sourceCommit") != args.commit:
        raise VerificationError("Runtime manifest sourceCommit does not match --commit")
    python = relative_file(args.backend, manifest.get("python", ""))
    if not python.is_relative_to(args.backend / "python"):
        raise VerificationError("Runtime interpreter must belong to backend/python")
    for package in (
        "app/astrbot/__init__.py",
        "memory/site-packages/openviking/__init__.py",
        "memory/site-packages/openviking_cli/__init__.py",
    ):
        relative_file(args.backend, package)
    for package in ("pytest", "pytest_asyncio"):
        if not (args.test_site_packages / package / "__init__.py").is_file():
            raise VerificationError(
                "--test-site-packages must contain pytest and pytest_asyncio"
            )
    tests = test_arguments(args.core_source, args.tests)
    git_command = ["git", "-c", "core.fsmonitor=false", "-C", str(args.core_source)]
    environment = clean_environment(args.backend, args.core_source, os.environ)
    for command, expected in (
        (["rev-parse", "--show-toplevel"], str(args.core_source)),
        (["rev-parse", "HEAD"], args.commit),
        (["status", "--porcelain", "--untracked-files=all"], ""),
    ):
        result = subprocess.run(
            [*git_command, *command],
            env=environment,
            check=True,
            capture_output=True,
            text=True,
        )
        actual = result.stdout.strip()
        if command[0] == "rev-parse" and command[1] == "--show-toplevel":
            actual = str(Path(actual).resolve())
        if actual != expected:
            raise VerificationError(
                "Core test source must be the clean repository root at --commit"
            )
    for test in tests:
        path = Path(test.partition("::")[0])
        relative = path.relative_to(args.core_source).as_posix()
        result = subprocess.run(
            [*git_command, "cat-file", "blob", f"{args.commit}:{relative}"],
            env=environment,
            check=False,
            capture_output=True,
        )
        if result.returncode or result.stdout != path.read_bytes():
            raise VerificationError(
                "Selected test must match a tracked file at --commit"
            )
    return python, tests


class TestDependencyFinder:
    """Expose test tooling without letting it replace missing packaged dependencies."""

    def __init__(self, site_packages: Path) -> None:
        self.site_packages = site_packages

    def find_spec(self, fullname, path=None, target=None):
        if path is None and fullname in TEST_DEPENDENCIES:
            return importlib.machinery.PathFinder.find_spec(
                fullname, [str(self.site_packages)]
            )
        return None

    def find_distributions(self, context):
        if context.name and context.name.lower().replace("-", "_") in TEST_DEPENDENCIES:
            return importlib.metadata.MetadataPathFinder.find_distributions(
                importlib.metadata.DistributionFinder.Context(
                    name=context.name, path=[str(self.site_packages)]
                )
            )
        return ()


def verify_origins(backend: Path, extra_modules=()) -> tuple[int, int]:
    verified = native = 0
    modules = dict(sys.modules)
    modules.update((module.__name__, module) for module in extra_modules)
    for name, module in modules.items():
        filename = getattr(module, "__file__", None)
        is_native = bool(
            filename
            and any(
                filename.endswith(suffix)
                for suffix in importlib.machinery.EXTENSION_SUFFIXES
            )
        )
        is_owned = name.split(".", 1)[0] in MODULE_ROOTS
        if not (is_owned or is_native):
            continue
        paths = ([filename] if filename else []) + list(getattr(module, "__path__", []))
        allowed = (
            backend
            / ("app" if name.split(".", 1)[0] == "astrbot" else "memory/site-packages")
            if is_owned
            else backend
        )
        if not paths or any(
            not Path(path).resolve().is_relative_to(allowed) for path in paths
        ):
            raise VerificationError(
                f"Module loaded outside the packaged runtime: {name}"
            )
        verified += int(is_owned)
        native += int(is_native)
    return verified, native


def write_report(
    args,
    started,
    exit_code,
    cases,
    verified=0,
    native=0,
    stage="preflight",
    error_type=None,
):
    report = {
        "source_commit": args.commit,
        "selected_tests": args.tests,
        "cases": cases,
        "exit_code": exit_code,
        "verified_modules": verified,
        "native_modules": native,
        "duration_seconds": round(time.monotonic() - started, 3),
        "stage": stage,
    }
    if error_type:
        report["error_type"] = error_type
    args.report.parent.mkdir(parents=True, exist_ok=True)
    args.report.write_text(
        json.dumps(report, ensure_ascii=False, indent=2) + "\n", encoding="utf-8"
    )
    print(json.dumps(report, ensure_ascii=False), flush=True)


def run_tests(args, tests: list[str], started: float) -> int:
    cases = []
    verified = native = 0
    exit_code = 1
    stage = "runtime"
    error_type = None
    try:
        with tempfile.TemporaryDirectory(prefix="haulbot-packaged-core-") as root:
            environment = clean_environment(args.backend, Path(root), os.environ)
            os.environ.clear()
            os.environ.update(environment)
            os.chdir(root)
            sys.dont_write_bytecode = True
            sys.path[:] = [
                str(args.backend / "app"),
                str(args.backend / "memory/site-packages"),
                *[
                    path
                    for path in sys.path
                    if path
                    and Path(path).resolve().is_relative_to(args.backend / "python")
                ],
            ]
            sys.meta_path.append(TestDependencyFinder(args.test_site_packages))
            for name in MODULE_ROOTS:
                importlib.import_module(name)
            engine = importlib.import_module("openviking.storage.vectordb.engine")
            rust = importlib.import_module("openviking.pyagfs")._load_rust_module()
            native_backend = getattr(engine, "_BACKEND", None)
            if native_backend is None or not all(
                isinstance(module.__loader__, importlib.machinery.ExtensionFileLoader)
                for module in (rust, native_backend)
            ):
                raise VerificationError(
                    "Packaged native OpenViking bindings must be available"
                )
            verified, native = verify_origins(args.backend, (rust, native_backend))
            import pytest

            importlib.import_module("pytest_asyncio")

            class CollectedTests:
                def pytest_collection_modifyitems(self, items):
                    for item in items:
                        path = Path(item.path).resolve()
                        if not path.is_relative_to(args.core_source / "tests"):
                            raise VerificationError(
                                "Collected test is outside the pinned Core tests"
                            )
                        suffix = item.nodeid.partition("::")[2]
                        cases.append(
                            path.relative_to(args.core_source).as_posix()
                            + ("::" + suffix if suffix else "")
                        )

            stage = "pytest"
            exit_code = int(
                pytest.main(
                    [
                        "-q",
                        "-p",
                        "pytest_asyncio.plugin",
                        "--rootdir",
                        str(args.core_source),
                        "-o",
                        "addopts=",
                        "-o",
                        f"cache_dir={root}/pytest-cache",
                        *tests,
                    ],
                    plugins=[CollectedTests()],
                )
            )
            stage = "origins"
            verified, native = verify_origins(args.backend, (rust, native_backend))
            stage = "complete"
    except Exception as exc:
        exit_code = 1
        error_type = type(exc).__name__
        traceback.print_exc()
    finally:
        write_report(
            args, started, exit_code, cases, verified, native, stage, error_type
        )
    return exit_code


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    for name in ("backend", "core-source", "test-site-packages", "report"):
        parser.add_argument(
            "--" + name, type=lambda value: Path(value).resolve(), required=True
        )
    parser.add_argument("--commit", required=True)
    parser.add_argument("--tests", nargs="+", required=True)
    args = parser.parse_args(argv)
    if any(
        args.report.is_relative_to(path)
        for path in (args.backend, args.core_source, args.test_site_packages)
    ):
        parser.error("--report must be outside the packaged runtime and test inputs")
    started = time.monotonic()
    try:
        python, tests = preflight(args)
        environment = clean_environment(args.backend, args.core_source, os.environ)
        for executable in (python.name, "python"):
            found = shutil.which(executable, path=environment["PATH"])
            if found is None or not Path(found).resolve().is_relative_to(
                args.backend / "python"
            ):
                raise VerificationError(
                    "Packaged Python is missing from the prepared PATH"
                )
        if Path(sys.executable).resolve() != python or not sys.flags.isolated:
            with tempfile.TemporaryDirectory(
                prefix="haulbot-packaged-core-launch-"
            ) as root:
                environment = clean_environment(args.backend, Path(root), os.environ)
                args.report.unlink(missing_ok=True)
                exit_code = subprocess.run(
                    [
                        str(python),
                        "-I",
                        "-B",
                        str(Path(__file__).resolve()),
                        "--backend",
                        str(args.backend),
                        "--core-source",
                        str(args.core_source),
                        "--test-site-packages",
                        str(args.test_site_packages),
                        "--commit",
                        args.commit,
                        "--tests",
                        *args.tests,
                        "--report",
                        str(args.report),
                    ],
                    env=environment,
                    cwd=root,
                    check=False,
                ).returncode
                if not args.report.is_file():
                    write_report(
                        args,
                        started,
                        exit_code or 1,
                        [],
                        stage="interpreter",
                        error_type="MissingVerificationReport",
                    )
                    return exit_code or 1
                return exit_code
        return run_tests(args, tests, started)
    except Exception as exc:
        traceback.print_exc()
        write_report(
            args, started, 1, [], stage="preflight", error_type=type(exc).__name__
        )
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
