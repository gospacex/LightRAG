"""Atomic `.env` writer for the law-case-workbench settings page.

Writes key=value updates to the `.env` file atomically (temp file + rename).
Lines whose keys are not updated are preserved byte-for-byte, so comments,
blank lines and the original layout survive a save. On failure the original
file is left intact and :class:`EnvWriteError` is raised.
"""

from __future__ import annotations

import os
import tempfile
from pathlib import Path

from lightrag.utils import logger


class EnvWriteError(Exception):
    """Raised when an atomic .env write fails. Original file is preserved."""


def _iter_kv_pairs(content: str) -> list[tuple[str, str]]:
    """Extract (key, value) pairs from env-style content, ignoring comments."""
    pairs: list[tuple[str, str]] = []
    for line in content.splitlines():
        stripped = line.strip()
        if not stripped or stripped.startswith("#") or "=" not in stripped:
            continue
        key, _, value = stripped.partition("=")
        pairs.append((key.strip(), value.strip().strip("'\"")))
    return pairs


def _build_env_content(existing: str, updates: dict[str, str]) -> str:
    """Apply updates to existing .env content, preserving every other line.

    Lines matching an updated key have only their value replaced; all other
    lines (comments, blanks, unrelated keys) are kept verbatim. Keys that do
    not exist in the file yet are appended at the end.
    """
    kept_lines: list[str] = []
    pending_new = dict(updates)

    for line in existing.splitlines():
        stripped = line.strip()
        is_kv = bool(stripped) and not stripped.startswith("#") and "=" in stripped
        key = stripped.split("=", 1)[0].strip() if is_kv else ""
        if key and key in pending_new:
            kept_lines.append(f"{key}={pending_new.pop(key)}")
        else:
            kept_lines.append(line)

    for key, value in pending_new.items():
        kept_lines.append(f"{key}={value}")

    return "\n".join(kept_lines) + ("\n" if kept_lines else "")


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

    tmp_path: str | None = None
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
        if tmp_path and os.path.exists(tmp_path):
            try:
                os.unlink(tmp_path)
            except OSError:
                pass
        raise EnvWriteError(f"Atomic write failed: {e}") from e


def reset_env_from_example(
    env_path: str | Path, example_path: str | Path
) -> dict[str, str]:
    """Reset .env to the defaults declared in the env.example file.

    Uses the same atomic write path as :func:`atomic_write_env`, so comments
    and the original layout of the .env file survive, and a failure leaves
    the original file intact.

    Returns:
        The key=value pairs that were written.

    Raises:
        EnvWriteError: If the example file is unreadable or the write fails.
    """
    example_path = Path(example_path)
    try:
        pairs = _iter_kv_pairs(example_path.read_text(encoding="utf-8"))
    except Exception as e:
        raise EnvWriteError(f"Failed to read env.example: {e}") from e

    if not pairs:
        raise EnvWriteError(f"No key=value defaults found in env.example: {example_path}")

    atomic_write_env(env_path, dict(pairs))
    logger.info("Reset .env to %d defaults from %s", len(pairs), example_path)
    return dict(pairs)
