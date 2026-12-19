# workbench-acceptance 实现计划（playwright 验收执行）

> **面向 AI 代理的工作者：** 必需子技能：superpowers:subagent-driven-development（推荐）或 superpowers:executing-plans 逐任务实现此计划。步骤使用复选框（`- [ ]`）语法来跟踪进度。
>
> **I'm using the writing-plans skill conventions to create the implementation plan.**（writing-plans skill 未安装时以本仓库既有计划格式执行：Header/Task/Step、No Placeholders、Self-Review）

**目标：** 对已落地的案件工作台 8 个模块做真实环境联调验收：编写并执行 Playwright 验收 recipe（✅ 交互项）、执行 🔍 手动清单（curl 对照）、执行 🤖 抽查（key 可用时）、联调字段专表 13 条断言，结果写入验收计划第四节。验收**不修改任何实现代码**；FAIL 仅归类记录（前端/后端/环境）。

**架构：** ✅ 项执行方式 = Playwright 浏览器工具（本仓库 AGENTS.md 约定：无 @playwright/test 依赖，MCP Playwright 驱动运行中服务器）：每交互项一条 recipe（seed localStorage → 操作 → 断言），JSON 证据输出。🔍 项执行 = 验收人操作 + curl 直调。验收对象页面路由（workspace entry 实测）：`/` 看板、`/source`、`/graph`、`/ontology`、`/analysis`、`/analysis/:case`、`/search`、`/settings`。

**执行顺序的硬约束：** Task 1（harness）必须在 2–5 之前；Task 6（执行记录）必须在 2–5 全部完成后；Task 7（整体验证）最后。

**技术栈：** Playwright（MCP 浏览器工具）、curl（httpie 可选）、JSON 证据文件、Bash。

**Traceability (sddflow):**
- plan-ready: `openspec/changes/verify-workbench-acceptance/plan-ready.md`
- tasks: `openspec/changes/verify-workbench-acceptance/tasks.md`
- plan: `docs/superpowers/plans/2026-12-19-workbench-acceptance.md`

---

### Task 1: Playwright 脚本骨架（seed localStorage 跳过登录）

**文件：**
- 创建：`docs/superpowers/plans/2026-12-19-workbench-acceptance-recipes.md`（验收 recipe 手册：harness 前置 + 每交互项一条 recipe 模板，全部 ✅ 项在此文档内）
- 逻辑复用（不新增代码）：`lightrag_webui/src/lib/storageKeys.ts` 的键位、`lightrag_webui/src/stores/settings.ts` 的 settings-storage 信封与 schema

> **trace:** plan-ready.md → `### Task 1: Playwright 脚本骨架（seed localStorage 跳过登录）` | tasks.md → `- [ ] 1.2.1 脚本骨架：seed localStorage（settings-storage 信封、`storageKeys.ts` 键位）跳过登录，按 AGENTS.md 用 `wait_until="domcontentloaded"` + 选择器等待（禁用 networkidle）`
> **sync:** tasks.md → `- [ ] 1.2.1 脚本骨架：seed localStorage（settings-storage 信封、`storageKeys.ts` 键位）跳过登录，按 AGENTS.md 用 `wait_until="domcontentloaded"` + 选择器等待（禁用 networkidle）` | plan-ready.md → `### Task 1: Playwright 脚本骨架（seed localStorage 跳过登录）`

- [ ] **步骤 1：确认验收目标环境并记录基线**

运行：`bash -c 'curl -s -o /dev/null -w "%{http_code}" <BASE_URL>'`
预期：200（BASE_URL = 部署实例或本地回退 `http://localhost:5173`）

- [ ] **步骤 2：确认单 worker 约束与 LLM key 状态**

运行：
```bash
# 部署实例：确认 gunicorn 进程无 --workers N（单 worker），本地回退天然单进程
ps aux | grep -E 'gunicorn|uvicorn' | grep -v grep
# LLM key 就绪检查（决定 AI 类降级与否）
test -f .env && grep -qE '^LLM_MODEL=.+' .env && echo "LLM key ready" || echo "LLM key MISSING → AI 类降级"
```
预期：输出单进程证据；LLM key 就绪或明确记录 MISSING

- [ ] **步骤 3：编写 recipe 手册（harness 流程）**

写入 `docs/superpowers/plans/2026-12-19-workbench-acceptance-recipes.md`，harness 流程固定为：

