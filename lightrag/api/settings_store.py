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

Three group shapes (all prototype settings-page tabs):

- scalar groups (``embedding``, ``llm``, ``advanced``): a card's input
  fields, keyed by field name.
- ``members``: the member list — whole-list replacement, each member a
  ``{name, email, role}`` object.
- ``permissions``: the role × permission matrix — ``{role: {permission:
  bool}}``, merged role-by-role, permission-by-permission over defaults.
"""

from __future__ import annotations

import json
import os
from typing import Any

from lightrag.config_shards import json_config_dir, validate_config_workspace
from lightrag.file_atomic import atomic_write
from lightrag.utils import logger

SETTINGS_FILE_NAME = "settings.json"

SCALAR_GROUPS: dict[str, dict[str, Any]] = {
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
"""Scalar-carded groups exactly as the llm tab's cards: embedding
(provider/model/api_key/api_base/dimensions/batch_size), llm
(provider/model/api_key/api_base/temperature/max_tokens) and advanced
(top_k/chunk_size/chunk_overlap/graph_max_depth/vector_backend/graph_backend).

MEMBER_FIELDS / PERMISSION_* describe the list and matrix groups; the API
layer reuses this module for validation, so nothing outside it defines a
fourth shape."""

MEMBER_FIELDS: dict[str, Any] = {
    "name": "",
    "email": "",
    "role": "",
}
"""A member row (prototype members tab): display name, email, role."""

MEMBER_DEFAULT: list[dict[str, Any]] = []

PERMISSION_ROLES = ("admin", "lead", "associate")
"""原型 roles: 管理员 / 主办律师 / 协办律师."""

PERMISSION_KEYS = ("source", "graph", "analysis", "search", "board", "settings")
"""原型 permission rows: 源料管理 / 图谱 / 分析 / 智能检索 / 看板管理 / 设置."""

PERMISSION_DEFAULTS: dict[str, dict[str, bool]] = {
    "admin": {key: True for key in PERMISSION_KEYS},
    "lead": {**{key: True for key in ("source", "graph", "analysis", "search")},
             "board": False, "settings": False},
    "associate": {**{key: False for key in PERMISSION_KEYS},
                  "analysis": True, "search": True},
}
"""checked-state defaults per the prototype: 管理员 all on, 主办律师 without
看板管理/设置, 协办律师 with only 分析 and 智能检索."""

GROUPS = {**SCALAR_GROUPS, "members": MEMBER_FIELDS, "permissions": PERMISSION_DEFAULTS}
"""Every group's schema — write surface: unknown group/field/pair is refused."""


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
    """Coerce a payload value to the stored type for scalar group ``group``.

    Numeric fields accept int-or-float JSON values (bool rejected); everything
    else must be a string. An unusable value raises (callers map it to 400).
    """
    if (SCALAR_GROUPS[group][key]).__class__ is int:
        if isinstance(value, bool) or not isinstance(value, (int, float)):
            raise ValueError(
                f"Settings field {group}.{key} must be a number, got {type(value).__name__}"
            )
        return int(value)
    if (SCALAR_GROUPS[group][key]).__class__ is float:
        if isinstance(value, bool) or not isinstance(value, (int, float)):
            raise ValueError(
                f"Settings field {group}.{key} must be a number, got {type(value).__name__}"
            )
        return float(value)
    if isinstance(value, str):
        return value
    raise ValueError(
        f"Settings field {group}.{key} must be a string, got {type(value).__name__}"
    )


