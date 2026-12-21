# add-similar-case-lookup

案件分析页嵌入「类案参考」面板：并发查询 Devnors（结构化判例/法条）与 AnySearch（实时动态），归一为「判例参考 / 最新动态」双栏展示；选中判例可一键作为类案证据文档入库（复用原生文档接口链路）。Devnors 与 AnySearch 仅是设置页配置键（现状已就绪），本变更补齐查询与引用闭环。

## 背景与目标

现状盘点：`env.example` 已定义 `DEVNORS_API_KEY` / `DEVNORS_DATA_BASE_URL` / `ANYSEARCH_API_KEY`（`integrations` 分组，调用时读 `.env`）；`POST /config/test` 已实现 Devnors 凭证探测（空体校验，不消耗额度，见 `config_routes.py::_probe_devnors`）。但**没有任何查询入口**：工作台六个模块均无类案能力，类案数据不进案件知识库。

AnySearch 契约来自其 skill 仓库（`anysearch-ai/anysearch-skill`）：HTTP 实时搜索服务，`search` / `batch_search` / `get_sub_domains` / `extract`，支持 vertical domain（legal 域优先于通用搜索），匿名可访问（限额低）。

目标：
1. 分析页内嵌类案参考区：主动检索 + 从当前案件图谱/本体概念自动带入查询词
2. 双源并发归一展示，单源失败互不牵连，面板永不阻断案件分析主流程
3. 类案引用入库走原生 `/documents/text` + `/documents/scan`，与证据页 regenerate 模式一致
4. 未配置优雅置灰（unconfigured），不报错

## 用户场景

1. 主办律师在**分析**页办案，提问前顺手打开类案参考区：查询词已由当前案件图谱（带 `class` 标签实体的概念词）自动带入，确认或改写后发起查询
2. 双栏结果（判例参考 / 最新动态）：判例来自 Devnors，细则摘要与案号可读；动态来自 AnySearch legal 垂直域，标注来源与发布时间
3. 查到高相关判例，点「引用为类案证据」→ 该判例作为文档进入当前案件文档列表，经原生 scan 进入图谱；之后 RAG 检索可引用
4. Devnors 通了、AnySearch 未配 key：判例栏正常、动态栏置灰提示「未配置，见设置」——面板整体不报错
5. Devnors 侧超时：判例栏显示失败原因，动态栏照常可用——同一面板内局部失败

## 设计方向

### 架构 / 整体结构

```
分析页（前端 SearchPage）
 └─ 类案参考区（内嵌面板，不新增导航入口）
     ├─ 检索表单（手动输入 / 从当前案件带入按钮）
     ├─ 判例参考栏 ←──┐
     └─ 最新动态栏 ←──┤ 一次并发、两段归一
后端
 └─ POST /analysis/similar-cases（唯一新增代理端点）
     ├─ _query_devnors()    → Devnors POST {base}/v1/data/query + Bearer key
     └─ _query_anysearch() → AnySearch search（legal 垂直域，get_sub_domains 发现参数）
```

### 核心组件 / 模块划分

后端新增（`lightrag/api/`）：
- `similar_cases_routes.py`：`POST /analysis/similar-cases` 路由（鉴权 + workspace 隔离 + 并发扇出 + 归一化响应）；`devnors_client.py` / `anysearch_client.py` 为模块内函数（或同文件私有函数），各自封装 HTTP 契约、key 读取（调用时读 `.env`，与 `_probe_devnors` 同模式）、超时

前端（`lightrag_webui/src/features/workspace/`）：
- `pages/SearchPage.tsx`：内嵌类案参考区（双栏结果 + 检索表单 + 引用入库按钮）
- `similarCases.ts` 纯函数：查询词自动带入（从案件图谱带 `class` 标签实体取概念词 + 实体名，本体 TBox 概念树兜底）、空图谱退化为手动输入
- 引用入库复用 `regenerate.ts` 的文档写入 + scan 触发链路（`/documents/text` PUT + `/documents/scan`）

