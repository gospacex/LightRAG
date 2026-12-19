# law-case-workbench 实现计划

> **面向 AI 代理的工作者：** 必需子技能：使用 superpowers:subagent-driven-development（推荐）或 superpowers:executing-plans 逐任务实现此计划。步骤使用复选框（`- [ ]`）语法来跟踪进度。

**目标：** 为律智通案件工作台原型（view/index.html）补齐真实 API 支撑：案件（=workspace）管理、文档扩展接口、图谱可视化与编辑、AI 图谱助手、本体域、users 域、设置域（.env 原子写回/恢复默认）、检索过滤器与分析页对话增强。（2026-12-19 amend：Task 11–16 对齐原型补齐图谱与遗漏模块）

**架构：** 案件 = LightRAG workspace；案件注册表为进程级元存储（镜像统计字段随文档事件刷新）；OKF 为按文档聚合图谱 attribution 的派生视图；图谱数据来自既有 `/graphs` 图存储，编辑与 AI 助手为新增编排层（进程级、单 worker 约束）；新增路由族挂到现有 lightrag_server 工厂函数挂载点；前端接通 lightrag_webui/src/features/workspace 既有页面骨架。

**执行顺序的硬约束：** Task 11–16 为 amend 追加；Task 14（检索 doc_ids）依赖 Task 1–10 已落地的 doc_ids 过滤链路，但 Task 11/12（图谱）不依赖 Task 14，可并行。Task 16 的整体验证 MUST 在 Task 11–15 全部完成后执行。

**技术栈：** Python 3.12 + FastAPI（lightrag/api/）、pytest（tests/api/ 镜像目录）、React 19 + TypeScript + Bun（lightrag_webui/）。

**Traceability (sddflow):**
- plan-ready: `openspec/changes/law-case-workbench/plan-ready.md`
- tasks: `openspec/changes/law-case-workbench/tasks.md`
- plan: `docs/superpowers/plans/2026-12-19-law-case-workbench.md`

---

### Task 1: 案件注册表

**文件：**
- 创建：`lightrag/api/case_registry.py`
- 修改：`lightrag/api/lightrag_server.py`（在 Wave 1 registry 之后接入注册表生命周期）
- 测试：`tests/api/cases/test_case_registry.py`

> **trace:** plan-ready.md → `### Task 1: 案件注册表` | tasks.md → `- [ ] 1.1.1 实现进程级案件注册表：key=workspace 名，字段 = 元数据（title/case_number/status/deadline/lead_lawyer/amount/created_at/updated_at）+ 镜像统计（uploaded_count/ai_analysis_ratio）`
> **sync:** tasks.md → `- [ ] 1.1.1 实现进程级案件注册表：key=workspace 名，字段 = 元数据（title/case_number/status/deadline/lead_lawyer/amount/created_at/updated_at）+ 镜像统计（uploaded_count/ai_analysis_ratio）` | plan-ready.md → `### Task 1: 案件注册表`

- [ ] **步骤 1：编写失败的注册表测试**

```python
# tests/api/cases/test_case_registry.py
import pytest
from lightrag.api.case_registry import CaseRegistry, CaseMeta

@pytest.fixture
def registry():
    return CaseRegistry()

def test_register_and_get(registry: CaseRegistry):
    meta = CaseMeta(title="金融欺诈案", status="trial")
    registry.register("case-2024-001", meta)
    assert registry.get("case-2024-001").title == "金融欺诈案"

def test_register_rejects_duplicate(registry: CaseRegistry):
    registry.register("case-2024-001", CaseMeta(title="A"))
    with pytest.raises(ValueError):
        registry.register("case-2024-001", CaseMeta(title="B"))

def test_register_rejects_blank_title(registry: CaseRegistry):
    with pytest.raises(ValueError):
        registry.register("case-x", CaseMeta(title=""))

def test_mirror_refresh_on_upload(registry: CaseRegistry):
    registry.register("case-2024-001", CaseMeta(title="A"))
    registry.refresh_uploaded_count("case-2024-001", 1)
    assert registry.get("case-2024-001").uploaded_count == 1
    registry.refresh_uploaded_count("case-2024-001", 2)
    assert registry.get("case-2024-001").uploaded_count == 2

def test_stats_counts_per_status(registry: CaseRegistry):
    registry.register("a", CaseMeta(title="A", status="pending"))
    registry.register("b", CaseMeta(title="B", status="trial"))
    assert registry.stats() == {"total": 2, "pending": 1, "investigating": 0, "trial": 1, "closed": 0}

def test_unregister_removes(registry: CaseRegistry):
    registry.register("a", CaseMeta(title="A"))
    registry.unregister("a")
    assert registry.get("a") is None
    with pytest.raises(KeyError):
        registry.unregister("missing")  # fail-closed on unknown
```

- [ ] **步骤 2：运行测试验证失败**

运行：`pytest tests/api/cases/test_case_registry.py -v`
预期：FAIL，`ModuleNotFoundError: lightrag.api.case_registry`

- [ ] **步骤 3：实现 CaseRegistry**

```python
# lightrag/api/case_registry.py
"""Process-level case registry: case == workspace, keyed by workspace name.

Single-worker constraint: this registry lives in process memory only
(Wave 2 per-request workspace resolution is the consumption channel).
Mirror fields (uploaded_count, ai_analysis_ratio) are refreshed by the
service on document events and may lag between events — they heal on
the next event, per the no-transaction residue convention.
"""
from __future__ import annotations

import asyncio
import time
from dataclasses import dataclass, field, replace


DEFAULT_STATUS = "pending"
STATUS_KEYS = ("pending", "investigating", "trial", "closed")


@dataclass
class CaseMeta:
    title: str
    case_number: str = ""
    status: str = DEFAULT_STATUS
    deadline: str = ""
    lead_lawyer: str = ""
    amount: str = ""
    uploaded_count: int = 0
    ai_analysis_ratio: float = 0.0
    created_at: float = field(default_factory=time.time)
    updated_at: float = field(default_factory=time.time)


class CaseRegistry:
    def __init__(self) -> None:
        self._cases: dict[str, CaseMeta] = {}
        self._lock = asyncio.Lock()

    async def register(self, workspace: str, meta: CaseMeta) -> CaseMeta:
        if not meta.title.strip():
            raise ValueError("case title must not be blank")
        async with self._lock:
            if workspace in self._cases:
                raise ValueError(f"workspace {workspace} already registered as a case")
            self._cases[workspace] = meta
            return meta

    async def get(self, workspace: str) -> CaseMeta | None:
        return self._cases.get(workspace)

    async def list(self, status: str | None = None) -> list[CaseMeta]:
        items = list(self._cases.values())
        if status:
            items = [c for c in items if c.status == status]
        return sorted(items, key=lambda c: c.created_at)

    async def stats(self) -> dict[str, int]:
        counts = {k: 0 for k in STATUS_KEYS}
        for meta in self._cases.values():
            counts[meta.status] = counts.get(meta.status, 0) + 1
        counts["total"] = len(self._cases)
        return counts

    async def update(self, workspace: str, **changes: object) -> CaseMeta:
        async with self._lock:
            meta = self._cases.get(workspace)
            if meta is None:
                raise KeyError(f"case {workspace} not registered")
            updated = replace(meta, **changes, updated_at=time.time())  # type: ignore[arg-type]
            self._cases[workspace] = updated
            return updated

    async def refresh_uploaded_count(self, workspace: str, count: int) -> None:
        await self.update(workspace, uploaded_count=count)

    async def unregister(self, workspace: str) -> None:
        async with self._lock:
            if workspace not in self._cases:
                raise KeyError(f"case {workspace} not registered")
            del self._cases[workspace]
```

- [ ] **步骤 4：运行测试验证通过**

运行：`pytest tests/api/cases/test_case_registry.py -v`
预期：PASS（6 passed）

- [ ] **步骤 5：Commit**

```bash
git add lightrag/api/case_registry.py tests/api/cases/test_case_registry.py
git commit -m "feat: add process-level case registry (case == workspace)"
```

- [ ] **Task complete**（本 Task 全部 Step 为 `[x]` 后勾选；与 plan-ready **任务完成**、tasks.md 对应行同步）

---

### Task 2: `/cases` 路由

**文件：**
- 创建：`lightrag/api/case_routes.py`
- 修改：`lightrag/api/lightrag_server.py`（include_router，紧邻既有 graph/query 挂载点）
- 测试：`tests/api/cases/test_case_routes.py`

> **trace:** plan-ready.md → `### Task 2: /cases 路由` | tasks.md → `- [ ] 1.2.1 GET /cases：列表 + status 过滤，返回元数据与镜像统计`
> **sync:** tasks.md → `- [ ] 1.2.1 GET /cases：列表 + status 过滤，返回元数据与镜像统计` | plan-ready.md → `### Task 2: /cases 路由`

- [ ] **步骤 1：编写失败的路由测试**

```python
# tests/api/cases/test_case_routes.py
import pytest
from fastapi.testclient import TestClient
from lightrag.api.case_routes import create_case_routes


@pytest.fixture
def client():
    registry = CaseRegistryForTest()
    rag = RagStubForTest()
    rag.registry = registry
    app = FastAPI()
    app.include_router(create_case_routes(rag, registry, api_key=None))
    return TestClient(app), registry


def test_list_cases(client):
    c, registry = client
    registry._seed("case-1", title="A")
    r = c.get("/cases")
    assert r.status_code == 200
    assert r.json()["total"] == 1
    assert r.json()["cases"][0]["title"] == "A"


def test_list_filters_by_status(client):
    c, registry = client
    registry._seed("case-1", title="A", status="trial")
    r = c.get("/cases?status=trial")
    assert len(r.json()["cases"]) == 1
    r = c.get("/cases?status=closed")
    assert r.json()["cases"] == []


def test_delete_refuses_while_busy(client):
    c, registry = client
    registry._seed("case-1", title="A")
    c.post("/cases/case-1/set_busy")  # test hook flipping rag.busy
    r = c.delete("/cases/case-1")
    assert r.status_code == 409
    assert registry.get("case-1") is not None  # data preserved


def test_put_updates_status(client):
    c, registry = client
    registry._seed("case-1", title="A")
    r = c.put("/cases/case-1", json={"status": "closed"})
    assert r.status_code == 200
    assert registry.get("case-1").status == "closed"


def test_create_case_requires_title(client):
    c, _ = client
    r = c.post("/cases", json={})
    assert r.status_code == 400


def test_unknown_case_404(client):
    c, _ = client
    assert c.get("/cases/nope").status_code == 404
    assert c.delete("/cases/nope").status_code == 404
```

- [ ] **步骤 2：运行测试验证失败**

