# lightrag/api/analysis_routes.py
"""Claude-orchestrated analysis conversation endpoint.

``POST /analysis/query`` accepts the SAME body as ``POST /query`` (so the
existing chat composer, serializer, history and provenance lane keep working
unchanged), but instead of always running one retrieval it:

1. asks the local ``claude`` CLI for a plan (see :mod:`analysis_claude`) —
   Claude chooses ``api`` / ``llm`` / ``hybrid`` and which existing endpoints
   to call;
2. executes the plan by calling the very same functions those endpoints use
   (no HTTP self-call, no second auth path, no single-worker deadlock);
3. optionally runs one LLM analysis step over the *real* retrieved material;
4. **enforces provenance**: the response always carries ``/query``'s real
   chunk-level references; when a plan produced none, one extra ``query``
   call is forced and recorded in the trace. An answer with no evidence is
   reported as such rather than invented.

The extra ``orchestration`` field (engine, strategy, reason, per-call trace,
forced query, Claude error) is additive: older clients reading only
``response`` / ``references`` behave exactly as before.
"""

from __future__ import annotations

import asyncio
import json
import re
import time
from dataclasses import replace
from datetime import datetime, timezone
from typing import Any, Optional

from fastapi import APIRouter, Depends, Request, params
from pydantic import BaseModel, Field

from lightrag.api.routers.query_routes import (
    QueryRequest,
    ReferenceItem,
    _enrich_references_with_chunks,
    _resolve_source_filter_doc_ids,
    _validate_query_filters,
)
from lightrag.utils import logger

_MAX_TRACE_SUMMARY = 600
_MAX_EVIDENCE_CHARS = 12000


class AnalysisTraceItem(BaseModel):
    tool: str = Field(description="Name of the existing endpoint called")
    arguments: dict[str, Any] = Field(default_factory=dict)
    status: str = Field(description="ok | error")
    elapsed: float = Field(description="Seconds spent on this call")
    summary: str = Field(description="Short, factual description of what came back")
    forced: bool = Field(default=False, description="Python added this call to keep provenance")
    error: Optional[str] = Field(default=None)


class AnalysisOrchestration(BaseModel):
    engine: str = Field(description="claude | fallback | disabled")
    strategy: str = Field(description="api | llm | hybrid")
    reason: str = Field(description="Claude's one-line reason for this orchestration")
    trace: list[AnalysisTraceItem] = Field(default_factory=list)
    forced_query: bool = Field(default=False)
    claude_error: Optional[str] = Field(default=None)
    llm_analysis: bool = Field(default=False)
    dropped_calls: int = Field(default=0)


class AnalysisQueryResponse(BaseModel):
    response: str
    references: Optional[list[ReferenceItem]] = None
    response_time: Optional[float] = None
    llm_generated: bool = True
    orchestration: AnalysisOrchestration


_NO_EVIDENCE_REPLY = (
    "没有检索到可溯源的依据，无法给出有据可查的分析结论。"
    "请先在左侧选择当前案件、确认证据材料已生成 RAG，或换一个更具体的检索问题。"
)


# ── 案件研判报告 (研报) ───────────────────────────────────────────────────
# A report is NOT a free-form essay. It is one deterministic LLM generation
# over the SAME real chunk references POST /query would return, plus factual
# summaries of the 整理层 (源料 / Markdown / Wiki) and the 推理层
# (OKF / 图谱 / 本体). Every point must carry an [n] marker into `references`;
# the client re-locates every sentence against those chunks and flags any
# number or sentence with no basis. No references ⇒ no report is written.

_REPORT_MAX_EVIDENCE_CHARS = 24000
# Report-only LLM token budget, larger than the global OPENAI_LLM_MAX_TOKENS.
# Xing4.1-Preview is a reasoning model: its chain-of-thought is billed against
# max_tokens and can silently eat the whole budget (reasoning_tokens hits the
# cap, report body is empty). Reports are long-form, so they get their own
# budget; query/extract keep the global setting untouched.
_REPORT_LLM_MAX_TOKENS = 8000
# Hard ceiling on streamed output. A local small model can otherwise keep
# writing a very long "完整研判报告" forever; once the budget is hit we close
# the upstream generator (so the Ollama client is released) and emit `done`
# with the text produced so far instead of leaving the client without a result.
_REPORT_MAX_STREAM_CHARS = 1500
# Each source query runs in parallel with a bounded wait: one slow store must
# not hold the whole report hostage. traces record the per-source time. Report
# retrieval is pure vector/graph lookup (no LLM answering), so 45s is generous;
# the previous 90s budget was only tolerable when the query path still paid for
# a full local-LLM answer that the report never used.
_REPORT_SOURCE_TIMEOUT = 60.0
_REPORT_DEFAULT_FOCUS = "请全面梳理本案事实、当事人、争议焦点、关键时间线与证据，形成完整研判报告"
_REPORT_SECTIONS = (
    "案件概况", "当事人与主体", "关键事实与时间线", "金额与财物",
    "争议焦点", "证据与溯源", "结论与建议",
)


class ReportRequest(BaseModel):
    focus: str = Field(default="", description="研报聚焦主题；为空时做全案汇总")
    mode: str = Field(default="mix", description="检索模式：local/global/hybrid/mix/naive")


class ReportSection(BaseModel):
    heading: str
    points: list[str] = Field(default_factory=list)


class ReportCoverage(BaseModel):
    """审计口径：报告声称覆盖了哪些材料，避免"信息完整"成为无法核查的口号。"""

    okf_documents: int = 0
    markdown_documents: int = 0
    source_files: int = 0
    ontology_classes: int = 0
    graph_entities: int = 0
    cited_sources: list[str] = Field(default_factory=list)
    uncovered_sources: list[str] = Field(default_factory=list)