### 数据流 / 接口

- **请求**：`POST /analysis/similar-cases`，body `{ query, auto_from_case?, sources? }`，workspace 走 `LIGHTRAG-WORKSPACE` 头沿用现有模式
- **响应**：永不 5xx——`{ cases: [...], updates: [...], meta: { devnors: {status, n}, anysearch: {status, n} }, elapsed_ms }`；status ∈ ok / unconfigured / error
- **查询带入**：前端纯函数从图谱概念词推导；sources 允许「只查判例」（不查动态）
- **引用入库**：`POST /documents/text`（原生，源行 id + 判例正文）→ `/documents/scan`（原生）→ 待处理文档进入 pipeline；失败走证据页既有 toast 模式

### 错误处理

- 单源失败/超时（15s，Devnors 探测同值）/401 → 该段 `status=error` + 摘要，另一段照常返回；整请求仍 200
- 未配置（key 空）→ `status=unconfigured`、空数组、不发起网络调用
- query 为空且 auto_from_case 推导失败 → 422；空案件 workspace 合法（空 segments 不报错）
- 引用入库失败 → toast 提示，案件 KB 不变；成功 → 文档列表可见

### 测试策略

- 后端 `tests/api/similar_cases/`（offline，mock httpx，与 config_routes 探测测试同模式）：双源归一、单源失败隔离、unconfigured、401、空 query 422
- 前端 colocated bun tests：`similarCases.ts` 查询词推导（空图谱退化、手输优先）；SearchPage 渲染双栏 + meta 状态 + 引用按钮触发原生 API
- 门禁：`bun test` + `tsc --noEmit` + `bun run lint`；i18n 12 locale 全补（translationKeys.test 强制）

## 关键决策

1. **单代理端点**：一次请求并发双源归一，前端一次往返；两源客户端为独立函数，失败隔离
2. **默认只读 + 可选入库**：查询结果不进 KB，只在面板展示；引用入库显式触发，复用原生文档接口，不新增写端点
3. **同查双源分栏**：Devnors 负责结构化判例，AnySearch 走 legal 垂直域负责实时动态；`sources` 参数允许单边查询
4. **错误设计**：类案参考是增强能力，任何数据源故障都不得阻断案件分析主流程——最外层永远 200 + meta 局部可见失败
5. **入口在分析页内嵌**：不新增导航模块；查询词双通道（手输 + 图谱概念带入）

## 范围边界

**包含：**
- `POST /analysis/similar-cases` 代理端点（Devnors + AnySearch 客户端、归一响应、并发扇出）
- 分析页类案参考区 UI（检索表单、双栏结果、meta 状态、引用入库按钮）
- 查询词自动带入纯函数（图谱概念词推导）
- 引用入库走原生 `/documents/text` + `/documents/scan`
- i18n 12 locale

**不包含（本次）：**
- 类案结果自动进入 RAG 检索上下文（默认只读，显式引用才入库）
- 类案结果缓存/去重存储（每次查询实时拉取）
- AnySearch 通用 web search / extract / batch_search 的其他用途（仅 legal 垂直域 search）
- Devnors 企业数据/法条检索的独立面板（仅并入判例参考栏）
- 类案对比分析 / 相似度打分（v2）
- AnySearch CLI 技能的集成（服务端直接调 HTTP 端点）

## 验收标准

- [ ] 分析页出现类案参考区，手输与从当前案件带入双通道均可用
- [ ] 查询返回「判例参考 / 最新动态」双栏，两源各自 meta 状态可见
- [ ] 单源失败（超时/401/未配置）不阻断另一源，面板不崩溃，失败段局部可见原因
- [ ] 「引用为类案证据」后该判例进入当前案件文档列表并经 scan 进图谱
- [ ] 未配置（key 空）时对应栏置灰提示，不发起网络调用、不报错
- [ ] 后端镜像目录测试通过（offline）；前端 `bun test` / `tsc --noEmit` / `bun run lint` 全绿；i18n 12 locale 齐全
