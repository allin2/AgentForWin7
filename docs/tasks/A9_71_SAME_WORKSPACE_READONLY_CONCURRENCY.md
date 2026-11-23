# A9-71 — 同目录一写多只读并行对话

```text
Status: APPROVED_FOR_IMPLEMENTATION
Task Type: PRODUCT_EXPERIENCE
Target Branch: main
Source Baseline: 0f0c07f8（草稿与批准基线，含本地既有未提交修改）
Phase-Gate: A9_71_DEVELOPER_VERIFIED
Win7-Validation: NOT_PERFORMED
Decision: ADR-0357（Accepted）
```

## 1. 结论与目标

负责人于 2026-11-16 明确回复“批准甲”，授权在本地 `main` 实现 **A9-71（同目录一写多只读并行对话）** 并按 **ADR-0357** 执行，状态为 `APPROVED_FOR_IMPLEMENTATION`。
此次授权涵盖方案设计、代码实现、普通 bug 修复、开发机测试（`state`、`shell`、真实 Electron 22 集成链路、`docs:check` 与相关依赖检查），不变更既有已验收候选或安全红线；Win7 实机窗口、正式门 A/B、公开推送与发布均须后续逐次报批。

目标是解决“目录 X 已有任务执行时，用户无法在同一目录 X 内新开或切换到另一条对话进行代码阅读、架构问答、方案梳理或撰写下一条草稿”的阻断（当前报错 `A9_CONVERSATION_BUSY`）。同时守住 Windows 7 SP1 x64 的 `MAX_PATH` 限制、NTFS 文件句柄独占锁特性、非 Git 目录兼容以及整轮 Checkpoint / 整轮 Undo 的单写基线安全合同。

## 2. 需求范围（FR-01～FR-06）

| 编号 | 需求项 | 核心规则 | 代码影响点（初步定位） |
|---|---|---|---|
| **FR-01** | 会话执行态按 `conversationId` 独立 | 同一工作区共享目录身份、跨进程写锁（`a9_workspace_locks`）与 `A9WorkspaceService`；每个打开或运行中的对话独立持有一份历史恢复状态、消息投影、草稿、FIFO 队列、问询状态、停止控制与取消信号；切换查看同目录另一条对话不中断或暂停原对话 | `src/shell/product/a9-agent-runtime.js`、`src/shell/product/a9-workspace-registry.js` |
| **FR-02** | 单写多只读与禁止静默降级 | 同一工作区同一时刻最多 `1` 条对话持有**写槽位**（writer lease）；只要该对话在执行 `full_access` 轮次、等待审批、等待回答或持有未确认清理的托管后台进程，写槽位即被锁定。其他同目录对话并行运行时工具面严格限制在 `PermissionMode.READ_ONLY`（仅 `list`、`read`、`search`、`read_image`、`document_read`、`document_inspect`、`read_process_output`、`update_plan`、`ask_user` 及只读 Git 查询；不注册写文件/Shell/写文档工具，不冻结工作区基线）。在 `full_access` 对话发送请求而同目录写槽位已被占用时，必须显式拒绝并提示冲突原因，**禁止静默降级为只读执行** | `src/shell/product/a9-agent-runtime.js`、`src/core/src/a9-tools.ts` |
| **FR-03** | 按对话持久化执行模式（兼容旧库） | 工作区继续保留默认模式（`a9_workspaces.permission_mode`）；在 `a9_sessions.metadata_json` 中增加版本化对话模式覆盖字段（`modeOverride`，`version=1`），不升级 `A9_SCHEMA_VERSION`，不新增表或列；老版本仍可打开同一数据库。当同目录写槽位已被另一会话占用时，用户在 `+` 入口选同一目录新建对话直接建为 `read_only` 并行会话（口径 Q1）；原写对话释放写槽位且该只读对话自身空闲时，允许用户手动切回 `full_access`（口径 Q2） | `src/state/src/a9-persistence.ts`、`src/shell/product/a9-product-ipc.js` |
| **FR-04** | 界面可辨识性与单对话停止 | 左侧栏同一工作区下可并存多条“运行中 / 待回答”行；对话顶部与撰写区明确标明当前对话是**可写**还是**只读并行**（并提示当前写槽位占用者，支持一键跳转）；单对话停止仅取消该 `conversationId` 的请求；关闭工作区或退出应用必须安全终止并清理该工作区下全部会话实例 | `src/shell/product/renderer/workbench.html`、`src/shell/product/renderer/a9-workbench.js` |
| **FR-05** | 重启恢复零重放边界 | 每条对话独立保存 DPAPI 草稿与队列状态；重启后沿用现有安全规则——所有中断轮次标记为中断、所有队列暂停、**绝不自动重放请求或写入**；工作区级 `a9_workspace_conversation_state.active_session_id` 继续记录最近查看会话以保持兼容 | `src/shell/product/a9-agent-runtime.js`、`src/state/src/a9-persistence.ts` |
| **FR-06** | 全局资源与默认目录守卫 | 维持最多 `8` 个驻留工作区上限及全应用并发保护；`a9.workdir.start` 创建的自动默认目录（ADR-0323）继续保持与单一对话 1 对 1 绑定，不在自动目录下叠加多对话 | `src/shell/product/a9-workspace-registry.js` |

