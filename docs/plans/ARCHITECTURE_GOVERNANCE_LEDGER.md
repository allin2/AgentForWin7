# 架构治理统一台账（R1）

状态：`DRAFT_READY_FOR_REVIEW`。本台账记录治理批次与候选任务，不构成新的实现授权。
授权登记见[任务索引](../tasks/README.md#当前工作与待批准任务)中的“架构治理 R1”段落。
基线提交 `0dea4bbc4501e8a740e5af184359d8193c7b9fb2`（`main`）。
R1 四批位于 `gov/arch-governance-r1`（`db530d72…`）。第一轮复审修复位于 `gov/arch-governance-r1-fix1`（`ce7f8a90…`，自 `db530d72…` 派生）。
第二轮复审修复位于 `gov/arch-governance-r1-fix2`（`bea0a7ba…`，自 `ce7f8a90…` 派生）。
第三轮复审修复位于 `gov/arch-governance-r1-fix3`（`898620b3…`，自 `bea0a7ba…` 派生）。
第四轮复审修复位于 `gov/arch-governance-r1-fix4`（`f2a18fff…`，自 `898620b3…` 派生）。
第五轮复审修复位于 `gov/arch-governance-r1-fix5`（`d7ac864d…`，自 `f2a18fff…` 派生）。
第六轮复审修复位于 `gov/arch-governance-r1-fix6`（`966834cb…`，自 `d7ac864d…` 派生）。
第七轮复审修复位于 `gov/arch-governance-r1-fix7`（`3f2616e2…`，自 `966834cb…` 派生）。
第八轮复审修复位于 `gov/arch-governance-r1-fix8`（`b8594b39…`，自 `3f2616e2…` 派生）。
当前工作分支为 `gov/arch-governance-r1-fix9`，自 `b8594b39…` 派生，记录见 §3 R1-fix9。
全部结论的证据层级为开发机（Linux，Node 20.17.0）。Win10、Win7 实机验证为 `NOT_PERFORMED`。
独立复审：第一轮 GPT-6.2 Sol Max 复审 `db530d72…` 结论为 `FAIL`（P0=0、P1=1、P2=4），5 项已在 fix1 修复。
第二轮 GPT-6.2 Sol Max 复审 `ce7f8a90…` 结论为 `FAIL`（P0=0、P1=1、P2=3），4 项已在 fix2 修复。
第三轮 Antigravity · Gemini 4 Hydrogen（`xhigh`）复审 `bea0a7ba…` 结论为 `FAIL`（P0=0、P1=0、P2=3）。
该轮确认第二轮 S2、S3 为 `CLOSED`；S1（词法器）与 S4（台账口径）剩余的 3 项 P2 已在 fix3 修复。
第四轮 Antigravity · Gemini 4 Hydrogen（`xhigh`）复审 `898620b3…`（代码 `f0963edc…`）结论为 `FAIL`（P0=0、P1=0、P2=5）。
该轮确认第三轮 T3 为 `CLOSED`；5 项 P2 均属 S1（词法器），已在 fix4 修复。
第五轮 Antigravity · Gemini 4 Hydrogen（`xhigh`）复审 `f2a18fff…`（代码 `14b35b3f…`）结论为 `FAIL`（P0=0、P1=0、P2=4）。
该轮确认第四轮 P2-1、P2-2 在当时场景下通过；4 项 P2 均属 S1（词法器），另记录类 `static {}` 块语义差异，均已在 fix5 修复。
第六轮 Antigravity · Gemini 4 Hydrogen（`xhigh`）复审 `d7ac864d…`（代码 `343ae6a4…`）结论为 `FAIL`（P0=0、P1=0、P2=3）。
该轮确认第五轮 P2-2、P2-3 与类 `static {}` 块为 `CLOSED`；3 项 P2 均属 S1（词法器），其中 `ADV-1e` 是 fix5 相对 fix4 的回退，均已在 fix6 修复。
第七轮 Antigravity · Gemini 4 Hydrogen（`xhigh`）复审 `966834cb…`（代码 `67fb9e3e…`）结论为 `FAIL`（P0=0、P1=0、P2=1），另记 1 项非阻断边缘残留。
该轮确认第六轮 P2-1、P2-2 与 3 项边缘项为 `CLOSED`；P2-1 属 S1（词法器），与边缘残留均已在 fix7 修复。
第八轮 Antigravity · Gemini 4 Hydrogen（`xhigh`）复审 `3f2616e2…`（代码 `6a302f00…`）结论为 `FAIL`（P0=0、P1=0、P2=3）。
该轮确认第七轮全部记录问题为 `CLOSED`（R1-fix7 已 `CLOSED`）；3 项 P2 均属 S1（词法器）的既有差异，均已在 fix8 修复。
第九轮 Antigravity · Gemini 4 Hydrogen（`xhigh`）复审 `b8594b39…`（代码 `2ba41782…`）结论为 `FAIL`（P0=0、P1=0、P2=7）。
该轮确认第八轮 P2-1～P2-3 为 `CLOSED`；7 项 P2 均属 S1（词法器），已在 fix9 按负责人选定的路线 A 修复：删除手写词法器，改用仓库已锁定的 TypeScript AST。
按负责人决定（2026-11-30 UTC，协调者转达）取消第十轮外部独立复审，记为 `NOT_PERFORMED`，由单独的 Claude 按 `/goal` 完成开发机自验与收尾。
开发机自验不等于独立复审。第一轮至第九轮的独立复审记录保留，合并 `main` 与推送仍由负责人决定。
本段为 R1 的历史记录。R1～R4 已合入 `main`，当前基线为 `91bd84ed…`，见 §9.3 第 1 条。后续按选项甲执行的修复、对照表与订正见 §10。

行号约定：§1、§2、§4 中 `文件:行` 若未另注，均指基线 `0dea4bbc` 的位置，即问题发现时的证据。
当前分支已改动的位置另注“当前”。各批次改动后的现状以 §3 为准。

## 1. 轻量全局架构概览

以下“事实”由基线源码核对，当前分支的变化在证据列另注；“推断”与“待核实”单独标注。

| 维度 | 已确认事实 | 证据位置 |
|---|---|---|
| 模块 | 7 个 TS 包：core、gateway、git-adapter、runner、shell、state、workspace；各包 `rootDir: ./src`，独立 `dist` | `src/*/tsconfig.json`、根 `package.json` |
| 组合根 | `src/shell/product/*.js`（Electron main 进程 JS）按 `X/dist` 字符串延迟加载 6 个兄弟包；包内产品源码之间无直接 import | 基线 `src/shell/product/main.js:254`、`desktop-host.js:20`、`a9-agent-runtime.js:38`；当前三处均调用 `a9-package-runtime.js` 的 `resolveProductSibling`（`main.js:255`、`desktop-host.js:22`、`a9-agent-runtime.js:40`） |
| 依赖方向 | 基线：构建闭包由 `verify_integration.mjs` 手工声明，无自动检查。当前：模块清单、`dist` 依赖、构建顺序与依赖方向规则只在 `scripts/lib/module_graph.mjs` 维护，`verify_integration.mjs` 每次 build/test 前用已锁定的 TypeScript AST 扫描；兄弟包导入只出现在测试与组合根 | 基线 `scripts/verify_integration.mjs:39`；当前 `scripts/lib/module_graph.mjs`（`MODULE_DEPENDENCIES`、`scanModuleDependencies`） |
| 打包 | 发布构建整体复制 `src/shell/product` 和各包 `dist`；各历史版本的完整性清单逐个列出 product 文件名 | `scripts/release/build-a9-product-v3.mjs:690`、`release/win7-product-v3/a9-package-integrity*.cjs` |
| 状态所有权 | SQLite Schema 4 由 state 包 `A9PersistenceManager` 拥有；主进程维护唯一活动对话；Renderer 无 fs/进程/凭据能力 | `docs/ARCHITECTURE.md` §10–§11 |
| 外部契约 | Schema IPC 9、SQLite Schema 4、Provider OpenAI-compatible SSE、Office 工具错误码（模型与 UI 可见） | `docs/ARCHITECTURE.md`、`src/shell/src/ipc/schema.ts` |
| 验证入口 | `npm run build`、`npm run test:local`（日常 7 模块）、`npm test`、`npm run docs:check`、`npm run verify:tools`。基线默认 CI 只跑 `check_docs.mjs` 与 `test:local`；当前 docs job 另安装 `src/runner` 锁定依赖（不运行生命周期脚本）并跑 `npm run verify:tools` | `scripts/README.md`；`.github/workflows/ci.yml` |

推断：Office 六个宿主模块（archive、batch、mail、report、skills、template）由同一模板复制生成，因此共享规则漂移风险高。
待核实：仓库外是否存在直接 require `workspace/dist/a9-office-*.js` 内部函数的调用方。当前仓库内无此类引用。

## 2. 统一任务台账

状态取值：`DONE`、`IN_PROGRESS`、`BLOCKED_DECISION`、`DEFERRED`、`CLOSED`。`CLOSED` 表示负责人裁定不做。
G-02、G-06、G-10、G-11 的状态按 2026-12-01 选项甲更新，依据见 §4 与 §10；其余行保留 R1 原文。

| ID | 问题与证据 | 影响范围 | 预期收益 | 成本与风险 | 验收条件 | 状态 | 阻塞或说明 |
|---|---|---|---|---|---|---|---|
| G-01 | Office 宿主内核六处复制：身份形状规则、canonical JSON、深冻结、五字段文件身份、常规文件/目标缺失检查、描述符复核哈希。证据：`src/workspace/src/a9-office-{archive,batch,mail,report,skills,template}.ts` 各自的 `validateIdentity`/`identityKey`/`fileStat`/`absent`/`canonicalJson`/`freeze`，以及 archive/batch 两份 `hashFile` | workspace 包 6 个 Office 服务；经 `A9WorkspaceService` 被 core 工具与 shell 组合根调用 | 每条规则只有一个实现；身份规则或 TOCTOU 哈希序列只改一处 | 低：纯内部函数，错误码保持各模块字面量；计划哈希依赖 canonical JSON 字节，实现逐字保留 | 6 模块错误码不变；canonical JSON 字节不变；内核契约测试含变异反例；workspace 与 shell 回归通过 | `DONE` | 批次 B2；第一轮复审 F3、F4 已于 fix1 修复；第二至八轮复审无本批发现；第九轮复审 `NOT_PERFORMED` |
| G-02 | Office 相对路径规则分歧：保留内部临时前缀集合不一致。archive 输出拒绝 `archive/batch/transfer/tpl/rep/mail/skl`；mail 拒绝前 6 项；report 拒绝前 5 项；template 拒绝前 4 项；batch 只按 `excluded()` 拒绝 `.git`/`.agent_recovery`/`~$`/隔离区；skills 不接受调用方路径。证据：各文件 `relativeName`/`relativeDir`，逐模块行号见 §4 P-01 表 | Office 工具的输出路径校验（模型可见拒绝码） | 一处维护保留前缀与 Windows 保留名规则 | 统一会让当前允许的路径被拒绝，属于行为变更 | 负责人裁定统一的保留前缀集合后再实施 | `DEFERRED` | 负责人裁定只收紧输出路径，随下次修改 Office 宿主实施，需新增 1 条 ADR。见 §4 P-01、D-01 与 §10.4 |
| G-03 | 模块依赖图无自动约束：构建闭包手工声明，测试新增兄弟 `dist` 导入时 `--module X` 定向运行会加载未重建的旧产物；包内产品源码新增兄弟导入也无检查 | `scripts/verify_integration.mjs`、7 个包的测试与源码 | 依赖方向可执行；定向测试不再静默使用旧 `dist` | 低：只读扫描，当前违规 0；存量反向测试依赖建立基线 | 新守卫进入每次 build/test；反例测试证明能拦截新增违规 | `DONE` | 批次 B3；第一轮复审 F1、F2 已于 fix1 修复；第二轮复审 S1（P1）、S2、S3（P2）已于 fix2 修复；第三轮复审 T1、T2（P2，S1 残留）已于 fix3 修复；第四轮复审 P2-1～P2-5（S1 残留）已于 fix4 修复；第五轮复审 P2-1～P2-4（S1 残留）与类静态块差异已于 fix5 修复；第六轮复审 P2-1～P2-3（S1 残留，含 fix5 回退）已于 fix6 修复；第七轮复审 P2-1（S1 残留）与 1 项边缘残留已于 fix7 修复；第八轮复审 P2-1～P2-3（S1 残留）已于 fix8 修复；第九轮复审 P2-1～P2-7（S1 残留，含 fix8 回退）已于 fix9 改用 TypeScript AST 修复，S1 的手写词法器已删除；第十轮外部独立复审按负责人决定取消（`NOT_PERFORMED`） |
| G-04 | 组合根的兄弟模块定位逻辑三处复制（`../../X`、`../X` 两级候选），错误文本各异。证据：`src/shell/product/main.js:254`、`desktop-host.js:20`、`a9-agent-runtime.js:38` | Shell 主进程启动、A8 宿主、A9 运行时 | 打包布局知识一处维护 | 低；新增 product 文件会波及历史完整性清单，因此只能复用现有文件 | 三处加载路径与错误文本不变；Shell 回归通过 | `DONE` | 批次 B4；第一至八轮复审无本批发现；第九轮复审 `NOT_PERFORMED` |
| G-05 | 活动对话读取规则两处复制。证据：`src/shell/product/a9-product-ipc.js:91`、`a9-workspace-registry.js:10` | IPC 范围校验、工作区注册表 | 活动对话判定一处维护 | 低 | IPC 与注册表回归通过 | `DONE` | 批次 B4；第一至八轮复审无本批发现；第九轮复审 `NOT_PERFORMED` |
| G-06 | 凭据脱敏实现分散：实际 17 处脱敏、拦截或过滤边界，位置见[对照表](CREDENTIAL_REDACTION_BOUNDARY_MATRIX.md) | 安全边界：日志、审计、持久化前扫描 | 脱敏规则单一来源 | 高：属于安全语义；各处输入类型与覆盖范围不同 | 负责人与安全文档确认统一口径后另立任务 | `DEFERRED` | 只读对照表已完成。不合并实现，3 类缺口按触发条件逐点立项。见 §4 P-02 |
| G-07 | 产品源码（`src/<包>/src/**` 与 `src/shell/product/**`，含 renderer）中，除 Office 内核外另有 11 份排序键 JSON 实现。行号在基线 `0dea4bbc` 与当前分支一致，另注者除外。同名 `canonicalJson` 7 份：core `approval-binding.ts:34`、`context-manager.ts:220`；state `store.ts:293`、`a8-persistence.ts:1041`（键排序在同文件 `sortJson`，`:1045`）；workspace `review-staging.ts:228`；runner `approval.ts:176`；shell `desktop-host.js` 基线 `:1840`、当前 `:1837`（B4 在其上方净删 3 行）。不同名 4 份：core `a9-agent-loop.ts:411` `canonicalizeArgsJson`；core `loop-control.ts:119` `canonicalize`（序列化入口 `stableSerialize`，`:115`）；workspace `trusted-write.ts:475` `stableJson`；renderer `conversation-projector.js:198` `stableJson`。Office 宿主在基线另有 4 份 `canonicalJson`（mail `:59`、report `:50`、skills `:108`、template `:57`），B2 已合并为 `a9-office-kernel.ts:20` `officeCanonicalJson`，属 G-01。核对方法：对两个提交的全部 `.ts/.tsx/.mts/.cts/.js/.cjs/.mjs` 文件（排除 `node_modules`、`dist`）做 TypeScript AST 扫描。扫描找出 30 行以内（含匿名函数与回调）、同时含 `Object.keys/entries(…)…sort(` 键排序与 `JSON.stringify` 或自递归的函数，再逐项人工确认，并以同名与同义函数名 grep 复核。产品源码命中数：基线 15、当前 12。不纳入的命中数（基线与当前相同，fix3 在 `0dea4bbc` 与 `f0963edc` 上用同一扫描复核）：测试 `src/*/tests/**` 4，即具名 `canonical`（`src/shell/tests/product/a9-06-driver-entry.cjs:120`）与 3 个匿名测试回调（fix2 记为 3，有误）；工具与发布脚本 `scripts/**` 17，含 `scripts/mvp_acceptance/win7_coordinator/{core,lease}.mjs`；历史候选发布物 `release/**` 26，其中逐版本报告 `a9-win7-*-report.cjs` 23；历史证据 `docs/reports/**` 2；原型 `spikes/**` 1，即 `spikes/02-terminal-containment/acceptance/runner/runner-win7-harness.js:25-31` `sortValue`，同文件 `:33` 的 `canonicalJson` 是不含 `Object.keys` 的 1 行包装，不单独计数（fix2 记为 2，有误）。这些命中含只做键集合比较的校验函数，未逐项定性。`a9-agent-runtime.js:1730` 对句柄数组排序后序列化，不是键排序，不计入 | 审批绑定、工具参数绑定摘要、Runner 审批、Review 暂存、持久化与事件哈希、循环控制、可信写入、Renderer 投影 | 统一可减少哈希口径歧义 | 中高：`undefined`、数组、非有限数值与键排序（`localeCompare` 与默认排序）处理不同，合并会改变已持久化哈希 | 先逐一建立字节级对照，再决定是否合并 | `DEFERRED` | 语义不同，不属于无理由重复；第二轮复审 S4 指出漏列与行号，已于 fix2 订正；第三轮复审 T3 指出 `spikes/**` 口径，已于 fix3 订正 |
| G-08 | `diceSimilarity` 两份（`readonly.ts:516`、`replace.ts:128`） | 文件名纠错建议、替换锚点提示 | — | — | — | `DEFERRED` | `bigrams` 归一化不同（replace 做 trim+小写），属于不同策略，保留 |
| G-09 | 下层测试反向依赖组合根：state 测试 4 个文件 require `shell/product`，gateway 测试 1 个文件 require `shell/product/a9-agent-runtime` | state、gateway 测试与 shell 组合根 | 下层包可独立验证 | 中：需把纯函数（历史检索、持久化上下文）下沉到 state | B3 以基线冻结存量并阻止新增；下沉另立批次 | `DEFERRED` | 存量基线见 `scripts/lib/module_graph.mjs`，fix1 起精确到 5 条（源文件, 目标）边 |
| G-10 | 发布完整性清单逐版本列出 product 文件名（21 份 `a9-package-integrity*.cjs`，另 1 份 `a9-batch2-package-integrity.cjs`） | 打包与历史候选复核 | 原记录：新增 product 文件无需改历史清单 | 高：历史候选合同不得改写 | 负责人裁定 | `CLOSED` | 原前提不成立：清单只列必含文件并逐项检查存在，新增 product 文件不违反历史清单。不做，见 §4 G-10 |
| G-11 | 巨型文件：`a9-workbench.js` 7699 行、`a9-agent-runtime.js` 5219 行、`a9-persistence.ts` 4941 行（`91bd84ed…`）。基线 `0dea4bbc…` 为 7643、5120、4943 行 | Renderer、A9 运行时、State | 降低理解与并行修改冲突 | 高：分别承载 UI 状态、运行时闭包状态与 SQLite Schema 4 | 指定所有者后按职责拆分 | `DEFERRED` | Phase C C1 批次 3 已完成，拆出 6 个文件：`a9-card-renderers.js` 与 `a9-runtime-{office,model-failure,redaction,persisted-context,unavailable}.js`。State 未拆。触发条件见 §10.4 |
| G-12 | 7 包构建模块清单在多处重复：基线 `verify_integration.mjs:27`（当前已迁至 `scripts/lib/module_graph.mjs`）、`build-a9-product-v3.mjs:33`（`RUNTIME_MODULES`）与 `:692`（打包复制的 6 包列表）。`context_project.mjs:105` 的 `MODULE_PROFILES` 不是该清单：它是上下文投影的主题分类表，共 8 键，含非包的 `office`，其 `shell` 指 TrustedShell 主题，不随包增删同步，不纳入本项 | 构建、打包 | 模块增删一处维护 | 打包工具改动需 `verify:release` 与发布合同复核 | B3 先让 verify 入口与守卫共用一份图；打包工具另行处理 | `DEFERRED` | 打包工具属发布路径；打包与上下文脚本 R1 未改，行号基线与当前一致 |
| G-13 | core 内 4 份相同的 `sha256(string)`（`context-compactor.ts`、`context-manager.ts`、`tool-observation.ts`、`working-memory.ts`） | core | 很小 | 低 | — | `DEFERRED` | 收益不足以单独成批 |
| G-14 | `a9-office-template.ts` 中 `SAFE_TAG_RE`、`EMPTY_SHA256` 未使用；标签校验实际在 Worker `office-template-core.js:24` 执行 | workspace | 删除死代码 | 低 | `tsc --noUnusedLocals` 无该两项 | `DONE` | 按 ADR-0397 删除 `src/workspace/src/a9-office-template.ts` 内 `SAFE_TAG_RE` 与 `EMPTY_SHA256`，未使用符号诊断已清零 |

## 3. 批次记录

批次结果按“完成内容、迁移与删除、验证、防回归约束、提交、剩余事项”记录。
提交 SHA 在下一次台账更新时补录；最终 SHA 见交付报告。

### B1 台账与范围登记

- 完成：建立本台账与全局概览，在任务索引登记治理范围。
- 迁移与删除：无代码变更。
- 验证：`npm run docs:check` 通过（434 文件、100 任务书）。
- 提交：`334aa9f1e40c15445c4bc16788d810e0b6b3d407`。
- 剩余：无。

### B2 Office 宿主内核单一实现（G-01）

- 完成：新增 `src/workspace/src/a9-office-kernel.ts`，作为 Office 宿主共享规则的唯一实现。
  内核负责身份形状、canonical JSON、深冻结、五字段文件身份、常规文件检查、目标缺失检查和描述符复核哈希。
- 迁移：archive、batch、mail、report、skills、template 六个模块改为调用内核。
  各模块保留自己的错误类和 `fail()`，错误码字面量仍写在本模块，经回调传入内核。
- 删除：六份 `validateIdentity`/`identityKey`、六份 `freeze`、四份 `canonicalJson`、六份文件身份构造、六份 `fileStat`/`absent` 主体，以及 archive/batch 两份 `hashFile` 主体。
- 收益证据：身份规则（三键、`^[\w.-]{1,128}$`）由 6 处降为 1 处。TOCTOU 哈希序列（开前 lstat、fstat 比对、分块读、读后 fstat 与路径复核）由 2 处降为 1 处。
- Deletion Test：删除内核后，六个调用方需要重新各自持有上述规则，调用方知识增加，因此保留该层。
  模块内的单行包装（如 `fileStat`）只绑定错误码，删除后每个调用点都需重复写错误码，因此保留。
- 方案比较：基准为保持现状；备选为“前缀工厂”（`createOfficeKernel('ARCHIVE')` 拼接错误码）。
  选用回调方案，理由是错误码在源码中保持完整字面量，可被检索，且不改变任何对外错误码。
- 未纳入：`relativeName` 系列规则不一致（G-02），统一会改变行为，转入待决策。
  仅比较 dev/ino 的临时文件身份检查语义不同，保留原状。
- 防回归：`src/workspace/tests/unit/a9-office-kernel.test.ts`，14 项。
  内容包括内核契约，以及 archive、batch、skills、mail 经 `A9WorkspaceService` 返回本模块 `*_IDENTITY_INVALID`/`*_TARGET_EXISTS` 的公开行为。
  变异验证：身份上限改为 127、`absent` 吞掉全部 lstat 错误、删除读后路径复核，三处变异均使测试失败；恢复后 14 项通过。
- 验证：`npm run test:local`（7 模块，Node 20.17.0）。gateway 364、workspace 726（新增 14 项，另 2 项跳过）、state 713、core 996、git-adapter 106、shell 2299（12 项按日常集合移出）通过。
  runner 首轮 299 项中 1 项失败（`trusted-shell-runner-contract.test.ts` 截断预览用例），runner 源码与基线无差异。隔离复跑 5 次均为 45/45，`--module runner` 复跑 299/299 通过，见 D-02。
  基线（`0dea4bbc…`）同一入口：gateway 364、workspace 712、state 713、core 996、runner 299、git-adapter 106、shell 2299，全部通过。
- 提交：`b3f2554ee37627c6c0d9f6f898ecc7044f46c5ed`。
- 验证限制：report、template 的 `*_IDENTITY_INVALID` 未经公开入口单独断言（计划需要 Worker 夹具），由同一包装形态与既有模块测试覆盖。

### B3 模块依赖方向守卫（G-03，部分 G-12）

- 完成：新增 `scripts/lib/module_graph.mjs`，作为模块清单、`dist` 依赖、构建顺序与依赖规则的唯一来源。
  `scripts/verify_integration.mjs` 改为引用该文件，并在 design-guards 中执行静态扫描。
- 规则：各包 `src/` 不引用兄弟模块。引用兄弟 `dist` 时，被引用模块必须在构建闭包内。下层测试引用 `src/shell/product` 时必须列于冻结基线。
  第一轮复审指出扫描与基线粒度的缺陷，fix1 已替换扫描器并把基线收紧为边，见 R1-fix1。
- 迁移与删除：删除 `verify_integration.mjs` 内联的模块数组、依赖表、递归闭包函数与构建顺序数组。
- 收益证据：现有检查抓不到两类失败。第一类是测试新增兄弟 `dist` 引用但未声明依赖，`--module X` 会加载旧构建。第二类是包内源码新增跨包引用，绕过组合根。
  `npm test` 全量构建会掩盖第一类问题，只有定向运行受影响。
- 存量基线：5 个下层测试文件引用组合根（G-09），已冻结；新增即失败，引用消失后须删除条目。
- 防回归：`scripts/test_module_graph.mjs` 使用夹具树验证三条规则、文件行号、跳过 `node_modules`/`dist` 和陈旧基线，并断言当前仓库零违规。
  `scripts/test_verify_integration.mjs` 断言守卫在任何构建前执行，违规或陈旧基线均返回非零退出码。新测试纳入 `npm run verify:tools`。
- 限制：运行期按单段拼接的路径（`path.join(__dirname, '..', 'x')`）不在扫描范围内。
- 验证：`npm run verify:tools` 4 组 PASS。`npm run build` 7 模块 PASS，守卫输出“通过”。`npm run test:local -- --module runner` 299/299 通过。
  真实入口反例：临时加入 `src/core/src/` 跨包引用与 runner 测试的 `state/dist` 引用后，`npm run build` 在任何构建前失败，并报告两处 `文件:行`。删除后复跑 PASS。
  闭包与构建顺序未变：`test_verify_integration.mjs` 原有的模块顺序与闭包断言全部通过。
- 提交：`46076df64263b265199852af39d14c9da0aee808`。

### B4 组合根的两处共享规则（G-04、G-05）

- 完成：`src/shell/product/a9-package-runtime.js` 新增 `resolveProductSibling`，作为兄弟模块定位规则的唯一实现。
  该规则覆盖源码布局与打包布局的两级候选。`a9-workspace-registry.js` 导出 `activeConversationIdOf`，作为活动对话读取规则的唯一实现。
- 迁移：`main.js`、`desktop-host.js`、`a9-agent-runtime.js` 改用 `resolveProductSibling`。各自保留原有未找到错误文本：`Product module is not packaged: X`、`Desktop Alpha module is not packaged: X`、`MODULE_NOT_FOUND:X`。
  `a9-product-ipc.js` 改为引用注册表的 `activeConversationIdOf`。
- 删除：三份候选路径数组与查找逻辑；`a9-product-ipc.js` 中的一份 `activeConversationIdOf`。
- 选址理由：`a9-package-runtime.js` 已拥有打包布局知识，只依赖 Node 内置模块，新增引用不形成环。未新增 product 文件，因此历史完整性清单（G-10）不受影响。
- Deletion Test：删除 `resolveProductSibling` 后，三个入口重新各自持有两种目录布局知识，调用方知识增加，因此保留。
- 防回归：`src/shell/tests/product/a9-composition-shared.test.ts`，7 项。测试覆盖源码布局、打包布局、两级候选优先级、缺失返回 null、真实源码布局、活动对话 getter 优先与快照回退，并断言 IPC 不再自带副本。
- 验证（B2+B3+B4 组合状态）：`npm run test:local` 7 模块 PASS，退出码 0，8 项 design-guards 通过。
  套件与用例：gateway 24/364、workspace 43/726（2 项跳过）、state 37/713、core 43/996、runner 13/299、git-adapter 6/106、shell 105/2306（12 项按日常集合移出）。
  与基线相比只增加新测试：workspace +1 套件/+14 项，shell +1 套件/+7 项。`shell lint` 63 个 product JS 文件语法检查通过。
- 提交：`3626f0fbf60596ef45c9607faa7b7180f5620caf`。
- 未执行：`npm run verify:release` 为 `NOT_PERFORMED`，本批未改打包工具，product 文件集合不变。Electron 22 真实启动与 Win7 实机均为 `NOT_PERFORMED`。

### R1-fix1 第一轮独立复审修复

第一轮 GPT-6.2 Sol Max 只读复审了 `db530d72…`，结论 `FAIL`（P0=0、P1=1、P2=4）。分支 `gov/arch-governance-r1-fix1` 自 `db530d72…` 派生，逐项闭环如下。

- F1（P1，B3 漏报与误报）：原扫描用正则匹配以 `../` 开头的引号字面量。
  它漏掉 `./../../state/dist`、`..\\..\\state\\dist` 等写法，也把注释中的路径当成引用。
  - 修复：`scripts/lib/module_graph.mjs` 改用词法扫描。扫描跳过 `//` 与 `/* */` 注释，并区分字符串、模板与正则字面量。字符串转义先解码，再判断路径。
  - 语法识别：`import … from`、`import '…'`、`export … from`、`import(…)`、`require(…)`、`require.resolve(…)` 的说明符标为 `module`。其他字符串和模板静态头标为 `path`，例如 `path.join(__dirname, '../../state/dist')`，两类都检查。
  - 路径规范化：`\` 视为分隔符，按 `path.posix` 相对源文件折叠 `.` 与 `..`。因此 `./../../x`、`..\\..\\x`、`../dist/../../x` 都解析到同一目标。
  - 防回归：`scripts/test_module_graph.mjs` 覆盖注释、正则与字符串中的斜杠，并逐一断言各写法的 `文件:行` 与种类。
  - 端到端：`scripts/test_verify_integration.mjs` 在临时仓库运行真实的 `verify_integration.mjs --quick --module runner`，即 `npm run build` 的同一入口。
    仅含注释时构建执行且退出 0。6 种跨模块写法均在构建前退出 1，构建标记文件不存在。
  - 变异：换回 `db530d72` 的扫描器后，注释用例误报失败。
- F2（P2，B3 基线按文件放行）：`REVERSE_TEST_DEPENDENCY_BASELINE` 改为 5 条 `<源文件> -> <目标>` 精确边，目标去掉 `.js`/`.ts` 等后缀后比较。
  已登记文件新增指向其他 `shell/product` 模块的引用会报 `reverse-layer`。登记边在源码中消失时报 `staleBaseline`。
  `scripts/test_module_graph.mjs` 另存一份 R1 冻结快照，断言现行基线是它的子集，删除条目通过，新增条目失败。
- F3（P2，B2 改变 TS 导出契约）：恢复 `export interface ArchiveFileIdentity extends OfficeFileIdentity {}`。
  `a9-office-{archive,batch,mail,report,skills,template}.ts` 与 `index.ts` 的导出声明逐条比对基线，没有其他 `interface` 改为 `type`。
  - 防回归：`a9-office-kernel.test.ts` 新增真实 `tsc --noEmit` 探针，对 `src/index` 导入的 `ArchiveFileIdentity` 做 `declare module` 扩充，要求退出 0。
    对照用例对类型别名做同样扩充，要求报 `TS2300`。
  - 复现：同一探针在基线 `0dea4bbc` 退出 0，在 `db530d72` 报 `TS2300` 并退出 2，修复后退出 0。
- F4（P2，B2 改变 `lstat` 异常边界）：`assertAbsent` 增加可选判定回调，默认判定为 `code === 'ENOENT'`。
  mail、report、skills、template 的基线 `errorCode` 只在 `code` 为非空字符串时返回原值，因此与默认判定等价，继续使用默认值。
  archive 与 batch 传入各自基线判定 `errorCode(error) === 'ENOENT'`，该判定把 `code` 字符串化，`new String('ENOENT')` 视为目标缺失。
  防回归：内核测试覆盖默认与字符串化两种判定，验证 `ENOTDIR`/`EACCES` 原样抛出。
  服务级测试经 `A9WorkspaceService` 向 archive、batch 计划注入 `lstat` 失败，`new String('ENOENT')` 时计划成功，`ENOTDIR`/`EACCES` 时抛出同一错误对象。
  变异：去掉两处回调后服务级用例失败。
- F5（P2，台账混用基线与当前事实）：顶部加入行号约定。§1 依赖方向与组合根两行分列基线与当前证据。
  G-07 按全仓 grep 列出 7 份同名实现，补上漏列的 runner `approval.ts`，另列 3 份不同名同类实现。
  G-12 去掉 `context_project.mjs`，该文件是上下文投影主题分类，不是 7 包清单。P-01 改为逐模块前缀表，D-01 补 batch。
  `docs/STATUS.md` 与任务索引同步当前分支与复审状态。
- 补充加固：词法器在模板替换 `${` 之后识别正则字面量，并有用例和变异反例。

fix1 顺序验证（开发机 Linux，Node 20.17.0，`TMPDIR` 位于 `/data` 下，命令逐个顺序执行）：

| 命令 | 退出码 | 结果 |
|---|---|---|
| `npm run docs:check` | 0 | 434 文件、100 任务书 |
| `npm run verify:tools` | 0 | 4 条命令 PASS：check_docs 29/29；module_graph 4 组；verify_integration 7 组（含真实入口反例）；verify_project 1 组 |
| `npm run build` | 0 | 8 项 design-guards 通过，7 模块编译/静态通过 |
| `node src/shell/scripts/check-product-js.js` | 0 | 63 个 product JS 文件语法检查通过 |
| `npm run test:local` | 0 | 套件/用例：gateway 24/364、workspace 43/730（2 跳过）、state 37/713、core 43/996、runner 13/299、git-adapter 6/106、shell 105/2306（12 项按日常集合移出）；全部通过，首轮无 D-02 或 Shell 时序失败 |
| `npm run verify:release` | 0 | 439 项：423 通过、0 失败、16 跳过（均为 `NOT_PERFORMED`：历史候选包 2、Windows PowerShell 5.1 3、历史归档回放 11） |

- 与 R1（`db530d72`）相比，workspace 增加 4 项（726→730）：2 项 `lstat` 判定、2 项 TS 契约。其余模块用例数不变。
- 真实仓库反例：临时在 runner 测试加入 `require('./../../state/dist')` 或 `from '..\\..\\state\\dist'` 后，`npm run build -- --module runner` 退出 1，报告 `文件:1 -> src/state/dist（module）`。
  只含注释的同类引用退出 0。探针文件已删除。
- 词法器补充加固在 `test:local` 开始后提交，该次运行的 design-guards 使用加固前版本。之后在最终树复跑 `verify:tools`、`npm run build`，均通过。
- `NOT_PERFORMED`：第二轮 GPT-6.2 Sol Max 独立复审（其后已执行，结论见 R1-fix2）、Win10/Win7 实机、Electron 22 真实启动。

### R1-fix2 第二轮独立复审修复

第二轮 GPT-6.2 Sol Max 只读复审了 `ce7f8a90…`，结论 `FAIL`（P0=0、P1=1、P2=3）。分支 `gov/arch-governance-r1-fix2` 自 `ce7f8a90…` 派生，逐项闭环如下。
复审编号记为 S1～S4。

- S1（P1，B3 斜杠判定与词法边界）：`ce7f8a90` 只看前一记号是否为 `)`/`]` 或少数关键字来判断 `/`。
  `n++ / require('../../state/dist')`、`n! / …` 被当成正则起始，跳过了引号路径，守卫退出 0。
  `if (…) /正则/` 的正则体被当成路径字面量，构建退出 1。`//` 注释只在 `\n` 结束，U+2028、U+2029、`\r` 之后的引用被吞掉。
  带标签模板 `` tag`\u{110000}` `` 使 `decodeEscape` 抛出 `RangeError`。
  - 修复：`scripts/lib/module_graph.mjs` 改为按“前一记号能否结束表达式”判断 `/`。
    后缀 `++`/`--`（同行紧随操作数）与 TS 非空断言 `!` 之后是除法。前缀 `!`、换行后的 `!` 之后是正则。
    圆括号栈标记 `if`/`while`/`for`/`for await`/`with` 的条件括号，其 `)` 之后是正则；调用、分组括号之后是除法。
    花括号栈区分语句块与对象字面量。函数体、类体、`else`/`do` 块、标签块与 `case`/`default` 块结尾之后是正则；对象字面量结尾之后是除法。
    `.return` 等成员名不按关键字处理。`default` 加入表达式关键字。
  - 行终止符：`//` 注释、正则体和 `#!` 行在 `\n`、`\r`、U+2028、U+2029 处结束。字符串只在 `\n`、`\r` 处视为未闭合，U+2028/U+2029 按 ES2019 留在字符串内。
    报告行号按 LF、CRLF、单独 CR 计数。
  - 转义：`decodeEscape` 对没有 cooked 值的转义返回空值，不再抛异常。字符串回退为反斜杠后的字符，模板回退为原始文本。
    带标签模板另保留 raw 文本，`String.raw` 拼出的 `..\..\state\dist` 也会被检查。宽松模式字符串的旧式八进制转义按引擎规则解码。
  - 防回归：`scripts/test_module_graph.mjs` 新增 54 个源码片段，期望值与 TypeScript `createSourceFile` 的字面量结果逐项一致。
    其中 22 个在 `ce7f8a90` 上失败。另有 3000 个确定性随机片段，断言词法器不抛异常。
  - 入口级：`scripts/test_verify_integration.mjs` 经真实 `verify_integration.mjs --quick --module runner` 断言以下行为。
    `n++`、`n--`、`n!` 除法与 U+2028 注释在构建前退出 1。`if`/`while` 正则与三种带标签模板转义构建退出 0。
  - 全仓对照：TypeScript 解析器与新词法器在 `src/`、`scripts/`、`release/` 的 747 个文件上逐字面量一致，不一致 0。
    字面量总数原写 140028，有误。第三轮复审实测 `bea0a7ba` 为 140247；fix3 用同一方法复现，`a5acfc5f` 与 `bea0a7ba` 均为 140247。
