# lightrag/api/env_writer.py
"""Atomic .env writer for the law-case-workbench config save endpoint.

Writes key=value pairs to the .env file atomically (temp file + rename),
preserving comments and blank lines from the original file. On failure,
the original file is left intact.
"""

from __future__ import annotations

import os
import tempfile
from pathlib import Path
from typing import Any

from lightrag.utils import logger


class EnvWriteError(Exception):
    """Raised when atomic .env write fails. Original file is preserved."""


def _parse_env_lines(content: str) -> list[tuple[str, str | None]]:
    """Parse .env content into (key, value) pairs, preserving line structure.

    Returns a list of (key, value) tuples where value is None for comment
    and blank lines (to be preserved verbatim).
    """
    lines: list[tuple[str, str | None]] = []
    for line in content.splitlines():
        stripped = line.strip()
        if not stripped or stripped.startswith("#"):
            lines.append(("", None))  # preserve verbatim
            continue
        if "=" in stripped:
            key, _, value = stripped.partition("=")
            lines.append((key.strip(), value.strip().strip("'\"")))
        else:
            lines.append(("", None))  # malformed line, preserve verbatim
    return lines


def _build_env_content(existing: str, updates: dict[str, str]) -> str:
    """Build new .env content: apply updates to existing, preserving structure.

    Lines with matching keys are updated; new keys are appended; comments
    and blank lines are preserved.
    """
    lines = _parse_env_lines(existing)
    updated_keys: set[str] = set()
    new_lines: list[str] = []

    for key, value in lines:
        if key and key in updates:
            # Preserve original quote style if possible.
            new_val = updates[key]
            new_lines.append(f"{key}={new_val}")
            updated_keys.add(key)
        elif key:
            # Restore original value (with original quoting stripped).
            new_lines.append(f"{key}={value if value is not None else ''}")
        else:
            # Comment or blank line — preserve verbatim.
            new_lines.append(line if (line := _find_original_line(existing, len(new_lines))) else "")

    # Append new keys not in the original file.
    for key, value in updates.items():
        if key not in updated_keys:
            new_lines.append(f"{key}={value}")

    return "\n".join(new_lines) + "\n"


def _find_original_line(original: str, target_index: int) -> str:
    """Find the original line at target_index (for preserving comments/blanks)."""
    lines = original.splitlines()
    if target_index < len(lines):
        return lines[target_index]
    return ""


def atomic_write_env(env_path: str | Path, updates: dict[str, str]) -> None:
    """Atomically write key=value updates to the .env file.

    Args:
        env_path: Path to the .env file.
        updates: Dict of KEY=VALUE pairs to write.

    Raises:
        EnvWriteError: If the write fails (original file preserved).
    """
    env_path = Path(env_path)
    if not env_path.exists():
        raise EnvWriteError(f".env file not found: {env_path}")

    try:
        original = env_path.read_text(encoding="utf-8")
    except Exception as e:
        raise EnvWriteError(f"Failed to read .env: {e}") from e

    new_content = _build_env_content(original, updates)

    # Atomic write: temp file in same directory, then rename.
    tmp_path = None
    try:
        fd, tmp_path = tempfile.mkstemp(
            dir=str(env_path.parent),
            prefix=".env_",
            suffix=".tmp",
        )
        with os.fdopen(fd, "w", encoding="utf-8") as f:
            f.write(new_content)
            f.flush()
            os.fsync(f.fileno())

        os.replace(tmp_path, env_path)
    except Exception as e:
        # Clean up temp file on failure.
        if tmp_path and os.path.exists(tmp_path):
            try:
                os.unlink(tmp_path)
            except OSError:
                pass
        raise EnvWriteError(f"Atomic write failed: {e}") from e