```markdown
## 每条 recipe 的固定流程（Playwright 浏览器工具）
1. 打开页面：browser_navigate → `<BASE_URL>/<page-path>`（workspace entry）
2. seed 跳过登录（未登录会重定向 /welcome）：
   browser_evaluate → () => {
     const envelope = { /* settings-storage 信封字段，见 stores/settings.ts schema */ };
     localStorage.setItem('lightrag::query-settings-storage', JSON.stringify(envelope));
     localStorage.setItem('lightrag::workspace-selection', JSON.stringify({ selectedWorkspace: '<workspace>' }));
     return true;
   }
3. reload 页面（evaluate 写入后 browser_navigate 重进，或 reload）；
   等待用 browser_find / 快照定位元素（Vite dev 的长轮询使 networkidle 超时，
   一律 domcontentloaded + 选择器等待）
4. 操作（click/fill/drag）→ 断言：
   - UI 断言：browser_find 文本 / 快照中元素计数变化
   - Network 断言：browser_network_requests（filter: /api/）取请求 URL/方法；
     需要 body 时 browser_network_request(index, part="request-body")
5. 证据落盘：echo JSON 写入 <BASE>/../acceptance-evidence/<item>.json
   （item、request、response_status、ui_assertion、pass）
```

- [ ] **步骤 4：一次冒烟运行验证 harness**

运行：browser_navigate → `<BASE_URL>/`；browser_find 搜索工作台看板页特征文本
预期：快照显示看板页（无 login 重定向）；在 `acceptance-evidence/smoke.json` 写下 `{"item":"smoke","pass":true}`

- [ ] **Task complete**（本 Task 全部 Step 为 `[x]` 后勾选；与 plan-ready **任务完成**、tasks.md 对应行同步）

---

### Task 2: 看板链路 recipe（拖动为第一优先级）

**文件：**
- 新建：`docs/superpowers/plans/2026-12-19-workbench-acceptance-recipes.md`（追加"看板"章节）
- 对照源（不修改）：`lightrag_webui/src/features/workspace/kanbanTransitions.ts`（拖动 → scan/reprocess/clear 映射）、`kanbanAggregation.ts`（lane 语义）

> **trace:** plan-ready.md → `### Task 2: 看板链路脚本（拖动为第一优先级）` | tasks.md → `- [ ] 1.2.2 看板链路脚本：拖动案件卡（dragstart/dragover/drop，断言泳道变化 + scan/reprocess/clear 请求发出）、案件下拉切换、泳道统计卡与 `/cases/stats` 对照、清空文档确认/取消`
> **sync:** tasks.md → `- [ ] 1.2.2 看板链路脚本：拖动案件卡（dragstart/dragover/drop，断言泳道变化 + scan/reprocess/clear 请求发出）、案件下拉切换、泳道统计卡与 `/cases/stats` 对照、清空文档确认/取消` | plan-ready.md → `### Task 2: 看板链路脚本（拖动为第一优先级）`

- [ ] **步骤 1：拖动链路 recipe（验收矩阵 #1）**

写入看板章节 + 执行：
```markdown
### 1. 拖动案件卡
- 前置：GET /cases 已有 ≥2 个案件（curl 确认，或先建）
- 操作：browser_drag → 从案件卡 dragstart（text=案件标题）→ 目标泳道（text=调查中队列标题）
- 断言（三项全过才 PASS）：
  ① browser_find：目标泳道出现该案件文本
  ② 快照：目标泳道计数变化（截图 acceptance-evidence/kanban-drag-lane.png）
  ③ browser_network_requests（filter /scan 或 /documents）：scan 请求发出且 workspace 参数正确
- 证据：acceptance-evidence/kanban-drag.json = {"item":"kanban-drag","request":"POST /scan ...","response_status":200,"ui_assertion":"lane+count changed","pass":true}
```

- [ ] **步骤 2：拖到不可达泳道（informational 分支）**

操作：拖动到 counts 无法到达的泳道（如无文档案件拖到"已结案"）
预期：toast 提示（browser_find 文本）且无 scan/reprocess/clear 请求（browser_network_requests 为空）

- [ ] **步骤 3：案件下拉切换 + 统计卡对照**

操作：案件下拉切换案件；browser_network_requests 取 GET /cases/stats
断言：泳道统计卡数字 = stats 响应的 total/四态计数（对照 JSON）；切换后页面数据上下文变化（快照证据）

- [ ] **步骤 4：清空文档确认/取消**

操作：清空入口 → 确认弹窗取消（断言无请求）；再确认（断言 clear 请求 + 文档列表清空）
预期：两分支各一条证据 JSON

- [ ] **Task complete**（本 Task 全部 Step 为 `[x]` 后勾选；与 plan-ready **任务完成**、tasks.md 对应行同步）

---

### Task 3: 案件与源料表单链路 recipe

