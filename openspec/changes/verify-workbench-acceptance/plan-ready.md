# 实现计划：verify-workbench-acceptance

## 来源
- 提案：openspec/changes/verify-workbench-acceptance/proposal.md
- 设计：无（OpenSpec 判定无需独立 design.md，决策内联在 proposal.md）
- 规格：openspec/changes/verify-workbench-acceptance/specs/acceptance-verification/spec.md
- 任务：openspec/changes/verify-workbench-acceptance/tasks.md

## 实现步骤

### Task 1: Playwright 脚本骨架（seed localStorage 跳过登录）
- [ ] **任务完成**（与 superpowers plan `Task 1`、`tasks.md` 1.2.1 同步勾选）
- 目标：建可复用 harness——启动（本地 dev server 或部署实例 URL）、seed settings-storage 信封跳登录、JSON 证据输出函数（item、request、response_status、ui_assertion、pass）
- 改动文件：创建 `lightrag_webui/e2e/workbench/harness.ts`；命令行参数支持 base URL
- 验证方式：`bunx tsc --noEmit` 通过；一次冒烟运行（打开工作台首屏）输出 JSON 证据文件

### Task 2: 看板链路脚本（拖动为第一优先级）
- [ ] **任务完成**（与 superpowers plan `Task 2`、`tasks.md` 1.2.2 同步勾选）
- 目标：拖动案件卡到目标泳道（dragstart/dragover/drop 三事件，断言泳道变化 + scan/reprocess/clear 请求）、案件下拉切换、泳道统计卡与 /cases/stats 对照、清空文档确认/取消分支
- 改动文件：创建 `lightrag_webui/e2e/workbench/kanban.spec.ts`
- 验证方式：`playwright` 运行输出拖动链路 JSON 证据；`kanbanTransitions.ts` 的目标 lane 映射与脚本断言一致（源码对照）

### Task 3: 案件与源料表单链路脚本
- [ ] **任务完成**（与 superpowers plan `Task 3`、`tasks.md` 1.2.3 + 1.2.4 同步勾选）
- 目标：新建案件（空 title → 400 + 校验回显；成功 → 看板卡片 +1）、案件编辑（非法 status → 400）、案件删除（404/409）、源料上传/删除/预览/下载（attachment 头 + 列表不减少）/Markdown 页签/OKF 卡片两态
- 改动文件：创建 `lightrag_webui/e2e/workbench/cases.spec.ts`、`sources.spec.ts`
- 验证方式：`playwright` 运行产生表单类 JSON 证据；5 个表单各验正常提交 + 必填校验 + 回显

### Task 4: 分析 / 检索 / 图谱面板链路脚本
- [ ] **任务完成**（与 superpowers plan `Task 4`、`tasks.md` 1.2.5 分析/检索部分同步勾选）
- 目标：三预置 prompt 按钮（workspace 参数断言）、对话发送（include_chunk_content 溯源字段）、过滤器下拉 + 非法值 400 + 缺省兼容、涉案实体侧栏、证据进度条、图谱缩放/节点详情/编辑操作（连线/合并/编辑/删除/添加）
- 改动文件：创建 `lightrag_webui/e2e/workbench/analysis.spec.ts`、`search.spec.ts`、`graph.spec.ts`（图谱手动项以脚本驱动页面操作 + Network 断言）
- 验证方式：`playwright` 运行产生分析/检索/图谱 JSON 证据

### Task 5: 本体 / 设置 / users 表单链路脚本
- [ ] **任务完成**（与 superpowers plan `Task 5`、`tasks.md` 1.2.5 本体/设置/users 部分同步勾选）
- 目标：新增概念（空名 400 / 同名 409 / 成功回显）、建立对齐、覆盖度卡、导出、连接测试（key 缺失降级断言）、保存设置（restart_required 回显）、恢复默认、users CRUD（非法 role 400）、权限矩阵开关
- 改动文件：创建 `lightrag_webui/e2e/workbench/ontology.spec.ts`、`settings.spec.ts`
- 验证方式：`playwright` 运行产生本体/设置 JSON 证据

### Task 6: 验收执行与结果记录
- [ ] **任务完成**（与 superpowers plan `Task 6`、`tasks.md` 1.3.1–1.3.6 同步勾选）
- 目标：环境前置检查（单 worker / URL / LLM key），运行全部 ✅ 脚本，执行 🔍 手动清单 14 项（curl 直调对照），🤖 抽查（key 可用时），联调字段专表 13 条断言，结果写入验收计划第四节记录表（FAIL 归类非空）
- 改动文件：修改 `docs/superpowers/plans/2026-12-19-workbench-acceptance-plan.md`（第四节表填充结果）
- 验证方式：验收矩阵 27 项全部有结果记录；联调字段专表 13 条全过

### Task 7: 整体验证
- [ ] **任务完成**（与 superpowers plan `Task 7`、`tasks.md` 2 组同步勾选）
- 目标：验收判定汇总（PASS = 确定性项全过 + 联调专表全过；FAIL 必归类），未实现项标注不阻塞，提交计划文档
- 改动文件：无新代码（仅勾选与记录）
- 验证方式：`openspec validate verify-workbench-acceptance --strict`；验收计划文档齐备