## 3. 明确排除范围（本任务不做）

1. **不做同物理目录多写者并发**：不允许同一目录下两条对话同时调用写入工具、运行 Shell 命令或并行持有后台写进程。
2. **不做 Git Worktree 自动派生与合并**：多路并发写代码的 Git Worktree 方案留待后续独立立项，不在本任务实现。
3. **不做跨会话磁盘快照隔离**：只读并行对话读取的是磁盘当前实时状态；若读取恰好撞上写对话或外部进程对某文件的 Win7 独占句柄锁，按已有结构化读取错误返回并交由模型/用户重试。
4. **不更改模型连接配置作用域**：Provider 配置继续保持全应用共用，修改前须确保全部工作区与全部对话均处于空闲状态。

## 4. 已确认口径（2026-11-16 UTC，选项甲批准）

| 编号 | 事项 | 已批准口径 |
|---|---|---|
| **Q1** | 同目录写槽位占用时 `+` 新建行为 | 直接新建为 `read_only` 并行对话，界面显式标明只读并行及占用者 |
| **Q2** | 原写对话空闲后是否允许切换回可写 | 允许；在写槽位空闲且原只读对话自身空闲时，由用户手动切换为 `full_access` |
| **Q3** | 全应用在途模型请求并发上限 | 从现行 `2` 路放宽至 **`3` 路**（支持同目录 1 写 + 2 只读或跨工作区并行）；Win7 实机峰值内存与句柄待后续窗口复核 |

## 5. 建议实施与验证路径（批准后执行）

