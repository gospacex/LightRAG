# 案件工作台验收计划（verify-workbench-acceptance）

> **目的**：对已落地的 8 个工作台模块做真实环境联调验收——每个按钮、每个表单、每条 CRUD 链路、拖动效果，后端接口逐条对照，前后端字段对齐证明（方案一·按模块枚举）。
>
> **时间**：2026-12-19 | **环境**：现有部署实例（不可达回退本地单进程） | **范围**：已落地模块；round-2 未实现项单列不阻塞

---

## 〇 前置条件

1. **部署实例在跑**（验收目标环境）。若不可达，回退方案 A：
   ```bash
   # 本地单进程回退（JSON 后端，单 worker——案件注册表/成员存储为进程级，多 worker 验收不成立）
   uvicorn lightrag.api.lightrag_server:app --port 5000   # 单 worker，--workers 不得 >1
   cd lightrag_webui && bun run dev                       # 或 bun run build 后 preview
   ```
2. **单 worker 约束**：验收前必须确认运行实例为单 worker（gunicorn 无 `--workers N`），否则看板/用户数据为进程级状态，验收结论不成立。
3. **LLM key**：`.env` 已有可用 key → AI 类全链路；缺失 → AI 类降级（见下），不阻塞。
4. **验收人准备浏览器**：目标 URL 可达；浏览器 DevTools Network 面板可开（联调证据依赖）。

## 〇.1 证据方式说明

| 标记 | 含义 | 证据形式 |
|---|---|---|
| ✅ | Playwright 自动化（脚本 seed localStorage 跳过登录，UI 回显 + 网络请求体双断言） | 脚本输出 JSON |
| 🔍 | 手动清单（页面操作 + curl/httpie 直调接口对照） | curl 响应摘录 |
| 🤖 | 真实 LLM 抽查（cA 类只验请求/响应/状态翻转） | LLM 产出摘要 |

**LLM key 缺失降级规则**：`/config/test`、timeline 抽取、图谱助手、分析对话、源料 AI 清洗/OKF 生成全部降为 🔍（只验请求发出 + 响应结构 + 状态翻转）；🤖 抽查标 SKIP。

---

## 一 验收矩阵

**通过标准**：全部 ✅/🔍 确定性项 PASS（环境类 SKIP 除外）+ 联调字段专表（第三节）全过。任一确定性项 FAIL → 验收不通过。

| # | 模块 | 前端交互项 | 后端接口 | 方式 |
|---|---|---|---|---|
| 1 | 看板 | 案件卡拖动到目标泳道 | `resolveLaneTransition` → scan/reprocess/clear | ✅ |
| 2 | 看板 | 案件下拉切换 + 泳道统计卡 | `GET /cases`、`GET /cases/stats` | ✅ |
| 3 | 看板 | 清空文档二次确认（确认/取消） | clear 文档动作 | ✅ |
| 4 | 案件 | 新建案件表单（title 必填/重复 409） | `POST /cases` | ✅ |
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
| 18 | 检索 | 非法过滤器 → 页面错误提示 | `POST /query` 非法值 400 | ✅ |
| 19 | 本体 | AI 提取按钮 | `POST /ontology/extract` | 🔍 |
| 20 | 本体 | 新增概念表单（同名 409） | `POST /ontology/concepts` | ✅ |
| 21 | 本体 | 建立对齐表单 | `POST /ontology/alignments` | ✅ |
| 22 | 本体 | 导出 + 覆盖度卡 | `GET /ontology/export`、`classes` stats | ✅ |
| 23 | 设置 | 连接测试按钮 | `POST /config/test` | 🔍 |
| 24 | 设置 | 保存表单 + 重启提示回显 | `POST /config/save` | ✅ |
| 25 | 设置 | 恢复默认按钮 + 重启提示 | `POST /config/reset` | ✅ |
| 26 | 设置 | users 增删改表单 | `/users` CRUD | ✅ |
| 27 | 设置 | 权限矩阵开关 | `/permissions` | ✅ |

---

## 二 模块明细