def _coerce_members(value: Any) -> list[dict[str, Any]]:
    """Validate the members tab's write payload: a list of member objects.

    Each member is an object of the known fields (string values); unknown
    fields are refused (fail-closed, not merged). The whole list is the unit
    of write — the list endpoint replaces it.
    """
    if not isinstance(value, list):
        raise ValueError("Settings group 'members' must be an array of member objects")
    members: list[dict[str, Any]] = []
    for index, member in enumerate(value):
        if not isinstance(member, dict):
            raise ValueError(f"Settings member at index {index} must be an object")
        coerced: dict[str, Any] = {}
        for name, default in MEMBER_FIELDS.items():
            if name not in member:
                raise ValueError(
                    f"Settings member at index {index} is missing field {name!r}"
                )
            field_value = member[name]
            if not isinstance(field_value, str):
                raise ValueError(
                    f"Settings member at index {index}: {name!r} must be a string, "
                    f"got {type(field_value).__name__}"
                )
            coerced[name] = field_value
        if len(member) != len(MEMBER_FIELDS):
            unknown = sorted(set(member) - set(MEMBER_FIELDS))
            raise ValueError(
                f"Settings member at index {index} has unknown fields {unknown!r}"
            )
        members.append(coerced)
    return members


def _coerce_permissions(value: Any) -> dict[str, dict[str, bool]]:
    """Adopt a stored permissions matrix (load path): defaults over stored.

    Unknown roles or permission names are refused; every listed pair must be
    a boolean. Omitted roles keep their defaults.
    """
    if not isinstance(value, dict):
        raise ValueError("Settings permissions are not an object of role objects")
    merged = {role: dict(bools) for role, bools in PERMISSION_DEFAULTS.items()}
    _validate_permission_pairs(value, merged)
    return merged


def _validate_permission_pairs(value: dict[str, Any], merged: dict[str, dict[str, bool]]) -> None:
    """Validate the pairs of ``value`` in place over ``merged`` (shared by both
    paths: the load path fills the defaults matrix, the write path fills an
    empty delta so a stored role is never clobbered by a default)."""
    for role, permissions in value.items():
        if role not in PERMISSION_ROLES:
            raise ValueError(f"Unknown permission role {role!r}")
        if not isinstance(permissions, dict):
            raise ValueError(
                f"Settings group 'permissions' role {role!r} must be an object"
            )
        for permission, enabled in permissions.items():
            if permission not in PERMISSION_KEYS:
                raise ValueError(f"Unknown permission {permission!r} for role {role!r}")
            if not isinstance(enabled, bool):
                raise ValueError(
                    f"Permission {permission!r} for role {role!r} must be a boolean, "
                    f"got {type(enabled).__name__}"
                )
            merged.setdefault(role, {})[permission] = enabled


def _validate_permission_updates(value: Any) -> dict[str, dict[str, bool]]:
    """Validate the permissions tab's write payload: the listed pairs only.

    The returned delta is what gets merged over the stored matrix —
    returning defaults-filled values here would let a default clobber a
    stored role on every write. Unknown roles or permission names are
    refused; every listed pair must be a boolean.
    """
    if not isinstance(value, dict):
        raise ValueError("Settings group 'permissions' must be an object of role objects")
    delta: dict[str, dict[str, bool]] = {}
    _validate_permission_pairs(value, delta)
    return delta


def _load_partition(preserved: dict[str, Any], stored_side: Any, group: str) -> Any:
    """Adopt a stored group's value (best-effort), else the default.

    Corrupt-but-known groups degrade to their defaults with a warning: a bad
    saved document must not take the settings page down, and nothing else in
    the file is likely to be any better.
    """
    if group == "members":
        if isinstance(stored_side, list):
            try:
                members = _coerce_members(stored_side)
            except ValueError:
                logger.warning(
                    "Settings for workspace hold unusable members; keeping defaults"
                )
                return preserved[group]
            return members
        logger.warning("Settings members are not a list; keeping defaults")
        return preserved[group]
    if group == "permissions":
        if isinstance(stored_side, dict):
            try:
                return _coerce_permissions(stored_side)
            except ValueError:
                logger.warning("Settings permissions are unusable; keeping defaults")
                return preserved[group]
        logger.warning("Settings permissions are not an object; keeping defaults")
        return preserved[group]
    preserved_side = preserved[group]
    if not isinstance(stored_side, dict):
        logger.warning(
            "Settings group %s is not an object; keeping defaults", group
        )
        return preserved_side
    coerced: dict[str, Any] = {}
    for key, default in SCALAR_GROUPS[group].items():
        if key not in stored_side:
            continue
        try:
            coerced[key] = _coerce(group, key, stored_side[key])
        except ValueError:
            logger.warning(
                "Settings for workspace hold unusable value for %s.%s; "
                "keeping the default instead", group, key
            )
    return {**preserved_side, **coerced}