1. **前置评审**：经负责人审阅批准本任务书及 [ADR-0357](../DECISIONS.md#adr-0357-a9-71-同目录一写多只读并行对话模型与持久化边界)（由 `Proposed` 转为 `Accepted`），确定 Q3 上限与目标分支后进入 `APPROVED_FOR_IMPLEMENTATION`。
2. **开发机最小验证链路**：
   - `state` / `shell` 单元测试：会话模式覆盖持久化与老库兼容、写槽位抢占与释放、禁止静默降级、仅停止单只读会话不影响写会话、重启零重放。
   - 真实 Electron 22 集成链路（本地回环 SSE）：同一目录下对话 A 运行 `full_access` 写文件并挂起 → 同目录新建并运行对话 B（`read_only`）读取磁盘文件且区间重叠 → 验证 A 期间 B 调用写工具被拒绝 → 停止 B 不影响 A → A 完成释放写锁后 B 可显式切为 `full_access` 并完成写入与整轮 Undo。
3. **独立审核与 Win7 实机验证**：完成一轮独立只读审核，并在 Win7 SP1 x64（普通 `agent` 账户、Medium 完整性、真实 DPAPI 与 D-013 并发写 + 只读读取独占句柄测试）经负责人逐次批准窗口后复核内存、句柄与零残留。

## 6. 第二轮审核问题修复（2026-11-20 UTC）

本轮在已有 A9-71 工作树上修复。实际分支为 `box/a9-70-p1b-handoff`，基线为
`dc49e98108892cca8c3deb69c0d2a384000592a5` 加审核时的未提交修改。证据绑定本轮文件哈希与运行记录。

- 发送、队列、继续任务及审批和问询恢复都绑定发起会话。事件、模型片段、终态、草稿和写工具目录沿用该会话身份。Core 在不同 Loop 的同一时钟刻度生成不同轮次 ID。
- Full Access 轮次、继续、两种 Undo 和桌面技能安装共用写槽守卫。Undo 在异步校验期间保留槽位。清理未确认的托管记录阻断工作区写入。各会话独立维护文件读取基线，工作区共用 checkpoint 管理器。
- 模式覆盖提交到 SQLite 后立即应用于会话。Q2 按目标会话和写槽判定，允许另一条只读轮次继续运行。Provider 配置沿用 §3 的全应用空闲门禁，各会话的历史缓存执行同一端点边界。
- 活跃行可切换，归档行进入只读浏览。写槽提示支持跳转到占用会话。Stop 与按钮使用同一会话的进程集合。工作区关闭负责全部会话的取消和清理。

**开发机证据。** 审核基线复现了历史恢复期间的权限串用、事件与审批串会话、队列改写前台、模式陈旧及写槽绕过。另用真实文件复现了共用读取基线导致的外部编辑覆盖。修复后，Apple Silicon macOS 的真实 Electron 22.3.27 搭配本地 SSE 和 SQLite 完成 **5/5** 项集成检查。A 写入与 B 只读请求重叠。B 的越权写调用未改变夹具文件。停止 B 后 A 完成。B 随后转为可写并执行 Undo，恢复了 A 的文件字节。退出后 SQLite 完整性为 `ok`，活动任务、轮次、运行及工作区锁均为 0。

Shell 日常集合 88 套件共 1775 项通过，含提示文案断言更新后的单套件重跑。12 项正式验收判定器穷举用例为 `NOT_PERFORMED`。Core 933 项、State 436 项、Workspace 678 项通过。原始日志与文件哈希见 `outputs/a9-71/review-round2-repair-20261120T150916Z/RESULT.json`。

本轮证据等级为开发机。修复后的独立复审、Win7 实机、打包、正式门 A/B、推送和发布均为 `NOT_PERFORMED`。

## 7. 独立复审问题修复（2026-11-20 UTC）

开发机已修复独立复审指出的 3 项 P1 和 1 项 P2。实际分支为 `box/a9-70-p1b-handoff`，基线为
`dc49e98108892cca8c3deb69c0d2a384000592a5` 加 §6 的 29 个审核输入文件。本轮开始前逐项复核了文件哈希。

| 复审项 | 修复 |
|---|---|
| P1 · 对话切换 | 问询、审批、继续任务和相关队列操作按会话保存进行中状态。迟到回复只清理所属请求，同一对话切回后仍能看到正确的忙状态。 |
| P1 · 冷启动问询 | Provider 空闲门禁检查已保存的未答问询。显式关闭持有工作区锁的 Runtime 时，从 SQLite 查找未加载问询，并在一个事务内记录取消、轮次终态和 checkpoint。 |
| P1 · Q2 | 同目录有其他活跃对话时，继承 Read Only 的空闲对话也可在写槽位空闲后显式转为 Full Access。设置保存到该对话。 |
| P2 · 侧栏投影 | 跨工作区行和项目选择器计数读取各自会话的状态。 |

**开发机验证。** 同一组 8 个定向用例在修复前按预期失败，修复后全部通过。另验证了取消写入失败后可重试，以及关闭未持有工作区锁的视图时保留其他持有者的问询。Shell 88 套件共 1797 项通过，含更新 Renderer 测试夹具后的 704 项单套件复跑。State 33 套件共 436 项通过。

真实 Electron 22.3.27 同目录回环通过 6 项。新增链路通过实际问询卡回复两条对话，在 A 完成时验证 B 仍在运行。跨工作区回环通过 10 项，包含关闭和重启零重放。首轮跨工作区测试在已禁用行按钮上检查命中，后续夹具改为检查其实际右键入口。两次最终运行的 SQLite 完整性为 `ok`，活动任务、轮次、运行及工作区锁均为 0。

日志、源码哈希和首轮失败见 `outputs/a9-71/review-round3-repair-20261120T160820Z/RESULT.json`。本轮修复后的独立复审、Win7 实机、打包、正式门 A/B、提交、推送和发布为 `NOT_PERFORMED`。

## 8. 云端接续基线

本地开发机独立复审已完成。GPT-6.2 Sol high 核对了 §7 清单中的 34 个输入文件，确认上一轮 4 项修复均通过。复审结论为 P0=0、P1=0、P2=0。
独立复跑使用真实 SQLite、Runtime、IPC 和 Renderer VM。多工作区及历史浏览 55 项、Workbench 82 项、State 持久化 59 项、生命周期和相邻合同 160 项均通过。
§7 的 Electron 22 同目录 6 项和跨工作区 10 项记录为 `INHERITED_EVIDENCE`。复审未重跑 Electron 22。

负责人要求同步进展和待办到 `staging`，供云端接续开发。接续分支为 `box/a9-71-cloud-handoff`，基于 `dc49e98108892cca8c3deb69c0d2a384000592a5`。
纳入分支的 27 个源码和测试输入逐文件匹配 §7 证据清单。原清单 SHA-256 为 `6bf277c573e7208ec3f286ed64680d351671dd6d4a05564baa14ecc5a12c76e9`。
原始日志保存在开发机的忽略目录 `outputs/a9-71/`。本节记录复审结论和证据范围，供云端独立复验。

接续工作树直接通过七模块编译、Shell 定向 137 项、State 持久化 59 项和文档检查。首轮 macOS 嵌套临时目录使 A9-70 配对转移夹具触发 `A9_TRANSFER_PATH_TOO_LONG`。
改用短系统临时目录后，相同源码、同一测试及断言全部通过。云端引用 [日常验证入口](../../scripts/README.md#本地构建与验证) 并以当轮运行结果为准。

现有交接分支 `staging/box/a9-70-p1b-handoff` 的 `1eccd239…` 修改了 Runtime 和 Renderer。该提交保留于原分支。接续分支沿用已复审源码。
合入其他分支时，用目标分支的任务身份核对 ADR-0340 编号冲突，并复验相交的 Runtime 和 Renderer 链路。

后续功能及验收判据见[收件箱与提醒规划 §7](../plans/A9_INBOX_REMINDERS_AND_SAME_WORKSPACE_CONVERSATIONS.md#7-云端接续待办)。
Win7 实机、产品打包、正式门 A/B 和公开发布仍为 `NOT_PERFORMED`。

## 9. 主线集成

负责人要求解决冲突并合入本地 main。基线为 8ec0174b…，交接输入为 8e8caa57…，随其后继收件箱分支 76affa21… 接入。
接续决定见 [ADR-0357](../DECISIONS.md#adr-0357-a9-71-同目录一写多只读并行对话模型与持久化边界)，原分支决定为 ADR-0340。

执行态、工具模式、审批审计及恢复上下文均绑定会话。跨进程锁、托管进程归属和 Phase C 失败阻断仍由 State 与共享工作区锁处理。
本地合入的开发机验证见[收件箱任务主线集成](A9_72_INBOX_REMINDERS.md#11-主线集成与验证)。