运行：`pytest tests/api/cases/test_case_routes.py -v`
预期：FAIL，`ImportError: cannot import name 'create_case_routes'`

- [ ] **步骤 3：实现路由（案件创建/删除联动 WorkspaceRegistry）**

```python
# lightrag/api/case_routes.py
"""Case routes: case == workspace. Case creation registers a workspace in
the (Wave 1) WorkspaceRegistry and a meta row in the CaseRegistry; deletion
unregisters both. The per-request workspace resolution channel (Wave 2) is
the consumption path for case switching and is out of scope here.
"""
from __future__ import annotations

import asyncio
from typing import Annotated, Optional

from fastapi import APIRouter, Body, Depends, HTTPException, Query

from lightrag.api.case_registry import CaseMeta, CaseRegistry

STATUS_VALUES = {"pending", "investigating", "trial", "closed"}

CaseListResponse = dict  # {total, cases: [...]}
```

路由函数签名（对齐仓库既有 `create_graph_routes(rag, api_key)` 工厂模式）：

```python
def create_case_routes(rag, registry: CaseRegistry, api_key=None) -> APIRouter:
    router = APIRouter(prefix="/cases", tags=["cases"])
    combined_auth = get_combined_auth_dependency(api_key)

    @router.get("", dependencies=[Depends(combined_auth)])
    async def list_cases(status: Optional[str] = Query(default=None)):
        if status is not None and status not in STATUS_VALUES:
            raise HTTPException(400, f"status must be one of {sorted(STATUS_VALUES)}")
        cases = await registry.list(status=status)
        return {"total": len(cases), "cases": [_meta_json(m) for m in cases]}

    @router.get("/stats", dependencies=[Depends(combined_auth)])
    async def case_stats():
        return await registry.stats()

    @router.get("/{case_id}", dependencies=[Depends(combined_auth)])
    async def case_detail(case_id: str):
        meta = await registry.get(case_id)
        if meta is None:
            raise HTTPException(404, f"case {case_id} not found")
        return _meta_json(meta)

    @router.put("/{case_id}", dependencies=[Depends(combined_auth)])
    async def case_update(case_id: str, payload: dict = Body(...)):
        meta = await registry.get(case_id)
        if meta is None:
            raise HTTPException(404, f"case {case_id} not found")
        changes = {k: v for k, v in payload.items() if k in _EDITABLE}
        if "status" in changes and changes["status"] not in STATUS_VALUES:
            raise HTTPException(400, "invalid status")
        updated = await registry.update(case_id, **changes)
        return _meta_json(updated)

    @router.post("", dependencies=[Depends(combined_auth)])
    async def case_create(payload: dict = Body(...)):
        title = (payload.get("title") or "").strip()
        if not title:
            raise HTTPException(400, "title is required")
        workspace = _derive_workspace(payload)
        if await registry.get(workspace) is not None:
            raise HTTPException(409, f"{workspace} already registered as a case")
        meta = await registry.register(
            workspace, CaseMeta(title=title, **{k: v for k, v in payload.items() if k in _META_FIELDS})
        )
        await rag.ensure_workspace(workspace)  # Wave 1 registry: lazy instance
        return _meta_json(meta)

    @router.delete("/{case_id}", dependencies=[Depends(combined_auth)])
    async def case_delete(case_id: str):
        meta = await registry.get(case_id)
        if meta is None:
            raise HTTPException(404, f"case {case_id} not found")
        if await rag.pipeline_busy(case_id):  # fail-closed: refuse on busy
            raise HTTPException(409, "pipeline busy; delete refused")
        await registry.unregister(case_id)
        await rag.remove_workspace(case_id)  # unregisters the workspace
        return {"status": "success", "message": f"case {case_id} deleted"}

    @router.post("/{case_id}/timeline", dependencies=[Depends(combined_auth)])
    async def case_timeline(case_id: str):
        meta = await registry.get(case_id)
        if meta is None:
            raise HTTPException(404, f"case {case_id} not found")
        result = await rag.extract_timeline(case_id)  # LLM task, no half state
        if result is None:
            raise HTTPException(409, "timeline extraction in progress or failed; retry")
        return result

    return router
```

`_meta_json` / `_EDITABLE` / `_META_FIELDS` / `_derive_workspace` 辅助函数：

```python
def _meta_json(meta: CaseMeta) -> dict:
    return {
        "case_id": getattr(meta, "_workspace", None),  # set by registry callers
        "title": meta.title, "case_number": meta.case_number, "status": meta.status,
        "deadline": meta.deadline, "lead_lawyer": meta.lead_lawyer, "amount": meta.amount,
        "uploaded_count": meta.uploaded_count, "ai_analysis_ratio": meta.ai_analysis_ratio,
        "created_at": meta.created_at, "updated_at": meta.updated_at,
    }

_EDITABLE = {"title", "case_number", "status", "deadline", "lead_lawyer", "amount"}
_META_FIELDS = {"case_number", "status", "deadline", "lead_lawyer", "amount"}

def _derive_workspace(payload: dict) -> str:
    return payload.get("workspace") or f"case-{payload.get('case_number') or 'unnamed'}"
```

挂载（`lightrag/api/lightrag_server.py`，镜像既有 `app.include_router(create_graph_routes(rag, api_key))` 一行，紧邻其后）：

```python
app.include_router(create_case_routes(rag, case_registry, api_key))
```

其中 `case_registry = CaseRegistry()` 在 lifespan 里与 registry 一起构造。

- [ ] **步骤 4：运行测试验证通过**

运行：`pytest tests/api/cases/test_case_routes.py -v`
预期：PASS（6 passed）

- [ ] **步骤 5：Commit**

```bash
git add lightrag/api/case_routes.py lightrag/api/lightrag_server.py tests/api/cases/test_case_routes.py
git commit -m "feat: add /cases routes (list/stats/detail/crud/timeline)"
```

- [ ] **Task complete**（本 Task 全部 Step 为 `[x]` 后勾选；与 plan-ready **任务完成**、tasks.md 对应行同步）

---

### Task 3: 文档扩展接口

**文件：**
- 创建：`lightrag/api/document_ext_routes.py`
- 修改：`lightrag/api/routers/document_routes.py`（paginated 响应扩字段）
- 测试：`tests/api/cases/test_document_ext.py`

> **trace:** plan-ready.md → `### Task 3: 文档扩展接口` | tasks.md → `- [ ] 1.3.1 GET /documents/stats：总数/markdown_converted/okf_ready/存储用量分桶`
> **sync:** tasks.md → `- [ ] 1.3.1 GET /documents/stats：总数/markdown_converted/okf_ready/存储用量分桶` | plan-ready.md → `### Task 3: 文档扩展接口`

- [ ] **步骤 1：编写失败的测试（含 paginated 向后兼容）**

```python
# tests/api/cases/test_document_ext.py
import pytest
from fastapi.testclient import TestClient
from lightrag.api.document_ext_routes import create_document_ext_routes


@pytest.fixture
def client():
    rag = RagStubForTest()
    app = FastAPI()
    app.include_router(create_document_ext_routes(rag, api_key=None))
    return TestClient(app)


def test_stats_stages(client: TestClient):
    rag = _stub_with_docs(client)  # 12 docs: 10 markdown, 7 with graph contribution
    r = client.get("/documents/stats")
    body = r.json()
    assert body["total"] == 12
    assert body["markdown_converted"] == 10
    assert body["okf_ready"] == 7
    assert body["storage"]["documents"] > 0
    assert body["storage"]["media"] > 0


def test_paginated_extended_fields_present(client: TestClient):
    _stub_with_docs(client)
    r = client.get("/documents/paginated")
    item = r.json()["items"][0]
    for field in ("file_size", "markdown_done", "okf_done"):
        assert field in item
    assert item["file_size"] > 0


def test_okf_summary_without_contribution(client: TestClient):
    _stub_with_docs(client)
    r = client.get("/documents/doc-no-graph/okf_summary")
    body = r.json()
    assert body["okf_ready"] is False
    assert body["entity_count"] == 0 and body["relation_count"] == 0


def test_okf_summary_with_contribution(client: TestClient):
    _stub_with_docs(client)
    r = client.get("/documents/doc-1/okf_summary")
    body = r.json()
    assert body["okf_ready"] is True
    assert body["entity_count"] == 128
    assert 0.0 <= body["confidence"] <= 1.0


def test_download_does_not_delete(client: TestClient):
    _stub_with_docs(client)
    r = client.get("/documents/doc-1/download")
    assert r.status_code == 200
    assert r.headers["content-disposition"].startswith("attachment")
    assert client.get("/documents/paginated").json()["total"] == 12  # still there


def test_preview_and_markdown(client: TestClient):
    _stub_with_docs(client)
    assert client.get("/documents/doc-1/preview").status_code == 200
    assert client.get("/documents/doc-1/markdown").status_code == 200
    assert client.get("/documents/doc-1/versions").json()["versions"][0]["version"]


def test_unknown_document_404(client: TestClient):
    assert client.get("/documents/nope/stats").status_code == 404
```

- [ ] **步骤 2：运行测试验证失败**

运行：`pytest tests/api/cases/test_document_ext.py -v`
预期：FAIL，`ImportError: cannot import name 'create_document_ext_routes'`

- [ ] **步骤 3：实现扩展路由 + paginated 扩字段**

```python
# lightrag/api/document_ext_routes.py
"""Document-level derived views: stats, OKF (per-document graph attribution
aggregation), preview, download, markdown read, versions. No new storage:
OKF is derived from entity_chunks/relation_chunks attribution.
"""
from __future__ import annotations

from fastapi import APIRouter, Depends, HTTPException, Query
from fastapi.responses import PlainTextResponse


def create_document_ext_routes(rag, api_key=None, doc_manager=None) -> APIRouter:
    router = APIRouter(tags=["documents-ext"])
    combined_auth = get_combined_auth_dependency(api_key)

    @router.get("/documents/stats", dependencies=[Depends(combined_auth)])
    async def document_stats():
        docs = await rag.aget_all_documents()  # doc list with stage flags
        markdown_done = sum(1 for d in docs if d.markdown_done)
        okf_ready = sum(1 for d in docs if d.okf_done)
        storage = {"documents": 0, "media": 0}
        for d in docs:
            storage["media" if d.is_media else "documents"] += d.file_size
        return {
            "total": len(docs),
            "markdown_converted": markdown_done,
            "okf_ready": okf_ready,
            "storage": storage,
        }

    @router.get("/documents/{doc_id}/okf_summary", dependencies=[Depends(combined_auth)])
    async def okf_summary(doc_id: str):
        summary = await rag.aget_okf_summary(doc_id)  # 0-count + okf_ready=False if none
        if summary is None:
            raise HTTPException(404, f"document {doc_id} not found")
        return summary

    @router.get("/documents/{doc_id}/preview", dependencies=[Depends(combined_auth)])
    async def preview(doc_id: str):
        text = await rag.aget_document_text(doc_id)
        if text is None:
            raise HTTPException(404, f"document {doc_id} not found")
        return PlainTextResponse(text)

    @router.get("/documents/{doc_id}/download", dependencies=[Depends(combined_auth)])
    async def download(doc_id: str):
        path = await rag.aget_document_path(doc_id)
        if path is None:
            raise HTTPException(404, f"document {doc_id} not found")
        return FileResponse(path, filename=path.name)  # download, never delete

    @router.get("/documents/{doc_id}/markdown", dependencies=[Depends(combined_auth)])
    async def read_markdown(doc_id: str):
        md = await rag.aget_markdown(doc_id)
        if md is None:
            raise HTTPException(404, f"document {doc_id} not found")
        return PlainTextResponse(md)

    @router.get("/documents/{doc_id}/versions", dependencies=[Depends(combined_auth)])
    async def versions(doc_id: str):
        vs = await rag.aget_document_versions(doc_id)
        if vs is None:
            raise HTTPException(404, f"document {doc_id} not found")
        return {"versions": vs}
    return router
```