- S2（P2，守卫遗漏可编译的 `.cts`）：7 个包的 `tsconfig.json` 均为 `include: ["src/**/*"]`、未开 `allowJs`，tsc 编译 `.ts`、`.tsx`、`.mts`、`.cts` 及其 `.d.*`。
  - 修复：`SOURCE_FILE` 扩为 `.ts/.tsx/.mts/.cts/.js/.jsx/.cjs/.mjs`（含 `.d.*`）。`edgeTarget` 同步去除 `.tsx`/`.jsx` 后缀，`.cts/.mts/.cjs/.mjs/.d.*` 原已覆盖，新增断言。
    未开 `jsx` 选项，`.tsx` 源码无法包含 JSX，词法器不处理 JSX。
  - 防回归：夹具树新增 `src/a/src/{compiled.cts,esm.mts,view.tsx,types.d.cts}`，四个文件均报 `production-isolation`。
    测试侧 `.cts`、`.mts` 报 `build-closure`/`reverse-layer`，`.mts` 引用 `history.cjs` 按基线边匹配。真实入口中 runner `src/x.cts`、`src/x.mts` 均在构建前退出 1。
- S3（P2，默认 CI 缺少冻结快照检查）：`ce7f8a90` 的 `.github/workflows/ci.yml` 只运行 `check_docs.mjs` 与 `test:local`。
  同时新增源码反向引用与 `REVERSE_TEST_DEPENDENCY_BASELINE` 条目时，构建守卫放行，只有 `test_module_graph.mjs` 失败。
  - 修复：docs job（ubuntu、`fetch-depth: 0`）在 `check_docs.mjs` 之后增加 `npm run verify:tools` 一步，job 名改为 “Docs and tool checks”。
    `verify:tools` 只用 Node 内置模块与 git，不需要 `npm ci`；`test:local` 不运行这 4 个脚本，因此没有重复执行。
    workflow 的 `permissions: contents: read` 未变，不新增依赖或密钥。
  - 防回归：`scripts/test_verify_project.mjs` 解析 `ci.yml`，断言 push/pull_request 触发、恰有一个 job 无条件运行 `npm run verify:tools`、该 job 不安装依赖。
    `package.json` 的 `verify:tools` 指向 tools 组，且 tools 组包含 `test_module_graph.mjs`。该断言对 `ce7f8a90` 的 `ci.yml` 失败。
  - 行为：在无 `node_modules`、无 `.git` 的工作树副本中运行 `npm run verify:tools`，退出 0。
    在本分支临时加入 `a9-history-search.test.ts -> a9-workspace-registry` 源码边与同名基线条目，`npm run build -- --module state` 退出 0。
    同一状态下 `test_module_graph.mjs` 与 `npm run verify:tools` 均退出 1，探针已还原。
- 第三轮复审确认 S2、S3 为 `CLOSED`；S1、S4 的剩余问题见 R1-fix3 的 T1～T3。
- S4（P2，G-07 清单与行号）：G-07 漏列 core `a9-agent-loop.ts:411` `canonicalizeArgsJson`。`desktop-host.js` 的 `canonicalJson` 只写当前行 `:1837`，并误称基线与当前一致，基线实为 `:1840`。
  - 修复：G-07 按两个提交的 AST 扫描重新清点，列出 7 份同名与 4 份不同名实现及各自基线与当前行号，并写明测试、脚本、历史发布物、证据与原型的排除口径和命中数。

fix2 顺序验证（开发机 Linux，Node 20.17.0，`TMPDIR` 位于 `/data` 下，命令逐个顺序执行，提交 `a5acfc5f…`）：

| 命令 | 退出码 | 结果 |
|---|---|---|
| `npm run docs:check` | 0 | 434 文件、100 任务书 |
| `npm run verify:tools` | 0 | 4 条命令 PASS：check_docs 29/29；module_graph 5 组；verify_integration 7 组（含真实入口反例）；verify_project 2 组（含 CI 接线） |
| `npm run build` | 0 | 8 项 design-guards 通过，7 模块编译/静态通过 |
| `node src/shell/scripts/check-product-js.js` | 0 | 63 个 product JS 文件语法检查通过 |
| `npm run test:local` | 0 | 套件/用例：gateway 24/364、workspace 43/730（2 跳过）、state 37/713、core 43/996、runner 13/299、git-adapter 6/106、shell 105/2306（12 项按日常集合移出）；全部通过，与 fix1 相同 |
| `npm run verify:release` | 0 | 439 项：423 通过、0 失败、16 跳过（均为 `NOT_PERFORMED`：历史候选包 2、Windows PowerShell 5.1 3、历史归档回放 11） |
| `git diff --check 0dea4bbc…..HEAD` | 0 | 无输出 |
| 变更文件编码 | 0 | `0dea4bbc…..HEAD` 新增或修改的 27 个文件均为 UTF-8、无 BOM、LF，末尾有换行 |

- 提交：代码、测试与 CI `a5acfc5f6b03d0e92d4c29b687e6ad923c38ded9`；本台账、STATUS、任务索引与 `scripts/README.md` 为其后的文档提交，SHA 见交付报告。
- 与 fix1 相比只改脚本、CI 与文档，产品源码与测试未改，各模块用例数不变。
- 首次顺序运行把 `TMPDIR` 设在约 130 字符的路径下，`test:local` 中 workspace 2 项、shell 3 项因路径过长失败（`SKILLS_PATH_TOO_LONG`、环境事实截断），其余步骤未受影响。
  该失败与本轮改动无关。改用 22 字符的 `TMPDIR` 后整组按顺序复跑，结果如上表。
- `NOT_PERFORMED`：第三轮 Antigravity · Gemini 4 Hydrogen（`xhigh`）独立复审（其后已执行，结论见 R1-fix3）、Win10/Win7 实机、Electron 22 真实启动、正式门 A/B。GitHub 托管 CI 未实际运行，本分支未推送。

### R1-fix3 第三轮独立复审修复

第三轮 Antigravity · Gemini 4 Hydrogen（`xhigh`）只读复审了 `bea0a7ba…`，结论 `FAIL`（P0=0、P1=0、P2=3）。
复审确认第二轮 S2、S3 为 `CLOSED`。剩余 3 项属于 S1 与 S4，编号记为 T1～T3。分支 `gov/arch-governance-r1-fix3` 自 `bea0a7ba…` 派生，逐项闭环如下。

- T1（P2，S1 残留，`:` 与 `{` 的语境）：`bea0a7ba` 的 `statementColon` 从 `:` 向后扫描。`isStatementBoundary` 把任意换行和任意 `{` 都当作标签前的语句边界。
  因此三类写法中的 `{…}` 被当成语句块：对象属性值里的嵌套对象、换行的三元、`case` 里的三元。其后的 `/` 被读成正则，`require('../../state/dist')` 被吞掉，真实入口退出 0。
  `else outer: { … }` 则被当成对象字面量，下一行的正则被读成除法。结果是 `/'/.test(s); require(…)` 漏报，`/'..\/..\/state\/dist'/` 误报。
  原单测 `{n: 1}.n` 的 `.n` 掩盖了内层 `}` 被标为 `blockEnd: true` 的缺陷。
  - 修复：`scripts/lib/module_graph.mjs` 删除 `statementColon` 与 `isStatementBoundary`，改为前向维护嵌套栈。
    每层记录种类（块、对象字面量、类体、类型字面量、语句头、参数表、方括号、模板替换）和本层子句状态。`:` 在读入时分类，依次判断：
    1. 本层有未配对的三元 `?`，则为三元分支。`?` 按层计数，`a?: T` 等可选标记不计。
    2. 在块或顶层，`case`/`default` 之后为子句冒号；位于语句起点的名称之后为标签。
    3. 在对象字面量内为属性。
    4. 其余为类型注解。
  - 语句起点只认以下位置：`;`、语句块的 `{`/`}`、语句头 `)`、子句或标签的 `:`、`else`/`do`，以及完整表达式之后换行（自动分号插入）。
    这对应复审要求中的几点：对象层内 `:` 不是标签；只有块的 `{` 是边界；`else`/`do` 纳入边界。
    复审要求取消“任意换行即边界”，此处保留“完整表达式之后换行”一种，因为 TypeScript 把 `x = 1\nlabel: …` 解析为标签语句。
    复审要求 `case` 回扫遇三元 `?` 即停；按层计数三元后，`case a ? b : {…} / …:` 的第一个 `:` 归三元，第二个归 `case`，效果相同。
  - 单测：`test_module_graph.mjs` 第二轮用例去掉 `.n` 掩护，并直接断言嵌套对象与换行三元中内层 `}` 的 `blockEnd === false`。
- T2（P2，S1 残留，上下文关键字、私有名与无分号语句）：
  `bea0a7ba` 始终把 `of`/`await`/`yield` 当作关键字，把 `this.#return` 的 `return` 当作关键字，把 `o.for\nawait (` 当作 `for await` 语句头。
  它也不识别以下语句在换行处结束：`import '…'`、`export * from '…'`、`type`/`interface`/`declare` 声明、`break`/`continue`/`debugger`。
  - 修复：`of` 只在 `for (…)` 头内、绑定之后是关键字。`await` 只在 async 函数内是关键字。
    顶层 `await` 仅当文件是模块（含顶层 `import`/`export` 或 `import.meta`）时是关键字，此时整份文件按关键字重新扫描一次，与 TypeScript 的重新解析一致。
    `yield` 只在生成器内是关键字。简洁体箭头沿用外层的 `yield` 语境，块体箭头不是生成器，与 TypeScript 相同。
    函数、方法（含 `async`、`*`、计算键、私有键、类型参数）、箭头函数和类体分别建立上下文。类字段初始化器在 async/生成器上下文之外。
  - `#name` 整体读作私有名，不是关键字。`for await (` 要求前一记号是非成员的 `for`。
  - 以下位置在换行处结束：`break`、`continue`、`debugger` 及其标签；`import '…'`、`… from '…'` 的说明符；`import x = …`（实体名或 `require()`）；`type X = …`；类型注解（`declare const x: T`、`let x: T`、返回类型、类字段）。
    类型不能被 `/` 延续，所以类型内的 `/` 读作正则。类型注解在 `=`、`;`、`,`（类型实参内除外）、箭头返回类型后的 `=>`、函数体 `{` 处结束，或在换行后遇到非延续记号时结束。
  - 副作用排查另修 3 处，均以 TypeScript 为准：
    1. 函数表达式、类表达式体的 `}` 之后是除法；声明体、箭头函数体的 `}` 之后是正则。
    2. `.ts`/`.tsx`/`.mts`/`.cts` 文件中，`f<T>`、`x as A<B>` 的类型实参 `>` 之后，`/` 是除法。JS 文件只在 `as`/`satisfies` 之后如此。`scanModuleDependencies` 按文件后缀选择语法。
    3. `let\nx: T` 是声明，不是标签。
- T3（P2，S4 残留，台账口径）：
  - R1-fix2 的全仓字面量总数写成 140028，实测为 140247，已在 R1-fix2 订正。fix3 的计数绑定代码提交，见下文。
  - G-07 的 `spikes/**` 写成 2。按同一 AST 口径实测为 1：`runner-win7-harness.js:25-31` `sortValue`。同文件 `:33` 的 `canonicalJson` 是不含 `Object.keys` 的 1 行包装，不单独计数。
    复核同一扫描时另发现测试命中实为 4，原写 3。两处均已在 G-07 订正，其余分类计数（产品 15/12、`scripts/**` 17、`release/**` 26、`docs/reports/**` 2）复核一致。
  - `docs/STATUS.md` 顶部日期更新为 `2026-11-29 UTC`。

防回归与证据（开发机 Linux，Node 20.17.0；对照用 TypeScript 5.3.3 `createSourceFile`）：