class ReportResponse(BaseModel):
    title: str
    focus: str
    generated_at: str
    report: str
    sections: list[ReportSection] = Field(default_factory=list)
    references: Optional[list[ReferenceItem]] = None
    coverage: ReportCoverage
    summary: str = ""
    llm_generated: bool = True
    no_evidence: bool = False
    trace: list[AnalysisTraceItem] = Field(default_factory=list)
    response_time: Optional[float] = None


def _report_full_text(report: str, sections: list[ReportSection]) -> str:
    """Flat text for provenance localisation: headings + every point line."""
    lines = [s.heading for s in sections]
    for section in sections:
        lines.extend(section.points)
    return "\n".join(lines) if sections else report


def _parse_report_sections(report: str) -> list[ReportSection]:
    """Parse the LLM's ``## heading`` / ``- point`` markdown into sections.

    Only structural parsing — no fact is added, reworded or dropped. Points are
    the verbatim bullet lines (without the leading ``- ``), keeping their
    trailing ``[n]`` citation markers so the client can bind them to chunks.
    """
    sections: list[ReportSection] = []
    current: ReportSection | None = None
    for raw in report.splitlines():
        line = raw.strip()
        if not line:
            continue
        heading = re.match(r"^#{1,6}\s+(.+)$", line)
        if heading:
            current = ReportSection(heading=heading.group(1).strip())
            sections.append(current)
            continue
        # A non-heading line before any heading opens an implicit section so
        # prose that skipped the markdown structure is still shown + traced.
        if current is None:
            current = ReportSection(heading="报告正文")
            sections.append(current)
        point = re.sub(r"^\s*(?:[-*+]|\d+[.、)])\s*", "", line).strip()
        if point:
            current.points.append(point)
    return sections


def _report_instruction(focus: str, materials: list[str]) -> str:
    """Extra instruction appended by ``_llm_analysis`` (it supplies evidence).

    ``_llm_analysis`` already prepends the anti-fabrication rule and appends
    the evidence block, so this only adds report-specific structure plus the
    整理/推理层 coverage hints (never citable, hence explicitly labelled).
    """
    section_list = "、".join(_REPORT_SECTIONS)
    material_block = "\n".join(f"- {item}" for item in materials) or "- （无派生摘要）"
    return (
        f"报告聚焦：{focus[:500]}\n"
        f"请按这些章节撰写（信息要完整，逐章覆盖，不要遗漏任何一节）：{section_list}。\n"
        "格式：每节用 `## 章节名` 起头，其下每条要点用 `- ` 开头并在句末附 [n]。\n"
        "篇幅：每节 3-5 条要点，全篇控制在 1500 字以内，只写有证据支撑的结论，不要展开长篇叙述或复述材料。\n"
        "【整理层(源料/Markdown/Wiki)与推理层(OKF/图谱/本体)的事实摘要】仅作覆盖提示，"
        "不能作为 [n] 引用来源；[n] 只能指向下面带方括号编号的证据。\n"
        f"{material_block}"
    )


def _report_coverage(
    pool: dict[str, Any], references: list[dict[str, Any]]
) -> ReportCoverage:
    """Which uploaded sources did the retrieved evidence actually touch?

    A source not present in any chunk reference is reported as uncovered — the
    client renders it as a visible warning instead of letting the report claim
    completeness it cannot prove. Basename/stem match mirrors the 溯源 lane.
    """
    summary = pool.get("summary", {}) or {}

    def key(path: str) -> tuple[str, str]:
        name = _basename(path).lower()
        stem = name.rsplit(".", 1)[0] if "." in name else name
        return name, stem

    cited: set[tuple[str, str]] = set()
    for ref in references:
        name, stem = key(str(ref.get("file_path") or ""))
        if name:
            cited.add((name, stem))

    covered: list[str] = []
    uncovered: list[str] = []
    sources = pool.get("source_files", []) or []
    if not isinstance(sources, (list, tuple)):
        sources = []
    for source in sources:
        if not isinstance(source, dict):
            continue
        label = _basename(str(source.get("file_path") or "")) or str(source.get("label") or "")
        if not label:
            continue
        name, stem = key(label)
        (covered if (name, stem) in cited else uncovered).append(label)

    return ReportCoverage(
        okf_documents=int(summary.get("okf_documents", 0) or 0),
        markdown_documents=int(summary.get("markdown_documents", 0) or 0),
        source_files=int(summary.get("source_files", 0) or 0),
        ontology_classes=int(summary.get("ontology_classes", 0) or 0),
        graph_entities=int(summary.get("graph_entities", 0) or 0),
        cited_sources=sorted(set(covered)),
        uncovered_sources=sorted(set(uncovered)),
    )


def _short(value: Any, limit: int = _MAX_TRACE_SUMMARY) -> str:
    text = value if isinstance(value, str) else str(value or "")
    return " ".join(text.split()).strip()[:limit]


def _basename(path: str) -> str:
    return (path or "").replace("\\", "/").rsplit("/", 1)[-1]


async def _call_query(
    rag: Any, request: QueryRequest, sub_query: str, mode: str
) -> dict[str, Any]:
    """Call the exact same path ``POST /query`` uses."""
    param = request.to_query_params(False)
    param.stream = False
    param = replace(param, mode=mode)
    if request.source_filter is not None:
        param = replace(
            param,
            doc_ids=await _resolve_source_filter_doc_ids(
                rag, request.source_filter, param.doc_ids
            ),
        )
    result = await rag.aquery_llm(sub_query, param=param)
    llm_response = result.get("llm_response", {}) or {}
    data = result.get("data", {}) or {}
    references = data.get("references", []) or []
    # Orchestrated answers always carry chunk text: the provenance lane needs
    # it to link an answer to real paragraphs and OKF-attributed entities.
    references = _enrich_references_with_chunks(references, data.get("chunks", []) or [])
    answer = llm_response.get("content", "") or ""
    return {
        "answer": answer,
        "references": references,
        "chunks": data.get("chunks", []) or [],
        "llm_generated": bool(llm_response.get("llm_generated", True)),
        "summary": f"/query(mode={mode}) 返回 {len(answer)} 字符回答、{len(references)} 条真实引用",
    }


