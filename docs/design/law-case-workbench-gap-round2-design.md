# law-case-workbench 后端缺口设计（第二轮）：案件归档端点 + PUT 文档 Markdown

- **基线**：fork `gospacex/LightRAG` @ `fork/main` = `7bbc1338c`（已 `git fetch` 确认）
- **性质**：纯设计文档，本轮零代码改动；实现待 leader 确认设计后再做
- **调查范围**：`lightrag/api/case_registry.py`、`lightrag/api/case_routes.py`、`lightrag/api/document_ext_routes.py`、`lightrag/api/workspace_registry.py`、`lightrag/base.py`（DocStatus / DocProcessingStatus / update_doc_status_fields）、`lightrag/api/routers/document_routes.py`（DocumentManager workspace 隔离）、`openspec/changes/law-case-workbench/`（proposal / tasks / specs）

---

## 0. 现状盘点（设计依据）

### 0.1 案件域（已落地）

- `CASE_STATUSES = ("待立案", "调查中", "审理中", "已结案")`，`DEFAULT_CASE_STATUSES[0]`；状态为人工编辑字段，**无任何自动流转**（文档事件只刷镜像统计，不碰 status）。
- `CaseRecord`（dataclass，进程级 dict + 单 `asyncio.Lock`）：元数据（title/case_number/status/deadline/lead_lawyer/amount/created_at/updated_at）+ 镜像统计（uploaded_count/ai_analysis_ratio）。
- `/cases` 七端点：`GET /cases`（status 过滤）、`GET /cases/stats`（total + 按 CASE_STATUSES 零填充计数）、`POST /cases`、`GET|PUT /cases/{case_id}`、`DELETE /cases/{case_id}`、`POST /cases/{case_id}/timeline`。
- **DELETE 的 busy 409 语义**：`registry.delete` → `WorkspaceRegistry.remove` → `pipeline_is_busy(workspace)` 为真时抛 `WorkspaceBusyError` → 路由映射 **409**，**案件记录与 workspace 条目双双保留**，pipeline 空闲后重试即可；busy 检查先于记录删除（fail-closed）。workspace 条目已被 LRU 淘汰时仍删案件记录。
- 案件 id = workspace 名；案件即 workspace，创建预热 `get_or_create`、删除注销 `remove`。
- `stats()` / `list_cases(status=...)` 均以 `CASE_STATUSES` 为准——**枚举加一态，看板 lane 与过滤自动获得新态，零额外代码**。

### 0.2 文档扩展域（已落地，缺口所在）

- `GET /documents/{doc_id}/markdown`：主路径 `Path(rag.input_dir) / f"{stem}.md"`（stem = `doc.file_path` 的 stem），不存在则回退 `Path(input_dir)/doc.file_path`，再回退 `doc.content_summary`。workspace 隔离已由 `rag.input_dir`（= `base_input_dir / workspace_storage_dirname(workspace)`）天然完成。
- `GET /documents/{doc_id}/versions`：**最小实现**——永远单条 `version=1`，时间戳取 `doc.updated_at or created_at`，摘要取 `content_summary`。**不存在任何真实版本存储**（docling 转换产物写的是 `__parsed__/raw/<stem>.md`，与 GET 主路径不是同一位置）。
- `DocProcessingStatus` 有 `content_summary`（前 100 字）、`updated_at`、`metadata` dict；`update_doc_status_fields(doc_id, fields)` 可做定向字段更新（`created_at` 不可变）。
- 仓库无通用"文档审计/版本"机制可复用（`audit` 命中均为无关字段）。

### 0.3 缺口

1. 案件无"归档"概念：结案后案件仍占看板泳道，无归档态、无归档动作、无恢复通道。
2. 文档 Markdown 正文只读不可改（律师修正转换结果无处落手），版本记录是占位实现。

---

## 1. 案件归档端点

### 1.1 枚举值命名

```python
CASE_STATUSES = ("待立案", "调查中", "审理中", "已结案", "已归档")
```

- 中文枚举，与既有四态同语言、同风格；看板第五泳道"已归档"。
- `DEFAULT_CASE_STATUS` 不变（仍为"待立案"）。
- 归档态**进入通道**：`POST /cases/{case_id}/archive`（本设计新增），以及 `PUT /cases/{case_id}` 显式传 `status="已归档"`（与既有 update 语义一致，服务端不加新校验分支——状态流转由律师决定这一原则不变）。
- 归档态的**退出通道**：`POST /cases/{case_id}/archive/restore`（新增）；`PUT` 显式改回其他状态同样允许（恢复目标以 `archived_from` 记录为准，仅归档端点路径填充该字段，见 1.3）。