**文件：**
- 新建：recipe 手册追加"案件 CRUD"与"源料"章节

> **trace:** plan-ready.md → `### Task 3: 案件与源料表单链路脚本` | tasks.md → `- [ ] 1.2.3 案件表单脚本：新建案件（title 空 400 + 成功回显）、编辑表单（非法 status 400）、案件删除（404/409 分支）` 与 `- [ ] 1.2.4 源料链路脚本：上传、删除、预览、下载（attachment 头 + 列表不减少）、Markdown 页签、OKF 卡片两态渲染`
> **sync:** tasks.md → `- [ ] 1.2.3 案件表单脚本：新建案件（title 空 400 + 成功回显）、编辑表单（非法 status 400）、案件删除（404/409 分支）` 与 `- [ ] 1.2.4 源料链路脚本：上传、删除、预览、下载（attachment 头 + 列表不减少）、Markdown 页签、OKF 卡片两态渲染` | plan-ready.md → `### Task 3: 案件与源料表单链路脚本`

- [ ] **步骤 1：新建案件表单（正向 + 反向）**

操作链：
```markdown
### 2. 新建案件
- 正向：填 title=<非默认标题>（textbox fill）→ 提交 → 断言：响应 case_id == workspace 名
  （browser_network_request POST /cases 的 body + response_status=200）+
  看板出现新卡片（browser_find text=<新标题>，count+1 前后快照对比）
- 反向 title 空：提交空 title → 断言 400 + 页面显示校验错误（browser_find）
- 反向重复：重复 workspace → 断言 409
```

- [ ] **步骤 2：案件编辑与删除**

操作链：打开案件编辑表单改 status → 断言 PUT 回显 + 泳道移动；对不存在的 case_id DELETE → 404（curl 直调对照：curl -X DELETE <BASE>/cases/nope -H "Authorization: Bearer <token>"）

- [ ] **步骤 3：源料链路（上传→预览→下载→删除→Markdown→OKF 两态）**

操作链：
```markdown
### 3. 源料链路
- 上传：SourcePage 文件输入（browser_file_upload / drop 一个测试 md 文件）→ 断言列表出现新文档 + stats total+1
- 预览 / 下载：打开预览（文本出现）；下载（browser_network_request：content-disposition attachment 头 + 列表 total 不减）
- Markdown 页签 / OKF 卡片：Markdown 正文渲染；OKF 卡片两态（有贡献：实体/关系/置信度数字；无贡献："等待 AI 转换…"文本）
- 删除：删除后列表消失
```

- [ ] **步骤 4：curl 对照（下载不删除的契约）**

运行：`curl -sI <BASE>/documents/<id>/download`（带 auth）
预期：`content-disposition: attachment`，且随后 `GET /documents/paginated` total 不变

- [ ] **Task complete**（本 Task 全部 Step 为 `[x]` 后勾选；与 plan-ready **任务完成**、tasks.md 对应行同步）

---

### Task 4: 分析 / 检索 / 图谱面板链路 recipe

**文件：**
- 新建：recipe 手册追加"分析 / 检索 / 图谱"章节

> **trace:** plan-ready.md → `### Task 4: 分析 / 检索 / 图谱面板链路脚本` | tasks.md → `- [ ] 1.2.5 分析/检索/本体/设置脚本：预置 prompt 按钮（含 workspace 参数断言）、过滤器下拉 + 非法值 400、新增概念（同名 409）、建立对齐、保存设置（restart_required 回显）、users CRUD、权限矩阵`
> **sync:** tasks.md → `- [ ] 1.2.5 分析/检索/本体/设置脚本：预置 prompt 按钮（含 workspace 参数断言）、过滤器下拉 + 非法值 400、新增概念（同名 409）、建立对齐、保存设置（restart_required 回显）、users CRUD、权限矩阵` | plan-ready.md → `### Task 4: 分析 / 检索 / 图谱面板链路脚本`

- [ ] **步骤 1：分析页（预置 prompt + workspace 断言）**

操作链：
```markdown
### 4. 分析页
- 三预置 prompt 按钮（质证提纲/资金流向/类似判例）逐个点击
  → 断言：对话区出现该 prompt 文本；browser_network_request POST /query body
  含 workspace == 当前选择案件（对照 workspace-selection）
- 对话发送：断言响应含 chunk 溯源（include_chunk_content=true 请求体字段）
- 涉案实体侧栏：GET /cases/{id}/entities 响应 → 侧栏列表对应
- 证据进度条：对照 uploaded_count / ai_analysis_ratio（curl /cases/{id}）
```

- [ ] **步骤 2：检索页（过滤器链路）**