async def _call_query_data(
    rag: Any, request: QueryRequest, sub_query: str, mode: str
) -> dict[str, Any]:
    """Report-only retrieval: the SAME /query retrieval path, NO LLM answer.

    ``aquery_llm`` pays for a complete local-LLM answer (minutes on Ollama)
    that a report never consumes — it only needs the real chunk references.
    ``aquery_data`` sets ``only_need_context=True`` and returns the identical
    ``data`` section (entities / relationships / chunks / references), so the
    provenance contract of the report is unchanged while the slowest step in
    the whole pipeline disappears.
    """
    param = replace(request.to_query_params(False), mode=mode, stream=False)
    if request.source_filter is not None:
        param = replace(
            param,
            doc_ids=await _resolve_source_filter_doc_ids(
                rag, request.source_filter, param.doc_ids
            ),
        )
    if hasattr(rag, "aquery_data"):
        result = await rag.aquery_data(sub_query, param=param)
    else:  # minimal/custom rag without the split retrieval API
        result = await rag.aquery_llm(sub_query, param=param)
    data = result.get("data", {}) or {}
    references = data.get("references", []) or []
    references = _enrich_references_with_chunks(references, data.get("chunks", []) or [])
    return {
        "references": references,
        "chunks": data.get("chunks", []) or [],
        "coverage": {"vector_references": len(references)},
        "summary": (
            f"/query(mode={mode}) 纯检索命中 {len(references)} 条真实引用"
            "（跳过回答生成）"
        ),
    }


async def _call_graph(rag: Any, focus: str) -> dict[str, Any]:
    """Read the graph through the same storage handle ``/graph`` uses."""
    graph = getattr(rag, "chunk_entity_relation_graph", None)
    if graph is None:
        raise RuntimeError("图谱存储尚未就绪")
    nodes = await graph.get_all_nodes()
    edges = await graph.get_all_edges()
    nodes, edges = nodes or [], edges or []
    degree: dict[str, int] = {}
    for edge in edges:
        if not isinstance(edge, dict):
            continue
        for key in ("source", "target"):
            name = str(edge.get(key) or "")
            if name:
                degree[name] = degree.get(name, 0) + 1
    top = sorted(degree, key=lambda n: (-degree[n], n))[:20]
    focus_part = f"关注「{focus}」；" if focus else ""
    return {
        "summary": (
            f"/graph 读到 {len(nodes)} 个实体、{len(edges)} 条关系；"
            f"{focus_part}高度数实体：{'、'.join(f'{n}({degree[n]})' for n in top[:12]) or '无'}"
        ),
        "material": f"实体 {len(nodes)} 个，关系 {len(edges)} 条；高度数实体：{'、'.join(top)}",
    }


async def _call_evidence_pool(rag: Any) -> dict[str, Any]:
    from lightrag.api import ontology_routes

    pool = await ontology_routes._evidence_pool(rag)
    entries = pool.get("entries", []) or []
    summary = pool.get("summary", {}) or {}
    by_kind: dict[str, int] = {}
    for entry in entries:
        kind = str(entry.get("kind") or "")
        by_kind[kind] = by_kind.get(kind, 0) + 1
    kinds = "、".join(f"{k} {v}" for k, v in sorted(by_kind.items()))
    return {
        "summary": (
            f"/ontology/evidence-pool 返回 {len(entries)} 条清洗后证据池条目（{kinds}）、"
            f"{len(pool.get('source_files', []) or [])} 个源证文件"
        ),
        "material": (
            f"证据池 {len(entries)} 条：{kinds}；"
            f"源证文件：{'、'.join(_basename(str(f.get('file_path') or '')) for f in (pool.get('source_files') or [])[:10])}；"
            f"汇总：{_short(summary, 200)}"
        ),
    }


async def _call_ontology(rag: Any) -> dict[str, Any]:
    from lightrag.api import ontology_routes

    abox = await ontology_routes._abox_snapshot(rag, 30)
    coverage = abox.get("coverage", {}) or {}
    facts = abox.get("facts", []) or []
    assertions = "、".join(
        "{}→{}".format(f.get("entity"), f.get("class")) for f in facts[:15]
    )
    return {
        "summary": (
            f"/ontology/abox 覆盖 {coverage.get('total_entities', 0)} 个实体、"
            f"{len(facts)} 条事实断言"
        ),
        "material": f"ABox 覆盖 {_short(coverage, 200)}；事实断言：{assertions}",
    }


async def _call_okf(rag: Any) -> dict[str, Any]:
    """Read OKF attribution (the derived OKF artifacts) for the report."""
    from lightrag.api import ontology_routes

    okf_docs = await ontology_routes._okf_doc_records(rag)
    attributed, per_doc_names = await ontology_routes._okf_graph_rows(rag, okf_docs)
    ready = [
        (doc_id, record)
        for doc_id, record in okf_docs
        if (ontology_routes._doc_field(record, "chunks_count", 0) or 0) > 0
    ]
    top_entities = sorted(attributed, key=lambda n: (-len(attributed[n]), n))[:20]
    return {
        "summary": f"OKF 读取 {len(ready)} 份归因文档、{len(attributed)} 个实体的归因",
        "material": (
            f"OKF 文档 {len(ready)} 份，归因实体 {len(attributed)} 个；"
            f"高频实体：{'、'.join(top_entities[:12]) or '无'}"
        ),
        "coverage": {
            "okf_documents": len(ready),
            "graph_entities": len(attributed),
        },
    }


