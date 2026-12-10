# A9-82 — 工作台 UI/UX 融合改造（暖纸极简外壳 + 工程任务骨架）

```text
Status: APPROVED_FOR_IMPLEMENTATION
Task Type: PRODUCT_EXPERIENCE
Target Branch: 本地特性分支 feat/a9-82-uiux-fusion（不推送）
Source Baseline: 1c83ea8（main 9d6d4875 + UX 1–8 三个本地提交）
Phase-Gate: A9_82_BATCH3_DEVELOPER_VERIFIED
Win7-Validation: NOT_PERFORMED
Decision: ADR-0403（Batch 1，Accepted）；ADR-0404（Batch 2，Accepted）；ADR-0405（Batch 3，Accepted）；ADR-0406（Batch 3 追加：另一栏实时只读，Accepted）
```

## 1. 授权与范围（C14 / ADR-0290）

负责人于 2026-12-07 下发《UI/UX 融合改造远程执行提示词》，授权在本地分支内完成技术方案、代码实现、单测补齐、开发机验证与本地分批提交。视觉与交互参考为 `outputs/uiux-demo-claude-qoder-20261207.html`（演示模板，非验收证据，`outputs/` 不入库）。

- 分 3 批：Batch 1 外壳减法、收件箱精修、主栏扩宽、悬浮输入栏；Batch 2 思考强度切换、上下文占用环、生成速度、执行卡片；Batch 3 同屏双对话。
- 每批完成后停止并向负责人汇报改动文件、校验结果与残余风险，确认后再进入下一批。
- 基线选择：提示词写“`9d6d4875` 或当前最新 `main`”。UX 1–8 的三个本地提交（`5467b4d`、`0453f33`、`1c83ea8`）改的是同一批 Renderer 文件，从 `9d6d4875` 起步会与之冲突，因此从 `1c83ea8` 派生。

## 2. 行为边界（三批通用）

- 不推送任何远端，不连接 Win7 实机。
- 不弱化、不绕过安全、权限、目标绑定审批、审计与 IPC 隔离。不改 Preload/IPC 白名单、CSP、`installSessionPolicy`。
- 保持严格离线 CSP：不使用 `backdrop-filter`、外部字体、CDN、网络 URL 或 Chromium 108 不支持的 CSS。
- 字号不低于 11px（既有合同）。新增与修改文件为 UTF-8 无 BOM、LF。
- A9-16 U03–U05 桌面四态、断点和“缩放窗口不自动折叠”不变。A9-72（ADR-0347）收件箱 5 组归类、视图切换、按工作区筛选与关闭、提醒铃铛、归档折叠与行菜单（ADR-0324 右键 / Shift+F10）保持。
- 产品内沿用 ADR-0402 的“信息面板”称呼（提示词与模板中的“检查器”指同一控件）。

## 3. Batch 1：外壳减法 + 收件箱精修 + 主栏扩宽 + 悬浮输入栏

### 3.1 交付目标

1. 左栏去掉“当前工作区”大卡片和单项“任务”导航，改为一行双按钮 `[+ 新建对话 Ctrl+N] [打开目录]`。`#workspace-select` 复用在“打开目录”上，始终可见、可聚焦（`main.js` 菜单动作）。`#conversation-new` 移到该行，点击和 Ctrl+N 仍打开 `#conversation-new-dialog`。
2. 收件箱去掉外框与重描边，改为扁平柔和层次；逻辑不变。
3. 顶栏单行：标题、所属工作区标签、权限轻标签；右侧只留历史搜索、查找、信息面板 3 个图标按钮。顶栏不再显示“准备就绪”“未连接工作区”等重复状态；左栏“当前任务”区块不再显示。模型连接异常入口移到输入栏。
4. 启动时没有工作区或当前对话为空时，信息面板默认收起。空态示例收敛为 4 张 2×2 卡片，副标题按短语换行，不出现单字孤行。
5. 主正文与输入栏最大宽度：左栏展开 720px；左栏收起、信息面板展开 860px；两侧均收起 980px；平滑过渡。
6. 输入栏改为悬浮圆角卡片；发送场景改为自定义胶囊弹出菜单，原 `#a9-tool-scenario` 保留为值来源并双向同步；快捷模型选择器改为胶囊外观；全局细滚动条。

### 3.2 必要验证

- Shell 全量 Jest（含 `a9-workbench-contract`、`a9-ux-overhaul`、`a9-75-ux-review`、`a9-startup-window`、`a9-background-refresh`、`a9-inbox-model`、`a9-70-office-ui-closure`）。新增行为测试，并对新增断言做负向对照。
- `node scripts/verify_integration.mjs --daily --runtime electron-node`、`tsc --noEmit`、`npm run docs:check`、`npm run verify:tools`、`git diff --check`。
- 发布测试 `a9-package` 与 `a9-batch2-package`（驱动与打包清单相关）。
- 视觉核对：本机 Chromium 渲染实际 `workbench.html`，1366×768、1280×760、1024×600，浅色与暗色。

### 3.3 停止条件

需要改 IPC、Preload、持久化、Core / Workspace / Runner、CSP 或安全策略；需要放宽字号、断点或 A9-16 四态；需要删除 A9-70 办公入口或 A9-72 收件箱能力时，停止并报告。

### 3.4 Batch 1 开发机证据（2026-12-08）

结论：`A9_82_BATCH1_DEVELOPER_VERIFIED`（仅开发机；Electron 22 / Win10 / Win7 实机 `NOT_PERFORMED`）。

- 改动文件：
  - Renderer：`workbench.html`、`a9-workbench.css`、`a9-workbench.js`。
  - 测试：新增 `a9-82-uiux-fusion.test.ts`（12 条）；调整 `a9-workbench-contract`（切片桩、A9-16 左栏高度预算按新结构重算）、`a9-batch2-contract`（切片桩）、`a9-ux-overhaul`（空态启动先打开信息面板再断言自动加载）。
  - 驱动：W37 驱动顶栏预期改为 `history-open / conversation-find-open / open-inspector`，并核对权限标签在标题区、左上双按钮可见。
  - 发布测试：`scripts/release/test/a9-package.test.mjs` 两处固定预期随结构更新（见下）。
