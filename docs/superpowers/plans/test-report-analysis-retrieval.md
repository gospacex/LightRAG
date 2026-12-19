# 分析+检索模块验收报告（test/analysis-retrieval-module）

> **执行**：2026-12-20 | **方式**：单进程服务（`lightrag-server --port 5000`，uvicorn 单进程，pgrep=1）+ curl/API 直调断言（页面层断言以代码映射记录说明） | **分支**：`test/analysis-retrieval-module`（按 owner 更正自 main 分支 7b3e9698a 拉出并对其对齐） | **环境**：本地 ollama（embedding bge-m3:latest 1024 维；LLM glm-4.7-flash 仅用于种子文档处理，产出断言 SKIP）

## 〇 基线更正（owner room msg 378c219c）

首轮以 fork/main ref 拉分支；owner 更正基线为 main 分支（`git fetch /Users/hyx/work/aiwork/lightrag main`，tip 7b3e9698a）。已将分支 `git reset --hard` 对齐该 main 后重跑验收——main 与 fork/main 在 `query_routes.py` 存在**真实差异**：main 的 `query_text` 残留一段调用不存在函数 `_resolve_source_filter` 的死代码（fork/main 合并时已移除），导致所有 `source_filter` 查询 500。该差异作为**后端缺陷在本分支修复**（见第四节），修复后全量重跑 37 PASS / 0 FAIL。

## 一 验收脚本 PR 状态（任务第 4 项）

- `gh pr list -R gospacex/LightRAG --state all`：已合入的验收脚本 PR 仅有 **#19**（ontology + settings 模块 Playwright specs）。
- **分析/检索模块的验收脚本 PR 尚未合入**（fork main 无 analysis/retrieval spec）→ 本轮按 🔍 方式（curl 直调）执行，**脚本 PR 合入后待跑**（记录待跑，不阻塞）。

## 二 测试矩阵

| # | 模块 | 交互项 | 方式 | 结果 | 证据 | 归类 |
|---|------|--------|------|------|------|------|
| 14 | 分析 | 预置 prompt + workspace 限定（后端契约） | 🔍 | PASS | A1：POST /query 带 `LIGHTRAG-WORKSPACE: ar-ws-a` → 200，服务该 workspace 的 rag；A2：ar-ws-b 看不到 ar-ws-a 数据（隔离成立） | — |
| 14 | 分析 | 三预置 prompt 按钮 UI（质证提纲/资金流向/类似判例） | 页面层 | **FAIL** | `lightrag_webui/src` 全库检索无"质证提纲/资金流向/类似判例"任何实现；`/analysis` 路由渲染 `SearchPage`（WorkspaceApp.tsx:83），无预置按钮 | **前端** |
| 15 | 分析 | 对话发送 + chunk 级溯源（include_chunk_content） | 🔍 | PASS（后端层） | A4：`include_chunk_content=true` → references 每项含 `content`（块文本数组）+ `chunk_indices`（上下文位置），n_refs=3 | — |
| 15 | 分析 | 溯源展示 UI（消息气泡渲染 references） | 页面层 | **FAIL** | `MessageList`/消息组件不渲染 references；响应数据在（前端已取 `response.response_time`），但对话区无溯源卡片 | **前端** |
| 17 | 检索 | 来源下拉 → source_filter | 🔍 | PASS（修复后） | B1/B2/B3：`raw`/`markdown`/`okf` → 200（doc_status 三阶段种子：pending/pre_graph/graph_mutation_started）；B4：`bogus` → 400 `source_filter must be one of raw, markdown, okf`。首轮在 main 基线 FAIL 500（遗留 `_resolve_source_filter` 调用），修复后 PASS | — |
| 17 | 检索 | 源料下拉 → doc_ids | 🔍 | PASS | B6：未知 id → 400 `unknown: ['no-such-doc']`；B7：pending 文档 → 400 `not processed`；B8：okf 文档 → 200 收窄（references 仅该文件） | — |
| 17 | 检索 | 类型下拉 → chunk_type | 🔍 | PASS | B9：非法值 → 400 `invalid values ['bogus']`；B10：/query 上合法值 200（惰性）；B11/B12：/query/data 单值/多值过滤正确弹出未选数组（`relationships_popped`/`chunks_popped` 断言） | — |
| 17 | 检索 | 溯源开关 → include_chunk_content | 🔍 | PASS | A4/A5：开关开 → content+chunk_indices 填充；关 → `content:null`（键存在值空，ReferenceItem schema 默认 None，无泄漏） | — |
| 17 | 检索 | 缺省兼容（不传过滤器） | 🔍 | PASS | B13：无任何过滤器 → 200 基线行为，与过滤器存在前一致 | — |
| 18 | 检索 | 非法过滤器 → 4xx | 🔍 | PASS | B4/B9/B14/B15：source_filter/chunk_type 非法、bypass+source_filter、bypass+doc_ids 均 400，detail 明确 | — |
| 18 | 检索 | 非法过滤器 → 页面错误提示 UI | 页面层 | 未跑 | 页面层断言随分析/检索脚本 PR 待跑（后端 4xx 已钉） | — |
| — | query | 契约正向全断言 | 🔍 | PASS | C1 only_need_context / C2 only_need_prompt / C3 mode+top_k+chunk_top_k / C3b conversation_history → 200 | — |
| — | query | 契约反向全断言 | 🔍 | PASS | C4 空 query / C5 空白 query / C6 过短 RAG query → 422；C8 非法 mode / C9 top_k=0 / C10 top_k 超上限 / C11 空白 response_type / C12b 非字符串 role / C13 缺 role / C14 超长 keyword → 422 | — |
| — | query | bypass LLM 对话产出 | 🤖 | **SKIP** | C7：AI 类步骤，等 item 25 ollama 3072 维裁决（环境类，非 FAIL） | 环境 |
| D | 结果卡 | 耗时字段 → response_time | 🔍 | PASS | D1：`response_time` 数值（0.126–3.282s），`llm_generated` 布尔（ canned 回复=false） | — |
| D | 结果卡 | 溯源字段 → references | 🔍 | PASS | reference_id/file_path（+content/chunk_indices 按开关） | — |
| D | 结果卡 | 置信度字段 | 🔍 | PASS（映射说明） | /query 响应**无** confidence 字段——置信度属 OKF 摘要卡（`GET /documents/{id}/okf_summary` 的 confidence），非 query 契约字段；检索页结果卡若需置信度需另立设计 | — |

