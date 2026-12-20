"""/config route family for the law-case-workbench settings page.

Endpoints:
  GET  /config          — read-only config display (field list derived from
                          env.example keys, values aligned with .env)
  POST /config/test     — LLM + Embedding connectivity probe (status,
                          latency, model name, vector dimensions)
  POST /config/save     — atomic write to .env (temp file + rename, comments
                          preserved, restart hint, never hot-reloads)
  POST /config/reset   — reset .env to env.example defaults (same atomic
                          path, restart hint)

Config fields are driven by env.example keys and grouped (embedding, LLM,
integrations, advanced). No runtime hot-reload: save/reset only write .env and
always report that a restart is required.

The one exception is the integrations group (external data sources such as
Devnors Data): its keys are read from .env at call time, so the Devnors probe
reflects a saved key without a restart.
"""

from __future__ import annotations

import asyncio
import os
import time
from pathlib import Path
from typing import Any, Optional

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field, field_validator

from lightrag.api.env_writer import (
    EnvWriteError,
    atomic_write_env,
    reset_env_from_example,
)
from lightrag.api.utils_api import get_combined_auth_dependency
from lightrag.utils import logger

# Keys that belong to the LLM group although their prefix is not "LLM_".
LLM_GROUP_EXTRA_KEYS = frozenset({"MAX_ASYNC_LLM"})

# Upper bound for the connectivity probes: the endpoint must answer even when
# the configured provider stalls (blocked host, slow DNS).
PROBE_TIMEOUT_SECONDS = 30.0


def _probe_timeout_message() -> str:
    """Why a timeout-exceeded probe failed — a bare TimeoutError renders as ''. """
    return f"probe timed out after {PROBE_TIMEOUT_SECONDS:.0f}s"

GROUP_EMBEDDING = "embedding"
GROUP_LLM = "llm"
GROUP_INTEGRATIONS = "integrations"
GROUP_ADVANCED = "advanced"

# Keys of the external data sources the workbench integrates with. The values
# are secrets; the settings page shows them masked.
INTEGRATION_KEY_PREFIXES = ("DEVNORS_", "ANYSEARCH_")


# ── Request / Response models ──────────────────────────────────────────


class ConfigSaveRequest(BaseModel):
    """Key-value pairs to write to .env.

    Keys must be non-blank: a blank key would write a corrupt `=value`
    line into .env, and the write is atomic — nothing would flag it until
    a later deployment fails to parse the file.
    """

    config: dict[str, str] = Field(description="KEY=VALUE pairs to write to .env")

    @field_validator("config")
    @classmethod
    def _reject_blank_keys(cls, value: dict[str, str]) -> dict[str, str]:
        """Reject keys that would corrupt .env (blank/whitespace-only)."""
        for key in value:
            if not key.strip():
                raise ValueError(f"invalid config key: {key!r}")
        return value


class ConfigSaveResponse(BaseModel):
    success: bool
    restart_required: bool = True
    message: str = "Config saved. Restart the server to apply changes."
    updated_keys: list[str] = Field(default_factory=list)


class ConnectionTestResponse(BaseModel):
    llm: dict[str, Any]
    embedding: dict[str, Any]
    # Present only when a Devnors key is saved: the probe is skipped (and the
    # field omitted) while the integration is unconfigured.
    devnors: Optional[dict[str, Any]] = None


class ConfigField(BaseModel):
    key: str
    value: str
    default: str


class ConfigGroup(BaseModel):
    group: str
    fields: list[ConfigField]


class ConfigResponse(BaseModel):
    groups: list[ConfigGroup]


class ConfigErrorResponse(BaseModel):
    success: bool = False
    message: str
    restart_required: bool = False


# ── Helpers ─────────────────────────────────────────────────────────────


def _find_example_file() -> Path:
    """Locate env.example relative to the server package (repo root)."""
    current = Path(__file__).resolve().parent
    for _ in range(6):
        candidate = current / "env.example"
        if candidate.is_file():
            return candidate
        current = current.parent
    raise FileNotFoundError("env.example not found near the server package")


def _find_env_file() -> Path:
    """Locate the live .env (the one dotenv loads at server startup)."""
    return Path(".env")


def _parse_example_keys(content: str) -> list[str]:
    """Extract key names from env.example, preserving declaration order."""
    keys: list[str] = []
    for line in content.splitlines():
        stripped = line.strip()
        if not stripped or stripped.startswith("#") or "=" not in stripped:
            continue
        key = stripped.split("=", 1)[0].strip()
        if key and key not in keys:
            keys.append(key)
    return keys


def _group_key(key: str) -> str:
    """Map an env.example key to its display group."""
    if key.startswith("EMBEDDING_"):
        return GROUP_EMBEDDING
    if key.startswith("LLM_") or key in LLM_GROUP_EXTRA_KEYS:
        return GROUP_LLM
    if key.startswith(INTEGRATION_KEY_PREFIXES):
        return GROUP_INTEGRATIONS
    return GROUP_ADVANCED