- `scripts/test_module_graph.mjs`：新增 77 个第三轮片段，以及 6 个类型实参与声明换行片段。原 54 个第二轮片段与新增片段的期望值均已与 `createSourceFile` 逐项比对，全部一致。
  77 个第三轮片段中，54 个在 `bea0a7ba` 的词法器上失败。确定性随机片段仍为 3000 个，字符表新增 22 个状态切换记号，断言词法器不抛异常。
- `scripts/test_verify_integration.mjs`：经真实 `verify_integration.mjs --quick --module runner` 断言 22 个新增源码在构建前退出 1 并报告 `build-closure 文件:行`，13 个新增源码构建退出 0。
- 真实入口红绿对照（临时夹具仓库，守卫文件取自对应提交，`TMPDIR` 位于 `/data` 下）：

| 反例 | `bea0a7ba` | `f0963edc` |
|---|---|---|
| T1：对象嵌套对象除法、换行三元、`case` 三元、`else outer: {…}` 后接正则与引用（4 项，期望退出 1） | 4 项均退出 0 并执行构建（漏报） | 4 项均在构建前退出 1，报告 `build-closure` |
| T2 与副作用排查：`of`、`await`/`yield` 参数、`this.#return`、`o.for\nawait (`、`f<number>` 除法（6 项，期望退出 1） | 6 项均退出 0 并执行构建（漏报） | 6 项均在构建前退出 1 |
| T2：12 种无分号语句后接 `/'/.test(s); require(…)`（期望退出 1） | 11 项退出 0（漏报）；`interface I {…}` 已正确 | 12 项均在构建前退出 1 |
| T1/T2：`else outer: {…}` 与 12 种无分号语句后接 `/'..\/..\/state\/dist'/`（13 项，期望退出 0） | 12 项退出 1（误报）；`interface` 已正确 | 13 项均退出 0 并执行构建 |
| 合计 | 拦截 1/22，构建 1/13 | 拦截 22/22，构建 13/13 |

- TypeScript 差分对照（开发机脚本，不入库）。各项第一列为 fix3 不一致数，第二列为 `bea0a7ba` 不一致数：
  - 复审反例与相关写法 39 个：0；31。
  - 上下文关键字、类型与类成员写法各 109 个，按 `.ts`/`.js`/`.mts` 共 327 个：0；123。
  - 类型实参写法 56 个合法片段：0；22。
  - 组合生成（前缀语句 × 分隔符 × 探针 × 9 种外层语境），取 TypeScript 无语法错误的 6746 个，按 TS 与 JS 各一遍：均为 0；均为 658。
  - 向全仓 747 个文件随机行尾注入探针，取 TypeScript 语法错误数不变的样本（种子 999，每文件 30 次）：fix3 17366 个，不一致 0；`bea0a7ba` 17367 个，不一致 43。
- 全仓对照：绑定代码提交 `f0963edcb9842b47175498210474d5eba6003dac`，用 `git archive` 导出。
  `src/`、`scripts/`、`release/` 共 747 个文件，共 140612 个字面量，与 TypeScript 逐字面量一致，不一致 0。
  口径：`createSourceFile(ScriptTarget.Latest)`，ScriptKind 按后缀确定；取 `StringLiteral`、`NoSubstitutionTemplateLiteral`、`TemplateHead`，按源码顺序比较；含非法转义的模板取 `rawText`。
  词法器侧调用 `extractPathLiterals(text, { typescript })`，`typescript` 按后缀确定，与 `scanModuleDependencies` 一致。同一方法下 `bea0a7ba` 为 140247，不一致 0。
- 扫描耗时：全仓 `scanModuleDependencies` 约 1.1 秒，`bea0a7ba` 约 0.8 秒。
- 限制：词法器仍是 TypeScript 解析器的简化模型。单测只把它固定在已复审的反例和上述差分样本上，不保证覆盖所有程序。JSX 与 Annex B HTML 注释的限制同前。

fix3 顺序验证（开发机 Linux，Node 20.17.0，`TMPDIR=/data/workspace/.f3tmp`，命令逐个顺序执行）：

| 命令 | 退出码 | 结果 |
|---|---|---|
| `npm run docs:check` | 0 | 434 文件、100 任务书 |
| `npm run verify:tools` | 0 | 4 条命令 PASS：check_docs 29/29；module_graph 6 组（含第三轮反例）；verify_integration 8 组（含真实入口第三轮反例）；verify_project 2 组 |
| `npm run build` | 0 | 8 项 design-guards 通过，7 模块编译/静态通过 |
| `node src/shell/scripts/check-product-js.js` | 0 | 63 个 product JS 文件语法检查通过 |
| `npm run test:local` | 0 | 套件/用例：gateway 24/364、workspace 43/730（2 跳过）、state 37/713、core 43/996、runner 13/299、git-adapter 6/106、shell 105/2306（12 项按日常集合移出）；全部通过，与 fix2 相同，首轮无 D-02 |
| `npm run verify:release` | 0 | 439 项：423 通过、0 失败、16 跳过（均为 `NOT_PERFORMED`：历史候选包 2、Windows PowerShell 5.1 3、历史归档回放 11） |
| `git diff --check 0dea4bbc…..HEAD` | 0 | 无输出 |
| 变更文件编码 | 0 | `0dea4bbc…..HEAD` 新增或修改的 27 个文件均为 UTF-8、无 BOM、LF，末尾有换行 |

- 上表在内容与文档提交相同的工作树上测得，提交后在文档提交上按同一顺序复跑，结果见交付报告。
- 首次顺序运行漏建 `src/shell/office-lite/node_modules` 依赖链接，`test:local` 中 gateway 1 项、shell 887 项因 `Cannot find module '../office-lite/node_modules/emailjs-mime-parser'` 失败。
  该失败属于环境问题，与本轮改动无关。补齐链接后整组按顺序复跑，结果如上表。

- 提交：代码与测试 `f0963edcb9842b47175498210474d5eba6003dac`。本台账、STATUS、任务索引与 `scripts/README.md` 为其后的文档提交，SHA 见交付报告。
- 与 fix2 相比只改 `scripts/` 与文档。产品源码与产品测试未改，各模块用例数不变。
- `NOT_PERFORMED`：第四轮 Antigravity · Gemini 4 Hydrogen（`xhigh`）独立复审（其后已执行，结论见 R1-fix4）、Win10/Win7 实机、Electron 22 真实启动、正式门 A/B。GitHub 托管 CI 未实际运行，本分支未推送。

### R1-fix4 第四轮独立复审修复

第四轮 Antigravity · Gemini 4 Hydrogen（`xhigh`）只读复审了 `898620b3…`（代码 `f0963edc…`），结论 `FAIL`（P0=0、P1=0、P2=5）。
复审确认第三轮 T3 为 `CLOSED`。5 项 P2 均属 S1（词法器），编号沿用复审的 P2-1～P2-5。其中 P2-1、P2-3、P2-4 是相对 `bea0a7ba` 的回退。分支 `gov/arch-governance-r1-fix4` 自 `898620b3…` 派生，逐项闭环如下。
复审报告实测 25 个失败或不一致样本，编号为 P-1～P-5、P-7～P-12、P-14～P-17、P-40、P-41、P-44、P-51、E-1、E-6、E-8、E-13、E-20、E-21。
协调者转达的任务说明按 P2 项列出源码，没有给出编号与源码的逐一对应。本轮把任务说明列出的全部源码和相邻写法写入单测，按项记录如下。

- P2-1（类型换行后的 `(`/`[`）：`f0963edc` 在换行结束类型注解之前就算好了类型语境。
  因此 `let x: number\n(1 / …)`、`type T = A\n[…]`、`class A { x: number\n[a / …] = 1; }` 中，下一行的 `(`/`[` 仍被标为类型子层，其内 `/` 被读成正则。
  - 修复：先按换行结束类型，再计算类型语境。注解类型（声明、类型别名、返回类型、类字段）因换行结束时，所在声明随之结束；下一行的 `/` 是正则，`(`/`[` 是表达式。
- P2-2（点式基类的类体）：`class C extends o.Base {` 的 `{` 前一记号是成员名 `Base`，`braceKind` 先判为对象字面量，没有消费待定的类。
  类体之后的正则被读成除法，类字段初始化器还继承了外层 `await`。
  - 修复：待定类遇到名称（含成员名）、`)`、`]`、`>` 之后的 `{` 时，一律作为类体，函数语境为普通函数。`extends`、`implements` 本身之后的 `{` 不消费待定类，如 `class C<T extends { a: number }>`。
    已核对 `extends o.Base`、`extends o[k]`、`extends a.B<T> implements c.D`、`implements o.Iface`、`export default class extends o.Base` 和类表达式。
- P2-3（三类 async 语境丢失）：
  1. `async <T>() =>` 的 `(` 前是 `>`，没有识别 `async`。修复：`.ts` 系文件中跳过紧邻 `(` 的类型参数再找 `async`，要求非成员且 `async` 与 `<` 之间无换行。JS 文件不识别，因为 JS 把它读作比较。
  2. `async (x: any): (Promise<void>) =>` 中返回类型的 `)` 覆盖了参数表的记录。修复：类型子层的 `)` 不再覆盖外层参数表记录。
  3. `async m?()` 的方法识别没有跳过 `?`。修复：跳过类型参数后再跳过可选标记 `?`，并撤销该 `?` 计入的三元层数。已核对 `async *m?()`、`async [k]?()`、`async #m?()`、`m?<T>()`。
- P2-4（简洁箭头换行与返回函数类型）：
  1. 简洁箭头体只在下一行以名称开头时结束，遇到 `{`、`!` 时仍沿用箭头的 async 语境。
     修复：换行后只有能延续表达式的记号保留简洁体，即二元、三元与赋值运算符、`.`/`?.`、`(`、`[`、模板、`in`/`instanceof`/`as`/`satisfies`。其余记号（`{`、前缀 `!`、`++`/`--`、字面量、名称）按自动分号插入结束简洁体。
  2. `async a(): () => void {` 中，返回类型里的函数类型 `=>` 结束了返回类型，`void` 之后的 `{` 被判为对象字面量，方法体语境丢失。
     修复：`=>` 前是可作函数类型参数表的类型括号时（`()`、`(...`、`(a:`、`(a,`、`(a?`、`(a=`、`(a)`、解构模式，与 TypeScript 的前瞻一致），`=>` 属于函数类型，返回类型继续。
     `(Promise<void>)` 是带括号的类型，其后 `=>` 仍是箭头。`*g(): () => void {` 同形写法已核对。
- P2-5（其余 TypeScript 写法）：
  1. 无函数体、无返回类型的签名（`declare function g()`、重载、抽象方法）在换行处不结束，下一行的正则被读成除法。
     修复：函数或方法参数表的 `)` 之后换行，且下一记号不是 `{` 或 `:` 时，签名结束。已核对 `declare function g<T>(x: T)`、`declare async function g()`、`export declare function g()`、`abstract m()`。
  2. 表达式级 `as`/`satisfies` 不进入类型语境，`x as () => { a: number }` 的 `=>` 被当成箭头，`{…}` 被当成块。
     修复：`as`/`satisfies` 之后按类型读取。同一行上遇到不能延续类型的记号时类型结束，此后的 `/` 是除法，`void` 等类型关键字之后也是。
     能延续类型的记号为 `.`、`[`、`<`、单个 `|`/`&`、`=>`、`extends` 及其条件类型的 `?`/`:`。换行后只结束类型，不结束表达式，与 TypeScript 一致，`x as T\n/ 2` 是除法。
     已核对 `satisfies () => {…}`、`as { a: number }`、`as new () => {…}`、`as const`、`x as number\n(…)`，以及 `c ? x as T : (…)` 和 `x as T || (…)`。
  3. 类型实参内的条件类型 `f<A extends B ? C : D>`、`x as A<B extends C ? D : E>`：在方括号外，每个 `?` 须有未配对的 `extends`，每个 `:` 须有未配对的 `?`。
     普通比较加三元 `a < b ? c : d > …` 不含 `extends`，仍按比较读取，已在 `.ts` 与 `.js` 两种模式下对照。

防回归与证据（开发机 Linux，Node 20.17.0；对照用 TypeScript 5.3.3 `createSourceFile`）：

- `scripts/test_module_graph.mjs`：新增 56 个第四轮片段（`.ts` 模式 55 个、`.js` 模式 1 个），期望值由 `createSourceFile` 生成，全部无语法错误。56 个中 43 个在 `898620b3` 的词法器上失败。
  确定性随机片段仍为 3000 个，字符表新增 7 个状态切换记号，断言词法器不抛异常。
- `scripts/test_verify_integration.mjs`：经真实 `verify_integration.mjs --quick --module runner` 断言 27 个新增源码在构建前退出 1 并报告 `build-closure 文件:行`，3 个新增源码构建退出 0。
- 真实入口红绿对照（临时夹具仓库，守卫文件取自对应提交，`TMPDIR=/data/workspace/.f4tmp`）：

| 反例（期望） | `898620b3` | `14b35b3f` |
|---|---|---|
| P2-1：7 种类型换行后接 `(`/`[`/`({`（期望退出 1） | 7 项均退出 0 并执行构建（漏报） | 7 项均在构建前退出 1，报告 `build-closure` |
| P2-2：`extends o.Base`、`export default class extends o.Base`、`extends a.B<T> implements c.D` 后接正则与引用，`class … extends ns.Base` 字段 `await /`（4 项，期望退出 1） | 4 项均退出 0（漏报） | 4 项均在构建前退出 1 |
| P2-3：`async <T>()`、`async <T extends Foo>()`、`async (x): (Promise<void>)`、`async m?()`、`async *m?()`（5 项，期望退出 1） | 5 项均退出 0（漏报） | 5 项均在构建前退出 1 |
| P2-4：简洁体换行后接 `{`、`!await`，`async a(): () => void`、`*g(): () => void`（4 项，期望退出 1） | 4 项均退出 0（漏报） | 4 项均在构建前退出 1 |
| P2-5：`declare function g()`、`declare function g<T>(x: T)`、`as`/`satisfies () => {…} /`、两种条件类型实参（6 项，期望退出 1） | 6 项均退出 0（漏报） | 6 项均在构建前退出 1 |
| P2-5 防回归：`x as number\n(1 / …)`（期望退出 1） | 退出 1 | 退出 1 |
| `extends o.Base {…}`、`declare function g()` 后接 `/'..\/..\/state\/dist'/`（2 项，期望退出 0） | 2 项均退出 1（误报） | 2 项均退出 0 并执行构建 |
| 对照：`a < b ? c : d >` 后接路径形正则（期望退出 0） | 退出 0 | 退出 0 |
| 合计 | 拦截 1/27，构建 1/3 | 拦截 27/27，构建 3/3 |

- TypeScript 差分对照（开发机脚本，不入库）。各项第一列为 fix4 不一致数，第二列为 `898620b3` 不一致数：
  - 复审反例与相邻写法 41 个：0；33。
  - 第四轮组合生成：41 种前缀（类型注解、类继承、async 箭头与方法、简洁箭头、返回函数类型、`declare` 签名、`as`/`satisfies`、条件类型实参）× 4 种分隔符 × 10 种探针 × 7 种外层语境。
    取 TypeScript 无语法错误的样本：`.ts` 18648 个、`.js` 18032 个、`.mts` 18648 个，均为 0；分别为 910、896、910。
  - 种子随机组合（片段嵌套于 10 种外层语境，含三元、泛型、`as`/`satisfies`、类继承、箭头、async/生成器、`declare` 与换行分隔）。
    `.ts` 种子 7、20 万轮，取有效样本 85445 个：0；4254。`.js` 种子 8、10 万轮，取有效样本 41000 个：0；1733。
  - fix3 的差分集合复跑：组合生成 `.ts`/`.js` 各 6746 个、类型实参 56 个，均为 0；0。
    在 `14b35b3f` 全仓 747 个文件上随机行尾注入探针（种子 999，每文件 30 次），取 TypeScript 语法错误数不变的 17365 个：0；0。
- 全仓对照：绑定代码提交 `14b35b3f145ba33ee76823dc41490c2c4640cb5e`，用 `git archive` 导出。
  `src/`、`scripts/`、`release/` 共 747 个文件，共 140796 个字面量，与 TypeScript 逐字面量一致，不一致 0。口径同 R1-fix3。
  同一方法下 `898620b3` 为 140612 个、不一致 0，与 R1-fix3 记录一致。增加的 184 个字面量全部来自本轮改动的 3 个文件：`module_graph.mjs` +37、`test_module_graph.mjs` +115、`test_verify_integration.mjs` +32。
- 扫描耗时：全仓 `scanModuleDependencies` 中位数约 0.89 秒，`898620b3` 约 0.82 秒（各 5 次）。
- 限制：词法器仍是 TypeScript 解析器的简化模型。单测只把它固定在已复审的反例和上述差分样本上，不保证覆盖所有程序。JSX 与 Annex B HTML 注释的限制同前。
  类体中出现语句（如 `abstract m(): void\n/'/.test(s)`）在 TypeScript 中是语法错误，不在对照范围内。

fix4 顺序验证（开发机 Linux，Node 20.17.0，`TMPDIR=/data/workspace/.f4tmp`，依赖链接含 `src/shell/office-lite/node_modules`，命令逐个顺序执行）：

| 命令 | 退出码 | 结果 |
|---|---|---|
| `npm run docs:check` | 0 | 434 文件、100 任务书 |
| `npm run verify:tools` | 0 | 4 条命令 PASS：check_docs 29/29；module_graph 7 组（含第四轮反例）；verify_integration 9 组（含真实入口第四轮反例）；verify_project 2 组 |
| `npm run build` | 0 | 8 项 design-guards 通过，7 模块编译/静态通过 |
| `node src/shell/scripts/check-product-js.js` | 0 | 63 个 product JS 文件语法检查通过 |
| `npm run test:local` | 1 | 套件/用例：gateway 24/364、workspace 43/730（2 跳过）、state 37/713、core 43/996、git-adapter 6/106、shell 105/2306（12 项按日常集合移出）全部通过；runner 13/299 中 1 项失败，为 D-02 既有不稳定用例（预览只有首行、无 `[Output truncated` 标记）。各模块用例数与 fix3 相同 |
| `npm run verify:release` | 0 | 439 项：423 通过、0 失败、16 跳过（均为 `NOT_PERFORMED`：历史候选包 2、Windows PowerShell 5.1 3、历史归档回放 11） |
| `git diff --check 0dea4bbc…..HEAD` | 0 | 无输出 |
| 变更文件编码 | 0 | `0dea4bbc…..HEAD` 新增或修改的 27 个文件均为 UTF-8、无 BOM、LF，末尾有换行 |

- D-02 诊断：`test:local` 失败后，按同一环境对 runner 单独顺序复跑 5 次（`verify_integration.mjs --daily --module runner`），4 次通过，1 次同一用例以同一现象失败。
  `src/runner` 在 `0dea4bbc…..HEAD` 间无改动，本轮改动只涉及 `scripts/` 与文档，因此该失败与本轮改动无关。按 D-02 处置不放宽断言，不在本轮修改。

- 上表在代码 `14b35b3f` 加文档草稿的工作树上测得，草稿与文档提交只差本表和 D-02 补记文字。提交后在文档提交上按同一顺序复跑，结果见交付报告。
- 本机默认 Node 为 22.23.3，根目录 better-sqlite3 按 Node 20（ABI 115）编译。全部验证改用 `.nvmrc` 指定的 Node 20.17.0（`/data/home/.local/opt/node-v20.17.0-linux-x64`）执行；差分脚本另在 Node 22.23.3 上跑过一遍，结果相同。
- 提交：代码与测试 `14b35b3f145ba33ee76823dc41490c2c4640cb5e`。本台账、STATUS、任务索引与 `scripts/README.md` 为其后的文档提交，SHA 见交付报告。
- 与 fix3 相比只改 `scripts/` 与文档。产品源码与产品测试未改，各模块用例数不变。
- `NOT_PERFORMED`：第五轮 Antigravity · Gemini 4 Hydrogen（`xhigh`）独立复审（其后已执行，结论见 R1-fix5）、Win10/Win7 实机、Electron 22 真实启动、正式门 A/B。GitHub 托管 CI 未实际运行，本分支未推送。

### R1-fix5 第五轮独立复审修复

第五轮 Antigravity · Gemini 4 Hydrogen（`xhigh`）只读复审了 `f2a18fff…`（代码 `14b35b3f…`），结论 `FAIL`（P0=0、P1=0、P2=4）。
复审确认第四轮 P2-1、P2-2 在当时场景下通过。4 项 P2 均属 S1（词法器），编号沿用复审的 P2-1～P2-4；P2-1 是 fix4 引入的回退，P2-3、P2-4 是第四轮 P2-3、P2-5 的残留。
复审另记录类 `static {}` 块的语义差异，本轮一并对齐。分支 `gov/arch-governance-r1-fix5` 自 `f2a18fff…` 派生，逐项闭环如下。
复审报告的样本编号为 FN-1～FN-11、FP-1～FP-4、`FN-lastClose-*`、`FP-lastClose-*`、`FN-concise-leak-TS`、`FN-6b-JS-lastClose`。
协调者转达的任务说明按 P2 项列出源码，没有给出全部编号与源码的逐一对应。本轮把任务说明列出的全部源码和相邻写法写入单测与真实入口测试，按项记录如下。

- P2-1（`as`/`satisfies` 类型换行后的运算符与条件类型）：fix4 在换行时用注解类型的续行规则判断 `as` 类型，`||`、`&&`、`??`、`==`、`===`、`?`、`:` 都被当成类型续行。
  同一行规则又只在无换行时更新 `extends` 计数，换行后的 `: D` 不配对，外层三元的 `:` 被条件类型吞掉。
  结果是 `x as number\n|| (1 / …)` 等写法中，下一行括号内的 `/` 被读成正则，引用漏报。
  - 修复：`as` 类型的结束只用一条规则判断，不区分是否换行。`.`、单个 `|`/`&`、`=>` 在任何行上都延续类型；`[`、`<`、`extends` 只在同一行延续，与 TypeScript 一致。
    条件类型的 `?` 须有未配对的 `extends`，`:` 须有未配对的 `?`，计数随换行同步。其余记号结束类型，此后的 `/` 是除法，`(`/`[` 是表达式。
  - 换行后 `<` 结束 `as` 类型，因此 `x as A\n<B>\n/…/` 是比较加正则，不按类型实参读取。
  - `!=`、`!==` 在 `f2a18fff` 已能拦截（`!` 不在旧续行集合内），本轮仍写入测试。
- P2-2（`async (...)` 记录跨语句泄漏）：箭头的返回类型回看没有核对本次 `=>` 是否结束返回类型，`;`、`,`、`=`、`=>` 也不清除上一个参数表记录。
  因此 `const f = async (x: any): Promise<void> => {};` 或 `cond ? async(x) : 1;` 之后，同块的 `y => await / …` 被当成 async 箭头。`.ts` 与 `.js` 均复现。
  - 修复：只有本次 `=>` 实际结束返回类型时才回看 `async (x): T`。`;`、`=>`，以及类型实参之外的 `,`、`=` 清除参数表记录。
- P2-3（泛型 async 箭头换行与 `<...>` 内箭头的简洁体泄漏）：
  1. `async <T>\n() =>` 中，fix4 额外要求 `>` 与 `(` 之间无换行。TypeScript 只禁止 `async` 与 `<` 之间换行。修复：只检查 `async` 之后的换行。
  2. `f<() => void>(…)`、`class C<T = () => void> {}`、`class C<T> extends B<() => void> {}`、`function h<T extends () => void>() {}` 中，`<...>` 内的 `=>` 留下简洁体语境，之后的 `await` 被当成标识符。
     修复：闭合 `<...>` 的 `>` 若与 `(...) =>` 前的 `<` 同层，说明该箭头是函数类型，简洁体随之结束。`x => x > 0` 这类名称参数箭头不受影响。
  3. 同类排查：三元分支中的简洁箭头 `c ? () => 1 : await …` 也会泄漏，包含它的三元 `:` 现在结束简洁体。
  4. 同类排查：TypeScript 在 `.js` 文件中按 JSX 方言消歧，`async <T,>(`、`async <T = U>(`、`async <T extends U>(` 仍是泛型 async 箭头，`async <T>(` 不是。词法器按同一规则处理。
- P2-4（`as` 类型与类型实参的剩余写法）：
  1. `x as abstract new () => …`：`abstract` 加入类型前缀名，`new <T>() =>`、`<T>() =>` 这类泛型函数类型在 `>` 之后的 `(` 处延续类型。
  2. 类型实参接受展开元素 `...T`、模板字面量类型、负数字面量 `-1`、映射类型修饰符 `-?`、`+?`、`-readonly`、`+readonly`。
     `-` 只在类型开头且后接数字时作为负数字面量；`a < b - c >`、`a < b - 1 >` 仍按比较读取。`typeof`、`keyof`、`readonly`、`unique`、`import('./x')` 已覆盖。
  3. `` a < `x` > `` 在 `.ts` 中 TypeScript 按模板字面量类型实参读取（有语法错误），在 `.js` 中按比较读取，词法器一致。
