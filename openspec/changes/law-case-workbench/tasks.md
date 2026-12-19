# Tasks

## 1. Implementation

### 1.1 案件注册表（`lightrag/api/case_registry.py`）

- [x] 1.1.1 实现进程级案件注册表：key=workspace 名，字段 = 元数据（title/case_number/status/deadline/lead_lawyer/amount/created_at/updated_at）+ 镜像统计（uploaded_count/ai_analysis_ratio）
- [x] 1.1.2 实现注册表读取/写入/删除 API（进程锁保护），案件唯一校验（title 非空、workspace 名冲突拒绝）
- [x] 1.1.3 镜像字段刷新钩子：文档上传成功、删除完成、pipeline 状态翻转时更新 uploaded_count / ai_analysis_ratio
- [x] 1.1.4 案件创建联动 workspace 注册（复用 Wave 1 registry 通道）；案件删除 = workspace 注销，pipeline busy 时 fail-closed 409

### 1.2 `/cases` 路由（`lightrag/api/case_routes.py` + 挂载）

- [x] 1.2.1 `GET /cases`：列表 + status 过滤，返回元数据与镜像统计
- [x] 1.2.2 `GET /cases/stats`：总数 + 各状态计数聚合
- [x] 1.2.3 `GET|PUT /cases/{case_id}`：详情 / status 人工编辑（status 无自动流转）
- [x] 1.2.4 `POST /cases`：创建案件（title 必填 -> workspace 注册 -> 注册表落盘）
- [x] 1.2.5 `DELETE /cases/{case_id}`：删除案件（busy 409，数据保留）
- [x] 1.2.6 `POST /cases/{case_id}/timeline`：LLM 时间线抽取任务（异步、失败不留半成品、可重试）
- [x] 1.2.7 `POST /cases/{case_id}/archive`：归档态（CASE_STATUSES 第五态「已归档」；纯元数据动作：workspace 保留注册、永不 busy 409；幂等 no-op 200；archived_from/archived_at 随快照跨重启存活）
- [x] 1.2.8 `POST /cases/{case_id}/archive/restore`：恢复到归档前态（archived_from 目标，空则回退默认态）；未归档案件 404 且 detail 区分「不存在」与「未归档」

### 1.3 文档扩展接口（`lightrag/api/document_ext_routes.py` + `/documents/paginated` 扩字段）

- [x] 1.3.1 `GET /documents/stats`：总数/markdown_converted/okf_ready/存储用量分桶
- [x] 1.3.2 `/documents/paginated` 响应扩字段：file_size、markdown_done、okf_done（既有字段与分页语义不变）
- [x] 1.3.3 `GET /documents/{doc_id}/okf_summary`：按文档聚合 attribution（实体数/关系数/片段数/置信度）；无贡献文档 okf_ready=false 零计数
- [x] 1.3.4 `GET /documents/{doc_id}/preview`（原文文本）、`download`（附件流，不删除）
- [x] 1.3.5 `GET /documents/{doc_id}/markdown`（转换后正文）、`versions`（版本记录列表）
- [x] 1.3.6 `PUT /documents/{doc_id}/markdown`：律师正文修订——写 GET 主路径逐字一致落点（原子写）、版本存储 `.markdown_versions/{doc_id}.json`（文件级、workspace 隔离、20 版滚动、跨重启存活）、doc_status content_summary 定向刷新；不联动 re-scan/re-extract；空正文/无锚点 400、文档不存在 404、写失败 500
- [x] 1.3.7 `GET /documents/{doc_id}/versions` 升级真实版本历史（PUT 追加；无历史文件回退占位单条 version=1）
- [x] 1.3.8 `document_ext_routes` 挂载进 `lightrag_server.py`（stats/okf_summary/preview/download/markdown/versions 上线；/download 与 document_routes 同名路由按注册序被遮蔽）

### 1.4 检索过滤器（`/query` 参数扩展）

