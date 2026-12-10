# A9-81 — 本地知识管理与对话记忆检索（类 RAG 预设场景）

```text
Status: DRAFT_READY_FOR_REVIEW
Task Type: PRODUCT_EXPERIENCE
Target Branch: main（批准后在独立特性分支实施，建议 feat/a9-81-knowledge-management）
Source Baseline: c75c68a5
Phase-Gate: A9_81_DESIGN_PENDING_APPROVAL
Win7-Validation: NOT_PERFORMED
Decision: ADR-0400（Proposed）
```

> 本任务书当前处于 `DRAFT_READY_FOR_REVIEW` 状态，不构成实现授权。正式开工须经负责人审阅批准并按 `AGENTS.md` C14 / ADR-0290 登记 `APPROVED_FOR_IMPLEMENTATION` 范围记录与 Accepted ADR。

---

## 1. 背景与目标

当前产品已具备按需文档提取（[a9-document-parser.js](../../src/shell/product/a9-document-parser.js)）、单库 32 MiB 显式文件列表字面检索（[a9-document-index.js](../../src/shell/product/a9-document-index.js)）、工具场景裁剪（[a9-tool-scenarios.ts](../../src/core/src/a9-tool-scenarios.ts)）及工作区 Skill 机制（[a9-skills.ts](../../src/core/src/a9-skills.ts)、[a9-office-skills.ts](../../src/workspace/src/a9-office-skills.ts)），但尚未提供面向文件夹资料与对话沉淀的一体化知识管理能力：

1. 现有 `document_search` 要求调用方每次显式传入文件路径，仅做字面子串匹配，无文件夹级持久源、无增量清理、无相关性排序；
2. Excel 表格按原始单元格文本入库时容易脱离表头语义，检索业务字段时难以定位对应数据行；
3. 对话中形成的口径变更、结论与纠偏没有版本化的本地记忆存储，也无法与原始文档统一检索和对照冲突。

本任务目标是在不引入新运行时、不新增原生依赖、保持 Win7 SP1 x64 纯本地闭环的前提下，交付“知识管理”预设场景，支持把工作区内的 Word、Excel、文字型 PDF 及文本资料与对话记忆统一纳入可检索、可溯源、可撤销的本地知识库。

---

## 2. 已确认的需求决策基线（Q1～Q9）