- 未改：IPC、Preload、持久化、Core / Workspace / Runner、CSP、安全策略、发送门槛与写入槽位。
- 自动化：
  - Shell 全量 Jest（Node 20.17.0）：114 套件 / 2393 条全部通过。
  - 首轮发现 `a9-batch2-contract` 的 `syncComposer` 切片缺 `syncScenarioPicker` 桩（4 条），补桩后该文件 729/729。
  - `tsc --noEmit`、`npm run docs:check`、`npm run verify:tools`、`git diff --check` 通过；新增与修改文件 UTF-8 无 BOM、LF。
  - `verify_integration --daily --runtime electron-node`：退出码 0。
    - 6 个模块通过：gateway 373、workspace 805（另 2 跳过）、core 1000、runner 326、git-adapter 108、shell 61 套件 794。
    - 54 个依赖 better-sqlite3 的 Shell 套件因本机 Electron Node ABI 不匹配记为 `NOT_PERFORMED`（既有环境限制），已在 Node 20 全量 Jest 中执行。
  - 发布测试 `a9-package` + `a9-batch2-package`：首轮 124 条中 122 条通过。
    - 2 条为固定预期，随本批更新后单独重跑均通过。
    - WIN7-32 产物 CSS 合同：原断言“两个产品入口共用一行紧凑 `.product-nav`”，改为紧凑层 `.rail-quick-actions` 一行。
    - W40 R2 驱动摘要：确认 HEAD 摘要仍为原值 `98b93a45…`，差异仅来自本批 W37 顶栏预期 5 行；按 ADR-0401 先例登记新摘要 `71c63610…` 并注明 ADR-0403。
- 负向对照（逐项改坏生产代码，确认测试变红后还原）：
  - 已变红：不派发 `change`；打开目录不再取消隐藏；Esc 不阻止冒泡；有历史时仍收起信息面板；禁用时菜单不收起；宽度 860 改 900；引入背景模糊滤镜；紧凑高度双按钮撑到 120px；HTML 给打开目录加 `hidden`。
  - 基础高度预算余量：1366×768 下约 9 行，下限为 4 行。双按钮撑到 260px 仍剩 4 行（合法余量）；撑到 320px 时变红。
- 视觉核对：
  - 方法：本机 Chromium 154 无头渲染实际 `workbench.html`，配合预加载桩；Linux 无微软雅黑，回退 Noto Sans CJK。
  - 覆盖：1366×768、1280×760、1024×600（96 DPI，浅/暗），以及 1079×540、1024×608、819×480（125% DPI 等效）。
  - 均无横向/纵向页面溢出，无控制台错误。顶栏可见控件恰为 3 个，标题不截断；左上双按钮文字不截断（≥1200px 显示 `Ctrl+N`，以下隐藏）。
  - 空态与无工作区：信息面板收起；4 张卡片两两成行并完整落在输入栏上方；副标题按短语两行，无孤字。
  - 宽度：正文与输入栏宽度为 720 → 860（左栏收起、信息面板展开）→ 980（两侧收起）；≤1199px 左栏收起为 980。
  - 125% DPI 1079×540：7 条对话全部完整可见。胶囊菜单弹在按钮上方，不被输入区裁切。
  - 核对中顺带修正：
    - 输入栏下状态行未居中：`margin` 覆盖了 auto。
    - 正文因单侧滚动条槽右偏 4px：改为 `scrollbar-gutter: stable both-edges`。
    - 窄宽卡片描述孤字换行：改为单行省略，悬停 `title` 给全文。
- 残余风险：
  - 未在 Electron 22 / Chromium 108 与真实微软雅黑下渲染。`scrollbar-gutter: both-edges`、`::-webkit-scrollbar`、`appearance: none` 均为 108 已支持特性，但未实机目测。
  - 胶囊菜单打开时滚动输入区（极少见），菜单不随按钮移动；失焦、Esc、Tab、点外部或缩放窗口都会关闭它。
  - 既有问题，本批未改：
    - 变更卡片的“审阅”按钮仍是原生外观。
    - 1024 宽下“运行中”行标题被状态徽标截断，无省略号。
    - 两项均已在基线 `1c83ea8` 复现，留待 Batch 2 执行卡片一并处理。

## 4. Batch 2：思考强度切换 + 上下文占用环 + 生成速度 + 执行卡片

负责人 2026-12-08 确认 Batch 1 后下令“继续推进 Batch 2”。决策见 ADR-0404。

### 4.1 交付目标

1. 输入栏底栏左侧，在模型胶囊旁显示当前思考强度（如 `思考: 中 ▾`）。点击弹出轻量菜单，可切换 `关闭 / 低 / 中 / 高 / 自动`。切换复用设置抽屉 `#a9-provider-thinking`、`#a9-provider-effort` 的取值与 `a9.configureProvider` 保存链路。
2. 输入栏底栏右侧、发送按钮左侧显示上下文占用环：14px SVG 圆环加等宽百分比。点击弹出 Token 明细卡，显示已用/总窗口、Prompt、Completion。阈值三色：<70% 灰青，70%–89% 琥珀，≥90% 红色并提示新开对话接续。
3. 生成速度：流式输出时进度行显示 `● 生成中 · ~46.8 tok/s · 3.2s`；完成后速度留在该轮回复的元信息行。数字统一 `tabular-nums`。
4. 执行卡片：
   - 工具/步骤卡片折叠摘要，按需展开命令输出。
   - 目标绑定审批卡三段式：动作与目标绑定框 → 影响说明 → 主次按钮分离。
   - 信息面板突出“改动”与按轮检查点回滚。
   - 顺带修 Batch 1 遗留：变更卡片“审阅”按钮改为产品按钮样式；1024 宽“运行中”行标题加省略号。

