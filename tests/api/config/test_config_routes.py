"""Tests for the /config route family and env_writer (law-case-workbench Task 7)."""

import os
from pathlib import Path

import pytest

from lightrag.api.env_writer import atomic_write_env, EnvWriteError


@pytest.mark.offline
class TestAtomicWriteEnv:
    """Atomic .env write: temp file + rename, preserve comments, fail-safe."""

    def test_write_preserves_comments(self, tmp_path):
        env_file = tmp_path / ".env"
        env_file.write_text(
            "# Comment line\nKEY1=value1\n# Another comment\nKEY2=value2\n",
            encoding="utf-8",
        )
        atomic_write_env(env_env := env_file, {"KEY1": "new_value"})
        content = env_file.read_text(encoding="utf-8")
        assert "# Comment line" in content
        assert "# Another comment" in content
        assert "KEY1=new_value" in content
        assert "KEY2=value2" in content

    def test_write_appends_new_keys(self, tmp_path):
        env_file = tmp_path / ".env"
        env_file.write_text("KEY1=value1\n", encoding="utf-8")
        atomic_write_env(env_file, {"KEY2": "value2"})
        content = env_file.read_text(encoding="utf-8")
        assert "KEY1=value1" in content
        assert "KEY2=value2" in content

    def test_write_failure_preserves_original(self, tmp_path, monkeypatch):
        env_file = tmp_path / ".env"
        original = "KEY1=value1\nKEY2=value2\n"
        env_file.write_text(original, encoding="utf-8")

        # Simulate write failure by making os.replace raise.
        import os as _os

        def _fail_replace(src, dst):
            raise OSError("simulated disk error")

        monkeypatch.setattr(_os, "replace", _fail_replace)
        # Also need to handle the temp file creation succeeding but replace failing.
        with pytest.raises(EnvWriteError):
            atomic_write_env(env_file, {"KEY1": "hacked"})

        # Original file preserved.
        content = env_file.read_text(encoding="utf-8")
        assert content == original

    def test_missing_file_raises(self, tmp_path):
        with pytest.raises(EnvWriteError, match="not found"):
            atomic_write_env(tmp_path / "nonexistent.env", {"KEY": "val"})
