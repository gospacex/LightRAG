# document-extensions Specification

## Purpose
TBD - created by archiving change law-case-workbench. Update Purpose after archive.
## Requirements
### Requirement: Document Stats Endpoint

`GET /documents/stats` SHALL 返回源料页四张统计卡数据：文档总数、已转换 Markdown 数、已生成 OKF 派生摘要的文档数、存储用量（按文件类型分桶，文档 vs 媒体）。

#### Scenario: Stats reflect document conversion stages

- **WHEN** 案件 workspace 内有 12 个文档，其中 10 个完成 Markdown 转换、7 个有图谱贡献
- **THEN** `GET /documents/stats` 返回 total=12、markdown_converted=10、okf_ready=7 及存储用量分桶

### Requirement: Paginated Document Listing Extension

`GET /documents/paginated` 的响应项 SHALL 扩展字段：`file_size`（字节）、`markdown_done`（布尔）、`okf_done`（布尔）。既有字段与分页语义不变。

#### Scenario: Extended fields ride existing pagination

- **WHEN** 调用 `GET /documents/paginated` 分页列出文档
- **THEN** 每项含 file_size、markdown_done、okf_done，分页结构（total、page、items）与既有客户端兼容

### Requirement: OKF Derived Summary

`GET /documents/{doc_id}/okf_summary` SHALL 按文档聚合图谱 attribution（entity_chunks / relation_chunks 反向索引）返回：实体数、关系数、知识片段数（chunks）、置信度派生值。无图谱贡献的文档返回 `okf_ready: false` 及零计数。

#### Scenario: OKF summary is derived from graph attribution

- **WHEN** 一个文档贡献了 128 个实体、342 条关系、56 个片段
- **THEN** `GET /documents/{doc_id}/okf_summary` 返回 entity_count=128、relation_count=342、knowledge_chunk_count=56 与派生置信度

#### Scenario: Document without graph contribution is pending

- **WHEN** 请求一个无图谱 attribution 的文档
- **THEN** 返回 okf_ready=false、零计数，前端展示"等待 AI 转换…"状态

### Requirement: Document Preview

`GET /documents/{doc_id}/preview` SHALL 返回文档原文内容（PDF 转文本或原文文本），用于源料页预览面板。

#### Scenario: Preview returns document text

- **WHEN** 通过 `GET /documents/{doc_id}/preview` 请求一个已解析文档
- **THEN** 返回可渲染的文档文本内容

### Requirement: Document Download

`GET /documents/{doc_id}/download` SHALL 以附件流返回原始上传文件；下载 SHALL NOT 删除文档。

#### Scenario: Download streams original file

- **WHEN** 通过 `GET /documents/{doc_id}/download` 请求下载
- **THEN** 以附件流返回原始文件内容，文档与元数据保留

### Requirement: Markdown Read

`GET /documents/{doc_id}/markdown` SHALL 返回该文档的转换后 Markdown 正文（供源料页 Markdown 页签预览与清洗展示）。

#### Scenario: Markdown tab renders converted content

- **WHEN** 源料页 Markdown 页签打开某文档
- **THEN** 页面内容由 `GET /documents/{doc_id}/markdown` 返回的正文驱动

### Requirement: Document Versions

`GET /documents/{doc_id}/versions` SHALL 返回该文档的版本记录列表（版本时间、内容摘要）；版本留存在 LightRAG 当前不存在，实现按最小可用：记录源料页"历史版本"展示所需字段。

#### Scenario: Version list is served per document

- **WHEN** 源料页 Markdown 页签请求"历史版本"
- **THEN** `GET /documents/{doc_id}/versions` 返回版本记录列表

### Requirement: AI Markdown Cleaning

`POST /documents/{doc_id}/markdown/clean` SHALL 触发对该文档转换后 Markdown 的 AI 清洗任务（修复格式问题、提取关键数据点），任务为异步执行、失败不留半成品（清洗结果与版本记录仅在完整输出时写入）、可重试。清洗成功后的正文 SHALL 由 `GET /documents/{doc_id}/markdown` 返回，并在 `GET /documents/{doc_id}/versions` 中留下一个新版本记录。清洗摘要（修复项数、提取数据点数）SHALL 随结果返回供源料页展示。

#### Scenario: Cleaning updates markdown and adds a version

- **WHEN** AI 清洗任务成功完成
- **THEN** `GET /documents/{doc_id}/markdown` 返回清洗后正文，`GET /documents/{doc_id}/versions` 新增一条版本记录，响应含修复项数与提取数据点数

#### Scenario: Cleaning failure leaves no half-applied text

- **WHEN** AI 清洗任务失败
- **THEN** Markdown 正文与版本记录保持操作前状态，不写入半成品，可重试

### Requirement: AI OKF Generation

`POST /documents/{doc_id}/okf/generate` SHALL 触发对该文档的图谱归因构建（复用 scan pipeline 的既有触发链路，不物化独立 OKF 产物），使该文档的 `GET /documents/{doc_id}/okf_summary` 从"等待 AI 转换"变为有图谱贡献的派生摘要。任务为异步执行、失败不留半成品、可重试。

#### Scenario: Generation flips okf_ready

- **WHEN** 对一个无图谱归因的文档触发 AI 生成 OKF 并成功完成
- **THEN** 该文档的 `GET /documents/{doc_id}/okf_summary` 返回 okf_ready=true 与实体/关系/片段计数

#### Scenario: Generation failure leaves document pending

- **WHEN** AI 生成 OKF 任务失败
- **THEN** 文档保持 okf_ready=false 且不产生半成品归因，可重试