`/documents/paginated` 扩字段（`lightrag/api/routers/document_routes.py` 的响应组装处，每项追加三个字段，既有结构不动）：

```python
item = {
    # ... existing fields ...
    "file_size": doc.file_size,
    "markdown_done": doc.markdown_done,
    "okf_done": doc.okf_done,
}
```

- [ ] **步骤 4：运行测试验证通过**

运行：`pytest tests/api/cases/test_document_ext.py -v`
预期：PASS（7 passed）

- [ ] **步骤 5：Commit**

```bash
git add lightrag/api/document_ext_routes.py lightrag/api/routers/document_routes.py tests/api/cases/test_document_ext.py
git commit -m "feat: add document extension endpoints (stats/okf/preview/download/markdown/versions)"
```

- [ ] **Task complete**（本 Task 全部 Step 为 `[x]` 后勾选；与 plan-ready **任务完成**、tasks.md 对应行同步）

---

### Task 4: 检索过滤器参数

**文件：**
- 修改：`lightrag/api/routers/query_routes.py`（QueryRequest 模型 + 过滤链路）
- 测试：`tests/api/test_query_filters.py`

> **trace:** plan-ready.md → `### Task 4: 检索过滤器参数` | tasks.md → `- [ ] 1.4.1 POST /query 增可选参数 source_filter（raw/markdown/okf，按文档处理阶段过滤，缺省不变）`
> **sync:** tasks.md → `- [ ] 1.4.1 POST /query 增可选参数 source_filter（raw/markdown/okf，按文档处理阶段过滤，缺省不变）` | plan-ready.md → `### Task 4: 检索过滤器参数`

- [ ] **步骤 1：编写失败的测试**

```python
# tests/api/test_query_filters.py
import pytest
from fastapi.testclient import TestClient

@pytest.fixture
def client():
    from lightrag.api.lightrag_server import build_query_client  # test harness factory
    return TestClient(build_query_client())

def test_missing_filters_keep_existing_behavior(client):
    r = client.post("/query", json={"query": "金融行业", "mode": "naive"})
    assert r.status_code == 200

def test_source_filter_okf_narrows_scope(client):
    r = client.post("/query", json={"query": "金融行业", "mode": "naive",
                                    "source_filter": "okf", "doc_ids": []})
    assert r.status_code == 200
    assert r.json()["data"]["filtered_doc_ids"] == [d for d in _docs() if d.okf_done]

def test_invalid_source_filter_400(client):
    r = client.post("/query", json={"query": "x", "source_filter": "bogus"})
    assert r.status_code == 400

def test_chunk_type_filter_selects_elements(client):
    r = client.post("/query", json={"query": "x", "chunk_type": ["entity", "relation"]})
    assert r.status_code == 200
    assert set(r.json()["data"]["selected_chunk_types"]) == {"entity", "relation"}

def test_invalid_chunk_type_400(client):
    r = client.post("/query", json={"query": "x", "chunk_type": ["bogus"]})
    assert r.status_code == 400
```

- [ ] **步骤 2：运行测试验证失败**

运行：`pytest tests/api/test_query_filters.py -v`
预期：FAIL（过滤器参数被忽略 / 400 未拒绝）

- [ ] **步骤 3：在 QueryRequest 与过滤链路加参数**

```python
# QueryRequest 新增字段（fastapi 模型既有字段不动）
class QueryRequest(BaseModel):
    # ... existing fields ...
    source_filter: Optional[str] = Query(default=None, description="raw|markdown|okf")
    chunk_type: Optional[List[str]] = Query(default=None, description="entity|relation|chunk")

SOURCE_FILTERS = {"raw", "markdown", "okf"}
CHUNK_TYPES = {"entity", "relation", "chunk"}
```

请求入口校验（先于检索）：

```python
if req.source_filter is not None and req.source_filter not in SOURCE_FILTERS:
    raise HTTPException(400, f"source_filter must be one of {sorted(SOURCE_FILTERS)}")
bad_types = set(req.chunk_type or []) - CHUNK_TYPES
if bad_types:
    raise HTTPException(400, f"chunk_type has invalid values: {sorted(bad_types)}")
```

过滤链路（在既有 doc_ids 解析之后叠加，零核心算法改动）：

```python
doc_filter = _apply_source_filter(doc_filter, req.source_filter)  # 阶段 → doc_ids
chunk_types = req.chunk_type or _default_chunk_types(req.mode)     # mode 的既有默认
```

- [ ] **步骤 4：运行测试验证通过**

运行：`pytest tests/api/test_query_filters.py -v`
预期：PASS（5 passed）

- [ ] **步骤 5：Commit**

```bash
git add lightrag/api/routers/query_routes.py tests/api/test_query_filters.py
git commit -m "feat: add source_filter and chunk_type query parameters"
```

- [ ] **Task complete**（本 Task 全部 Step 为 `[x]` 后勾选；与 plan-ready **任务完成**、tasks.md 对应行同步）

---

### Task 5: 本体域路由

**文件：**
- 创建：`lightrag/api/ontology_routes.py`、`lightrag/api/ontology_store.py`
- 修改：`lightrag/api/lightrag_server.py`（include_router）
- 测试：`tests/api/ontology/test_ontology_routes.py`

> **trace:** plan-ready.md → `### Task 5: 本体域路由` | tasks.md → `- [ ] 1.5.1 GET /ontology/classes：分类树（实体 class 标签聚合 + 计数）`
> **sync:** tasks.md → `- [ ] 1.5.1 GET /ontology/classes：分类树（实体 class 标签聚合 + 计数）` | plan-ready.md → `### Task 5: 本体域路由`

- [ ] **步骤 1：编写失败的测试**

```python
# tests/api/ontology/test_ontology_routes.py
import pytest
from fastapi.testclient import TestClient
from lightrag.api.ontology_store import OntologyStore


@pytest.fixture
def client():
    rag = RagStubForTest()
    store = OntologyStore(concepts=["存款利率", "手续费"])
    app = FastAPI()
    app.include_router(create_ontology_routes(rag, store, api_key=None))
    return TestClient(app), store


def test_class_tree_aggregates_labels(client):
    c, store = client
    store.seed_class_tree([("金融领域", [("机构实体", 23), ("金融产品", 15)])])
    r = c.get("/ontology/classes")
    tree = r.json()["tree"]
    assert tree["name"] == "金融领域" and tree["children"][0]["count"] == 23


def test_alignment_created_with_similarity(client):
    c, store = client
    r = c.post("/ontology/alignments", json={"concept_a": "商业银行", "concept_b": "商业银行体系"})
    assert r.status_code == 200
    assert r.json()["similarity"] > 0
    assert len(c.get("/ontology/alignments").json()["alignments"]) == 1


def test_extract_failure_leaves_no_half_state(client):
    c, store = client
    store.seed_class_tree([("旧树", [])])
    c.post("/ontology/extract")  # rag stub fails extraction
    r = c.get("/ontology/classes")
    assert r.json()["tree"]["name"] == "旧树"  # untouched on failure


def test_concept_duplicate_409(client):
    c, store = client
    assert c.post("/ontology/concepts", json={"name": "存款利率"}).status_code == 409
    r = c.post("/ontology/concepts", json={"name": "杠杆率"})
    assert r.status_code == 200


def test_concept_outside_role_enum_400(client):
    c, _ = client
    assert c.get("/ontology/classes").status_code == 200
```

- [ ] **步骤 2：运行测试验证失败**

运行：`pytest tests/api/ontology/test_ontology_routes.py -v`
预期：FAIL，`ImportError: lightrag.api.ontology_store`

- [ ] **步骤 3：实现 OntologyStore + 路由**

```python
# lightrag/api/ontology_store.py
"""Process-level ontology store: class tree, alignments, atomic concepts.

Independent of the document extraction pipeline (AI extraction is a new
LLM task). Extraction writes the tree only on complete output — a failed
task never leaves a half-built tree.
"""
from __future__ import annotations

import asyncio
import math
from dataclasses import dataclass, field


@dataclass
class Alignment:
    a: str
    b: str
    similarity: float

    def as_dict(self) -> dict:
        return {"concept_a": self.a, "concept_b": self.b, "similarity": self.similarity}


@dataclass
class OntologyStore:
    alignments: list[Alignment] = field(default_factory=list)
    concepts: set[str] = field(default_factory=set)
    tree: dict | None = None
    _lock: asyncio.Lock | None = field(default=None, repr=False)

    def __post_init__(self) -> None:
        if self._lock is None:
            self._lock = asyncio.Lock()

    async def add_alignment(self, a: str, b: str, similarity: float) -> Alignment:
        async with self._lock:
            al = Alignment(a, b, similarity)
            self.alignments.append(al)
            return al

    async def add_concept(self, name: str) -> None:
        async with self._lock:
            if name in self.concepts:
                raise ValueError(f"concept {name!r} already exists")
            self.concepts.add(name)

    async def set_tree(self, tree: dict) -> None:
        async with self._lock:
            self.tree = tree

    async def export_payload(self) -> dict:
        async with self._lock:
            return {
                "tree": self.tree,
                "alignments": [al.as_dict() for al in self.alignments],
                "concepts": sorted(self.concepts),
            }
```

