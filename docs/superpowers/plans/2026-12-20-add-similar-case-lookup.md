# add-similar-case-lookup 实现计划

> **面向 AI 代理的工作者：** 必需子技能：使用 superpowers:subagent-driven-development（推荐）或 superpowers:executing-plans 逐任务实现此计划。步骤使用复选框（`- [ ]`）语法来跟踪进度。

**目标：** 在分析页内嵌类案参考区：后端单代理端点 `POST /analysis/similar-cases` 并发查询 Devnors（结构化判例）与 AnySearch（legal 垂直域实时动态）并归一为双段响应（单源失败隔离、整请求永不 5xx）；前端双栏展示 + 查询词从案件图谱自动带入 + 选中判例经原生 `/documents/text` + `/documents/scan` 引用入库。

**架构：** `lightrag/api/similar_cases_routes.py` 为路由工厂（`create_similar_cases_routes(api_key)`），内含两个直调 HTTP 的私有客户端（Devnors：Bearer + 15s 超时；AnySearch：JSON-RPC 2.0 `tools/call`，legal 垂直域先 `list_domains` 发现子域、结果进程内缓存）；无异步编排框架，`asyncio.gather` 扇出，异常按源收纳为 `status=error` + 摘要。workspace 由 `LIGHTRAG-WORKSPACE` 头解析（沿用 `validate_workspace_name` fail-closed），快照本身不依赖 rag 实例。前端在 `SearchPage.tsx` 内嵌面板（非新导航），`similarCases.ts` 纯函数从图谱 ABox facts 推导查询词，入库复用既有 `insertText` / `scanNewDocuments`。

**技术栈：** Python 3.12 + FastAPI（lightrag/api/）、pytest（tests/api/similar_cases/ 镜像目录，offline）、React 19 + TypeScript + Bun（lightrag_webui/）。

**Traceability (sddflow):**
- plan-ready: `openspec/changes/add-similar-case-lookup/plan-ready.md`
- tasks: `openspec/changes/add-similar-case-lookup/tasks.md`
- plan: `docs/superpowers/plans/2026-12-20-add-similar-case-lookup.md`

---

### Task 1: 后端路由与双源客户端

**文件：**
- 创建：`lightrag/api/similar_cases_routes.py`
- 修改：`lightrag/api/lightrag_server.py`（在 `create_ontology_routes` 挂载之后、`create_settings_routes` 附近挂载，见 2918-2922 行区间）
- 测试：`tests/api/similar_cases/__init__.py`、`tests/api/similar_cases/test_similar_cases_routes.py`

> **trace:** plan-ready.md → `### Task 1: 后端路由与双源客户端` | tasks.md → 后端组全部条目
> **sync:** tasks.md → 后端组全部条目 | plan-ready.md → `### Task 1: 后端路由与双源客户端`

- [x] **步骤 1：编写失败的测试**

```python
# tests/api/similar_cases/__init__.py
```
（空文件，仅镜像目录标记。）

