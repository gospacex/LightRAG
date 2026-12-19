# ontology Specification

## Purpose
TBD - created by archiving change law-case-workbench. Update Purpose after archive.
## Requirements
### Requirement: Ontology Class Tree

`GET /ontology/classes` SHALL 返回概念分类树：根节点（按标签聚合的领域）、子级计数（每类目下的实体数），树结构按标签层级组织。实体通过 `class` 标签字段参与聚合，无标签实体不计入。

#### Scenario: Class tree aggregates entity class labels

- **WHEN** 图谱中有 56 个带 class 标签的实体，其中"机构实体"类目下 23 个
- **THEN** `GET /ontology/classes` 返回完整分类树，"机构实体"节点计数为 23

### Requirement: Concept Alignment

`GET /ontology/alignments` SHALL 返回已建立的概念对齐映射列表（A≈B，相似度分数）；`POST /ontology/alignments` SHALL 建立新映射，相似度在建立时计算并存储。相似度 SHALL 可由向量相似度或图谱距离计算。

#### Scenario: Alignment is created manually

- **WHEN** 通过 `POST /ontology/alignments` 建立"商业银行 ≈ 商业银行体系"映射
- **THEN** 映射出现在 `GET /ontology/alignments`，带相似度分数

#### Scenario: Alignment list is served

- **WHEN** 本体页打开概念对齐面板
- **THEN** 列表由 `GET /ontology/alignments` 驱动，含 A/B 实体与相似度

### Requirement: AI Ontology Extraction

`POST /ontology/extract` SHALL 触发从当前图谱实体归纳分类树与原子概念的 LLM 任务；任务为异步执行，失败不留半成品（分类树/对齐仅在完整输出时更新），可重试。编排层为独立于文档抽取管线的新任务。

#### Scenario: Extraction task updates tree on complete output only

- **WHEN** AI 提取任务失败
- **THEN** 既有分类树与对齐不被半成品污染，再次触发可重试

#### Scenario: Successful extraction updates the class tree

- **WHEN** AI 提取任务成功完成
- **THEN** `GET /ontology/classes` 返回新归纳的分类树

### Requirement: Ontology Export

`GET /ontology/export` SHALL 以可下载文件形式导出本体（分类树 + 对齐映射 + 原子概念列表）。

#### Scenario: Export returns downloadable artifact

- **WHEN** 通过 `GET /ontology/export` 请求导出
- **THEN** 返回可下载的本体文件（结构化格式），内容覆盖分类树、对齐、原子概念

### Requirement: Atomic Concept CRUD

`GET /ontology/concepts` SHALL 返回原子概念标签列表；`POST /ontology/concepts` SHALL 新增原子概念（概念名唯一）。概念作为独立标签维护，不与实体自动绑定。

#### Scenario: Concept is added with uniqueness

- **WHEN** 通过 `POST /ontology/concepts` 新增"存款利率"
- **THEN** `GET /ontology/concepts` 包含"存款利率"；重复新增同名概念返回 409

### Requirement: Ontology Coverage Stats

`GET /ontology/classes` 的响应 SHALL 附带本体页统计卡所需数据：原子概念总数、已建立的概念对齐数、类目覆盖率（已归入分类树的实体数 / 图谱实体总数）。覆盖率 SHALL 为派生值，无独立存储；无实体时覆盖率为 0。

#### Scenario: Coverage reflects classes and alignments

- **WHEN** 本体页打开统计卡
- **THEN** 展示原子概念数、概念对齐数与派生的类目覆盖率

#### Scenario: Coverage is zero with no entities

- **WHEN** 当前 workspace 图谱无任何实体
- **THEN** 类目覆盖率返回 0，不出现除零错误