### 4.2 数据合同（先于实现登记）

Gateway（`OpenAICompatibleProvider`，产品唯一 Provider）：

- G1 流式请求体增加 OpenAI Chat Completions 标准字段 `stream_options: { include_usage: true }`。现有 SSE 解析已接受 `finish_reason` 之后的仅 usage 帧（`choices: []`），响应仍是既有的 `usageReported` 与 `usage { promptTokens, completionTokens, totalTokens }`，类型不变。
- G2 兼容回退：带该字段的请求返回 HTTP 400/422，且脱敏后的错误摘要包含 `stream_options` 或 `include_usage`（不区分大小写）时，立即去掉该字段重发一次。这次重发不计入重试次数，共用同一总超时与取消信号；此后该实例不再发送该字段（重新配置模型会新建实例并重新尝试）。其他 400/422 仍不重试，只请求 1 次（既有合同）。重发失败按原分类抛出重发的错误。
- G3 不新增日志、遥测或持久化；usage 只有数字，不含内容。

Core（`A9AgentLoop`）：

- C1 Provider 端口响应类型补 `usageReported?: boolean`（Gateway 早已返回）。
- C2 新增可选配置回调 `onModelUsage(sample)`，每次模型请求成功返回后、执行工具前同步调用一次；回调抛错被吞掉，不影响 Turn。`sample` 字段如下：
  - `schemaVersion: 1`、`turnId`、`step`。
  - `reported`：本次 `usageReported === true` 且三个 usage 数字都是非负有限数。
  - `promptTokens`、`completionTokens`：仅 `reported` 时出现。
  - `estimatedOutputTokens`：对本次回复正文与工具调用名、参数做显示用估算，ASCII 每 4 字符计 1，其他每个码点计 1。它不是预算用的保守估算。
  - `generationMs`：从首个流式回调（含工具参数增量的空回调）到响应返回；没有流式回调时从发出请求算起。
  - `inputChars`、`budgetChars`：本次请求组装后的估算字符数与字符预算，即现有预算口径。
  - `contextWindowTokens` 与 `contextWindowSource`：`configured` 或 `default`；默认值为 128000。
- C3 由 `finalize` 发出的 `turn_completed` / `turn_failed` 事件，在本轮至少有 1 次模型响应时，`data` 增加 `usage` 汇总：
  - `schemaVersion: 1`、`steps`、`reportedSteps`。
  - `promptTokens`、`completionTokens`：最后一次上报的那一步。
  - `outputTokens`：各步上报的 completion 之和，仅在每步都上报时出现。
  - `estimatedOutputTokens`、`generationMs`：各步之和。
  - `inputChars`、`budgetChars`：最后一步。
  - `contextWindowTokens`、`contextWindowSource`。
  - 模型请求本身失败时，`turn_failed` 由原路径单独发出，不带汇总（该步没有响应）。
- C4 汇总随既有事件经 `recordToolEvent` 落库（先经 `redactForProjection`），不改表结构、不加迁移。

Runtime（`a9-agent-runtime.js`）：

- R1 `onModelUsage` 写入会话内存 `modelUsage`（最新一次），快照新增 `modelUsage`（无则 `null`）。不持久化，重启或切换对话后由 C3 落库的汇总接续。
- R2 快照新增 `liveGeneration { turnId, step, firstChunkAt, updatedAt, estimatedTokens }`，只在本轮运行中出现。`model_thinking` 开新的一步时重置；`model_chunk` 累加估算 Token；模型这一步返回后（说明、工具、审批、终态等事件）清空，工具执行期间不显示“生成中”。
- R3 快照推送节奏不变：`model_chunk` 通知仍为 600ms 节流，主进程合并仍为 150ms（ADR-0341）。实时速率 = `estimatedTokens / (updatedAt − firstChunkAt)`，随快照到达更新。Renderer 按 250ms 节流刷新显示：已用时长按本地时钟走，速率数字随数据更新，避免两次快照之间数值漂移。提示词要求“按 250ms 节流刷新实时速率”，这里落实为显示刷新；数据节奏沿用 600ms，以免 Win7 上快照重读次数增加约 2.4 倍。此偏差已写入 ADR-0404，负责人 2026-12-08 确认先按 600ms。
- R4 不改 IPC、Preload 白名单、CSP、持久化结构、审批与写入槽位。思考强度切换使用既有 `a9.configureProvider` 字段 `thinkingEnabled`（boolean/null）与 `reasoningEffort`（low/medium/high/null）；运行中、浏览历史、配置进行中或未配置模型时禁用。

Renderer 取数优先级：

- 占用环：
  1. 本对话最新的真实 usage：快照 `modelUsage.reported`，或事件中最新 `usage.promptTokens`。已用 = Prompt + Completion，总量 = `contextWindowTokens`；默认窗口注明“默认 128K”。
  2. 没有上报时，回退为字符预算：`inputChars / budgetChars`；尚无本轮请求时用恢复历史的 `includedChars / budgetChars`。明细卡明确标“估算（服务商未返回用量）”，Prompt / Completion 显示“未上报”。
- 速度：
  - 每步都上报时，定格为实测 `outputTokens / generationMs`，显示 `X tok/s`。
  - 否则用 `estimatedOutputTokens / generationMs`，显示 `~X tok/s`。
  - 流式期间一律为估算 `~X tok/s`（无中间 usage）。
  - 生成时长不足 200ms 或 Token 不足 1 时不显示速度。

### 4.3 必要验证