- 类 `static {}` 块：ES2022 与 `createSourceFile` 都把静态块内的 `await` 读作关键字。fix4 把整个类体视为普通函数，静态块内 `await /…/` 被读成除法。
  - 修复：类体直属的 `static {` 打开的块为 `{ await: true, yield: false }`。块内嵌套的普通函数、对象方法和类仍各按自身语境，类字段初始化器（含 `static x = …`）和方法不变。
  - Node 20.17.0 `vm.Script` 核对 12 个静态块、嵌套函数与方法写法，与词法器一致；`f2a18fff` 4 个不一致。`static x = await` 在 V8 中是语法错误，TypeScript 读作标识符，词法器按 TypeScript。

防回归与证据（开发机 Linux，Node 20.17.0；对照用 TypeScript 5.3.3 `createSourceFile`）：

- `scripts/test_module_graph.mjs`：新增 86 个第五轮片段（`.ts` 模式 70 个、`.js` 模式 16 个），期望值由 `createSourceFile` 生成，全部无语法错误。
  86 个中，`f2a18fff` 失败 61 个，`898620b3` 失败 44 个，`bea0a7ba` 失败 30 个。确定性随机片段仍为 3000 个，字符表新增 8 个状态切换记号，断言词法器不抛异常。
- `scripts/test_verify_integration.mjs`：经真实 `verify_integration.mjs --quick --module runner` 断言 43 个新增源码（`.ts` 40 个、`.js` 3 个）在构建前退出 1 并报告 `build-closure 文件:行`，7 个新增源码（`.ts` 6 个、`.js` 1 个）构建退出 0。
- 真实入口红绿对照（临时夹具仓库，守卫文件取自对应提交，`TMPDIR=/data/workspace/.f5tmp`）：

| 反例（期望） | `f2a18fff` | `343ae6a4` |
|---|---|---|
| P2-1：`as`/`satisfies` 换行后接 `\|\|`、`&&`、`??`、`==`、`===`（10 项，期望退出 1） | 10 项均退出 0 并执行构建（漏报） | 10 项均在构建前退出 1，报告 `build-closure` |
| P2-1：`as`/`satisfies` 换行后接 `!=`、`!==`（4 项，期望退出 1） | 4 项均退出 1 | 4 项均退出 1 |
| P2-1：换行后 `? … : 0`、`cond ? x as T\n: (`、多行条件类型后接外层 `: (`/`: [`（7 项，期望退出 1） | 7 项均退出 0（漏报） | 7 项均在构建前退出 1 |
| P2-2：`FN-lastClose-TS`、`FP-lastClose-TS`，`cond ? async(x) : 1` 后接 `y => await /` 的 `.ts` 2 项与 `.js` 2 项（6 项，期望退出 1） | 6 项均退出 0（漏报） | 6 项均在构建前退出 1 |
| P2-3：`async <T>\n()`、`FN-concise-leak-TS`、`class C<T = () => void>` 后接正则与引用（3 项，期望退出 1） | 3 项均退出 0（漏报） | 3 项均在构建前退出 1 |
| P2-4：`as`/`satisfies` 的 `abstract new`、`<T>() =>`、`new <T>() =>`（6 项），类型实参展开、模板、两种映射修饰符、`1 \| -1`（5 项）（11 项，期望退出 1） | 11 项均退出 0（漏报） | 11 项均在构建前退出 1 |
| 静态块：`static { await /'/…; require(…) }` 的 `.ts` 与 `.js`（2 项，期望退出 1） | 2 项均退出 0（漏报） | 2 项均在构建前退出 1 |
| P2-3：`async <T>\n()`、`FP-2`、`FP-3`、`extends B<() => void>` 后接路径形正则（4 项，期望退出 0） | 4 项均退出 1（误报） | 4 项均退出 0 并执行构建 |
| 静态块：`static { await /'..\/..\/state\/dist'/ }` 的 `.ts` 与 `.js`（2 项，期望退出 0） | 2 项均退出 1（误报） | 2 项均退出 0 并执行构建 |
| 对照：`a < b - c >` 后接路径形正则（期望退出 0） | 退出 0 | 退出 0 |
| 合计 | 拦截 4/43，构建 1/7 | 拦截 43/43，构建 7/7 |

- TypeScript 差分对照（开发机脚本，不入库）。只计 TypeScript 无语法错误的样本；各项依次为 fix5、`f2a18fff`、`898620b3`、`bea0a7ba` 的不一致数：
  - 复审反例与相邻写法 158 个：0；62；44；62。换行 `as` 类型、简洁体与三元、静态块等补充写法 273 个：0；83；67；24。
  - 第五轮组合生成：模板（`as`/`satisfies` 的 28 种类型 × 18 种接续，21 种类型实参 × 3 种用法，10 种比较）× 9 种表达式探针，加 30 种前缀语句（`<...>` 内箭头、三元简洁箭头、`async (...)` 记录、静态块）× 4 种分隔符 × 15 种语句探针。
    外层语境 10 种：顶层、async 函数、生成器、async 生成器、类静态块、箭头、async 箭头、对象 async 方法、对象生成器方法、模块。
    取无语法错误的样本：`.ts` 79778 个、`.js` 74688 个、`.mts` 79778 个。fix5 均为 0；`f2a18fff` 为 13003、11855、13003；`898620b3` 为 5603、4365、5603；`bea0a7ba` 为 16619、13921、16619。
  - 第五轮种子随机组合（第四轮随机组合加第五轮片段与静态块、对象方法外层语境）：`.ts` 种子 5、10 万轮，取 40006 个：0；96；2123；9742。`.js` 种子 6、6 万轮，取 23314 个：0；58；1221；5597。
    `.ts` 种子 11、20 万轮，取 80042 个：0；194（该组只对照 `f2a18fff`）。
  - 前几轮差分集合复跑，fix5 均为 0：第四轮组合生成 `.ts`/`.js`/`.mts` 18648、18032、18648 个；第四轮随机 `.ts` 种子 7 共 85445 个、`.js` 种子 8 共 41000 个；fix3 组合生成 `.ts`/`.js` 各 6746 个；类型实参 56 个。
    在 `343ae6a4` 全仓 747 个文件上随机行尾注入探针（种子 999，每文件 30 次），取 TypeScript 语法错误数不变的 17365 个：fix5 为 0，`f2a18fff` 也为 0。
  - 以上全部样本上 fix5 不一致为 0。这只说明上述样本内没有回退，不能推出所有程序都没有回退。
    订正（R1-fix6）：原句写成“没有任何样本由一致变为不一致”的绝对陈述，与第六轮实测不符。第六轮复审检出 `ADV-1e`
    （`x as number < 10` 换行后接 `(1 / …)`）在 `f2a18fff`、`898620b3`、`bea0a7ba` 上拦截而 fix5 漏报，即 fix5 引入的回退，已在 fix6 修复，见 R1-fix6。
- 全仓对照：绑定代码提交 `343ae6a4cfc161e615d4b321efdb90826026cd57`，用 `git archive` 导出。
  `src/`、`scripts/`、`release/` 共 747 个文件，共 141049 个字面量，与 TypeScript 逐字面量一致，不一致 0。口径同 R1-fix3。
  同一方法下 `f2a18fff` 为 140796 个、不一致 0，与 R1-fix4 记录一致。增加的 253 个字面量全部来自本轮改动的 3 个文件：`module_graph.mjs` +34、`test_module_graph.mjs` +173、`test_verify_integration.mjs` +46。
- 扫描耗时：全仓 `scanModuleDependencies` 中位数约 0.93 秒，`f2a18fff` 约 0.94 秒（各 5 次，同机有差分脚本并行）。
- 限制：词法器仍是 TypeScript 解析器的简化模型。单测只把它固定在已复审的反例和上述差分样本上，不保证覆盖所有程序。JSX 与 Annex B HTML 注释的限制同前。
  有语法错误的写法（如 `f<!A>` 按 JSDoc 类型读取）不在对照范围内。

fix5 顺序验证（开发机 Linux，Node 20.17.0，`TMPDIR=/data/workspace/.f5tmp`，依赖链接 9 处含 `src/shell/office-lite/node_modules`，命令逐个顺序执行）：

| 命令 | 退出码 | 结果 |
|---|---|---|
| `npm run docs:check` | 0 | 434 文件、100 任务书 |
| `npm run verify:tools` | 0 | 4 条命令 PASS：check_docs 29/29；module_graph 8 组（含第五轮反例）；verify_integration 10 组（含真实入口第五轮反例）；verify_project 2 组 |
| `npm run build` | 0 | 8 项 design-guards 通过，7 模块编译/静态通过 |
| `node src/shell/scripts/check-product-js.js` | 0 | 63 个 product JS 文件语法检查通过 |
| `npm run test:local` | 0 | 套件/用例：gateway 24/364、workspace 43/730（2 跳过）、state 37/713、core 43/996、runner 13/299、git-adapter 6/106、shell 105/2306（12 项按日常集合移出）；全部通过，各模块用例数与 fix4 相同，本次未出现 D-02 |
| `npm run verify:release` | 0 | 439 项：423 通过、0 失败、16 跳过（均为 `NOT_PERFORMED`：历史候选包 2、Windows PowerShell 5.1 3、历史归档回放 11） |
| `git diff --check 0dea4bbc…..HEAD` | 0 | 无输出 |
| 变更文件编码 | 0 | `0dea4bbc…..HEAD` 新增或修改的 27 个文件均为 UTF-8、无 BOM、LF，末尾有换行 |

- 上表在代码 `343ae6a4` 加文档草稿的工作树上测得，草稿与文档提交只差本表。文档提交后在该提交上按同一顺序复跑全部 8 项，结果见交付报告。

- 提交：代码与测试 `343ae6a4cfc161e615d4b321efdb90826026cd57`。本台账、STATUS、任务索引为其后的文档提交，SHA 见交付报告。`scripts/README.md` 的词法说明是概述，本轮无需修改。
- 与 fix4 相比只改 `scripts/` 与文档。产品源码与产品测试未改，各模块用例数不变。
- `NOT_PERFORMED`：第六轮 Antigravity · Gemini 4 Hydrogen（`xhigh`）独立复审（其后已执行，结论见 R1-fix6）、Win10/Win7 实机、Electron 22 真实启动、正式门 A/B。GitHub 托管 CI 未实际运行，本分支未推送。

### R1-fix6 第六轮独立复审修复

第六轮 Antigravity · Gemini 4 Hydrogen（`xhigh`）只读复审了 `d7ac864d…`（代码 `343ae6a4…`），结论 `FAIL`（P0=0、P1=0、P2=3）。
复审确认第五轮 P2-2、P2-3 与类 `static {}` 块为 `CLOSED`。3 项 P2 均属 S1（词法器），编号沿用复审的 P2-1～P2-3。
其中 `ADV-1e` 是 fix5 引入的回退：`f2a18fff`、`898620b3`、`bea0a7ba` 均拦截，fix5 漏报。R1-fix5 差分小节原有“没有任何样本由一致变为不一致”的绝对陈述，已在该处订正。
分支 `gov/arch-governance-r1-fix6` 自 `d7ac864d…` 派生，逐项闭环如下。复审样本 `ADV-1a`～`ADV-1f`、`ADV-2a`～`ADV-2d`、`ADV-3a`～`ADV-3c`、`ADV-4` 与相邻写法全部写入单测，真实入口测试覆盖其中可构建的形式。

- P2-1（`as` 类型后的 `<`、`<=`、`<<`）：fix5 在任何完整类型之后都把同一行的 `<` 当成类型实参开头，`<=`、`<<` 也算。
  于是 `x as number <= (…)`、`x as number < (…)` 的 `<` 计入类型尖括号，`as` 类型一直不结束，后面括号内的 `/` 被读成正则，引用漏报。
  尖括号计数还会跨行保留：`x as number < 10\nconst s = (1 / …)` 中下一语句的引用也被吞掉（`ADV-1e`）。反向的 `x as number < B >\n/'…'/` 中，`>` 被当成类型实参结尾，路径形正则被读成除法，误报（`ADV-1f`）。
  - 修复：`<=`、`<<=` 不延续 `as` 类型。`<` 只在可带类型实参的类型引用名之后延续类型。`number`、`void`、`this`、`true` 等 15 个关键字类型之后，以及字面量、`)`、`]`、`}`、`>` 之后，`<` 都是比较。
    `<<` 在类型引用名之后按 TypeScript 的 `reScanLessThanToken` 视为类型实参；在 `typeof x` 之后不重扫描，是移位。`closesTypeArguments` 对 `as` 类型中的关键字类型名直接返回 `false`。
  - 同类排查：`x as Foo < 10\nconst s = (…)` 在 TypeScript 中有语法错误（`Foo <` 开始类型实参），不在对照范围内。为避免尖括号跨行吞掉引用，`as` 类型尖括号内的换行后若接不能延续类型的记号，类型结束并清零计数。
    `<const\nT>` 的类型参数修饰符和 `<T>\n() =>` 不受影响。`;` 现在同时清零尖括号计数。
- P2-2（`f<T>` 或已结束的 `as` 类型之后的链式 `as`/`satisfies`）：fix5 只在前一记号能结束表达式时把 `as` 读作类型断言。
  类型实参的 `>` 与 `void` 关键字都不满足，`f<number> satisfies () => {…} / …`、`x as () => void as … / …`、`x as void satisfies … / …` 中，后一个类型被当成表达式，`{…}` 之后的 `/` 被读成正则。
  - 修复：前一记号是闭合表达式类型实参的 `>`（`closesTypeArguments`）时，`as`/`satisfies` 进入类型模式。`as` 类型在某记号前结束时，把类型的最后一个记号标为能结束表达式，链式 `as void as U` 随之成立。
  - 同类排查：`x as any as …`、`x as unknown satisfies …`、`f<T>() as …`、`f<T> as const` 均与 TypeScript 一致。
- P2-3（函数类型的类型参数后换行）：fix5 只在同一行把 `<T>` 之后的 `(` 视为函数类型的参数表。`x as <T>\n() => {…} / …`、`new <T>\n()`、`abstract new <T>\n()` 换行后类型提前结束，`{…}` 被读成代码块，其后 `/` 被读成正则。
  - 修复：去掉同一行条件。只要 `>` 闭合的是 `as`、`new` 或类型前缀之后的类型参数，其后的 `(` 在任何行上都延续类型。`x as A<T>\n(…)` 的 `A` 是类型引用，`(` 仍结束类型。
  - 同类排查：`satisfies <T>\n() =>`、`as <T extends Foo>\n() =>` 一致。
- 非阻断边缘项，三项均已收口：
  1. 映射类型修饰符 `+`/`-` 只在最内层括号是 `{` 时放行。`a < (x + readonly) > /'…'/` 不再被当成类型实参，正则按 TypeScript 读取。fix5 把这一写法读成除法，误报。
  2. `as` 类型结束后标记表达式结束，`const z = x as void\nclass C { m() {} }\n/'…'/` 中的 `class` 按 ASI 读作声明，其后 `/` 是正则。`function` 同理。fix5 读作类表达式，其后 `/` 是除法。
  3. `.js` 的 JSX 消歧按 TypeScript 5.3 跳过首个类型参数前的 `const`，`async <const T,>(x) => await /…/` 读作泛型 async 箭头。`async <const T>(` 在 `.js` 中仍不是箭头；`.ts` 不变。

防回归与证据（开发机 Linux，Node 20.17.0；对照用 TypeScript 5.3.3 `createSourceFile`）：

- `scripts/test_module_graph.mjs`：新增 40 个第六轮片段（`.ts` 模式 38 个、`.js` 模式 2 个），期望值由 `createSourceFile` 生成，全部无语法错误。
  40 个中，`d7ac864d` 失败 31 个，`f2a18fff` 失败 25 个，`898620b3` 失败 19 个，`bea0a7ba` 失败 14 个。另有 1 条断言覆盖 `x as Foo < 10\nconst s = (…)` 这一语法错误写法仍报告引用。
  确定性随机片段仍为 3000 个，字符表新增 6 个记号（`<=`、`<<`、`number `、`const `、`new `、`+`），断言词法器不抛异常。
- `scripts/test_verify_integration.mjs`：经真实 `verify_integration.mjs --quick --module runner` 断言 17 个新增源码（`.ts` 16 个、`.js` 1 个）在构建前退出 1 并报告 `build-closure 文件:行`，4 个新增源码（`.ts` 3 个、`.js` 1 个）构建退出 0。
- 真实入口红绿对照（临时夹具仓库，守卫文件取自对应提交，`TMPDIR=/data/workspace/.f6tmp`）：

| 反例（期望） | `d7ac864d` | `67fb9e3e` |
|---|---|---|
| `ADV-1a`～`ADV-1d`：`as`/`satisfies number` 后接 `<=`、`<`、`<<`（4 项，期望退出 1） | 4 项均退出 0 并执行构建（漏报） | 4 项均在构建前退出 1，报告 `build-closure` |
| `ADV-1e`：`x as number < 10` 换行后接 `(1 / …)`（期望退出 1） | 退出 0（漏报；`f2a18fff`、`898620b3`、`bea0a7ba` 均退出 1） | 构建前退出 1 |
| P2-1：`x as abstract new () => {…} < (…)`、语法错误写法 `x as Foo < 10\nconst s = (…)`（2 项，期望退出 1） | 2 项均退出 0（漏报） | 2 项均在构建前退出 1 |
| `ADV-2a`～`ADV-2d`：`f<…> as`、`f<number> satisfies`、`as () => void as`、`as void satisfies` 后接 `/`（4 项，期望退出 1） | 4 项均退出 0（漏报） | 4 项均在构建前退出 1 |
| `ADV-3a`～`ADV-3c` 与 `satisfies <T extends Foo>\n()`（4 项，期望退出 1） | 4 项均退出 0（漏报） | 4 项均在构建前退出 1 |
| 边缘项：`x as void\nclass C {…}` 后接正则与引用（`.ts`），`async <const T,>(x) => await` 后接正则与引用（`.js`）（2 项，期望退出 1） | 2 项均退出 0（漏报） | 2 项均在构建前退出 1 |
| `ADV-1f` 与边缘项：`x as number < B >\n`、`x as void\nclass C {…}\n`、`a < (x + readonly) >` 后接路径形正则（`.ts`），`async <const T,>(x) => await` 后接路径形正则（`.js`）（4 项，期望退出 0） | 4 项均退出 1（误报） | 4 项均退出 0 并执行构建 |
| 对照：`a < b - c >` 后接路径形正则（期望退出 0） | 退出 0 | 退出 0 |
| 合计 | 拦截 0/17，构建 1/5 | 拦截 17/17，构建 5/5 |

  同一夹具下的旧提交：`f2a18fff` 拦截 3/17、构建 2/5；`898620b3` 拦截 7/17、构建 2/5；`bea0a7ba` 拦截 9/17、构建 5/5。
- TypeScript 差分对照（开发机脚本，不入库）。只计 TypeScript 无语法错误的样本；各项依次为 fix6、`d7ac864d`、`f2a18fff`、`898620b3`、`bea0a7ba` 的不一致数：
  - 第六轮复审的 12,728 个组合场景的生成器未随任务说明提供，本轮没有逐个复现这 12,728 个场景。本轮按复审列出的覆盖维度自建以下集合。
  - 复审反例与相邻写法 2258 个，其中无语法错误 2062 个：0；599；473；381；343。
  - 第六轮组合生成：5935 个模板（`as`/`satisfies` × 32 种类型 × 19 种运算符的同行、换行与跨语句三种写法；`< B >` 后接正则；`as` 类型换行后的 4 种声明；两段链式断言；`f<T>`、`new F<T>`、`x!` 等 9 种前缀之后的链式断言；8 种类型参数 × 3 种参数表的换行函数类型；映射修饰符；`.js` 的 `async <const T,>`）× 6 种表达式探针或 3 种分隔符 × 6 种语句探针。
    外层语境 10 种，同 R1-fix5。取无语法错误的样本：`.ts` 385192 个、`.js` 374272 个、`.mts` 385192 个。
    fix6 均为 0；`d7ac864d` 为 19660、18214、19660；`f2a18fff` 为 23897、22507、23897；`898620b3` 为 38547、34827、38547；`bea0a7ba` 为 37560、33600、37560。
  - 同一组合集上 fix5 的回退：`d7ac864d` 不一致而旧提交一致的样本，`.ts` 相对 `f2a18fff`、`898620b3`、`bea0a7ba` 分别为 1980、9020、10420 个，`.js` 为 1950、9190、11494 个。相对 `f2a18fff` 的回退均为 `ADV-1e` 同类写法。
  - 第六轮种子随机组合（第五轮随机组合加第六轮片段与两种声明边界）：`.ts` 种子 12、60 万轮，取 250531 个：fix6 为 0。`.js` 种子 13、30 万轮，取 116018 个：fix6 为 0。
    同一生成器的较小规模上，`.ts` 种子 12、15 万轮取 62637 个，`d7ac864d` 为 1011；`.js` 种子 13、8 万轮取 30939 个，`d7ac864d` 为 463。
  - 类 `static {}` 块：Node 20.17.0 `vm.Script` 核对 15 个静态块、嵌套函数、箭头与方法写法，fix6 与 `d7ac864d` 均为 0 个不一致，`f2a18fff`、`898620b3` 为 6 个，`bea0a7ba` 为 7 个。
  - 前几轮差分集合复跑，fix6 均为 0，样本数与 R1-fix5 记录相同：第五轮复审反例 158 个、补充写法 273 个；第五轮组合生成 `.ts`/`.js`/`.mts` 79778、74688、79778 个；
    第五轮随机 `.ts` 种子 5 共 40006 个、`.js` 种子 6 共 23314 个、`.ts` 种子 11 共 80042 个；第四轮组合生成 18648、18032、18648 个；第四轮随机 `.ts` 种子 7 共 85445 个、`.js` 种子 8 共 41000 个；fix3 组合生成 `.ts`/`.js` 各 6746 个；类型实参 56 个。
    在 `67fb9e3e` 全仓 747 个文件上随机行尾注入探针（种子 999，每文件 30 次），取 TypeScript 语法错误数不变的 17370 个：fix6 为 0，`d7ac864d` 也为 0。
  - 以上全部样本上 fix6 不一致为 0，因此在这些样本内，相对 `bea0a7ba`、`898620b3`、`f2a18fff`、`d7ac864d` 没有样本由一致变为不一致。该结论不覆盖样本之外的程序。
- 全仓对照：绑定代码提交 `67fb9e3e5ac5d0bad996cd2b77718787b3929099`，用 `git archive` 导出。
  `src/`、`scripts/`、`release/` 共 747 个文件，共 141184 个字面量，与 TypeScript 逐字面量一致，不一致 0。口径同 R1-fix3。
  同一方法下 `343ae6a4` 为 141049 个、不一致 0，与 R1-fix5 记录一致。增加的 135 个字面量全部来自本轮改动的 3 个文件：`module_graph.mjs` +29、`test_module_graph.mjs` +83、`test_verify_integration.mjs` +23。
- 扫描耗时：全仓 `scanModuleDependencies` 中位数约 0.91 秒，`d7ac864d` 约 0.88 秒（各 3 组 × 5 次）。
- 限制：词法器仍是 TypeScript 解析器的简化模型。单测只把它固定在已复审的反例和上述差分样本上，不保证覆盖所有程序。JSX 与 Annex B HTML 注释的限制同前。
  有语法错误的写法不在对照范围内。已知残留：同一行 `x as Foo < (1 / …)`（TypeScript 报语法错误）仍把括号内的 `/` 读成正则，复审相邻写法中有 28 个此类样本。

fix6 顺序验证（开发机 Linux，Node 20.17.0，`TMPDIR=/data/workspace/.f6tmp`，依赖链接 9 处含 `src/shell/office-lite/node_modules`，命令逐个顺序执行）：

| 命令 | 退出码 | 结果 |
|---|---|---|
| `npm run docs:check` | 0 | 434 文件、100 任务书 |
| `npm run verify:tools` | 0 | 4 条命令 PASS：check_docs 29/29；module_graph 9 组（含第六轮反例）；verify_integration 11 组（含真实入口第六轮反例）；verify_project 2 组 |
| `npm run build` | 0 | 8 项 design-guards 通过，7 模块编译/静态通过 |
| `node src/shell/scripts/check-product-js.js` | 0 | 63 个 product JS 文件语法检查通过 |
| `npm run test:local` | 0 | 套件/用例：gateway 24/364、workspace 43/730（2 跳过）、state 37/713、core 43/996、runner 13/299、git-adapter 6/106、shell 105/2306（12 项按日常集合移出）；全部通过，各模块用例数与 fix5 相同，本次未出现 D-02 |
| `npm run verify:release` | 0 | 439 项：423 通过、0 失败、16 跳过（均为 `NOT_PERFORMED`：历史候选包 2、Windows PowerShell 5.1 3、历史归档回放 11） |
| `git diff --check 0dea4bbc…..HEAD` | 0 | 无输出 |
| 变更文件编码 | 0 | `0dea4bbc…..HEAD` 新增或修改的 27 个文件均为 UTF-8、无 BOM、LF，末尾有换行 |

- 上表在代码 `67fb9e3e` 加文档草稿的工作树上测得，草稿与文档提交只差本表。文档提交后在该提交上按同一顺序复跑全部 8 项，结果见交付报告。