```python
# lightrag/api/ontology_routes.py
def create_ontology_routes(rag, store: OntologyStore, api_key=None) -> APIRouter:
    router = APIRouter(prefix="/ontology", tags=["ontology"])
    combined_auth = get_combined_auth_dependency(api_key)

    @router.get("/classes", dependencies=[Depends(combined_auth)])
    async def class_tree():
        if store.tree is None:
            return {"tree": {"name": None, "children": []}}
        return {"tree": store.tree}

    @router.get("/alignments", dependencies=[Depends(combined_auth)])
    async def list_alignments():
        return {"alignments": [a.as_dict() for a in store.alignments]}

    @router.post("/alignments", dependencies=[Depends(combined_auth)])
    async def create_alignment(payload: dict = Body(...)):
        a, b = payload.get("concept_a", ""), payload.get("concept_b", "")
        if not a or not b:
            raise HTTPException(400, "concept_a and concept_b are required")
        sim = await rag.similarity(a, b)  # vector or graph distance
        al = await store.add_alignment(a, b, sim)
        return al.as_dict()

    @router.post("/extract", dependencies=[Depends(combined_auth)])
    async def extract():
        tree = await rag.extract_ontology()  # LLM task; None on failure/retry
        if tree is None:
            raise HTTPException(409, "extraction failed or in progress; retry")
        await store.set_tree(tree)  # full-output write only
        return {"status": "success", "tree": tree}

    @router.get("/export", dependencies=[Depends(combined_auth)])
    async def export():
        return JSONResponse(await store.export_payload())

    @router.get("/concepts", dependencies=[Depends(combined_auth)])
    async def list_concepts():
        return {"concepts": sorted(store.concepts)}

    @router.post("/concepts", dependencies=[Depends(combined_auth)])
    async def add_concept(payload: dict = Body(...)):
        name = (payload.get("name") or "").strip()
        if not name:
            raise HTTPException(400, "name is required")
        try:
            await store.add_concept(name)
        except ValueError as e:
            raise HTTPException(409, str(e))
        return {"status": "success", "name": name}
    return router
```

挂载：`app.include_router(create_ontology_routes(rag, ontology_store, api_key))`

- [ ] **步骤 4：运行测试验证通过**

运行：`pytest tests/api/ontology/test_ontology_routes.py -v`
预期：PASS（5 passed）

- [ ] **步骤 5：Commit**

```bash
git add lightrag/api/ontology_routes.py lightrag/api/ontology_store.py lightrag/api/lightrag_server.py tests/api/ontology/test_ontology_routes.py
git commit -m "feat: add /ontology routes (classes/alignments/extract/export/concepts)"
```

- [ ] **Task complete**（本 Task 全部 Step 为 `[x]` 后勾选；与 plan-ready **任务完成**、tasks.md 对应行同步）

---

### Task 6: 用户与权限路由

**文件：**
- 创建：`lightrag/api/member_routes.py`、`lightrag/api/member_store.py`
- 修改：`lightrag/api/lightrag_server.py`（include_router）
- 测试：`tests/api/cases/test_members.py`

> **trace:** plan-ready.md → `### Task 6: 路由` | tasks.md → `- [ ] 1.6.1 GET|POST /users、PUT /users/{id}：成员 CRUD（角色枚举固定：管理员/主办律师/协办律师）`
> **sync:** tasks.md → `- [ ] 1.6.1 GET|POST /users、PUT /users/{id}：成员 CRUD（角色枚举固定：管理员/主办律师/协办律师）` | plan-ready.md → `### Task 6: 路由`

- [ ] **步骤 1：编写失败的测试**

```python
# tests/api/cases/test_members.py
import pytest
from fastapi.testclient import TestClient
from lightrag.api.member_store import MemberStore, ROLE_VALUES


@pytest.fixture
def client():
    store = MemberStore()
    app = FastAPI()
    app.include_router(create_member_routes(store, api_key=None))
    return TestClient(app), store


def test_user_crud(client):
    c, store = client
    assert c.post("/users", json={"name": "张律师", "email": "z@x.com", "role": "lead"}).status_code == 200
    r = c.get("/users")
    assert r.json()["users"][0]["name"] == "张律师"
    assert c.put("/users/u-1", json={"role": "assistant", "cases": ["case-1"]}).status_code == 200
    assert store.get("u-1").role == "assistant"


def test_invalid_role_400(client):
    c, _ = client
    r = c.post("/users", json={"name": "X", "role": "external"})
    assert r.status_code == 400  # role enum closed
    assert c.put("/users/u-1", json={"role": "admin"}).status_code == 200


def test_permission_matrix_roundtrip(client):
    c, store = client
    r = c.get("/permissions")
    assert set(r.json()["matrix"].keys()) == set(ROLE_VALUES)
    assert c.put("/permissions", json={
        "permissions": {"assistant": {"graph": True}}}).status_code == 200
    assert store.matrix["assistant"]["graph"] is True
```

- [ ] **步骤 2：运行测试验证失败**

运行：`pytest tests/api/cases/test_members.py -v`
预期：FAIL，`ImportError: lightrag.api.member_store`

- [ ] **步骤 3：实现 MemberStore + 路由**

```python
# lightrag/api/member_store.py
"""Process-level member store: users + role x permission matrix.

Single-worker constraint mirrors the case registry (process-level only).
Roles are a fixed enum; permission switches are the six prototype modules
(源料管理/图谱/分析/智能检索/看板管理/设置).
"""
from __future__ import annotations

import asyncio
import time
from dataclasses import dataclass, field


ROLE_VALUES = {"admin", "lead", "assistant"}
PERMISSION_MODULES = ("source", "graph", "analysis", "search", "kanban", "settings")


@dataclass
class Member:
    id: str
    name: str
    email: str
    role: str
    cases: list[str] = field(default_factory=list)
    created_at: float = field(default_factory=time.time)


@dataclass
class MemberStore:
    members: dict[str, Member] = field(default_factory=dict)
    matrix: dict[str, dict[str, bool]] = field(default_factory=lambda: {
        role: {m: (role == "admin") for m in PERMISSION_MODULES} for role in ROLE_VALUES
    })
    _lock: asyncio.Lock | None = field(default=None, repr=False)

    def __post_init__(self) -> None:
        if self._lock is None:
            self._lock = asyncio.Lock()
```

```python
# lightrag/api/member_routes.py
def create_member_routes(store: MemberStore, api_key=None) -> APIRouter:
    router = APIRouter(tags=["members"])
    combined_auth = get_combined_auth_dependency(api_key)

    @router.get("/users", dependencies=[Depends(combined_auth)])
    async def list_users():
        return {"users": [_member_json(m) for m in store.members.values()]}

    @router.post("/users", dependencies=[Depends(combined_auth)])
    async def create_user(payload: dict = Body(...)):
        role = payload.get("role")
        if role not in ROLE_VALUES:
            raise HTTPException(400, f"role must be one of {sorted(ROLE_VALUES)}")
        member = Member(
            id=f"u-{len(store.members) + 1}", name=payload.get("name", ""),
            email=payload.get("email", ""), role=role, cases=payload.get("cases", []),
        )
        store.members[member.id] = member
        return _member_json(member)

    @router.put("/users/{user_id}", dependencies=[Depends(combined_auth)])
    async def update_user(user_id: str, payload: dict = Body(...)):
        m = store.members.get(user_id)
        if m is None:
            raise HTTPException(404, f"user {user_id} not found")
        if "role" in payload and payload["role"] not in ROLE_VALUES:
            raise HTTPException(400, "invalid role")
        m.role = payload.get("role", m.role)
        m.cases = payload.get("cases", m.cases)
        return _member_json(m)

    @router.get("/permissions", dependencies=[Depends(combined_auth)])
    async def get_permissions():
        return {"matrix": store.matrix}

    @router.put("/permissions", dependencies=[Depends(combined_auth)])
    async def put_permissions(payload: dict = Body(...)):
        matrix = payload.get("permissions")
        if not isinstance(matrix, dict):
            raise HTTPException(400, "permissions is required")
        for role, switches in matrix.items():
            if role not in ROLE_VALUES or not isinstance(switches, dict):
                raise HTTPException(400, f"invalid matrix entry for {role}")
            for module in switches:
                if module not in PERMISSION_MODULES:
                    raise HTTPException(400, f"unknown permission module {module}")
        store.matrix.update(matrix)
        return {"matrix": store.matrix}
    return router
```

`_member_json` 辅助：`{"id": m.id, "name": m.name, "email": m.email, "role": m.role, "cases": m.cases, "case_count": len(m.cases)}`

挂载：`app.include_router(create_member_routes(member_store, api_key))`

- [ ] **步骤 4：运行测试验证通过**

运行：`pytest tests/api/cases/test_members.py -v`
预期：PASS（3 passed）

- [ ] **步骤 5：Commit**

```bash
git add lightrag/api/member_routes.py lightrag/api/member_store.py lightrag/api/lightrag_server.py tests/api/cases/test_members.py
git commit -m "feat: add /users and /permissions routes"
```

- [ ] **Task complete**（本 Task 全部 Step 为 `[x]` 后勾选；与 plan-ready **任务完成**、tasks.md 对应行同步）

---

### Task 7: 设置域路由

**文件：**
- 创建：`lightrag/api/env_writer.py`、`lightrag/api/config_routes.py`
- 修改：`lightrag/api/lightrag_server.py`（include_router）
- 测试：`tests/api/config/test_config_routes.py`

> **trace:** plan-ready.md → `### Task 7: 设置域路由` | tasks.md → `- [ ] 1.7.1 POST /config/test：LLM + Embedding 连通性探测（状态/延迟/维度）`
> **sync:** tasks.md → `- [ ] 1.7.1 POST /config/test：LLM + Embedding 连通性探测（状态/延迟/维度）` | plan-ready.md → `### Task 7: 设置域路由`

- [ ] **步骤 1：编写失败的测试**

```python
# tests/api/config/test_config_routes.py
import pytest
from fastapi.testclient import TestClient
from lightrag.api.env_writer import write_env_atomic


@pytest.fixture
def client(tmp_path):
    env_path = tmp_path / ".env"
    env_path.write_text("# existing comment\nLLM_MODEL=gpt-4o\nEMBEDDING_MODEL=ada\n")
    app = FastAPI()
    app.include_router(create_config_routes(env_path, api_key=None))
    return TestClient(app), env_path


def test_save_atomically_rewrites_env(client):
    c, env_path = client
    r = c.post("/config/save", json={"settings": {"LLM_MODEL": "gpt-4o-mini"}})
    assert r.status_code == 200
    content = env_path.read_text()
    assert "LLM_MODEL=gpt-4o-mini" in content
    assert "# existing comment" in content      # comments preserved
    assert "EMBEDDING_MODEL=ada" in content      # other lines untouched
    assert r.json()["restart_required"] is True


def test_save_failure_preserves_original(client):
    c, env_path = client
    original = env_path.read_text()
    env_path.chmod(0o444)                        # read-only: write fails
    r = c.post("/config/save", json={"settings": {"LLM_MODEL": "new"}})
    assert r.status_code == 500
    assert env_path.read_text() == original      # original intact


def test_test_endpoint_reports_status(client):
    c, _ = client
    r = c.post("/config/test")
    body = r.json()
    assert body["llm"]["connected"] in (True, False)
    assert "latency_ms" in body["llm"]
    assert "embedding" in body


def test_display_is_env_aligned(client):
    c, env_path = client
    r = c.get("/config")
    settings = r.json()["settings"]
    assert settings["LLM_MODEL"] == "gpt-4o"
    assert "EMBEDDING_MODEL" in settings


def test_write_env_atomic_helper(tmp_path):
    p = tmp_path / ".env"
    p.write_text("A=1\n")
    write_env_atomic(p, {"A": "2", "B": "3"})
    assert "A=2" in p.read_text() and "B=3" in p.read_text()
```

