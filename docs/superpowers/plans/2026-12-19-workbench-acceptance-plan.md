# 案件工作台验收计划（verify-workbench-acceptance）

> **目的**：对已落地的 8 个工作台模块做真实环境联调验收——每个按钮、每个表单、每条 CRUD 链路、拖动效果，后端接口逐条对照，前后端字段对齐证明（方案一·按模块枚举）。
>
> **时间**：2026-12-19 | **环境**：现有部署实例（不可达回退本地单进程） | **范围**：已落地模块；round-2 未实现项单列不阻塞
>
> **执行人**：Orchestrator worker（本 PR 交付：计划文档 + Playwright 验收脚本 `lightrag_webui/e2e/workbench/{ontology,settings}.spec.ts` + 执行证据）

---

## 〇 前置条件

1. **部署实例在跑**（验收目标环境）。若不可达，回退方案 A：
   ```bash
   # 本地单进程回退（JSON 后端，单 worker——案件注册表/成员存储为进程级，多 worker 验收不成立）
   uvicorn lightrag.api.lightrag_server:app --port 9621   # 单 worker，--workers 不得 >1
   cd lightrag_webui && VITE_API_PROXY=true VITE_API_ENDPOINTS=/api,/documents,/query,/graphs,/graph,/health,/docs,/redoc,/openapi.json,/login,/auth-status,/auth/verify,/ui/customization,/static,/workspaces,/settings,/cases,/users,/permissions,/ontology,/config bun run dev   # 5173 代理到 9621（端点清单含工作台全部后端面；后端默认 LIGHTRAG_API_PREFIX 为空，路由挂根路径）
   ```
2. **单 worker 约束**：验收前必须确认运行实例为单 worker（gunicorn 无 `--workers N`），否则看板/用户数据为进程级状态，验收结论不成立。
3. **LLM key**：`.env` 已有可用 key → AI 类全链路；缺失 → AI 类降级（见下），不阻塞。
4. **验收人准备浏览器**：目标 URL 可达；浏览器 DevTools Network 面板可开（联调证据依赖）。

## 〇.1 证据方式说明

| 标记 | 含义 | 证据形式 |
|---|---|---|
| ✅ | Playwright 自动化（脚本 seed localStorage 跳过登录，UI 回显 + 网络请求体双断言） | 脚本输出 JSON（`lightrag_webui/e2e/results/*.json` + Playwright JSON reporter） |
| 🔍 | 手动清单（页面操作 + curl 直调接口对照） | curl 响应摘录（第四节记录表） |
| 🤖 | 真实 LLM 抽查（cA 类只验请求/响应/状态翻转） | LLM 产出摘要 |

**LLM key 缺失降级规则**：`POST /config/test`、timeline 抽取、AI 清洗/OKF 生成、图谱助手、分析对话全部降为 🔍（只验请求发出 + 响应结构 + 状态翻转）；🤖 抽查标 SKIP。

## 〇.2 本次实际执行环境（记录）

- 部署实例不可达（9621/5000 均无服务）→ **回退方案 A**：worktree 内单进程 uvicorn（JSON 后端，单 worker）+ `bun run dev` 代理。
- `.env` 未配置 LLM/embedding key → AI 类按降级规则执行；`POST /config/test` 预期 `llm.connected=false` / `embedding.connected=false`（该断言本身即"key 缺失降级"验收项）。
- 运行地址：`http://localhost:5173/workspace.html`（工作区入口，seed `LIGHTRAG-API-TOKEN` 跳过登录）。

---

## 一 验收矩阵

**通过标准**：全部 ✅/🔍 确定性项 PASS（环境类 SKIP 除外）+ 联调字段专表（第三节）全过。任一确定性项 FAIL → 验收不通过。