- 提交：代码与测试 `67fb9e3e5ac5d0bad996cd2b77718787b3929099`。本台账、STATUS、任务索引为其后的文档提交，SHA 见交付报告。`scripts/README.md` 的词法说明是概述，本轮无需修改。
- 与 fix5 相比只改 `scripts/` 与文档。产品源码与产品测试未改。
- `NOT_PERFORMED`：第七轮 Antigravity · Gemini 4 Hydrogen（`xhigh`）独立复审（其后已执行，结论见 R1-fix7）、Win10/Win7 实机、Electron 22 真实启动、正式门 A/B。GitHub 托管 CI 未实际运行，本分支未推送。

### R1-fix7 第七轮独立复审修复

第七轮 Antigravity · Gemini 4 Hydrogen（`xhigh`）只读复审了 `966834cb…`（代码 `67fb9e3e…`），结论 `FAIL`（P0=0、P1=0、P2=1），另记 1 项非阻断边缘残留。
复审确认第六轮 P2-1、P2-2 与 3 项边缘项为 `CLOSED`。P2-1 属 S1（词法器），编号沿用复审。
分支 `gov/arch-governance-r1-fix7` 自 `966834cb…` 派生，逐项闭环如下。复审的 10 组真实入口反例、边缘残留 2 组样本与相邻写法全部写入单测，真实入口测试覆盖其中可构建的形式。

- P2-1（跨换行泛型函数类型在 `as` 之外提前结束）：fix6 只在 `x as T` 分支判断“`<T>` 之后的 `(` 延续函数类型”。
  变量标注、类型别名和返回类型（`let f:`、`type F =`、`(): `）在换行处没有这项判断，`<T>`、`new <T>`、`abstract new <T>` 之后换行的 `(` 被当成新语句开头。
  结果是类型模式被清空；返回类型还会丢掉待定函数体，`async`/生成器方法、箭头和函数的函数体按外层语境读取，`await /…/`、`yield /…/` 的 `/` 被读成除法。
  无体声明 `let f: <T>\n() => number\n/'/…/` 则把下一行的正则读成除法。两种情况都会漏报引用，或把路径形正则误报为引用。
  - 修复：把“函数类型的类型参数之后的 `(`”的判断移到所有类型模式共用的位置。`as` 与其余三种类型模式的换行退出条件都排除这一情况。
    `A<T>\n(` 的 `A` 是类型引用，`endsType` 不成立，类型照常结束。括号包裹的 `(<T>\n() => void)` 与多层类型参数 `<T, U extends <V>\n() => V>\n()` 的类型模式和待定函数体都保持正确。
  - 同类排查，新增修复 2 项（复审未列出，`966834cb`、`d7ac864d`、`f2a18fff`、`898620b3` 均有同一差异）：
    1. 类体与对象字面量中，类型内的 `(` 不再按方法参数表识别。原先 `class C { async *m(): abstract new <T>() => void { yield … } }` 把 `abstract new (` 当成方法 `new`，覆盖了外层 `async *m` 的函数体语境。同一行与换行写法都受影响。
    2. 换行结束标注类型时，类型的最后一个记号标为语句边界。原先 `function g(): void\nfunction g(): any {…}\n/'…'/` 中 `void` 不能结束表达式，第二个 `function` 被当成函数表达式，其后的 `/` 被读成除法。`let f: void\n{ … }` 的 `{` 同理改为代码块。
- 非阻断边缘残留（`closesTypeArguments` 中 `{...}` 内的映射修饰符）：fix6 只要求最内层括号是 `{`，没有检查修饰符的前一记号。
  `a < { x: 1 + readonly } > /'…'/` 因此被当成类型实参，`/` 被读成除法：其后的引用漏报，路径形正则误报。
  - 修复：`+`/`-` 后接 `readonly` 时前一记号须为 `{`，后接 `?` 时前一记号须为 `]`。`{ +readonly [K in keyof T]-?: T[K] }` 与 `{ -readonly [K in keyof T]+?: T[K] }` 仍按类型实参读取。

防回归与证据（开发机 Linux，Node 20.17.0；对照用 TypeScript 5.3.3 `createSourceFile`）：

- `scripts/test_module_graph.mjs`：新增 57 个第七轮片段（均为 `.ts` 模式），期望值由 `createSourceFile` 生成，全部无语法错误。
  57 个中，`966834cb` 失败 49 个，`d7ac864d` 失败 49 个，`f2a18fff` 失败 48 个，`898620b3` 失败 50 个，`bea0a7ba` 失败 20 个。
  确定性随机片段仍为 3000 个，字符表新增 3 个记号（`type F = `、`(): `、`readonly `），断言词法器不抛异常。
- `scripts/test_verify_integration.mjs`：经真实 `verify_integration.mjs --quick --module runner` 断言 22 个新增源码在构建前退出 1 并报告 `build-closure 文件:行`，22 个对应的路径形正则源码构建退出 0（均为 `.ts`）。
- 真实入口红绿对照（临时夹具仓库，守卫文件取自对应提交，`TMPDIR=/data/workspace/.f7tmp`）：

| 反例（期望） | `966834cb` | `6a302f00` |
|---|---|---|
| P2-1：`let f:`、`type F =`、`declare function g():` × `<T>`、`new <T>`、`abstract new <T>` 换行接 `() => number`，下一行正则与引用（9 项，期望退出 1） | 9 项均退出 0 并执行构建（漏报） | 9 项均在构建前退出 1，报告 `build-closure` |
| P2-1：`async` 方法、`async` 箭头、生成器函数的返回类型 × 3 种泛型函数类型换行，函数体内 `await`/`yield` 正则与引用（9 项，期望退出 1） | 9 项均退出 0（漏报） | 9 项均在构建前退出 1 |
| 同类：`class C { async *m(): abstract new <T>\n() => void { yield … } }`、`function g(): void\nfunction g(): any {…}` 后接正则与引用（2 项，期望退出 1） | 2 项均退出 0（漏报） | 2 项均在构建前退出 1 |
| 边缘残留：`a < { x: 1 + readonly } >` 后接正则与引用（1 项，期望退出 1） | 退出 0（漏报） | 构建前退出 1 |
| 上述 21 种写法改接路径形正则（21 项，期望退出 0） | 21 项均退出 1（误报） | 21 项均退出 0 并执行构建 |
| 对照：`async m(): (<T>\n() => void)` 后接正则与引用、路径形正则（2 项，期望退出 1、0） | 退出 1、0 | 退出 1、0 |
| 对照：`f<{ -readonly [K in keyof T]+?: T[K] }> / …`、`let x: A<T>\n(1 / …)`（2 项，期望退出 1） | 均退出 1 | 均退出 1 |
| 对照：`a < b - c >` 后接路径形正则（期望退出 0） | 退出 0 | 退出 0 |
| 合计 | 拦截 3/24，构建 2/23 | 拦截 24/24，构建 23/23 |

  同一夹具下的旧提交：`d7ac864d` 拦截 3/24、构建 2/23；`f2a18fff` 拦截 3/24、构建 3/23；`898620b3` 拦截 2/24、构建 3/23；`bea0a7ba` 拦截 14/24、构建 14/23。
- TypeScript 差分对照（开发机脚本，不入库）。只计 TypeScript 无语法错误的样本；各项依次为 fix7、`966834cb`、`d7ac864d`、`f2a18fff`、`898620b3`、`bea0a7ba` 的不一致数：
  - 复审反例与相邻写法 70 个：0；60；60；58；60；18。
  - 第七轮组合生成：11404 个模板。类型 324 种：10 种类型参数前缀（`<T>`、`new <T>`、`abstract new <T>`、`<T extends Foo>`、`<const T>`、嵌套 `<T extends <V>\n() => V>` 等）× 5 种换行或注释分隔 × 3 种参数表 × 6 种返回类型，加括号、数组、联合、类型实参、对象成员、元组内的写法，以及 `A<T>`、`typeof f<T>` 等 7 种非函数类型对照。
    位置覆盖 `colon`（`let`、`declare let`、类字段、可选字段、接口成员、参数）、`alias`、`return`（无体声明、重载、抽象方法、普通/`async`/生成器/`async` 生成器函数、对象与类的方法和 getter、箭头、函数表达式）与 `as`/`satisfies`。
    映射修饰符 16 种写法（对象成员 `1 + readonly` 等 6 种，映射类型 `+readonly`、`-?` 等 10 种）× 4 种 `a < … >`、`f<…>`、`x as A<…>` 写法。外层语境 10 种，同 R1-fix6。
    取无语法错误的样本：`.ts` 1049170 个、`.js` 1048450 个、`.mts` 1049170 个。fix7 均为 0；`966834cb` 为 128400、126360、128400；`d7ac864d` 为 135200、133160、135200；
    `f2a18fff` 为 139540、137320、139540；`898620b3` 为 135200、133060、135200；`bea0a7ba` 为 19180、18820、19180。
  - 第七轮种子随机组合（第六轮随机组合加第七轮片段与语句）：`.ts` 种子 21、40 万轮取 189406 个，`.js` 种子 22、20 万轮取 75224 个，`.mts` 种子 23、20 万轮取 94692 个：fix7 均为 0。
    同一生成器的较小规模上，`.ts` 种子 21、10 万轮取 47372 个：fix7 为 0，旧提交依次为 97、3573、2029、1833、10136；`.js` 种子 22、5 万轮取 18813 个：fix7 为 0，旧提交依次为 0、1540、914、673、3949。
  - 换行结束标注后的语句边界：5 种标注位置 × 18 种类型 × 8 种后续语句，取 720 个：fix7 为 0，`966834cb` 为 36。
  - 前几轮差分集合复跑，fix7 均为 0，样本数与 R1-fix6 记录相同：第六轮复审反例与相邻写法 2062 个；第六轮组合生成 `.ts`/`.js`/`.mts` 385192、374272、385192 个；
    第六轮随机 `.ts` 种子 12 共 250531 个、`.js` 种子 13 共 116018 个；第五轮复审反例 158 个；第五轮组合生成 79778、74688、79778 个；第五轮随机 `.ts` 种子 5 共 40006 个、`.js` 种子 6 共 23314 个、`.ts` 种子 11 共 80042 个；
    第四轮组合生成 18648、18032、18648 个；第四轮随机 `.ts` 种子 7 共 85445 个、`.js` 种子 8 共 41000 个；fix3 组合生成 `.ts`/`.js` 各 6746 个；类型实参 56 个。
    另复跑第四轮反例 41 个、第五轮边缘写法 184 个、第六轮边缘写法 89 个（均取无语法错误者）：fix7 均为 0。类 `static {}` 块 15 个写法（Node 20.17.0 `vm.Script`）：fix7、`966834cb`、`d7ac864d` 为 0，`f2a18fff`、`898620b3` 为 6，`bea0a7ba` 为 7。
    在 `6a302f00` 全仓 747 个文件上随机行尾注入探针（种子 999，每文件 30 次），取 TypeScript 语法错误数不变的 17366 个：fix7 为 0，`966834cb` 也为 0。
  - 第七轮组合集上逐样本核对：任一旧提交与 TypeScript 一致而 fix7 不一致的样本为 0。以上全部样本上 fix7 不一致为 0，因此在这些样本内，相对 `966834cb`、`d7ac864d`、`f2a18fff`、`898620b3`、`bea0a7ba` 没有样本由一致变为不一致。该结论不覆盖样本之外的程序。
- 全仓对照：绑定代码提交 `6a302f00dffa168bd3af8c20e2242aa2f15aada0`，用 `git archive` 导出。
  `src/`、`scripts/`、`release/` 共 747 个文件，共 141254 个字面量，与 TypeScript 逐字面量一致，不一致 0。口径同 R1-fix3。
  同一方法下 `966834cb` 为 141184 个、不一致 0，与 R1-fix6 记录一致。增加的 70 个字面量全部来自本轮改动的 3 个文件：`module_graph.mjs` +2、`test_module_graph.mjs` +48、`test_verify_integration.mjs` +20。
- 扫描耗时：全仓 `scanModuleDependencies` 中位数约 0.90 秒，`966834cb` 约 0.88 秒（各 3 组 × 5 次）。
- 限制：词法器仍是 TypeScript 解析器的简化模型。单测只把它固定在已复审的反例和上述差分样本上，不保证覆盖所有程序。JSX 与 Annex B HTML 注释的限制同前。
  有语法错误的写法不在对照范围内。R1-fix6 记录的已知残留（同一行 `x as Foo < (1 / …)`，TypeScript 报语法错误）未改变。

fix7 顺序验证（开发机 Linux，Node 20.17.0，`TMPDIR=/data/workspace/.f7tmp`，依赖链接 9 处含 `src/shell/office-lite/node_modules`，命令逐个顺序执行）：

| 命令 | 退出码 | 结果 |
|---|---|---|
| `npm run docs:check` | 0 | 434 文件、100 任务书 |
| `npm run verify:tools` | 0 | 4 条命令 PASS：check_docs 29/29；module_graph 10 组（含第七轮反例）；verify_integration 12 组（含真实入口第七轮反例）；verify_project 2 组 |
| `npm run build` | 0 | 8 项 design-guards 通过，7 模块编译/静态通过 |
| `node src/shell/scripts/check-product-js.js` | 0 | 63 个 product JS 文件语法检查通过 |
| `npm run test:local` | 0 | 套件/用例：gateway 24/364、workspace 43/730（2 跳过）、state 37/713、core 43/996、runner 13/299、git-adapter 6/106、shell 105/2306（12 项按日常集合移出）；全部通过，各模块用例数与 fix6 相同，本次未出现 D-02 |
| `npm run verify:release` | 0 | 439 项：423 通过、0 失败、16 跳过（均为 `NOT_PERFORMED`：历史候选包 2、Windows PowerShell 5.1 3、历史归档回放 11） |
| `git diff --check 0dea4bbc…..HEAD` | 0 | 无输出 |
| 变更文件编码 | 0 | `0dea4bbc…..HEAD` 新增或修改的 27 个文件均为 UTF-8、无 BOM、LF，末尾有换行 |

- 上表在代码 `6a302f00` 加文档草稿的工作树上测得，草稿与文档提交只差本表。文档提交后在该提交上按同一顺序复跑全部 8 项，结果见交付报告。
- 提交：代码与测试 `6a302f00dffa168bd3af8c20e2242aa2f15aada0`。本台账、STATUS、任务索引为其后的文档提交，SHA 见交付报告。`scripts/README.md` 的词法说明是概述，本轮无需修改。
- 与 fix6 相比只改 `scripts/` 与文档。产品源码与产品测试未改。
- `NOT_PERFORMED`：第八轮 Antigravity · Gemini 4 Hydrogen（`xhigh`）独立复审、Win10/Win7 实机、Electron 22 真实启动、正式门 A/B。GitHub 托管 CI 未实际运行，本分支未推送。

### R1-fix8 第八轮独立复审修复

第八轮 Antigravity · Gemini 4 Hydrogen（`xhigh`）只读复审了 `3f2616e2…`（代码 `6a302f00…`），结论 `FAIL`（P0=0、P1=0、P2=3）。
复审确认第七轮全部记录问题为 `CLOSED`，即 R1-fix7 已 `CLOSED`。3 项 P2 均属 S1（词法器），为既有差异，编号沿用复审。
分支 `gov/arch-governance-r1-fix8` 自 `3f2616e2…` 派生，逐项闭环如下。反例与对照全部写入单测，真实入口测试覆盖其中可构建的形式。

- P2-1（圆括号返回类型误判为函数类型参数表）：`functionTypeParameters` 只看括号内前两个记号，`(void) =>`、`(null) =>` 被当成函数类型。
  箭头没有结束返回类型，函数体 `{` 被读成类型，体内除法被读成正则，路径字面量漏报。
  - 修复：按 TypeScript 的前瞻规则判断第一个参数。顺序是：可选修饰词；非保留字的名称、`this` 或完整的绑定模式；再接 `:`、`,`、`?`、`=` 或右括号。
    35 个保留字逐一用 `createSourceFile` 核对，`this` 可作参数。`await`、`yield`、`let`、`static` 等上下文词在类型中是普通名称，`(type) => void`、`(this: Foo) => void` 仍是函数类型。
  - 同类新增：`({ a: A[] }) =>`、`([A, B[]]) =>`、`({ m(): A }) =>` 等对象或元组返回类型不是绑定模式，`3f2616e2` 同样漏报；`(readonly x: T) => void` 等带修饰词的参数表被误判为圆括号类型。
- P2-2（后缀 `++`/`--` 后的 `< … >` 误判为类型实参）：`closesTypeArguments` 拒绝前一记号为 `++` 或 `--`。
  其余可结束表达式的前驱（名称、`x!`、数字、字符串、正则、模板、对象、数组、调用、`this`、`null` 等）在 TypeScript 中都接受类型实参，经组合生成核对后保持不变。
  - 同类新增：类型实参内的保留字、相邻单词（`a < b, c as D >`）、带 `,` 的映射类型（`{ [K in A]: B, }`）、`<<` 移位、模板与 `keyof` 后的负字面量按 TypeScript 判断。
- P2-3（`braceKind` 未遵循换行的自动分号插入）：`braceKind` 接收 `newlineBefore`。完整表达式之后换行的 `{` 是代码块。
  `return`、`throw` 与生成器的 `yield` 之后换行即开始新语句，下一行的 `{`、`function`、`class` 与标签按语句读取。
  同一行的 `return { … }`、`yield { … }`，以及 `=`、`(`、`,`、运算符、三元 `:`、`export default`、`const`/`let`/`var` 之后换行的 `{` 仍是对象或解构模式。
- 相邻边界与同类排查，新增修复（复审未列出，由差分对照发现）：
  1. 比较的右操作数：`a > { … } / …` 的 `{` 是对象。原先 `>` 之后一律读成代码块。
  2. 没有初始值的声明在换行处结束：`let a\n/re/`、`var a = 1, b\n/re/`、`let { a }\n/re/`。
  3. 声明体：`interface I extends o.A {}`、`namespace A.B {}`、`declare module 'x'`、`class A extends class {} {}`、`class A extends B! {}`、类字段中的 `class extends (b) {}`。
  4. `f<T>` 之后换行的 `{`、`function`、`class`、`type` 与标签开始新语句；`x as const\nfoo:` 是标签。
  5. 类型实参之间的 `,` 与 `=>` 不结束外层三元和箭头体：`c ? new Map<A, B>() : …`、`async () => f<A, B>(await …)`、`function <T = () => void>() {}`。
  6. 三元中的返回类型：`c ? function (): T {} : …`，以及 TypeScript 认作箭头的 `c ? (x): T => a : b` 与 `case (x): T => a:`。后两者要看到后文才能确定，词法器按试读、失败回退的方式重读，与 TypeScript 的推测顺序一致。
  7. `function`、`class` 作属性名或方法名；带装饰器的类表达式；函数参数、`enum` 与 `namespace` 体的 `await` 语境；`export as namespace` 与 `import a = N.b` 不构成模块。
  8. U+2028、U+2029 与 U+00A0 等 Unicode 空白结束单词：`return<U+2028>/re/` 原先把空白并入单词，漏报其后的引用。

防回归与证据（开发机 Linux，Node 20.17.0；对照用 TypeScript 5.3.3 `createSourceFile`）：

- `scripts/test_module_graph.mjs`：新增 498 个第八轮片段（`.ts` 363 个、`.js` 135 个），期望值与 `createSourceFile` 一致，全部无语法错误。
  498 个中，`3f2616e2` 失败 272 个，`966834cb` 失败 272 个，`d7ac864d` 失败 274 个，`f2a18fff` 失败 260 个，`898620b3` 失败 310 个，`bea0a7ba` 失败 202 个。
  确定性随机片段仍为 3000 个，字符表新增 10 个记号，断言词法器不抛异常。
- `scripts/test_verify_integration.mjs`：经真实 `verify_integration.mjs --quick --module runner` 断言 65 个新增源码（`.ts` 46、`.js` 19）在构建前退出 1 并报告 `build-closure 文件:行`，44 个路径形正则源码（`.ts` 25、`.js` 19）构建退出 0。
- 真实入口红绿对照（临时夹具仓库，守卫文件取自对应提交，`TMPDIR=/data/workspace/.f8tmp`）：

| 源码（期望） | `3f2616e2` | `2ba41782` |
|---|---|---|
| 65 个含引用的源码（期望退出 1）：其中 45 个 | 退出 0 并执行构建（漏报） | 构建前退出 1，报告 `build-closure` |
| 65 个含引用的源码（期望退出 1）：其余 20 个对照 | 构建前退出 1 | 构建前退出 1 |
| 44 个路径形正则源码（期望退出 0）：其中 36 个 | 退出 1（误报） | 退出 0 并执行构建 |
| 44 个路径形正则源码（期望退出 0）：其余 8 个对照 | 退出 0 | 退出 0 |
| 合计 | 拦截 20/65，构建 8/44 | 拦截 65/65，构建 44/44 |

- TypeScript 差分对照（开发机脚本，不入库）。只计 TypeScript 无语法错误的样本，各列为不一致数；“回退”指任一旧提交一致而 fix8 不一致：

| 集合（`.ts` 与 `.js` 合计） | 样本 | fix8 | `3f2616e2` | `966834cb` | `d7ac864d` | `f2a18fff` | `898620b3` | `bea0a7ba` | 回退 |
|---|---|---|---|---|---|---|---|---|---|
| 圆括号返回类型（全部关键字与上下文词 × 13 种写法，对象、元组、修饰词、绑定模式） | 6882 | 0 | 600 | 600 | 600 | 362 | 3142 | 266 | 0 |
| 圆括号返回类型 × 11 种函数语境 | 63792 | 0 | 4128 | 4128 | 4128 | 3936 | 11120 | 0 | 0 |
| `< … >` 前驱 × 类型实参写法 × 后继 | 446736 | 0 | 63670 | 63670 | 74424 | 76448 | 73254 | 70322 | 0 |
| 换行边界（表达式结尾 × 语句头 × 下一语句，10 种外层语境） | 2349922 | 0 | 163847 | 163847 | 177607 | 152263 | 182089 | 365482 | 0 |
| 声明与语句结尾（8 种外层语境） | 177680 | 0 | 5644 | 5836 | 5836 | 5836 | 6860 | 10288 | 0 |
| 类、对象成员与 heritage | 262639 | 0 | 34385 | 34385 | 34385 | 35699 | 53223 | 129338 | 0 |
| 三元中的箭头返回类型 | 529240 | 0 | 78098 | 78098 | 78098 | 50826 | 54690 | 95272 | 0 |
| 类型实参间的 `,` 与 `=>` | 59472 | 0 | 10085 | 10085 | 10085 | 10199 | 10442 | 12814 | 0 |
| 合计 | 3896363 | 0 | 360457 | 360649 | 385163 | 335569 | 394820 | 683782 | 0 |

  - 文法级随机 Fuzz（按文法生成表达式、语句、类型、类与声明，随机换行和注释，每个字面量唯一）：
    种子 301 `.ts`、302 `.js`、303 `.mts`、304 `.ts`（含 CR、CRLF、U+2028、U+2029）、311 `.ts`、312 `.js`、313 `.mts`、501 `.ts`、502 `.js`，依次取 240967、232016、240817、181149、360727、348038、361528、601956、580653 个：fix8 均为 0。
    同一批样本上 `3f2616e2` 依次为 7783、6994、7736、5996、11665、10525、11990、19590、17954。
    种子 305 `.js` 再以 Node 20.17.0 `vm.Script` 过滤，取 TypeScript 与 V8 都接受的 143150 个：fix8 为 0，`3f2616e2` 为 3702。
    开发期间另用多个种子反复生成并修复，直到上述固定种子在最终代码上为 0。文法 Fuzz 的规模有限，不证明不存在其他差异。
  - 前几轮差分集合在最终代码上复跑，fix8 均为 0，样本数与 R1-fix7 记录相同：第七轮组合生成 `.ts`/`.js`/`.mts` 1049170、1048450、1049170 个，第七轮随机 189406、75224、94692 个；
    第六轮反例 2062 个、边缘写法 89 个、组合生成 385192、374272、385192 个、随机 250531、116018 个；第五轮反例 158 个、边缘写法 184 个、组合生成 79778、74688、79778 个、随机 40006、23314、80042 个；
    第四轮反例 41 个、组合生成 18648、18032、18648 个、随机 85445、41000 个；fix3 组合生成 `.ts`/`.js` 各 6746 个；类型实参 56 个。
    类 `static {}` 块 15 个写法（`vm.Script`）：fix8、`3f2616e2`、`966834cb`、`d7ac864d` 为 0，`f2a18fff`、`898620b3` 为 6，`bea0a7ba` 为 7。
    在 `2ba41782` 全仓 747 个文件上随机行尾注入探针（种子 999，每文件 30 次），取语法错误数不变的 17364 个：fix8 为 0，`3f2616e2` 也为 0。
  - 开发中发现并撤回 1 次自身回退：`export default` 的 `await` 语境曾越过类声明的 `}`，使第六轮随机集合出现 868 个、第四轮随机集合出现 1 个不一致。修复后上述集合全部为 0。
  - 以上全部样本上 fix8 不一致为 0，因此在这些样本内，相对 `3f2616e2`、`966834cb`、`d7ac864d`、`f2a18fff`、`898620b3`、`bea0a7ba` 没有样本由一致变为不一致。该结论不覆盖样本之外的程序。