def load_settings(working_dir: str, workspace: str) -> dict[str, Any]:
    """The workspace's full settings document: stored values over defaults.

    A workspace that has never saved anything yields the defaults — reading
    never has a side effect, and there is no "uninitialized" state for a
    settings page to render.

    Raises:
        ValueError: ``workspace`` is not a usable directory name.
    """
    validate_config_workspace(workspace)
    document: dict[str, Any] = {
        group: dict(values) for group, values in SCALAR_GROUPS.items()
    }
    document["members"] = list(MEMBER_DEFAULT)
    document["permissions"] = {role: dict(bools) for role, bools in PERMISSION_DEFAULTS.items()}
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
    for group in GROUPS:
        if group not in stored:
            continue
        document[group] = _load_partition(document, stored[group], group)
    return document


def _validate_updates(updates: dict[str, Any]) -> dict[str, Any]:
    """Validate a write payload against every group's schema, fail closed.

    Unknown groups are refused outright; per-group validation lives with the
    group shape. Nothing is written until every value passes.
    """
    if not isinstance(updates, dict):
        raise ValueError("Settings payload must be an object of group objects")
    validated: dict[str, Any] = {}
    for group, value in updates.items():
        if group in SCALAR_GROUPS:
            if not isinstance(value, dict):
                raise ValueError(
                    f"Settings group {group!r} must be an object of key/value pairs"
                )
            coerced: dict[str, Any] = {}
            for key, item in value.items():
                if key not in SCALAR_GROUPS[group]:
                    raise ValueError(f"Unknown settings key {group}.{key}")
                coerced[key] = _coerce(group, key, item)
            validated[group] = coerced
        elif group == "members":
            validated[group] = _coerce_members(value)
        elif group == "permissions":
            validated[group] = _validate_permission_updates(value)
        else:
            raise ValueError(f"Unknown settings group {group!r}")
    return validated


def _merge_groups(current: dict[str, Any], updates: dict[str, Any]) -> dict[str, Any]:
    """Apply validated updates over the stored document, group by group."""
    merged = {
        group: dict(values) if isinstance(values, dict) else values
        for group, values in current.items()
    }
    merged["members"] = list(current["members"])
    merged["permissions"] = {
        role: dict(bools) for role, bools in current["permissions"].items()
    }
    for group, value in updates.items():
        if group in SCALAR_GROUPS:
            merged[group] = {**merged[group], **value}
        elif group == "members":
            merged[group] = value
        elif group == "permissions":
            for role, permissions in value.items():
                merged[group][role] = {**merged[group][role], **permissions}
    return merged


def write_settings(
    working_dir: str, workspace: str, updates: dict[str, Any]
) -> dict[str, Any]:
    """Merge ``updates`` into the workspace's settings and persist the document.

    Whole-document semantics: the update is validated first (fail closed —
    an unknown group or key, or a value of the wrong type, raises before the
    file is touched), then merged over the stored document, then written
    atomically. The document after the write is returned.

    Returns:
        The stored settings document after the write.

    Raises:
        ValueError: ``workspace`` is not a usable directory name, or
            ``updates`` names a group/key outside the schema or holds a
            value of the wrong type.
        RuntimeError: The stored settings cannot be read or written.
    """
    validate_config_workspace(workspace)
    current = load_settings(working_dir, workspace)
    validated = _validate_updates(updates)
    merged = _merge_groups(current, validated)
    path = settings_path(working_dir, workspace)
    # The directory is owned by the configuration snapshots, whose lifetime
    # settings must not depend on (the page must answer for a fresh
    # workspace too), so the writer creates it when missing.
    os.makedirs(os.path.dirname(path), exist_ok=True)
    atomic_write(path, lambda tmp: json.dump(merged, open(tmp, "w", encoding="utf-8")))
    return merged
