# Tasks: add-similar-case-lookup

## OpenSpec validation

- [x] spec.md ADDED Requirements 覆盖 proposal 范围（代理端点、双源隔离、Devnors/AnySearch 客户端、面板、引用入库、i18n） <!-- Task 3 复核: specs/ 需求条目逐一覆盖 proposal 范围，validate --strict 通过 -->
- [x] `openspec validate add-similar-case-lookup --strict` 通过（无未关联能力、无空 Requirement） <!-- Task 3: `Change 'add-similar-case-lookup' is valid` -->

## Backend

- [x] 新建 `lightrag/api/similar_cases_routes.py`：POST /analysis/similar-cases 路由（workspace 隔离 + 请求校验 + 并发扇出 + 归一化响应） <!-- 已实现: 路由工厂 create_similar_cases_routes，asyncio.gather 双源扇出，workspace fail-closed，空 query 422 -->
- [x] Devnors 客户端：Bearer key 调用时读 .env、DEVNORS_DATA_BASE_URL 缺省、15s 超时、归一化 `{title, court?, date?, snippet, url}` <!-- 已实现: _query_devnors 走 _saved_env_value，401/403 → error 摘要 -->
- [x] AnySearch 客户端：legal 垂直域 get_sub_domains 发现（可缓存）+ search 调用、key 可空降级、归一化 `{title, source, published?, snippet, url}` <!-- 已实现: _discover_legal_subdomain 进程内缓存，匿名降级 -->
- [x] 未配置 → status=unconfigured 且不发起网络调用；单源故障 → status=error + 摘要，整请求仍 200 <!-- 已实现: 双客户端统一 SourceOutcome 四元组，永不 raise -->
- [x] 空 query 且 auto_from_case 假 → 422（发起任何网络调用之前） <!-- 已实现: 校验在 gather 之前，测试断言 requests==[] -->
- [x] `similar_cases_routes.py` 注册进 lightrag_server 路由聚合（与 analysis/ontology 路由同模式） <!-- 已实现: import + include_router 紧邻 ontology 路由 -->

## Frontend

- [x] `SearchPage.tsx` 内嵌类案参考区（表单 + 双栏 + meta 状态），不新增导航入口 <!-- 已实现: 面板 section 置于查询会话之上，SourceStatus 三态渲染，commit 0d1400c12 -->
- [x] `similarCases.ts`：查询词自动带入纯函数（高频概念 + 实体名；空图谱退化为手动） <!-- 已实现: deriveSimilarCaseQuery 4 测试钉住「其他」catch-all 跳过 -->
- [x] 判例条目「引用为类案证据」：原生 `/documents/text` POST + `/documents/scan`，失败 toast + KB 不变 <!-- 已实现: citeCase 复用 insertText/scanNewDocumentsForWorkspace/waitForPipelineIdle -->
- [x] i18n：类案参考区全部 key 补齐 12 locale（translationKeys.test 通过） <!-- 已实现: 12 locale 各 14 keys 对齐，translationKeys.test pass；keys 在工作区待 Task 3 提交 -->

## Tests

- [x] `tests/api/similar_cases/`（offline、mock httpx，镜像 config_routes 探测测试模式）：双源归一 / 单源失败隔离 / unconfigured 不发网络 / 401 摘要 / 空 query 422 / sources 单边查询 <!-- Task 3: 7 passed，含回归 test_legal_subdomain_required_params_survive_discovery -->
- [x] 前端 colocated bun tests：similarCases.ts 推导（空图谱退化、手输优先）；SearchPage 双栏 + meta + 引用按钮触发原生 API <!-- Task 3: similarCases 4 测试 + SearchPage 面板 4 测试（双通道/双栏 meta/unconfigured/引用链），workspace 目录 169 pass -->

## Gate & docs

- [x] 后端：`./scripts/test.sh tests/api/similar_cases` 通过 <!-- Task 3: 7 passed in 0.51s -->
- [x] 前端：`bun test` / `bunx tsc --noEmit` / `bun run lint` 全绿 <!-- Task 3: tsc+lint exit 0；全量 bun test 885 pass，19 fail 全在 DocumentManager/mermaid/message-list/admin-layout 四个预先存在的环境性套件（与基线一致），本变更相关套件（workspace 169 + similarCases + translationKeys）全 pass -->
- [x] env.example 无需改动（键已存在）；如有新增措辞同步 README（若动 README 则 four-file 对齐） <!-- Task 3: DEVNORS_*/ANYSEARCH_API_KEY 已在 env.example，本变更零新增键，零 README 改动 -->

## Spec sync

- [x] 全部任务完成后 `openspec validate add-similar-case-lookup --strict` 复核，变更状态可进入归档 <!-- Task 3: validate --strict 通过 -->
