# acceptance-verification

工作台验收：对已落地的案件工作台 8 个模块做真实环境联调验收。验收产物为可执行验收计划（矩阵 + 明细 + 联调字段专表 + 结果记录）、Playwright 自动化脚本（✅ 项证据）与手动清单（🔍/🤖 项证据），不修改任何实现代码；验收发现的缺陷走常规 PR 通道。

## ADDED Requirements

### Requirement: Acceptance Plan Artifact

验收计划 SHALL 以方案一（按模块枚举）为结构：8 个模块（看板/案件/源料/图谱/分析/检索/本体/设置）的每个按钮、每个表单、每条 CRUD 链路各列验收项，每个前端交互项与后端接口成对验证（正向成功 + 反向 400/404/409 各一条），并附联调字段专表（请求字段与响应字段对齐断言）。

#### Scenario: Matrix covers every interactive control

- **WHEN** 验收人打开验收矩阵
- **THEN** 每个模块的全部按钮、表单、拖动交互各占一行，无人可声称"按钮已验"却找不到对应行

#### Scenario: Field alignment table pins request and response fields

- **WHEN** 验收任一链路（如新建案件）
- **THEN** 联调字段专表列出该链路的请求体关键字段、响应关键字段与 UI 断言，验收时按表逐条断言

### Requirement: Playwright Automation Evidence

✅ 项 SHALL 由 Playwright 脚本驱动浏览器验收：seed localStorage 跳过登录，断言 UI 回显与网络请求体（对满足零信任边界），脚本以 JSON 输出证据（item、request、response_status、ui_assertion、pass）。

#### Scenario: Kanban drag asserts UI and network dual evidence

- **WHEN** 脚本拖动案件卡到"调查中"泳道
- **THEN** 断言目标泳道出现该案件卡、泳道计数变化、Network 面板出现 scan 请求（workspace 参数正确），三项全过才记 PASS

#### Scenario: Form submission asserts request body fields

- **WHEN** 脚本通过新建案件表单提交空 title
- **THEN** 断言请求到达后端返回 400 且页面显示校验错误，记录 FAIL 证据

### Requirement: Manual Checklist Evidence

🔍 项 SHALL 由验收人按清单在页面上操作，并用 curl/httpie 直调后端接口对照：记录请求、真实响应（状态码 + 关键字段）、页面表现、PASS/FAIL。

#### Scenario: Manual item cross-checks page action against API

- **WHEN** 验收人点击图谱"AI 提取"按钮且 LLM key 缺失
- **THEN** 清单要求记录：按钮请求发出（Network 确认）、响应结构、状态翻转（无半成品），产出 PASS 而非因 key 缺失判 FAIL

### Requirement: LLM-Layered Verification with Degradation

AI 类交互（连接测试、时间线抽取、图谱助手、分析对话、AI 清洗、AI 生成 OKF）在有 LLM key 时 SHALL 做真实调用；在 key 缺失时 SHALL 降级为只验请求发出 + 响应结构 + 状态翻转，🤖 抽查项标 SKIP，降级不阻塞其余验收项。

#### Scenario: Missing key degrades AI items without blocking

- **WHEN** 验收环境中 `.env` 无可用 LLM key
- **THEN** AI 类交互全部降为结构验证，🤖 抽查标 SKIP，确定性链路（CRUD/拖动/过滤器/.env 原子写）照常验收

### Requirement: Evidence Recording and FAIL Classification

验收结果 SHALL 写入验收计划的第四节结果记录表，每项含结果（PASS/FAIL/SKIP）、证据（脚本输出/curl 摘录/截图路径）、归类（FAIL 时必归类前端/后端/环境）。环境类 SKIP（单 worker 缺失、key 缺失、实例不可达）不算 FAIL。

#### Scenario: FAIL is classified before recording completes

- **WHEN** 任一确定性项 FAIL
- **THEN** 记录表中该项的归类字段非空（前端/后端/环境之一），验收判定为不通过

#### Scenario: Environment skips are not functional failures

- **WHEN** 部署实例不可达导致看板验收无法执行
- **THEN** 回退本地单进程方案继续；单 worker 不满足时该项标 SKIP（环境），不算 FAIL

### Requirement: Known-Unimplemented Items Recorded

案件归档端点（`POST /cases/{id}/archive`、`POST /cases/{id}/archive/restore`）与 PUT 文档 Markdown 编辑在验收记录中 SHALL 显式标注"不在本轮验收范围"，对应 round-2 设计文档，不阻塞验收判定。

#### Scenario: Unimplemented features are out of scope explicitly

- **WHEN** 验收人翻阅结果记录
- **THEN** 未实现项章节列出归档端点与 Markdown 编辑两条，标注"不在本轮验收范围"，验收判定不因这两项缺失而失败