- Gateway：新增 include_usage 请求、usage 帧解析、点名 `stream_options` 的 400/422 回退一次并记忆、其他 400/422 仍只 1 次、取消不重发，均含负向对照。
- Core：`onModelUsage` 每步一次；汇总在上报、部分上报、未上报三种情况下的字段；回调抛错不影响 Turn。
- Shell：快照字段、Renderer 行为测试（思考菜单映射与禁用、占用环阈值与来源标注、速度格式、审批三段式、按钮样式）。另跑 Batch 1 所列 UI 合同测试与全量 Jest。
- `npm run test:local`、`verify_integration --daily --runtime electron-node`、`tsc --noEmit`（gateway、core、shell）、`npm run docs:check`、`npm run verify:tools`、`git diff --check`、发布测试 `a9-package` 与 `a9-batch2-package`。
- 视觉核对同 Batch 1 的分辨率与 DPI，并增加运行中、待审批、占用环三色场景。

### 4.4 停止条件

需要改 IPC、Preload 白名单、CSP、持久化表结构、审批绑定或写入槽位；Provider 回退需要放宽 400/422 不重试的通用合同；速率需要新增推送通道时，停止并报告。

### 4.5 Batch 2 开发机证据（2026-12-08）

结论：`A9_82_BATCH2_DEVELOPER_VERIFIED`（仅开发机；真实服务商 usage 帧、Electron 22 / Win10 / Win7 实机 `NOT_PERFORMED`）。

- 改动文件：
  - Gateway：`src/gateway/src/provider/openai-compatible.ts`（G1–G2）。新增测试 `a9-82-stream-usage.test.ts`（9 条）。
  - Core：`a9-agent-loop.ts`（C1–C3）、`token-estimator.ts`（`estimateDisplayTokens`）、`index.ts`（导出）。新增测试 `a9-82-model-usage.test.ts`（7 条）。
  - Runtime：`src/shell/product/a9-agent-runtime.js`（R1–R2）。新增测试 `a9-82-model-usage-runtime.test.ts`（3 条，真实 Runtime + 本地 SSE 夹具，夹具只在请求带 `stream_options` 时返回 usage）。
  - Renderer：`workbench.html`、`a9-workbench.css`、`a9-workbench.js`。新增测试 `a9-82-batch2-ui.test.ts`（30 条）；`a9-workbench-contract`、`a9-batch2-contract` 的 `syncComposer` 切片补 `syncThinkingPicker` 桩。
  - 文档：ADR-0404、决策索引、任务索引、本任务书。
- 未改：IPC、Preload 白名单、CSP、`installSessionPolicy`、持久化表结构与迁移、审批绑定与审计、写入槽位、安全策略；不新增依赖、配置项或系统权限。
- 自动化：
  - Shell 全量 Jest（Node 20.17.0）：首轮 116 套件 / 2425 条中 3 套件 4 条失败，均为与发布测试并行时的 CPU 争用时序问题：`a9-multiworkspace`、`a9-70-office-archive-runtime` 各 1 条 5s 超时，后者另 1 条为连带取消；`a9-lifecycle` F5 的后台进程写文件晚于检查点收集。单独重跑这 3 套件 320/320 通过；随后独占运行的 `npm run test:local` 中 Shell 116 套件全部通过。
  - `npm run test:local`（`verify_integration --daily`）：退出码 0，7 个模块通过：gateway 26 套件 / 382、workspace 45 / 805（另 2 跳过）、state 35 / 698、core 45 / 1007、runner 13 / 326、git-adapter 6 / 108、shell 116 / 2414（另 12 跳过）。
  - `verify_integration --daily --runtime electron-node`：退出码 0。6 个模块通过：gateway 382、workspace 805（另 2 跳过）、core 1007、runner 326、git-adapter 108、shell 62 套件 / 824。55 项依赖 better-sqlite3 的检查（state 模块与 54 个 Shell 套件）因本机 Electron Node ABI 不匹配记为 `NOT_PERFORMED`（既有环境限制），已在 Node 20 中执行。
  - `tsc --noEmit`（core、gateway、shell）、`npm run docs:check`、`npm run verify:tools`、`git diff --check` 通过；新增与修改文件 UTF-8 无 BOM、LF。
  - 发布测试 `a9-package` + `a9-batch2-package`：124/124 通过，无需更新固定预期。
- 负向对照（逐项改坏生产代码，确认测试变红后还原）：
  - Gateway：不回退；任意 400 都回退；回退后不记忆；请求体不带 `stream_options`。
  - Core：每轮不重置汇总；把占位 usage 当实测；终态事件不带汇总；回调抛错不吞。
  - Runtime：不累加实时估算；`onModelUsage` 未接线；空闲时仍透出 `liveGeneration`；工具执行时不清空 `liveGeneration`。
  - Renderer：“自动”发送 `false`；保存失败不还原表单；琥珀阈值 70 改 75；把未上报样本的占位 0 当实测；部分上报当实测速度；待审批时不禁用思考切换；工具组不显示失败数；Git 绑定移出目标框；估算百分比不带 `~`；工具执行中仍显示“生成中”速率；按钮去掉 `nowrap`。
  - 首轮有 2 条对照未变红并已补测试：占位 0（补“未上报样本带 0 仍按估算”用例）；待审批禁用（原对照改到了另一处同名代码，重新定位后变红）。
- 视觉核对：
  - 方法同 §3.4（本机 Chromium 无头渲染实际 `workbench.html`，预加载桩；Linux 无微软雅黑，回退 Noto Sans CJK）。新增运行中（流式/工具执行）、待审批、占用环三色与估算、思考菜单、浅/暗场景。
  - 覆盖 1366×768、1280×760、1024×600（96 DPI），以及 1093×614、1024×608、819×480（125% DPI 等效）。均无横向/纵向页面溢出、无控制台错误；底栏控件无重叠、不越界；菜单与明细卡完整落在视口内。
  - 审批卡三段在 819×480 下完整可见，拒绝与批准分处两端；思考胶囊在待审批时禁用。
  - 占用环 93% 为红色并给出“新开对话”；估算显示 `~42%` 与“未上报”。流式进度行 `生成中 · ~48.1 tok/s · 4.4s`，工具执行时不显示速率；完成后元信息 `1,186 tok · 46.9 tok/s` 或 `~46.7 tok/s`。
  - 1024 宽紧凑对话行：长标题省略号，“运行中”徽标完整；“审阅”为产品按钮样式；信息面板“改动”页签显示计数。
  - 核对中顺带修正：
    - 运行中底栏拥挤，“停止任务”折成两行、起草提示换行：按钮改为不折行不收缩；提示整段显示或整段隐藏；思考胶囊里的模型名先省略，900px 以下隐藏（`title` 保留全名）；“可写”标签右距 8px 改 2px，使 1366 下起草提示完整显示。
    - 明细卡“已用 / 总窗口”标签折行：卡宽 280px 改 320px，标签不折行。
    - 工具执行期间仍显示“生成中”：Runtime 在模型这一步返回后清空 `liveGeneration`，Renderer 在有待执行工具时不显示速率。
