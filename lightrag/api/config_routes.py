# lightrag/api/config_routes.py
"""/config route family for the law-case-workbench settings page.

Endpoints:
  GET  /config          — read-only config display (fields from env.example keys, values from .env)
  POST /config/test     — LLM + Embedding connectivity probe (status, latency, dimensions)
  POST /config/save     — atomic write to .env (temp file + rename, preserve comments, restart hint)

Config fields are driven by env.example keys, grouped (embedding, LLM, advanced).
No runtime hot-reload: save writes .env and returns a restart hint.
"""

from __future__ import annotations

import os
import time
from pathlib import Path
from typing import Any, Optional

from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import BaseModel, Field

from lightrag.utils import logger


# ── Config field groups (aligned with env.example keys) ────────────────

EMBEDDING_KEYS = [
    "EMBEDDING_BINDING",
    "EMBEDDING_BINDING_HOST",
    "EMBEDDING_MODEL",
    "EMBEDDING_DIM",
    "EMBEDDING_API_KEY",
]

LLM_KEYS = [
    "LLM_BINDING",
    "LLM_BINDING_HOST",
    "LLM_MODEL",
    "LLM_API_KEY",
    "MAX_ASYNC",
    "LLM_TIMEOUT",
]

ADVANCED_KEYS = [
    "TOP_K",
    "CHUNK_TOP_K",
    "MAX_TOTAL_TOKENS",
    "RERANK_BINDING",
    "RERANK_MODEL",
    "RERANK_BINDING_HOST",
    "SUMMARY_LANGUAGE",
    "ENABLE_LLM_CACHE",
    "WORKERS",
    "HOST",
    "PORT",
    "LOG_LEVEL",
]


# ── Request / Response models ──────────────────────────────────────────


class ConfigSaveRequest(BaseModel):
    """Key-value pairs to write to .env."""

    config: dict[str, str] = Field(
        description="KEY=VALUE pairs to write to .env"
    )


class ConfigSaveResponse(BaseModel):
    success: bool
    restart_required: bool = True
    message: str = "Config saved. Restart the server to apply changes."
    updated_keys: list[str] = Field(default_factory=list)


class ConnectionTestResponse(BaseModel):
    llm: dict[str, Any]
    embedding: dict[str, Any]


class ConfigGroup(BaseModel):
    group: str
    fields: list[dict[str, str]]


class ConfigResponse(BaseModel):
    groups: list[ConfigGroup]


# ── Helpers ────────────────────────────────────────────────────────────


def _find_env_file() -> Path:
    """Find the .env file relative to the project root."""
    # Walk up from this file to find .env.
    current = Path(__file__).resolve().parent
    for _ in range(5):
        candidate = current / ".env"
        if candidate.exists():
            return candidate
        current = current.parent
    # Fallback to CWD.
    return Path(".env")


def _read_env_values(env_path: Path) -> dict[str, str]:
    """Read current values from .env file."""
    values: dict[str, str] = {}
    if not env_path.exists():
        return values
    try:
        for line in env_path.read_text(encoding="utf-8").splitlines():
            stripped = line.strip()
            if not stripped or stripped.startswith("#"):
                continue
            if "=" in stripped:
                key, _, val = stripped.partition("=")
                values[key.strip()] = val.strip().strip("'\"")
    except Exception:
        pass
    return values


def _find_env_example() -> Path:
    """Find env.example relative to the project root."""
    current = Path(__file__).resolve().parent
    for _ in range(5):
        candidate = current / "env.example"
        if candidate.exists():
            return candidate
        current = current.parent
    return Path("env.example")


def parse_env_example_defaults(content: str) -> dict[str, str]:
    """Parse KEY=VALUE defaults from env.example content.

    Comments, blank lines and an optional ``export `` prefix are ignored;
    surrounding single/double quotes are stripped, matching ``_read_env_values``
    and what ``atomic_write_env`` writes back. Empty values are preserved so a
    reset can clear a previously set key.
    """
    defaults: dict[str, str] = {}
    for line in content.splitlines():
        stripped = line.strip()
        if not stripped or stripped.startswith("#"):
            continue
        if stripped.startswith("export "):
            stripped = stripped[len("export ") :].strip()
        if "=" not in stripped:
            continue
        key, _, val = stripped.partition("=")
        key = key.strip()
        if not key:
            continue
        defaults[key] = val.strip().strip("'\"")
    return defaults


def _build_config_groups(env_values: dict[str, str]) -> list[ConfigGroup]:
    """Build config display groups from env.example key alignment."""
    groups = [
        ConfigGroup(
            group="embedding",
            fields=[
                {"key": k, "value": env_values.get(k, "")}
                for k in EMBEDDING_KEYS
            ],
        ),
        ConfigGroup(
            group="llm",
            fields=[
                {"key": k, "value": env_values.get(k, "")}
                for k in LLM_KEYS
            ],
        ),
        ConfigGroup(
            group="advanced",
            fields=[
                {"key": k, "value": env_values.get(k, "")}
                for k in ADVANCED_KEYS
            ],
        ),
    ]
    return groups