操作链：
```markdown
### 5. 检索页
- 来源/类型/源料下拉 + 溯源开关选择 → 发送检索
  → 断言请求体字段 source_filter / doc_ids / chunk_type / include_chunk_content 与 UI 选择一致
- 非法值（curl 直调）：POST /query {"source_filter":"bogus"} → 400 + 页面错误提示（UI 路径同断言）
- 缺省兼容：不带过滤器发送 → 请求体不含这些字段（向后兼容）
```

- [ ] **步骤 3：图谱页（可视化 + 编辑操作）**

操作链：
```markdown
### 6. 图谱页
- 缩放/适应/节点点击详情（快照断言详情面板）
- 编辑操作（连线/合并/编辑/删除/添加实体）：逐个操作
  → 断言 GET /graphs 变更反映（browser_network_request 前后对照）
  → 合并操作后无悬空边（curl /graphs 节点集合断言）
- AI 助手：输入合并指令 → 断言 operation/kept/merged_attributes 字段结构（key 缺失时只验结构）
```

- [ ] **Task complete**（本 Task 全部 Step 为 `[x]` 后勾选；与 plan-ready **任务完成**、tasks.md 对应行同步）

---

### Task 5: 本体 / 设置 / users 表单链路 recipe

**文件：**
- 新建：recipe 手册追加"本体 / 设置 / users"章节

> **trace:** plan-ready.md → `### Task 5: 本体 / 设置 / users 表单链路脚本` | tasks.md → `- [ ] 1.2.5 分析/检索/本体/设置脚本：预置 prompt 按钮（含 workspace 参数断言）、过滤器下拉 + 非法值 400、新增概念（同名 409）、建立对齐、保存设置（restart_required 回显）、users CRUD、权限矩阵`
> **sync:** tasks.md → `- [ ] 1.2.5 分析/检索/本体/设置脚本：预置 prompt 按钮（含 workspace 参数断言）、过滤器下拉 + 非法值 400、新增概念（同名 409）、建立对齐、保存设置（restart_required 回显）、users CRUD、权限矩阵` | plan-ready.md → `### Task 5: 本体 / 设置 / users 表单链路脚本`

- [ ] **步骤 1：表单链路（新增概念/建立对齐/users/权限矩阵/保存设置）**

操作链：
```markdown
### 7. 本体表单
- 新增概念：空名 → 400；成功 → 列表回显；curl 重复同名 → 409
- 建立对齐：填 concept_a/b → 断言响应 similarity ∈ (0,1]
- 覆盖度卡/导出：stats 数字对照；导出下载 JSON 文件内容含 tree/alignments/concepts

### 8. 设置表单
- 连接测试：POST /config/test → 断言 llm/embedding 结构（key 缺失 → connected=false 且不 FAIL）
- 保存设置：settings 表单提交 → restart_required=true 回显 + .env 磁盘内容变更（bash cat .env 断言既有键保留）
- 恢复默认：POST /config/reset → restart_required=true + .env 恢复默认（对照 env.example）

### 9. users / 权限矩阵
- users 增（非法 role external → 400；成功回显）/ 改 / 删
- 权限矩阵开关保存 → 回显；curl 非法 matrix 条目 → 400
```

- [ ] **步骤 2：curl 反向断言集（409/400/404 收敛到本步一次跑完）**

运行：
```bash
curl -s -o /dev/null -w "%{http_code}\n" -X POST <BASE>/ontology/concepts -H "Authorization: Bearer <token>" -H 'Content-Type: application/json' -d '{"name":"<已存在概念>"}'   # 409
curl -s -o /dev/null -w "%{http_code}\n" -X POST <BASE>/query -H ... -d '{"query":"x","source_filter":"bogus"}'                                            # 400
curl -s -o /dev/null -w "%{http_code}\n" -X DELETE <BASE>/cases/nope -H ...                                                                             # 404
```
预期：三行输出 409/400/404 各命中

- [ ] **Task complete**（本 Task 全部 Step 为 `[x]` 后勾选；与 plan-ready **任务完成**、tasks.md 对应行同步）

---

### Task 6: 验收执行与结果记录

**文件：**
- 修改：`docs/superpowers/plans/2026-12-19-workbench-acceptance-plan.md`（第四节结果表填充 27 项结果）

