"""The server's ``LOG_LEVEL`` parsing: a blank env value must still start.

``LOG_LEVEL=`` is the usual .env/Compose "unset" idiom, and the setup wizard's
extra-settings block writes exactly that. ``get_env_value`` returns ``''`` for
it, argparse does not apply ``choices`` to defaults, and ``create_app`` calls
``logger.setLevel(args.log_level)`` -- so the raw empty string used to crash
startup with ``ValueError: Unknown level: ''``.
"""

from __future__ import annotations

import importlib
import logging

import pytest

pytestmark = pytest.mark.offline


@pytest.mark.parametrize(
    ("value", "expected"),
    [
        (None, "INFO"),
        ("", "INFO"),
        ("  ", "INFO"),
        ("debug", "DEBUG"),
        ("warning", "WARNING"),
        ("verbose", "INFO"),
    ],
)
def test_normalize_log_level(value, expected):
    config = importlib.import_module("lightrag.api.config")
    assert config.normalize_log_level(value) == expected


@pytest.mark.parametrize("value", ["", "  ", "debug", "verbose"])
def test_parse_args_default_is_a_valid_logging_level(monkeypatch, value):
    monkeypatch.setenv("LOG_LEVEL", value)
    config = importlib.import_module("lightrag.api.config")

    args = config.parse_args([])

    assert args.log_level in config.LOG_LEVELS
    # The exact call create_app makes at startup.
    logging.getLogger("test-log-level").setLevel(args.log_level)


def test_cli_override_still_wins(monkeypatch):
    monkeypatch.setenv("LOG_LEVEL", "")
    config = importlib.import_module("lightrag.api.config")

    assert config.parse_args(["--log-level", "ERROR"]).log_level == "ERROR"
