# 实现计划：law-case-workbench

## 来源
- 提案：openspec/changes/law-case-workbench/proposal.md
- 设计：无（OpenSpec 判定无需独立 design.md，决策内联在 proposal.md）
- 规格：openspec/changes/law-case-workbench/specs/
- 任务：openspec/changes/law-case-workbench/tasks.md

## 实现步骤

### Task 1: 案件注册表
- [x] **任务完成**（与 superpowers plan `Task 1`、`tasks.md` 1.1 组同步勾选）
- 目标：进程级案件注册表（元数据 + 镜像统计字段），案件创建/删除联动 workspace 注册与注销
- 改动文件：创建 `lightrag/api/case_registry.py`；修改 `lightrag/api/lightrag_server.py`（挂载钩子）
- 验证方式：`tests/api/cases/test_case_registry.py` 全绿（注册表写入读、镜像刷新、busy 409 前置）

### Task 2: `/cases` 路由
- [ ] **任务完成**（与 superpowers plan `Task 2`、`tasks.md` 1.2 组同步勾选）
- 目标：案件列表/统计/详情/CRUD/timeline 六个端点
- 改动文件：创建 `lightrag/api/case_routes.py`；修改 `lightrag/api/lightrag_server.py`（include_router）
- 验证方式：`tests/api/cases/test_case_routes.py` 全绿（列表过滤、stats 聚合、status 编辑、删除 409 pin）

### Task 3: 文档扩展接口
- [ ] **任务完成**（与 superpowers plan `Task 3`、`tasks.md` 1.3 组同步勾选）
- 目标：/documents/stats、paginated 扩字段、okf_summary、preview、download、markdown、versions
- 改动文件：创建 `lightrag/api/document_ext_routes.py`；修改 `lightrag/api/routers/document_routes.py`（paginated 响应扩字段）
- 验证方式：`tests/api/cases/test_document_ext.py` 全绿（stats 聚合、扩字段兼容、okf_summary 无贡献文档零计数）

### Task 4: 检索过滤器参数
- [ ] **任务完成**（与 superpowers plan `Task 4`、`tasks.md` 1.4 组同步勾选）
- 目标：/query 增 source_filter + chunk_type（非法值 400），既有语义不变
- 改动文件：修改 `lightrag/api/routers/query_routes.py`（请求模型 + 过滤链路）
- 验证方式：`tests/api/test_query_filters.py` 全绿（过滤器生效、缺省向后兼容、chunk_type 非法 400）

### Task 5: 本体域路由
- [ ] **任务完成**（与 superpowers plan `Task 5`、`tasks.md` 1.5 组同步勾选）
- 目标：/ontology 六端点（classes/alignments/extract/export/concepts）
- 改动文件：创建 `lightrag/api/ontology_routes.py`；修改 `lightrag/api/lightrag_server.py`（include_router）
- 验证方式：`tests/api/ontology/test_ontology_routes.py` 全绿（分类树聚合、对齐建立、提取失败不留半成品、概念同名 409）

### Task 6: 用户与权限路由
- [ ] **任务完成**（与 superpowers plan `Task 6`、`tasks.md` 1.6 组同步勾选）
- 目标：/users CRUD + /permissions 矩阵
- 改动文件：创建 `lightrag/api/member_routes.py`；修改 `lightrag/api/lightrag_server.py`（include_router）
- 验证方式：`tests/api/cases/test_members.py` 全绿（成员 CRUD、角色枚举外 400）

### Task 7: 设置域路由
- [ ] **任务完成**（与 superpowers plan `Task 7`、`tasks.md` 1.7 组同步勾选）
- 目标：/config/test 连接探测 + /config/save 原子写回 .env（不热加载）
- 改动文件：创建 `lightrag/api/config_routes.py`、`lightrag/api/env_writer.py`；修改 `lightrag/api/lightrag_server.py`（include_router）
- 验证方式：`tests/api/config/test_config_routes.py` 全绿（原子写保留注释格式、失败保原文件、重启提示字段）

### Task 8: 前端接通
- [ ] **任务完成**（与 superpowers plan `Task 8`、`tasks.md` 1.8 组同步勾选）
- 目标：API 客户端扩展 + 七页真实数据接通
- 改动文件：修改 `lightrag_webui/src/api/lightrag.ts`、`lightrag_webui/src/stores/workspace.ts`；修改 `lightrag_webui/src/features/workspace/pages/*.tsx`（KanbanPage/SourcePage/GraphPage/AnalysisPage/SearchPage/OntologyPage/SettingsPage）
- 验证方式：`cd lightrag_webui && bun test && bunx tsc --noEmit && bun run lint` 全绿

### Task 9: 测试与文档
- [ ] **任务完成**（与 superpowers plan `Task 9`、`tasks.md` 1.9 组同步勾选）
- 目标：后端镜像目录测试 + 前端单测补齐 + 部署文档（单 worker 约束）
- 改动文件：创建 `tests/api/cases/__init__.py` 等镜像目录、`lightrag_webui/src/features/workspace/*` 相关纯逻辑单测；修改 `lightrag_webui/src/features/workspace/kanbanAggregation.ts`（补单测）、部署文档/README
- 验证方式：镜像目录 offline 测试通过；`bun test` 通过；部署文档含单 worker 约束

### Task 10: 整体验证
- [ ] **任务完成**（与 superpowers plan `Task 10`、`tasks.md` 2 组同步勾选）
- 目标：验收标准逐条验证 + openspec validate + 全量检查
- 改动文件：无新代码（仅勾选与记录）
- 验证方式：验收清单逐条 PASS；`openspec validate law-case-workbench --strict`；`./scripts/test.sh tests/api -m offline -n auto --dist worksteal`；前端 bun test/tsc/lint 全绿