- 偏差：R3 所述 250ms 为显示刷新，数据推送仍为既有 600ms 节流（ADR-0404）。负责人 2026-12-08 确认先按 600ms，并下令开始 Batch 3。
- 残余风险：
  - 未接真实服务商：只用本地 SSE 夹具验证 usage 帧。不支持 `stream_options` 的服务商若返回错误信息里不点名该字段，会按原合同直接失败一次（只能靠错误分类提示），需要真实服务商矩阵确认。
  - 速率与 Token 估算为显示口径：中文按每字 1 Token、英文每 4 字符 1 Token，与各家分词器有偏差，界面以 `~` 标注。
  - 流式期间速率随快照约 600ms 更新一次，两次快照之间数字不动。
  - 切换服务商地址后，在下一次请求前占用环仍显示上一次请求的占用。
  - 未在 Electron 22 / Chromium 108 与真实微软雅黑下渲染；新增 CSS 只用 108 已支持特性（SVG `stroke-dasharray`、flex 换行裁切、`tabular-nums`），未实机目测。

## 5. Batch 3：同屏双对话分屏

负责人 2026-12-08 确认 Batch 2（速率数据先按 600ms）后下令开始 Batch 3。决策见 ADR-0405。

### 5.1 现状约束（先于实现登记）

- 后端只有一个活动范围：IPC 的 `registry.resolve(scope)` 要求 `workspaceId` 是活动工作区、`conversationId` 是该工作区的活动对话，否则返回 `A9_SCOPE_STALE`。快照、发送、停止、审批都只作用于活动对话。
- 非活动对话照常在后台运行（每个对话一个会话，各工作区各一个 Runtime）。Renderer 只能从工作区目录摘要读到它们的标题、活动状态、最近活动时间、是否持有写入槽位与草稿标记。
- 同工作区写入槽位由 Runtime 判定（`writeSlot`、`A9_WRITE_SLOT_BUSY`、`parallelReadOnly`），Renderer 只展示，不参与判定。

### 5.2 方案：焦点栏即活动对话（不改 IPC）

- 提示词的“焦点唯一”与后端单一活动范围一致：获得焦点的一栏就是活动对话，完整、实时、可操作。另一栏显示该对话失焦时的只读快照，加上来自目录摘要的实时状态行（运行中、待审批、待回答、已完成等）。
- 点击另一栏（标题、快照区或其输入框占位；标题与输入框占位是按钮，也可用键盘）即切换焦点：先保存草稿，再按现有流程激活该对话（同工作区 `activateConversation`，跨工作区 `activateWorkspace`）。成功后两栏位置不变，完整视图移到被点击的一栏，原焦点栏留下其快照与滚动位置。失败时两栏保持原状并提示。
- 审批、提问、停止、撤销、发送只在焦点栏可用；快照栏不可交互（指针与键盘都不进入快照内容），因此不会对未经作用域校验的对象操作，目标绑定审批不变。
- 不改 IPC、Preload、主进程、Runtime、持久化、CSP、审批与写入槽位；分屏状态只在 Renderer 内存，不落库。

### 5.3 交付目标

1. 入口：
   - 顶栏“分屏”按钮与 `Ctrl+\`：左栏保持当前对话，右栏打开副屏选择器（搜索框、最近活跃与其他工作区对话一键打开、`+ 在副屏新建对话` 走 `#conversation-new-dialog`）。
   - 收件箱对话行：悬停分屏图标、`Ctrl+点击`、行菜单“在副屏打开”。
   - 单条提醒气泡与待处理提醒面板：“在副屏查看”。
   - 未分屏时顶栏右侧仍为 3 个控件：“历史搜索”移到左栏搜索框右侧。分屏时焦点栏顶栏兼作该栏子顶栏，多出交换、最大化、关闭。
2. 双屏交互：
   - 焦点栏顶部 2px 强调色细线；信息面板与 `Ctrl+F` 跟随焦点栏，并标明绑定对象（如 `左屏 · erp-win7`）。
   - 左栏普通单击在焦点栏打开；该对话已在另一栏时改为切换焦点并轻闪其子顶栏，不重复打开同一对话。
   - 中间 1px 分割线可拖拽调比例（30%–70%），双击恢复 50/50；键盘可用方向键调整。
   - 每栏子顶栏：`⇄ 交换`、`□ 最大化本栏`、`× 关闭本栏`；关掉任一栏，另一栏成为唯一主屏。
3. 小屏与写入锁：
   - 窗口宽度 <1120px 进入双屏时收起信息面板并临时收起左栏，退出时恢复进入前的左栏状态；<800px 不提供分屏（只显示焦点栏）。
   - 异工作区双开标“独立并行”；同工作区双开时，不持有写入槽位的一栏在子顶栏标 `同工作区 · 排队/只读`，输入框不禁用，排队与只读查询沿用现有逻辑。

### 5.4 必要验证