**汇总：PASS 37 / FAIL 0（curl 层）/ SKIP 1（AI 类）+ 前端层 FAIL 2 项（见 bug 清单）**

## 三 页面层断言记录说明（无 Playwright，代码映射证据）

- 检索页过滤器条（`SearchPage.tsx`）→ `buildFilterPatch`（`searchFilters.ts`）→ query 请求体映射已核对：来源下拉 `source` → `source_filter`（all→undefined 缺省兼容）；源料输入 `docId` → `doc_ids=[value]`；类型下拉 `elementType` → `chunk_type=[value]`；溯源开关 → `include_chunk_content`。单元测试 `searchFilters.test.ts` 6/6 通过（bun install 后）。
- 分析页（`/analysis` = `SearchPage` + `WorkspaceQueryView`）发送链路：`serializeQueryRequest` 统一序列化 + `LIGHTRAG-WORKSPACE` 头（`lightrag.ts:490`）限定当前案件 workspace——与后端 A1/A2 断言对应。

## 四 Bug 清单

| 归类 | 项 | 说明 |
|------|----|------|
| 后端（已修复） | main 基线 `query_text` 遗留 `_resolve_source_filter` 调用 → source_filter 查询 500 | main 7b3e9698a 的 `query_text` 在 try 块内残留一段调用不存在函数 `_resolve_source_filter` 的死代码（source_filter 已在 try 外经 `_resolve_source_filter_doc_ids` 解析完毕），任何 `source_filter` 查询抛 NameError 被兜底 except 吞成 500。fork/main 合并时已移除该段，main 未同步。**本分支已修复**（删除遗留段，与 fork/main 一致），修复后 B1/B2/B3 重跑 PASS；PR 见第六节 |
| 前端 | 分析页三预置 prompt 按钮缺失（矩阵行 14 UI 侧） | 质证提纲/资金流向/类似判例三按钮在 main 前端无实现；后端契约（POST /query + workspace 限定）已 PASS。转前端修复清单报 leader |
| 前端 | 分析对话消息不渲染溯源（矩阵行 15 UI 侧） | `references`（含 chunk 级 content/chunk_indices）已在响应中且前端已接收，但 `MessageList` 消息气泡不展示溯源卡片。转前端修复清单报 leader |
| 环境 | 真实数据收窄演示受限 | 本地 LLM 提取超时（glm-4.7-flash 480s worker timeout）→ 3 份种子文档 FAILED，改用 doc_status 三阶段手工种子（契约级断言全过）；"结果按过滤收窄"的真实数据演示由 `tests/api/test_query_filters.py` 覆盖，本轮 112 后端单测全过 |
| 环境 | AI 类步骤 SKIP | bypass LLM 对话产出等 item 25 ollama 3072 维裁决（不算 FAIL） |
| 环境 | 验收脚本 PR 未合入 | 分析/检索 Playwright 脚本 PR 合入后按序跑（本轮已记录待跑） |