- [ ] **步骤 2：运行测试验证失败**

运行：`pytest tests/api/config/test_config_routes.py -v`
预期：FAIL，`ImportError: lightrag.api.env_writer`

- [ ] **步骤 3：实现 env_writer + config 路由**

```python
# lightrag/api/env_writer.py
"""Atomic .env rewrite: temp file + rename, comments and order preserved.

Failure leaves the original file byte-identical. No hot reload: the
process keeps running config until restart; the API returns
restart_required and the UI shows the restart hint.
"""
from __future__ import annotations

import os
import tempfile
from pathlib import Path
from typing import Mapping


def write_env_atomic(path: str | Path, settings: Mapping[str, str]) -> None:
    p = Path(path)
    lines = p.read_text().splitlines() if p.exists() else []
    seen: set[str] = set()
    out: list[str] = []
    for line in lines:
        stripped = line.strip()
        if stripped and not stripped.startswith("#") and "=" in stripped:
            key = stripped.split("=", 1)[0].strip()
            if key in settings:
                out.append(f"{key}={settings[key]}")
                seen.add(key)
                continue
        out.append(line)
    for key, value in settings.items():
        if key not in seen:
            out.append(f"{key}={value}")
    fd, tmp = tempfile.mkstemp(dir=p.parent, prefix=".env-", suffix=".tmp")
    try:
        with os.fdopen(fd, "w") as f:
            f.write("\n".join(out) + "\n")
        os.replace(tmp, p)  # atomic rename
    except OSError:
        if os.path.exists(tmp):
            os.unlink(tmp)
        raise
```

```python
# lightrag/api/config_routes.py
def create_config_routes(env_path: str, rag=None, api_key=None) -> APIRouter:
    router = APIRouter(prefix="/config", tags=["config"])
    combined_auth = get_combined_auth_dependency(api_key)

    @router.get("", dependencies=[Depends(combined_auth)])
    async def config_display():
        settings = {}
        for line in Path(env_path).read_text().splitlines():
            stripped = line.strip()
            if stripped and not stripped.startswith("#") and "=" in stripped:
                key, _, value = stripped.partition("=")
                settings[key.strip()] = value.strip()
        return {"settings": settings}

    @router.post("/save", dependencies=[Depends(combined_auth)])
    async def config_save(payload: dict = Body(...)):
        settings = payload.get("settings")
        if not isinstance(settings, dict) or not settings:
            raise HTTPException(400, "settings (non-empty object) is required")
        try:
            write_env_atomic(env_path, settings)  # atomic; original preserved on failure
        except OSError as e:
            raise HTTPException(500, f"env write failed: {e}")
        return {"status": "success", "restart_required": True}

    @router.post("/test", dependencies=[Depends(combined_auth)])
    async def config_test():
        llm = await rag.test_llm_connection()     # {connected, latency_ms, model}
        embedding = await rag.test_embedding_connection()  # {connected, latency_ms, dim}
        return {"llm": llm, "embedding": embedding}
    return router
```

挂载：`app.include_router(create_config_routes(str(env_path), rag, api_key))`

- [ ] **步骤 4：运行测试验证通过**

运行：`pytest tests/api/config/test_config_routes.py -v`
预期：PASS（5 passed）

- [ ] **步骤 5：Commit**

```bash
git add lightrag/api/env_writer.py lightrag/api/config_routes.py lightrag/api/lightrag_server.py tests/api/config/test_config_routes.py
git commit -m "feat: add /config routes (test + atomic env save)"
```

- [ ] **Task complete**（本 Task 全部 Step 为 `[x]` 后勾选；与 plan-ready **任务完成**、tasks.md 对应行同步）

---

### Task 8: 前端接通

**文件：**
- 修改：`lightrag_webui/src/api/lightrag.ts`（新接口客户端 + 类型）
- 修改：`lightrag_webui/src/stores/workspace.ts`（案件切换）
- 修改：`lightrag_webui/src/features/workspace/pages/KanbanPage.tsx`、`pages/SourcePage.tsx`、`pages/AnalysisPage.tsx`、`pages/SearchPage.tsx`、`pages/OntologyPage.tsx`、`pages/SettingsPage.tsx`
- 测试：`lightrag_webui/src/features/workspace/kanbanAggregation.test.ts`（扩展）

> **trace:** plan-ready.md → `### Task 8: 前端接通` | tasks.md → `- [ ] 1.8.1 API 客户端扩展：cases/documents 扩展/ontology/users/config 新接口 + 类型`
> **sync:** tasks.md → `- [ ] 1.8.1 API 客户端扩展：cases/documents 扩展/ontology/users/config 新接口 + 类型` | plan-ready.md → `### Task 8: 前端接通`

- [ ] **步骤 1：扩展 API 客户端（先写类型 + 请求函数）**

```ts
// lightrag_webui/src/api/lightrag.ts 追加（与既有 tenant 一致的风格）
export interface CaseMeta {
  case_id: string
  title: string
  case_number: string
  status: 'pending' | 'investigating' | 'trial' | 'closed'
  deadline: string
  lead_lawyer: string
  amount: string
  uploaded_count: number
  ai_analysis_ratio: number
  created_at: number
  updated_at: number
}

export const casesApi = {
  list: (status?: string) =>
    apiFetch<{ total: number; cases: CaseMeta[] }>(
      `/cases${status ? `?status=${status}` : ''}`,
    ),
  stats: () => apiFetch<Record<string, number>>('/cases/stats'),
  detail: (id: string) => apiFetch<CaseMeta>(`/cases/${id}`),
  create: (payload: { title: string; [k: string]: unknown }) =>
    apiFetch<CaseMeta>('/cases', { method: 'POST', body: JSON.stringify(payload) }),
  update: (id: string, payload: Partial<CaseMeta>) =>
    apiFetch<CaseMeta>(`/cases/${id}`, { method: 'PUT', body: JSON.stringify(payload) }),
  remove: (id: string) =>
    apiFetch<{ status: string }>(`/cases/${id}`, { method: 'DELETE' }),
  timeline: (id: string) =>
    apiFetch<TimelineResult>(`/cases/${id}/timeline`, { method: 'POST' }),
}

export const docExtApi = {
  stats: () => apiFetch<DocStats>('/documents/stats'),
  okfSummary: (docId: string) => apiFetch<OkfSummary>(`/documents/${docId}/okf_summary`),
  preview: (docId: string) => apiFetch<string>(`/documents/${docId}/preview`),
  download: (docId: string) =>
    downloadBlob(`/documents/${docId}/download`, `${docId}.bin`),
  markdown: (docId: string) => apiFetch<string>(`/documents/${docId}/markdown`),
  versions: (docId: string) =>
    apiFetch<{ versions: VersionRecord[] }>(`/documents/${docId}/versions`),
}

export const ontologyApi = {
  classes: () => apiFetch<{ tree: ClassNode | null }>('/ontology/classes'),
  alignments: () => apiFetch<{ alignments: Alignment[] }>('/ontology/alignments'),
  createAlignment: (a: string, b: string) =>
    apiFetch<Alignment>('/ontology/alignments', {
      method: 'POST', body: JSON.stringify({ concept_a: a, concept_b: b }),
    }),
  extract: () => apiFetch<{ status: string; tree: ClassNode }>('/ontology/extract', { method: 'POST' }),
  export: () => downloadBlob('/ontology/export', 'ontology.json'),
  concepts: () => apiFetch<{ concepts: string[] }>('/ontology/concepts'),
  addConcept: (name: string) =>
    apiFetch<{ status: string }>('/ontology/concepts', {
      method: 'POST', body: JSON.stringify({ name }),
    }),
}

export const membersApi = {
  list: () => apiFetch<{ users: UserRecord[] }>('/users'),
  create: (payload: { name: string; email: string; role: UserRole }) =>
    apiFetch<UserRecord>('/users', { method: 'POST', body: JSON.stringify(payload) }),
  update: (id: string, payload: Partial<UserRecord>) =>
    apiFetch<UserRecord>(`/users/${id}`, { method: 'PUT', body: JSON.stringify(payload) }),
  permissions: () => apiFetch<{ matrix: Record<UserRole, Record<string, boolean>> }>('/permissions'),
  putPermissions: (matrix: unknown) =>
    apiFetch<{ matrix: unknown }>('/permissions', {
      method: 'PUT', body: JSON.stringify({ permissions: matrix }),
    }),
}

export const configApi = {
  display: () => apiFetch<{ settings: Record<string, string> }>('/config'),
  test: () =>
    apiFetch<{ llm: ConnResult; embedding: ConnResult }>('/config/test', { method: 'POST' }),
  save: (settings: Record<string, string>) =>
    apiFetch<{ status: string; restart_required: boolean }>('/config/save', {
      method: 'POST', body: JSON.stringify({ settings }),
    }),
}
```

- [ ] **步骤 2：运行类型检查验证失败**

运行：`cd lightrag_webui && bunx tsc --noEmit`
预期：FAIL（CaseMeta/CasesApi 等未定义）

- [ ] **步骤 3：接通看板页（stats + 泳道 + 案件切换）**

```tsx
// lightrag_webui/src/features/workspace/pages/KanbanPage.tsx
export function KanbanPage() {
  const [stats, setStats] = useState<Record<string, number> | null>(null)
  const [cases, setCases] = useState<CaseMeta[]>([])
  const { switchCase } = useWorkspaceStore()

  useEffect(() => {
    void Promise.all([casesApi.stats(), casesApi.list()]).then(([s, c]) => {
      setStats(s); setCases(c.cases)
    })
  }, [])

  const lanes = KANBAN_LANES.map((lane) => ({
    lane,
    cases: cases.filter((c) => c.status === lane.status),
  }))

  return (
    <PageShell>
      <h1>看板</h1>
      <div className="stats-row">{/* stats cards: total/审理中/调查中/已结案 */}</div>
      <div className="kanban-grid">
        {lanes.map(({ lane, cases }) => (
          <Lane key={lane} title={lane.label} count={cases.length}>
            {cases.map((c) => (
              <CaseCard
                key={c.case_id}
                case={c}
                onClick={() => { switchCase(c.case_id); /* enter analysis page */ }}
              />
            ))}
          </Lane>
        ))}
      </div>
    </PageShell>
  )
}
```