def _parse_example_values(content: str) -> dict[str, str]:
    """Extract key=value defaults from env.example."""
    values: dict[str, str] = {}
    for line in content.splitlines():
        stripped = line.strip()
        if not stripped or stripped.startswith("#") or "=" not in stripped:
            continue
        key, _, value = stripped.partition("=")
        key = key.strip()
        if key:
            values[key] = value.strip().strip("'\"")
    return values


def _read_env_values(env_path: Path) -> dict[str, str]:
    """Read current values from the .env file."""
    values: dict[str, str] = {}
    if not env_path.exists():
        return values
    try:
        for line in env_path.read_text(encoding="utf-8").splitlines():
            stripped = line.strip()
            if not stripped or stripped.startswith("#") or "=" not in stripped:
                continue
            key, _, value = stripped.partition("=")
            values[key.strip()] = value.strip().strip("'\"")
    except Exception as e:
        logger.warning("Failed to read %s: %s", env_path, e)
    return values


def _build_config_groups(
    example_keys: list[str], defaults: dict[str, str], env_values: dict[str, str]
) -> list[ConfigGroup]:
    """Group env.example keys (embedding/LLM/advanced) with .env values."""
    grouped: dict[str, list[ConfigField]] = {
        GROUP_EMBEDDING: [],
        GROUP_LLM: [],
        GROUP_INTEGRATIONS: [],
        GROUP_ADVANCED: [],
    }
    for key in example_keys:
        grouped.setdefault(_group_key(key), []).append(
            ConfigField(
                key=key,
                value=env_values.get(key, ""),
                default=defaults.get(key, ""),
            )
        )
    return [
        ConfigGroup(group=group, fields=grouped[group])
        for group in (GROUP_EMBEDDING, GROUP_LLM, GROUP_INTEGRATIONS, GROUP_ADVANCED)
        if grouped[group]
    ]


async def _probe_llm(rag: Any) -> dict[str, Any]:
    """Probe LLM connectivity with a minimal bypass query.

    Bounded: a stalled provider (blocked host, no fast DNS failure) would
    otherwise hold the endpoint until the provider client's own timeout,
    which can exceed any HTTP client's patience. The probe reports a
    failure rather than truncating a connectivity answer.
    """
    result = {
        "connected": False,
        "latency_ms": 0,
        "model": "",
        "error": "not probed",
    }
    start = time.perf_counter()
    try:
        from lightrag import QueryParam

        await asyncio.wait_for(
            rag.aquery_llm("Reply with OK.", param=QueryParam(mode="bypass")),
            timeout=PROBE_TIMEOUT_SECONDS,
        )
        result.update(
            connected=True,
            latency_ms=round((time.perf_counter() - start) * 1000, 1),
            error="",
        )
    except asyncio.TimeoutError:
        result.update(connected=False, error=_probe_timeout_message())
    except Exception as e:
        result.update(connected=False, error=str(e)[:200])
    result["model"] = os.getenv("LLM_MODEL", "")
    return result


async def _probe_embedding(rag: Any) -> dict[str, Any]:
    """Probe embedding connectivity with a one-text embed call."""
    result = {
        "connected": False,
        "latency_ms": 0,
        "model": "",
        "dimensions": 0,
        "error": "not probed",
    }
    start = time.perf_counter()
    try:
        embed = getattr(rag, "embedding_func", None)
        if embed is None:
            raise RuntimeError("embedding_func is not configured")
        embeddings = await asyncio.wait_for(
            embed(["connectivity probe"]),
            timeout=PROBE_TIMEOUT_SECONDS,
        )
        elapsed = round((time.perf_counter() - start) * 1000, 1)
        result.update(connected=True, latency_ms=elapsed, error="")
        dims = getattr(embed, "embedding_dim", None)
        if dims is None and embeddings:
            try:
                dims = len(embeddings[0])
            except (TypeError, IndexError):
                dims = None
        if dims is not None:
            result["dimensions"] = int(dims)
        result["model"] = str(getattr(embed, "model_name", "") or "")
    except asyncio.TimeoutError:
        result.update(connected=False, error=_probe_timeout_message())
    except Exception as e:
        result.update(connected=False, error=str(e)[:200])
    return result


DEVNORS_DEFAULT_BASE_URL = "https://data.devnors.com"
# The connectivity probe must answer even when the gateway stalls.
DEVNORS_PROBE_TIMEOUT_SECONDS = 15.0


def _saved_env_value(key: str) -> str:
    """A key's saved .env value, falling back to the running process's env.

    The integrations read their keys at call time, so a key saved through
    /config/save is in effect immediately — unlike the LLM and embedding
    bindings, which need a restart.
    """
    saved = _read_env_values(_find_env_file()).get(key, "")
    return saved or os.getenv(key, "")


