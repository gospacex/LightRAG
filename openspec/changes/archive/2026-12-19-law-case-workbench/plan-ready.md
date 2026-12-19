# 实现计划：law-case-workbench

## 来源
- 提案：openspec/changes/law-case-workbench/proposal.md
- 设计：无（OpenSpec 判定无需独立 design.md，决策内联在 proposal.md）
- 规格：openspec/changes/law-case-workbench/specs/（7 个 capability：case-management、config-settings、document-extensions、graph、ontology、platform-users、query-filters）
- 任务：openspec/changes/law-case-workbench/tasks.md

## 实现步骤

### Task 1: 案件注册表
- [x] **任务完成**（与 superpowers plan `Task 1`、`tasks.md` 1.1 组同步勾选）
- 目标：进程级案件注册表（元数据 + 镜像统计字段），案件创建/删除联动 workspace 注册与注销
- 改动文件：创建 `lightrag/api/case_registry.py`；修改 `lightrag/api/lightrag_server.py`（挂载钩子）
- 验证方式：`tests/api/cases/test_case_registry.py` 全绿（注册表写入读、镜像刷新、busy 409 前置）

### Task 2: `/cases` 路由
- [x] **任务完成**（与 superpowers plan `Task 2`、`tasks.md` 1.2 组同步勾选）
- 目标：案件列表/统计/详情/CRUD/timeline 六个端点
- 改动文件：创建 `lightrag/api/case_routes.py`；修改 `lightrag/api/lightrag_server.py`（include_router）
- 验证方式：`tests/api/cases/test_case_routes.py` 全绿（列表过滤、stats 聚合、status 编辑、删除 409 pin）

### Task 3: 文档扩展接口
- [x] **任务完成**（与 superpowers plan `Task 3`、`tasks.md` 1.3 组同步勾选）
- 目标：/documents/stats、paginated 扩字段、okf_summary、preview、download、markdown、versions
- 改动文件：创建 `lightrag/api/document_ext_routes.py`；修改 `lightrag/api/routers/document_routes.py`（paginated 响应扩字段）
- 验证方式：`tests/api/cases/test_document_ext.py` 全绿（stats 聚合、扩字段兼容、okf_summary 无贡献文档零计数）

### Task 4: 检索过滤器参数
- [x] **任务完成**（与 superpowers plan `Task 4`、`tasks.md` 1.4 组同步勾选）
- 目标：/query 增 source_filter + chunk_type（非法值 400），既有语义不变
- 改动文件：修改 `lightrag/api/routers/query_routes.py`（请求模型 + 过滤链路）
- 验证方式：`tests/api/test_query_filters.py` 全绿（过滤器生效、缺省向后兼容、chunk_type 非法 400）

### Task 5: 本体域路由
- [x] **任务完成**（与 superpowers plan `Task 5`、`tasks.md` 1.5 组同步勾选）
- 目标：/ontology 六端点（classes/alignments/extract/export/concepts）
- 改动文件：创建 `lightrag/api/ontology_routes.py`；修改 `lightrag/api/lightrag_server.py`（include_router）
- 验证方式：`tests/api/ontology/test_ontology_routes.py` 全绿（分类树聚合、对齐建立、提取失败不留半成品、概念同名 409）

### Task 6: 用户与权限路由
- [x] **任务完成**（与 superpowers plan `Task 6`、`tasks.md` 1.6 组同步勾选）
- 目标：/users CRUD + /permissions 矩阵
- 改动文件：创建 `lightrag/api/member_routes.py`；修改 `lightrag/api/lightrag_server.py`（include_router）
- 验证方式：`tests/api/cases/test_members.py` 全绿（成员 CRUD、角色枚举外 400）

### Task 7: 设置域路由
- [x] **任务完成**（与 superpowers plan `Task 7`、`tasks.md` 1.7 组同步勾选）
- 目标：/config/test 连接探测 + /config/save 原子写回 .env（不热加载）
- 改动文件：创建 `lightrag/api/config_routes.py`、`lightrag/api/env_writer.py`；修改 `lightrag/api/lightrag_server.py`（include_router）
- 验证方式：`tests/api/config/test_config_routes.py` 全绿（原子写保留注释格式、失败保原文件、重启提示字段）

### Task 8: 前端接通
- [x] **任务完成**（与 superpowers plan `Task 8`、`tasks.md` 1.8 组同步勾选）
- 目标：API 客户端扩展 + 七页真实数据接通
- 改动文件：修改 `lightrag_webui/src/api/lightrag.ts`、`lightrag_webui/src/stores/workspace.ts`；修改 `lightrag_webui/src/features/workspace/pages/*.tsx`（KanbanPage/SourcePage/GraphPage/AnalysisPage/SearchPage/OntologyPage/SettingsPage）
- 验证方式：`cd lightrag_webui && bun test && bunx tsc --noEmit && bun run lint` 全绿

### Task 9: 测试与文档
- [x] **任务完成**（与 superpowers plan `Task 9`、`tasks.md` 1.9 组同步勾选）
- 目标：后端镜像目录测试 + 前端单测补齐 + 部署文档（单 worker 约束）
- 改动文件：创建 `tests/api/cases/__init__.py` 等镜像目录、`lightrag_webui/src/features/workspace/*` 相关纯逻辑单测；修改 `lightrag_webui/src/features/workspace/kanbanAggregation.ts`（补单测）、部署文档/README
- 验证方式：镜像目录 offline 测试通过；`bun test` 通过；部署文档含单 worker 约束

