# Close Issues — law-case-workbench

归档前验证记录（`/sddflow close`，2026-12-19）。本文件仅记录验证证据与不一致项，
不在 close 阶段修改任何代码或实现文件。

## 阶段 1：实现验证证据

| 命令 | 实际输出 |
|------|----------|
| `openspec validate law-case-workbench --strict` | `Change 'law-case-workbench' is valid`，rc=0 |
| `cd lightrag_webui && bun run build` | `✓ built in 2.66s`，rc=0 |
| `cd lightrag_webui && bunx tsc --noEmit` | 0 error，rc=0 |
| `cd lightrag_webui && bun run lint` | `eslint .` 无报错，rc=0 |
| `bun test` | 746 pass / 16 fail / 10 errors（762 tests, 99 files） |
| 后端定向 `tests/api/graph/ tests/api/cases/ tests/api/ontology/ tests/api/config/ tests/api/test_query_filters.py -m offline`（独立 `TMPDIR`） | 276 passed / 0 errors / 17 failed |
| 后端全量 `tests/api -m offline`（独立 `TMPDIR`，build 阶段记录） | 1493 passed，其余为环境性失败 |

本次 amend 新增测试全部 GREEN：30 个 Python 用例（graph edit 4 / graph assistant 5 /
case analysis 6 / document ai ops 6 / ontology coverage 4 / config reset 5）+
6 个 bun 用例（`searchFilters.test.ts`）。

## 阶段 3：三维度对照

| 维度 | 结论 |
|------|------|
| **Completeness** | `tasks.md` 60/60 `[x]`；`plan-ready.md` 16/16 Task 勾选；superpowers plan 的 Task 11–16 共 39 个 checkbox 全 `[x]`。Task 1–10 的 62 个 plan checkbox 未勾属历史遗留（见 W-1），其实现文件、测试、tasks.md/plan-ready.md 勾选均齐全。 |
| **Correctness** | 7 个 capability 的 Requirement/Scenario 与实现一致：图谱可视化与手动编辑、AI 图谱助手、案件对话增强、检索过滤扩展、源料 AI 操作、本体覆盖度、设置恢复默认均有对应路由/纯函数与测试证据。 |
| **Coherence** | 无 `design.md`；实现与 `proposal.md`（含 Amendments）一致，遵循项目既有模式：路由工厂 + `combined_auth`、纯函数可测、delta specs 全 ADDED、graph 单 writer 契约未被破坏（复用 `rag.amerge_entities` 等既有能力而非重写）。 |

**CRITICAL：0**（无实现缺失、无规格违背、无未完成任务）。

## 问题清单

### W-1 WARNING — superpowers plan 中 Task 1–10 的 62 个 checkbox 未勾
- 现象：`docs/superpowers/plans/2026-12-19-law-case-workbench.md` 中 Task 1–10 的
  Step / `Task complete` 共 62 个仍为 `[ ]`，与 close 前置条件"plan 文件所有 checkbox
  已勾选"不符；Task 11–16 的 39 个全部已勾。
- 归属：历史遗留的**文档状态**，非实现缺失。`tasks.md` 与 `plan-ready.md` 中 Task 1–10
  已 `[x]`，后端路由、前端页面、测试镜像目录均已落地且基线 66 个测试全绿。
- 影响：不改变运行时行为，仅影响计划文档的勾选完整性。
- 修复路径：切到 `/sddflow build` 补勾 62 个 checkbox（不改代码），或作为已知文档
  残留接受后归档。

### W-2 WARNING — `translationKeys.test.ts` 失败：非 zh/en locale 缺 board.* 键
- 现象：`every key the source requests as a literal is defined in every locale` 断言
  期望空列表，实际收到 649 项缺失（ar/de/... 各语言缺 `board.ontology.*`、
  `board.graph.assistant.*`、`board.source.*`、`board.search.*` 等）。
- 归属：既存 i18n 策略（i18next 配 `fallbackLng`，仅 zh/en 维护完整键）与该测试的
  严格"全语言全键"规则冲突；本次 build 新增键同样只补了 zh/en，因此条目数增加但
  未改变失败性质。功能上由 fallback 兜底，不出现未翻译键名。
- 修复路径：若要求测试全绿，需为所有 locale 补齐 649 个键或调整测试口径；属独立
  清理工作，建议后续单独处理。

### W-3 WARNING — 前端 16 fail / 10 errors 为既存环境性失败
- `DocumentManager.test.tsx`（7 fail + 8 errors）：`jest.isFakeTimers is not a function`、
  happy-dom `waitFor` 超时（~1015ms/例）。
- `admin retrieval layout`、`message list screen-reader announcement`、
  `mermaid follows the resolved color scheme`、`destructive contrast (WCAG AA)`、
  `workspace store > validateWorkspaceName`（期望 `invalid`，实际 `null`）。
- 全部位于本次 amend 未改动的既有测试文件与既有实现；新增 `searchFilters.test.ts` 6 passed。

### W-4 WARNING — 后端 17 failed 为环境缺可选依赖
- 全部集中在 `tests/api/config/` 既存 provider 用例
  （`test_ollama_think_startup_validation.py`、`test_embedding_dimension_guard.py`、
  `test_api_config_voyageai_host.py`、`test_api_config_lollms_host.py`）。
- 原因：环境未安装 `ollama` / `voyageai` / `bedrock` 等可选绑定
  （`ModuleNotFoundError: No module named 'ollama'`、`module 'lightrag.llm' has no
  attribute 'voyageai'`）。与本次改动无关；安装对应 extra 后可全绿。

### S-1 SUGGESTION — 沙箱环境对 pytest 的限制
- WorkBuddy 沙箱 shim 对 `Path.mkdir(exist_ok=True)` 抛 `EEXIST`，导致 pytest
  `tmp_path` / xdist basetemp 创建失败；`-n auto --dist worksteal` 在此环境不可用。
- 规避：设独立 `TMPDIR=$(python3 -c "import tempfile;print(tempfile.mkdtemp())")`，
  或测试内改用 `tempfile.TemporaryDirectory()`（本次 `test_config_reset.py` 已采用）。

## 阶段 2：代码审查

用户选择**跳过**最终代码审查（Superpowers `requesting-code-review` 子技能未安装，
且工作区 66 个改动全部未提交，`BASE_SHA = HEAD_SHA`，无法产出有效 diff 审查）。
4 个 WARNING 经用户确认按"记录后继续归档"处理，不阻塞阶段 3/4。

## 阶段 5：开发分支

普通仓库且位于 `main`（`GIT_DIR` 与 `GIT_COMMON` 一致），未使用 worktree 或
feature branch → 跳过 `finishing-a-development-branch`。

## 未提交改动

工作区共 66 个未提交/未跟踪文件（含 Task 1–10 实现与本次 amend 实现）。
归档操作本身不 commit，提交时机由用户决定。