| # | 模块 | 前端交互项 | 后端接口 | 方式 |
|---|---|---|---|---|
| 1 | 看板 | 案件卡拖动到目标泳道 | `resolveLaneTransition` → scan/reprocess/clear | ✅ |
| 2 | 看板 | 案件下拉切换 + 泳道统计卡 | `GET /cases`、`GET /cases/stats` | ✅ |
| 3 | 看板 | 清空文档二次确认（确认/取消） | clear 文档动作 | ✅ |
| 4 | 案件 | 新建案件表单（title 必填、重复 409） | `POST /cases` | ✅ |
| 5 | 案件 | 案件详情编辑表单（status 枚举） | `PUT /cases/{id}` | ✅ |
| 6 | 案件 | 卡片点击进案件 + timeline 按钮 | `GET /cases/{id}`、`POST /cases/{id}/timeline` | 🔍 |
| 7 | 源料 | 上传（表单/拖入） | 既有 upload 链路 | ✅ |
| 8 | 源料 | 删除 / 预览 / 下载 / Markdown 页签 | `/documents/{id}/…` | ✅ |
| 9 | 源料 | OKF 卡片（有/无贡献两种态） | `GET /documents/{id}/okf_summary` | ✅ |
| 10 | 源料 | AI 清洗按钮 / AI 生成 OKF 按钮 | `POST …/markdown/clean`、`POST …/okf/generate` | 🔍 |
| 11 | 图谱 | 缩放/适应、节点点击详情 | `GET /graphs` | 🔍 |
| 12 | 图谱 | 连线/合并/编辑/删除/添加实体 | 图谱编辑端点 | 🔍 |
| 13 | 图谱 | AI 助手输入框 + 快捷操作 | `POST /graph/assistant` | 🔍+🤖 |
| 14 | 分析 | 三预置 prompt 按钮（质证提纲/资金流向/类似判例） | `POST /query`（workspace 限定） | ✅ |
| 15 | 分析 | 对话发送 + 溯源展示（chunk 级） | `POST /query`（include_chunk_content） | 🔍 |
| 16 | 分析 | 涉案实体侧栏 + 证据进度条 | `GET /cases/{id}/entities` | ✅ |
| 17 | 检索 | 来源/类型/源料下拉 + 溯源开关 | `POST /query`（source_filter/doc_ids/chunk_type） | ✅ |
| 18 | 检索 | 非法过滤器 → 页面错误提示 | `POST /query` 非法值 → 4xx | ✅ |
| 19 | 本体 | AI 提取按钮 | `POST /ontology/extract` | 🔍 |
| 20 | 本体 | 新增概念表单（空名拒绝、同名 409、成功回显） | `POST /ontology/concepts` | ✅ |
| 21 | 本体 | 建立对齐表单 | `POST /ontology/alignments` | ✅ |
| 22 | 本体 | 导出 + 覆盖度卡 | `GET /ontology/export`、`GET /ontology/classes` stats | ✅ |
| 23 | 设置 | 连接测试按钮 | `POST /config/test` | 🔍 |
| 24 | 设置 | 保存表单 + 重启提示回显 | `POST /config/save` | ✅ |
| 25 | 设置 | 恢复默认按钮 + 重启提示 | `POST /config/reset` | ✅ |
| 26 | 设置 | users 增改表单（非法 role 400） | `POST /users`、`PUT /users/{id}` | ✅ |
| 27 | 设置 | 权限矩阵开关 | `GET/PUT /permissions` | ✅ |

---

## 二 模块明细

> 每个交互项 = 正向（页面操作成功）+ 反向（接口直调错误码：4xx）。🔍 项：手工操作后记录请求→真实响应→页面表现。

### 1. 看板（KanbanPage）

| 交互 | 正向断言 | 反向断言 |
|---|---|---|
| 案件卡拖动 → 目标泳道 | ① 目标泳道出现该案件卡 ② 泳道计数变化 ③ Network 面板：对应 action 请求发出（scan/reprocess/clear）④ 看板统计卡刷新 | 拖到 counts 不可达的泳道 → toast 提示（informational，无请求） |
| 案件下拉切换 | 切换后页面 data 上下文变为该案件（`WorkspaceSwitcher`） | — |
| 泳道统计卡 | 统计卡数字 = `GET /cases/stats` 的 total/四态计数 | — |
| 清空文档（确认/取消） | 确认 → 文档清空生效；取消 → 无变化无请求 | pipeline busy 时 → 409 提示，文档保留 |