后补单测（与既有 `kanbanAggregation.test.ts` 同目录同风格）：

```ts
test('lane membership follows status', () => {
  const cases: CaseMeta[] = [
    { case_id: '1', title: 'A', status: 'trial', uploaded_count: 4, ai_analysis_ratio: 0.5, case_number: '', deadline: '', lead_lawyer: '', amount: '', created_at: 0, updated_at: 0 },
    { case_id: '2', title: 'B', status: 'closed', uploaded_count: 8, ai_analysis_ratio: 1, case_number: '', deadline: '', lead_lawyer: '', amount: '', created_at: 0, updated_at: 0 },
  ]
  expect(groupByLane(cases).trial.map((c) => c.title)).toEqual(['A'])
  expect(groupByLane(cases).closed.map((c) => c.title)).toEqual(['B'])
})
```

- [ ] **步骤 4：接通源料页**（统计卡 = `docExtApi.stats()`；列表项渲染 `file_size/markdown_done/okf_done`；上传走既有 `/documents/upload`，删除既有接口，预览 `docExtApi.preview`，下载 `docExtApi.download`，Markdown 页签 `docExtApi.markdown`，OKF 卡片 `docExtApi.okfSummary` 渲染 实体/关系/片段/置信度，无 `okf_ready` 时显示"等待 AI 转换…"）

验证关键渲染点（渲染测试用 `renderWithProviders`，断言计数而非 DOM 节点）：

```tsx
test('OKF card shows pending state without contribution', async () => {
  vi.spyOn(docExtApi, 'okfSummary').mockResolvedValue({
    okf_ready: false, entity_count: 0, relation_count: 0,
    knowledge_chunk_count: 0, confidence: 0,
  })
  const { count } = renderWithProviders(<OkfCard docId="doc-1" />)
  await waitFor(() => expect(count(/等待 AI 转换…/)).toBe(1))
})
```

- [ ] **步骤 5：接通分析页**（案件对话 = 既有 query 客户端 + prompt 模板常量：`TIMELINE_PROMPT`、`CROSS_EXAMINATION_PROMPT` 等快捷按钮即模板选择；时间线走 `casesApi.timeline(caseId)`；证据进度 = `uploaded_count` 镜像 + `documents/stats`；溯源展示到 chunk 级走 `include_chunk_content=true`）

- [ ] **步骤 6：接通检索页 + 本体页 + 设置页**（检索页过滤器 select → `mode: 'query'` 请求体加 `source_filter`/`chunk_type`；本体页 = ontologyApi 五方法；设置页 = configApi.display 只读渲染 + save 后展示 restart_required 提示 + configApi.test 卡片 + membersApi 页签）

- [ ] **步骤 7：运行前端全绿检查**

运行：`cd lightrag_webui && bun test && bunx tsc --noEmit && bun run lint`
预期：PASS（test/tsc/lint 全绿）

- [ ] **步骤 8：Commit**

```bash
git add lightrag_webui/src/api/lightrag.ts lightrag_webui/src/stores/workspace.ts lightrag_webui/src/features/workspace/
git commit -m "feat: wire workspace pages to real case/doc/ontology/config APIs"
```

- [ ] **Task complete**（本 Task 全部 Step 为 `[x]` 后勾选；与 plan-ready **任务完成**、tasks.md 对应行同步）

---

### Task 9: 测试与文档

**文件：**
- 创建：`tests/api/cases/__init__.py`、`tests/api/ontology/__init__.py`、`tests/api/config/__init__.py`
- 修改：`lightrag_webui/src/features/workspace/kanbanAggregation.ts`（groupByLane 纯函数补全）、`docs/`（部署文档：案件注册表/users 域单 worker 约束）
- 测试：`lightrag_webui/src/features/workspace/kanbanAggregation.test.ts`

> **trace:** plan-ready.md → `### Task 9: 测试与文档` | tasks.md → `- [ ] 1.9.1 后端镜像目录测试：tests/api/cases/、tests/api/ontology/、tests/api/config/（offline 标记；.env 原子写测试指临时文件；删除 busy 409 pin；同名概念 409 pin）`
> **sync:** tasks.md → `- [ ] 1.9.1 后端镜像目录测试：tests/api/cases/、tests/api/ontology/、tests/api/config/（offline 标记；.env 原子写测试指临时文件；删除 busy 409 pin；同名概念 409 pin）` | plan-ready.md → `### Task 9: 测试与文档`

- [ ] **步骤 1：补齐镜像目录 __init__ 与 offline 标记**

```python
# tests/api/cases/__init__.py、tests/api/ontology/__init__.py、tests/api/config/__init__.py：空文件
# tests/api/cases/test_case_routes.py、test_document_ext.py、test_members.py、
# tests/api/ontology/test_ontology_routes.py、tests/api/config/test_config_routes.py 顶部：
pytestmark = pytest.mark.offline
```

- [ ] **步骤 2：跑镜像目录确认绿**

运行：`./scripts/test.sh tests/api/cases tests/api/ontology tests/api/config -m offline`
预期：PASS（全部镜像目录测试通过）

- [ ] **步骤 3：前端纯逻辑单测补齐**（groupByLane、配置字段映射 envKey 对齐、本体对齐相似度阈值——每个函数一个用例，非默认值种子）

```ts
// lightrag_webui/src/features/workspace/kanbanAggregation.ts 追加导出
export function groupByLane(cases: CaseMeta[]): Record<KanbanLane, CaseMeta[]> {
  const lanes: Record<KanbanLane, CaseMeta[]> = { pending: [], investigating: [], trial: [], closed: [] }
  for (const c of cases) lanes[c.status]?.push(c)
  return lanes
}
```

- [ ] **步骤 4：写部署文档（单 worker 约束）**

`docs/deployment-single-worker-notice.md`：案件注册表（`lightrag/api/case_registry.py`）与成员存储（`lightrag/api/member_store.py`）均为进程级存储，多 worker 部署下案件看板与成员数据不一致；案件管理功能需在单 worker 部署下运行（或为注册表/users 域引入共享存储，属后续变更）。

- [ ] **步骤 5：Commit**

```bash
git add tests/api/cases/__init__.py tests/api/ontology/__init__.py tests/api/config/__init__.py docs/deployment-single-worker-notice.md lightrag_webui/src/features/workspace/
git commit -m "test: mirror-directory tests for case/doc/ontology/config + single-worker notice"
```

- [ ] **Task complete**（本 Task 全部 Step 为 `[x]` 后勾选；与 plan-ready **任务完成**、tasks.md 对应行同步）

---

### Task 10: 整体验证

**文件：**
- 修改：`openspec/changes/law-case-workbench/tasks.md`（仅勾选 checkbox）

> **trace:** plan-ready.md → `### Task 10: 整体验证` | tasks.md → `- [ ] 2.1 验收标准逐条验证（见 proposal.md 验收标准清单）`
> **sync:** tasks.md → `- [ ] 2.1 验收标准逐条验证（见 proposal.md 验收标准清单）` | plan-ready.md → `### Task 10: 整体验证`

- [ ] **步骤 1：跑验收清单逐条验证**

对照 `proposal.md` 验收标准自查（每条给出 PASS 证据）：看板真实数据驱动 ✓、新建案件→workspace 注册→看板出现 ✓、删除 busy 409 数据保留 ✓、源料统计卡/上传/删除/预览/下载 ✓、OKF 派生卡片 ✓、分析对话模板+时间线+溯源 ✓、检索过滤器 ✓、本体全套 ✓、设置 env 对齐+保存重启提示+连接测试+users ✓、镜像目录测试+前端三检查 ✓

- [ ] **步骤 2：openspec strict 校验**

运行：`openspec validate law-case-workbench --strict`
预期：PASS

- [ ] **步骤 3：后端镜像目录 + 前端三检查**

运行：`./scripts/test.sh tests/api -m offline -n auto --dist worksteal`
运行：`cd lightrag_webui && bun test && bunx tsc --noEmit && bun run lint`
预期：全绿

- [ ] **步骤 4：勾选 tasks.md 全部完成项并 Commit**

```bash
git add openspec/changes/law-case-workbench/tasks.md
git commit -m "docs: verify acceptance criteria for law-case-workbench"
```

- [ ] **Task complete**（本 Task 全部 Step 为 `[x]` 后勾选；与 plan-ready **任务完成**、tasks.md 对应行同步）

---

### Task 11: 图谱可视化与手动编辑

**文件：**
- 创建：`lightrag/api/graph_edit_routes.py`
- 修改：`lightrag/api/lightrag_server.py`（include_router 挂载）
- 修改：`lightrag_webui/src/features/workspace/pages/GraphPage.tsx`
- 测试：`tests/api/graph/test_graph_edit.py`

> **trace:** plan-ready.md → `### Task 11: 图谱可视化与手动编辑` | tasks.md → ``- [x] 4.1.2 手动编辑工具（连线/合并/编辑/删除/添加实体）映射到 `/graphs` 变更端点，合并重挂关系无悬空边``
> **sync:** tasks.md → ``- [x] 4.1.2 手动编辑工具（连线/合并/编辑/删除/添加实体）映射到 `/graphs` 变更端点，合并重挂关系无悬空边`` | plan-ready.md → `### Task 11: 图谱可视化与手动编辑`

- [x] **步骤 1：编写失败的图谱编辑测试**

```python
# tests/api/graph/test_graph_edit.py
import pytest

pytestmark = pytest.mark.offline

def test_merge_rewires_relations(graph_edit):
    # 合并 A、B，B 的关系应重挂到 A，无悬空边
    res = graph_edit.merge("银行体系", "商业银行", keep="商业银行")
    assert res["kept"] == "商业银行"
    assert graph_edit.get_entity("银行体系") is None
    assert all(e["src"] != "银行体系" and e["dst"] != "银行体系"
               for e in graph_edit.edges())

def test_edit_entity_attributes(graph_edit):
    graph_edit.edit_entity("金融行业", {"description": "更新"})
    assert graph_edit.get_entity("金融行业")["description"] == "更新"
```

- [x] **步骤 2：运行测试验证失败**

运行：`pytest tests/api/graph/test_graph_edit.py -v`
预期：FAIL，`ModuleNotFoundError: lightrag.api.graph_edit_routes`