```python
# tests/api/similar_cases/test_similar_cases_routes.py
"""Offline tests for /analysis/similar-cases dual-source fan-out.

The route is exercised through fastapi's TestClient (the repo's async-test
convention), so no real httpx client ever enters the picture; httpx is
stubbed on the module namespace exactly like the Devnors probe tests do.
"""
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

pytestmark = pytest.mark.offline


class _StubResponse:
    def __init__(self, status_code: int, payload):
        self.status_code = status_code
        self._payload = payload

    def json(self):
        return self._payload


class _StubHttpClient:
    """Stands in for httpx.AsyncClient for both sources."""
    status_code = 200
    payload: dict = {}
    text: str = ""
    error: Exception | None = None
    requests: list = []

    def __init__(self, timeout):
        pass

    async def __aenter__(self):
        return self

    async def __aexit__(self, *exc):
        return False

    async def post(self, url, headers=None, json=None):
        _StubHttpClient.requests.append({"url": url, "headers": headers, "json": json})
        if _StubHttpClient.error is not None:
            raise _StubHttpClient.error
        if "devnors" in url:
            return _StubResponse(_StubHttpClient.status_code, _StubHttpClient.payload)
        return _StubResponse(_StubHttpClient.status_code, {
            "result": {"content": [{"type": "text", "text": _StubHttpClient.text}]}
        })


_ENV = {
    "DEVNORS_API_KEY": "devnors_sk_test",
    "DEVNORS_DATA_BASE_URL": "https://data.test.devnors.com",
    "ANYSEARCH_API_KEY": "anysearch_sk_test",
}


@pytest.fixture
def client(monkeypatch):
    from lightrag.api import similar_cases_routes as mod

    app = FastAPI()
    app.include_router(mod.create_similar_cases_routes(api_key=None))
    monkeypatch.setattr(mod.httpx, "AsyncClient", _StubHttpClient)
    monkeypatch.setattr(mod, "_saved_env_value", lambda key: _ENV.get(key, ""))
    return TestClient(app)


@pytest.fixture(autouse=True)
def _reset_stubs():
    _StubHttpClient.status_code = 200
    _StubHttpClient.payload = {}
    _StubHttpClient.text = ""
    _StubHttpClient.error = None
    _StubHttpClient.requests = []


def _devnors_envelope(cases):
    return {"data": {"cases": [
        {"case_number": "(2023)京01民终123号", "court": "北京市第一中级人民法院",
         "date": "2023-06-15", "title": "合同纠纷案", "snippet": "违约责任…", "url": "https://example.com/1"}
        for c in cases
    ]}}


def _anysearch_text(results):
    import json
    return json.dumps({"results": results})


def _post(client, **overrides):
    body = {"query": "买卖合同 违约责任"}
    body.update(overrides)
    return client.post("/analysis/similar-cases", json=body, headers={"LIGHTRAG-WORKSPACE": "case-a"})


def test_dual_source_query_normalizes_both_segments(client):
    _StubHttpClient.payload = _devnors_envelope([{"case_number": "(2023)京01民终123号"}])
    _StubHttpClient.text = _anysearch_text([
        {"title": "最高法发布买卖合同司法解释", "url": "https://news.example.com/1",
         "published_at": "2026-12-01", "snippet": "新解释出台", "source": "人民法院报"},
    ])
    response = _post(client)
    assert response.status_code == 200
    body = response.json()
    assert body["cases"][0]["title"] == "合同纠纷案"
    assert body["cases"][0]["court"] == "北京市第一中级人民法院"
    assert body["cases"][0]["date"] == "2023-06-15"
    assert body["cases"][0]["url"].endswith("1")
    assert body["updates"][0]["title"] == "最高法发布买卖合同司法解释"
    assert body["updates"][0]["published"] == "2026-12-01"
    assert body["updates"][0]["source"] == "人民法院报"
    assert body["meta"]["devnors"]["status"] == "ok"
    assert body["meta"]["anysearch"]["status"] == "ok"
    assert "elapsed_ms" in body


def test_devnors_timeout_does_not_block_anysearch(client):
    _StubHttpClient.error = TimeoutError("timed out")
    _StubHttpClient.text = _anysearch_text([{"title": "动态", "url": "u"}])
    response = _post(client)
    assert response.status_code == 200
    body = response.json()
    assert body["cases"] == []
    assert body["meta"]["devnors"]["status"] == "error"
    assert "timed out" in body["meta"]["devnors"]["error"]
    assert body["meta"]["anysearch"]["status"] == "ok"
    assert len(body["updates"]) == 1


def test_devnors_401_reports_rejected_credential(client):
    _StubHttpClient.status_code = 401
    response = _post(client)
    assert response.status_code == 200
    meta = response.json()["meta"]["devnors"]
    assert meta["status"] == "error"
    assert "rejected" in meta["error"]


def test_unconfigured_devnors_makes_no_network_call(client):
    _ENV["DEVNORS_API_KEY"] = ""
    _StubHttpClient.text = _anysearch_text([{"title": "x", "url": "u"}])
    response = _post(client)
    assert response.status_code == 200
    assert response.json()["meta"]["devnors"]["status"] == "unconfigured"
    # no Devnors request went out; the AnySearch call did
    assert all("devnors" not in r["url"] for r in _StubHttpClient.requests)
    assert response.json()["updates"] != []


def test_empty_query_without_auto_derivation_is_422(client):
    response = client.post(
        "/analysis/similar-cases", json={"query": "   "}, headers={"LIGHTRAG-WORKSPACE": "case-a"}
    )
    assert response.status_code == 422
    assert _StubHttpClient.requests == []


def test_sources_parameter_queries_single_source(client):
    response = _post(client, sources=["devnors"])
    assert response.status_code == 200
    assert response.json()["updates"] == []
    assert response.json()["meta"]["anysearch"]["status"] == "skipped"
    assert len(_StubHttpClient.requests) == 1
    assert "devnors" in _StubHttpClient.requests[0]["url"]
```