> **trace:** plan-ready.md → `### Task 6: 验收执行与结果记录` | tasks.md → `- [ ] 1.3.1 环境前置：单 worker 确认（gunicorn 无 `--workers N` / uvicorn 单进程）、URL 可达、LLM key 就绪检查（缺失则 AI 类降级规则生效）` 起至 `- [ ] 1.3.6 结果写入第四节记录表：PASS/FAIL/SKIP + 证据 + 归类；FAIL 项归类非空（前端/后端/环境）`
> **sync:** tasks.md → `- [ ] 1.3.1 环境前置：单 worker 确认（gunicorn 无 `--workers N` / uvicorn 单进程）、URL 可达、LLM key 就绪检查（缺失则 AI 类降级规则生效）` 起至 `- [ ] 1.3.6 结果写入第四节记录表：PASS/FAIL/SKIP + 证据 + 归类；FAIL 项归类非空（前端/后端/环境）` | plan-ready.md → `### Task 6: 验收执行与结果记录`

- [ ] **步骤 1：环境前置记录（Task 1 的复跑）**

运行：Task 1 步骤 1–2 命令
预期：输出记入记录表"环境"行（单 worker ✓ / URL ✓ / LLM key ✓或 MISSING→降级说明）

- [ ] **步骤 2：执行 ✅ 全部链路（recipe 手册逐条跑）**

运行：按 recipe 手册顺序执行 Task 2–5 全部 recipe
预期：每条产出一个 acceptance-evidence/*.json；失败的项记录 FAIL 证据

- [ ] **步骤 3：执行 🔍 手动清单（AI 类按降级规则）**

运行：验收计划第二节🔍项（timeline、AI 清洗、AI 生成 OKF、AI 提取、连接测试、图谱 AI 助手结构、对话结构）逐条页面操作 + curl 对照
预期：每项记录请求/响应/状态翻转；key 缺失项按降级规则记 PASS（结构级）

- [ ] **步骤 4：联调字段专表 13 条逐条断言**

运行：对照验收计划第三节表格逐条执行（请求字段 ↔ 响应字段 ↔ UI 三列断言）
预期：13 条全过；任一不过 → FAIL + 归类（前端/后端）

- [ ] **步骤 5：结果写入第四节记录表**

写入 `docs/superpowers/plans/2026-12-19-workbench-acceptance-plan.md` §4.2 模板填入 27 行结果（PASS/FAIL/SKIP + 证据路径 + 归类；FAIL 归类必填）
预期：矩阵 27 项全部有结果记录

- [ ] **Task complete**（本 Task 全部 Step 为 `[x]` 后勾选；与 plan-ready **任务完成**、tasks.md 对应行同步）

---

### Task 7: 整体验证

**文件：**
- 修改：`openspec/changes/verify-workbench-acceptance/tasks.md`（仅勾选 checkbox）

> **trace:** plan-ready.md → `### Task 7: 整体验证` | tasks.md → `- [ ] 2.1 验收矩阵 27 项全部有结果记录（PASS/FAIL/SKIP + 证据 + 归类）` 起至 `- [ ] 2.7 `openspec validate verify-workbench-acceptance --strict` 通过`
> **sync:** tasks.md → `- [ ] 2.1 验收矩阵 27 项全部有结果记录（PASS/FAIL/SKIP + 证据 + 归类）` 起至 `- [ ] 2.7 `openspec validate verify-workbench-acceptance --strict` 通过` | plan-ready.md → `### Task 7: 整体验证`

- [ ] **步骤 1：验收判定汇总**

运行：对照计划 §4.1 判定标准（PASS = 确定性项全过 + 联调专表全过；任一 FAIL → 不通过）
预期：判定结论写入记录表末尾（含未实现项"不在本轮验收范围"标注）

- [ ] **步骤 2：openspec 严格校验**

运行：`openspec validate verify-workbench-acceptance --strict`
预期：`Change 'verify-workbench-acceptance' is valid`，rc=0

- [ ] **步骤 3：文档齐备自检**

运行：`ls docs/superpowers/plans/2026-12-19-workbench-acceptance*.md` + 证据目录清点
预期：验收计划、recipe 手册、27 项证据 JSON 齐备

- [ ] **Task complete**（本 Task 全部 Step 为 `[x]` 后勾选；与 plan-ready **任务完成**、e任务对应行同步）

---

## Self-Review（spec phase 自查）

- **Spec coverage**：6 条 Requirement 全覆盖——计划结构（§验收计划文档）、Playwright 双断言（Task 2–5 recipe 的 UI+Network 双断言）、手动清单（Task 6 步骤 3）、LLM 降级（Task 6 步骤 3 降级规则）、FAIL 归类（Task 6 步骤 5）、未实现项（Task 7 步骤 1）✓
- **Placeholder scan**：无 TBD/TODO；所有 Run/Expected 均为可执行命令或明确断言 ✓
- **Type consistency**：证据 JSON 五键（item/request/response_status/ui_assertion/pass）在 Task 1–6 一致 ✓