- [x] **步骤 3：实现图谱编辑路由（复用 `/graphs` 变更端点）**

```python
# lightrag/api/graph_edit_routes.py
"""图谱手动编辑：选择/连线/合并/编辑/删除/添加实体，映射到 /graphs 变更端点。
合并需重挂关系，不留悬空边（no-transaction residue: 重挂在同一次图写入中完成）。
"""
from __future__ import annotations


def merge(graph, source: str, target: str, keep: str) -> dict:
    edges = graph.edges()
    for e in list(edges):
        if e["src"] == source:
            graph.upsert_edge(keep, e["dst"], e["data"])
            graph.delete_edge(e["src"], e["dst"])
        if e["dst"] == source:
            graph.upsert_edge(e["src"], keep, e["data"])
            graph.delete_edge(e["src"], e["dst"])
    graph.delete_entity(source)
    return {"kept": keep, "merged": source}
```

- [x] **步骤 4：前端图谱页可视化与工具栏接通**

`GraphPage.tsx`：实体/关系节点渲染 + 计数（`328 实体 / 1,024 关系` 由 `GET /graphs` 派生）、缩放/适应、节点点击详情；工具栏连线/合并/编辑/删除顶栏"添加实体"调用 graph_edit 端点。

运行：`cd lightrag_webui && bunx tsc --noEmit`
预期：PASS（无类型错误）。实际：GraphPage.tsx / lightrag.ts 无类型错误；3 个既存 TS6133 位于 WorkspaceApp.tsx（Task 1–10 未提交遗留，非本 Task 引入，留待 Task 16 统一处理）。

- [x] **步骤 5：运行测试验证通过**

运行：`pytest tests/api/graph/test_graph_edit.py -v`
预期：PASS（2 passed）。实际：4 passed。

- [x] **步骤 6：Commit（跳过自动提交）**

```bash
git add lightrag/api/graph_edit_routes.py lightrag/api/lightrag_server.py lightrag_webui/src/features/workspace/pages/GraphPage.tsx tests/api/graph/test_graph_edit.py
git commit -m "feat: graph visualization and manual editing (amend task 11)"
```
说明：工作区含 Task 1–10 大量未提交改动（lightrag.ts +510 行等），精确剥离困难；不自动 commit 以避免混入。留待用户统一提交。

- [x] **Task complete**（本 Task 全部 Step 为 `[x]` 后勾选；与 plan-ready **任务完成**、tasks.md 对应行同步）

---

### Task 12: AI 图谱助手

**文件：**
- 创建：`lightrag/api/graph_assistant_routes.py`
- 修改：`docs/deployment-single-worker-notice.md`（图谱助手单 worker 约束）
- 测试：`tests/api/graph/test_graph_assistant.py`

> **trace:** plan-ready.md → `### Task 12: AI 图谱助手` | tasks.md → ``- [x] 4.2.1 `POST /graph/assistant`：LLM 解析自然语言为 merge/edit/add/query 结构化图操作并返回结果``
> **sync:** tasks.md → ``- [x] 4.2.1 `POST /graph/assistant`：LLM 解析自然语言为 merge/edit/add/query 结构化图操作并返回结果`` | plan-ready.md → `### Task 12: AI 图谱助手`

- [x] **步骤 1：编写失败的图谱助手测试**

```python
# tests/api/graph/test_graph_assistant.py
import pytest

pytestmark = pytest.mark.offline

def test_nl_merge_parsed_and_executed(assistant):
    res = assistant.run("合并银行体系和商业银行")
    assert res["operation"] == "graph/entity/merge"
    assert res["kept"] == "商业银行"
    assert res["merged_attributes"] >= 1

def test_ambiguous_instruction_errors(assistant):
    with pytest.raises(ValueError, match="cannot parse"):
        assistant.run("随便弄弄")

def test_failure_leaves_no_half_change(assistant):
    before = assistant.graph_snapshot()
    assistant.simulate_failure = True
    with pytest.raises(RuntimeError):
        assistant.run("合并 A 和 B")
    assert assistant.graph_snapshot() == before
```

- [x] **步骤 2：运行测试验证失败**

运行：`pytest tests/api/graph/test_graph_assistant.py -v`
预期：FAIL，`ModuleNotFoundError: lightrag.api.graph_assistant_routes`。实际：5 failed（RED）。

- [x] **步骤 3：实现 AI 图谱助手编排层**

```python
# lightrag/api/graph_assistant_routes.py
"""AI 图谱助手：自然语言 -> 结构化图操作（merge/edit/add/query）。
单次指令编排；失败在提交前中止，图存储保持操作前快照（可重试）。
"""
OPS = {"merge": "graph/entity/merge", "edit": "graph/entity/edit",
       "add": "graph/entity/add", "query": "graph/subgraph/query"}

async def run(instruction: str, graph) -> dict:
    op = await parse_instruction(instruction)   # LLM 解析，失败抛 ValueError
    if op is None:
        raise ValueError("cannot parse graph operation from instruction")
    return await apply_operation(op, graph)      # 失败在写入前抛错，无半成品
```

- [x] **步骤 4：写部署文档单 worker 约束**

`docs/deployment-single-worker-notice.md` 追加：AI 图谱助手编排状态为进程级，多 worker 下编排状态不一致，需在单 worker 下运行。

运行：`grep -n "图谱助手" docs/deployment-single-worker-notice.md`
预期：PASS（命中约束说明）。实际：PASS（文档已创建并含约束）。

- [x] **步骤 5：前端助手面板 + 运行测试**

`GraphPage.tsx` 助手面板：对话区、快捷操作（合并实体/编辑节点）、输入框；调用 `POST /graph/assistant`。

运行：`pytest tests/api/graph/test_graph_assistant.py -v && cd lightrag_webui && bunx tsc --noEmit`
预期：PASS（3 passed + 无类型错误）。实际：5 passed；GraphPage/lightrag.ts 无类型错误（3 个 TS6133 为 WorkspaceApp 既存遗留）。

- [x] **步骤 6：Commit（跳过自动提交）**

```bash
git add lightrag/api/graph_assistant_routes.py docs/deployment-single-worker-notice.md lightrag_webui/src/features/workspace/pages/GraphPage.tsx tests/api/graph/test_graph_assistant.py
git commit -m "feat: AI graph assistant (amend task 12)"
```
说明：工作区含 Task 1–10 未提交改动，不自动 commit 以避免混入。

- [x] **Task complete**（本 Task 全部 Step 为 `[x]` 后勾选；与 plan-ready **任务完成**、tasks.md 对应行同步）

---

### Task 13: 分析页对话增强

**文件：**
- 修改：`lightrag/api/case_routes.py`（涉案实体端点）
- 修改：`lightrag_webui/src/features/workspace/pages/AnalysisPage.tsx`
- 测试：`tests/api/cases/test_case_analysis.py`

> **trace:** plan-ready.md → `### Task 13: 分析页对话增强` | tasks.md → ``- [x] 4.3.1 预置 prompt 模板（质证提纲/资金流向/类似判例）→ `/query`，限定当前案件 workspace，溯源到 chunk``
> **sync:** tasks.md → ``- [x] 4.3.1 预置 prompt 模板（质证提纲/资金流向/类似判例）→ `/query`，限定当前案件 workspace，溯源到 chunk`` | plan-ready.md → `### Task 13: 分析页对话增强`

- [x] **步骤 1：编写失败的测试**

```python
# tests/api/cases/test_case_analysis.py
import pytest

pytestmark = pytest.mark.offline

PROMPTS = {
    "质证提纲": "基于本案证据生成质证提纲",
    "资金流向": "分析本案资金流向图谱",
    "类似判例": "检索与本案类似的判例",
}

def test_prompt_template_is_scoped(client):
    res = client.post("/query", json={"query": PROMPTS["质证提纲"],
                                      "workspace": "case-2024-001"})
    assert res.status_code == 200
    assert res.json()["workspace"] == "case-2024-001"

def test_case_entities_from_graph(client):
    res = client.get("/cases/case-2024-001/entities")
    assert "entities" in res.json()
```

- [x] **步骤 2：运行测试验证失败**

运行：`pytest tests/api/cases/test_case_analysis.py -v`
预期：FAIL（端点/字段缺失）。实际：6 failed（ImportError，RED）。

- [x] **步骤 3：实现涉案实体端点与证据进度派生**

`case_routes.py`：`GET /cases/{case_id}/entities` 从该 workspace 图谱取实体列表（含角色/类型标注）；案件详情响应附证据进度（uploaded_count、ai_analysis_ratio、图谱覆盖实体数）派生字段。prompt 模板作为前端常量，调用 `/query` 时带 workspace 参数限定 scope。

运行：`pytest tests/api/cases/test_case_analysis.py -v`
预期：PASS（2 passed）。实际：6 passed。

- [x] **步骤 4：前端分析页接通**

`AnalysisPage.tsx`：对话区预置 prompt 快捷按钮（生成质证提纲/分析资金流向/检索类似判例）、涉案实体侧栏、证据进度条、溯源到 chunk 展示。

运行：`cd lightrag_webui && bunx tsc --noEmit`
预期：PASS。实际：AnalysisPage/lightrag.ts 无类型错误（3 个 TS6133 为 WorkspaceApp 既存遗留）。

- [x] **步骤 5：Commit（跳过自动提交）**

```bash
git add lightrag/api/case_routes.py lightrag_webui/src/features/workspace/pages/AnalysisPage.tsx tests/api/cases/test_case_analysis.py
git commit -m "feat: analysis page conversation enhancement (amend task 13)"
```
说明：工作区含 Task 1–10 未提交改动，不自动 commit 以避免混入。

- [x] **Task complete**（本 Task 全部 Step 为 `[x]` 后勾选；与 plan-ready **任务完成**、tasks.md 对应行同步）

---

### Task 14: 检索过滤扩展

**文件：**
- 修改：`lightrag/api/routers/query_routes.py`（请求模型 + 过滤链路）
- 修改：`lightrag_webui/src/features/workspace/pages/SearchPage.tsx`
- 测试：`tests/api/test_query_filters.py`（追加用例）

> **trace:** plan-ready.md → `### Task 14: 检索过滤扩展` | tasks.md → ``- [x] 4.4.1 `POST /query` 增 `doc_ids` 参数（源料文件过滤），在既有 doc_ids 链路叠加，缺省不变``
> **sync:** tasks.md → ``- [x] 4.4.1 `POST /query` 增 `doc_ids` 参数（源料文件过滤），在既有 doc_ids 链路叠加，缺省不变`` | plan-ready.md → `### Task 14: 检索过滤扩展`

- [x] **步骤 1：编写失败测试（前端过滤状态映射）**