> 每个交互项 = 正向（页面操作成功）+ 反向（接口直调错误码：400/404/409）。🔍 项：手工操作后记录请求→真实响应→页面表现。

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
| 新建案件表单 | 提交 → 卡片出现在看板；响应 `case_id` == workspace 名；`GET /cases` 含新案件 | title 空 → 400；重复 workspace → 409 |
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
| 过滤器下拉 + 溯源开关 | 请求体含 source_filter/doc_ids/chunk_type/include_chunk_content；结果按过滤收窄 | 非法 source_filter/chunk_type → 400 + 页面错误提示 |
| 缺省兼容 | 不带过滤器 → 与基线行为一致 | — |

### 7. 本体（OntologyPage）

| 交互 | 正向断言 | 反向断言 |
|---|---|---|
| AI 提取 | 成功后分类树更新；失败旧树保留（无半成品） | 失败 → 409/可重试 |
| 新增概念 | 概念出现在列表 | 同名 → 409；空名 → 400 |
| 建立对齐 | 对齐列表含新条目 + similarity | 缺 concept_a/b → 400 |
| 导出 / 覆盖度卡 | 导出下载 JSON；覆盖度卡数字 = stats | — |

### 8. 设置（SettingsPage）

| 交互 | 正向断言 | 反向断言 |
|---|---|---|
| 连接测试 | 卡片显示 LLM/Embedding 连通状态 + 延迟 | 配置缺失 → connected=false |
| 保存表单 | 提交后页面显示重启提示（restart_required=true）；`.env` 磁盘内容变更（含既有键保留） | 空 settings → 400 |
| 恢复默认 | 确认后 `.env` 恢复 env.example 默认值 + 重启提示 | — |
| users CRUD | 增删改后列表回显；角色枚举锁定（外部角色 400） | 非法 role → 400 |
| 权限矩阵 | 开关保存后回显 | 非法 matrix 条目 → 400 |

---

## 三 联调字段专表（前后端字段对齐断言）

| 链路 | 请求体关键字段 | 响应关键字段 | UI 断言 |
|---|---|---|---|
| 新建案件 | `title, case_number, status, workspace?` | `case_id, title, status, uploaded_count` | 看板 `@board .case-card` count+1 |
| 状态编辑 | `status`（枚举值） | 回显新 status | 泳道移动 |
| 拖到调查中 | scan 请求 workspace 参数 | scan 响应 | 泳道计数变化 |
| OKF 卡片 | — | `okf_ready, entity_count, relation_count, knowledge_chunk_count, confidence` | 卡片渲染或"等待 AI 转换…" |
| 检索过滤 | `source_filter, doc_ids, chunk_type, include_chunk_content` | `filtered_doc_ids`/收窄结果 | 结果数量变化 |
| 非法过滤 | `source_filter=bogus` | 400 + detail | 页面错误 toast |
| 保存设置 | `settings{KEY: value}` | `restart_required=true` | 重启提示出现 |
| 恢复默认 | — | `restart_required=true` | 同上 |
| 新增概念 | `name` | `status=success` | 概念出现在列表 |
| 建立对齐 | `concept_a, concept_b` | `similarity ∈ (0,1]` | 列表新增条目 |
| users 增 | `name, email, role, cases` | `id, name, role, case_count` | 列表新增 |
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

### 4.2 记录模板

```markdown
| # | 模块 | 交互项 | 方式 | 结果 | 证据 | 归类 |
|---|------|--------|------|------|------|------|
| 1 | 看板 | 案件卡拖动 | ✅ | PASS | {script} → {"pass": true} | — |
| 6 | 案件 | timeline | 🔍 | FAIL | curl 404 vs 页面无提示 | 后端/前端? |
```

### 4.3 已知未实现（不在本轮验收范围，仅记录）

- **案件归档端点**：`POST /cases/{id}/archive`、`POST /cases/{id}/archive/restore`（round-2 设计：`docs/design/law-case-workbench-gap-round2-design.md` §1，设计确认未落地）
- **PUT 文档 Markdown 编辑**：律师修正转换结果的编辑通道（同上设计 §2，未落地）
