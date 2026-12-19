# case-management

案件管理：案件即 workspace。案件注册表为进程级元存储（key=workspace 名），案件元数据与镜像统计随文档事件刷新；案件切换依赖 Wave 2 per-request workspace 解析通道。

## ADDED Requirements

### Requirement: Case Registry

案件注册表 SHALL 是进程级元存储，以 workspace 名为 key 保存案件元数据（title、case_number、status、deadline、lead_lawyer、amount、created_at、updated_at）与镜像统计字段（uploaded_count、ai_analysis_ratio）。

案件注册表 SHALL NOT 跨进程持久化；案件管理功能 SHALL 在单 worker 部署下使用，多 worker 下的不一致为已知限制并记录在部署文档中。

#### Scenario: Case creation registers a workspace

- **WHEN** 通过 `POST /cases` 创建案件
- **THEN** 系统注册一个新 workspace，案件记录（title 为唯一必填，其余字段可有默认值）写入注册表，`GET /cases` 能列出该案件

#### Scenario: Case deletion unregisters workspace

- **WHEN** 通过 `DELETE /cases/{case_id}` 删除案件且该 workspace 的 pipeline 空闲
- **THEN** workspace 被注销，`GET /cases` 不再返回该案件

#### Scenario: Case deletion refused while pipeline busy

- **WHEN** 该 workspace 的 pipeline 处于 busy 状态时调用 `DELETE /cases/{case_id}`
- **THEN** 返回 409，数据保留，workspace 不被注销

#### Scenario: Multi-worker deployment constraint

- **WHEN** 部署配置为多 worker
- **THEN** 部署文档标明案件管理需在单 worker 下运行（B 为文档性约束，非运行时检查）

### Requirement: Case Stats Aggregation

`GET /cases/stats` SHALL 返回看板统计卡所需数据：案件总数与各状态（待立案/调查中/审理中/已结案）计数，按注册表 status 字段聚合。

#### Scenario: Stats count per status lane

- **WHEN** 注册表中存在 6 个案件（2 待立案、1 调查中、2 审理中、1 已结案）
- **THEN** `GET /cases/stats` 返回 total=6 及各状态计数

### Requirement: Case Detail

`GET /cases/{case_id}` SHALL 返回案件元数据与镜像统计；status 为人工可编辑字段，`PUT /cases/{case_id}` 支持修改 status 及元数据。

#### Scenario: Status is human-editable

- **WHEN** 通过 `PUT /cases/{case_id}` 将案件 status 从"审理中"改为"已结案"
- **THEN** 更新成功，`GET /cases/{case_id}` 返回新 status，看板泳道移动该卡片

#### Scenario: Status has no automatic transition

- **WHEN** 某案件文档全部上传完成
- **THEN** status 不自动变更（状态流转由律师人工决定）

### Requirement: Case List

`GET /cases` SHALL 返回案件卡片列表，每项含案件元数据与镜像统计（uploaded_count、ai_analysis_ratio）；支持按 status 过滤（等待泳道渲染）。

#### Scenario: Lanes are status-filtered views of one list

- **WHEN** 以 status=审理中 调用 `GET /cases`
- **THEN** 仅返回 status 为审理中的案件卡片

### Requirement: Mirror Field Refresh

镜像统计字段 SHALL 由服务端在文档上传成功、文档删除完成、pipeline 状态翻转时报文中刷新；字段值允许偶发过期，由下一个事件自然修正。

#### Scenario: Upload event refreshes mirror

- **WHEN** 案件 workspace 内新增一个文档并完成入队
- **THEN** 该案件的 uploaded_count 镜像字段增加 1

### Requirement: Case Timeline Extraction

`POST /cases/{case_id}/timeline` SHALL 触发基于案件全量数据（源料、图谱）的 LLM 时间线抽取任务，返回结构化时间线（节点含时间、事件、来源引用）；任务失败不留半成品，可重试。

#### Scenario: Timeline task is retried after failure

- **WHEN** 时间线抽取任务失败
- **THEN** 不产出半成品时间线，再次调用可重试并最终返回完整结果

### Requirement: Case Conversation Prompt Templates

案件分析页 SHALL 提供基于 `POST /query` 的对话能力，并附带预置 prompt 模板（生成质证提纲、分析资金流向、检索类似判例等快捷按钮）：点击快捷按钮 SHALL 以对应预置 `user_prompt` 调用 `/query`，并限定在当前案件 workspace 的检索范围。响应溯源 SHALL 到文件与 chunk 级（reference_id + file_path + chunk 内容）。

#### Scenario: Quick prompt issues a scoped query

- **WHEN** 用户在分析页点击"生成质证提纲"快捷按钮
- **THEN** 以预置 prompt 调用 `POST /query`，仅检索当前案件 workspace 的内容，返回带溯源的回答

#### Scenario: Conversation traceability reaches chunk level

- **WHEN** 用户自由提问并得到回答
- **THEN** 回答中的每条引用可解析到源文件与 chunk 内容

### Requirement: Case Entity Side Panel

`GET /cases/{case_id}/entities` SHALL 返回当前案件的涉案实体列表（含角色/类型标注），供分析页侧栏展示；实体 SHALL 来自该案件 workspace 的图谱，随图谱变更在下次读取时更新。

#### Scenario: Entity side panel is served from case graph

- **WHEN** 分析页加载某案件
- **THEN** 侧栏由 `GET /cases/{case_id}/entities` 驱动，列出该案件图谱中的涉案实体

### Requirement: Evidence Progress Mirror

案件分析页的证据进度 SHALL 由案件注册表的镜像统计字段与图谱统计派生：已上传源料数（uploaded_count）、AI 分析进度（ai_analysis_ratio）、图谱覆盖实体数。该派生数据允许偶发过期，由下一个文档/图谱事件自然修正。

#### Scenario: Evidence progress reflects mirror fields

- **WHEN** 案件 workspace 内新增文档并完成图谱构建
- **THEN** 分析页证据进度条显示的已上传数、AI 分析比例、图谱覆盖数随之更新
