# A9-81 — 本地知识管理与对话记忆检索（类 RAG 预设场景）

```text
Status: APPROVED_FOR_IMPLEMENTATION
Task Type: PRODUCT_EXPERIENCE
Target Branch: main（阶段 1 实际分支 feat/a9-81-phase1、阶段 2 实际分支 feat/a9-81-phase2，均经私有 staging PR 交付）
Source Baseline: c75c68a5（设计）；f4a8542f8fa7474247b598e54c21f4c2625a90dc（阶段 1 实施）；cac5f7b845d17d97473f2e02d9f367805cff163b（阶段 2 实施）
Phase-Gate: A9_81_PHASE1_CLOUD_LINUX_VERIFIED
Win7-Validation: NOT_PERFORMED
Decision: ADR-0400（Proposed，设计基线）；ADR-0416（Accepted，阶段 1 实施）
```

> 负责人已于 2026-12-11 正式批准本任务书进入实现阶段，先交付阶段 1（档位 1 MVP，见 §7）。按 `AGENTS.md` C14 / ADR-0290 登记为 `APPROVED_FOR_IMPLEMENTATION`，实施决定见 [ADR-0416](../DECISIONS.md#adr-0416-a9-81-阶段-1本地知识库内核知识工具知识管理场景与内置-skill)。阶段 1 实施记录见 §9。2026-12-12 负责人经调度下达阶段 2 实施任务（§7 阶段 2），沿用 ADR-0400 / ADR-0416，不新增 ADR；实施记录见 §10。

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

---

## 9. 阶段 1 实施记录（2026-12-11）

负责人于 2026-12-11 批准阶段 1。在独立 worktree 的 `feat/a9-81-phase1` 分支实施，基线为 staging `main` 的 `f4a8542f…`。决定见 ADR-0416。

### 9.1 交付内容

- **索引内核**：
  - [a9-document-index.js](../../src/shell/product/a9-document-index.js) 升级为 Schema v2，v1 缓存自动重建，单库上限 256 MiB 且可下调。
  - 新增动作：`knowledge_check`、`knowledge_apply`、`knowledge_search`、`knowledge_status`。
  - [a9-knowledge-chunks.js](../../src/shell/product/a9-knowledge-chunks.js) 负责切片、来源标签与 `<untrusted_knowledge_data>` 包装。
  - [a9-knowledge-service.js](../../src/shell/product/a9-knowledge-service.js) 负责扫描、忽略规则、未覆盖清单、增量同步与孤儿清理。
- **解析**：
  - DOCX 标题路径：`parseKnowledgeDocument`，以及 `office-lite-engine` 的 `headingStyles` 选项，后者仅知识库路径启用。
  - XLSX 与 XLS 采用表头语义行。
  - 文字型 PDF、EML、文本与 Markdown 复用既有解析器。
- **记忆写入**：
  - [a9-knowledge-memory.ts](../../src/workspace/src/a9-knowledge-memory.ts) 实现 manifest 与记忆文件格式，以及 plan、prepare、execute 三步写入链。
  - `A9WorkspaceService` 提供 `planKnowledgeMemory`、`prepareKnowledgeMemory`、`executeKnowledgeMemory`。
- **工具与场景**：
  - Core 侧改动：
    - `OFFICE_READ_TOOLS` / `OFFICE_WRITE_TOOLS` 新增 5 个知识工具。
    - `knowledge` 场景。
    - 记忆写入策略原因。
  - Shell 侧接入：
    - 办公工作流：参数校验、帮助、宿主预览与批准绑定；写入后刷新索引。
    - 运行时 `knowledge` 端口。
    - IPC 场景校验。
    - 工作台「知识管理」选项。
    - 工具卡标签。
- **内置 Skill**：`knowledge-qa-cited`、`knowledge-curate`、`knowledge-memory-capture`。内置 Skill 总数由 4 增至 7，相关计数断言已同步更新。

### 9.2 专项回归（§8）

| 回归项 | 测试 |
|---|---|
| 中文路径与空格；Word 标题切片，含本地化样式 ID；Excel 表头语义与字面值 `0012`；Markdown 与 EML；不可信包装防越界；`document_search` 合同不变 | `src/shell/tests/product/a9-81-knowledge.test.ts` |
| `.doc`、扫描 PDF、加密 PDF、受保护 DOCX、未支持格式、GBK 编码、超限文件进入未覆盖清单；锁文件、`*.tmp`、符号链接、`.git` / `node_modules` / `.agent_recovery` 被忽略；含密钥文件不入库 | 同上 |
| `.xls` 经便携 Python `extract_xls` 作业合同读取；无 Python 时记为 `RUNTIME_UNAVAILABLE` | 同上，Python 为替身。xlrd 未安装于云端 Linux，真实便携 Python 3.8 + xlrd 为 `NOT_PERFORMED` |
| 修改、删除、移出工作区时增量同步与孤儿清理，包括 `document_search` 显式路径条目；检索前新鲜度检查 | 同上 |
| v1 缓存重建；`maxPages` 可配置，越界拒绝 | 同上 |
| 记忆保存、替代与 `active → superseded`；默认只召回 active，`includeSuperseded` 列出历史；记忆与资料冲突并列提示；Checkpoint 撤销后重新索引；陈旧批准与敏感输入被拒绝 | 同上（工作流级，使用真实 `A9WorkspaceService` 与审批授权） |
| 记忆格式往返（BOM 与 CRLF）；manifest 校验；绑定批准；拒绝批准、目标已存在、身份不符、敏感内容、`.knowledge` 符号链接；撤销 | `src/workspace/tests/unit/a9-81-knowledge-memory.test.ts` |
| `knowledge` 场景 10 个工具；Read Only 与 Review 不暴露记忆写工具；策略始终询问并在 Full Access 以下拒绝；读工具免批准；写工具按宿主预览批准且仅执行一次 | `src/core/tests/a9-81-knowledge-scenario.test.ts` |
| 临时目录零残留 | 三个文件均在 `os.tmpdir()` 下建目录，`afterAll` 断言无残留 |

### 9.3 开发机验证（云端 Linux）

- Node 20.17.0，`npm run test:local`：
  - workspace：46 个套件，812 通过，2 项跳过。跳过项为运行器 `NOT_PERFORMED` 过滤：慢检查，以及大小写不敏感文件系统检查。
  - core：47 个套件，1041 通过。
  - shell：122 个套件，2693 通过，12 项跳过。跳过项为运行器 `NOT_PERFORMED` 慢检查过滤的 `test.each` 用例。
  - A9-81 新增 21 项：workspace 7、core 6、shell 8。
- Electron 22.3.27 / Node 16.17.1 / ABI 110，`npm run test:local -- --runtime electron-node`：
  - workspace：46 个套件，812 通过。
  - core：47 个套件，1041 通过。
  - shell：64 个套件，895 通过。依赖 SQLite 的 58 个套件（含 `a9-81-knowledge.test.ts`）因本机 `better-sqlite3` 非 ABI 110 构建，记为 `NOT_PERFORMED`。
  - 另在该运行时下加载新增模块，并完成 DOCX 标题切片与记忆格式往返冒烟。
- 文档与工具检查：`npm run docs:check`、`npm run verify:tools`（含模块依赖方向守卫）、`git diff --check`。结果记录在交付 PR 中。

### 9.4 未执行与残余风险

- Win10 验收机、Win7 SP1 x64 实机、正式门 A/B 与公开推送：`NOT_PERFORMED`。
- 以下项目未执行：
  - 真实便携 Python 3.8 + xlrd 读取 `.xls`。
  - 真实 PDFium 读取文字型或扫描 PDF。
  - ABI 110 SQLite 下的知识库套件。
  - Windows 盘符路径与独占锁（`EBUSY` → `FILE_LOCKED`）的实机诊断。
- 阶段 2（检查器“知识库”标签页、消息“存入知识库”入口）当时未实施，已于 2026-12-12 实施，见 §10。

### 9.5 PR #10 审查修复（2026-12-11）

开发机基线为 `feat/a9-81-phase1` 的 `a6977e1c37f4b84e2406ad0f78bfedef2bc7978c`。在该提交复现 B1～B7 后，沿用 ADR-0416 的批准链和 v2 索引。

- B1、B2。宿主从发布缓冲区生成主文件、被替代记忆和清单的全文预览。通用工具提交 `.knowledge/wiki/<文件名>.md` 的完整 `write` 时，宿主绑定路径、正文、原版本、会话与轮次，批准后写入并记录 Checkpoint。其他通用结构化变更拒绝修改知识资产。记忆继续通过专用工具保存和废止。
- B3。Read Only 的知识查询和先行审计对已预留且尚未创建的工作目录返回未初始化状态。回归通过真实运行时与 SQLite 事件核对 `tool_start`、`tool_end` 和目录创建调用。
- B4、B5。枚举、文件状态检查、正文读取和缓存清理复验目录身份。SQLite 事务在变更前与提交前复核锚点。敏感路径在进入 Worker 前替换为匿名哈希。旧 v2 缓存中的跳过记录先匿名化，下次同步重新分类。
- B6。批准后按成功写入的路径与哈希定向更新，检索只使用本轮确认新鲜的记忆。普通变更先于未变化的瞬态失败项处理。回归包含 40 份积压文档与 20 份运行时不可用的 PDF。
- B7。知识解析以字符串保留 XLSX 数值与公式缓存的 XML 字面值。使用真实工作簿核对 `1.2300` 和 `9007199254740993`，并对照 `document_extract` 的数值输出。
- S1～S3。知识索引的文件变化判据增加 `ctimeNs`。未覆盖清单按路径排序，用 `uncovered.nextStart` 作为 `knowledge_status` 的 `uncoveredStart` 续读。部分扫描只清理已确认范围的缺失条目。

---

## 10. 阶段 2 实施记录（2026-12-12）

负责人于 2026-12-12 经调度下达阶段 2 实施任务。在独立 worktree 的 `feat/a9-81-phase2` 分支实施，基线为 staging `main` 的 `cac5f7b8…`。沿用 ADR-0400 / ADR-0416 的写入链与批准链，不新增 ADR，不修改 `docs/DECISIONS.md`。

头部 `Phase-Gate` 仍为 `A9_81_PHASE1_CLOUD_LINUX_VERIFIED`：该值由 `docs/tasks/README.md` 索引同步校验，本任务约定不改该索引，阶段 2 门值由负责人在合入时一并更新。

### 10.1 交付内容

- **主进程服务**：[a9-knowledge-panel.js](../../src/shell/product/a9-knowledge-panel.js)，由 [a9-agent-runtime.js](../../src/shell/product/a9-agent-runtime.js) 按需创建，运行时关闭时中止同步并丢弃未确认预览。
  - 读取：状态、手动同步、检索、记忆列表与详情。全部经 `ensureWorkdir(false)`，任何模式下都不创建预留的默认工作目录，只写应用数据根的索引缓存。
  - 状态只返回计数、上次同步时间、新鲜度与分页未覆盖清单；敏感路径沿用阶段 1 的 `[redacted]:<sha256>` 匿名化，面板只显示“已隐藏的路径”和计数。
  - 记忆列表与详情由 [a9-knowledge-service.js](../../src/shell/product/a9-knowledge-service.js) 新增的 `memories` / `memory` 读取：目录锚点与符号链接拒绝、ID 与文件名一致性、敏感内容不出主进程、按文件名排序后读取最后 500 个文件，在此范围内按实际更新时间展示、替代链最多 16 级。
  - 同步一次一个，可取消；取消后已完成批次留在索引缓存中。
  - 受限运行时（Electron SQLite 不可用、数据库诊断模式）的 9 个同名方法一律返回不可用，不读索引、不写工作区。
- **写入两步**：
  - 预览：主进程用阶段 1 的 `planKnowledgeMemory` / `prepareKnowledgeMemory` 生成计划，返回每个拟写入文件的全部正文、字节数与 SHA-256，并逐个复核“正文字节数 = 声明字节数、哈希一致”，不一致即 `A9_KNOWLEDGE_PREVIEW_INCOMPLETE`。正文超过 16384 字节为 `A9_KNOWLEDGE_CONTENT_TOO_LARGE`，疑似凭据为 `A9_KNOWLEDGE_SENSITIVE_DATA`，均不生成计划。预览不写工作区。
  - 确认：必须带预览给出的 `planId` 与 `bindingSha256`；主进程重新 prepare 并比对摘要，不一致为 `A9_KNOWLEDGE_PREVIEW_STALE`。之后经办公批准授权执行阶段 1 的 execute（路径守卫、符号链接拒绝、目标前状态复核、CheckpointManager），登记任务、轮次与检查点（「改动」页可审阅和撤销），按成功写入的路径与哈希定向刷新索引。
  - 审计：`knowledge.memory_previewed`、`knowledge.memory_confirmed`、`knowledge.memory_written` 三条 SQLite 事件，均不含正文。
  - 两步都在 `withWorkspaceMutation` 内执行：Read Only 返回 `A9_MODE_READ_ONLY`，对话忙碌或写入槽不可用时拒绝。
- **v9 窄 IPC 与 Preload**：
  - [a9-product-ipc.js](../../src/shell/product/a9-product-ipc.js) 新增 9 个动作：`a9.knowledge.status`、`sync`、`syncCancel`、`search`、`memories`、`memory`、`preview`、`confirm`、`discard`。
  - 只接受 schemaVersion 9、带作用域且有工作区注册表的请求；缺作用域为 `A9_SCOPE_REQUIRED`，格式错误为 `A9_SCOPE_INVALID`，过期为 `A9_SCOPE_STALE`。
  - 负载逐动作 `exactObject` 白名单与边界校验：来源仅 `all|memory|wiki|document`；标题单行且不超过 120 字；标签最多 16 个、每个不超过 32 字；确认必须带 `confirmed: true`。超过 65536 字符的正文在 IPC 层即 fail-closed。
  - [preload.js](../../src/shell/product/preload.js) 新增 9 个绑定作用域的方法；同步与检索列为有意等待，不触发“主进程无响应”提示。
- **检查器「知识库」标签页**：[workbench.html](../../src/shell/product/renderer/workbench.html)、[a9-workbench.js](../../src/shell/product/renderer/a9-workbench.js)、[a9-workbench.css](../../src/shell/product/renderer/a9-workbench.css)。
  - 第五个 `role="tab"`，沿用 `aria-selected` / `tabpanel` 与左右方向键切换，另支持 Home / End。原 `TAB_IDS` 四页常量与全部既有 DOM ID 不变。
  - 概览与同步：已索引文件（文档 / 知识卡 / 记忆）、切片、有效记忆、上次同步、新鲜度；「立即同步」进入同步中状态并可取消，结果按完成 / 部分 / 取消 / 失败分色。
  - 未覆盖文件：可展开，每页 20 条，原因码转中文，敏感文件只显示隐藏提示与计数。
  - 快速检索：关键词、来源筛选（全部 / 已确认记忆 / 知识卡 / 原始文档）、“包含已废止”；结果卡片带来源标签、相对路径、位置坐标、索引时间与文件哈希，记忆结果可直接打开详情。
  - 已存记忆：有效 / 已废止 / 全部筛选，详情显示完整 Markdown 与替代链；“编辑为新版本”（`supersedes`）和“废弃”都走完整预览确认；写入后刷新计数与列表。
  - 空态：未打开工作区时显示中文提示，不显示作用域错误码。
  - 只读态：新增、编辑、废弃禁用并说明原因；状态、同步与检索保留。
  - 样式只用主题变量，浅色 / 暗色共用，无 Chromium 108 以外特性，字号不小于 11px。
- **消息「存入知识库」**：每条终态回复的结果卡片下方新增按钮。
  - 点击只打开预填的表单：标题取自本轮请求首行，正文为回复内容，并显示来源对话 ID；标题、正文、标签均可修改。
  - 必须先“生成预览”查看全部拟写入内容，再“确认写入”。取消、返回修改或关闭对话框都会丢弃主进程中的待确认计划。
  - 正文字节计数实时显示，超过上限时禁用预览。
  - 未打开工作区或只读分析下按钮标记为不可用，点击给出中文提示，只读时附“切换权限”入口。
- **写入与默认工作目录**：可写模式下预览经受保护的工作区服务，与阶段 1 的 `knowledge_memory_save` 工具路径一致，按需创建预留的默认工作目录，并记录“已创建工作目录”系统事件。只读分析在进入服务前即被拒绝。

### 10.2 专项回归

| 回归项 | 测试 |
|---|---|
| 9 个动作缺作用域、旧版本、非法作用域、过期作用域；逐动作白名单与边界；超长正文 fail-closed；非法请求不产生审计事件 | `src/shell/tests/product/a9-81-knowledge-panel.test.ts`（真实 Registry、Runtime、State 与 IPC） |
| Read Only：状态、同步、检索、记忆读取可用，工作区文件树不变；预览、废弃、确认均为 `A9_MODE_READ_ONLY` | 同上 |
| Read Only 下尚未创建的默认工作目录：四类读取返回未初始化，`mkdirSync` 未触及该目录 | 同上 |
| 预览含全部字节且哈希一致、预览不写盘；错误摘要拒绝；确认后磁盘字节与预览逐字节相同；重复确认拒绝；列表、详情、替代链与检索即时可见；三条审计事件不含正文；「改动」可 diff 并撤销 | 同上 |
| 16385 字节 ASCII、16386 字节中文超限；标题、正文、标签含凭据被拒；丢弃的预览不能确认 | 同上 |
| 新版本替代旧记忆（旧文件 `modify` 且绑定原哈希）；默认检索不召回已废止，`includeSuperseded` 召回；废弃记录原因；预览后目标被改动时拒绝且不覆盖 | 同上 |
| 同步互斥与取消；预览字节不全时拒绝且不留待确认计划 | 同上（主进程服务单元） |
| Preload 9 个方法均为带作用域的 v9 请求 | 同上 |
| 标签页 ARIA、第五页、无重复 DOM ID、54 个既有设置 ID 各出现一次、渲染层引用的 ID 均存在、样式约束 | 同上（完整产品渲染脚本 + DOM 夹具） |
| 点击与方向键切换；空态；只读态；同步进度、取消与结构化结果；未覆盖分页与敏感计数；来源筛选与续页；消息存入的预填、完整预览、显式确认、丢弃、字节不全拒绝、超限拦截、过期回退；只读下消息按钮不可用；编辑替代与废弃 | 同上 |
| 临时目录零残留 | `os.tmpdir()` 下建目录，`afterAll` 断言无新增残留 |

### 10.3 开发机验证（云端 Linux）

环境：云端 Linux x64，Node 20.17.0，基线 staging `main` = `cac5f7b845d17d97473f2e02d9f367805cff163b`。

| 命令 | 结果 |
|---|---|
| `npm run test:local -- --module shell` | 通过：125 个套件；2840 项中 2828 通过、12 跳过（既有平台条件跳过，新增文件无跳过）；约 186 秒。脚本按规则把 1 项日常慢检记为 `NOT_PERFORMED`（`DAILY_SLOW`），见下一行 |
| `node scripts/verify_integration.mjs --module shell --test-file tests/product/a9-batch2-contract.test.ts` | 通过：729 项，含上一行排除的日常慢检（B2-A37-01..03） |
| 新增 `a9-81-knowledge-panel.test.ts` | 21 项全部通过 |
| `npm run docs:check` | 通过 |
| `npm run verify:tools` | 通过（120 项） |
| `git diff --check staging/main...HEAD` | 无输出 |
| `npm run verify:pr -- --plan-only --base staging/main` | 计划列出：空白检查、链接与 ADR、shell 日常（Node 与 electron-node）、工具 token 目录与静态估算。前四项之外已单独执行 `test_audit_tool_tokens.mjs`（17 项通过）与 `audit_tool_tokens.mjs --json`（退出 0；工具目录来自未改动的 `src/core`）。electron-node 日常为 `NOT_PERFORMED` |
| 临时目录 | 运行前后对比 `os.tmpdir()`，无新增 `a9-81-panel-*` 或 `win7-verify-*` 目录 |

### 10.4 未执行与残余风险

- Win10 验收机、Win7 SP1 x64 实机、Electron 22 GUI 实操、正式门 A/B 与公开推送：`NOT_PERFORMED`。
- Electron 22.3.27 / Node 16.17.1 双运行时下的 SQLite 套件：`NOT_PERFORMED`。原因与阶段 1 相同，本机 `better-sqlite3` 不是 ABI 110 构建。
- 浅色、暗色主题对比度只按主题变量静态核对，未做实机截图比对。
- 同步取消在批次边界生效；单个大文件解析期间的取消延迟，取决于阶段 1 解析器的取消点。