async def _call_markdown(rag: Any) -> dict[str, Any]:
    """Read the 清洗MD bodies (full_docs) for the report."""
    from lightrag.api import ontology_routes

    rows = await ontology_routes._all_doc_rows(rag)
    converted = [
        (doc_id, record)
        for doc_id, record in rows.items()
        if str(ontology_routes._doc_field(record, "status", "") or "") in ("processed", "failed")
        or ontology_routes._doc_field(record, "chunks_count", None) is not None
    ]
    source_files = [
        {"file_path": ontology_routes._okf_doc_file_ref(record)}
        for _doc_id, record in rows.items()
        if ontology_routes._okf_doc_file_ref(record)
    ]
    names = [
        ontology_routes._file_basename(ontology_routes._okf_doc_file_ref(record))
        for _doc_id, record in converted[:20]
    ]
    return {
        "summary": f"清洗MD 读取 {len(converted)} 份正文、{len(source_files)} 份源证",
        "material": f"清洗MD 文档 {len(converted)} 份：{'、'.join(n for n in names if n) or '无'}",
        "coverage": {
            "markdown_documents": len(converted),
            "source_files": len(source_files),
        },
        "source_files": source_files,
    }


_EXECUTORS = {
    "query": lambda rag, request, args: _call_query(
        rag, request, str(args.get("query") or ""), str(args.get("mode") or "mix")
    ),
    "graph": lambda rag, request, args: _call_graph(rag, str(args.get("focus") or "")),
    "evidence_pool": lambda rag, request, args: _call_evidence_pool(rag),
    "ontology": lambda rag, request, args: _call_ontology(rag),
    "okf": lambda rag, _request, _args: _call_okf(rag),
    "markdown": lambda rag, _request, _args: _call_markdown(rag),
}

# Report retrieval swaps ONLY the vector-store path for the pure-retrieval
# variant. /analysis/query keeps the LLM-answering executor: its answer is the
# chat fallback, so the two entry points must not share this override.
_REPORT_EXECUTORS = {
    **_EXECUTORS,
    "query": lambda rag, request, args: _call_query_data(
        rag, request, str(args.get("query") or ""), str(args.get("mode") or "mix")
    ),
}

# Sync progress sink: the streaming endpoint pushes each completed source
# (and every LLM delta) through it while the retrieval still runs.
ReportProgress = Any  # Callable[[str, dict[str, Any]], None]


async def _call_report_source(
    tool: str, args: dict[str, Any], rag: Any, request: QueryRequest
) -> tuple[dict[str, Any], AnalysisTraceItem]:
    """One source query with a bounded wait; failure degrades to a trace item."""
    try:
        return await asyncio.wait_for(
            _execute_call(tool, args, rag, request, executors=_REPORT_EXECUTORS),
            timeout=_REPORT_SOURCE_TIMEOUT,
        )
    except asyncio.TimeoutError as exc:  # pragma: no cover - timing dependent
        detail = f"{tool} 查询超时（{_REPORT_SOURCE_TIMEOUT}s）"
        logger.warning(detail)
        return {}, AnalysisTraceItem(
            tool=tool,
            arguments={k: _short(v, 120) for k, v in args.items()},
            status="error",
            elapsed=_REPORT_SOURCE_TIMEOUT,
            summary="查询超时，未产生证据",
            error=str(exc),
        )


async def _report_multi_source(
    rag: Any,
    request: QueryRequest,
    focus: str,
    mode: str,
    progress: ReportProgress | None = None,
) -> tuple[dict[str, dict[str, Any]], list[AnalysisTraceItem], dict[str, dict[str, Any]]]:
    """Run OKF / Markdown / ontology / vector-store queries concurrently.

    ``asyncio.as_completed`` (rather than ``gather``) lets the stream report
    each source the moment IT finishes, so a slow store cannot hide the other
    three completed results behind one long silent wait. Returns (results by
    tool, trace items, coverage by source). The only citable ground truth stays
    the ``query`` (vector store) references.
    """
    sources = (
        ("query", {"query": focus[:500], "mode": mode}),
        ("okf", {}),
        ("markdown", {}),
        ("ontology", {}),
    )
    tasks = {
        asyncio.create_task(
            _call_report_source(tool, args, rag, request), name=f"report-{tool}"
        ): (tool, args)
        for tool, args in sources
    }
    outcomes: dict[str, tuple[dict[str, Any], AnalysisTraceItem]] = {}
    pending = set(tasks)
    while pending:
        done, pending = await asyncio.wait(pending, return_when=asyncio.FIRST_COMPLETED)
        for completed in done:
            tool, _args = tasks[completed]
            outcome = completed.result()
            outcomes[tool] = outcome
            if progress is not None:
                progress("source", {"tool": tool, "item": outcome[1].model_dump()})

    by_tool: dict[str, dict[str, Any]] = {}
    trace: list[AnalysisTraceItem] = []
    coverage: dict[str, dict[str, Any]] = {}
    for tool, _args in sources:
        result, item = outcomes[tool]
        trace.append(item)
        if item.status == "ok":
            by_tool[tool] = result
            coverage[tool] = result.get("coverage") or {}
    return by_tool, trace, coverage