### 1.2 端点契约

两个新端点，挂在 `case_routes.py` 既有家族，鉴权与错误映射完全复用（`combined_auth`、`_case_exception_to_http`：InvalidCaseError→400、CaseNotFoundError→404、CaseConflictError/WorkspaceBusyError→409、其余→500）。

#### `POST /cases/{case_id}/archive`

- 语义：把案件移入归档态。**纯注册表元数据动作**——不注销 workspace、不触碰 pipeline busy 检查、文档与图谱全部保留。
- 请求体：无（`{}` 亦可；不引入请求模型）。
- 成功响应：**200**，`record.to_dict()`（与 `PUT` 响应同形，含 `status="已归档"`、`archived_from`、`archived_at`、`updated_at` 新戳）。
- 幂等：案件已在归档态时**再次归档返回 200 + 当前记录**（no-op，不打 `updated_at` 戳），不当作错误——重复点击归档按钮是正常操作。
- 错误：404（案件不存在）；400（case_id 非法 workspace 名）。**永不因 pipeline busy 返回 409**（与 DELETE 的本质区别，见 1.4）。

#### `POST /cases/{case_id}/archive/restore`

- 语义：恢复到归档前的状态。恢复目标 = `record.archived_from`；该字段为空（历史兼容/边界）时回退 `DEFAULT_CASE_STATUS`。
- 请求体：无。
- 成功响应：**200**，`record.to_dict()`（`status` 为恢复目标，`archived_from` 清空、`archived_at` 清空、`updated_at` 新戳）。
- 幂等：未归档案件调用 restore → 404（不是归档态，无可恢复）——或 200 no-op？**决策：404**，恢复一个未归档案件是调用方状态错配，404 让前端显式分支；归档端点幂等是为了吸收重复点击，恢复端点的调用方一定刚看过详情页，404 更诚实。
- 错误：404（不存在 **或** 当前不在归档态——detail 文案区分两种）、400（非法名）。

#### `CaseRecord` 字段扩展

```python
archived_from: str = ""     # 归档前的 status；恢复目标；空 = 尚未归档（或已恢复）
archived_at: str = ""       # ISO 时间戳；空 = 尚未归档
```

- `to_dict()` 增加这两个键（前端看板按 `archived_at` 非空渲染"归档于 …"）。
- `list_cases` / `stats` 无需改动（自动覆盖新态与新字段）。

### 1.3 状态流转语义（逐条决策）

| 流转 | 决策 | 理由 |
|---|---|---|
| 待立案/调查中/审理中/已结案 → 已归档 | 全部允许 | 归档是律师决定的人工动作，与"status 无自动流转"原则一致；不做"仅已结案可归档"的限制——待立案案件也可能整案作废需归档 |
| 已归档 → 归档前状态 | 允许（restore 端点 / PUT 显式改） | 归档≠删除，可逆是归档态存在的意义 |
| 已归档 → 其他任意状态（PUT） | 允许 | 与既有 update 语义一致；`archived_from` 仅在经归档端点进入归档态时填充，PUT 直达/改出时该字段语义退化为普通历史记录 |
| 创建时 status="已归档" | 允许（枚举校验自然通过） | 不为枚举加特判分支；实际入口是归档动作 |
| 文档事件触发 status 变更 | 仍禁止 | `refresh_mirror` 依旧只刷镜像统计，不碰 status/archived_* |
| 镜像统计（uploaded_count 等） | 归档后继续刷新 | 归档不冻结 workspace，文档仍可上传/查询，镜像照常随事件刷新（heals-itself 原则不变） |
| 看板可见性 | `GET /cases` 默认返回**全部**（含已归档）；`status=已归档` 过滤取归档 lane；`stats` 自动含"已归档"lane 零填充计数 | 不静默藏数据；前端泳道自行决定渲染哪些 lane（默认渲染四活态 lane、归档 lane 可折叠） |

### 1.4 与既有 DELETE 端点（busy 409）的关系