### 2. 案件 CRUD（case_routes）

| 交互 | 正向断言 | 反向断言 |
|---|---|---|
| 新建案件表单 | 提交 → 卡片出现在看板；响应 `case_id` == workspace 名；`GET /cases` 含新案件 | title 空 → Pydantic 422（仓库统一约定）；重复 workspace → 409 |
| 详情编辑表单 | PUT status → 响应回显新状态；看板泳道移动卡片 | 非法 status → 400；不存在 id → 404 |
| 删除案件 | DELETE → 看板卡片消失；workspace 注销 | pipeline busy → 409，记录与 workspace 保留 |
| timeline | POST → 返回时间线（LLM） | 不存在 → 404 |

### 3. 源料（SourcePage）

| 交互 | 正向断言 | 反向断言 |
|---|---|---|
| 上传 | 上传后列表出现新文档，统计卡 total+1 | — |
| 删除 | 删除后列表消失 | — |
| 预览 / 下载 | 预览显示内容；下载有 attachment 头且列表不减少（download 不删除） | 不存在 doc → 404 |
| Markdown 页签 | 显示 markdown 正文 | 无 markdown → 回退内容摘要 |
| OKF 卡片 | 有贡献：实体/关系/片段/置信度；无贡献：显示"等待 AI 转换…" | 不存在 doc → 404 |
| AI 清洗 | POST clean → 版本记录新增 kind=ai-clean | 失败 → 无半成品（状态不变） |
| AI 生成 OKF | POST okf/generate → 202 + task_id；完成后 okf_summary okf_ready=true | 失败 → 无半成品 |

### 4. 图谱（GraphPage）

| 交互 | 正向断言 | 反向断言 |
|---|---|---|
| 缩放/适应/节点详情 | 节点点击 → 详情面板显示属性 | — |
| 连线/合并/编辑/删除/添加实体 | 操作后 `GET /graphs` 反映变更；合并无悬空边 | 合并不存在实体 → 404/400 |
| AI 助手 | 指令 → 结构化操作 + 结果回显；歧义指令报错；失败可重试且图不变 | — |

### 5. 分析（AnalysisPage）

| 交互 | 正向断言 | 反向断言 |
|---|---|---|
| 三预置 prompt 按钮 | 各按钮点击 → 对话区出现该 prompt 的 query，`workspace` 参数限定当前案件 | — |
| 对话发送 + 溯源 | 响应含 chunks 溯源（include_chunk_content=true） | — |
| 涉案实体侧栏 | 实体列表来自 `GET /cases/{id}/entities`，含角色/类型标注 | 不存在案件 → 404 |
| 证据进度条 | 进度 = uploaded_count + ai_analysis_ratio 派生 | — |

### 6. 检索（SearchPage）

| 交互 | 正向断言 | 反向断言 |
|---|---|---|
| 过滤器下拉 + 溯源开关 | 请求体含 source_filter/doc_ids/chunk_type/include_chunk_content；结果按过滤收窄 | 非法 source_filter/chunk_type → 4xx + 页面错误提示 |
| 缺省兼容 | 不带过滤器 → 与基线行为一致 | — |

### 7. 本体（OntologyPage）

| 交互 | 正向断言 | 反向断言 |
|---|---|---|
| AI 提取 | 成功后分类树更新（source=extracted）；失败旧树保留（无半成品） | 运行中不可重复触发 → 409（force=true 可重触发） |
| 新增概念 | 概念出现在 `GET /ontology/concepts`；响应 `data.name` 回显 | 同名 → 409；空名/空白 → 422（Pydantic 字段校验，仓库统一约定，见第四节偏差说明） |
| 建立对齐 | 对齐列表含新条目 + similarity ∈ [0,1] + similarity_method | 重复对 → 409；缺 concept_a/b → 422 |
| 导出 / 覆盖度卡 | 导出响应 attachment 头 + JSON 含 class_tree/alignments/atomic_concepts；覆盖度卡数字与 `GET /ontology/classes` 一致 | — |