### Task 10: 整体验证
- [x] **任务完成**（与 superpowers plan `Task 10`、`tasks.md` 2 组同步勾选）
- 目标：验收标准逐条验证 + openspec validate + 全量检查
- 改动文件：无新代码（仅勾选与记录）
- 验证方式：验收清单逐条 PASS；`openspec validate law-case-workbench --strict`；`./scripts/test.sh tests/api -m offline -n auto --dist worksteal`；前端 bun test/tsc/lint 全绿

## Amendments

### 2026-12-19: 对齐 `view/index.html` 原型，补齐图谱与分析/检索遗漏模块
- 原因：build 阶段对照原型复核，发现图谱页为一级模块却无规格/任务（AI 助手此前列为 v2 排除），分析页对话/涉案实体/证据进度、检索源料过滤与溯源开关、源料 AI 清洗与生成 OKF、本体覆盖度、设置恢复默认均未落入规格。
- 影响规格：新增 `graph`；就地扩展 `case-management`、`document-extensions`、`query-filters`、`ontology`、`config-settings`（基线为空，全部 ADDED）。
- 影响任务：`tasks.md` 追加 `## 4. Amendment`；本文件与 superpowers plan 同步追加 Task 11–16。
- 非目标：既有 1–10 实现与勾选不变；图谱助手仅单次指令→结构化操作；不引入 OKF 独立产物；不热加载配置；保持单 worker 约束。

## 追加实现步骤

### Task 11: 图谱可视化与手动编辑
- [x] **任务完成**（与 superpowers plan `Task 11`、`tasks.md` 4.1 组同步勾选）
- 目标：图谱页实体/关系可视化与计数、节点详情；连线/合并/编辑/删除/添加实体映射到 `/graphs` 变更端点，合并无悬空边
- 改动文件：创建 `lightrag/api/graph_edit_routes.py`；前端 `lightrag_webui/src/features/workspace/pages/GraphPage.tsx`
- 验证方式：`tests/api/graph/test_graph_edit.py` 全绿（合并重挂关系、编辑属性、增删节点）

### Task 12: AI 图谱助手
- [x] **任务完成**（与 superpowers plan `Task 12`、`tasks.md` 4.2 组同步勾选）
- 目标：`POST /graph/assistant` 自然语言→merge/edit/add/query 结构化图操作；失败不留半成品、可重试；单 worker 约束入部署文档
- 改动文件：创建 `lightrag/api/graph_assistant_routes.py`；前端 GraphPage 助手面板
- 验证方式：`tests/api/graph/test_graph_assistant.py` 全绿（解析编排、歧义报错、失败回滚）

### Task 13: 分析页对话增强
- [x] **任务完成**（与 superpowers plan `Task 13`、`tasks.md` 4.3 组同步勾选）
- 目标：预置 prompt 模板→`/query`（限定 workspace、溯源到 chunk）；`GET /cases/{case_id}/entities` 涉案实体；证据进度派生
- 改动文件：修改 `lightrag/api/case_routes.py`；前端 `AnalysisPage.tsx`
- 验证方式：`tests/api/cases/test_case_analysis.py` 全绿（prompt 限定 scope、实体列表、进度派生）

### Task 14: 检索过滤扩展
- [x] **任务完成**（与 superpowers plan `Task 14`、`tasks.md` 4.4 组同步勾选）
- 目标：`POST /query` 增 `doc_ids`（源料过滤）与 `include_chunk_content`（溯源模式），在既有链路叠加、缺省不变
- 改动文件：修改 `lightrag/api/routers/query_routes.py`；前端 `SearchPage.tsx`
- 验证方式：`tests/api/test_query_filters.py` 追加用例（doc_ids 过滤、溯源字段、向后兼容）

### Task 15: 源料 AI 操作
- [x] **任务完成**（与 superpowers plan `Task 15`、`tasks.md` 4.5 组同步勾选）
- 目标：`POST /documents/{id}/markdown/clean`（AI 清洗+版本记录）与 `POST /documents/{id}/okf/generate`（复用 scan pipeline 翻转 okf_ready），异步、失败不留半成品、可重试
- 改动文件：修改 `lightrag/api/document_ext_routes.py`；前端 `SourcePage.tsx`
- 验证方式：`tests/api/cases/test_document_ext.py` 追加用例（清洗写回+版本、生成翻转、失败无半成品）

### Task 16: 本体/设置细节与整体验证
- [x] **任务完成**（与 superpowers plan `Task 16`、`tasks.md` 4.6 组同步勾选）
- 目标：`GET /ontology/classes` 覆盖度派生统计；`POST /config/reset` 原子恢复默认；前端覆盖度卡与恢复默认按钮；Amendment 全量验收
- 改动文件：修改 `lightrag/api/ontology_routes.py`、`lightrag/api/config_routes.py`；前端 `OntologyPage.tsx`、`SettingsPage.tsx`
- 验证方式：验收清单逐条 PASS；`openspec validate law-case-workbench --strict`；后端镜像测试 + 前端 bun test/tsc/lint 全绿