- **DELETE**：会注销 workspace。pipeline busy → `WorkspaceBusyError` → **409**，记录与 workspace 条目双双保留、空闲后重试；这是"删除进行中数据"必须 fail-closed 的语义。
- **归档**：不注销 workspace、不读 pipeline 状态、单锁内一次内存写——**结构上不可能 busy 409**。归档失败只有 404/400。这是两个端点语义不同的直接后果，不是遗漏：归档是可逆的元数据动作，删除是不可逆的数据销毁，二者对 busy 的容忍度天然不同。
- **已归档案件的 DELETE**：与未归档案件完全同路径（busy 409 / 成功注销），归档态不豁免删除。若律师归档后反悔要彻底清掉，走 DELETE（busy 时同样 409 重试）。
- 归档后 workspace 仍活跃：`/query`、上传、timeline 抽取照常工作——归档只是看板视角的收纳，不是冻结。

### 1.5 注册表侧改动（实现轮清单）

- `case_registry.py`：`CASE_STATUSES` 追加 `"已归档"`；`CaseRecord` 加 `archived_from`/`archived_at`；新增 `archive(workspace)` 与 `restore(workspace)` 两个方法（锁内完成，复用 `_validated_workspace`；`archive` 幂等 no-op、`restore` 非归档态抛 `CaseNotFoundError` 带区分文案）。
- `case_routes.py`：两个端点 + 无请求模型；`_case_exception_to_http` 不动。
- openspec：`specs/case-management/spec.md` 增 "Requirement: Case Archive"（归档/恢复/幂等/不触 busy 四条 Scenario）；`tasks.md` 增 1.2.7/1.2.8 与测试条目。
- 测试（`tests/api/cases/test_case_routes.py` 扩，既有 busy 409 pin 不回改）：归档流转、restore 回原态、重复归档幂等、未归档 restore→404、stats 新 lane、归档不触 busy（构造 busy pipeline 调归档仍 200——与 DELETE 409 的对照 pin）、归档后 DELETE 行为不变。

---

## 2. `PUT /documents/{id}/markdown`

### 2.1 请求体

```python
class MarkdownUpdateRequest(BaseModel):
    markdown: str          # 必填；strip 后非空，否则 400
```

- 单字段 `markdown`：律师修订后的转换正文全文。**不引入**"仅追加/仅替换段落"等部分编辑语义（v1 全文替换，diff 由前端做）。
- 摘要派生：服务端取 `markdown[:100]` 作为 `content_summary` 更新进 doc_status（复用既有"前 100 字"约定），不单独收 `summary` 字段。

### 2.2 落盘位置（读什么写什么）

- **写** `Path(rag.input_dir) / f"{stem}.md"`，其中 `stem = Path(doc.file_path).stem`——与 `GET /documents/{doc_id}/markdown` 的**主路径逐字一致**，PUT 后 GET 立即读回写入内容，零读写字面量分叉。
- workspace 隔离：`rag.input_dir` 已按 `workspace_storage_dirname(workspace)` 隔离（DocumentManager 通道），PUT 经与 GET 同一个 `get_workspace_entry` Depends 解析 workspace——写自然落在该案件 workspace 目录内，无跨案件污染。
- **原子写**：临时文件（同目录 `.{stem}.md.tmp`）+ `os.replace`，复用仓库既有原子写惯例；写失败 fail loud → 500，不静默留半截文件。
- **不触碰**：原始上传文件、`__parsed__/` 解析产物（docling 的 raw md 不动）、`doc.file_path`、chunks/图谱。
- **边界拒绝（400）**：`doc.file_path` 为空或 stem 为空/`unknown_source` 哨兵 → 400（"无文件锚点的文档无法定位 markdown 落点"）；`markdown` strip 后为空 → 400。
- 404：doc_id 不存在（`doc_status.get_by_id` 为 None，与既有 GET 同款）。

### 2.3 版本记录机制：**扩展现有 versions 端点，不新增审计机制**

现状 `GET /documents/{doc_id}/versions` 是占位（恒单条 version=1）。设计把它升级为真实历史，PUT 是第一个写入方：

- **存储位置**：`Path(rag.input_dir) / ".markdown_versions" / f"{doc_id}.json"`——与 markdown 正文同目录树、天然 workspace 隔离、JSON 文件原子写、**跨重启存活**。
  - 否决项 a：进程级 dict（同 timeline_store 模式）——注册表进程级可接受，但**版本是文档数据**，重启丢历史不可接受；且引入第二个进程级存储。
  - 否决项 b：doc_status `metadata["markdown_versions"]`——污染调度记录、拖大每行记录、KV 后端 partial update 语义下版本追加要读改写整行。