### 8. 设置（SettingsPage）

| 交互 | 正向断言 | 反向断言 |
|---|---|---|
| 连接测试 | `POST /config/test` → llm/embedding 各含 connected/latency_ms/model/error；key 缺失 → connected=false（降级） | 500 兜底在路由内（env 写失败 → 500 + message） |
| 保存表单 | `POST /config/save` → `restart_required=true` 回显；`.env` 磁盘写入 updated_keys，既有键保留 | 空/非法 settings 值 → 422（Pydantic 字段校验，仓库统一约定）/ 500 |
| 恢复默认 | `POST /config/reset` → `.env` 恢复 env.example 默认值 + restart_required=true | — |
| users 增改 | POST → 201 回显 MemberResponse；PUT → 回显新 role/case_count | 非法 role → 400；不存在 id → 404（**无 DELETE /users 端点，删除场景见第四节**） |
| 权限矩阵 | PUT /permissions → 回显 permissions/roles/features；UI 开关翻转 | 非法 matrix（未知 role/feature）→ 400 |

---

## 三 联调字段专表（前后端字段对齐断言）

| 链路 | 请求体关键字段 | 响应关键字段 | UI 断言 |
|---|---|---|---|
| 新建案件 | `case_id, title, case_number, status, deadline, lead_lawyer, amount` | `case_id, title, status, uploaded_count, case_number…` | 看板案件卡 +1 |
| 状态编辑 | `status`（CASE_STATUSES 枚举值） | 回显新 status | 泳道移动 |
| OKF 卡片 | — | `okf_ready, entity_count, relation_count, knowledge_chunk_count, confidence` | 卡片渲染或"等待 AI 转换…" |
| 检索过滤 | `source_filter, doc_ids, chunk_type, include_chunk_content` | `filtered_doc_ids`/收窄结果 | 结果数量变化 |
| 非法过滤 | `source_filter=bogus` | 4xx + detail | 页面错误 toast |
| 保存设置 | `config{KEY: value}` | `success, restart_required=true, updated_keys` | 重启提示出现 |
| 恢复默认 | — | `success, restart_required=true, updated_keys` | 同上 |
| 新增概念 | `name` | `status=success, message, data.name` | 概念出现在列表 |
| 建立对齐 | `concept_a, concept_b` | `data.id, data.concept_a/b, data.similarity ∈ [0,1], data.similarity_method` | 列表新增条目 |
| users 增 | `name, email, role, assigned_cases` | `id, name, email, role, case_count, online, created_at` | 列表新增 |
| 权限矩阵 | `permissions{role: {feature: bool}}` | `permissions, roles, features`（ echoing request cells） | 开关回显 |
| AI 清洗 | doc_id | 202/版本记录 `kind=ai-clean` | 页面成功提示 |
| 图谱助手 | `instruction` | `operation, kept/merged, merged_attributes` | 助手面板结果 |

---

## 四 结果记录

### 4.1 验收判定

| 类别 | 判定 |
|---|---|
| PASS | ✅/🔍 项全部通过（环境类 SKIP 除外）+ 第三节全过 |
| FAIL | 任一确定性项 FAIL：FAIL 项必须归类（前端/后端/环境）后才算记录完毕 |
| 环境类 SKIP | 单 worker 缺失、LLM key 缺失、部署实例不可达——不算 FAIL |

### 4.2 记录模板与实际记录（本次执行结果）

```markdown
| # | 模块 | 交互项 | 方式 | 结果 | 证据 | 归类 |
|---|------|--------|------|------|------|------|
```

