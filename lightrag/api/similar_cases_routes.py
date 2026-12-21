"""``/analysis/similar-cases`` — dual-source similar-case lookup proxy.

One POST fans out concurrently to Devnors Data (structured case law) and
AnySearch (real-time updates via the legal vertical domain), and normalizes
both into one response: ``{ cases, updates, meta, elapsed_ms }``. The panel
this feeds is an enhancement layer, so failure isolation is the contract:
any per-source fault (timeout, network error, 5xx, 401/403, malformed
envelope) becomes ``meta.<source>.status = error`` with a summary, the other
source still answers, and the endpoint never returns 5xx for a data-source
fault. An unconfigured source (no key saved) is skipped without any network
call.

Env reads happen at call time through ``config_routes._saved_env_value`` —
the same pattern ``/config/test``'s Devnors probe uses — so a key saved
through the settings page is in effect immediately, without a restart.

Single-worker constraint: the sub-domain discovery cache is process memory.
"""
from __future__ import annotations

import asyncio
import json
import time
from typing import Any, Optional

import httpx
from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import BaseModel, Field

from lightrag.api.config_routes import _saved_env_value
from lightrag.api.utils_api import get_combined_auth_dependency
from lightrag.api.workspace_registry import (
    InvalidWorkspaceError,
    validate_workspace_name,
    workspace_rejection,
)

DEVNORS_DEFAULT_BASE_URL = "https://data.devnors.com"
DEVNORS_TIMEOUT_SECONDS = 15.0
ANYSEARCH_ENDPOINT = "https://api.anysearch.com/mcp"
ANYSEARCH_TIMEOUT_SECONDS = 15.0
ANYSEARCH_MAX_RESULTS = 5
# auto_from_case with a stale empty form: degrade to a harmless generic
# query rather than 422 — the panel is expected to pre-fill instead.
AUTO_DERIVED_QUERY_FALLBACK = "current case materials"

# Per-source outcome: status / count / normalized items / error summary.
# Both clients return this same Shape so the router's fill loop is uniform
# — devnors fills ``cases``, anysearch fills ``updates``.
SourceOutcome = tuple[str, int, list[dict[str, Any]], str]

_CACHED_LEGAL_SUBDOMAIN: Optional[tuple[str, dict[str, Any]]] = None


class SimilarCaseQuery(BaseModel):
    query: str = Field("", description="检索词")
    auto_from_case: bool = False
    sources: list[str] = Field(
        default_factory=lambda: ["devnors", "anysearch"],
        description="Which sources to query; defaults to both.",
    )


class SimilarCasesResponse(BaseModel):
    cases: list[dict[str, Any]] = Field(default_factory=list)
    updates: list[dict[str, Any]] = Field(default_factory=list)
    meta: dict[str, dict[str, Any]] = Field(default_factory=dict)
    elapsed_ms: float = 0.0


def _require_source(name: str) -> None:
    allowed = ("devnors", "anysearch")
    if name not in allowed:
        raise HTTPException(status_code=422, detail=f"unknown source: {name}")


def _normalize_devnors(raw: Any) -> list[dict[str, Any]]:
    """Devnors envelope -> normalized case entries."""
    cases: list[dict[str, Any]] = []
    payload = raw.get("data", {}) if isinstance(raw, dict) else {}
    for record in payload.get("cases", []) or []:
        if not isinstance(record, dict):
            continue
        cases.append(
            {
                "title": str(record.get("title") or record.get("case_number") or ""),
                "court": str(record.get("court") or "") or None,
                "date": str(record.get("date") or "") or None,
                "snippet": str(record.get("snippet") or record.get("summary") or "") or None,
                "url": str(record.get("url") or "") or None,
            }
        )
    return cases


def _normalize_anysearch(text: str) -> list[dict[str, Any]]:
    """AnySearch tool result text -> normalized update entries."""
    try:
        payload = json.loads(text)
    except (TypeError, ValueError):
        return []
    results = payload.get("results", payload) if isinstance(payload, dict) else payload
    updates: list[dict[str, Any]] = []
    for record in results or []:
        if not isinstance(record, dict):
            continue
        updates.append(
            {
                "title": str(record.get("title") or ""),
                "source": str(record.get("source") or record.get("site_name") or "") or None,
                "published": str(record.get("published_at") or record.get("date") or "") or None,
                "snippet": str(record.get("snippet") or record.get("content") or "") or None,
                "url": str(record.get("url") or record.get("link") or "") or None,
            }
        )
    return updates