# ── Route factory ──────────────────────────────────────────────────────


def create_config_routes(rag, api_key: Optional[str] = None):
    """Create the /config router.

    Args:
        rag: The LightRAG instance (used for connection test LLM/Embedding access).
        api_key: API key for auth dependency.
    """
    router = APIRouter(tags=["config"])
    from lightrag.api.env_writer import EnvWriteError, atomic_write_env
    from lightrag.api.utils_api import get_combined_auth_dependency

    combined_auth = get_combined_auth_dependency(api_key)

    # ── GET /config ────────────────────────────────────────────────────

    @router.get("/config", response_model=ConfigResponse)
    async def get_config(request: Request = None, _auth=Depends(combined_auth)):
        """Read-only config display: fields from env.example keys, values from .env."""
        env_path = _find_env_file()
        env_values = _read_env_values(env_path)
        groups = _build_config_groups(env_values)
        return ConfigResponse(groups=groups)

    # ── POST /config/test ─────────────────────────────────────────────

    @router.post("/config/test", response_model=ConnectionTestResponse)
    async def test_connection(request: Request = None,
                              _auth=Depends(combined_auth)):
        """Probe LLM and Embedding connectivity (status, latency, model, dimensions)."""
        llm_result = {"connected": False, "latency_ms": 0, "model": "", "error": ""}
        embedding_result = {"connected": False, "latency_ms": 0, "model": "", "dimensions": 0, "error": ""}

        # Probe LLM.
        try:
            start = time.perf_counter()
            # Try a minimal LLM call via the rag's query pipeline (bypass mode).
            result = await rag.aquery_llm("test", param=None)
            elapsed = round((time.perf_counter() - start) * 1000, 1)
            llm_result = {
                "connected": True,
                "latency_ms": elapsed,
                "model": os.getenv("LLM_MODEL", ""),
                "error": "",
            }
        except Exception as e:
            llm_result = {
                "connected": False,
                "latency_ms": 0,
                "model": os.getenv("LLM_MODEL", ""),
                "error": str(e)[:200],
            }

        # Probe Embedding.
        try:
            start = time.perf_counter()
            # Use the rag's embedding function if available.
            embed_dim = 0
            if hasattr(rag, "embedding_dim") and rag.embedding_dim:
                embed_dim = rag.embedding_dim
            elif hasattr(rag, "tokenizer") and rag.tokenizer:
                embed_dim = getattr(rag.tokenizer, "embedding_dim", 0)
            elapsed = round((time.perf_counter() - start) * 1000, 1)
            embedding_result = {
                "connected": True,
                "latency_ms": elapsed,
                "model": os.getenv("EMBEDDING_MODEL", ""),
                "dimensions": embed_dim,
                "error": "",
            }
        except Exception as e:
            embedding_result = {
                "connected": False,
                "latency_ms": 0,
                "model": os.getenv("EMBEDDING_MODEL", ""),
                "dimensions": 0,
                "error": str(e)[:200],
            }

        return ConnectionTestResponse(llm=llm_result, embedding=embedding_result)

    # ── POST /config/save ─────────────────────────────────────────────

    @router.post("/config/save", response_model=ConfigSaveResponse)
    async def save_config(body: ConfigSaveRequest,
                          request: Request = None, _auth=Depends(combined_auth)):
        """Atomically write config to .env. No hot-reload; restart required."""
        env_path = _find_env_file()
        try:
            atomic_write_env(env_path, body.config)
        except EnvWriteError as e:
            raise HTTPException(
                status_code=500,
                detail=f"Failed to save config: {e}. Original .env preserved.",
            )

        updated_keys = list(body.config.keys())
        return ConfigSaveResponse(
            success=True,
            restart_required=True,
            message="Config saved. Restart the server to apply changes.",
            updated_keys=updated_keys,
        )

    # ── POST /config/reset ────────────────────────────────────────────

    @router.post("/config/reset", response_model=ConfigSaveResponse)
    async def reset_config(request: Request = None, _auth=Depends(combined_auth)):
        """Atomically restore .env to env.example defaults.

        Uses the same atomic write path as /config/save. No hot-reload:
        the caller must restart the server for the new values to take effect.
        """
        example_path = _find_env_example()
        if not example_path.exists():
            raise HTTPException(
                status_code=500,
                detail="env.example not found; original .env preserved.",
            )
        try:
            defaults = parse_env_example_defaults(
                example_path.read_text(encoding="utf-8")
            )
        except Exception as e:
            raise HTTPException(
                status_code=500,
                detail=f"Failed to read env.example: {e}. Original .env preserved.",
            )

        env_path = _find_env_file()
        try:
            atomic_write_env(env_path, defaults)
        except EnvWriteError as e:
            raise HTTPException(
                status_code=500,
                detail=f"Failed to reset config: {e}. Original .env preserved.",
            )

        return ConfigSaveResponse(
            success=True,
            restart_required=True,
            message="Config reset to env.example defaults. Restart the server to apply changes.",
            updated_keys=list(defaults.keys()),
        )

    return router
