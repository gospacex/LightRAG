# document-extensions

文档扩展接口：源料页的文档级聚合视图（统计、OKF 派生摘要、预览、下载、Markdown 读取）与既有 `/documents/paginated` 的响应扩字段。

## ADDED Requirements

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

### Requirement: Markdown Edit

`PUT /documents/{doc_id}/markdown` SHALL 接受律师修订的 Markdown 正文全文（`{"markdown": "..."}`），写入与 GET 主路径逐字一致的落点 `Path(input_dir)/{stem}.md`（原子写：临时文件 + os.replace），追加一条版本记录到文件级版本存储 `<input_dir>/.markdown_versions/{doc_id}.json`（跨重启存活、workspace 隔离、每文档滚动保留最近 20 版），并定向刷新 doc_status 的 content_summary（前 100 字）与 updated_at。空正文（strip 后）与无文件锚点（file_path 空 / stem 空 / unknown_source 哨兵）返回 400；文档不存在返回 404；写盘或 doc_status 更新失败返回 500（fail loud）。PUT 不触发 re-scan / re-extract：原始上传、`__parsed__` 产物、file_path 与图谱全部不动。

#### Scenario: PUT writes where GET reads

- **WHEN** 律师对某文档调用 `PUT /documents/{doc_id}/markdown` 修订正文
- **THEN** 随后 `GET /documents/{doc_id}/markdown` 立即读回修订后正文，文件落在 GET 主路径

#### Scenario: Version history is appended and capped

- **WHEN** 同一文档连续 PUT 超过 20 次
- **THEN** `GET /documents/{doc_id}/versions` 返回最近 20 条版本记录（版本号递增、最旧淘汰），PUT 响应返回刚保存的版本条目（doc_id、version、timestamp、content_summary、size_bytes）

#### Scenario: Version history survives a restart

- **WHEN** 版本存储写入后服务重启（新进程、同一 workspace 目录）
- **THEN** `GET /documents/{doc_id}/versions` 仍返回已保存的版本历史（文件级存储）

#### Scenario: No history falls back to the placeholder

- **WHEN** 文档从未被 PUT 编辑过（无版本存储文件）
- **THEN** `GET /documents/{doc_id}/versions` 回退到最小占位（单条 version=1，取自 doc_status 行），既有客户端零改动

#### Scenario: PUT refuses an anchorless or empty edit

- **WHEN** 文档无文件锚点，或 markdown strip 后为空
- **THEN** 返回 400，不写正文文件、不追加版本

### Requirement: Document Versions

`GET /documents/{doc_id}/versions` SHALL 返回该文档的版本记录列表（版本号、时间、内容摘要、字节数）；版本存储为 `<input_dir>/.markdown_versions/{doc_id}.json` 文件级存储（workspace 隔离、跨重启存活），由 Markdown Edit 的每次 PUT 追加；无历史文件时回退最小占位实现（单条 version=1）。

#### Scenario: Version list is served per document

- **WHEN** 源料页 Markdown 页签请求"历史版本"
- **THEN** `GET /documents/{doc_id}/versions` 返回版本记录列表
