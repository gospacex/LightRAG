# law-case-workbench

律智通案件工作台：基于 `view/index.html` 原型（7 个页面模块），将静态 Mockup 落到 LightRAG 真实接口上。案件即 workspace，OKF 为派生视图，设置页对接 `.env`，本体域整体新建。

## 背景与目标

`view/index.html` 是"律智通平台"（面向律所的 RAG 案件工作台）的高保真原型：看板 / 源料 / 图谱 / 本体 / 分析 / 检索 / 设置七个模块，目前为纯静态 Mock 数据。目标是为其补齐真实 API 支撑，使原型页面可由真实数据驱动。

现状盘点（对照 `localhost:9621` OpenAPI v0363）：LightRAG 已有文档上传/删除/扫描、`/graphs` 全套图操作、`/query` 检索、`/health` 配置展示等基础能力；但**案件领域整体缺失**、**本体领域整体缺失**，文件级 preview/download/版本、文档级统计、users 域、连接测试等也全部缺失。

目标：
1. 案件（Case）= LightRAG workspace，建立案件注册表与案件 API 族
2. 源料页派生 OKF 视图与文档级扩展接口
3. 本体域全套接口
4. 设置域只读展示 + `.env` 原子写回 + users 域
5. 检索页过滤器轻改造

## 用户场景

1. 律所管理员在**看板**按状态泳道浏览案件，点击案件卡片进入案件分析页；案件间的切换通过 workspace 解析完成
2. **源料**页拖拽上传案件材料，查看文件转换状态（RAW → Markdown → OKF 派生），预览、下载、按文档聚合图谱统计
3. 主办律师在**分析**页基于案件全量数据对话（引用溯源到源文件与 chunk）、一键生成时间线，证据进度实时可见
4. **检索**页跨知识库检索，结果附溯源（源文件→章节、chunk、相关性）
5. **本体**页从图谱归纳出概念分类树与跨领域对齐，AI 提取本体

## 设计方向

### 架构 / 整体结构

- **案件 = workspace**：案件创建即注册一个新 workspace（案件注册表进程级元存储，key=workspace 名）；案件切换走 per-request workspace 解析（Wave 2 通道，挂在已落地的 Wave 1 `workspace_registry` 之后）
- **案件注册表**：进程级注册（进程内存），字段 = 案件元数据（标题/状态/截止日期/主办律师/涉案金额）+ 镜像统计字段（上传计数、AI 分析度百分比）。文档上传/删除、pipeline 状态翻转时由服务端顺手刷新镜像字段；计数偶发过期可接受，下一事件自然修正
- **OKF = 派生视图**：按文档聚合图谱 attribution（entity_chunks / relation_chunks 反向索引）到 实体数/关系数/片段数 + 置信度（无独立存储）；"等待 AI 转换"= doc_status 无图谱贡献

### 核心组件 / 模块划分

后端新增（`lightrag/api/`）：
- `case_registry.py`：案件注册表（进程级元存储、单 worker 约束、镜像字段刷新）
- `case_routes.py`：`/cases` 族（列表/统计/详情/CRUD/timeline）
- `ontology_routes.py`：`/ontology` 族（classes/alignments/extract/export/concepts）
- `member_routes.py`：users 域（账号/角色/案件分配，进程级）
- `document_ext_routes.py`：`/documents/stats`、`preview`、`download`、`okf_summary`、`versions`、`{id}/markdown` 读取
- `config_routes.py`：`/config/test`、`.env` 原子写回（字段与 `env.example` 键对齐）

改造既有：`/documents/paginated` 响应扩字段（file_size、markdown_done、okf_done）；`/query` 增 `source_filter`（raw/markdown/okf）+ `chunk_type`（实体/关系/片段）可选参数，在现有 `doc_ids` 过滤链路上叠加。

前端（`lightrag_webui/src/features/workspace/`）接通既有页面骨架：`pages/` 七页 + `kanbanAggregation.ts` 纯逻辑扩展，案件切换接 workspace store。

### 数据流 / 接口