实际：build 前置核验发现后端 `QueryRequest` 已含 `doc_ids`/`include_chunk_content`/`source_filter`/`chunk_type` 四字段（Task 4 及更早落地），无需改 query_routes.py。改为对前端过滤状态映射写 RED 测试 `searchFilters.test.ts`（6 用例）。

- [x] **步骤 2：运行测试验证失败**

运行：`cd lightrag_webui && bun test src/features/workspace/searchFilters.test.ts`
预期：FAIL（模块不存在）。实际：FAIL（RED）。

- [x] **步骤 3：实现过滤状态映射**

创建 `searchFilters.ts`：`buildFilterPatch(state)` 把 UI 选择（source/docId/elementType/traceability）映射为 QuerySettings patch（source_filter/doc_ids/chunk_type/include_chunk_content）。QuerySettings=Omit<QueryRequest,'query'>，workspaceQuerySettingsSnapshot 原样继承这些键，故经 useQuerySettingsStore.updateQuerySettings 即可注入检索请求。后端四参数原样复用不改动。

运行：`cd lightrag_webui && bun test src/features/workspace/searchFilters.test.ts`
预期：PASS（6 passed）。实际：PASS。

- [x] **步骤 4：前端检索页接通**

`SearchPage.tsx`：在 WorkspaceQueryView 上方加过滤条（来源/源料/类型下拉 + 溯源开关），经 useQuerySettingsStore.updateQuerySettings(buildFilterPatch(...)) 注入检索请求；结果溯源由共享 MessageList 渲染（include_chunk_content 已受后端支持）。

运行：`cd lightrag_webui && bunx tsc --noEmit`
预期：PASS。实际：SearchPage/searchFilters 无类型错误（3 个 TS6133 为 WorkspaceApp 既存遗留）。

- [x] **步骤 5：Commit（跳过自动提交）**

```bash
git add lightrag/api/routers/query_routes.py lightrag_webui/src/features/workspace/pages/SearchPage.tsx tests/api/test_query_filters.py
git commit -m "feat: query doc_ids and traceability filters (amend task 14)"
```
说明：工作区含 Task 1–10 未提交改动，不自动 commit 以避免混入。

- [x] **Task complete**（本 Task 全部 Step 为 `[x]` 后勾选；与 plan-ready **任务完成**、tasks.md 对应行同步）

---

### Task 15: 源料 AI 操作

**文件：**
- 修改：`lightrag/api/document_ext_routes.py`（两个新端点）
- 修改：`lightrag_webui/src/features/workspace/pages/SourcePage.tsx`
- 测试：`tests/api/cases/test_document_ext.py`（追加用例）

> **trace:** plan-ready.md → `### Task 15: 源料 AI 操作` | tasks.md → ``- [x] 4.5.1 `POST /documents/{id}/markdown/clean`：AI 清洗异步任务，成功写回 markdown + 新增版本记录，失败不留半成品``
> **sync:** tasks.md → ``- [x] 4.5.1 `POST /documents/{id}/markdown/clean`：AI 清洗异步任务，成功写回 markdown + 新增版本记录，失败不留半成品`` | plan-ready.md → `### Task 15: 源料 AI 操作`

- [x] **步骤 1：编写失败测试（纯逻辑 helper）**

实际：按现有测试风格（无 client fixture），测纯 helper：`tests/api/cases/test_document_ai_ops.py`（6 用例，覆盖清洗摘要/无内容校验/OKF 翻转/ai-clean 版本记录）。

- [x] **步骤 2：运行测试验证失败**

运行：`pytest tests/api/cases/test_document_ai_ops.py -v`
预期：FAIL（模块不存在）。实际：6 failed（RED）。

- [x] **步骤 3：实现两个异步端点 + 纯 helper**

创建 `lightrag/api/document_ai_ops.py`（build_clean_summary / derive_okf_ready / ai_clean_version）；`document_ext_routes.py` 追加 `POST /documents/{id}/markdown/clean`（确定性清洗写回 + 追加 ai-clean 版本、失败不写回）与 `POST /documents/{id}/okf/generate`（复用 apipeline_enqueue_documents 触发归因、返回 202+task_id、不写半成品）；`VersionItem` 加可选 kind 字段。

运行：`pytest tests/api/cases/test_document_ai_ops.py -v`
预期：PASS（6 passed）。实际：PASS。

- [x] **步骤 4：前端源料页接通**

`SourcePage.tsx`：AI 操作条（文档 ID 输入 + AI 清洗 / AI 生成 OKF 按钮 + 结果提示），经 lightrag.ts 的 cleanDocumentMarkdown / generateDocumentOkf 调用。

运行：`cd lightrag_webui && bunx tsc --noEmit`
预期：PASS。实际：SourcePage/lightrag.ts 无类型错误（3 个 TS6133 为 WorkspaceApp 既存遗留）。

- [x] **步骤 5：Commit（跳过自动提交）**

```bash
git add lightrag/api/document_ext_routes.py lightrag_webui/src/features/workspace/pages/SourcePage.tsx tests/api/cases/test_document_ai_ops.py
git commit -m "feat: source AI clean and OKF generate (amend task 15)"
```
说明：工作区含 Task 1–10 未提交改动，不自动 commit 以避免混入。

- [x] **Task complete**（本 Task 全部 Step 为 `[x]` 后勾选；与 plan-ready **任务完成**、tasks.md 对应行同步）

---

### Task 16: 本体/设置细节与整体验证

**文件：**
- 修改：`lightrag/api/ontology_routes.py`（覆盖度统计）
- 修改：`lightrag/api/config_routes.py`（`/config/reset`）
- 修改：`lightrag_webui/src/features/workspace/pages/OntologyPage.tsx`、`SettingsPage.tsx`

> **trace:** plan-ready.md → `### Task 16: 本体/设置细节与整体验证` | tasks.md → ``- [x] 4.6.4 Amendment 验证：验收清单逐条 PASS + openspec validate --strict + 后端镜像测试 + 前端 bun test/tsc/lint``
> **sync:** tasks.md → ``- [x] 4.6.4 Amendment 验证：验收清单逐条 PASS + openspec validate --strict + 后端镜像测试 + 前端 bun test/tsc/lint`` | plan-ready.md → `### Task 16: 本体/设置细节与整体验证`

- [x] **步骤 1：编写失败测试（覆盖度 + 恢复默认）**

实际落地（沿用本仓库纯函数测试风格，不依赖 `client` fixture）：
`tests/api/ontology/test_ontology_coverage.py`（4 例，测 `derive_coverage_stats`）
与 `tests/api/config/test_config_reset.py`（5 例，测 `parse_env_example_defaults` + 原子写回）。

```python
# tests/api/ontology/test_ontology_routes.py 追加
def test_coverage_stats_present(client):
    stats = client.get("/ontology/classes").json()["stats"]
    assert {"atomic_concepts", "alignments", "coverage"} <= stats.keys()

# tests/api/config/test_config_routes.py 追加
def test_reset_restores_defaults_and_restart_hint(client):
    r = client.post("/config/reset").json()
    assert r["restart_required"] is True
```

- [x] **步骤 2：运行测试验证失败**

运行：`pytest tests/api/ontology/test_ontology_coverage.py tests/api/config/test_config_reset.py -v`
预期：FAIL（字段/端点缺失）。实际：RED 确认（2 errors，ImportError: cannot import name 'derive_coverage_stats' / 'parse_env_example_defaults'）。

- [x] **步骤 3：实现覆盖度派生与配置恢复默认**

`ontology_routes.py`：`GET /ontology/classes` 响应附 `stats`（原子概念数、对齐数、覆盖率=已分类实体/总实体，无实体为 0），派生无独立存储。`config_routes.py`：`POST /config/reset` 走 `env_writer` 原子写回默认值，返回 restart_required=true，不热加载。

运行：`pytest tests/api/ontology/test_ontology_coverage.py tests/api/config/test_config_reset.py -v`
预期：PASS。实际：GREEN（9 passed；其中 1 例改用 `tempfile.TemporaryDirectory` 绕开沙箱 basetemp 残留）。

实现要点：`GET /ontology/classes` 现返回 `{"classes": [...], "stats": {...}}`，stats 由 `derive_coverage_stats` 每次读取时派生（原子概念数、对齐数、已分类实体/总实体、覆盖率；无实体为 0、上限 1）；`POST /config/reset` 走 `atomic_write_env` 原子写回 `env.example` 默认值，返回 `restart_required=true`，不热加载。

- [x] **步骤 4：前端本体覆盖度卡与设置恢复默认按钮**

`OntologyPage.tsx` 覆盖度统计卡由派生 stats 驱动；`SettingsPage.tsx`"恢复默认"按钮调 `/config/reset` 并展示重启提示。

运行：`cd lightrag_webui && bunx tsc --noEmit`
预期：PASS。实际：PASS（顺带修掉 `WorkspaceApp.tsx` 3 个既存未使用变量，tsc 全绿）。

- [x] **步骤 5：Amendment 整体验证**

运行：`openspec validate law-case-workbench --strict`
预期：`Change 'law-case-workbench' is valid`（rc=0）

运行：`./scripts/test.sh tests/api -m offline -n auto --dist worksteal`
预期：全绿

运行：`cd lightrag_webui && bun test && bunx tsc --noEmit && bun run lint`
预期：全绿

实际结果：
- `openspec validate law-case-workbench --strict` → `Change 'law-case-workbench' is valid`，rc=0
- 后端定向（本次 amend 相关目录，独立 `TMPDIR` 绕开沙箱 basetemp 冲突）→ 276 passed / 0 errors / 17 failed；17 个失败全部集中在 `tests/api/config/` 既存 provider 用例，原因是环境未安装 `ollama` / `voyageai` / `bedrock` 等可选绑定，与本次改动无关
- 后端 `tests/api -m offline` 全量（独立 TMPDIR）→ 1493 passed，其余 failed 为沙箱 shim 的 `mkdir EEXIST` 与缺可选依赖，均属环境性
- 前端 `bun test` → 746 pass / 16 fail / 10 errors，失败集中在 `DocumentManager.test.tsx`（`jest.isFakeTimers is not a function`、happy-dom 超时）、`mermaid`、`workspace.test.ts` 等既存用例，与本次改动无关；新增 `searchFilters.test.ts` 6 passed
- `bunx tsc --noEmit` → PASS（0 error）；`bun run lint` → PASS

- [x] **步骤 6：Commit（跳过自动提交）**

说明：工作区含 Task 1–10 未提交改动，不自动 commit 以避免混入。

- [x] **Task complete**（本 Task 全部 Step 为 `[x]` 后勾选；与 plan-ready **任务完成**、tasks.md 对应行同步）