async def _probe_devnors() -> Optional[dict[str, Any]]:
    """Check that the saved Devnors Data key is accepted — without spending.

    An empty request body makes the gateway validate the credential BEFORE the
    payload: an accepted key answers 422 (fields missing), a rejected one 401.
    No data query is run, so the probe consumes no units. Returns None while no
    key is saved: unconfigured is not a failed probe.
    """
    result: dict[str, Any] = {
        "connected": False,
        "latency_ms": 0,
        "error": "",
    }
    api_key = _saved_env_value("DEVNORS_API_KEY").strip()
    if not api_key:
        return None
    base_url = (_saved_env_value("DEVNORS_DATA_BASE_URL").strip() or DEVNORS_DEFAULT_BASE_URL).rstrip("/")
    start = time.perf_counter()
    try:
        import httpx

        async with httpx.AsyncClient(timeout=DEVNORS_PROBE_TIMEOUT_SECONDS) as client:
            response = await client.post(
                f"{base_url}/v1/data/query",
                headers={"Authorization": f"Bearer {api_key}"},
                json={},
            )
        if response.status_code == 401 or response.status_code == 403:
            result["error"] = f"Devnors rejected the key (HTTP {response.status_code})"
        elif 400 <= response.status_code < 500:
            # The credential passed; the request itself was rejected as expected.
            result.update(connected=True, latency_ms=round((time.perf_counter() - start) * 1000, 1))
        else:
            result["error"] = f"unexpected HTTP {response.status_code} from Devnors"
    except Exception as e:  # network failure, timeout, DNS — report, never raise
        result["error"] = str(e)[:200]
    return result


# ── Route factory ───────────────────────────────────────────────────────


def create_config_routes(rag, api_key: Optional[str] = None) -> APIRouter:
    """Create the /config router.

    Args:
        rag: The LightRAG instance (probed for LLM/Embedding connectivity).
        api_key: API key for the combined auth dependency.
    """
    router = APIRouter(tags=["config"])
    combined_auth = get_combined_auth_dependency(api_key)

    @router.get("/config", response_model=ConfigResponse)
    async def get_config(_auth=Depends(combined_auth)) -> ConfigResponse:
        """Read-only config display: fields from env.example, values from .env."""
        example_path = _find_example_file()
        defaults = _parse_example_values(example_path.read_text(encoding="utf-8"))
        env_path = _find_env_file()
        env_values = _read_env_values(env_path)
        return ConfigResponse(
            groups=_build_config_groups(
                list(defaults.keys()), defaults, env_values
            )
        )

    # exclude_none: an unconfigured integration omits its field rather than
    # reporting a null probe.
    @router.post(
        "/config/test",
        response_model=ConnectionTestResponse,
        response_model_exclude_none=True,
    )
    async def test_connection(_auth=Depends(combined_auth)) -> ConnectionTestResponse:
        """Probe LLM, Embedding and (when configured) Devnors connectivity."""
        llm, embedding, devnors = await asyncio.gather(
            _probe_llm(rag), _probe_embedding(rag), _probe_devnors()
        )
        return ConnectionTestResponse(llm=llm, embedding=embedding, devnors=devnors)

    @router.post("/config/save", response_model=ConfigSaveResponse)
    async def save_config(
        body: ConfigSaveRequest, _auth=Depends(combined_auth)
    ) -> ConfigSaveResponse:
        """Atomically write config to .env. No hot-reload; restart required."""
        env_path = _find_env_file()
        try:
            atomic_write_env(env_path, dict(body.config))
        except EnvWriteError as e:
            raise HTTPException(
                status_code=500,
                detail=ConfigErrorResponse(
                    message=f"Failed to save config: {e}. Original .env preserved."
                ).model_dump(),
            )
        logger.info("Config saved to %s: %s", env_path, sorted(body.config))
        return ConfigSaveResponse(
            success=True,
            restart_required=True,
            message="Config saved. Restart the server to apply changes.",
            updated_keys=list(body.config.keys()),
        )

    @router.post("/config/reset", response_model=ConfigSaveResponse)
    async def reset_config(
        _auth=Depends(combined_auth)
    ) -> ConfigSaveResponse:
        """Reset .env to env.example defaults via the same atomic write path."""
        env_path = _find_env_file()
        try:
            written = reset_env_from_example(env_path, _find_example_file())
        except EnvWriteError as e:
            raise HTTPException(
                status_code=500,
                detail=ConfigErrorResponse(
                    message=f"Failed to reset config: {e}. Original .env preserved."
                ).model_dump(),
            )
        return ConfigSaveResponse(
            success=True,
            restart_required=True,
            message="Config reset to defaults. Restart the server to apply changes.",
            updated_keys=list(written.keys()),
        )

    return router