- 全仓对照：绑定代码提交 `2ba41782c3ec4f3d7a49e2936ae4610b68787709`，用 `git archive` 导出。
  `src/`、`scripts/`、`release/` 共 747 个文件，共 141891 个字面量，与 TypeScript 逐字面量一致，不一致 0。口径同 R1-fix3。
  同一方法下 `3f2616e2` 为 141254 个、不一致 0，与 R1-fix7 记录一致。增加的 637 个字面量全部来自本轮改动的 3 个文件：`module_graph.mjs` +243、`test_module_graph.mjs` +340、`test_verify_integration.mjs` +54。
- 扫描耗时：全仓 `scanModuleDependencies` 中位数约 1.62～1.70 秒，同一时段 `3f2616e2` 约 1.26～1.42 秒。
- 限制：词法器仍是 TypeScript 解析器的简化模型。单测只把它固定在已复审的反例和上述差分样本上，不保证覆盖所有程序。JSX 与 Annex B HTML 注释的限制同前。
  有语法错误的写法不在对照范围内。`case (x): y => z` 在 TypeScript 中报语法错误，在 V8 中合法，词法器按 V8 读取。
  R1-fix6 记录的已知残留（同一行 `x as Foo < (1 / …)`，TypeScript 报语法错误）未改变。
  顶层 `await` 只在出现 `import`、`export` 或 `import.meta` 的文件中是关键字。脚本读法在未闭合的字符串或括号中结束时，改用模块读法判断是否为模块。
  差分对照按起始位置去重：TypeScript 重新解析顶层 `await` 时可能把末尾语句列出两次。

fix8 顺序验证（开发机 Linux，Node 20.17.0，`TMPDIR=/data/workspace/.f8tmp`，依赖链接 9 处含 `src/shell/office-lite/node_modules`，命令逐个顺序执行）：

| 命令 | 退出码 | 结果 |
|---|---|---|
| `npm run docs:check` | 0 | 434 文件、100 任务书 |
| `npm run verify:tools` | 0 | 4 条命令 PASS：check_docs 29/29；module_graph 11 组（含第八轮反例）；verify_integration 13 组（含真实入口第八轮反例）；verify_project 2 组 |
| `npm run build` | 0 | 8 项 design-guards 通过，7 模块编译/静态通过 |
| `node src/shell/scripts/check-product-js.js` | 0 | 63 个 product JS 文件语法检查通过 |
| `npm run test:local` | 0 | 套件/用例：gateway 24/364、workspace 43/730（2 跳过）、state 37/713、core 43/996、runner 13/299、git-adapter 6/106、shell 105/2306（12 项按日常集合移出）；全部通过，各模块用例数与 fix7 相同，本次未出现 D-02 |
| `npm run verify:release` | 0 | 439 项：423 通过、0 失败、16 跳过（均为 `NOT_PERFORMED`：历史候选包 2、Windows PowerShell 5.1 3、历史归档回放 11） |
| `git diff --check 0dea4bbc…..HEAD` | 0 | 无输出 |
| 变更文件编码 | 0 | `0dea4bbc…..HEAD` 新增或修改的 27 个文件均为 UTF-8、无 BOM、LF，末尾有换行 |

- 上表在代码 `2ba41782` 加文档草稿的工作树上测得，草稿与文档提交只差本表。文档提交后在该提交上按同一顺序复跑全部 8 项，结果见交付报告。
- 提交：代码与测试 `2ba41782c3ec4f3d7a49e2936ae4610b68787709`。本台账、STATUS、任务索引为其后的文档提交，SHA 见交付报告。`scripts/README.md` 的词法说明是概述，本轮无需修改。
- 与 fix7 相比只改 `scripts/` 与文档。产品源码与产品测试未改。
- `NOT_PERFORMED`：第九轮 Antigravity · Gemini 4 Hydrogen（`xhigh`）独立复审（其后已执行，结论见 R1-fix9）、Win10/Win7 实机、Electron 22 真实启动、正式门 A/B。GitHub 托管 CI 未实际运行，本分支未推送。

### R1-fix9 第九轮独立复审修复（路线 A：TypeScript AST）

第九轮 Antigravity · Gemini 4 Hydrogen（`xhigh`）只读复审了 `b8594b39…`（代码 `2ba41782…`），结论 `FAIL`（P0=0、P1=0、P2=7）。
复审确认第八轮 P2-1～P2-3 所列场景为 `CLOSED`。7 项新 P2 均属 S1（手写词法器），其中 P2-1～P2-3 是 fix8 相对 `3f2616e2` 的回退。
复审另记 STATUS 顶部日期未更新（非阻断），本轮已改为 2026-11-30 UTC。

架构决策（负责人选定路线 A）：删除手写词法器，直接读取各模块已锁定的 TypeScript（`~5.3.3`，锁文件为 5.3.3）的 AST。
依据：第二轮至第九轮的 S1 发现都是手写状态机与编译器读法不一致。改用编译器后不再有第二套读法，这一类差异没有产生来源。
TypeScript 只在开发机与 CI 使用。未新增依赖，未改任何 `package.json` 与锁文件，不进入产品包，不影响 Win7 Runtime Profile。

- 实现：`scripts/lib/module_graph.mjs` 删除 `tokenize` 与全部词法状态机，改为 `createSourceFile` 加 `forEachChild`（显式栈，长拼接不耗尽调用栈）。
  其余公开导出与返回结构不变；`tokenize` 不再导出，仓库内除单测外没有使用方。
- 解析器查找：被扫描仓库与本仓库的 `node_modules`、`src/runner/node_modules`、其余模块的 `node_modules`，最后是 Node 默认解析。
  全部缺失时抛 `MODULE_GRAPH_TYPESCRIPT_MISSING`，`verify_integration.mjs` 记为守卫失败，构建不执行。损坏的副本直接报错。
- `unreadable-source`（任务书之外的一条附加规则）：文件有 TypeScript 语法错误，或 JavaScript 中有被编译器读作比较的 `a <!--b` 时，守卫失败。
  它抓住现有检查抓不住的失败：Node 能执行、TypeScript 报错或读法不同的 JavaScript。
  两个实例是 `(async <b, c> (/'/)); require(…)`，以及 `a <!-- /*` 换行 `require(…)` 换行 `<!-- */ b`。前者恢复时丢失字面量，后者把引用读成注释且没有语法错误。
  八进制转义与数字在 sloppy 模式合法且不改变其他记号，不触发该规则。当前 747 个文件触发 0 次。
  前几轮记录的“HTML 注释只会多报、不会漏报”不成立，由本规则取代。
- `.mjs`/`.mts` 固定按模块解析，没有 `import`/`export` 时顶层 `await` 也是关键字；`b8594b39` 在这种文件中按脚本读取。`.tsx` 按 TSX 解析。
- CI：docs job 的 `setup-node` 增加 npm 缓存（键为 `src/runner/package-lock.json`）。`verify:tools` 之前增加 `npm ci --prefix src/runner --no-audit --no-fund --ignore-scripts`。
  `permissions: contents: read` 不变。`scripts/test_verify_project.mjs` 断言该 job 的全部 `run` 步骤、缓存键、无条件执行、只安装 `src/runner` 且不运行生命周期脚本。

第九轮 7 项 P2 的红绿对照（真实 `verify_integration.mjs --quick --module runner`，临时夹具仓库，守卫文件取自对应提交，两个提交用同一 Node 20.17.0；反例文件为 `.ts`）：

| 编号与反例 | `b8594b39` | `a91e4a8e` |
|---|---|---|
| P2-1 三元中的 `await` 被猜作箭头参数（复审的多行原文） | 退出 0 并执行构建（漏报） | 构建前退出 1 |
| P2-1 同一语句写成单行 | 构建前退出 1 | 构建前退出 1 |
| P2-2 外层三元 `:` 误作返回类型：引用 / 正则 | 漏报 / 误报 | 拦截 / 放行 |
| P2-3 无分号 `import` 后接赋值：引用 / 正则 | 漏报 / 误报 | 拦截 / 放行 |
| P2-4 映射类型返回类型：引用 | 漏报 | 拦截 |
| P2-5 `case` 冒号后 `async` 语境泄漏：引用 | 漏报 | 拦截 |
| P2-5 反向（`async function g`）：引用 / 正则 | 漏报 / 误报 | 拦截 / 放行 |
| P2-6 `)` 与 `=>` 之间有注释：引用 / 正则 | 漏报 / 误报 | 拦截 / 放行 |
| P2-6 `)` 与 `=>` 之间有 70 个空格：引用 | 漏报 | 拦截 |
| P2-7 `(b in c)`、`(void 0)`、`void 0`、`(x as B)`：引用 / 正则，各 4 个 | 漏报 4 / 误报 4 | 拦截 4 / 放行 4 |
| 合计 | 拦截 1/13，放行 0/8 | 拦截 13/13，放行 8/8 |

- P2-1 的触发条件是 `}` 与 `require` 不在同一行。任务书转录的单行写法在 `b8594b39` 上已能拦截，不构成红例，表中如实列出；单测与真实入口测试使用复审的多行原文。
- 单测：`scripts/test_module_graph.mjs` 含 269 个第一轮至第九轮代表性反例，按 `.ts`、`.js` 展开为 417 次检查，期望值写死，不由编译器现算。`b8594b39` 的词法器在其中 33 次失败，全部属第九轮。
  另检查 20 种说明符的 `module`/`path` 判定、`String.raw` 原文、行号、`unreadable-source`、`.mjs`/`.mts`/`.tsx`，以及 TypeScript 缺失与损坏两种失败。
- 真实入口：`scripts/test_verify_integration.mjs` 保留 15 个拦截、6 个放行、2 个 `.cts`/`.mts` 产品源码和 1 个 TypeScript 缺失场景，覆盖注释、`import()`、`export … from`、`require`、`.js`、正则，以及第九轮 P2-1～P2-7。
- 旧集合复核（一次性，不入库）：把 `b8594b39` 的两份完整测试对接新内核，除 `tokenize` 内部断言外全部通过。
  单测部分含第二轮至第八轮全部反例和 3000 个确定性随机片段；真实入口部分含全部 200 余次子进程用例，只补 TypeScript 链接。未运行 `gram2.mjs` 或任何并发 Fuzz。
- 全仓对照：绑定代码提交 `a91e4a8ee72052b8ce8046f66ec01202ad098cfb` 的工作树，`src/`、`scripts/`、`release/` 共 747 个文件、140302 个字面量。
  新内核与 `b8594b39` 词法器在值、行号、种类与原文上逐项一致，不一致 0；TypeScript 语法错误 0；`scanModuleDependencies` 违规 0、陈旧基线 0。
  字面量总数比 `b8594b39` 的 141891 少 1589，来自词法器与冗余测试的删除。

维护与运行成本（同一开发机，`b8594b39` 与 `a91e4a8e` 先后实测，单次样本；扫描为 5 次中位数）：

| 项目 | `b8594b39` | `a91e4a8e` |
|---|---|---|
| `scripts/lib/module_graph.mjs` | 1400 行 | 273 行 |
| `scripts/test_module_graph.mjs` | 759 行 | 366 行 |
| `scripts/test_verify_integration.mjs` | 497 行 | 298 行 |
| `npm run verify:tools` 总耗时 | 186.7 秒 | 21.9 秒 |
| 其中 `test_check_docs.mjs` | 3.1 秒 | 2.7 秒 |
| 其中 `test_module_graph.mjs` | 6.0 秒 | 3.8 秒 |
| 其中 `test_verify_integration.mjs` | 171.7 秒 | 14.4 秒 |
| 其中 `test_verify_project.mjs` | 0.3 秒 | 0.2 秒 |
| 全仓 `scanModuleDependencies`（独立进程，两个提交交替运行） | 5.25 秒 | 4.17 秒（含加载 TypeScript） |

- 遗留边界：第八轮与第九轮记录的词法器边界（简化模型、试读回退上限、JSX、HTML 注释、`x as Foo < (1 / …)`、脚本与模块读法切换）随手写词法器全部删除。语法错误不再静默读取，改为 `unreadable-source`。
- 仍有的限制：运行期拼接的路径不可见。“读法一致”只指与 TypeScript 5.3.3 一致；引擎与编译器都接受但读法不同的 JavaScript，除 `<!--` 外没有其他已知实例，该结论不覆盖未检查的程序。
- `verify:tools` 不再是零安装：需要 `src/runner` 依赖。CI 由 docs job 的新增步骤满足，`test` 与 `test-windows` job 原本就安装 `src/runner`。
- 提交：代码、测试与 CI 为 `a91e4a8ee72052b8ce8046f66ec01202ad098cfb`。本台账、STATUS、任务索引与 `scripts/README.md` 为其后的文档提交，SHA 见交付报告。
- 与 fix8 相比只改 `scripts/`、`.github/workflows/ci.yml` 与文档。`git diff --name-only 22ee15c..HEAD -- src/` 为空。

fix9 顺序验证（开发机 Linux，Node 20.17.0，绑定提交 `4304bbc64a648f7989bcfc49a3115df3292cf14b`，`TMPDIR=/data/workspace/.r9fix`，依赖链接 9 处，命令逐个顺序执行）：

| 命令 | 退出码 | 结果 |
|---|---|---|
| `npm run docs:check` | 0 | 434 文件、100 任务书 |
| `npm run verify:tools` | 0 | 4 条命令 PASS，23.8 秒 |
| `npm run build` | 0 | 8 项 design-guards 通过，7 模块编译/静态通过 |
| `node src/shell/scripts/check-product-js.js` | 0 | 63 个 product JS 文件语法检查通过 |
| `npm run test:local` | 0 | 套件/用例：gateway 24/364、workspace 43/730（2 跳过）、state 37/713、core 43/996、runner 13/299、git-adapter 6/106、shell 105/2306（12 项按日常集合移出）；失败 0 |
| `npm run verify:release` | 0 | 439 项：423 通过、0 失败、16 跳过（均为已分类的 `NOT_PERFORMED`） |
| `git diff --check 0dea4bbc…..HEAD` | 0 | 无输出 |
| 变更文件编码 | 0 | 27 个文件均为 UTF-8、无 BOM、LF，末尾有换行 |

- 收尾提交自 `4304bbc6…` 派生，只改 STATUS、任务索引与本台账。代码 `a91e4a8e…` 未变，`git diff 4304bbc6..HEAD -- . ':!docs/'` 为空。
  按 `AGENTS.md` §6，收尾提交只执行 `npm run docs:check`、`git diff --check` 与编码检查。构建、回归、`verify:tools`、`verify:release` 与 product JS 检查继承上表，标为继承证据，不在收尾提交上直接执行。
- `NOT_PERFORMED`：第十轮外部独立复审（按负责人决定取消）、Win10/Win7 实机、Electron 22 真实启动、正式门 A/B。GitHub 托管 CI 未实际运行，含新增的 `npm ci` 步骤；本分支未推送。

## 4. 待决策提案与疑似缺陷

### P-01 统一 Office 输出路径保留前缀（对应 G-02）

- 现状：各模块按路径段（不区分大小写）拒绝 `.a9-<x>-` 前缀。全集取 archive 的 7 项：`archive`、`batch`、`transfer`、`tpl`、`rep`、`mail`、`skl`。
  规则正文在基线 `0dea4bbc` 与当前分支之间未变（B2 未纳入路径规则），只因删除重复代码而行号上移。

| 模块 | 当前拒绝的 `.a9-` 前缀 | 基线行 | 当前行 | 统一为全集时新增拒绝 |
|---|---|---|---|---|
| archive（输出路径段） | 全部 7 项 | `a9-office-archive.ts:168` | `:125` | 无 |
| mail（目标目录段） | `archive`、`batch`、`transfer`、`tpl`、`rep`、`mail`（已拒绝 `.a9-mail-`，返回 `MAIL_PATH_INVALID`） | `a9-office-mail.ts:129` | `:91` | `.a9-skl-` |
| report（路径段） | `archive`、`batch`、`transfer`、`tpl`、`rep` | `a9-office-report.ts:119` | `:81` | `.a9-mail-`、`.a9-skl-` |
| template（路径段） | `archive`、`batch`、`transfer`、`tpl` | `a9-office-template.ts:127` | `:89` | `.a9-rep-`、`.a9-mail-`、`.a9-skl-` |
| batch（输出路径段） | 无 `.a9-` 前缀规则；只拒绝 `.git`、`.agent_recovery`、`~$` 和非标准隔离区段 | `a9-office-batch.ts:72`–`76` | `:49`–`53` | 全部 7 项（含自身临时前缀 `.a9-batch-`） |
| skills | 不接受调用方路径；目标固定为 `.agents/skills/<name>/SKILL.md` | `a9-office-skills.ts:77` | `:80` | 不受影响 |

- 现状比较：保持现状时，各模块各自维护前缀，新增模块易漏项。统一为全集时，按上表各自新增拒绝，属于模型可见的行为变更。
  transfer 不在六个宿主内，其路径规则只拒绝 `.git`、`.agent_recovery`（`a9-office-transfer.ts:83`），统一时是否纳入另行裁定。
- 建议：以 archive 的 7 项全集为准，抽取到 `a9-office-kernel.ts`，各模块显式调用。需负责人确认这是可接受的拒绝范围扩大。
- 输入输出共用（2026-12-01 补充，开发机，`91bd84ed…`）：mail、report、template 的路径规则由输入与输出共用，archive 的前缀规则只用于输出，batch 由 `output` 参数区分。

| 模块 | 规则 | 输入调用 | 输出调用 |
|---|---|---|---|
| archive | `a9-office-archive.ts:110-125` | `:364`、`:505`，不启用前缀规则 | `:341` |
| mail | `a9-office-mail.ts:79-91` | `:320`，Mock 来源文件 | `:657`，目标目录 |
| report | `a9-office-report.ts:70-81` | `:587` 模板、`:657` 图片 | `:549` |
| template | `a9-office-template.ts:77-89` | `:582`、`:615`、`:651`、`:1128`、`:1156` | `:494`、`:522`、`:556` |
| batch | `a9-office-batch.ts:50-54` | `:117`，`output` 为假时不查排除项 | `:117`，`output` 为真 |

- 影响：若在共用函数中直接换成 7 项全集，mail、report、template 会拒绝读取已有的 `.a9-*` 输入文件。
- 负责人裁定（2026-12-01，选项甲）：只收紧输出路径，输入路径与 transfer 不变。不单独开批，触发条件见 §10.4。

### P-02 凭据脱敏口径统一（对应 G-06）

- 现状比较：保持现状时，各边界独立维护脱敏模式。统一时，需要定义共享模式表和各边界的输入形态。
- 建议：先产出一张逐边界对照表（模式、输入类型、截断、测试），再决定是否建立 state 或 core 拥有的共享模式表。本轮不改实现。
- 结果（2026-12-01，选项甲 B）：[17 边界对照表](CREDENTIAL_REDACTION_BOUNDARY_MATRIX.md)已完成。替换、拒绝、过滤三种动作不同，不建立统一实现。
- 已登记 3 类缺口：Gateway `#11` 驼峰字段名漏匹配且命中首个模式即返回；State `#14` 区分大小写；Runtime `#1` 缺 UTF-16LE 的 base64。前两类没有产品输出通道，第三类的真实泄漏路径为 `UNKNOWN`。
- 另登记 10 项附加观察与 2 处未编号的同类实现。其中 O-01（原始日志残缺密钥）、O-03、O-04 仅直接路径，O-02（内存预览）产品可达。均为既有行为，本轮不修改，待负责人逐点裁决。

### D-01 疑似缺陷：Office 输出可落入其他模块的内部临时前缀

- 现象：template 路径可使用 `.a9-rep-x/`、`.a9-mail-x/`、`.a9-skl-x/` 段；report 可使用 `.a9-mail-x/`、`.a9-skl-x/` 段；mail 可使用 `.a9-skl-x/` 段。
  batch 输出可使用任一 `.a9-<x>-` 段，包括自身的 `.a9-batch-`。逐模块前缀集合见 P-01 表。
- 影响：这些目录名与其他 Office 模块的临时文件前缀相同，可能被后续清理或扫描逻辑误认。R1 记为 `UNKNOWN`，未构造端到端反例。
- 实测（2026-12-01，开发机，`51bb77ef…`，`src/workspace` 与 `91bd84ed…` 无差异）：
  1. batch 计划接受 `.a9-mail-x/a.txt` 与 `.a9-batch-x.txt`。
  2. archive 计划以 `excluded_temp` 排除 `.a9-mail-x` 整个目录与 `.a9-rep-报告.docx`（规则在 `a9-office-archive.ts:104`）。后果是归档漏文件，漏项列入 `excluded`。
  3. 文件仍在磁盘。全仓检索未发现按该前缀删除或清扫文件的代码，D-01 不造成文件删除。
  4. archive 输出拒绝 `.a9-skl-x/out.zip`，返回 `ARCHIVE_PATH_INVALID`。
- 处置：不在本轮修改；随 P-01 按输出路径收紧。

### D-02 既有不稳定用例：TrustedShell 截断预览

- 现象：`src/runner/tests/trusted-shell-runner-contract.test.ts` 的 “writes bounded raw logs and preserves exit code despite preview truncation” 在并发负载下返回只有首行的预览，且不含 `[Output truncated` 标记。
- 证据：B2 日常回归中失败 1 次；无负载隔离复跑 5/5 通过；runner 源码在本分支未改。
  fix4 顺序验证中 `test:local` 再次失败 1 次；runner 单独复跑 5 次中 4 次通过、1 次同现象失败（开发机负载均值约 1.5～2.3）。隔离复跑也会失败，故不稳定性不限于并发负载。
- 处置（R1）：不在本轮修改。建议另立任务检查预览截断与流结束的时序，不放宽断言。
- 根因（R2，见 §7.4）：`executeDirect` 按接收块取舍，累计超过 `maxOutputBytes * 4` 时整块丢弃；截断标记只看保留下来的文本。
- 可达性（2026-12-01，`91bd84ed…`）：
  1. 打包产品不经过该路径。打包配置强制 `requireRunnerHelper`（`main.js:1157`），helper 固定协议 3（`a9-agent-runtime.js:1581`），非 Win32 时在 `trusted-shell-runner.ts:324` fail-closed。
  2. 打包产品走 `executeStreamingHelper`，按剩余字节保留前缀，不调用 `truncateOutput`。
  3. `run_command` 不传 `maxOutputBytes`，直接路径使用默认 65536。受影响的是未打包的开发运行与日常测试门。
- 处置（2026-12-01，选项甲 A-2）：已在 `51bb77ef…` 修复，状态 `DONE`。行为、验证与残留见 §10.2。

### G-10 关闭说明：新版本完整性清单

- 负责人裁定（2026-12-01，选项甲）：不做，关闭。沿用“历史冻结、新版本渲染”的现有做法。
- 订正一：历史清单 `REQUIRED_FILES` 是必含项，逐项检查存在（如 `a9-package-integrity-w42.cjs:280`）。新增 product 文件不违反清单；改名或删除必含文件才会违反。
- 订正二：实际为 21 份 `a9-package-integrity*.cjs`，另有 1 份 `a9-batch2-package-integrity.cjs`。R1 写作“约 20 份”。
- 反证：C1 拆出的 6 个 product 文件在 `release/win7-product-v3` 与 `scripts/release` 中的引用为 0。
- 新版本策略已存在：Alpha.4～Alpha.10 从 batch2 模板渲染（`build-a9-product-v3.mjs:1105-1132`），Alpha.11 直接使用 batch2 脚本（`:51`）。
  batch2 只列 8 个必含 product 文件（`a9-batch2-package-integrity.cjs:49-50`），再按 manifest 双向核对全部文件的数量、大小与 SHA-256（`:100-121`）。
- 保留约束：不改名、不删除历史清单中的必含文件；历史候选合同不改写。

## 5. 验证限制

- 证据层级只有开发机。Win10、Win7 实机均为 `NOT_PERFORMED`。
- 日常集合按 `scripts/README.md` 移出两项慢检查，并在 Linux 区分大小写文件系统上移出 1 项，运行时打印 `NOT_PERFORMED`。
- 第一轮独立复审 `FAIL` 的 5 项已在 fix1 修复。第二轮独立复审 `FAIL` 的 4 项已在 fix2 修复。
  第三轮 Antigravity · Gemini 4 Hydrogen（`xhigh`）独立复审 `FAIL` 的 3 项 P2 已在 fix3 修复。
  第四轮 Antigravity · Gemini 4 Hydrogen（`xhigh`）独立复审 `FAIL` 的 5 项 P2 已在 fix4 修复。
  第五轮 Antigravity · Gemini 4 Hydrogen（`xhigh`）独立复审 `FAIL` 的 4 项 P2 与类静态块差异已在 fix5 修复。
  第六轮 Antigravity · Gemini 4 Hydrogen（`xhigh`）独立复审 `FAIL` 的 3 项 P2 已在 fix6 修复。
  第七轮 Antigravity · Gemini 4 Hydrogen（`xhigh`）独立复审 `FAIL` 的 1 项 P2 与 1 项边缘残留已在 fix7 修复。
  第八轮 Antigravity · Gemini 4 Hydrogen（`xhigh`）独立复审 `FAIL` 的 3 项 P2 已在 fix8 修复。
  第九轮 Antigravity · Gemini 4 Hydrogen（`xhigh`）独立复审 `FAIL` 的 7 项 P2 已在 fix9 修复。
  第十轮外部独立复审按负责人决定取消，记为 `NOT_PERFORMED`；由单独的 Claude 按 `/goal` 完成开发机自验。fix9 因此没有独立复审结论。

