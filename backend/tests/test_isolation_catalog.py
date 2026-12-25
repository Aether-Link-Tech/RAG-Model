"""AL-269: the TC-ISO-01..10 catalog is complete and every listed test exists."""
import ast
from pathlib import Path

import pytest

from backend.tests.isolation_catalog import CATALOG

pytestmark = pytest.mark.isolation

TESTS_DIR = Path(__file__).parent


def _test_functions(file_name: str) -> set[str]:
    tree = ast.parse((TESTS_DIR / file_name).read_text(encoding="utf-8"))
    return {
        node.name for node in tree.body
        if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)) and node.name.startswith("test_")
    }


def test_catalog_has_ten_cases_each_with_tests():
    assert list(CATALOG) == [f"TC-ISO-{n:02d}" for n in range(1, 11)]
    for case, spec in CATALOG.items():
        assert spec["title"], case
        assert spec["tests"], f"{case} has no tests"


def test_every_listed_test_exists():
    missing = []
    for case, spec in CATALOG.items():
        for entry in spec["tests"]:
            file_name, function = entry.split("::")
            if not (TESTS_DIR / file_name).exists() or function not in _test_functions(file_name):
                missing.append(f"{case}: {entry}")
    assert not missing, "Catalog lists tests that no longer exist (renamed or deleted):\n  " + "\n  ".join(missing)


def test_listed_tests_are_tagged_when_collected(request):
    """Every catalog test must be selected and carry its expected case markers."""
    expected_cases: dict[str, set[str]] = {}
    for case, spec in CATALOG.items():
        for entry in spec["tests"]:
            expected_cases.setdefault(entry, set()).add(case)

    collected: dict[str, list[pytest.Item]] = {}
    for item in request.session.items:
        function = getattr(item, "originalname", None) or item.name.split("[")[0]
        entry = f"{item.path.name}::{function}"
        if entry in expected_cases:
            collected.setdefault(entry, []).append(item)

    missing = sorted(set(expected_cases) - set(collected))
    if missing:
        requested_paths = [Path(arg).resolve() for arg in request.config.args]
        full_suite_requested = not requested_paths or any(
            path.is_dir() and (path == TESTS_DIR.resolve() or TESTS_DIR.resolve() in path.parents)
            for path in requested_paths
        )
        if not full_suite_requested:
            pytest.skip("Marker verification requires collecting the complete backend test suite.")
        pytest.fail("Catalog tests were not collected:\n  " + "\n  ".join(missing))

    problems = []
    for entry, items in collected.items():
        for item in items:
            if item.get_closest_marker("isolation") is None:
                problems.append(f"{entry}: missing isolation marker")
            actual_cases = {
                marker.args[0]
                for marker in item.iter_markers("tc_iso")
                if marker.args
            }
            if actual_cases != expected_cases[entry]:
                problems.append(
                    f"{entry}: expected tc_iso markers {sorted(expected_cases[entry])}, "
                    f"got {sorted(actual_cases)}"
                )
    assert not problems, "Catalog tests have incorrect markers:\n  " + "\n  ".join(problems)