- **纯复用**：上传/删除/扫描、`/graphs` 及全部图操作、`/query`、对话底座、`/health`
- **复用+改造**：`/documents/paginated`、`/query`（过滤器参数）
- **新增族**：
  - `/cases`：`GET /cases`（列表）、`GET /cases/stats`（看板统计）、`GET|PUT /cases/{case_id}`、`POST /cases`、`DELETE /cases/{case_id}`（= workspace 注销，busy 拒删）
  - `/documents` 扩展：`GET /documents/stats`、`GET /documents/{doc_id}/preview`、`GET /documents/{doc_id}/download`、`GET /documents/{doc_id}/okf_summary`、`GET /documents/{doc_id}/versions`、`GET /documents/{doc_id}/markdown`
  - `/ontology`：`GET /ontology/classes`、`GET /ontology/alignments`、`POST /ontology/alignments`、`POST /ontology/extract`、`GET /ontology/export`、`GET|POST /ontology/concepts`
  - `/users`：`GET|POST /users`、`PUT /users/{id}`、`GET|PUT /permissions`
  - `/config`：`POST /config/test`、`POST /config/save`（原子写回 `.env`）
- **案件对话 v1**：`POST /query` + `user_prompt` 模板（快捷按钮 = 预置 prompt）；时间线 = `POST /cases/{id}/timeline`（LLM 抽取任务，写入注册表可查询结果）
- **溯源**：`/query` responses 带 reference_id + file_path，`include_chunk_content=true` 解析到 chunk 级

### 错误处理

- 案件删除 = workspace 注销：pipeline busy 时 fail-closed（409），不静默级联
- `.env` 保存：原子写（临时文件 + rename），失败保留原文件，返回结构化错误；生效需重启（UI 提示）
- 本体提取 / 时间线任务：异步任务，失败不留半成品，可重试
- 案件注册表单 worker 约束：部署文档写死；多 worker 下看板数据不一致为已知限制
- 镜像统计字段：允许过期，下次 pipeline 事件修正（heals itself 型，接受残差）

### 测试策略

- 后端：`tests/api/cases/`、`tests/api/ontology/`、`tests/api/config/` 镜像目录，pytest offline 标记；`.env` 原子写测试指向临时文件；案件删除 busy 拒删 pin
- 前端：接既有 bun 骨架，纯逻辑（kanbanAggregation、本体对齐相似度、配置字段映射）抽函数单测，渲染行为测试用 `renderWithProviders`

## 关键决策

1. 案件 = workspace；案件注册表进程级元存储（key=workspace 名），镜像统计字段随文档事件刷新
2. OKF 为派生视图，无独立产物存储；"AI 生成 OKF"复用 scan pipeline 触发链路
3. AI 分层：案件对话 v1 用 `/query` + prompt 模板；时间线 = 一次性 LLM 抽取任务；图谱 AI 助手（自然语言改图）本变更纳入（见 Amendments 2026-12-19）
4. 本体域全量实现（分类树 = 实体标签聚合视图；对齐 = 人工建映射 + 向量相似度；AI 提取 = LLM 归纳任务）
5. 设置：配置页只读（字段与 `.env` 对齐）+ 连接测试；保存 = 原子写回 `.env` + 重启提示，不做运行时热加载；users 域全量（进程级）
6. 检索轻改造：`/query` 增 `source_filter` + `chunk_type` + `doc_ids` + `include_chunk_content`，不改检索核心算法
7. 部署约束：案件管理功能要求单 worker（注册表/users 域/图谱助手编排状态进程级），写入部署文档

## 范围边界

**包含：**
- `/cases` 族、`/documents` 扩展、`/ontology` 族、`/users` 族、`/config/test|save|reset`
- 图谱可视化/手动编辑与 AI 图谱助手（`/graph/assistant`）——见 Amendments 2026-12-19
- `/documents/paginated`、`/query` 的响应/参数扩展（含 `doc_ids`、`include_chunk_content`）
- 前端七页接通真实接口（接既有 workspace 页面骨架）
- settings 配置字段与 `.env` 键对齐清单