- Shell：分屏状态转换（打开、选择、焦点切换、交换、最大化、关闭、失败回滚）、重复打开拦截、写入槽位标签、比例夹取与键盘、小屏收起与恢复、快照栏不可交互；顶栏控件仍为 3 个；Batch 1/2 所列 UI 合同测试与全量 Jest。
- `npm run test:local`、`verify_integration --daily --runtime electron-node`、`tsc --noEmit`、`npm run docs:check`、`npm run verify:tools`、`git diff --check`、发布测试 `a9-package` 与 `a9-batch2-package`。
- 视觉核对同前两批的分辨率与 DPI，增加双屏同/异工作区、选择器、最大化、窄窗自动收起场景。

### 5.5 停止条件

需要改 IPC、Preload 白名单、主进程或 Runtime 的作用域校验、写入槽位或审批绑定；需要让非焦点栏实时显示内容（须新增只读快照通道，属安全语义变化）时，停止并报告。

### 5.6 Batch 3 开发机证据（2026-12-08）

结论：`A9_82_BATCH3_DEVELOPER_VERIFIED`（仅开发机；Electron 22 / Win10 / Win7 实机 `NOT_PERFORMED`）。

- 改动文件：
  - Renderer：`workbench.html`（顶栏分屏按钮与焦点栏操作组、左栏历史搜索按钮、分割线、副屏栏、信息面板绑定标签、行菜单“在副屏打开”）、`a9-workbench.css`（文末 Batch 3 段）、`a9-workbench.js`（分屏状态与模块、行入口、提醒入口、`Ctrl+\`；在 `renderSnapshot`、`runConversationOperation`、`activateWorkspace` 各加一处挂接；`workbenchRoot` 在无 `querySelector` 的桩环境返回 `null`）。
  - 测试：新增 `a9-82-split-screen.test.ts`（18 条：4 条静态合同、14 条 vm 行为）。`a9-82-uiux-fusion` 顶栏用例改为分屏/查找/信息面板，并断言历史搜索在左栏。
  - 正式冒烟驱动：`a9-06-driver-entry.cjs` 的 `A9-W37-HEADER-AND-LABELS` 预期首个图标由 `history-open` 改为 `split-toggle`；`a9-package.test.mjs` 的 W40 驱动摘要随之更新并注明 ADR-0405。
  - 文档：ADR-0405、决策索引、任务索引、本任务书。
- 未改：IPC、Preload 白名单、主进程、Runtime、CSP、`installSessionPolicy`、持久化、审批绑定与审计、写入槽位、安全策略；不新增依赖、配置项或系统权限。
- 自动化：
  - Shell 全量 Jest 首轮（与发布测试分开运行）：3 套件 31 条失败。原因有两个：契约测试切片不含分屏模块（`appendConversationSplitButton` 未定义），`a9-w39-m4` 的桩 `document` 不支持 `.workbench` 选择器。另有顶栏预期 1 条。修正后全部通过（见下一条 `test:local` 中的 Shell）。
  - `npm run test:local`（`verify_integration --daily`）：退出码 0，7 个模块通过：gateway 26 套件 / 382、workspace 45 / 805（另 2 跳过）、state 35 / 698、core 45 / 1007、runner 13 / 326、git-adapter 6 / 108、shell 117 / 2432（另 12 跳过）。
  - `verify_integration --daily --runtime electron-node`：退出码 0。6 个模块通过：gateway 382、workspace 805（另 2 跳过）、core 1007、runner 326、git-adapter 108、shell 63 套件 / 842。55 项依赖 better-sqlite3 的检查因本机 Electron Node ABI 不匹配记为 `NOT_PERFORMED`（既有环境限制），已在 Node 20 中执行。
  - `tsc --noEmit`（core、gateway、shell）、`npm run docs:check`、`npm run verify:tools`、`git diff --check` 通过；新增与修改文件 UTF-8 无 BOM、LF。
  - 发布测试 `a9-package` + `a9-batch2-package`：124/124 通过（含更新后的 W40 驱动摘要）。
- 负向对照（逐项改坏生产代码，确认新测试变红后还原，12/12 变红）：不拦截重复打开；另一栏不标排队；比例下限 30 改 20；快照里的表单控件不禁用；激活失败后 `move` 不清；退出时不恢复左栏；左栏单击绕过分屏分流；焦点不移到另一栏；切换前不记快照；焦点栏无强调线；加 `backdrop-filter`；分割线 `aria` 范围改为 20–80。
- 视觉核对：
  - 方法同 §3.4（本机 Chromium 无头渲染实际 `workbench.html`，预加载桩扩展为两个工作区、可真正切换活动对话并带写入槽位）。覆盖 1366×768、1280×760、1024×600（96 DPI），以及 1093×614、1024×608、819×480（125% DPI 等效），浅色与暗色。均无横向页面溢出、无控制台错误，顶栏与子顶栏控件不越界。
  - 场景：打开选择器；同工作区与跨工作区副屏打开；点击快照栏切换焦点（回到原滚动位置）；交换；最大化与还原；方向键调比例到 35%；关闭焦点栏与关闭另一栏；左栏悬停图标、`Ctrl+点击`、行菜单（“在副屏打开”“切换到副屏”）；提醒面板“在副屏查看”。
  - <1120px（1024×600、1093×614、1024×608、819×480）进入双屏时左栏与信息面板收起，退出后左栏恢复；1366、1280 不收起左栏。
  - 核对中顺带修正：
    - 契约测试切片不含分屏模块：行入口函数移到收件箱行代码旁，无分屏状态时直接返回。
    - 每次快照都重设布局类：改为布局键不变时不触碰工作台节点。
    - 双屏下发送按钮掉到第二行：分屏时不显示按键说明。
    - 焦点栏顶栏过挤：同工作区/独立并行的说明只放在另一栏子顶栏，焦点栏只在需要排队时显示标签。
    - 819 宽下另一栏工作区标签被压成省略号：标签不收缩，先省略标题，标题按钮带完整 `title`。
    - 1024×600 下选择器“新建”被挤出可视区：搜索框与“新建”固定，只滚动列表。
    - 悬停分屏图标压住右侧时间：改占右下倒计时位（悬停时让出），单行紧凑行不显示。
    - 提醒面板“打开对话 / 在副屏查看”折成两行：面板 340px 改 380px，按钮不折行。
- 残余风险：
  - 另一栏不是实时内容：只显示失焦时的快照加目录摘要里的实时状态（运行中、待审批等）。后台对话的新输出要切换焦点后才看到。实时双栏需要新增按作用域的只读快照/事件通道，属 IPC 与安全语义变化，留待负责人决定（§5.5）。（负责人已决定，见 §5.7 与 ADR-0406。）
  - 快照栏里的图片与代码查看等依赖原节点的内容只是静态副本，若资源在切换后失效会显示为空白。
  - 分屏状态不落库：重启或刷新后回到单栏。
  - 双栏下每栏较窄（1366 宽左栏展开时约 567px），焦点栏顶栏在标题较长或需排队时换成两行。
  - 1024 宽左栏“对话”标签折成两行为 Batch 2 已有现象（提交 `eb86155` 同样存在），本批未处理。
  - 未在 Electron 22 / Chromium 108 与真实微软雅黑下渲染；新增 CSS 只用 108 已支持特性（网格 `order`、CSS 变量列宽），`inert` 与指针捕获也是 108 已支持的 DOM 能力；均未实机目测。

### 5.7 Batch 3 追加：另一栏实时只读（ADR-0406，2026-12-08）

负责人在 Batch 3 汇报后要求“另一栏做成实时”。这触及 §5.5 的停止条件（需改主进程作用域校验），因此先询问了唯一的安全取舍：只同工作区实时（不动主进程），还是同工作区与跨工作区都实时（放宽只读 browse 的 scope）。负责人选定后者，决策登记为 ADR-0406。

- 方案：
  - 主进程只放宽 `a9.conversation.browse` 一个只读动作：scope 可指向驻留的非活动工作区，`conversationId` 必须是该工作区当前的活动对话，并且每次读取都重新核对目录身份。Runtime 的目标归属核对、页大小上限与脱敏不变。其余动作仍只接受活动 scope；Preload、IPC 白名单、schema 版本与推送载荷不变。
  - Renderer 在另一栏显示最近 12 条请求/答复与进行中轮次的已保存过程（最多 40 条），复用 A9-57 的只读卡片，不带交付卡，内容不可交互，整栏点击仍是切换焦点。
  - 刷新：另一栏所在工作区的推送（纯模型分片与统计刷新除外）、目录摘要变化、读取 scope 变化。单个读取在途，期间的信号合并为一次后续读取，两次读取至少相隔 1 秒；栏不可见时只记待刷新，切换操作结束后自行补读。换目标或关闭分屏后迟到的回复丢弃；错误只显示固定格式错误码，保留快照或上次内容。
  - 逐字流式文本不显示（模型分片要到下一个事件才落库），审批、提问、发送、停止仍只在焦点栏可用。
- 改动文件：
  - 主进程：`a9-workspace-registry.js`（新增 `resolveBrowseScope` 并导出）、`a9-product-ipc.js`（只有 `a9.conversation.browse` 走它）。
  - Renderer：`a9-workbench.js`（实时只读段、`onSnapshotPushed` 在活动工作区过滤前路由、`buildBrowseFact` 加 `withDelivery` 参数、`splitClock` 可带秒、焦点切换后的滚动位置）、`a9-workbench.css`（`ADR-0406` 小段）。`workbench.html` 不变（实时视图复用 `#split-frozen` 容器）。
  - 测试：`a9-browse-history.test.ts`（原“外工作区 scope 一律 STALE”断言改为 Runtime 的 `A9_CONVERSATION_MISMATCH`；新增 ADR-0406 用例：驻留工作区只读可读、非活动对话 scope、目录移动、关闭后均为 `A9_SCOPE_STALE`，13 个其他动作仍拒绝外工作区 scope，读取不改变任何执行身份）；`a9-82-split-screen.test.ts`（快照注记改为“正在读取实时内容…”，静态合同把实时段单独锁定；新增 8 条 ADR-0406 用例）。
  - 文档：ADR-0406、决策索引、任务索引、本任务书。