async def _execute_call(
    tool: str,
    args: dict[str, Any],
    rag: Any,
    request: QueryRequest,
    forced: bool = False,
    executors: dict[str, Any] | None = None,
) -> tuple[dict[str, Any], AnalysisTraceItem]:
    started = time.perf_counter()
    try:
        result = await (executors or _EXECUTORS)[tool](rag, request, args)
        item = AnalysisTraceItem(
            tool=tool,
            arguments={k: _short(v, 120) for k, v in args.items()},
            status="ok",
            elapsed=round(time.perf_counter() - started, 3),
            summary=_short(result.get("summary", "")),
            forced=forced,
        )
        return result, item
    except Exception as exc:  # noqa: BLE001 — one tool failing must not kill the chat
        detail = _short(exc, 300)
        logger.warning(f"analysis orchestration tool {tool} failed: {detail}")
        item = AnalysisTraceItem(
            tool=tool,
            arguments={k: _short(v, 120) for k, v in args.items()},
            status="error",
            elapsed=round(time.perf_counter() - started, 3),
            summary="调用失败，未产生证据",
            forced=forced,
            error=detail,
        )
        return {}, item


def _merge_references(collected: list[list[dict[str, Any]]]) -> list[dict[str, Any]]:
    """Deduplicate real /query references and renumber them for one answer."""
    merged: list[dict[str, Any]] = []
    seen: set[tuple[str, str]] = set()
    for group in collected:
        for ref in group:
            if not isinstance(ref, dict):
                continue
            file_path = str(ref.get("file_path") or "")
            if not file_path:
                continue
            key = (file_path, _short(ref.get("content"), 160))
            if key in seen:
                continue
            seen.add(key)
            merged.append(
                {
                    "reference_id": ref.get("reference_id"),
                    "file_path": file_path,
                    "content": ref.get("content"),
                    "chunk_indices": ref.get("chunk_indices"),
                }
            )
    for index, ref in enumerate(merged, start=1):
        ref["reference_id"] = str(index)
    return merged


def _evidence_text(references: list[dict[str, Any]], material: list[str]) -> str:
    lines: list[str] = []
    for index, ref in enumerate(references, start=1):
        contents = ref.get("content") or []
        text = "\n".join(str(c) for c in contents) if isinstance(contents, list) else str(contents)
        lines.append(f"[{index}] 来源：{_basename(str(ref.get('file_path') or ''))}\n{text[:2000]}")
    for extra in material:
        lines.append(f"[补充材料] {extra}")
    return "\n\n".join(lines)[:_MAX_EVIDENCE_CHARS]


async def _llm_analysis(
    rag: Any, question: str, evidence: str, instruction: str
) -> str:
    """One explicit LLM analysis step over real evidence, never over guesses."""
    prompt = (
        "你是法律案件分析助手。只依据下面提供的证据材料回答问题，"
        "不得引入材料之外的案件事实、金额、日期或人物；"
        "每个结论后用 [n] 标注所依据的证据编号；"
        "证据不足时明确说明不足，不要编造。\n\n"
        f"分析要求：{instruction or '归纳要点并给出有据可查的结论'}\n\n"
        f"问题：{question[:1000]}\n\n证据材料：\n{evidence}"
    )
    kwargs: dict[str, Any] = {"max_tokens": _REPORT_LLM_MAX_TOKENS}
    # Provider bindings (ollama in particular) read hashing_kv.global_config.
    cache = getattr(rag, "llm_response_cache", None)
    if cache is not None:
        kwargs["hashing_kv"] = cache
    result = await rag.llm_model_func(prompt, **kwargs)
    if hasattr(result, "__aiter__"):
        chunks: list[str] = []
        async for chunk in result:
            chunks.append(str(chunk))
        return "".join(chunks).strip()
    return str(result or "").strip()


