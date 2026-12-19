# Tasks

## 1. Implementation

### 1.1 验收计划文档（矩阵 + 明细 + 联调字段专表 + 结果记录模板）

- [ ] 1.1.1 验收计划落盘 `docs/superpowers/plans/2026-12-19-workbench-acceptance-plan.md`（brainstorming 已确认内容：前置条件 → 验收矩阵 27 项 → 8 模块明细 → 联调字段专表 13 条 → 结果记录模板）
- [ ] 1.1.2 验收矩阵每行同时标注前端交互项、后端接口、证据方式（✅/🔍/🤖），与验收标准逐条可追溯
- [ ] 1.1.3 未实现项（案件归档端点、PUT Markdown 编辑）单列"不在本轮验收范围"，与 round-2 设计文档双向引用

### 1.2 Playwright 自动化脚本（✅ 项证据）

- [ ] 1.2.1 脚本骨架：seed localStorage（settings-storage 信封、`storageKeys.ts` 键位）跳过登录，按 AGENTS.md 用 `wait_until="domcontentloaded"` + 选择器等待（禁用 networkidle）
- [ ] 1.2.2 看板链路脚本：拖动案件卡（dragstart/dragover/drop，断言泳道变化 + scan/reprocess/clear 请求发出）、案件下拉切换、泳道统计卡与 `/cases/stats` 对照、清空文档确认/取消
- [ ] 1.2.3 案件表单脚本：新建案件（title 空 400 + 成功回显）、编辑表单（非法 status 400）、案件删除（404/409 分支）
- [ ] 1.2.4 源料链路脚本：上传、删除、预览、下载（attachment 头 + 列表不减少）、Markdown 页签、OKF 卡片两态渲染
- [ ] 1.2.5 分析/检索/本体/设置脚本：预置 prompt 按钮（含 workspace 参数断言）、过滤器下拉 + 非法值 400、新增概念（同名 409）、建立对齐、保存设置（restart_required 回显）、users CRUD、权限矩阵

### 1.3 验收执行与证据记录

- [ ] 1.3.1 环境前置：单 worker 确认（gunicorn 无 `--workers N` / uvicorn 单进程）、URL 可达、LLM key 就绪检查（缺失则 AI 类降级规则生效）
- [ ] 1.3.2 运行 ✅ 全部脚本，收集 JSON 证据（item、request、response_status、ui_assertion、pass）
- [ ] 1.3.3 执行 🔍 手动清单 14 项（每项页面操作 + curl 直调对照），AI 类按降级规则记录
- [ ] 1.3.4 执行 🤖 抽查（key 可用时：图谱助手、分析对话、时间线各 1 次真实调用）
- [ ] 1.3.5 联调字段专表 13 条逐条断言（请求字段与响应字段对齐）
- [ ] 1.3.6 结果写入第四节记录表：PASS/FAIL/SKIP + 证据 + 归类；FAIL 项归类非空（前端/后端/环境）

## 2. Verification

- [ ] 2.1 验收矩阵 27 项全部有结果记录（PASS/FAIL/SKIP + 证据 + 归类）
- [ ] 2.2 联调字段专表 13 条链路前后端字段断言全过
- [ ] 2.3 看板拖动链路 PASS（UI 泳道变化 + scan 请求双断言）
- [ ] 2.4 5 个表单（新建案件/新增概念/users 增/保存设置/权限矩阵）各验正常提交 + 必填校验 + 回显
- [ ] 2.5 反向断言覆盖 409（删除 busy/同名概念）、400（非法 status/filter/role）、404（不存在 id）
- [ ] 2.6 未实现项在结果记录中明确标注"不在本轮验收范围"
- [ ] 2.7 `openspec validate verify-workbench-acceptance --strict` 通过