async def _query_devnors(query: str) -> SourceOutcome:
    """Query Devnors for similar cases; never raises."""
    api_key = _saved_env_value("DEVNORS_API_KEY").strip()
    if not api_key:
        return ("unconfigured", 0, [], "")
    base_url = (
        _saved_env_value("DEVNORS_DATA_BASE_URL").strip() or DEVNORS_DEFAULT_BASE_URL
    ).rstrip("/")
    try:
        async with httpx.AsyncClient(timeout=DEVNORS_TIMEOUT_SECONDS) as client:
            response = await client.post(
                f"{base_url}/v1/data/query",
                headers={"Authorization": f"Bearer {api_key}"},
                json={"query": query},
            )
        if response.status_code in (401, 403):
            return (
                "error",
                0,
                [],
                f"Devnors rejected the key (HTTP {response.status_code})",
            )
        if response.status_code >= 400:
            return ("error", 0, [], f"Devnors HTTP {response.status_code}")
        cases = _normalize_devnors(response.json())
        return ("ok", len(cases), cases, "")
    except Exception as exc:  # timeout / connection / envelope parse — report, never raise
        return ("error", 0, [], str(exc)[:200])


def _anysearch_headers(api_key: str) -> dict[str, str]:
    """AnySearch JSON-RPC headers; the key is optional (anonymous limits)."""
    headers = {"Content-Type": "application/json"}
    if api_key:
        headers["Authorization"] = f"Bearer {api_key}"
    return headers


def _parse_legal_subdomain(text: str) -> tuple[str, dict[str, Any]]:
    """Parse a ``list_domains`` discovery record into (sub_domain, params).

    The record carries domain-specific required parameters (filters,
    date_range, ...) that the search call needs — routing it through the
    update normalizer would drop every field that normalizer does not
    know. Shape drift or unparsable text returns ("", {}), which degrades
    the query to general-domain search instead of failing the endpoint.
    """
    try:
        payload = json.loads(text)
    except (TypeError, ValueError):
        return ("", {})
    record = _first_subdomain_record(payload)
    if record is None:
        return ("", {})
    sub_domain = str(record.get("sub_domain") or "")
    params = {
        key: value
        for key, value in record.items()
        if key not in ("sub_domain", "query_format", "description")
    }
    return (sub_domain, params)


def _first_subdomain_record(payload: Any) -> dict[str, Any] | None:
    """Find the first discovery record that declares a sub_domain.

    Shapes seen in the wild: the record itself at the top level, or a
    wrapper (``sub_domains`` / ``domains``) holding a list of them.
    """
    if isinstance(payload, dict):
        if "sub_domain" in payload:
            return payload
        for key in ("sub_domains", "domains", "results"):
            nested = payload.get(key)
            if isinstance(nested, list):
                for item in nested:
                    if isinstance(item, dict) and "sub_domain" in item:
                        return item
    return None


async def _discover_legal_subdomain() -> tuple[str, dict[str, Any]]:
    """One shared legal-domain discovery; cached for the process lifetime.

    ``list_domains`` on the legal domain returns the sub_domain to query
    and its required parameters. Discovery is best-effort: a shape drift
    or a network fault degrades to general-domain search (empty sub_domain)
    instead of failing the endpoint.
    """
    global _CACHED_LEGAL_SUBDOMAIN
    if _CACHED_LEGAL_SUBDOMAIN is not None:
        return _CACHED_LEGAL_SUBDOMAIN
    api_key = _saved_env_value("ANYSEARCH_API_KEY").strip()
    headers = _anysearch_headers(api_key)
    sub_domain = ""
    params: dict[str, Any] = {}
    try:
        async with httpx.AsyncClient(timeout=ANYSEARCH_TIMEOUT_SECONDS) as client:
            response = await client.post(
                ANYSEARCH_ENDPOINT,
                headers=headers,
                json={
                    "jsonrpc": "2.0",
                    "id": 1,
                    "method": "tools/call",
                    "params": {"name": "list_domains", "arguments": {"domain": "legal"}},
                },
            )
        payload = response.json()
        content = payload.get("result", {}).get("content", [])
        for item in content:
            if isinstance(item, dict) and item.get("type") == "text":
                sub_domain, params = _parse_legal_subdomain(item.get("text", ""))
                break
    except Exception:
        pass
    _CACHED_LEGAL_SUBDOMAIN = (sub_domain, params)
    return _CACHED_LEGAL_SUBDOMAIN