**执行结果（首轮 2026-12-20：fork main 当时本体页/设置页为只读壳；复跑 2026-12-20（合并 fork main PR #17 后：本体页接线完成，概念/对齐表单与连接测试按钮已上线，UI 探针改双语并加渲染等待）——两轮 Playwright 均 8/8 测试通过；第三轮 2026-12-20（同步 fork main PR #18 后复测）：env 基线冲突环境故障恢复后 row 23 连接测试因 `_probe_llm` 无界等待挂起——已修探测超时（见 §4.4），修复后终跑 8/8 通过（1.6m）；第四轮 2026-12-20（fork main 合入探测修复 PR #22 + #23-#33 后复测，基座 981845e2e）：设置 spec 5/5 + 本体 spec 3/3 通过（13/13）——rows 24-27 前端层 UI 仍 FAIL（PR #23-#33 未触及设置/users/权限前端，结论不变），后端层全部 PASS，PR #22 探测修复回归确认。证据 JSON 见 `lightrag_webui/e2e/results/`，当前结论以下表为准）：**

| # | 模块 | 交互项 | 方式 | 结果 | 证据 | 归类 |
|---|------|--------|------|------|------|------|
| 20 | 本体 | 新增概念：成功回显 + 列表可见（后端 + 表单 UI 均在） | ✅ | PASS | `ontology-concepts.json` | — |
| 20 | 本体 | 新增概念：空名拒绝（422） | ✅ | PASS | `ontology-concepts.json` | — |
| 20 | 本体 | 新增概念：同名 409 | ✅ | PASS | `ontology-concepts.json` | — |
| 20 | 本体 | 新增概念表单 UI（首轮 FAIL：页面未提供；复跑 PASS：PR #17 已接线） | ✅ | PASS | `ontology-concepts.json`（`ui_form_present: true`） | — |
| 21 | 本体 | 建立对齐：similarity/method/列表回显（后端 + 表单 UI 均在） | ✅ | PASS | `ontology-alignments.json` | — |
| 21 | 本体 | 建立对齐：重复对 409 | ✅ | PASS | `ontology-alignments.json` | — |
| 21 | 本体 | 建立对齐：缺字段 422 | ✅ | PASS | `ontology-alignments.json` | — |
| 21 | 本体 | 建立对齐表单 UI（首轮 FAIL；复跑 PASS：PR #17 已接线） | ✅ | PASS | `ontology-alignments.json`（`ui_form_present: true`） | — |
| 22 | 本体 | 导出 attachment + 三内容段 + 覆盖度 stats（后端 + 分类树卡 UI 均在） | ✅ | PASS | `ontology-export.json` | — |
| 22 | 本体 | 覆盖度卡 UI（首轮 FAIL；复跑 PASS：分类树 + 实体计数行在页面渲染） | ✅ | PASS | `ontology-export.json`（`ui_card_present: true`） | — |
| 23 | 设置 | 连接测试：llm/embedding 块完整（后端 + 按钮 UI 均在） | ✅ | PASS | `settings-config-test.json` | — |
| 23 | 设置 | LLM key 缺失降级（connected=false） | ✅ | SKIP | `settings-config-test.json`（环境类，本地 ollama 无模型，非 FAIL） | 环境 |
| 23 | 设置 | 连接测试按钮 UI（首轮 FAIL；复跑 PASS：LLM 页签"连接测试"按钮在） | ✅ | PASS | `settings-config-test.json`（`ui_button_present: true`） | — |
| 24 | 设置 | 保存：restart_required + updated_keys 回显 + `.env` 写入 | ✅ | PASS（后端层） | `settings-save.json` | — |
| 24 | 设置 | 保存：空 settings key 被拒 | ✅ | PASS（422，修复后） | `settings-save.json` | — |
| 24 | 设置 | 保存表单 UI（部署页未提供） | ✅ | FAIL | `settings-save.json`（`ui_form_present: false`） | 前端 |
| 25 | 设置 | 恢复默认：`.env` 恢复 + restart 提示 | ✅ | PASS（后端层） | `settings-reset.json` | — |
| 25 | 设置 | 恢复默认按钮 UI（部署页未提供） | ✅ | FAIL | `settings-reset.json`（`ui_button_present: false`） | 前端 |
| 26 | 设置 | users 增：201 回显 MemberResponse | ✅ | PASS（后端层） | `settings-users.json` | — |
| 26 | 设置 | users 增：非法 role 400 | ✅ | PASS | `settings-users.json` | — |
| 26 | 设置 | users 改：PUT 回显新 role | ✅ | PASS（后端层） | `settings-users.json` | — |
| 26 | 设置 | users 改：不存在 id 404 | ✅ | PASS | `settings-users.json` | — |
| 26 | 设置 | users 表单 UI（members 页签仍为只读壳，无表单） | ✅ | FAIL | `settings-users.json`（`ui_form_present: false`） | 前端 |
| 27 | 设置 | 权限矩阵：GET 回显 + PUT 翻转回显 | ✅ | PASS（后端层） | `settings-permissions.json` | — |
| 27 | 设置 | 权限矩阵：未知 role 400 | ✅ | PASS | `settings-permissions.json` | — |
| 27 | 设置 | 权限矩阵开关 UI（部署页未提供） | ✅ | FAIL | `settings-permissions.json`（`ui_matrix_present: false`） | 前端 |

