# query-filters

检索页过滤器：在既有 `POST /query` 请求契约上新增两个可选过滤参数（`source_filter`、`chunk_type`），在现有 `doc_ids` 过滤链路上叠加，不改变检索核心算法。

## ADDED Requirements

### Requirement: Source Filter Parameter

`POST /query` SHALL 接受可选参数 `source_filter`，取值 `raw` / `markdown` / `okf`，表示按文档处理阶段过滤检索范围（raw=仅未转换文档；markdown=已转换未产出图谱；okf=有图谱 attribution）；缺省不过滤。

#### Scenario: Source filter narrows retrieval scope

- **WHEN** 检索页选择来源"OKF"并发起检索
- **THEN** 检索仅在有图谱 attribution 的文档集合内进行

#### Scenario: Missing source_filter keeps existing behavior

- **WHEN** 请求不含 source_filter
- **THEN** 检索行为与现有一致（向后兼容）

### Requirement: Chunk Type Filter Parameter

`POST /query` SHALL 接受可选参数 `chunk_type`，取值 `entity` / `relation` / `chunk`，表示检索目标元素类型（实体/关系/知识片段）；缺省保持既有元素选择逻辑。参数组合为多值过滤（检索结果按选中类型过滤），非法取值返回 400。

#### Scenario: Chunk type filter selects element types

- **WHEN** 检索页选择类型"实体、关系"并发起检索
- **THEN** 检索目标限定为实体与关系元素

#### Scenario: Invalid chunk_type rejected

- **WHEN** 请求携带 chunk_type=invalid
- **THEN** 返回 400 与明确错误信息，不进入检索