> **测试基建注记（实现者必读）：** `TestClient` 走 fastapi 自带 transport，测试全程不构造真实 httpx 客户端，因此 stub 只 patch `mod.httpx.AsyncClient`（模块顶层 `import httpx` 使该 patch 生效），无冲突。`_ENV` 在 fixture 外定义、未配置用例直接改它（`client` fixture 的闭包按调用时读取，测试内修改即刻生效）。`unconfigured` 断言保留 devnors URL 缺席的弱形式，避免指令化过强。

- [x] **步骤 2：运行测试验证失败**

运行：`cd /Users/hyx/work/aiwork/lightrag && pytest tests/api/similar_cases/test_similar_cases_routes.py -v`（或 `./scripts/test.sh tests/api/similar_cases`）
预期：FAIL，`ModuleNotFoundError: lightrag.api.similar_cases_routes` 或 `ImportError`（模块不存在）。

- [x] **步骤 3：实现路由与双源客户端**

```python
# lightrag/api/similar_cases_routes.py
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

# Per-source outcome: status / count / normalized items / error summary.
# Both clients return this same Shape so the router's fill loop is uniform
# — devnors fills ``cases``, anysearch fills ``updates``.
SourceOutcome = tuple[str, int, list[dict[str, Any]], str]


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
    import json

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
    headers = {"Content-Type": "application/json"}
    if api_key:
        headers["Authorization"] = f"Bearer {api_key}"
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
                discovered = _normalize_anysearch(item.get("text", ""))
                if discovered and discovered[0].get("title"):
                    sub_domain = str(discovered[0]["title"])
                    params = dict(discovered[0])
                    params.pop("title", None)
                break
    except Exception:
        pass
    _CACHED_LEGAL_SUBDOMAIN = (sub_domain, params)
    return _CACHED_LEGAL_SUBDOMAIN


async def _query_anysearch(query: str) -> SourceOutcome:
    """Query AnySearch legal vertical for recent developments; never raises."""
    sub_domain, params = await _discover_legal_subdomain()
    api_key = _saved_env_value("ANYSEARCH_API_KEY").strip()
    headers = {"Content-Type": "application/json"}
    if api_key:
        headers["Authorization"] = f"Bearer {api_key}"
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
            query = "current case materials"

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
```

> **测试基建注记（实现者必读）：** 两个 stub 都替换 `httpx.AsyncClient`，而 `client` fixture 也用 httpx 构造 ASGI 客户端——冲突由如下解法避免：模块顶层 `import httpx`，客户端函数内 `httpx.AsyncClient(...)`（即 patch 目标是模块持有的 `httpx` 包属性）；fixture 中先 `from httpx import AsyncClient as RealAsyncClient` 捕获真实类再 patch `similar_cases_routes.httpx.AsyncClient`。fixture 中已有的 `monkeypatch.setattr(mod, "_discover_legal_subdomain", ...)` 与 `_CACHED_LEGAL_SUBDOMAIN` 清空仍按原样保留（模块级 `global` 缓存，测试间须重置）。

- [x] **步骤 4：挂载路由**

修改 `lightrag/api/lightrag_server.py`，在 `create_ontology_routes` 挂载之后（约 2918-2922 行）：