（行 1–19 看板/案件/源料/图谱/分析/检索/设置的其余交互项由任务分发方另行执行或属 🔍/🤖 方式，不在本表。）

### 4.3 已知未实现（不在本轮验收范围，仅记录）

- **案件归档端点**：`POST /cases/{id}/archive`、`POST /cases/{id}/archive/restore`（round-2 设计：`docs/design/law-case-workbench-gap-round2-design.md` §1，设计确认未落地）
- **PUT 文档 Markdown 编辑**：律师修正转换结果的编辑通道（同上设计 §2，未落地）
- **users 删除端点**：`DELETE /users/{id}`（验收执行期间发现：member_routes 只提供 GET/POST/PUT，删除不在本轮已落地接口集，round-2 设计文档亦未覆盖——若需要，另立设计）

### 4.4 与 brainstorming 预期的偏差（验收执行期间确认，均非阻塞）

- 空 concept 名返回 **422**（FastAPI/Pydantic 字段校验，仓库统一约定：案件 title 空同为 422，case 路由离线测试亦钉 422），brainstorming 计划的"空名 400"表述按仓库约定修正为 422。
- `POST /config/test` 的 `_probe_llm`/`_probe_embedding` 曾被上界缺失：配置的 key 有效但网络不可达时，探测一直等到 provider 客户端自身超时（可达 240s），Playwright 150s 超时挂起——验收发现的**后端缺陷**，已修：两探测包 `asyncio.wait_for(PROBE_TIMEOUT_SECONDS=30s)`，超时按结构化失败返回（回归 pin：`test_config_routes.py::test_connection_test_probes_are_bounded_by_a_timeout`）。
- 环境层脚枪（记录）：`POST /config/reset` 把 `.env` 恢复为 env.example 默认值，若部署基线 embedding 模型与 env.example 默认不同，第三轮重启后端会撞"recorded embedding baseline differs"启动门禁。每轮验收跑完须把 `.env` 的 EMBEDDING_MODEL/EMBEDDING_DIM 恢复部署基线（`3-small/1536`），重启前再跑测试不受影响（写发生在运行中的进程上）。
- 本体页交互式表单缺失曾是前端层缺口（首轮 FAIL，见 §4.2 首轮行），合并 fork main PR #17 后复跑 PASS；**剩余前端层缺口仅为设置页**：LLM 页签只读展示 + 连接测试按钮（已接线），但保存表单/恢复默认按钮/users 表单/权限矩阵开关仍缺（members/permissions 页签为只读壳）——不影响后端契约验收，证据已拆分层记录，转前端修复清单。
- `POST /config/save` 对空 settings key 无校验直接返回 200（会把 `=x` 写进 `.env` 形成非法行）——验收执行发现的**后端缺陷**，已修复：`ConfigSaveRequest._reject_blank_keys` Pydantic 校验器拒绝空/空白 key（422），回归 pin：`tests/api/config/test_config_routes.py::test_save_rejects_blank_keys`。