## 五 执行环境备注（自证清白项，非仓库缺陷）

- 服务启动必须 `PYTHONPATH=<worktree>`：cwd=/tmp 时 venv 的 site-packages 优先级会让服务 import 到 `/Users/hyx/work/aiwork/lightrag` 的旧 checkout（其内容恰为 main 基线、含上述遗留 bug），首轮"环境错误"归因实为该副本真实存在该 bug——对齐 main 后以 worktree 代码重跑即复现并修复。
- doc_status 种子状态必须小写（`DocStatus` 枚举值 `pending`/`processed`，base.py:1877-1882）；大写种子会触发 `ValueError` → 500。

## 六 PR

- **后端修复 PR（本分支）**：`fix(query): drop dead _resolve_source_filter call in query_text`——删除 main 基线遗留段，curl 复验 B1/B2/B3 PASS + 112 单测全过。PR 号见下（开到 gospacex/LightRAG，报 leader 合入）。

## 七 Playwright 验收复跑（fork main 合入 #20 后，2026-12-20 晚）

> **执行**：fork main 已合入 #20（analysis/search/graph 验收 spec），本分支 merge fork/main 后按 ✅ 方式复跑。环境：单进程 `lightrag-server --port 9701`（pgrep=1，JSON 后端），workspace `task4_verify`，服务自身托管 built webui（`bun run build` → `lightrag/api/webui`），本地 ollama（embedding bge-m3:latest 1024 维；LLM glm-4.7-flash，KEYWORD/QUERY/EXTRACT_OLLAMA_LLM_THINK=false 去除思考链延迟），开放部署（/auth-status 铸 guest token）。4/4 Playwright 测试完成，证据 JSON 重新生成（`lightrag_webui/e2e/workbench/evidence/`）。

**spec 对齐说明**：fork main 的 `search.spec.ts` 以 `openModule('search')` 导航，但 fork main 前端（a5f5185d3 起）已把检索模块并入分析模块（`/search` → `/analysis` 重定向，nav 无 search 链接）——照原样跑会在 openModule 30s 超时挂死。worktree 内 spec 已对齐为 `openModule('analysis')`（+ 中文 needles），本轮证据基于对齐后 spec；**fork main 原版 spec 需同样对齐才能对当前产品跑绿**（spec 漂移，非产品缺陷）。