## 6. 收尾状态

R1 在 B4 与 fix9 处正式停批收口，未启动 B5。2026-11-30 UTC 按 `/goal` §Ⅷ 停止条件逐项复核剩余候选，没有一项同时满足“边界内、低风险、可独立验证、收益覆盖成本”。

| 候选 | 复核结论（开发机，绑定 `4304bbc6…`） |
|---|---|
| G-02（P-01、D-01） | 会拒绝当前允许的路径，属于模型可见的行为变更，待负责人决策 |
| G-06（P-02） | 属于安全语义，待负责人决策 |
| G-07、G-08 | 各实现语义不同，G-07 合并会改变已持久化哈希；保留 |
| G-09 | 需把产品代码移入 state 并新增跨包导出。5 条基线边中，gateway 测试那条使用 `createA9AgentRuntime`，下沉纯函数不能消除它；守卫已阻止新增边，不启动 |
| G-10 | 历史候选合同冻结，新版本清单的生成方式待负责人决策 |
| G-11 | 共享区域，与 Phase C C1 拆分重叠，需所有者协调 |
| G-12 | `build-a9-product-v3.mjs` 属发布路径，需发布合同复核 |
| G-13 | core 内 4 份 3 行的 `sha256`，已确认函数体一致；合并只减少约 9 行，收益不足 |
| G-14 | 已确认 `SAFE_TAG_RE`、`EMPTY_SHA256` 在文件内只有定义、没有使用；删除 2 行会改动产品源码并要求重跑回归，收益不足 |

| 类别 | 事项 |
|---|---|
| 已完成（开发机） | B1 台账与范围登记；B2 Office 宿主内核（G-01）；B3 模块依赖守卫（G-03）；B4 组合根共享规则（G-04、G-05）；fix1～fix9 复审修复；`4304bbc6…` 上 8 项顺序验证 |
| 待验证 | 第十轮外部独立复审按负责人决定取消，为 `NOT_PERFORMED`；Win10/Win7 实机、Electron 22 真实启动、正式门 A/B 与 GitHub 托管 CI 为 `NOT_PERFORMED`；D-02 不稳定用例的时序根因 `UNKNOWN` |
| 待决策 | P-01 Office 输出路径保留前缀统一（含 D-01）；P-02 凭据脱敏口径统一；G-10 新版本完整性清单生成方式；是否合并 `main` 与推送 |
| 后续建议 | G-09 将 `a9-history` 与持久化上下文纯函数下沉到 state，删除反向测试基线；G-14 删除 template 宿主中未使用的两个常量；G-12 让打包工具复用 `module_graph.mjs`（需 `verify:release`） |

继续工作的上下文：R1 四批在 `gov/arch-governance-r1`（`db530d72…`）。第一轮复审修复在 `gov/arch-governance-r1-fix1`（`ce7f8a90…`）。
第二轮复审修复在 `gov/arch-governance-r1-fix2`（`bea0a7ba…`）。第三轮复审修复在 `gov/arch-governance-r1-fix3`（`898620b3…`）。
第四轮复审修复在 `gov/arch-governance-r1-fix4`（`f2a18fff…`）。第五轮复审修复在 `gov/arch-governance-r1-fix5`（`d7ac864d…`）。
第六轮复审修复在 `gov/arch-governance-r1-fix6`（`966834cb…`）。第七轮复审修复在 `gov/arch-governance-r1-fix7`（`3f2616e2…`）。
第八轮复审修复在 `gov/arch-governance-r1-fix8`（`b8594b39…`）。第九轮复审修复在 `gov/arch-governance-r1-fix9`，该分支位于本台账最后一次提交。
B3 守卫的反向依赖基线位于 `scripts/lib/module_graph.mjs`，按边登记。G-09 每完成一个下沉，就删除对应的边。

## 7. R2 治理批次