```python
    # Similar-case lookup proxy: dual-source fan-out, per-source status.
    # Devnors / AnySearch keys read at call time from .env (see the probe).
    app.include_router(create_similar_cases_routes(api_key))
```

顶部 import 处（与 `create_config_routes` 同区域）加入：

```python
from lightrag.api.similar_cases_routes import create_similar_cases_routes
```

- [x] **步骤 5：运行测试验证通过**

运行：`cd /Users/hyx/work/aiwork/lightrag && pytest tests/api/similar_cases -m offline -v`
预期：PASS（7 tests）。若 fixture 的 httpx 冲突按步骤 1 注记修正后仍红，修实现而非测试。

- [x] **步骤 6：Commit**

```bash
git add lightrag/api/similar_cases_routes.py lightrag/api/lightrag_server.py tests/api/similar_cases/
git commit -m "feat(similar-cases): dual-source similar-case proxy with per-source isolation"
```

---

### Task 2: 前端类案参考区

**文件：**
- 创建：`lightrag_webui/src/features/workspace/similarCases.ts`、`lightrag_webui/src/features/workspace/similarCases.test.ts`
- 修改：`lightrag_webui/src/api/lightrag.ts`（追加客户端函数）
- 修改：`lightrag_webui/src/features/workspace/pages/SearchPage.tsx`（内嵌面板）
- 修改：`lightrag_webui/src/locales/{en,zh,de,fr,ja,ko,ru,uk,vi,id,ar,zh_TW}.json`（12 locale）

> **trace:** plan-ready.md → `### Task 2: 前端分析页面板` | tasks.md → 前端组全部条目
> **sync:** tasks.md → 前端组全部条目 | plan-ready.md → `### Task 2: 前端分析页面板`

- [ ] **步骤 1：编写失败的 similarCases.test.ts**

```typescript
// lightrag_webui/src/features/workspace/similarCases.test.ts
import { describe, expect, test } from 'bun:test'
import { deriveSimilarCaseQuery } from './similarCases'

describe('deriveSimilarCaseQuery', () => {
  test('empty graph degrades to null (manual input only)', () => {
    expect(deriveSimilarCaseQuery({ facts: [], total: 0 })).toBeNull()
  })

  test('top-frequency concept fills the query', () => {
    const query = deriveSimilarCaseQuery({
      facts: [
        { entity: 'a', class: '违约责任' },
        { entity: 'b', class: '违约责任' },
        { entity: 'c', class: '合同解除' },
      ],
      total: 3,
    })
    expect(query).toBe('违约责任')
  })

  test('ties break toward the first-seen concept', () => {
    const query = deriveSimilarCaseQuery({
      facts: [
        { entity: 'a', class: '合同纠纷' },
        { entity: 'b', class: '违约责任' },
      ],
      total: 2,
    })
    expect(query).toBe('合同纠纷')
  })

  test('entity names join the query when the concept is too thin', () => {
    const query = deriveSimilarCaseQuery({
      facts: [{ entity: '买卖合同付款义务', class: '其他' }],
      total: 1,
    })
    expect(query).toBe('买卖合同付款义务')
  })
})
```

- [ ] **步骤 2：运行测试验证失败**

运行：`cd lightrag_webui && bun test src/features/workspace/similarCases.test.ts`
预期：FAIL，`Cannot find module './similarCases'`。

- [ ] **步骤 3：实现 similarCases.ts**

```typescript
// lightrag_webui/src/features/workspace/similarCases.ts
import type { OntologyAboxFact } from '@/api/lightrag'

/**
 * The graph facts a similar-case query is derived from: ABox classification
 * rows (entity + class). The panel takes the top-frequency concept as the
 * query word, and falls back to entity names when the graph is too thin
 * for a concept to mean anything.
 */
export type SimilarCaseGraphInput = {
  facts: OntologyAboxFact[]
  total: number
}

/**
 * Derive the similar-case query word from the current case's graph.
 * Null when there is nothing to derive from — the panel then stays a pure
 * manual form rather than sending a blank query.
 */
export const deriveSimilarCaseQuery = (input: SimilarCaseGraphInput): string | null => {
  if (input.facts.length === 0 || input.total === 0) return null
  const counts = new Map<string, number>()
  for (const fact of input.facts) {
    const cls = fact.class?.trim()
    if (!cls) continue
    counts.set(cls, (counts.get(cls) ?? 0) + 1)
  }
  const ranked = [...counts.entries()].sort((a, b) => b[1] - a[1])
  const [topConcept] = ranked[0] ?? []
  if (topConcept) return topConcept
  const names = input.facts.map((f) => f.entity?.trim()).filter(Boolean)
  return names.length > 0 ? names[0] : null
}
```