async def _prepare_report(
    rag: Any, request: ReportRequest, top_k: int, progress: ReportProgress | None = None
) -> tuple[dict[str, Any], list[AnalysisTraceItem], str, str, str]:
    """Concurrent multi-source retrieval + provenance checks for one report.

    Returns (prepared, trace, focus, mode, evidence). ``prepared`` carries the
    no-evidence flag and the coverage metadata shared by both endpoints.
    ``progress`` (when given) receives each source as it completes, so the
    streaming endpoint can show real progress during retrieval.
    """
    started = time.perf_counter()
    focus = (request.focus or "").strip() or _REPORT_DEFAULT_FOCUS
    mode = request.mode if request.mode in ("local", "global", "hybrid", "mix", "naive") else "mix"
    query_request = QueryRequest(query=focus, mode=mode, top_k=top_k)

    by_tool, trace, coverage = await _report_multi_source(
        rag, query_request, focus, mode, progress=progress
    )
    collected = [by_tool.get("query", {}).get("references") or []]
    if not any(collected):
        if progress is not None:
            progress("stage", {"text": "向量库未返回引用，正在以 mix 模式补检索…"})
        # Reuse the same bounded, pure-retrieval path as the concurrent sources.
        # The old forced call went through _execute_call with NO timeout and
        # a full LLM-answering executor — a second multi-minute stall after the
        # first one had already timed out.
        forced, forced_item = await _call_report_source(
            "query", {"query": focus[:500], "mode": "mix"}, rag, query_request
        )
        trace.append(forced_item)
        if progress is not None:
            progress("source", {"tool": "query-retry", "item": forced_item.model_dump()})
        if forced_item.status == "ok" and (forced.get("references") or []):
            collected.append(forced["references"])

    references = _merge_references(collected)
    okf_cov = coverage.get("okf", {})
    md_cov = coverage.get("markdown", {})
    onto_cov = coverage.get("ontology", {})
    # coverage["source_files"] is a COUNT (int); the actual file list lives on
    # the markdown result itself. Mixing the two made _report_coverage iterate
    # an int and killed every report right after retrieval succeeded.
    source_files = by_tool.get("markdown", {}).get("source_files", []) or []
    if not isinstance(source_files, (list, tuple)):
        source_files = []
    summary = {
        "okf_documents": okf_cov.get("okf_documents", 0),
        "markdown_documents": md_cov.get("markdown_documents", 0),
        "source_files": md_cov.get("source_files", 0),
        "ontology_classes": onto_cov.get("ontology_classes", 0),
        "graph_entities": okf_cov.get("graph_entities", 0),
    }
    if not source_files:
        # Fallback only: the Markdown source could not read doc_status (e.g.
        # a minimal test double), so use the canonical evidence-pool helper.
        try:
            from lightrag.api import ontology_routes

            pool = await ontology_routes._evidence_pool(rag) or {}
            source_files = pool.get("source_files", []) or []
            fallback_summary = pool.get("summary", {}) or {}
            summary.update({k: v for k, v in fallback_summary.items() if not summary.get(k)})
        except Exception as exc:  # noqa: BLE001 — coverage is best-effort metadata
            logger.warning(f"report coverage pool failed: {_short(exc, 200)}")
    pool: dict[str, Any] = {"summary": summary, "source_files": source_files}
    prepared: dict[str, Any] = {
        "title": "案件研判报告",
        "focus": focus,
        "generated_at": datetime.now(timezone.utc).isoformat(),
        "references": references,
        "coverage": _report_coverage(pool, references),
        "response_time": round(time.perf_counter() - started, 3),
        "no_evidence": False,
        "report": "",
        "sections": [],
        "summary": "",
        "material": [],
    }
    if not references:
        prepared.update(
            report=_NO_EVIDENCE_REPLY,
            sections=[],
            summary="无检索证据，未生成研报",
            llm_generated=False,
            no_evidence=True,
        )
        return prepared, trace, focus, mode, ""

    material: list[str] = []
    for tool in ("okf", "markdown", "ontology"):
        result = by_tool.get(tool) or {}
        if result.get("material"):
            material.append(f"[{tool}] {_short(result['material'], 800)}")
    prepared["material"] = material
    evidence = _evidence_text(references, material)[:_REPORT_MAX_EVIDENCE_CHARS]
    return prepared, trace, focus, mode, evidence


def _references_block(references: list[dict[str, Any]]) -> str:
    if not references:
        return ""
    lines = ["", "", "References"]
    for ref in references:
        lines.append(f"[{ref['reference_id']}] {_basename(str(ref.get('file_path') or ''))}")
    return "\n".join(lines)