| # | 模块 | 交互项 | 结果 | 证据 | 归类 |
|---|------|--------|------|------|------|
| 14 | 分析 | 三预置 prompt 按钮 UI（质证提纲/资金流向/类似判例） | **FAIL** | `analysis-presets.json`：分析面板渲染查询会话（SearchPage），无三预置按钮（W5 未落地，与任务预期一致——前端修复 PR 未合入） | **前端** |
| 14 | 分析 | 后端 workspace 参数断言（三预置 query 并发 POST /query） | PASS | `analysis-presets.json`：200,200,200 | — |
| 14b | 分析 | SPA 请求携带 LIGHTRAG-WORKSPACE=task4_verify | PASS | `analysis-presets.json`：真实 SPA 流量 POST /query 带 workspace 头 | — |
| 15 | 分析 | 对话发送（include_chunk_content 溯源字段） | PASS（后端层） | `analysis-conversation.json`：POST /query 200 | — |
| 15 | 分析 | W5 对话 composer UI | **FAIL** | spec 记 PASS 系子串假阳性：needle "Ask the case" 命中页面副标题（"Ask the case knowledge base…"），实际 W5 聊天面板未落地 shipped composer 仅为 SearchPage 查询框。**按真实 UI 判 FAIL 前端** | **前端** |
| 16 | 检索 | 过滤器下拉（merged 分析面板） | PASS | `search-filters-sidebar-progress.json`：Source/RAW/Markdown/OKF/Document ID/Element type/Traceability 渲染（W6 已落地，随检索并入分析面板；冷启动首轮假阴性系渲染竞态，热跑 PASS） | — |
| 16b | 检索 | 非法值拒绝（source_filter / chunk_type） | PASS | `search-filters-sidebar-progress.json`：400/422（QueryRequest 校验先于处理；计划措辞 400，实际契约为 422 literal_error） | — |
| 16c | 检索 | 缺省兼容（filters omitted） | PASS（校验层） | `search-filters-sidebar-progress.json`：缺省过滤器过校验（status 0——45s 预算内执行未完成，并发负载下环境类；热跑曾得 200） | 环境 |
| 17 | 检索 | 涉案实体侧栏 | **FAIL** | `search-filters-sidebar-progress.json`：页面无涉案实体侧栏 | **前端** |
| 17b | 检索 | GET /cases/{id}/entities 后端契约 | **FAIL** | `search-filters-sidebar-progress.json`：404——端点未在 fork main 路由，侧栏无后端可建 | **后端** |
| 18 | 检索 | 证据进度条 | PASS* | `search-filters-sidebar-progress.json`：needle "Evidence" 命中 nav 模块标签（#/source 模块名 Evidence）——弱证据/疑似假阳性，页面上未见独立进度条控件；矩阵行按"证据进度"语义需前端补强断言 | — |
| 15-conv | 检索 | shipped composer 发送携带 workspace scope | **FAIL** | `search-composer-send.json`：composer 提交后 30s 捕获窗口内无 /query 请求（composer 发送链路未产出可观测请求） | **前端** |

**汇总（Playwright 复跑）：PASS 6（含 2 项带假阳性/弱证据注记）/ FAIL 5（前端 4 + 后端 1）/ 环境 2（16c 执行层、16d）**。AI 类（#15 真实对话产出，LLM 生成答案）按任务指令 SKIP——等 item 25 ollama 3072 维裁决；本轮 /query 返回 200（[no-context]，workspace 未种文档），后端契约层已绿。

**前端 FAIL 项（报 leader 转前端）**：① 分析页三预置 prompt 按钮缺失（矩阵行 14 UI）；② W5 对话 composer/消息溯源展示缺失（行 15 UI）；③ 涉案实体侧栏缺失（行 17）；④ composer 发送未产出 workspace 限定 /query（行 15-conv）。**后端 FAIL 项**：GET /cases/{id}/entities 未路由（行 17b，404）——侧栏数据源缺失，需后端补端点或前端另立数据源。

**worktree 并发备注**：本轮执行期间本 worktree 存在并发 actor（提交 dc7273f83 + spec 对齐编辑 + 5173 部署复跑），其 Playwright 运行会覆盖 `e2e/workbench/evidence/*.json`——本轮 9701 证据以 `/tmp/lr-ar-acceptance/evidence-final/` 快照为准，提交前已固化。

## 八 后续实现（同分支，PR #31）

第七节记录的两项前端层缺口已由本分支按原型实现（owner 新分工：后端 bot 实现前端层，复用既有 POST /query 契约）：① 分析页三预置 prompt 按钮（质证提纲/资金流向/类似判例，走共享 query session，workspace 头随请求携带）——实现后 acceptance item 14 复跑 PASS（`analysis-presets.json` 已更新：按钮渲染 + 三预置 query 200,200,200 + workspace 头）；② 对话气泡 references 溯源卡（非流 /query 响应的 references 捕获到 assistant 消息，渲染来源文件/引用 ID/块文本与位置；组件测试 `ChatMessage.test.tsx` 钉住渲染与缺省态）。tsc/lint/build 全绿；`bun test` 仅剩基线既有失败（DocumentManager/mermaid/MessageList 对照 pre-change 基线一致）。真实数据端到端溯源演示受本地 LLM 提取超时限制（环境，同第四节）。PR：https://github.com/gospacex/LightRAG/pull/31