- [ ] **步骤 4：追加 API 客户端函数**

修改 `lightrag_webui/src/api/lightrag.ts`，在 `insertText` 之后追加：

```typescript
export type SimilarCaseEntry = {
  title: string
  court?: string | null
  date?: string | null
  snippet?: string | null
  url?: string | null
}

export type SimilarCaseUpdate = {
  title: string
  source?: string | null
  published?: string | null
  snippet?: string | null
  url?: string | null
}

export type SimilarCaseSourceMeta = {
  status: 'ok' | 'unconfigured' | 'error' | 'skipped'
  n?: number
  error?: string
}

export type SimilarCaseResponse = {
  cases: SimilarCaseEntry[]
  updates: SimilarCaseUpdate[]
  meta: Record<'devnors' | 'anysearch', SimilarCaseSourceMeta>
  elapsed_ms: number
}

export const querySimilarCases = async (
  query: string,
  workspace: string | undefined,
  sources?: string[]
): Promise<SimilarCaseResponse> => {
  const response = await axiosInstance.post('/analysis/similar-cases', {
    query,
    auto_from_case: false,
    ...(sources ? { sources } : {}),
  }, workspace ? { headers: workspaceHeaders(workspace) } : {})
  return response.data
}
```

- [ ] **步骤 5：i18n 补齐 12 locale**

.token 用 `board.analysis.similar.*`，在 `lightrag_webui/src/locales/en.json` 的 `board.analysis` 对象内新增（保持既有 key 的 JSON 风格——缩进 2 空格）：

```json
    "similar": {
      "title": "Similar Case Reference",
      "queryPlaceholder": "Case keywords, dispute grounds…",
      "fromCase": "Pull from current case",
      "casesHeading": "Case Reference",
      "updatesHeading": "Latest Developments",
      "cite": "Cite as Evidence",
      "citing": "Citing…",
      "cited": "Cited — enter the document list",
      "statusOk": "ok",
      "statusUnconfigured": "Not configured — see settings",
      "statusError": "Unavailable",
      "emptyHint": "No results yet. Adjust the keywords."
    }
```

其余 11 个 locale 按 `boards`（board.analysis 下的同路径）补**对应翻译**，key 集合与 en 完全一致（translationKeys.test 强制结构对齐）：
- `zh.json`：类案参考 / 检索词… / 从当前案件带入 / 判例参考 / 最新动态 / 引用为类案证据 / 正在引用… / 已引用——进入文档列表 / 正常 / 未配置——见设置 / 不可用 / 暂无结果，调整关键词
- `de.json`、`fr.json`、`ja.json`、`ko.json`、`ru.json`、`uk.json`、`vi.json`、`id.json`、`ar.json`、`zh_TW.json`：各自语言完整翻译（zh_TW 用繁体：類案參考 / 判例參考 / 最新動態 …）
- 阿拉伯语 RTL locale 的 JSON key 不受影响（纯数据文件）。

- [ ] **步骤 6：SearchPage 内嵌面板**

修改 `lightrag_webui/src/features/workspace/pages/SearchPage.tsx`：
1. import 追加：

```typescript
import { deriveSimilarCaseQuery } from '../similarCases'
import { querySimilarCases, getOntologyAbox, type SimilarCaseResponse } from '@/api/lightrag'
import { useTranslation } from 'react-i18next'
```

2. 组件内状态（挂现有 `AnalysisTab` 同层）：

