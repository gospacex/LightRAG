"""Tests for /config/reset defaults derivation (amend Task 16).

Spec: Reset to Defaults — POST /config/reset SHALL restore the defaults
defined in env.example via the same atomic write path as /config/save.
"""

import tempfile
from pathlib import Path

import pytest

from lightrag.api.config_routes import parse_env_example_defaults
from lightrag.api.env_writer import atomic_write_env


ENV_EXAMPLE = """# Server
HOST=0.0.0.0
PORT=9621

# LLM
LLM_BINDING=openai
LLM_MODEL='gpt-4o-mini'
LLM_API_KEY=
SUMMARY_LANGUAGE=Chinese
# COMMENTED_OUT=should-be-ignored
export WORKERS=1
"""


@pytest.mark.offline
class TestParseEnvExampleDefaults:
    def test_extracts_keys_and_strips_quotes(self):
        defaults = parse_env_example_defaults(ENV_EXAMPLE)
        assert defaults["HOST"] == "0.0.0.0"
        assert defaults["PORT"] == "9621"
        assert defaults["LLM_BINDING"] == "openai"
        assert defaults["LLM_MODEL"] == "gpt-4o-mini"
        assert defaults["SUMMARY_LANGUAGE"] == "Chinese"

    def test_empty_values_are_kept(self):
        defaults = parse_env_example_defaults(ENV_EXAMPLE)
        assert defaults["LLM_API_KEY"] == ""

    def test_comments_and_blank_lines_are_ignored(self):
        defaults = parse_env_example_defaults(ENV_EXAMPLE)
        assert "COMMENTED_OUT" not in defaults
        assert "" not in defaults

    def test_export_prefix_is_stripped(self):
        defaults = parse_env_example_defaults(ENV_EXAMPLE)
        assert defaults["WORKERS"] == "1"


@pytest.mark.offline
class TestResetUsesAtomicWrite:
    def test_defaults_restore_env_atomically(self):
        # Use a fresh unique directory: pytest's shared basetemp can retain a
        # stale directory in sandboxed environments, making tmp_path unusable.
        with tempfile.TemporaryDirectory() as tmp:
            env_file = Path(tmp) / ".env"
            env_file.write_text(
                "# keep this comment\nHOST=127.0.0.1\nPORT=9999\n", encoding="utf-8"
            )
            atomic_write_env(env_file, parse_env_example_defaults(ENV_EXAMPLE))
            content = env_file.read_text(encoding="utf-8")
        assert "# keep this comment" in content
        assert "HOST=0.0.0.0" in content
        assert "PORT=9621" in content