**不包含（本次）：**
- 运行时热改 LLM/Embedding 配置（embedding 维度变更涉及向量重建，不做）
- 多 worker 下案件注册表/users 域/图谱助手编排状态一致性（外部存储），待真实需求
- OKF 独立产物物化与版本化存储
- 案件状态自动流转（状态人工编辑，创建时必填）
- 案件 API 的 per-request workspace 解析本体（Wave 2 前置项，本变更消费其通道）
- 图谱 AI 助手的复杂多轮 agent 编排（本次仅单次指令→结构化图操作）

## 验收标准

- [ ] 看板页由 `GET /cases` + `GET /cases/stats` 驱动，案件卡片显示真实元数据与镜像进度；状态泳道按注册表 status 字段分列
- [ ] 新建案件 → workspace 注册成功 → 看板出现；删除案件 → workspace 注销，busy 时返回 409 且数据保留
- [ ] 源料页统计卡（总数/MD 转换/OKF 派生/存储用量）由 `/documents/stats` 驱动；文件列表由扩字段后的 `/documents/paginated` 驱动，上传/删除/预览/下载走真实接口
- [ ] OKF 卡片实体/关系/片段数由 `/documents/{id}/okf_summary` 派生聚合展示
- [ ] 分析页案件对话走 `/query` + prompt 模板；时间线接口可触发并返回结构化结果；溯源展示到 chunk 级
- [ ] 检索页 `source_filter` / `chunk_type` 参数生效，结果附溯源
- [ ] 本体页分类树/对齐/AI 提取/导出/概念 CRUD 走 `/ontology` 全套接口
- [ ] 设置页配置展示与 `.env` 键对齐，保存原子写回并提示重启；连接测试接口可用；users 域 CRUD 可用；恢复默认原子写回并提示重启
- [ ] 后端镜像目录测试通过（offline）；前端 `bun test` / `tsc --noEmit` / `bun run lint` 全绿

## Amendments

### 2026-12-19: 对齐 view/index.html 原型，补齐图谱与分析/检索遗漏模块

- 原因：build 阶段对照 `view/index.html` 原型复核，发现图谱页为一级模块却完全无规格/任务（AI 图谱助手此前被列为 v2 排除），分析页对话/涉案实体/证据进度、检索页源料过滤与溯源开关、源料页 AI 清洗与 AI 生成 OKF、本体覆盖度、设置恢复默认均未落入规格。原型功能需被完整覆盖，故受控修订规格并追加任务；已完成任务勾选状态不变。
- 影响规格：新增 `specs/graph/spec.md`；就地扩展 `case-management`、`document-extensions`、`query-filters`、`ontology`、`config-settings` 五份 delta（基线 `openspec/specs/` 为空，全部为 ADDED）。
- 影响任务：`tasks.md` 追加 `## 4. Amendment`（新任务，已完成条目不动）；`plan-ready.md` 与 superpowers plan 同步追加 Task 11–16。
- 非目标：不改变既有 1–10 的实现与勾选；不做图谱助手多轮 agent 编排；不引入 OKF 独立产物存储；不做配置热加载；保持单 worker 约束。

**Amendments 2026-12-19 追加验收：**
- [ ] 图谱页展示当前案件 workspace 的实体/关系与计数；工具栏合并/编辑/删除/连线落到图存储，合并无悬空边
- [ ] AI 图谱助手把自然语言解析为 merge/edit/add/query 结构化图操作，返回结构化结果；失败不留半成品、可重试
- [ ] 分析页对话走 `/query` + 预置 prompt 模板（质证提纲/资金流向/类似判例），涉案实体侧栏与证据进度由镜像字段/图谱派生，溯源到 chunk
- [ ] 检索页 `doc_ids` 源料过滤与 `include_chunk_content` 溯源开关生效，结果附源文件→章节→chunk 溯源
- [ ] 源料页"AI 清洗"(markdown/clean) 与"AI 生成 OKF"(okf/generate) 异步任务可用，失败不留半成品、可重试
- [ ] 本体页覆盖度统计由派生值驱动；设置页"恢复默认"走原子写回并提示重启