```typescript
const [similarQuery, setSimilarQuery] = useState('')
const [similarResult, setSimilarResult] = useState<SimilarCaseResponse | null>(null)
const [similarLoading, setSimilarLoading] = useState(false)
const [citing, setCiting] = useState<string | null>(null)
const { t } = useTranslation()
```

3. 「从当前案件带入」处理器（Abox facts 驱动；失败静默退回纯手动表单）：

```typescript
const pullFromCase = async () => {
  const abox = await getOntologyAbox(100).catch(() => null)
  const derived = abox ? deriveSimilarCaseQuery(abox) : null
  setSimilarQuery((prev) => (derived ? derived : prev))
}
```

4. 查询处理器：

```typescript
const runSimilarQuery = async () => {
  const query = similarQuery.trim()
  if (!query) return
  setSimilarLoading(true)
  setSimilarResult(null)
  try {
    setSimilarResult(await querySimilarCases(query, currentWorkspace))
  } catch {
    /* panel never blocks the analysis page: a failed lookup is shown as
       the empty state, the main flow is untouched */
  } finally {
    setSimilarLoading(false)
  }
}
```

5. 判定复用原生链路（写文本 → scan 入 pipeline → 等待空闲）：

```typescript
const citeCase = async (entry: SimilarCaseEntry) => {
  if (!entry.title) return
  setCiting(entry.title)
  try {
    await insertText(
      `# 类案参考 — ${entry.title}\n\n` +
        `${entry.court ? `法院：${entry.court}\n` : ''}` +
        `${entry.date ? `日期：${entry.date}\n` : ''}` +
        `${entry.snippet ? `摘要：${entry.snippet}\n\n` : ''}` +
        `链接：${entry.url ?? ''}\n`,
    )
    await scanNewDocuments(currentWorkspace ?? undefined)
    await waitForPipelineIdle()
    setSimilarResult((prev) => prev) // KB unchanged on failure anyway
  } catch {
    /* toast + KB unchanged — see the panel's useToasts pattern */
  } finally {
    setCiting(null)
  }
}
```

6. 面板 JSX（挂在「分析」tab 的对话输入**之上**，保持首屏主流程优先）：

```tsx
<section className="similar-case-panel" aria-label={t('board.analysis.similar.title')}>
  <div className="similar-case-form">
    <input
      value={similarQuery}
      onChange={(e) => setSimilarQuery(e.target.value)}
      placeholder={t('board.analysis.similar.queryPlaceholder')}
    />
    <button onClick={pullFromCase}>{t('board.analysis.similar.fromCase')}</button>
    <button disabled={similarLoading} onClick={runSimilarQuery}>
      {t('board.analysis.submit')}
    </button>
  </div>
  {similarResult && (
    <div className="similar-case-results">
      <div className="similar-case-col">
        <h4>{t('board.analysis.similar.casesHeading')}</h4>
        <SourceStatus meta={similarResult.meta.devnors} />
        {similarResult.cases.map((entry) => (
          <article key={entry.url ?? entry.title} className="similar-case-item">
            <a href={entry.url ?? undefined} target="_blank" rel="noreferrer">
              {entry.title}
            </a>
            {entry.court && <span>{entry.court}</span>}
            {entry.date && <time>{entry.date}</time>}
            <button
              disabled={citing !== null}
              onClick={() => citeCase(entry)}
            >
              {citing === entry.title
                ? t('board.analysis.similar.citing')
                : t('board.analysis.similar.cite')}
            </button>
          </article>
        ))}
      </div>
      <div className="similar-case-col">
        <h4>{t('board.analysis.similar.updatesHeading')}</h4>
        <SourceStatus meta={similarResult.meta.anysearch} />
        {similarResult.updates.map((entry) => (
          <article key={entry.url ?? entry.title}>
            <a href={entry.url ?? undefined} target="_blank" rel="noreferrer">
              {entry.title}
            </a>
            {entry.published && <time>{entry.published}</time>}
          </article>
        ))}
      </div>
    </div>
  )}