async def _query_anysearch(query: str) -> SourceOutcome:
    """Query AnySearch legal vertical for recent developments; never raises."""
    sub_domain, params = await _discover_legal_subdomain()
    api_key = _saved_env_value("ANYSEARCH_API_KEY").strip()
    headers = _anysearch_headers(api_key)
    arguments: dict[str, Any] = {
        "query": query,
        "max_results": ANYSEARCH_MAX_RESULTS,
    }
    if sub_domain:
        arguments["domain"] = "legal"
        arguments["sub_domain"] = sub_domain
        arguments.update(params)
    try:
        async with httpx.AsyncClient(timeout=ANYSEARCH_TIMEOUT_SECONDS) as client:
            response = await client.post(
                ANYSEARCH_ENDPOINT,
                headers=headers,
                json={
                    "jsonrpc": "2.0",
                    "id": 1,
                    "method": "tools/call",
                    "params": {"name": "search", "arguments": arguments},
                },
            )
        payload = response.json()
        error = payload.get("error")
        if isinstance(error, dict):
            return (
                "error",
                0,
                [],
                str(error.get("message", error))[:200],
            )
        content = payload.get("result", {}).get("content", [])
        text = ""
        for item in content:
            if isinstance(item, dict) and item.get("type") == "text":
                text = item.get("text", "")
                break
        updates = _normalize_anysearch(text)
        return ("ok", len(updates), updates, "")
    except Exception as exc:
        return ("error", 0, [], str(exc)[:200])


def create_similar_cases_routes(api_key: Optional[str] = None) -> APIRouter:
    """Create the /analysis/similar-cases router (law-case-workbench)."""
    router = APIRouter(tags=["analysis"])
    combined_auth = get_combined_auth_dependency(api_key)

    def _resolve_workspace(request: Request) -> str:
        workspace = request.headers.get("LIGHTRAG-WORKSPACE", "").strip()
        if not workspace:
            return ""
        try:
            return validate_workspace_name(workspace)
        except InvalidWorkspaceError as exc:
            raise workspace_rejection(exc) from exc

    @router.post("/analysis/similar-cases", response_model=SimilarCasesResponse)
    async def similar_cases(
        body: SimilarCaseQuery,
        request: Request,
        _auth=Depends(combined_auth),
    ) -> SimilarCasesResponse:
        """Dual-source similar-case lookup: Devnors cases + AnySearch updates."""
        _resolve_workspace(request)  # fail-closed on an invalid workspace name
        sources = list(dict.fromkeys(body.sources))
        for name in sources:
            _require_source(name)
        query = body.query.strip()
        if not query and not body.auto_from_case:
            raise HTTPException(status_code=422, detail="query must not be empty")
        if not query:
            # auto_from_case with a stale empty form: the panel pre-fills
            # instead; degrade to a harmless generic rather than 422.
            query = AUTO_DERIVED_QUERY_FALLBACK

        started = time.perf_counter()
        coros: dict[str, Any] = {}
        if "devnors" in sources:
            coros["devnors"] = _query_devnors(query)
        if "anysearch" in sources:
            coros["anysearch"] = _query_anysearch(query)
        results = await asyncio.gather(*coros.values())

        outcomes: dict[str, SourceOutcome] = dict(zip(coros.keys(), results))
        meta: dict[str, dict[str, Any]] = {}
        for name, (status, n, _items, error) in outcomes.items():
            meta[name] = {"status": status, "n": n}
            if error:
                meta[name]["error"] = error
        for name in ("devnors", "anysearch"):
            if name not in meta:
                meta[name] = {"status": "skipped", "n": 0}

        elapsed = round((time.perf_counter() - started) * 1000, 1)
        devnors = outcomes.get("devnors", ("skipped", 0, [], ""))
        anysearch = outcomes.get("anysearch", ("skipped", 0, [], ""))
        return SimilarCasesResponse(
            cases=list(devnors[2]),
            updates=list(anysearch[2]),
            meta=meta,
            elapsed_ms=elapsed,
        )

    return router
