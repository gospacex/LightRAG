# Close Issues — add-similar-case-lookup

**Close date:** 2026-12-21
**Branch:** gospacex/fix-workbench-native-interface-reuse
**Commits:** 94d7f3ebc（双源代理）, 7aff5808e（discovery 参数修复）, 0d1400c12（前端面板）, 7d998ac2f（测试与验收门禁）, 6bf8dee13（三文档 checkbox 同步）, 056fb6be0（spec 措辞对齐）

## 验证记录（阶段 1，close 阶段实际运行）

- 后端：`./scripts/test.sh tests/api/similar_cases -m offline` → **7 passed in 0.47s**
- 前端：`cd lightrag_webui && bun test src/features/workspace/pages/SearchPage.test.tsx src/features/workspace/similarCases.test.ts src/locales/translationKeys.test.ts` → **13 pass / 0 fail**
- `bun x tsc --noEmit` → exit 0；`bun run lint` → exit 0（全程从 lightrag_webui/ 运行，遵守 CWD 规则）
- `openspec validate add-similar-case-lookup --strict` → valid
- 全套 `bun test` 基线：885 pass / 19 fail，失败全部集中于四个预先存在的环境性套件（DocumentManager、mermaid、message-list、admin-layout），与本变更无关；变更相关套件（features/workspace 169 pass / 0 fail）全绿。

## 规格一致性（阶段 3）

- Completeness：tasks.md 全部 `[x]`；plan 文件全部 `[x]`（24 checked / 0 unchecked）；plan-ready.md 全部 `[x]`；每条需求有实现证据（终审报告 R1–R7 逐项 PASS/CONCERN）。
- Correctness：实现与 Requirement/Scenario 一致；R4 终审 CONCERN 为预先声明项，已在 close 阶段以 spec 措辞对齐解决（`get_sub_domains`→`list_domains`；AnySearch 未配置仍匿名发请求，如实反映 meta，commit 056fb6be0）。
- Coherence：无 design.md；代码遵循 proposal.md 与 config_routes/ontology_routes 既有模式（路由工厂、`_saved_env_value`、`tools/call` JSON-RPC）。

## 非阻塞 findings（记录留痕，不修代码）

| 等级 | 内容 | 建议 |
|------|------|------|
| MEDIUM | AnySearch 不可解析 envelope 时报 `ok/0` 而非 `error`（Devnors 路径因 json 解析异常报 error），两源口径不一致；仅影响 meta 语义，不违反「永不 5xx」 | close 阶段不动代码；后续可补 docstring 注明宽容分支或统一改 error 分支 |
| LOW | `_resolve_workspace(request)` 返回值仅用于 fail-closed 校验，读起来像死代码 | 可读性优化，不阻塞 |
| LOW | cite 链残留：insertText 成功而 scan 失败时文档停留 pending（doc list 可见、不进图谱）——原生链路固有中间态，符合「KB 不变」 | 建议 citeCase 注释写明该 residue |
| LOW | `scanNewDocuments()` 兜底分支在 workspace 为空时打 server 默认 workspace；分析页深链已强制采纳 workspace，实际不可达 | 备案即可 |

## 审查记录

- Spec Reviewer：R1 PASS、R2 PASS、R3 PASS、R4 PASS（措辞对齐后）、R5 PASS、R6 PASS、R7 PASS；终审裁决 READY_FOR_CLOSE。
- 代码质量：Task 1 修复提交 7aff5808e（MEDIUM 修复：discovery 参数透传 + 测试卫生）；Task 2 质量审查结论延迟未送达，可疑点均已直接核查为可选项；Task 3 质量审查无 CRITICAL/HIGH。
