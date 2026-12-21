# 实现计划：add-similar-case-lookup

## 来源
- 提案：openspec/changes/add-similar-case-lookup/proposal.md
- 设计：无（OpenSpec 判定无需独立 design.md，决策内联在 proposal.md）
- 规格：openspec/changes/add-similar-case-lookup/specs/similar-case-lookup/spec.md
- 任务：openspec/changes/add-similar-case-lookup/tasks.md

## 实现步骤

### Task 1: 后端路由与双源客户端

- [x] **任务完成**（与 superpowers plan `Task 1`、`tasks.md` 后端组同步勾选）
- 目标：`similar_cases_routes.py`（POST /analysis/similar-cases）+ Devnors 客户端（Bearer、15s、归一化）+ AnySearch 客户端（legal 垂直域、key 可空）+ 并发扇出、单源 200 隔离、unconfigured 不发网络、空 query 422
- 改动文件：创建 `lightrag/api/similar_cases_routes.py`；修改 `lightrag/api/lightrag_server.py`（挂载路由，与 analysis/ontology 同模式）
- 验证方式：`tests/api/similar_cases/` 全绿（双源归一 / 单源失败隔离 / unconfigured / 401 摘要 / 422 / sources 单边）

### Task 2: 前端分析页面板

- [x] **任务完成**（与 superpowers plan `Task 2`、`tasks.md` 前端组同步勾选）
- 目标：SearchPage 内嵌类案参考区（表单 + 双栏 + meta 状态）；`similarCases.ts` 自动带入纯函数；「引用为类案证据」走原生 `/documents/text` + `/documents/scan`（toast、KB 不变）；12 locale i18n
- 改动文件：创建 `lightrag_webui/src/features/workspace/similarCases.ts`；修改 `lightrag_webui/src/features/workspace/pages/SearchPage.tsx`、`lightrag_webui/src/api/lightrag.ts`；修改 `lightrag_webui/src/locales/*.json`（12 个）
- 验证方式：colocated bun tests 全绿；`bunx tsc --noEmit`；`bun run lint`；translationKeys.test 通过

### Task 3: 测试补齐与验收

- [x] **任务完成**（与 superpowers plan `Task 3`、`tasks.md` 测试与门禁组同步勾选）
- 目标：镜像目录 offline 测试 + 前端 colocated 单测 + 验收标准逐条验证 + openspec validate 复核
- 改动文件：创建 `tests/api/similar_cases/__init__.py`、`tests/api/similar_cases/test_similar_cases_routes.py`、`lightrag_webui/src/features/workspace/similarCases.test.ts`、`lightrag_webui/src/features/workspace/pages/SearchPage.test.tsx`
- 验证方式：`./scripts/test.sh tests/api/similar_cases -m offline`；`cd lightrag_webui && bun test && bunx tsc --noEmit && bun run lint`；`openspec validate add-similar-case-lookup --strict`