- **版本条目**：`{version: int, timestamp: str, content_summary: str（前100字）, size_bytes: int}`；`version` 从 1 递增（首版 = PUT 前既有 content 的快照，version=1；每次 PUT 追加一条）。
- **上限**：每文档保留最近 **20** 版（模块常量 `_MAX_MARKDOWN_VERSIONS = 20`），超出丢最旧——写进 docstring 与 spec；磁盘占用有界。
- **读路径兼容**：`GET versions` 优先读该存储；**无历史文件时回退既有占位行为**（单条 version=1）——既有前端/测试零改动。
- **PUT 成功响应**：`VersionItem` 形状 `{doc_id, version, timestamp, content_summary, size_bytes}`——与 versions 列表条目同形，前端可直接展示"已保存第 N 版"。

### 2.4 关键决策与边界

- **PUT 不触发 re-scan / re-extract**：只改正文文件 + 版本记录 + content_summary；**图谱/OKF 派生数据不因正文编辑自动重建**（律师需要时走既有 scan/reprocess 通道）。把文档编辑变成重活会拖垮端点语义，v1 明确不联动，写进 spec。
- **并发**：同文档并发 PUT 的最后写赢（`os.replace` 原子，无撕裂文件）；版本追加在模块级 `asyncio.Lock` 内串行化（v1 低频操作，单锁足够，不为每文档建锁表）。
- **doc_status 更新**：`update_doc_status_fields(doc_id, {"content_summary": md[:100], "updated_at": now})`——定向更新，不拖 `chunks_list`；`created_at` 不动。
- **错误映射**：404（文档不存在）/ 400（空 markdown、无文件锚点）/ 500（写盘或 doc_status 更新失败，fail loud）。
- **多 worker 注记**：markdown 正文与版本文件落 workspace 目录（磁盘共享，多 worker 安全）；doc_status 定向更新走既有后端（OpenSearch 等缓冲写语义不变）。本端点**不依赖进程级存储**，无单 worker 约束。

### 2.5 实现轮清单与测试

- `document_ext_routes.py`：`PUT /documents/{doc_id}/markdown` 端点 + `MarkdownUpdateRequest` + 版本存储读写 helper（原子写、20 版裁剪）+ `GET versions` 改读存储（回退兼容）。
- 测试（新镜像目录 `tests/api/documents/`，offline 标记；或并入 `tests/api/cases/test_document_ext.py`——**倾向前者**，文档域独立后后续轮不再混在 cases 目录）：写盘位置断言（workspace 隔离：两 workspace 同 stem 文档互不可见）、PUT→GET 读回一致、versions 追加与 20 版裁剪、无历史文件回退占位、404/400 分支、doc_status content_summary 更新断言、原子写（写失败不留半文件）。

---

## 3. 影响面汇总（实现轮）

| 文件 | 改动 |
|---|---|
| `lightrag/api/case_registry.py` | `CASE_STATUSES` +1 态；`CaseRecord` +2 字段；`archive`/`restore` 方法 |
| `lightrag/api/case_routes.py` | 2 个新端点（无请求模型） |
| `lightrag/api/document_ext_routes.py` | PUT markdown 端点 + 版本存储 helper + GET versions 升级（回退兼容） |
| `openspec/changes/law-case-workbench/specs/case-management/spec.md` | 新增 "Requirement: Case Archive" |
| `openspec/changes/law-case-workbench/tasks.md` | 新增归档/PUT markdown 任务与测试条目 |
| `tests/api/cases/test_case_routes.py` | 归档族断言（既有 busy 409 pin 保留） |
| `tests/api/documents/`（新建） | PUT markdown + versions 真实历史测试 |

**本轮不含**：前端（看板归档按钮、源料页 markdown 编辑器与版本面板 UI）、README 翻译对照（纯后端设计文档不触 README）、任何代码改动。

## 4. 待 leader 确认的设计点（汇总）

1. 归档枚举值命名 `"已归档"`（中文，与四态同风格）——备选 `"archived"`（英文）。
2. 归档端点幂等 no-op（200 返回当前记录）vs 409 重复归档。
3. restore 对未归档案件 404（vs 200 no-op）。
4. 版本存储落 `<workspace_input_dir>/.markdown_versions/{doc_id}.json` 文件级（跨重启存活）vs doc_status metadata 内嵌。
5. 版本上限 20（模块常量）可否。
6. PUT markdown 不联动 re-extract（图谱不自动重建）。
7. `PUT status="已归档"` 与归档端点双通道并存（服务端零特判）是否接受。