- 自动化：
  - 相关套件：`a9-82-split-screen` 26/26，`a9-browse-history` 14/14。
  - `npm run test:local`（`verify_integration --daily`）：退出码 0，7 个模块通过：gateway 26 套件 / 382、workspace 45 / 805（另 2 跳过）、state 35 / 698、core 45 / 1007、runner 13 / 326、git-adapter 6 / 108、shell 117 / 2441（另 12 跳过）。
  - `verify_integration --daily --runtime electron-node`：退出码 0。6 个模块通过，shell 63 套件 / 850。55 项依赖 better-sqlite3 的检查因本机 Electron Node ABI 不匹配记为 `NOT_PERFORMED`（既有环境限制，含 `a9-browse-history`），已在 Node 20 中执行。
  - `tsc --noEmit`（core、gateway、shell）、`npm run verify:tools`、`npm run docs:check`、`git diff --check` 通过；发布测试 `a9-package` + `a9-batch2-package` 124/124 通过。新增与修改文件 UTF-8 无 BOM、LF。
- 负向对照（逐项改坏后确认测试变红再还原，20/20 变红）：去掉目录身份复核；去掉活动对话核对；所有动作都走放宽的解析；去掉迟到回复判定；不过滤模型分片推送；不过滤其他工作区推送；去掉节流；去掉单个在途；实时卡片带交付卡；不核对回复的对话 ID；最大化时仍读取；显示原始错误信息；不在过滤前路由推送；不合并已结束工具的开始记录；已终结轮次仍列过程；内容不变也重建；关闭分屏不清状态；切换操作期间不补读；scope 变化不触发重读；实时容器缺 `region` 角色。
- 视觉核对：方法同 §5.6，预加载桩增加按 scope 应答的 `browseConversation`、快照推送与“后台推进一步”。覆盖 1366×768（浅色、暗色）、1280×760、1024×600（125% DPI），场景为跨工作区与同工作区的运行中对话、推送后追加的工具结果与新步骤（停在底部时跟随）、读取失败回退到快照、点击实时栏切换焦点、焦点栏换对话而另一栏不变。均无横向溢出、无控制台错误，注记一行放得下。
- 残余风险：
  - 只到“已保存事件”级别：模型正在输出的文字要到下一个事件落库后才出现在另一栏；进行中轮次只列最近 40 条过程。
  - 读取成本：副屏刷新读取 12 条请求与最多 120 条事件。同工作区时焦点栏自己的事件也会触发。历史页查询的重复扫描在 §5.8 修复，Win7 低配机耗时为 `NOT_PERFORMED`。
  - 跨工作区读取依赖目录摘要里的 `activeConversationId`；若它与主进程不一致，读取返回 `A9_SCOPE_STALE`，显示错误码并在下一次信号时重试。
  - 未在 Electron 22 / Chromium 108 与真实微软雅黑下渲染；Win10 验收机、Win7 实机与正式门 A/B 为 `NOT_PERFORMED`。


