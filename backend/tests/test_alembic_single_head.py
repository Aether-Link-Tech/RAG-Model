"""Migration history must have exactly one head (no database needed).

Every feature owner writes the migration for their own feature. If two branches add a
migration on top of the same parent, Alembic ends up with two heads and `upgrade head`
fails in CI and when the backend container starts. This test catches it in the PR with a
clear fix: update your branch from develop and point your migration's down_revision at the
current head (the revision that is not yours).
"""
from __future__ import annotations

from pathlib import Path

from alembic.config import Config
from alembic.script import ScriptDirectory

ALEMBIC_INI = Path(__file__).resolve().parents[1] / "alembic.ini"


def _script(versions_dir: Path | None = None) -> ScriptDirectory:
    config = Config(str(ALEMBIC_INI))
    if versions_dir is not None:  # a throwaway history, for testing the check itself
        config.set_main_option("version_locations", str(versions_dir))
    return ScriptDirectory.from_config(config)


def _assert_single_head(script: ScriptDirectory) -> None:
    heads = script.get_heads()
    if len(heads) != 1:
        details = "\n".join(
            f"  {rev}: {script.get_revision(rev).doc}  (file: {Path(script.get_revision(rev).path).name})"
            for rev in heads
        )
        raise AssertionError(
            f"Alembic has {len(heads)} heads; it must have exactly 1.\n{details}\n"
            "Fix: update your branch from develop, then set down_revision in YOUR migration "
            "to the other head's revision id, so the history is one straight line."
        )


def test_migrations_have_a_single_head():
    _assert_single_head(_script())


def _migration(folder: Path, revision: str, down: str | None) -> None:
    down_text = repr(down)
    (folder / f"{revision}.py").write_text(
        f'"""{revision}"""\nrevision = "{revision}"\ndown_revision = {down_text}\n'
        "branch_labels = None\ndepends_on = None\n\n"
        "def upgrade():\n    pass\n\ndef downgrade():\n    pass\n",
        encoding="utf-8",
    )


def test_check_catches_two_migrations_on_the_same_parent(tmp_path):
    """Two teammates both build on 'base1': the check must fail and name both heads."""
    _migration(tmp_path, "base1", None)
    _migration(tmp_path, "featA", "base1")
    _migration(tmp_path, "featB", "base1")

    try:
        _assert_single_head(_script(tmp_path))
    except AssertionError as exc:
        message = str(exc)
    else:
        raise AssertionError("two heads were not detected")
    assert "2 heads" in message and "featA" in message and "featB" in message


def test_check_passes_after_rebasing_onto_the_new_head(tmp_path):
    _migration(tmp_path, "base1", None)
    _migration(tmp_path, "featA", "base1")
    _migration(tmp_path, "featB", "featA")  # featB updated from develop: now builds on featA
    _assert_single_head(_script(tmp_path))