以下 9 项产品与架构决策已通过需求细化确认，作为本任务设计与验收依据（对应提案 [ADR-0400](../DECISIONS.md#adr-0400-a9-81-本地知识管理与对话记忆检索基线)）：

| 编号 | 决策项 | 基线方案 |
|---|---|---|
| Q1 | 作用域与归属 | 以当前工作区为首期自包含闭环；数据结构预留 1～N 个外部只读资料目录源挂载字段 |
| Q2 | 检索与沉淀路线 | 升级本地 SQLite FTS5（BM25 相关性排序 + 关键词/字面双路径）+ 结构化 Markdown 知识卡沉淀；数据库表结构预留可选 Embedding 向量扩展位 |
| Q3 | 格式与规模边界 | 单库目标 ≤ 1,000 份文件、索引上限扩容至 256 MiB；覆盖 `.docx`、`.xlsx`、`.xls`（经便携 Python）、文字型 `.pdf`（PDFium）、`.md`、`.txt`、`.csv`、`.tsv`、`.log`、`.json`、`.ini`、`.eml`；旧版二进制 `.doc` 与无文字层扫描 PDF 显式跳过并记入未覆盖清单（fail-closed） |
| Q4 | 对话记忆采集与落盘 | 支持用户显式点存与模型提议卡片审批落盘，禁止静默写入；存储为工作区可读 Markdown 文件，并同步入本地 SQLite 索引 |
| Q5 | 外部接口边界 | 首期纯本地闭环，不接入外部网络或内网知识源接口；条目元数据预留 `sourceType` 与 `externalId` 字段供后续连接器扩展 |
| Q6 | 索引同步时机 | 手动触发同步 + 检索前按 `mtime + size` 轻量增量校验；不启用常驻 `fs.watch` 监听 |
| Q7 | Word/Excel 入库策略 | 零模型 Token 消耗自动结构化入库（Word 保留标题层级路径，Excel 拼接表头键值语义）；按需通过知识管理 Skill 将核心文档/专题编译为 Markdown 知识卡 |
| Q8 | 冲突与版本治理 | 记忆条目采用 `active` / `superseded` 版本状态留痕，更新不静默覆盖；检索返回分标 `[已确认记忆]`、`[知识卡]` 与 `[原始文档]`，存在口径冲突时双侧并列呈现 |
| Q9 | UI 形态与分期 | 交付标准体验（右侧检查器新增“知识库”标签页 + 消息快捷存入），拆分为两阶段连续交付（先 MVP 后端/场景/Skill，再补 UI 标签页） |

---

## 3. 持久化格式与索引规格

### 3.1 工作区可读资产（`.knowledge/`）

所有写入均走工作区路径安全守卫、目录身份锚点校验、符号链接拒绝与 `CheckpointManager` 撤销记录；全部文本采用 UTF-8 无 BOM、LF：

- `.knowledge/manifest.json`（`schemaVersion: 1`）：记录工作区知识源配置（含预留 `externalReadOnlySources` 数组）、忽略模式、最近一次同步时间戳与未覆盖文件摘要统计。
- `.knowledge/memories/<YYYYMMDD>-<shortId>.md`（`schemaVersion: 1`）：使用 ASCII 安全短文件名防止 Win7 路径超长。YAML Frontmatter 固定包含：
  - `schemaVersion`: `1`
  - `id`: 稳定唯一标识
  - `title`: 简短主题
  - `status`: `active` | `superseded`
  - `sourceType`: `conversation_memory` | `local_file` | `external_api`
  - `sourceSessionId`: 来源对话 ID（可选）
  - `createdAt` / `updatedAt`: ISO-8601 UTC 时间戳
  - `supersedes`: 被替代的旧记忆 ID（可选）
  - `tags`: 字符串数组
- `.knowledge/wiki/*.md`：由用户按需调用知识管理 Skill 提炼生成的专题知识卡与目录索引（如 `MOC.md`），原件只读不修改。

### 3.2 本地 SQLite 索引缓存（应用数据根）

继续沿用应用数据根隔离存储（不污染工作区文件树，不进入 Git 跟踪），升级 [a9-document-index.js](../../src/shell/product/a9-document-index.js) 或并行扩展为知识库索引模块：

- Schema 版本化至 `user_version = 2`（不破坏既有 `document_search` 契约；旧缓存可平滑重建）。
- 核心表结构：
  - `sources`：登记源 ID、根目录规范路径、类型（`workspace` / `external_readonly`）、上次同步时间。
  - `files`：记录相对路径、`source_id`、`sha256`、`size_bytes`、`mtime`、`status`（`indexed` | `skipped`）、`skip_reason`。
  - `chunks`：记录切片 ID、来源分类（`document` | `wiki` | `memory`）、文件路径、定位元数据 JSON（页码/标题路径/Sheet 与行号/行范围）、`memory_status`、`file_sha256`、正文文本。
  - FTS5 索引表：`text_index`（支持 BM25 相关性打分）与 `gram_index`（覆盖中文单字、双字与短词精确召回）。
  - 扩展预留表：`chunk_embeddings`（记录 `chunk_id`、`model_id`、`dims`、`vector_blob`，首期留空不强制启用）。
- 资源与安全配置：单库上限可配置并扩容至 256 MiB（`page_size = 4096`、`max_page_count = 65536`）；保留 `trusted_schema = OFF`、`secure_delete = ON`、Worker 线程执行、超时保护与取消信号。
- 过期记录清理：同步时自动移除源目录中已删除或移出工作区的文件及其切片与 FTS 条目（一并缓解既有缓存孤儿累积问题）。

---

## 4. 解析、切片、检索与溯源契约

1. **格式解析与结构化切片**：
   - `.docx`：复用 `office-lite-engine`，按段落与表格行切片，附加最近标题层级路径（Heading Breadcrumb）与块序号。
   - `.xlsx` / `.xls`：`.xlsx` 复用 `office-lite-engine`，`.xls` 经现有便携 Python 路径受控读取；自动识别首个非空表头行，将每行拼接为 `Sheet名 | 表头1: 值1 | 表头2: 值2` 入索引，同时保留 `sheet + row` 坐标与原始数值/缓存值字面值（不执行宏，不做公式重算）。
   - 文字型 `.pdf`、`.eml`、纯文本/Markdown：复用现有 PDFium 提取器与 [a9-document-parser.js](../../src/shell/product/a9-document-parser.js)，按页或按行段切片。
2. **默认忽略与未覆盖显式报告（fail-closed）**：
   - 扫描默认忽略 `.git`、`.agent_recovery`、`node_modules`、`~$*` 办公锁文件、`*.tmp` 与符号链接。
   - 遇到 `.doc`、无文字层扫描 PDF、加密文件、不支持编码或超单文件安全限额的文件时，不静默丢弃，必须写入未覆盖清单（相对路径 + 结构化原因码）。
3. **检索与不可信数据包装**：
   - 支持来源过滤（`all` | `memory` | `wiki` | `document`）、默认仅召回 `active` 记忆（可选包含 `superseded` 历史）以及 BM25 + 单双字融合排序。
   - 返回载荷统一包裹在 `<untrusted_knowledge_data>` 标记内，强制附带来源标签（`[已确认记忆]` / `[知识卡]` / `[原始文档]`）、相对路径、位置坐标、时间戳或 `fileSha256`。

---

## 5. 工具面、场景预设与内置 Skill

### 5.1 工具场景

在 [a9-tool-scenarios.ts](../../src/core/src/a9-tool-scenarios.ts) 新增 `knowledge`（知识管理）场景档位，默认暴露知识检索、文档读取、计划更新、向用户提问与记忆保存入口，其余工具仍可经 `tool_catalog_enable` 按需展开。

### 5.2 工具清单

| 工具名 | 权限类别 | 职责与边界 |
|---|---|---|
| `knowledge_status` | 只读 | 返回当前知识库统计（已索引文件数、切片数、记忆数、上次同步时间、未覆盖文件清单） |
| `knowledge_sync` | 只读扫描原件 + 写应用数据根缓存 | 按 `mtime + size` 增量扫描源目录、解析变更文件、清理已删条目；禁止修改或删除工作区原件；支持取消与进度报告 |
| `knowledge_search` | 只读 | 在已同步知识库中检索文档、知识卡与记忆；查询前执行轻量新鲜度检查，返回带来源与坐标的不可信片段 |
| `knowledge_memory_save` | Full Access（目标绑定审批 + Checkpoint） | 预览拟写入的 `.knowledge/memories/*.md` 内容与替换关系（可选 `supersedes` 旧 ID），经操作员批准后落盘并同步索引 |
| `knowledge_memory_supersede` | Full Access（目标绑定审批 + Checkpoint） | 将指定记忆条目状态更新为 `superseded` 并留痕原因与时间，批准后落盘并更新索引 |

### 5.3 内置 Skill

扩展内置技能安装清单（复用现有非覆盖、32 KiB 限额、审批绑定与 Checkpoint 撤销机制），提供 3 个知识管理 Skill：

1. `knowledge-qa-cited`：基于 `knowledge_search` 与 `document_extract` 逐条附来源作答；知识库未覆盖时直接说明缺口；当记忆与原始文档口径冲突时并列列出双侧证据与日期，由操作员裁决。
2. `knowledge-curate`：按用户指定范围将重点 Word/Excel 或专题整理为 `.knowledge/wiki/*.md` 知识卡与目录索引 `MOC.md`，保留原件路径与 `fileSha256`。
3. `knowledge-memory-capture`：在对话中识别新业务规则、口径变更或纠偏结论时，起草结构化记忆条目并发起 `knowledge_memory_save` 审批，禁止静默写入。

---

## 6. 安全、权限与 Win7 SP1 x64 边界

1. **零新增外部依赖**：不新增原生 C++ 模块、第三方运行库、联网权限、外部程序或 Win10+ 专属 API；保持既有 Win7 SP1 x64 打包输入锁与便携部署模型不变（`.xls` 与文字型 PDF 继续遵守既有便携运行时与系统补丁前置）。
2. **Renderer 隔离**：渲染进程不直接读写 `.knowledge/` 或 SQLite 索引库，所有操作必须经 Schema IPC 与主进程服务转发。
3. **提示词注入防线**：文档正文、知识卡与记忆正文均属不可信数据，绝不能自动授权写入、执行 Shell 或绕过审批。
4. **权限模式约束**：Read Only 模式下禁用 `knowledge_memory_save`、`knowledge_memory_supersede` 及任何工作区写入；Full Access 下所有记忆写入与 Skill 安装均执行目标绑定确认并写入 SQLite 审计与 Checkpoint。
5. **Win7 路径与锁兼容**：完整兼容中文路径、空格、盘符与反斜杠；扫描阶段安全跳过 Office `~$` 锁文件并在文件被独占占用时返回结构化诊断而非崩溃。

---

## 7. 分阶段交付计划与停止条件

### 阶段 1（档位 1 MVP：内核 + 工具 + 场景 + Skill）

- 范围：索引 Schema v2（含 BM25、单双字、256 MiB 上限与过期条目清理）、Word 标题路径与 Excel 表头语义切片、`.xls` 接入、`.knowledge/` 记忆落盘与版本状态管理、5 个知识库工具、`knowledge` 场景档位、3 个内置 Skill，以及现有审批卡片接入。
- 不包括：独立知识库侧边栏面板、外部网络/内网 HTTP 连接器、Embedding 向量推理调用、旧版 `.doc` 与扫描 PDF OCR。

### 阶段 2（档位 2 标准体验：检查器“知识库”标签页）

- 范围：右侧检查器新增“知识库”标签页（显示已索引计数、未覆盖清单、一键同步与进度、已存记忆列表及查看/编辑/废弃入口）；聊天消息区新增“存入知识库”快捷入口（回填并触发确认流程）；同步完成渲染层契约测试。
- 不包括：跨工作区全局管理大屏、可视化知识图谱与第三方富文本编辑器。

### 停止条件

满足以下任一条件即停止推进并向负责人报告：

1. 需要引入新的第三方 npm/Python/原生依赖、修改现有打包输入锁或依赖 Win10+ 系统 API；
2. 索引扩容或解析逻辑破坏既有 `document_search` / `document_extract` 合同或导致模块依赖方向检查失败；
3. 发现记忆写入路径绕过目标绑定审批、Checkpoint 撤销或安全路径/符号链接校验；
4. Electron `22.3.27` / Node `16.17.1` 兼容门禁或开发机核心回归持续失败且两轮诊断未闭环。

---

## 8. 验证与验收计划

- **开发机验证（阶段 1 / 阶段 2 各自闭环）**：
  - `npm run docs:check` 与 `npm run verify:tools`（含模块依赖方向守卫）；
  - 受影响模块单元测试与集成测试（Node `20.17.0` 及随包 Electron `22.3.27` / Node `16.17.1` 双运行时）；
  - 专项回归：中文路径与空格、Word 标题切片、Excel 表头语义检索与数值字面保真、`.xls` 便携读取、`.doc`/扫描 PDF 未覆盖清单、删改文件增量同步与孤儿清理、记忆 `active → superseded` 冲突对照与 Checkpoint 撤销、Read Only 拒绝写入、临时目录零残留。
- **目标机与发版边界**：
  - Win10 验收机验证、Win7 SP1 x64 实机验证、正式门 A/B 与公开推送均不在设计阶段执行，实施阶段完成开发机验证后另行安排；未执行前一律记为 `NOT_PERFORMED`。