### 5.8 合入前审核修复

- 从副屏新建默认目录对话时，输入区立即进入副屏，原对话保留在原栏。首条消息仍走既有默认目录创建流程。
- 副屏顶栏允许换行，交换、最大化和关闭按钮保持可见。长请求及答复随整个只读栏滚动。
- Gateway 为完整用量提供内部标记，Core 仅以有效的完整计数生成界面实测样本。历史用量加载后刷新占用环。实时速率累加分片后统一取整。
- 历史分页使用 SQLite 连接内的临时请求索引。最多缓存 16 个会话。首次读取或其他连接写入后重建该会话索引，本连接的写入随事务更新。按页读取沿用既有对话归属校验、顺序和游标，数据库文件的表结构与版本保持原值。
- 开发机证据（基线 `a5acddac…` 的本地工作树）。Linux Electron 22.3.27 夹具通过副屏默认目录首发、819px 窗口下 30% 窄栏和长答复滚动检查。Chromium 夹具确认历史占用无需手动刷新。SQLite 3.43.1 的 5,000 轮夹具中，12 条历史查询的中位耗时从 14.95ms 降到 0.24ms，首次建立临时索引并读取耗时 6.65ms。
- 日常回归首轮有两项 `FAIL`。Gateway 总超时用例先触发空闲超时，独立复跑 Gateway 全部 382 项为 `PASS`。Shell 历史搜索夹具在快照初始化临时索引前采集写入计数，修正采样顺序后，受影响的 9 套件共 219 项为 `PASS`。
- A9-52 的工作区用量统计继续按既有口径计入部分 usage。冷读取仍需建立会话索引。Win10 验收机、Win7 实机与正式门 A/B 为 `NOT_PERFORMED`。
- 修复核对（基线 `28c43ff…`）。新增两处修正：从副屏起草默认目录对话、首条消息发出前回到原对话（点击原栏、最大化原栏或从列表打开）时，焦点移回原栏、草稿栏回到选择列表，不再出现同一对话占两栏；起草期间没有快照，原栏不显示状态，不再误报“已不在活跃列表”。
- 核对证据。历史分页新旧查询在 40 组随机数据上逐页一致，数据含重试、中断与坏请求、仅有检查点的任务、旧记录、同时间戳并列，以及本连接写入、回滚和其他连接的增删改。5,000 轮基准中旧查询 77.9ms，新查询常态 0.26ms、首次 11.7ms，每条事件写入多 0.01ms。逐项撤回 `28c43ff` 修复的 18 项负向对照中，单测拦住 13 项；临时索引的失效判断、同时间戳边界、任务内最新检查点与更新触发器 4 项只由随机对拍拦住；两处 CSS 修正没有自动化测试，以截图核对。本次两处修正的 6 项负向对照均由单测拦住。
- 残余风险补充：其他连接把已有事件改挂到另一会话时，临时索引重建会因主键冲突失败，产品只经单一宿主连接插入和删除事件，不走此路径；临时表可能落到系统临时目录，Win7 未测；工作区名或标题很长时副屏顶栏换行，与焦点栏顶栏不等高；默认目录新草稿仍显示上一对话的占用环（修复前已存在）。
- 第二轮审核（基线 `68b3158…`）六项均复现属实，已修正。同工作区切换、新建、归档前草稿保存失败时停止操作，保留输入并提示重试（自 `6520f42` 起即存在，不限分屏）。默认目录新对话首条消息发出前输入框有内容时，切到任何对话（点击或最大化原栏、从列表或提醒打开、打开目录）和再次选择“不选目录”均拒绝并提示，清空输入框后照常切换。占用环总窗口取样本记录的窗口，改设置不重算旧样本，卡片说明新窗口在下一次请求后生效。未打开工作区时“在副屏新建对话”选择本地目录，新对话落在所点一侧。另一栏已开着待审批或待回答的对话时点击该行，切换后定位到卡片，旧滚动位置不再覆盖定位。另一栏换目标时旧目标读取未返回，新目标排队，旧读取结束后再读，同一时刻至多一笔在途。
- 第二轮证据。新增 5 项定向用例，并在迟到回复用例中补在途断言。逐项撤回修复的 15 项负向对照均由单测拦住。Chromium 夹具核对：占用环卡片在 1366×768、1280×760、1024×600 及 96、125% DPI 下说明完整无截断；默认草稿拒绝提示在 1366×768、1024×600（125% DPI）下的横幅和对话框内可见；1366×768 下无工作区时副屏新建落在右栏，另一栏待审批行切换后卡片居中闪烁，旧代码对照分别落在左栏、不定位。残余：旧目标读取若一直不返回，新目标也一直等待，与同一目标在途时一致，宿主读取为同步 SQLite 查询；换目标后首读不受 1 秒间隔限制；默认草稿拦截只提示，不提供确认后丢弃。
