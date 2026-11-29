# 架构治理统一台账（R1）

状态：`DRAFT_READY_FOR_REVIEW`。本台账记录治理批次与候选任务，不构成新的实现授权。
授权登记见[任务索引](../tasks/README.md#当前工作与待批准任务)中的“架构治理 R1”段落。
基线提交 `0dea4bbc4501e8a740e5af184359d8193c7b9fb2`（`main`），工作分支 `gov/arch-governance-r1`。
全部结论的证据层级为开发机（Linux，Node 20.17.0）。Win10、Win7 实机验证为 `NOT_PERFORMED`。
独立复审为 `NOT_PERFORMED（待 GPT-6.2 Sol Max 独立复审）`；复审前各批次不合入 `main`。

## 1. 轻量全局架构概览

以下“事实”由当前源码与 `scripts/verify_integration.mjs` 核对；“推断”与“待核实”单独标注。

| 维度 | 已确认事实 | 证据位置 |
|---|---|---|
| 模块 | 7 个 TS 包：core、gateway、git-adapter、runner、shell、state、workspace；各包 `rootDir: ./src`，独立 `dist` | `src/*/tsconfig.json`、根 `package.json` |
| 组合根 | `src/shell/product/*.js`（Electron main 进程 JS）按 `X/dist` 字符串延迟加载 6 个兄弟包；包内产品源码之间无直接 import | `src/shell/product/main.js:254`、`desktop-host.js:20`、`a9-agent-runtime.js:38` |
| 依赖方向 | 构建闭包由 `verify_integration.mjs` 手工声明；兄弟包导入只出现在测试与组合根 | `scripts/verify_integration.mjs:39` |
| 打包 | 发布构建整体复制 `src/shell/product` 和各包 `dist`；各历史版本的完整性清单逐个列出 product 文件名 | `scripts/release/build-a9-product-v3.mjs:690`、`release/win7-product-v3/a9-package-integrity*.cjs` |
| 状态所有权 | SQLite Schema 4 由 state 包 `A9PersistenceManager` 拥有；主进程维护唯一活动对话；Renderer 无 fs/进程/凭据能力 | `docs/ARCHITECTURE.md` §10–§11 |
| 外部契约 | Schema IPC 9、SQLite Schema 4、Provider OpenAI-compatible SSE、Office 工具错误码（模型与 UI 可见） | `docs/ARCHITECTURE.md`、`src/shell/src/ipc/schema.ts` |
| 验证入口 | `npm run build`、`npm run test:local`（日常 7 模块）、`npm test`、`npm run docs:check`、`npm run verify:tools` | `scripts/README.md` |

推断：Office 六个宿主模块（archive、batch、mail、report、skills、template）由同一模板复制生成，因此共享规则漂移风险高。
待核实：仓库外是否存在直接 require `workspace/dist/a9-office-*.js` 内部函数的调用方。当前仓库内无此类引用。

## 2. 统一任务台账

状态取值：`DONE`、`IN_PROGRESS`、`BLOCKED_DECISION`、`DEFERRED`。

| ID | 问题与证据 | 影响范围 | 预期收益 | 成本与风险 | 验收条件 | 状态 | 阻塞或说明 |
|---|---|---|---|---|---|---|---|
| G-01 | Office 宿主内核六处复制：身份形状规则、canonical JSON、深冻结、五字段文件身份、常规文件/目标缺失检查、描述符复核哈希。证据：`src/workspace/src/a9-office-{archive,batch,mail,report,skills,template}.ts` 各自的 `validateIdentity`/`identityKey`/`fileStat`/`absent`/`canonicalJson`/`freeze`，以及 archive/batch 两份 `hashFile` | workspace 包 6 个 Office 服务；经 `A9WorkspaceService` 被 core 工具与 shell 组合根调用 | 每条规则只有一个实现；身份规则或 TOCTOU 哈希序列只改一处 | 低：纯内部函数，错误码保持各模块字面量；计划哈希依赖 canonical JSON 字节，实现逐字保留 | 6 模块错误码不变；canonical JSON 字节不变；内核契约测试含变异反例；workspace 与 shell 回归通过 | `DONE` | 批次 B2；独立复审 `NOT_PERFORMED` |
| G-02 | Office 相对路径规则分歧：保留内部临时前缀集合不一致。archive 输出拒绝 `archive/batch/transfer/tpl/rep/mail/skl`；mail 拒绝前 6 项；report 拒绝前 5 项；template 拒绝前 4 项；batch 只按 `excluded()` 拒绝 `.git`/`.agent_recovery`/`~$`/隔离区。证据：各文件 `relativeName`/`relativeDir` | Office 工具的输出路径校验（模型可见拒绝码） | 一处维护保留前缀与 Windows 保留名规则 | 统一会让当前允许的路径被拒绝，属于行为变更 | 负责人裁定统一的保留前缀集合后再实施 | `BLOCKED_DECISION` | 见 §4 P-01 与疑似缺陷 D-01 |
| G-03 | 模块依赖图无自动约束：构建闭包手工声明，测试新增兄弟 `dist` 导入时 `--module X` 定向运行会加载未重建的旧产物；包内产品源码新增兄弟导入也无检查 | `scripts/verify_integration.mjs`、7 个包的测试与源码 | 依赖方向可执行；定向测试不再静默使用旧 `dist` | 低：只读扫描，当前违规 0；存量反向测试依赖建立基线 | 新守卫进入每次 build/test；反例测试证明能拦截新增违规 | `DONE` | 批次 B3；独立复审 `NOT_PERFORMED` |
| G-04 | 组合根的兄弟模块定位逻辑三处复制（`../../X`、`../X` 两级候选），错误文本各异。证据：`src/shell/product/main.js:254`、`desktop-host.js:20`、`a9-agent-runtime.js:38` | Shell 主进程启动、A8 宿主、A9 运行时 | 打包布局知识一处维护 | 低；新增 product 文件会波及历史完整性清单，因此只能复用现有文件 | 三处加载路径与错误文本不变；Shell 回归通过 | `DONE` | 批次 B4；独立复审 `NOT_PERFORMED` |
| G-05 | 活动对话读取规则两处复制。证据：`src/shell/product/a9-product-ipc.js:91`、`a9-workspace-registry.js:10` | IPC 范围校验、工作区注册表 | 活动对话判定一处维护 | 低 | IPC 与注册表回归通过 | `DONE` | 批次 B4；独立复审 `NOT_PERFORMED` |
| G-06 | 凭据脱敏实现分散：gateway `security/index.ts`、runner `trusted-shell-runner.ts:1081`、state `audit.ts`、workspace `review-staging.ts:1079`、shell `a9-agent-runtime.js:851` 等 | 安全边界：日志、审计、持久化前扫描 | 脱敏规则单一来源 | 高：属于安全语义；各处输入类型与覆盖范围不同 | 负责人与安全文档确认统一口径后另立任务 | `BLOCKED_DECISION` | 见 §4 P-02；本轮不改 |
| G-07 | `canonicalJson` 另有 6 种语义不同的实现（core approval-binding/context-manager、state store/a8-persistence、workspace review-staging、shell desktop-host） | 审批绑定、Review 暂存、持久化哈希 | 统一可减少哈希口径歧义 | 中高：`undefined`、数组和数值处理不同，合并会改变已持久化哈希 | 先逐一建立字节级对照，再决定是否合并 | `DEFERRED` | 语义不同，不属于无理由重复 |
| G-08 | `diceSimilarity` 两份（`readonly.ts:516`、`replace.ts:128`） | 文件名纠错建议、替换锚点提示 | — | — | — | `DEFERRED` | `bigrams` 归一化不同（replace 做 trim+小写），属于不同策略，保留 |
| G-09 | 下层测试反向依赖组合根：state 测试 4 个文件 require `shell/product`，gateway 测试 1 个文件 require `shell/product/a9-agent-runtime` | state、gateway 测试与 shell 组合根 | 下层包可独立验证 | 中：需把纯函数（历史检索、持久化上下文）下沉到 state | B3 以基线冻结存量并阻止新增；下沉另立批次 | `DEFERRED` | 存量基线见 `scripts/lib/module_graph.mjs` |
| G-10 | 发布完整性清单逐版本列出 product 文件名（约 20 份 `a9-package-integrity-w*.cjs`） | 打包与历史候选复核 | 新增 product 文件无需改历史清单 | 高：历史候选合同不得改写 | 负责人决定新版本清单的生成方式 | `DEFERRED` | 历史合同冻结；本轮避免新增 product 文件 |
| G-11 | 巨型文件：`a9-workbench.js` 7643 行、`a9-agent-runtime.js` 5120 行、`a9-persistence.ts` 4943 行 | Renderer、A9 运行时、State | 降低理解与并行修改冲突 | 高：Phase C C1 拆分进行中，多分支并行修改 | 与 Phase C 所有者协调后按职责拆分 | `DEFERRED` | 共享区域，需指定所有者 |
| G-12 | 模块清单在多处重复：`verify_integration.mjs`、`build-a9-product-v3.mjs:33` 与 `:692`、`context_project.mjs:112` | 构建、打包、上下文投影 | 模块增删一处维护 | 打包工具改动需 `verify:release` 与发布合同复核 | B3 先让 verify 入口与守卫共用一份图；打包工具另行处理 | `DEFERRED` | 打包工具属发布路径 |
| G-13 | core 内 4 份相同的 `sha256(string)`（`context-compactor.ts`、`context-manager.ts`、`tool-observation.ts`、`working-memory.ts`） | core | 很小 | 低 | — | `DEFERRED` | 收益不足以单独成批 |
| G-14 | `a9-office-template.ts` 中 `SAFE_TAG_RE`、`EMPTY_SHA256` 未使用；标签校验实际在 Worker `office-template-core.js:24` 执行 | workspace | 删除死代码 | 低 | `tsc --noUnusedLocals` 无该两项 | `DEFERRED` | 与 B2 目标无关，留作后续小清理 |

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

## 4. 待决策提案与疑似缺陷

### P-01 统一 Office 输出路径保留前缀（对应 G-02）

- 现状比较：保持现状时，各模块各自维护前缀，新增模块易漏项。统一为全集时，template/report/mail/batch 会拒绝 `.a9-mail-` 等此前允许的输出目录名。
- 建议：以 archive 的 7 项全集为准，抽取到 `a9-office-kernel.ts`，各模块显式调用。需负责人确认这是可接受的拒绝范围扩大。

### P-02 凭据脱敏口径统一（对应 G-06）

- 现状比较：保持现状时，各边界独立维护脱敏模式。统一时，需要定义共享模式表和各边界的输入形态。
- 建议：先产出一张逐边界对照表（模式、输入类型、截断、测试），再决定是否建立 state 或 core 拥有的共享模式表。本轮不改实现。

### D-01 疑似缺陷：Office 输出可落入其他模块的内部临时前缀

- 现象：template 路径可使用 `.a9-rep-x/`、`.a9-mail-x/`、`.a9-skl-x/` 段；report 可使用 `.a9-mail-x/`、`.a9-skl-x/` 段；mail 可使用 `.a9-skl-x/` 段。
- 影响：这些目录名与其他 Office 模块的临时文件前缀相同，可能被后续清理或扫描逻辑误认。实际影响 `UNKNOWN`，未构造端到端反例。
- 处置：不在本轮修改；随 P-01 裁定。

### D-02 既有不稳定用例：TrustedShell 截断预览

- 现象：`src/runner/tests/trusted-shell-runner-contract.test.ts` 的 “writes bounded raw logs and preserves exit code despite preview truncation” 在并发负载下返回只有首行的预览，且不含 `[Output truncated` 标记。
- 证据：B2 日常回归中失败 1 次；无负载隔离复跑 5/5 通过；runner 源码在本分支未改。
- 处置：不在本轮修改。建议另立任务检查预览截断与流结束的时序，不放宽断言。

## 5. 验证限制

- 证据层级只有开发机。Win10、Win7 实机均为 `NOT_PERFORMED`。
- 日常集合按 `scripts/README.md` 移出两项慢检查，并在 Linux 区分大小写文件系统上移出 1 项，运行时打印 `NOT_PERFORMED`。
- 独立复审为 `NOT_PERFORMED（待 GPT-6.2 Sol Max 独立复审）`。

## 6. 收尾状态

本轮在第 4 批后停止，未启动 B5。停止理由：已调查范围内证据充分、收益明确且可安全实施的任务已处理完。
剩余候选需要负责人决策（G-02、G-06、G-10），或需要共享区域所有者协调（G-11），或收益不足以单独成批（G-13、G-14）。

| 类别 | 事项 |
|---|---|
| 已完成（开发机） | B1 台账与范围登记；B2 Office 宿主内核（G-01）；B3 模块依赖守卫（G-03）；B4 组合根共享规则（G-04、G-05） |
| 待验证 | 4 个批次的独立复审 `NOT_PERFORMED（待 GPT-6.2 Sol Max 独立复审）`；Win7 实机与 `verify:release` 为 `NOT_PERFORMED`；D-02 不稳定用例的时序根因 `UNKNOWN` |
| 待决策 | P-01 Office 输出路径保留前缀统一（含 D-01）；P-02 凭据脱敏口径统一；G-10 新版本完整性清单生成方式 |
| 后续建议 | G-09 将 `a9-history` 与持久化上下文纯函数下沉到 state，删除反向测试基线；G-14 删除 template 宿主中未使用的两个常量；G-12 让打包工具复用 `module_graph.mjs`（需 `verify:release`） |

继续工作的上下文：分支 `gov/arch-governance-r1` 位于本台账最后一次提交。
B3 守卫的反向依赖基线位于 `scripts/lib/module_graph.mjs`，G-09 每完成一个下沉，就从基线删除对应条目。