def create_analysis_routes(
    rag: Any,
    api_key: Optional[str] = None,
    top_k: int = 60,
    workspace_registry: Optional[Any] = None,
) -> APIRouter:
    """Build a fresh router bound to the current workspace's rag."""
    from lightrag.api.utils_api import get_combined_auth_dependency
    from lightrag.api.workspace_registry import (
        InvalidWorkspaceError,
        WORKSPACE_HEADER,
        resolve_workspace,
        workspace_rejection,
    )

    router = APIRouter(tags=["analysis"])
    combined_auth = get_combined_auth_dependency(api_key)

    async def resolve_analysis_rag(fastapi_request: Request) -> Any:
        try:
            workspace = resolve_workspace(
                fastapi_request.headers.get(WORKSPACE_HEADER),
                getattr(rag, "workspace", "") or "",
            )
        except InvalidWorkspaceError as exc:
            raise workspace_rejection(exc) from exc
        registry = workspace_registry or getattr(fastapi_request.app.state, "registry", None)
        if registry is None:
            return rag
        try:
            return (await registry.get_or_create(workspace)).rag
        except ValueError as exc:
            raise workspace_rejection(exc) from exc

    @router.post(
        "/analysis/query",
        response_model=AnalysisQueryResponse,
        dependencies=[Depends(combined_auth)],
    )
    async def analysis_query(
        request: QueryRequest,
        workspace_rag: Any = Depends(resolve_analysis_rag),
    ):
        started = time.perf_counter()
        # Direct endpoint calls (test rigs resolve no dependencies) leave the
        # Depends default in place; those are served by the factory rag.
        target_rag = rag if isinstance(workspace_rag, params.Depends) else workspace_rag
        _validate_query_filters(request)
        mode = request.mode if request.mode != "bypass" else "mix"

        # 1) Claude decides the orchestration; a CLI failure degrades to the
        #    original /query behaviour instead of failing the conversation.
        from lightrag.api import analysis_claude

        plan, engine, claude_error = await analysis_claude.plan_with_claude(
            request.query, request.conversation_history or [], mode
        )

        # 2) Execute the planned existing-endpoint calls.
        trace: list[AnalysisTraceItem] = []
        collected_references: list[list[dict[str, Any]]] = []
        material: list[str] = []
        api_answer = ""
        api_llm_generated = True
        for call in plan["calls"]:
            tool, args = call["tool"], call.get("arguments") or {}
            result, item = await _execute_call(tool, args, target_rag, request)
            trace.append(item)
            if item.status != "ok":
                continue
            if tool == "query":
                refs = result.get("references") or []
                collected_references.append(refs)
                if result.get("answer"):
                    api_answer = str(result["answer"])
                    api_llm_generated = bool(result.get("llm_generated", True))
            if result.get("material"):
                material.append(_short(result["material"], 800))

        references = _merge_references(collected_references)

        # 3) Provenance floor: no /query reference ⇒ force one /query call and
        #    record it in the trace. Never present an unsupported answer.
        forced_query = bool(plan.get("forced_query"))
        if not references:
            args = {"query": request.query[:500], "mode": mode}
            result, item = await _execute_call("query", args, target_rag, request, forced=True)
            trace.append(item)
            if item.status == "ok":
                refs = result.get("references") or []
                collected_references.append(refs)
                if result.get("answer") and not api_answer:
                    api_answer = str(result["answer"])
                    api_llm_generated = bool(result.get("llm_generated", True))
                references = _merge_references(collected_references)
                forced_query = True

        # 4) Optional LLM analysis over the real evidence.
        llm_analysis = False
        if references and plan["analysis"]["enabled"]:
            try:
                answer = await _llm_analysis(
                    target_rag,
                    request.query,
                    _evidence_text(references, material),
                    str(plan["analysis"].get("instruction") or ""),
                )
                if answer:
                    llm_analysis = True
            except Exception as exc:  # noqa: BLE001 — fall back to the /query answer
                logger.warning(f"analysis LLM step failed, using /query answer: {exc}")
                trace.append(
                    AnalysisTraceItem(
                        tool="llm_analysis",
                        arguments={},
                        status="error",
                        elapsed=0.0,
                        summary="LLM 分析失败，回退到接口回答",
                        error=_short(exc, 300),
                    )
                )
                answer = ""
        else:
            answer = ""

        if not answer:
            answer = api_answer
        llm_generated = llm_analysis or api_llm_generated
        if not references:
            # The one acceptable no-evidence outcome: say so, cite nothing.
            answer = _NO_EVIDENCE_REPLY
            llm_generated = False
        elif llm_analysis:
            answer += _references_block(references)

        orchestration = AnalysisOrchestration(
            engine=engine,
            strategy=str(plan.get("strategy") or "hybrid"),
            reason=str(plan.get("reason") or ""),
            trace=trace,
            forced_query=forced_query,
            claude_error=claude_error,
            llm_analysis=llm_analysis,
            dropped_calls=int(plan.get("dropped_calls") or 0),
        )
        return AnalysisQueryResponse(
            response=answer,
            references=[ReferenceItem(**ref) for ref in references] or None,
            response_time=round(time.perf_counter() - started, 3),
            llm_generated=llm_generated,
            orchestration=orchestration,
        )

    @router.post(
        "/analysis/report",
        response_model=ReportResponse,
        dependencies=[Depends(combined_auth)],
    )
    async def analysis_report(
        request: ReportRequest,
        workspace_rag: Any = Depends(resolve_analysis_rag),
    ):
        """Generate one complete, fully-cited case research report (研报).

        Coverage: the 整理层 (源料/Markdown) and 推理层 (OKF/图谱/本体) are
        read via the same storage helpers the REST endpoints use; the ONLY
        citable ground truth is chunk references from POST /query. A single
        LLM generation writes the report with [n] markers; the client then
        re-locates each sentence against those chunks for the 溯源 tab.
        """
        started = time.perf_counter()
        target_rag = rag if isinstance(workspace_rag, params.Depends) else workspace_rag
        prepared, trace, focus, _mode, evidence = await _prepare_report(target_rag, request, top_k)
        references = prepared["references"]
        material = prepared["material"]
        if prepared["no_evidence"]:
            return ReportResponse(
                title=prepared["title"],
                focus=focus,
                generated_at=prepared["generated_at"],
                report=prepared["report"],
                sections=[],
                references=None,
                coverage=ReportCoverage(),
                summary=prepared["summary"],
                llm_generated=False,
                no_evidence=True,
                trace=trace,
                response_time=prepared["response_time"],
            )

        report_text = ""
        try:
            report_text = await _llm_analysis(
                target_rag, focus, evidence, _report_instruction(focus, material)
            )
        except Exception as exc:  # noqa: BLE001 — fail loud, never silently invent a report
            logger.warning(f"report generation failed: {_short(exc, 300)}")
            trace.append(
                AnalysisTraceItem(
                    tool="report_llm",
                    arguments={},
                    status="error",
                    elapsed=0.0,
                    summary="研报生成失败，未产出报告",
                    error=_short(exc, 300),
                )
            )

        if not report_text:
            return ReportResponse(
                title=prepared["title"],
                focus=focus,
                generated_at=prepared["generated_at"],
                report=_NO_EVIDENCE_REPLY,
                sections=[],
                references=[ReferenceItem(**ref) for ref in references],
                coverage=prepared["coverage"],
                summary="研报生成失败，未产出报告",
                llm_generated=False,
                no_evidence=False,
                trace=trace,
                response_time=round(prepared["response_time"] + 0.001, 3),
            )

        sections = _parse_report_sections(report_text)
        coverage = prepared["coverage"]
        summary = (
            f"证据 {len(references)} 条；证据池：OKF {coverage.okf_documents}、"
            f"Markdown {coverage.markdown_documents}、本体类 {coverage.ontology_classes}、"
            f"图谱实体 {coverage.graph_entities}；"
            f"源证覆盖 {len(coverage.cited_sources)}/{coverage.source_files}"
        )
        return ReportResponse(
            title=prepared["title"],
            focus=focus,
            generated_at=prepared["generated_at"],
            report=report_text,
            sections=sections,
            references=[ReferenceItem(**ref) for ref in references],
            coverage=coverage,
            summary=summary,
            llm_generated=True,
            no_evidence=False,
            trace=trace,
            response_time=round(time.perf_counter() - started, 3),
        )

    @router.post(
        "/analysis/report/stream",
        response_model=None,
        dependencies=[Depends(combined_auth)],
    )
    async def analysis_report_stream(
        request: ReportRequest,
        workspace_rag: Any = Depends(resolve_analysis_rag),
    ):
        """NDJSON stream of the same report: status → sources → deltas → done.

        Events (one JSON object per line):
        ``{"event":"stage","text":...}``, ``{"event":"sources","trace":[...]}``,
        ``{"event":"delta","text":...}`` and ``{"event":"done","report":{...}}``
        (or ``{"event":"error","message":...}``).
        """
        from lightrag.api.utils_api import ManagedStreamingResponse

        started = time.perf_counter()
        target_rag = rag if isinstance(workspace_rag, params.Depends) else workspace_rag

        async def generate():
            def emit(event: str, **payload: Any) -> str:
                return json.dumps({"event": event, **payload}, ensure_ascii=False) + "\n"

            # Producer/consumer bridge: retrieval and LLM generation run in a
            # task, pushing events into a queue as they happen; this generator
            # yields each event immediately. Previously the endpoint was silent
            # until ALL four source queries finished (then until the whole LLM
            # answer finished) — that silence is what users saw as "长时无法生成".
            queue: asyncio.Queue[tuple[str, dict[str, Any]] | None] = asyncio.Queue()

            def push(event: str, **payload: Any) -> None:
                queue.put_nowait((event, payload))

            async def produce() -> None:
                report_text = ""
                truncated = False
                try:
                    push("stage", text="并发查询 OKF / 清洗MD / 本体 / 向量库…")
                    prepared, trace, focus, _mode, evidence = await _prepare_report(
                        target_rag, request, top_k, progress=lambda e, p: push(e, **p)
                    )
                    push("sources", trace=[item.model_dump() for item in trace])

                    if prepared["no_evidence"]:
                        push(
                            "done",
                            report=ReportResponse(
                                title=prepared["title"],
                                focus=focus,
                                generated_at=prepared["generated_at"],
                                report=prepared["report"],
                                sections=[],
                                references=None,
                                coverage=ReportCoverage(),
                                summary=prepared["summary"],
                                llm_generated=False,
                                no_evidence=True,
                                trace=trace,
                                response_time=prepared["response_time"],
                            ).model_dump(),
                        )
                        return

                    push("stage", text="证据已就绪，正在流式生成研报…")
                    prompt = (
                        "你是法律案件分析助手。只依据下面提供的证据材料回答问题，"
                        "不得引入材料之外的案件事实、金额、日期或人物；"
                        "每个结论后用 [n] 标注所依据的证据编号；"
                        "证据不足时明确说明不足，不要编造。\n\n"
                        f"分析要求：{_report_instruction(focus, prepared['material'])}\n\n"
                        f"问题：{focus[:1000]}\n\n证据材料：\n{evidence}"
                    )
                    kwargs: dict[str, Any] = {
                        "stream": True,
                        "max_tokens": _REPORT_LLM_MAX_TOKENS,
                    }
                    cache = getattr(target_rag, "llm_response_cache", None)
                    if cache is not None:
                        kwargs["hashing_kv"] = cache
                    result = await target_rag.llm_model_func(prompt, **kwargs)
                    if hasattr(result, "__aiter__"):
                        async for chunk in result:
                            piece = str(chunk)
                            if not piece:
                                continue
                            report_text += piece
                            push("delta", text=piece)
                            if len(report_text) >= _REPORT_MAX_STREAM_CHARS:
                                truncated = True
                                push("stage", text="已达到篇幅上限，正在整理已生成内容…")
                                aclose = getattr(result, "aclose", None)
                                if aclose is not None:
                                    try:
                                        await aclose()
                                    except Exception as close_exc:  # noqa: BLE001
                                        logger.warning(f"report stream close: {_short(close_exc, 200)}")
                                break
                    else:
                        piece = str(result or "").strip()
                        report_text = piece
                        if piece:
                            push("delta", text=piece)

                    if not report_text.strip():
                        push("error", message="研报生成失败，未产出报告")
                        return

                    sections = _parse_report_sections(report_text)
                    coverage = prepared["coverage"]
                    summary = (
                        f"证据 {len(prepared['references'])} 条；证据池：OKF {coverage.okf_documents}、"
                        f"Markdown {coverage.markdown_documents}、本体类 {coverage.ontology_classes}、"
                        f"图谱实体 {coverage.graph_entities}；"
                        f"源证覆盖 {len(coverage.cited_sources)}/{coverage.source_files}"
                    )
                    if truncated:
                        summary += "；已达篇幅上限，报告按已生成内容截断"
                    push(
                        "done",
                        report=ReportResponse(
                            title=prepared["title"],
                            focus=focus,
                            generated_at=prepared["generated_at"],
                            report=report_text,
                            sections=sections,
                            references=[ReferenceItem(**ref) for ref in prepared["references"]],
                            coverage=coverage,
                            summary=summary,
                            llm_generated=True,
                            no_evidence=False,
                            trace=trace,
                            response_time=round(time.perf_counter() - started, 3),
                        ).model_dump(),
                    )
                except Exception as exc:  # noqa: BLE001 — stream must end with an error event
                    # Keep the full traceback server-side: the client only sees
                    # the short message, so a data-shape regression would
                    # otherwise be undiagnosable from the NDJSON stream.
                    logger.exception(f"report stream failed: {_short(exc, 300)}")
                    push("error", message=_short(exc, 300))
                finally:
                    queue.put_nowait(None)

            producer = asyncio.create_task(produce())
            try:
                while True:
                    item = await queue.get()
                    if item is None:
                        break
                    event, payload = item
                    yield emit(event, **payload)
            finally:
                if not producer.done():
                    producer.cancel()
                try:
                    await producer
                except asyncio.CancelledError:
                    pass

        return ManagedStreamingResponse(
            generate(),
            media_type="application/x-ndjson",
            headers={"Content-Type": "application/x-ndjson", "Cache-Control": "no-cache"},
        )

    return router
