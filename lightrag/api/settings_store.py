# lightrag/api/settings_store.py
"""Per-workspace UI settings persistence for the LightRAG API server.

One file per workspace — ``settings.json`` in the workspace's config
directory (``WORKING_DIR/<workspace>/``, the directory the configuration
snapshots use, via ``lightrag.config_shards.json_config_dir``) — holds the
workspace's UI settings. The file is the whole store: reads are plain file
reads, writes are whole-document merges through ``atomic_write``, so a
concurrent writer can never corrupt it and a crashed write never leaves a
half-written document.

Lifecycle rule: settings belong to the workspace, not to any ``LightRAG``
instance. The store never initializes, finalizes or migrates storages, never
registers with the rag lifecycle, and is written even while the workspace's
pipeline is busy — a settings page must always answer. Storing the file next
to the configuration snapshots keeps one directory truth per workspace
(``config_shards`` documents the same rule for those files).

``validate_config_workspace`` guards the directory name: every name that
reaches storage here has already passed fail-closed validation at the API
layer (workspace_registry), this is the backstop so a bad name can never
turn into a second path under WORKING_DIR.
"""

from __future__ import annotations

import json
import os
from typing import Any

from lightrag.config_shards import json_config_dir, validate_config_workspace
from lightrag.file_atomic import atomic_write
from lightrag.utils import logger

SETTINGS_FILE_NAME = "settings.json"

FIELDS: dict[str, dict[str, Any]] = {
    "embedding": {
        "provider": "",
        "model": "",
        "api_key": "",
        "api_base": "",
        "dimensions": 1536,
        "batch_size": 32,
    },
    "llm": {
        "provider": "",
        "model": "",
        "api_key": "",
        "api_base": "",
        "temperature": 0.7,
        "max_tokens": 4096,
    },
    "advanced": {
        "top_k": 60,
        "chunk_size": 1200,
        "chunk_overlap": 100,
        "graph_max_depth": 3,
        "vector_backend": "NanoVectorDB",
        "graph_backend": "Neo4j",
    },
}
"""The settings document, grouped exactly as the settings page's cards:
embedding (provider/model/api_key/api_base/dimensions/batch_size), llm
(provider/model/api_key/api_base/temperature/max_tokens) and advanced
(top_k/chunk_size/chunk_overlap/graph_max_depth/vector_backend/graph_backend).
``FIELDS`` doubles as the write schema: every group and key in it is the whole
write surface — anything else is refused."""

def settings_path(working_dir: str, workspace: str) -> str:
    """``<working_dir>/<workspace>/settings.json``, the workspace's settings file.

    The empty workspace lives at ``working_dir`` directly (no subdirectory),
    matching ``json_config_dir``'s layout rule.

    Raises:
        ValueError: ``workspace`` is not a usable directory name (the
            reserved-root and drive-qualified rules hold here too).
    """
    validate_config_workspace(workspace)
    return os.path.join(json_config_dir(working_dir, workspace), SETTINGS_FILE_NAME)


def _coerce(group: str, key: str, value: Any) -> Any:
    """Coerce a payload value to the stored type for ``group``/``key``.

    Numbers accept int-or-float JSON values; everything else is a string.
    An unusable value raises (callers map it to 400).
    """
    if (FIELDS[group][key]).__class__ is int:
        if isinstance(value, bool) or not isinstance(value, (int, float)):
            raise ValueError(
                f"Settings field {group}.{key} must be a number, got {type(value).__name__}"
            )
        return int(value)
    if isinstance(value, str):
        return value
    raise ValueError(
        f"Settings field {group}.{key} must be a string, got {type(value).__name__}"
    )


def load_settings(working_dir: str, workspace: str) -> dict[str, dict[str, Any]]:
    """The workspace's full settings document: stored values over defaults.

    A workspace that has never saved anything yields the defaults — reading
    never has a side effect, and there is no "uninitialized" state for a
    settings page to render.

    Raises:
        ValueError: ``workspace`` is not a usable directory name.
    """
    validate_config_workspace(workspace)
    document = {group: dict(values) for group, values in FIELDS.items()}
    path = settings_path(working_dir, workspace)
    try:
        with open(path, encoding="utf-8") as handle:
            stored = json.load(handle)
    except FileNotFoundError:
        return document
    except (OSError, json.JSONDecodeError) as exc:
        raise RuntimeError(f"Cannot read settings for workspace {workspace!r}: {exc}") from exc
    if not isinstance(stored, dict):
        raise RuntimeError(
            f"Settings for workspace {workspace!r} are corrupt: top level is not an object"
        )
    for group, group_values in stored.items():
        if group not in FIELDS:
            logger.warning(
                "Settings for workspace %s contain unknown group %r; ignoring it",
                workspace,
                group,
            )
            continue
        for key, value in group_values.items() if isinstance(group_values, dict) else []:
            if key not in FIELDS[group]:
                logger.warning(
                    "Settings for workspace %s contain unknown key %r.%r; ignoring it",
                    workspace,
                    group,
                    key,
                )
                continue
            try:
                document[group][key] = _coerce(group, key, value)
            except ValueError:
                logger.warning(
                    "Settings for workspace %s hold unusable value %r for %r.%r; "
                    "keeping the stored value's type's default instead",
                    workspace,
                    value,
                    group,
                    key,
                )
    return document


def write_settings(
    working_dir: str, workspace: str, updates: dict[str, dict[str, Any]]
) -> dict[str, dict[str, Any]]:
    """Merge ``updates`` into the workspace's settings and persist the document.

    Whole-document semantics: the update is validated first (fail closed —
    an unknown group or key, or a value of the wrong type, raises before the
    file is touched), then merged over the stored document, then written
    atomically. The document after the write is returned.

    Raises:
        ValueError: ``workspace`` is not a usable directory name, or
            ``updates`` names a group/key outside the schema or holds a
            value of the wrong type.
        RuntimeError: The stored settings cannot be read or written.
    """
    validate_config_workspace(workspace)
    current = load_settings(working_dir, workspace)
    merged = {
        group: dict(values) for group, values in current.items()
    }
    for group, group_updates in updates.items():
        if group not in FIELDS:
            raise ValueError(f"Unknown settings group {group!r}")
        if not isinstance(group_updates, dict):
            raise ValueError(f"Settings group {group!r} must be an object of key/value pairs")
        for key, value in group_updates.items():
            if key not in FIELDS[group]:
                raise ValueError(f"Unknown settings key {group}.{key!r}")
            merged[group][key] = _coerce(group, key, value)
    path = settings_path(working_dir, workspace)
    atomic_write(path, lambda tmp: json.dump(merged, open(tmp, "w", encoding="utf-8")))
    return merged