- [x] 1.4.1 `POST /query` 增可选参数 source_filter（raw/markdown/okf，按文档处理阶段过滤，缺省不变）
- [x] 1.4.2 `POST /query` 增可选参数 chunk_type（entity/relation/chunk，非法值 400），在 doc_ids 链路上叠加

### 1.5 本体域（`lightrag/api/ontology_routes.py`）

- [x] 1.5.1 `GET /ontology/classes`：分类树（实体 class 标签聚合 + 计数）
- [x] 1.5.2 `GET|POST /ontology/alignments`：对齐列表 / 人工建映射（相似度建立时计算存储）
- [x] 1.5.3 `POST /ontology/extract`：AI 提取异步任务（失败不留半成品、可重试）
- [x] 1.5.4 `GET /ontology/export`：可下载本体文件（分类树+对齐+原子概念）
- [x] 1.5.5 `GET|POST /ontology/concepts`：原子概念列表 / 新增（同名 409）

### 1.6 用户与权限（`lightrag/api/member_routes.py`）

- [x] 1.6.1 `GET|POST /users`、`PUT /users/{id}`：成员 CRUD（角色枚举固定：管理员/主办律师/协办律师）
- [x] 1.6.2 `GET|PUT /permissions`：角色×六功能开关矩阵读写

### 1.7 设置域（`lightrag/api/config_routes.py`）

- [x] 1.7.1 `POST /config/test`：LLM + Embedding 连通性探测（状态/延迟/维度）
- [x] 1.7.2 `POST /config/save`：原子写回 `.env`（临时文件+rename、保留注释格式、失败保原文件、返回重启提示、不热加载）
- [x] 1.7.3 配置展示只读接口：字段由 `env.example` 键驱动生成，值与 `.env` 对齐

### 1.8 前端接通（`lightrag_webui/src/features/workspace/`）

- [x] 1.8.1 API 客户端扩展：cases/documents 扩展/ontology/users/config 新接口 + 类型
- [x] 1.8.2 看板页：stats + 案件列表泳道渲染（接 kanbanAggregation）、案件切换
- [x] 1.8.3 源料页：统计卡、paginated 扩字段列表、上传/删除/预览/下载、Markdown 页签、OKF 派生卡片
- [x] 1.8.4 分析页：案件对话（/query + prompt 模板）、时间线接口、证据进度、溯源到 chunk
- [x] 1.8.5 检索页：source_filter / chunk_type 过滤器 UI + 溯源展示
- [x] 1.8.6 本体页：分类树/对齐/AI 提取/导出/概念 CRUD
- [x] 1.8.7 设置页：配置只读展示（env 对齐）+ 保存（重启提示）+ 连接测试 + users/permissions 页签

### 1.9 测试与文档

- [x] 1.9.1 后端镜像目录测试：`tests/api/cases/`、`tests/api/ontology/`、`tests/api/config/`（offline 标记；.env 原子写测试指临时文件；删除 busy 409 pin；同名概念 409 pin；第二轮新增：归档族断言（幂等/busy 对照/restore 目标/未归档 404）+ `tests/api/documents/`（PUT markdown 落点/版本追加与 20 版裁剪/回退占位/跨重启/workspace 隔离/400/404/500）+ `tests/api/routes/test_document_lifecycle.py`（上传→列表增长、预览、附件下载列表不减少、删除→列表收缩）
- [x] 1.9.2 前端测试：纯逻辑单测（配置字段映射、本体对齐相似度）+ 关键页渲染测试
- [x] 1.9.3 部署文档：单 worker 约束（案件注册表/users 域进程级）；README 更新

## 2. Verification

- [x] 2.1 验收标准逐条验证（见 proposal.md 验收标准清单）
- [x] 2.2 `openspec validate law-case-workbench --strict` 通过
- [x] 2.3 `./scripts/test.sh tests/api -m offline -n auto --dist worksteal` 通过
- [x] 2.4 `cd lightrag_webui && bun install --frozen-lockfile && bun test && bunx tsc --noEmit && bun run lint` 通过