基线为 `4b38cfc103f366ca5b1da08d1ace9df2dab84e16`（`main`）。执行分支为 `gov/arch-governance-r2`。
范围与停止条件见[任务索引](../tasks/README.md#当前工作与待批准任务)。本节更新 R2 的处置，§1–§6 保留 R1 的原始记录。

### 7.1 任务与决策

| ID | 已核实证据 | 影响与收益 | 风险与验收 | 状态 |
|---|---|---|---|---|
| G-09 | 基线 4 个 State 测试和 1 个 Gateway 测试引用 Shell 组合根。守卫保留了这 5 条反向边 | 将组合层测试放到 Shell。Gateway 与 State 可在自身入口运行，守卫无需历史例外 | 低。保留全部用例及断言。验证迁移后的测试发现、构建闭包、三模块日常回归与守卫反例 | `DONE` |
| G-15 | `src/state/src/a9-persistence.ts` 的 `parseConversationInbox` 重复定义了 `isIsoTimestamp` 已有的匹配和可解析性规则 | Inbox 与 Reminder 共用 State 内部校验函数。调整接受规则只改一处 | 低。保留空值、错误回退与偏移量原值。验证现有数据库元数据的读写行为和 Reminder 回归 | `DONE` |
| D-02 | 基线 Runner 日常回归 300 项中失败 1 项。同一用例单跑 6 次失败 1 次。开发机用两段输出定向复现 | 直接启动路径先记原始日志，再按累计字节决定是否保存整块预览。当大块越过 `maxOutputBytes * 4` 时，预览内容只剩首行。总截断标志为真，预览标记缺失，原始日志仍含最后一行 | 修改会改变可见的预览内容或提示。按现有行为边界提交待决策记录 | `BLOCKED_DECISION` |
| G-12 | 当前打包工具的模块清单仍与 `module_graph.mjs` 分列 | 后续可集中维护构建图。需先复核清单顺序、打包复制名单与历史完整性合同 | 中。改动进入打包路径，需独立评估与发布工具验证 | `DEFERRED` |

四组调研在 Claude 的用量限制处中断。执行代理读取其工具记录，并按源码核实 G-15。
Core/Gateway 的协议上限、Renderer 的图片预览上限、Shell 的输入和恢复校验均需单独对照契约与调用方，暂未建立合并依据。

### 7.2 第一批 · 组合层测试迁移（G-09）

保留现状会继续依赖 5 条守卫例外。下沉产品函数需要新增跨包接口，而且无法移除 J5 对完整运行时的依赖。
本批将 4 个持久化组合测试和 J5 迁入 `src/shell/tests/product`。四个测试通过 State 已编译的公共入口加载持久化管理器。
Gateway 保留 J1～J4。J5 复用现有崩溃子进程，保留真实 SQLite、撤销和重启后无重放断言。
回环模型夹具分别随测试包放置，使两包的测试各自可执行。Provider smoke 的缺凭据提示指向迁移后的测试。

反向基线从 5 条减至 0 条。原 AST 反例仍运行，自检要求基线为空。改动限开发机测试与守卫。
本地回退可撤销本批提交。

开发机证据绑定提交 `9145a24114777d94c234df49fbb1c19d80d44fa0`，Node 20.17.0。

| 检查 | 结果 |
|---|---|
| 受影响模块的构建、静态门及日常集合 | `PASS`。Gateway 24 套/363 项，State 33 套/690 项，Shell 111 套/2337 项，Shell 按日常规则跳过 12 项 |
| 五套迁移测试定向运行 | `PASS`，24 项全部通过。基线三个模块分别通过 364、713、2313 项，此次分别迁出 1、23 项并在 Shell 执行 24 项 |
| `npm run verify:tools` | `PASS`。反向基线为空。SQLite 不可用的 Gateway 反例在修正前失败、修正后通过。State 和 Shell 的原生前置失败反例继续通过 |
| Provider smoke 缺凭据分支 | `PASS`，生成指向 Gateway 和 Shell 测试的本地提示。真实 Provider 为 `NOT_PERFORMED` |

独立 Codex 审核对工作树快照 `dcae75b7e31b7a834d7c3c8dac8de6944e759b0e` 核对了移动前后的全部断言。
审核发现 Gateway 单独验证仍预检 SQLite，且文件头证据说明已过时。两项均已修正并复验。
J5 最后一次打开的 SQLite 连接缺少显式关闭，这一夹具风险在基线已存在。Windows 开发机复验为 `NOT_PERFORMED`。

### 7.3 第二批 · State 收件箱时间戳规则（G-15）

使用 State 内部既有的 `isIsoTimestamp`。元数据字段、时间戳原值与错误回退继续沿用现有合同。
验证包含有时区偏移量的有效时间戳，以及符合格式但无法解析的旧记录。未增加跨包依赖或公共接口。
本地回退可撤销本批提交。

开发机证据绑定提交 `461f124d131d933416f8e0b693225f3a8255dedc`，Node 20.17.0。
新增两个用例后，收件箱定向套件在改动前后均为 `PASS`，各 14 项。
State 构建、静态门及日常集合为 `PASS`，33 套/692 项，包含 Reminder 持久化。
Shell 收件箱和提醒运行时套件加载本次 State 编译产物，2 套/39 项为 `PASS`。
独立 Codex 审核核对了新旧判据和用例，未发现需要修正的问题。

### 7.4 D-02 待决策事项

开发机 Node 20.17.0 使用基线 Runner 直接启动真实子进程。子进程先写 `line 0`，再一次写出其余 399 行。
配置为 512 字节、20 行。进程退出码为 0。Runner 统计 3490 字节，标记 `truncated: true`。
预览只含首行，缺少截断说明。原始日志含第 400 行。
因果位置为 `src/runner/src/trusted-shell-runner.ts` 的 `executeDirect` 数据回调与 `truncateOutput`。
数据回调按接收块边界取舍，截断说明只检查保留下来的文本，所以同一输出存在不同预览。

保留现状的代价是预览受流分块影响，回归偶发失败。可选修复是按剩余字节保留接收块的前缀，并统一由预览截断流程给出提示。
修复提案覆盖单块、分块、stdout/stderr、UTF-8 边界、原始日志、退出码和取消回收。需单独确认可见输出变更及验证范围。
后续：负责人已批准修复，实施与验证见 §10.2。


### 7.5 停批与待办

本轮已完成 G-09、G-15 两个本地批次。文档检查覆盖范围记录、状态入口与本节。
剩余项中，D-02 需要裁决可见输出行为。G-12 要先核对打包与完整性合同。
G-14 仅移除两个未使用常量，收益不足以单独成批。其余调研线索缺少语义等价证据。

Win10、Win7 实机、Electron 22 真实启动、正式门 A/B 与托管 CI 为 `NOT_PERFORMED`。本轮交付留在本地 R2 分支。

## 8. R3 治理批次

基线为 `c0cf4652bb8e8f56a1f2dbc93f9781c11ed6a194`。独立工作树分支为 `gov/arch-governance-r3`。
R2 的直接结果留在 §7。Workspace 拥有内容差异格式化，Review staging 另拥有编码识别、审阅哈希和审批绑定。
当前打包工具在开发机运行，使用独立编译目录组装产品。历史候选的输入锁和完整性规则继续由冻结合同定义。

| ID | 证据与影响 | 收益与风险 | 验收与依赖 | 状态 |
|---|---|---|---|---|
| G-16 | `src/workspace/src/diff.ts` 与 `review-staging.ts` 重复计算文本差异区间、3 行上下文和 UTF-8 预览截断。前者供文件计划和 checkpoint 使用，后者供 Review 暂存使用 | 一处维护文本渲染规则。保留各调用方的编码、二进制回退、提示和哈希。风险集中在输出字节与 Review 绑定 | 用两条真实预览路径核对字节边界、字段及摘要。跑 Workspace 日常回归和 Shell 定向消费检查 | `DONE` |
| G-12 | `scripts/release/build-a9-product-v3.mjs` 另维护 7 个模块的编译名单和 6 个模块的复制名单。开发工具使用 `scripts/lib/module_graph.mjs` 的模块名清单 | 统一模块成员来源。排序和目录装配仍由打包工具拥有。风险集中在包闭包、构建诊断和历史合同 | 核对精确成员、原构建次序、复制路径、完整性与确定性。使用现有发布夹具和工具检查 | `DONE` |
| G-17 | R2 已移除全部 5 条反向依赖。现在扫描器仍含空基线、边归一化与过期例外诊断。默认 CI 另测基线是否为空 | 删除例外路径，把现行依赖规则直接交给构建守卫执行。保留源路径与行号诊断 | 复用原 AST 反例。验证原获豁免位置在真实构建入口仍会被拦截，Shell 内部合法引用仍通过 | `DONE` |

D-02 的用户可见行为仍待决策。只读工具的前缀截断与差异预览的头尾保留规则不同，分别维护。

### 8.1 文本差异渲染（G-16）

原有两条路径各自实现同一文本区间和截断规则。合并完整预览流程则会耦合两种编码判定与 Review 摘要。
本批复用 `src/workspace/src/diff.ts` 的渲染逻辑，入口只接收已解码文本、字节上限与各调用方的提示。
文件计划、checkpoint 和 Review 保留各自的解码、返回格式、哈希与审批绑定。Workspace 包入口未增加导出。
新增边界断言使用 256 字节预算，验证中文预览的头尾、截断提示和 Review 摘要。
开发机基线定向测试 22 项为 `PASS`，Linux 大小写差异用例为 `NOT_PERFORMED`。
独立复审确认原断言及绑定输入，未发现需要修正的问题。
开发机证据绑定 `61db17e500c58cef1a5ecd94af78ea44ad0b615c`。
Workspace 日常检查 43 套、735 项为 `PASS`，Jest 计 2 项跳过。日常入口按规则移出慢套件，并过滤 Linux 不适用的用例。
Shell 相关定向检查 3 套、13 项为 `PASS`，加载现编译产物。Shell 日常首轮整体为 `FAIL`，单个历史搜索用例触发 5 秒超时。
首次运行有 2336 项通过、12 项日常规则跳过。基线和当前的完整 State 编译目录、搜索投影及测试文件逐字节一致。
同一搜索套件在两棵树分别定向运行 2 项，均为 `PASS`。首轮超时保留，原因 `UNKNOWN`。

### 8.2 删除反向依赖例外路径（G-17）

保留空名单需要继续维护边匹配、过期检查及 CI 的名单断言。直接拒绝下层模块引用组合根，可在构建入口实施同一现行规则。
本批删除空基线、后缀归一化和过期诊断。保留 AST 判定、构建闭包、生产隔离、源文件和行号诊断。
开发机 `npm run verify:tools` 在改动前后均为 `PASS`。真实构建入口对原有五条反向依赖逐条报告，并在编译前停止。
同层 Shell 合法引用与原有 AST 反例保留。独立复审未发现需要修正的问题。
开发机证据绑定 `987ea619a5b5adbabbbf02ed2a5110c77bf95903`。

### 8.3 打包复用模块清单（G-12）

手写名单会让发布装配与开发模块图分别更新。直接采用开发构建顺序会改变首个编译失败的诊断位置。
本批从现有模块图读取相同七个成员。发布构建仍按字母顺序独立编译，复制阶段使用实际编译结果。
Shell 仍位于 `resources/app/dist`。其余六个模块各在 `resources/app/<模块>/dist`。
打包工具保有路径和复制顺序的所有权。历史 Profile、输入锁、合同证据名单和完整性脚本沿用原实现。
开发机基线 `npm run verify:release` 为 `PASS`，423 项通过，16 项按既有规则记为 `NOT_PERFORMED`。
同一历史源码夹具的定向打包检查在改动前后均为 `PASS`。检查覆盖七处入口、固定闭包和同一输入下的确定性 ZIP。
开发机额外使用同一冻结源码夹具及相同合成输入直接比较两个构建器的 ZIP。SHA-256 同为
`860f1750fc40b40a211aecd439f98b56a93db3201ccea085807e1fb445790090`。独立复审未发现需要修正的问题。

开发机证据绑定 `f65fe7e54e22a400f282f69680630ac7b14a832a`。R3 完整发布测试为 `PASS`，439 项中 423 项通过。
16 个 `NOT_PERFORMED` 与基线逐项一致。包括 11 个历史归档回放、2 个历史候选 ZIP 检查和 3 个 Windows PowerShell 检查。
本次检查使用测试夹具。实际发布包、Win7 目标运行和正式签发需要各自的证据。

### 8.4 停批与待办

本轮完成 G-16、G-17 和 G-12。三个独立代码提交均可分别回退。审查、构建与测试证据以本节记录的开发机提交为准。
D-02 继续等待对可见输出行为的裁决。Shell 历史搜索的首次超时已保留，基线和当前的定向复验均通过。
后续如再现该超时，先定位夹具执行耗时。其余候选保留既有风险说明，等待实际调用证据或更明确的收益。
Win10、Win7 实机、真实 Electron 启动、托管 CI 与正式门 A/B 为 `NOT_PERFORMED`。交付保留在 R3 本地分支。

## 9. R4 收尾修复（跨平台测试、依赖守卫与夹具时序）

基线为 `staging/main`（`272049c60ff61a8a27bdae42a672aa0cfa102db6`），实际分支 `gov/arch-governance-r4-closeout`（首版至 R4-fix3 代码 `bf61eafb…`）。
收尾分支 `gov/arch-governance-r4-claude` 自 `bf61eafb9b3b4078c9816dc97fa2e58cd7b14661` 派生，承载 R4-fix3 自验补修（`bc02e2ad…`）与本台账收尾提交。
背景：合流后 `main`（`4b38cfc1…`，GitHub Actions [CI #20](https://github.com/allin2/win7-coding-agent-staging/actions/runs/46397983337)）及 `staging/main`（R3 合入点 `1715ef35…` [CI #21](https://github.com/allin2/win7-coding-agent-staging/actions/runs/46422412004)、A9-79 合入点 `272049c6…` [CI #22](https://github.com/allin2/win7-coding-agent-staging/actions/runs/46424615450)）上，Ubuntu 与 macOS 均 `PASS`；Windows Server 2022 均退出 `1`，三轮共同失败点为 `a9-office-kernel.test.ts:103`（CI #20 在 `Workspace` 另有 1 项 `F-011` 目录移动 30 秒超时，#21/#22 上 `F-011` 通过）。
随后按负责人指令由 GPT-6.2 Sol（`max`）独立核查 `/goal` 完结状态（参考 `main` 与 `staging/main`），裁定 `NOT_COMPLETED_ACTION_REQUIRED`：除上述 Windows CI 阻断外，确认 `module_graph.mjs` 存在大小写目录变体与 npm 工作区别名（`@win7-agent/*`）两条 P2 漏检，`.github/workflows/ci.yml:37` 残留已删除基线的注释，以及 J5 尾部 SQLite 未关闭和 `a9-66` 历史搜索夹具的 5 秒计时超时隐患。

### 9.1 修复内容与单次分段观测（`5f01f76b` / `28fd0230` / `7488ad3a` / `bf61eafb` / `bc02e2ad`）

1. **Office 内核 Windows 缺失检查夹具（`src/workspace/tests/unit/a9-office-kernel.test.ts`）**：
   `fs.lstatSync(path.join(file, 'child'))` 在 POSIX 返回 `ENOTDIR`，而在 Windows NTFS 映射为 `ENOENT` 并被 `assertAbsent` 吸收。改为在 `win32` 断言 `assertAbsent` 对该子路径不抛错、非 `win32` 保留 `ENOTDIR` 断言；`ENOTDIR`/`EACCES` 原样传播继续由下方跨平台 `lstatFailure` 注入用例验证。
2. **模块依赖守卫与 CI 注释（`scripts/lib/module_graph.mjs`、`scripts/test_module_graph.mjs`、`scripts/test_verify_integration.mjs`、`scripts/README.md`、`.github/workflows/ci.yml`）**：
   - 目录层级与 `node_modules`/`dist`/`.git`/`COMPOSITION_ROOT`/`src/<m>/src/` 判定改用大小写不敏感匹配；
   - AST 说明符判定穿透圆括号、`as` / `satisfies` / `<T>` 类型断言与非空断言 `!`，覆盖 `require` / `require.resolve` / `module.require` / `module['require']` / 可选链与 `String.raw` 实参，并对 `String.raw` 标签模板仅解析 `raw` 原文而不重复解析 cooked 文本，同时放行普通字符串与非 `String.raw` 标签模板；
   - 解析 `src/<m>/package.json`（`name`/`main`/`module`/`types`/`typings`/`exports` 及缺省 `@win7-agent/<模块>`）工作区别名；相对 `node_modules/<包名>` 路径支持工作区链接后多段 `..` 跳转并归一化为 `src/<模块>`；迭代展开嵌套 `exports` 以避免深层栈溢出；
   - 入口语义由 `bf61eafb`（关闭第三轮复审 P2-1～P2-5）更正为三类，取代 `7488ad3a` 的统一规则：
     1. **裸工作区包名**：`exports` 非 `null` 时，按 CJS 或 ESM 语境的条件声明顺序解析。命中即终止；条件值 `null` 屏蔽其外层对象；未匹配的内层条件回溯。数组取首个有效的 `./` 目标。精确键区分大小写。通配键只接受单个 `*`，至少捕获 1 个字符，捕获串按字面插入。未设 `exports` 或顶层 `exports: null` 时，回退到 `main`/`module`/`types`/`typings` 与文件子路径。
     2. **显式相对路径**（含经 `node_modules/<包名>` 链接的路径）：始终沿文件系统解析，不套用 `exports`。只有 `module` 说明符展开目录入口；普通 `path` 字面量只检查自身目标。
     3. **TypeScript 源文件**（`.ts`/`.tsx`/`.mts`/`.cts`）的模块语法导入：另按各包 `tsconfig.json` 执行编译期解析。当前 7 个包均为 `node10`：忽略 `exports`，解析 `.d.ts`/`.d.cts`/`.ts` 实文件与 `types`/`typings`/`main`。
   - `bc02e2ad` 补修第 1 类的 4 项偏差，均由执行代理以真实 Node `20.17.0` 与锁定的 tsc `5.3.3` 对照 `bf61eafb` 发现：
     1. 漏报：`.mjs`/`.mts` 中的 `require()`、`require.resolve()` 与 `import x = require()` 误用 ESM 条件。Node 对 `createRequire` 一律使用 CJS 条件，现统一按 CJS 检查。
     2. 漏报：`.ts` 的 `import()` 只按 ESM 条件检查。`module: commonjs` 下 tsc 把它编译为 `require()`，`.mts` 导入同理；现同时按 ESM 与 CJS 检查。
     3. 漏报与误报：ESM 条件集含打包器专用的 `module`。Node 与 Jest 不匹配该条件，现已移除。
     4. 误报：空数组、只含非法目标的数组与非字符串目标会落到后续条件。Node 在此终止，现按屏蔽处理。
   - 已知扫描边界（`scripts/README.md` 已写明，当前 7 个包均未使用）：运行期拼接的路径、百分号编码的 ESM 说明符与目标、`package.json` 的 `imports`、Node `20.17.0` 拒绝的旧式 `./目录/` 文件夹映射、`tsconfig.json` 的 `extends`，以及经 `paths`/`baseUrl` 映射的非工作区名称；
   - `test_module_graph.mjs` 与 `test_verify_integration.mjs` 新增对应正反例与真实构建前置拦截验证；移除 `.github/workflows/ci.yml:37` 中过时的 R1 冻结基线注释。
3. **Shell 历史搜索夹具计时定位与 J5 SQLite 句柄清理**：
   - 在 `src/shell/tests/product/a9-66-history-search-async.test.ts` 分别计量 `setupMs`、`legacyMs` 与协作搜索 `ms`：在 `5f01f76b` 上，Linux 单次无竞争实测分别为 `setupMs=221 / legacyMs=2201 / ms=292` 与 `setupMs=197 / legacyMs=2137 / ms=276`，第一轮独立复审并行负载期间单次观测为 `1200 / 16407 / 1808 ms`。新增观测表明所测样品中 `searchRetainedHistoryAsync` 均快于旧单语句 `legacy` 路径，且并行负载下本夹具串联执行的总耗时可超过 Jest 默认 `5000` ms 时限；该实测只反映新加观测下的负载敏感性，历史上已记录的 5 秒首败无当次分段耗时数据，其历史触发原因仍记为 `UNKNOWN`。保留全部行为与分页/ticks 断言，显式设 Jest 超时为 `30_000` ms。
   - 在 `src/shell/tests/product/a9-05-j5-runtime-recovery.test.ts` 的 `finally` 关闭末尾 `A9PersistenceManager` 打开的 `db` 句柄。

### 9.2 轮次记录与验证证据（开发机 Linux，Node `20.17.0`）

1. **R4 首版（`5f01f76b08b2f997a725eab3dc5cd29256b5f317`）**：
   - `npm run docs:check` 退出 `0`（439 文件、102 任务书）；`npm run verify:tools` `PASS`（25.0 秒）。
   - `npm run test:local` 首跑 `FAIL`：6/7 模块通过（`gateway` 363/363、`workspace` 735 通过 / 2 跳过、`state` 692/692、`core` 1000/1000、`git-adapter` 106/106、`shell` 2337 通过 / 12 跳过），`runner` 299/300 通过并触发既有待决策项 **D-02**（`trusted-shell-runner-contract.test.ts:309`，`stdout: "line 0\nline 1\n"` 缺 `[Output truncated`）。随后定向重跑 `trusted-shell-runner-contract.test.ts` 与全套 `runner`（300/300）、`a9-19-baseline-yield.test.ts`（3/3）、`a9-batch2-contract.test.ts`（729/729）均 `PASS`；`npm run verify:release` `PASS`（439 项：423 通过、0 失败、16 已分类 `NOT_PERFORMED`，1634.6 秒）。
   - GPT-6.2 Sol（`max`）第一轮独立只读复审 `5f01f76b` 结论为 `FAIL`（P0=0、P1=0、P2=5）：`P2-1`（`test_module_graph.mjs` `SRC`/`src` 同目录共享风险）、`P2-2`（括号、`require['resolve']` 与 `String.raw` 实参漏检）、`P2-3`（`package.json` `main` 误报 `src/shell/dist` 与 `exports` 漏检）、`P2-4`（`@win7-agent/shell/../../../src/...` 按工作区链接起点未归一化）、`P2-5`（台账缺少绑定提交与历史 CI 精确记录）。
2. **R4-fix1（代码 `28fd0230088e942b5adec5e573024ae291baa24f`、台账 `c9b0de0f3b7649d545cf00f877eb0e62ae2b39ba`）**：
   - `28fd0230`：`npm run verify:tools` `PASS`（28.8 秒）；全量 `npm test`（无 `--daily`）6/7 通过（含 `runner` 300/300、`shell` 2349/2349；`workspace` 738 通过（其中 `a9-19-baseline-yield` 3/3 通过）、1 跳过、1 失败（Linux 大小写敏感预期失败，`--daily` 已过滤））；`npm run test:local` 首跑 6/7 通过、`runner` 299/300 再次触发既有 **D-02**（单块 3490 字节越过 `maxOutputBytes * 4` 致 `stdout: ""`），单独定向复跑 `trusted-shell-runner-contract.test.ts` `PASS`；`npm run verify:release` `PASS`（439 项：423 通过、0 失败、16 已分类 `NOT_PERFORMED`，1558.8 秒）。
   - `c9b0de0f`：`npm run docs:check`（439 文件、102 任务书）`PASS`、`npm run verify:tools`（27.0 秒）`PASS`、`ENCODING_OK files=11`；`npm run test:local`（`--daily`）6/7 模块通过（含 `runner` 300/300 `PASS`），`shell` 出现 1 项偶发失败（`tests/product/a9-product-contract.test.ts:561`，`A9_CHECKPOINT_NOT_FOUND`），随后单独定向重跑 `tests/product/a9-product-contract.test.ts` 通过（`36/36`，5.022 秒）。
   - GPT-6.2 Sol（`max`）第二轮独立只读复审 `c9b0de0f` 结论为 `FAIL`（P0=0、P1=0、P2=4）：第一轮 `P2-1` 已关闭；新报 4 项 P2 为 AST TS 断言/`!` 与 `module.require` 漏检、`exports` `null`/大小写精确键与目录 `main`/`types` 语义、`../../../node_modules/@win7-agent/shell/../../src/state/dist` 逃逸漏检，以及台账 §9.1 `5 秒超时源自...` 口径自相矛盾与 §9.2 `NOT_PERFORMED` 分项清晰度问题。
3. **R4-fix2 代码提交（`7488ad3a1a587a5278186144bbf32c11c7934fc2`，关闭第二轮全部代码 P2）**：
   - `npm run verify:tools`：`PASS`（28.910 秒，4 个工具验证入口，实跑 TS 包装、`module.require`、`String.raw` 原文限定、`exports` `null`/大小写精确键/通配符/`types`、目录入口 `main`/`types` 与多段 `node_modules` 跳转单元及真实构建前置拦截）。
   - `npm run test:local`（`--daily`）：`PASS`（7/7 模块首跑全部通过，总耗时 392.792 秒：`gateway` 363/363、`workspace` 735 通过 / 2 跳过（共 737）、`state` 692/692、`core` 1000/1000、`runner` 300/300、`git-adapter` 106/106、`shell` 2337 通过 / 12 跳过（共 2349））。
   - `--daily` 排除项补充：`--module workspace --test-file tests/unit/a9-19-baseline-yield.test.ts`（`3/3` 通过，测试 9.307 秒 / 总 20.735 秒）与 `--module shell --test-file tests/product/a9-batch2-contract.test.ts`（`729/729` 通过，258.493 秒）均 `PASS`。
   - `npm run verify:release`：`PASS`（439 项：423 通过、0 失败、16 跳过并按规则分类为 `NOT_PERFORMED`，1630.819 秒）。
4. **R4-fix2 台账提交（`00c758870889984c18b6bd43b18fd9de352fe56d`，纯文档，`git diff 7488ad3a..00c75887 -- . ':!docs/'` 为空）**：
   - 代码与全量验证结果继承自 `7488ad3a1a587a5278186144bbf32c11c7934fc2`。
   - `npm run test:local`（`--daily`）首跑 `FAIL`：6/7 模块通过。`runner` 在 `tests/background-process-manager.test.ts:239` 因输出为空失败，首败原因为 `UNKNOWN`。复跑先触发既有 **D-02**；再次全跑 `runner` 300/300 `PASS`（19.1 秒）。第三轮复审定向重跑 58/58 `PASS`。
   - GPT-6.2 Sol（`max`）第三轮独立只读复审结论为 `FAIL`（P0=0、P1=0、P2=6）：P2-1 顶层 `exports: null`；P2-2 条件值 `null`；P2-3 通配键至少捕获 1 个字符且以回调按字面替换；P2-4 TypeScript `node10` 类型解析与运行时解析分离；P2-5 显式相对路径与 `module` 目录入口；P2-6 台账与状态口径。
5. **R4-fix3 代码提交（`bf61eafb9b3b4078c9816dc97fa2e58cd7b14661`，关闭第三轮 P2-1～P2-5）**：
   - 协调者顺序自验（开发机 Linux，Node `20.17.0`）：
     - `npm run verify:tools` 退出 `0`（4 组，30.7 秒，`check_docs` 29/29）。
     - `npm run build` 退出 `0`（36.2 秒，7/7 模块、8 项设计守卫、67 个 product JS）。
     - `npm run test:local`（`--daily`，无并发）首跑退出 `0`（446.1 秒，7/7 模块、274/274 套件、5533 通过 / 0 失败 / 14 跳过）：`gateway` 24 套件 / 363 通过，`workspace` 43 / 735 通过 + 2 跳过，`state` 33 / 692，`core` 44 / 1000，`runner` 13 / 300，`git-adapter` 6 / 106，`shell` 111 / 2337 通过 + 12 跳过。
     - `node --test scripts/release/test/a9-package.test.mjs` 退出 `0`（113/113 通过、0 失败、0 跳过，1227.7 秒）。
   - 执行代理（Claude Opus 5.5，`xhigh`）在隔离工作区顺序自验：`npm run verify:tools` 退出 `0`（4 组，28.8 秒，`check_docs` 29/29）；`npm run build` 退出 `0`（32.6 秒，7/7 模块、8 项设计守卫、67 个 product JS）；`node --test scripts/release/test/a9-package.test.mjs` 退出 `0`（113/113 通过、0 失败、0 跳过，1357.6 秒）。执行代理未在该提交重跑 `test:local`。该次 `a9-package` 期间，下列差分探针以低优先级单进程运行。
   - 执行代理差分核对（开发机诊断，不入库）：
     - TypeScript 解析：虚拟宿主对照 tsc `5.3.3` 读盘解析，450 个随机布局、22500 次比对，不一致 0。
     - Windows 路径语义模拟（`path.win32`，`C:`/`c:` 盘符与反斜杠）：18 次扫描与 POSIX 结果逐项一致。这不是 Windows 实机或托管 CI 证据。
     - `exports` 解析：对照 Node `20.17.0` 的 CJS 与 ESM 实际解析，发现 §9.1 所列 4 项偏差。
   - 全量 `npm run verify:release`：`NOT_PERFORMED`。最近一次全量 `PASS` 绑定 `7488ad3a`；其后 `src/`、`scripts/release/` 与 `MODULES` 均未改。
6. **R4-fix3 自验补修代码提交（`bc02e2ad2baf0408a4f7e7f9852ba855d9e81816`，执行代理，只改 `scripts/README.md`、`scripts/lib/module_graph.mjs`、`scripts/test_module_graph.mjs`、`scripts/test_verify_integration.mjs`）**：
   - 新增反例在 `bf61eafb` 的守卫上失败，在本提交通过。`exports` 差分 4 个种子、307200 次比对：除 Node 拒绝的点段说明符（守卫保守多报）外，不一致 0。Windows 路径语义模拟 20 次扫描逐项一致。
   - `npm run verify:tools` 退出 `0`（4 组，30.5 秒，`check_docs` 29/29）；`npm run build` 退出 `0`（34.7 秒，7/7 模块、8 项设计守卫、67 个 product JS）。
   - `npm run test:local`（`--daily`，顺序执行）共 3 次全量：
     1. 首跑 `FAIL`（退出 `1`，476.7 秒）：6/7 模块通过。`shell` 110/111 套件、2334 通过 / 3 失败 / 12 跳过，3 项失败均在 `tests/product/a9-office-service.test.ts`：2 项超过 Jest 默认 5000 毫秒（首项的 `afterEach` 同时超时），1 项返回 `A9_OFFICE_CLOSED`。隔离复跑 3 次均 5/5 通过，首项耗时 114～143 毫秒。触发原因为 `UNKNOWN`；结束后读到内存压力 `full avg60=7.25%`，不足以证明因果。
     2. 第 2 次 `FAIL`（退出 `1`，352.8 秒）：6/7 模块通过。`runner` 299/300，`tests/background-process-manager.test.ts:239` 输出为空，与 `00c75887` 首跑同一处；`shell` 111/111 套件通过。机制已复现：该用例固定等待 100 毫秒，同一子脚本空载时完整输出 p50 约 52 毫秒（0/120 超限），4 核饱和时 p50 约 289 毫秒（60/60 超限）。失败当次无分段计时，当次触发原因仍为 `UNKNOWN`。定向复跑 3 次均 58/58 通过。
     3. 第 3 次 `PASS`（退出 `0`，335.4 秒，7/7 模块、274/274 套件、5533 通过 / 0 失败 / 14 跳过）：`gateway` 24 套件 / 363 通过，`workspace` 43 / 735 通过 + 2 跳过，`state` 33 / 692，`core` 44 / 1000，`runner` 13 / 300，`git-adapter` 6 / 106，`shell` 111 / 2337 通过 + 12 跳过。
   - 两处失败都落在既有测试的固定时限上。本提交不改 `src/`，两个失败文件不引用 `scripts/`。夹具修改不在 R4 登记范围，列入 §9.3 待决策。
   - `node --test scripts/release/test/a9-package.test.mjs` 退出 `0`（113/113 通过、0 失败、0 跳过，1182.5 秒，期间无其他测试）。
   - 全量 `npm run verify:release`：`NOT_PERFORMED`，依据同第 5 条。
7. **本台账收尾提交（纯文档关闭第三轮 P2-6，`git diff bc02e2ad..HEAD -- . ':!docs/'` 为空）**：
   - `git diff bf61eafb..HEAD -- . ':!docs/'` 只含第 6 条所列 4 个 `scripts/` 文件，不含 `src/`、`scripts/release/`、锁文件或 CI 配置。
   - 代码验证结果绑定 `bc02e2ad2baf0408a4f7e7f9852ba855d9e81816`。本提交落盘后，执行代理实跑严格 UTF-8/无 BOM/LF 检查、`npm run docs:check`、`git diff --check 272049c6..HEAD` 与 `npm run verify:tools`。
   - 第四轮外部独立复审：`NOT_PERFORMED`（按负责人指令取消外部复审，由 Claude Opus 5.5 `xhigh` 单独推进与开发机自验收尾）。开发机自验不等于独立复审；`bf61eafb` 与 `bc02e2ad` 没有独立复审结论。
   - **未执行范围明细（逐项均为 `NOT_PERFORMED`）**：
     - 全量 `npm run verify:release`（`bf61eafb` 与 `bc02e2ad`）。
     - `--daily` 排除项 `a9-19-baseline-yield`、`a9-batch2-contract` 中的慢检查与 Linux 大小写敏感用例（`bf61eafb` 与 `bc02e2ad`；前两项最近一次 `PASS` 见第 3 条）。
     - GitHub 托管 Windows Server 2022 CI 对当前本地修复的重新运行（该提交时未合入 `main`，未推送 `staging/main`；后续结果见 §9.3 第 1 条）。
     - Windows 10 目标机验收。
     - Windows 7 SP1 x64 实机验收。
     - Electron 22 真实启动与桌面 UI/GUI 验收。
     - 正式 Alpha / RC 门 A 与门 B 签发。
     - `npm run verify:release` 中 16 项因历史候选 ZIP / Windows PowerShell 5.1 宿主 / `A9_WIN10_ARCHIVE_ROOT` 历史归档不可用而跳过的用例。

### 9.3 停批与待负责人决策

R4 收尾修复由执行代理在开发机自验闭环。R1、R2、R3 交付与 R4 修复集中在 `gov/arch-governance-r4-claude` 链上，不再启动新的泛治理批次。第四轮外部独立复审为 `NOT_PERFORMED`。
以下 4 条原为待负责人决策事项，处置更新于 2026-12-01 UTC：
1. 合入与推送：已完成。`91bd84ed57e89ead6efe4e530496718222cdeee4`（含 R1～R4、A9-79 与 `a9-64` 取消断言夹具修复）已合入 `main` 并推送 `staging/main`。
   托管 CI [#46560752891](https://github.com/allin2/win7-coding-agent-staging/actions/runs/46560752891) 绑定该提交，3/3 作业 `PASS`：Ubuntu（文档与工具检查）、macOS（日常测试）、Windows Server 2022（runner、workspace、git-adapter）。托管 CI 不等于 Win10 验收机或 Win7 实机证据。
2. 全量 `npm run verify:release`：合入前未补跑，仍为 `NOT_PERFORMED`。最近一次全量 `PASS` 绑定 `7488ad3a`。
3. 2 处既有测试的固定时限：已按选项甲 A-1 在 `d272c0b5…` 处理，见 §10.1。原记录：`src/runner/tests/background-process-manager.test.ts:239`（固定等待 100 毫秒）与 `src/shell/tests/product/a9-office-service.test.ts`（Jest 默认 5000 毫秒时限）。建议前者改为按条件等待，后者先分段计时定位；均不放宽断言。
4. 行为事项已由负责人按选项甲裁决：`D-02` 修复（§10.2）；`P-02` 先出只读对照表（§10.3）；`G-10` 关闭（§4）；`P-01`/`D-01`、`A9-79` 探针接入默认 CI 与 `G-11` 登记触发条件（§10.4）。

## 10. 选项甲收尾批次（测试固定时限、D-02、P-02 对照表与台账订正）

基线为 `91bd84ed57e89ead6efe4e530496718222cdeee4`（`main`），执行分支 `fix/gov-option-a`。执行代理为 Claude Opus 5.5（`xhigh`）。
依据为负责人 2026-12-01 UTC 批准的选项甲，由协调者转达。范围登记见[任务索引](../tasks/README.md#当前工作与待批准任务)。
共 3 个可独立回退的本地提交。前两个改测试与 Runner 直接路径，第三个只改文档。
全部结论的证据层级为开发机（Linux，Node 20.17.0）。Win10、Win7 实机、Electron 22 真实启动与正式门 A/B 为 `NOT_PERFORMED`。外部独立复审为 `NOT_PERFORMED`，执行代理自验不等于独立复审。

### 10.1 A-1 两处测试固定时限（`d272c0b52dcaddf560f29d19c66a67cc4326eb5e`，只改 2 个测试文件）

- `src/runner/tests/background-process-manager.test.ts`：原 `:221`（150 毫秒）与 `:236`（100 毫秒）改为 5 秒期限的条件轮询，累积两个流的增量。每次轮询都断言不含密钥，比较前去掉换行，跨行拆开的密钥也会命中。
- 同文件另有 4 个用例的 5 处固定等待（350、600、900、450、550 毫秒）同因失败：只改原定两处时，4 核忙载下 20 次有 5 次失败，均落在这些用例。为满足“整文件 20 次 0 失败”，按同一方式一并修改。环形缓冲用例改由测试触发新日志行，先观察到丢行再产生新行。
- `src/shell/tests/product/a9-office-service.test.ts`：文件时限 30 秒，单例预算 25 秒。每项用局部变量持有 service 并在 `try/finally` 关闭，删除共享 `services` 与 `afterEach` 的批量关闭。失败或超时输出 `OFFICE_TEST_PHASES`，含启动、终止、关闭三段耗时。产品 50 毫秒超时断言保留。
- 反例（产品变异，恢复后通过）：后台管理器 5 处变异（取消待定保留、绕过脱敏、下标游标、退出状态、环形上限）均使夹具失败。Office 用例的断言失败与挂死两种红路径均输出三段耗时，挂死后其余用例不受影响。
- 覆盖限度：stdout 与 stderr 共用游标的变异在入库脚本下不稳定命中，改动前的用例也不命中。把 stderr 行延后 200 毫秒的临时变体能命中，未入库。

| 检查（绑定 `d272c0b5…`） | 结果 |
|---|---|
| `npm run test:local -- --module runner --module shell` | 退出 `0`。runner 13 套件 / 300 通过；shell 111 套件 / 2337 通过 + 12 跳过 |
| 4 个满载进程下 `background-process-manager.test.ts` 连续 20 次 | 20/20 通过，每次 58 项，单次 16.1～27.6 秒 |
| 4 个满载进程下 `a9-office-service.test.ts` 连续 20 次 | 20/20 通过，每次 5 项，单次 13.7～20.0 秒 |

- 残留：`a9-office-service` 历史首败的触发原因仍为 `UNKNOWN`。本次满载没有复现，新增耗时输出用于下次定位。

### 10.2 A-2 D-02 截断预览（`51bb77efafe985b4d437f0d59a049ec68196e378`）

只改 `src/runner/src/trusted-shell-runner.ts` 与 `src/runner/tests/trusted-shell-runner-contract.test.ts`。不新增 ADR。

- 捕获：`executeDirect` 两个回调改用 `BoundedPreviewCapture`，精确保留 `maxOutputBytes * 4` 字节前缀，外加脱敏重叠区。首个字节被丢弃后不再追加，预览只取决于字节内容，与管道分块无关。
- 切点：捕获切点不切断 UTF-8、GBK（GB18030）与 UTF-16LE 字符，避免严格解码失败后整体回退；可见切点不切断 UTF-8 字符。
- 标记：丢弃事实传入 `truncateOutput`，有字节被丢弃时必定输出 `[Output truncated`。
- 脱敏：有字节被丢弃时，替换后按最长可匹配形态（base64 的 3 倍，即逐字节百分号转义）丢弃文本尾部。只照搬重叠区不够：大量密钥被替换后文本缩短，捕获末尾的残缺密钥会进入可见范围。
- 不变：退出码、原始日志、`rawStdoutBytes`/`rawStderrBytes`、`executeStreamingHelper`、后台进程与协议。
- 可见变化：直接路径的空预览或单行预览改为有界前缀加标记。共用 `truncateOutput` 的 helper v2 路径只有一处变化：可见切点不再留下半个字符的替换符。
- 代价：输出几乎全是密钥且上限很小时，尾部丢弃会让预览为空，只剩截断标记。

新增 26 项回归（契约文件由 45 项增至 71 项）。25 项用可控分块的假子进程，覆盖单块、分块、stderr、UTF-8/GBK/UTF-16LE 切点、密钥跨切点的 4 种形态与取消。1 项用真实 POSIX 进程验证取消。
同一组用例在 `d272c0b5…` 的产品代码上失败 23 项。15 处产品变异（重叠区、尾部长度、字符对齐、丢弃标记、整块丢弃、累计计数）均使用例失败。

| 检查（绑定 `51bb77ef…`） | 结果 |
|---|---|
| `npm run test:local -- --module runner` | 退出 `0`。13 套件 / 326 通过 |
| `trusted-shell-runner-contract.test.ts` 连续 50 次 | 50/50 通过，每次 71 项，共 399 秒 |
| `npm run test:local`（7 模块，`--daily`）第 1 次 | `FAIL`，退出 `1`，454 秒。6/7 模块通过。`workspace` 734 通过 / 1 失败 / 2 跳过 |
| `npm run test:local`（7 模块，`--daily`）第 2 次 | `PASS`，退出 `0`，355 秒。274 套件，5559 通过 / 0 失败 / 14 跳过：gateway 24 套件 / 363，workspace 43 / 735 + 2 跳过，state 33 / 692，core 44 / 1000，runner 13 / 326，git-adapter 6 / 106，shell 111 / 2337 + 12 跳过 |

- 第 1 次失败落在 `src/workspace/tests/unit/a9-64-search-list-responsive.test.ts:208`（list 根目录替换用例），实际错误为 `目录不存在`，期望 `DIRECTORY_READ_FAILED`。`src/workspace` 自 `91bd84ed…` 起无差异。
- 机理已复现：用例在主线程连续执行 `rename` 与 `symlink`，线程池中的 `fs.promises.stat` 落在两者之间时得到 `ENOENT`，`list` 按 `a9-workspace-service.ts:676` 返回不带代码的错误。占满线程池并拉长间隔后 3/3 复现同一错误文本；空载原样定向 10/10 通过。当次是否由该窗口触发没有直接记录。
- 产品在两种情况下都拒绝返回数据。该测试文件不在本批授权内，未修改，列入 §10.4。

### 10.3 B P-02 对照表与台账订正（本提交，纯文档）

- 新增[凭据脱敏边界对照表](CREDENTIAL_REDACTION_BOUNDARY_MATRIX.md)，并在[方案索引](README.md)登记。对照表列出 17 处边界、23 个共用文本向量、16 个字段名与 3 类缺口。
- 订正本台账：G-10 关闭，G-02、G-06、G-11 更新，P-01、P-02、D-01、D-02 补充实测，§9.3 更新。
- `git diff 51bb77ef..HEAD -- . ':!docs/'` 为空。代码验证结果绑定 `51bb77ef…`。本提交落盘后，执行代理在最终 HEAD 顺序实跑严格 UTF-8/无 BOM/LF 检查、`docs:check`、`verify:tools`、`build`、`test:local` 与 `git diff --check`，结果写入交付报告。

### 10.4 触发条件与待办

| 组 | 事项 | 触发条件 | 落地范围与最少验证 |
|---|---|---|---|
| C | `P-01`/`D-01` | 下一次修改 Office 宿主模块（archive、batch、mail、report、template） | 只收紧输出路径：在 `a9-office-kernel.ts` 放 1 个保留前缀判定，由输出路径调用；输入路径与 transfer 不变。新增 1 条 ADR。`npm run test:local -- --module workspace --module shell`，加 5 个模块的输出拒绝与输入仍可读反例 |
| C | `A9-79` 探针接入默认 CI | 下一次修改 `scripts/win7-dev/a9-79/` | 在 `scripts/verify_project.mjs:25` 的 `tools` 组追加 1 条 `node --test`，只含 3 个 `.test.cjs`；不含 `.ps1`，不改 `ci.yml`。前提是 PATH 有 `openssl`。`npm run verify:tools` |
| D | `G-11` 巨型文件 | 负责人指定单一所有者，且不在 Alpha.11 正式验收期间 | 每批只抽 1 个无闭包状态的纯函数簇。`node src/shell/scripts/check-product-js.js` 与 `npm run test:local -- --module shell --module state`；产品代码移动后随下一候选做 Win7 实机复验 |
| B 后续 | `P-02` 的 3 类缺口与附加观察 | 见[对照表 §7](CREDENTIAL_REDACTION_BOUNDARY_MATRIX.md#7-后续处理规则) | 逐点立项，附共用向量的正例与反例 |
| 新增 | `a9-64` 根目录替换用例的竞态 | 负责人批准，或再次在日常门失败 | 只改夹具：等 `list` 完成首次 `stat` 后再替换目录，使两次系统调用之间不再有窗口。接受两种拒绝错误属于放宽断言，须另行批准。不改产品错误码 |

未执行范围（均为 `NOT_PERFORMED`）：外部独立复审；全量 `npm run verify:release`；`--daily` 排除项（`a9-19-baseline-yield`、`a9-batch2-contract` 慢检查与 Linux 大小写敏感用例）；`fix/gov-option-a` 的托管 CI、合入与推送；Windows Server、Win10 验收机、Win7 SP1 x64 实机；Electron 22 真实启动；正式门 A/B 与公开发布。