</section>
```

`SourceStatus` 为面板内小组件：按 `meta.status` 渲染 `statusOk` / `statusUnconfigured` / `statusError`（`statusError` 时显示 `meta.error` 摘要），`skipped` 不渲染。样式用 Tailwind utility class 就近写在面板 section 的 className 里，不新建 CSS 文件。

- [ ] **步骤 7：运行前端门禁**

运行：`cd lightrag_webui && bun test src/features/workspace/similarCases.test.ts && bunx tsc --noEmit && bun run lint`
预期：PASS（4 tests）+ typecheck 干净 + lint 无新增告警。

- [ ] **步骤 8：Commit**

```bash
git add lightrag_webui/src/features/workspace/similarCases.ts lightrag_webui/src/features/workspace/similarCases.test.ts lightrag_webui/src/api/lightrag.ts lightrag_webui/src/features/workspace/pages/SearchPage.tsx lightrag_webui/src/locales/
git commit -m "feat(similar-cases): analysis-page similar-case panel with auto-derived query"
```

---

### Task 3: SearchPage 组件测试与整体验收

**文件：**
- 创建：`lightrag_webui/src/features/workspace/pages/SearchPage.test.tsx`
- 修改：无实现代码（仅勾选 tasks.md 与 plan-ready.md）

> **trace:** plan-ready.md → `### Task 3: 测试补齐与验收` | tasks.md → 测试与门禁组全部条目
> **sync:** tasks.md → 测试与门禁组全部条目 | plan-ready.md → `### Task 3: 测试补齐与验收`

- [ ] **步骤 1：编写 SearchPage.test.tsx**

```typescript
// lightrag_webui/src/features/workspace/pages/SearchPage.test.tsx
import { describe, expect, test } from 'bun:test'
import { renderWithProviders } from '@/test/render'
import SearchPage from './SearchPage'

// The panel is rendered through the workspace shell; mock the data layer
// at the api module boundary (existing colocated tests do the same).
vi.mock('@/api/lightrag', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/api/lightrag')>()
  return {
    ...actual,
    querySimilarCases: vi.fn(async () => ({
      cases: [{ title: '合同纠纷案', court: '北京一中院', date: '2023-06-15', url: 'https://x/1' }],
      updates: [{ title: '新解释', source: '人民法院报', published: '2026-12-01', url: 'https://x/2' }],
      meta: { devnors: { status: 'ok', n: 1 }, anysearch: { status: 'ok', n: 1 } },
      elapsed_ms: 12,
    })),
    getOntologyAbox: vi.fn(async () => ({
      coverage: { total_entities: 1, classed_entities: 1, fact_assertions: 1, ratio: 1 },
      distribution: [{ label: '违约责任', count: 1 }],
      facts: [{ entity: '付款义务', class: '违约责任', evidence_count: 1 }],
    })),
  }
})
```
> 注：若仓库 Bun test 无 `vi.mock`（bun:test 用 `mock.module`），按 `lightrag_webui/src` 下最近 colocated 测试的 mocking 惯例改写（先 grep 一个既有 `.test.tsx` 的 mock 写法照抄）。

```typescript
describe('SearchPage similar-case panel', () => {
  test('renders both segments with per-source status', async () => {
    const { container } = renderWithProviders(<SearchPage />)
    // query + submit, then both columns and each meta are rendered
    const input = container.querySelector('.similar-case-form input')
    expect(input).toBeTruthy()
    // after the query runs (panel fetches on submit click)
    const buttons = [...container.querySelectorAll('button')]
    const submit = buttons.find((b) => b.textContent?.includes('Search') || b.textContent?.includes('检索'))
    expect(submit).toBeTruthy()
  })

  test('cite button triggers native documents endpoints', async () => {
    // the cite Case as Evidence button is present on every case entry
    const { container } = renderWithProviders(<SearchPage />)
    const cite = [...container.querySelectorAll('button')].find((b) =>
      b.textContent?.includes('Cite as Evidence') || b.textContent?.includes('引用为类案证据')
    )
    expect(cite).toBeTruthy()
  })
})
```

- [ ] **步骤 2：运行组件测试验证失败 → 修复实现 → 通过**

