# similar-case-lookup Specification

## Purpose
TBD - created by archiving change add-similar-case-lookup. Update Purpose after archive.
## Requirements
### Requirement: Similar Case Proxy Endpoint

`POST /analysis/similar-cases` SHALL 并发查询 Devnors 与 AnySearch（默认双源，`sources` 可选参数允许单边查询），归一为 `{ cases: [...], updates: [...], meta: { devnors: {...}, anysearch: {...} }, elapsed_ms }`。workspace 由 `LIGHTRAG-WORKSPACE` 头解析（沿用现有模式）。请求体 `{ query, auto_from_case?, sources? }`，query 为空且 `auto_from_case` 为假时返回 422。

#### Scenario: Dual-source query returns both segments

- **WHEN** 携带 `query` 请求且两源均配置
- **THEN** 返回 cases（判例参考）与 updates（最新动态）双数组，meta 两源 status=ok

#### Scenario: Sources parameter allows single-source query

- **WHEN** 请求 `sources=["devnors"]`
- **THEN** 仅查询 Devnors，updates 为空数组，meta.anysearch.status 表明该源已跳过

#### Scenario: Empty query rejected

- **WHEN** query 为空且 auto_from_case 为假/缺失
- **THEN** 返回 422，不发起任何网络调用

### Requirement: Per-Source Failure Isolation

响应 SHALL 在**任何数据源故障**（超时、网络错误、5xx、401/403、校验失败）时仍返回 HTTP 200；故障源在 meta 中标记 `status=error` 并携带错误摘要，另一源结果照常返回。未配置（key 为空）标记 `status=unconfigured` 且不发起网络调用。响应 SHALL 永不因数据源故障返回 5xx。

#### Scenario: Single-source timeout does not block the other

- **WHEN** Devnors 调用超时（15s）、AnySearch 正常
- **THEN** 整请求 200，cases 为空且 meta.devnors.status=error，updates 正常返回

#### Scenario: Unconfigured source is skipped silently

- **WHEN** DEVNORS_API_KEY 为空、ANYSEARCH_API_KEY 已配
- **THEN** meta.devnors.status=unconfigured、cases 为空数组、updates 正常返回；不发起 Devnors 网络调用

#### Scenario: Rejected credential is reported per-source

- **WHEN** Devnors 返回 401
- **THEN** meta.devnors.status=error 且摘要含「凭证被拒」类信息，AnySearch 段不受影响

### Requirement: Devnors Client

Devnors 查询 SHALL 以 `Authorization: Bearer` 携带 `DEVNORS_API_KEY`（调用时读取 `.env`，与 `/config/test` 探测同模式，未配置则 unconfigured），POST 到 `DEVNORS_DATA_BASE_URL`（缺省 `https://data.devnors.com`）的 `/v1/data/query`，超时 15 秒。结果 SHALL 归一化为 `{ title, court?, date?, snippet, url }` 判例条目。

#### Scenario: Devnors query normalizes case records

- **WHEN** Devnors 返回判例记录
- **THEN** cases 数组每项为归一化判例条目（标题、法院、日期、摘要、链接）

### Requirement: AnySearch Legal Vertical Query

AnySearch 查询 SHALL 优先 legal 垂直域（先 `list_domains --domain legal` 发现子域与必填参数，发现结果可缓存），走 `search` 调用。未配置 `ANYSEARCH_API_KEY` 时仍以匿名方式发起请求（依限额策略），响应 metadata 如实反映实际结果。结果 SHALL 归一化为 `{ title, source, published?, snippet, url }` 动态条目。

#### Scenario: Legal vertical search normalizes updates

- **WHEN** AnySearch legal 垂直域返回结果
- **THEN** updates 数组每项为归一化动态条目（标题、来源、发布时间、摘要、链接）

### Requirement: Similar Case Panel in Analysis Page

分析页（SearchPage）SHALL 内嵌类案参考区：检索表单（手动输入 + 从当前案件带入按钮）、双栏结果（判例参考 / 最新动态）、每源 meta 状态可见、判例条目「引用为类案证据」操作。不新增导航模块。

#### Scenario: Panel renders both segments with status

- **WHEN** 类案参考区加载完成
- **THEN** 判例参考与最新动态双栏渲染，meta 状态（ok/unconfigured/error）各自可见

#### Scenario: Auto-derived query from case graph

- **WHEN** 当前案件图谱存在带 `class` 标签实体，点击「从当前案件带入」
- **THEN** 查询词由概念词（取高频概念 + 实体名）预填表单，可编辑后发起查询

#### Scenario: Empty graph falls back to manual input

- **WHEN** 当前案件图谱为空
- **THEN** 查询表单退化为纯手动输入，不自动带入

### Requirement: Cite-as-Evidence Ingestion

「引用为类案证据」SHALL 通过原生 `POST /documents/text`（源行 id + 判例正文）写入后经原生 `/documents/scan` 触发 pipeline，使判例进入当前案件文档列表与图谱；失败以 toast 提示且案件 KB 不变；SHALL NOT 新增文档写入端点。

#### Scenario: Cited case enters case KB

- **WHEN** 律师对判例条目点「引用为类案证据」
- **THEN** 该判例作为文档出现在当前案件文档列表，scan 后进入图谱

#### Scenario: Ingestion failure leaves KB unchanged

- **WHEN** documents/text 或 scan 失败
- **THEN** toast 提示错误，案件知识库不变，不留半成品

### Requirement: i18n Coverage

类案参考区所有 UI 文案 SHALL 在全部 12 个 locale 定义（translationKeys.test 强制）。

#### Scenario: All locales define panel keys

- **WHEN** 运行 translationKeys 测试
- **THEN** 类案参考区全部 key 在 12 locale 均存在

