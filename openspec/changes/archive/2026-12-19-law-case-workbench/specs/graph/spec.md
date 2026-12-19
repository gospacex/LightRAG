# graph

图谱模块：案件知识图谱的可视化、手动编辑与 AI 图谱助手。图谱数据来自当前案件 workspace 的 LightRAG 图存储（`/graphs` 全套操作纯复用）；本 capability 覆盖的是原型"图谱"页的交互与编排——实体/关系展示、工具栏编辑操作、自然语言改图助手。

## ADDED Requirements

### Requirement: Graph Visualization

`GET /graphs` 图谱可视化 SHALL 展示当前案件 workspace 的实体节点与关系边，并给出实体数与关系数汇总；SHALL 支持节点的缩放/平移/适应视图（前端图表能力），节点点击 SHALL 能查看该实体的属性与关联。数据 SHALL 来自既有图存储，不引入新的图谱副本。

#### Scenario: Graph reflects case workspace entities and relations

- **WHEN** 打开某案件的图谱页
- **THEN** 页面展示该 workspace 的实体节点与关系边，并显示实体总数与关系总数

#### Scenario: Node click reveals entity detail

- **WHEN** 点击图谱中一个实体节点
- **THEN** 展示该实体的属性与关联关系，数据源为既有 `/graphs` 查询

### Requirement: Manual Graph Editing

图谱页 SHALL 提供手动编辑工具：选择、连线（新建关系）、节点合并、编辑实体、删除。每个操作 SHALL 映射到既有 `/graphs` 的图变更端点（entity/relation 的 upsert、merge、delete），变更后图谱与派生视图（OKF 摘要、本体分类树）在下次读取时反映新状态。合并/删除 SHALL 明确处理关系重挂（rewire），不留悬空边。

#### Scenario: Merge two entities rewires relations

- **WHEN** 通过工具栏合并两个实体
- **THEN** 目标实体保留，被合并实体的关系重挂到目标实体，无悬空边，`GET /graphs` 反映合并结果

#### Scenario: Edit entity updates attributes

- **WHEN** 通过工具栏编辑某实体属性
- **THEN** 图存储中该实体属性更新，图谱页与本体分类树下次读取反映新属性

#### Scenario: Add node and relation

- **WHEN** 通过顶栏"添加实体"或连线工具新建实体/关系
- **THEN** 图存储写入新实体或关系，图谱页展示新增节点或边

### Requirement: AI Graph Assistant

`POST /graph/assistant` SHALL 接受自然语言指令，由 LLM 解析编排为图谱操作：合并实体（`graph/entity/merge`）、编辑实体（`graph/entity/edit`）、添加节点与关系、查询子图。编排层 SHALL 返回结构化结果（保留实体、合并属性数、整合关系数、操作状态）。自然语言无法解析或任务失败时 SHALL 返回明确错误，不留半成品图变更，可重试。

#### Scenario: Natural language merge is executed

- **WHEN** 用户输入"合并银行体系和商业银行"
- **THEN** 助手解析为 `graph/entity/merge` 并执行，返回保留实体、合并属性数与关系整合数

#### Scenario: Ambiguous instruction yields explicit error

- **WHEN** 用户输入无法解析为图谱操作的指令
- **THEN** 返回明确错误，图存储不被修改，用户可重新输入

#### Scenario: Assistant failure leaves no half-applied change

- **WHEN** AI 图谱助手任务在执行中失败
- **THEN** 不留下半成品图变更，图存储保持操作前状态，可重试

### Requirement: Graph Assistant Single-Worker Constraint

AI 图谱助手与图谱编辑依赖进程级编排状态，SHALL 在单 worker 部署下使用（与案件注册表/users 域一致的约束）；多 worker 下的编排状态不一致为已知限制并记录在部署文档中。

#### Scenario: Single-worker deployment for graph assistant

- **WHEN** 部署配置为多 worker 并使用 AI 图谱助手
- **THEN** 部署文档标明图谱助手需在单 worker 下运行（文档性约束，非运行时检查）