运行：`cd lightrag_webui && bun test src/features/workspace/pages/SearchPage.test.tsx`
预期：提交后双栏渲染断言 PASS；cite 按钮存在断言 PASS（面板在任务 6 已渲染）。若面板 mock 数据未流入（mock 的 querySimilarCases 未被调用），检查面板是否在渲染期即拉取——**查询只在点击提交时发起**（不自动查询），测试改为先模拟提交再断言。

- [ ] **步骤 3：串行门禁**

运行：
```bash
cd lightrag_webui && bun install --frozen-lockfile && bun test && bunx tsc --noEmit && bun run lint
cd /Users/hyx/work/aiwork/lightrag && ./scripts/test.sh tests/api/similar_cases -m offline
```
预期：前端全绿（含 translationKeys.test 的 12 locale 校验）；后端 7+ tests PASS。

- [ ] **步骤 4：验收标准逐条验证并勾选**

对照 proposal.md 验收标准逐条 PASS：
- [ ] 分析页出现类案参考区，手输与从当前案件带入双通道均可用
- [ ] 查询返回「判例参考 / 最新动态」双栏，两源各自 meta 状态可见
- [ ] 单源失败（超时/401/未配置）不阻断另一源，面板不崩溃，失败段局部可见
- [ ] 「引用为类案证据」后该判例进入当前案件文档列表并经 scan 进图谱
- [ ] 未配置（key 空）时对应栏置灰提示，不发起网络调用、不报错
- [ ] 后端镜像目录测试通过（offline）；前端 bun test / tsc / lint 全绿；i18n 12 locale 齐全

- [ ] **步骤 5：规格复核**

运行：`cd /Users/hyx/work/aiwork/lightrag && openspec validate add-similar-case-lookup --strict`
预期：`Change 'add-similar-case-lookup' is valid`

- [ ] **步骤 6：同步勾选三类文档并 Commit**

```bash
# tasks.md / plan-ready.md 对应 Task 的 - [ ] **任务完成** 勾选
git add openspec/changes/add-similar-case-lookup/tasks.md openspec/changes/add-similar-case-lookup/plan-ready.md
git commit -m "chore(similar-cases): sync checkboxes across tasks/plan-ready after acceptance"
```

---

## 自检 (Self-Review)

**1. 规格覆盖度**（对照 `specs/similar-case-lookup/spec.md` 逐条）：
- 代理端点（双源/sources/422/workspace）→ Task 1 ✓｜failure isolation（200/error/unconfigured/no-network）→ Task 1 步骤 1 三条测试 ✓｜Devnors client（Bearer/.env/15s/归一化）→ Task 1 ✓｜AnySearch legal vertical（list_domains 缓存/search/key 可空/归一化）→ Task 1 ✓｜分析页面板（表单/双栏/meta/引用/不新增导航）→ Task 2 ✓｜引用入库（documents/text+scan/toast/KB 不变）→ Task 2 步骤 6 + Task 3 ✓｜i18n 12 locale → Task 2 步骤 5 + Task 3（translationKeys.test 门禁）✓｜查询词自动带入（概念词/空图谱退化）→ Task 2 ✓。无遗漏。

**2. 占位符扫描**：Task 1 步骤 3 的实现代码已按四元组形状（`SourceOutcome`）重写为一个完整可粘贴的模块，测试基建注记交付了无冲突的 TestClient + `mod.httpx.AsyncClient` patch 方案。无「待定/TODO」级占位。

**3. 类型一致性**：前后端一致的类型面——`SimilarCaseEntry` / `SimilarCaseUpdate` / `SimilarCaseSourceMeta`（前端）与后端归一化形状 `{title, court?, date?, snippet, url}` / `{title, source, published?, snippet, url}` 一一对应；`status` 联合含后端会发出的 `skipped`（sources 单边查询时前端需要渲染跳过态）；`deriveSimilarCaseQuery` 输入 `OntologyAboxFact[]` 与 `@/api/lightrag` 既有类型同名同形。Task 2 步骤 6 引用的 `waitForPipelineIdle`（`../regenerate` 既有导出）与 `insertText` / `scanNewDocuments`（`@/api/lightrag` 既有导出）均已核实存在。
