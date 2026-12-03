# 任务书索引

## 当前工作与待批准任务

依据 ADR-0290。当前实施入口只在“当前工作与待批准任务”分区。
已确认范围记录为 APPROVED_FOR_IMPLEMENTATION；在所记实际分支和行为边界内连续交付，不逐文件请批。
历史合同保留原状态与未关闭义务；不构成当前实施授权，也不改判原候选。
任务书路径保持稳定，不通过移动文件表达生命周期。

### 跨平台 CI 目录身份与配对传输修复

本批次为 `APPROVED_FOR_IMPLEMENTATION`。负责人以“按照c推进”批准方案 C，指令由协调者转达。
实际分支为 `fix/ci-workspace-win-macos-identity-transfer`，基线为 `main` 的 `9d4802a3…`。
缺陷来自托管 GitHub Actions 运行 `46839271033`（绑定 `9d4802a3…`）的 macOS 与 Windows 作业。

| 交付 | 行为边界 |
|---|---|
| `directory-identity.ts` 目录锚点按 64 位精确身份比较，见 [ADR-0383](../DECISIONS.md#adr-0383-目录锚点与配对传输事实使用精确-64-位文件身份)。 | 保留 `dev`、`ino` 数值字段。错误码 `DIRECTORY_IDENTITY_CHANGED` 不变。 |
| `a9-office-transfer.ts` 文件事实使用 64 位身份与纳秒时间戳，发布期间不对双硬链接叶节点做规范路径解析。 | 临时链接清理后执行完整叶路径复核。旧格式回执摘要仅在 ADR-0383 条件下接受。其余错误码不变。 |
| `a9-checkpoint-hardening.test.ts` 修正 macOS 临时目录规范化和 Win32 `..` 折叠前置断言。 | 不放宽 `CheckpointManager` 拒绝未规范化路径的断言。 |
| `a9-70-office-transfer.test.ts` 补充 64 位身份、发布期叶路径和旧回执摘要回归。 | 不改其他用例的判据。 |

不包括：`src/workspace/` 之外的模块、`TransferReceipt` 结构与 `schemaVersion`、checkpoint Schema、`authority.cjs:280` 与开发通道到期时间。
必要验证为 `docs:check`、`verify:tools`、Workspace 定向回归、Electron Node 兼容门禁、`test:local` 和 `verify:release`。
`workspace` 之外的模块因本批次字段变化失败时停止修改并报告。范围外动作等待负责人授权。
Gemini 4 Neon（`high`）R2 独立只读复核裁定 `PASS`（`P0=0`、`P1=0`、`P2=0`，关闭 `P1-1`/`P2-1`/`P2-2`），绑定代码提交 `7954287e…` 与文档提交 `3dc48843…`（Linux x64 开发机 Node `20.17.0` 与 Electron `22.3.27` / Node `16.17.1`）。
已按负责人方案 C 授权（“按照c推进”）快进合入本地 `main`。私有 `staging/main` 托管 CI 运行 `46855477550`（`587e7b95…`）中 Ubuntu 文档工具、`macOS`（含 Electron 22 / Node 16）均 `PASS`；Windows 第 1 轮中 `a9-checkpoint-hardening.test.ts` 与 `a9-70-office-transfer.test.ts` 均 `PASS`，仅既有 `a9-66-67-directory-identity.test.ts:342` 触发 5 秒 NTFS 超时，`--failed` 重跑（第 2 轮）后 **`PASS`**（Windows 三模块全通过）。后续 Win7 实机验证将由本地 macOS 宿主机在负责人授权新 `DEV_CHANNEL` 截止时间与 ADR 续期后开展；公开 `origin` 推送、Win10 验收机、Win7 实机与正式门 A/B 均为 `NOT_PERFORMED`。

| 提交 | 内容 | 开发机结果 |
|---|---|---|
| `ae95bf6c…` | 范围登记与 ADR-0383。 | 文档提交，无代码改动。 |
| `5f6a5dc9…` | Workspace 修复、两处测试前置修正与 6 项新增回归。 | 两个定向测试文件共 126 项 `PASS`、1 项跳过。六项验证见 [STATUS 的本批次记录](../STATUS.md#跨平台-ci-目录身份与配对传输修复)。 |
| `7954287e…` | 修复 R1 P1-1/P2-1：`assertAnchor` 强制成对精确字段校验并补充单测；旧格式根摘要回归固定 `source`/`target` 模拟 `dev`/`ino`。 | Workspace `788` `PASS`/`2` 跳过，Electron 22 Node 16 `788` `PASS`/`2` 跳过，`verify:tools` 5 条命令 `PASS`。非 Workspace 模块复跑与正式发布门本次为 `NOT_PERFORMED`。 |
| `3dc48843…` | 关闭 R1 P2-2 哈希笔误并绑定 `7954287e…` 验证数据。 | R2 独立只读复核 `PASS`（`P0=0`/`P1=0`/`P2=0`）。 |
| `7ad02a20…` | 修复 `a9-70-office-transfer.test.ts:579-580` 高位 `ino` float64 `+1` 舍入断言（不改产品源码）。 | 开发机 Node 20 与 Electron 22 / Node 16 定向测试 `52 PASS / 1 跳过 / 0 FAIL`。 |
| `587e7b95…` | 补录 CI `#46853533216` 与 `7ad02a20…` 状态文档并触发私有 `staging/main` 复验。 | 托管 CI `#46855477550` 三平台全 `PASS`（Ubuntu、macOS 含 Electron 22 / Node 16、Windows `--failed` 第 2 轮）。 |

### Staging 1319c146 的 Win7 开发级定向验证

负责人已按 ADR-0384 签发本轮范围，状态为 `APPROVED_FOR_IMPLEMENTATION`。产品基线为 `1319c14634482ae18514f300e86a99b1935e5320`，工具分支为 `dev/a9-staging-1319c146-channel`。目标窗口截至 `2026-12-02T15:00:00Z`。

本地构建一次开发包，核对锁定原生输入、包清单和包内入口。使用普通 `agent` 会话，验证写入及 checkpoint 撤销、配对传输及撤销和重启恢复。真实外部产品模型请求预算为零。结果通过 Win7 开发通道回收，等级为 `DEV_CHANNEL`。

目标机首轮只读前检确认开发根 34,181,783,978 字节，C 盘可用 846,172,852,224 字节，Alpha.10 有 4 个进程。等待该应用正常退出，再复核原 holder 记录、进程、任务和解包状态。目标主机、权限、包身份或容量条件失败时停止派发。正式门 A/B 与发布为 `NOT_PERFORMED`。

本地运行标识为 `7f7c46c2-e5c6-4950-88e2-6c89e65d8533`。开发包以 A9-78 PDF r2 开发锁构建，ZIP 哈希为 `f738a6e66eda4301648d0474d35f4d173436c048288e11fce905e256f926725d`，清单哈希为 `c7e9fd3c6d46fd08e9471eed98cbdf2ea7687b42b3b614f78d5f3842f96526a9`。证据位于本机 `outputs/win7-dev/a9s1319-20261202/`。前两次构建分别由原生锁不匹配和缺少锁定 office-lite 依赖被拒绝，原始日志保留。

开发机通道用例 48/48 通过。Win7 的 PowerShell 5.1 通过只读脚本解析、holder、期限和 37 GB 范围核验。Alpha.10 正常退出后，Win7 只读前检确认相关进程和任务均为零，普通 `agent` 会话为 Session 1，原锁仍符合 ADR-0384。单次锁交接已执行，记录见 `outputs/win7-dev/a9s1319-20261202/handover-result.json`。本轮由 Claude Code 与 DeepSeek V4 Flash 执行，在候选上传阶段 `HALTED`。Win7 普通用户产品运行和产品收尾为 `NOT_PERFORMED`。

Claude Code 与 DeepSeek V4 Flash 交付原始候选外驱动 `c5c57232…`。开发机复现原驱动的绑定入口引用缺失和开发包准入失败。修订驱动 `54a9b8b0…` 绑定实际 A9-78 开发锁、原生 helper、`1319c146…` 的 74 个产品原文件和 4,861 个包清单文件。开发机验证包含完整 ZIP 闭包、固定 15:00 UTC 截止边界和回环夹具状态机。修订驱动、绑定及启动准备脚本位于 `outputs/win7-dev/a9s1319-20261202/driver-r2/`。Win7 PowerShell 5.1 只读语法检查通过。执行入口为同一证据目录内的 `execute-approved-run.mjs`，绑定本轮开发包、驱动和 15:00 UTC 窗口。

单次运行首败为 SFTP 上传 `TRANSPORT_FAILED`。传输动作 `a8a766eb…` 退出 124，观察到 SIGKILL。开始于 13:00:48 UTC，结束于 13:12:01 UTC。窗口预算按 200,000 字节每秒计算为 649 秒。目标端只收到 63,995,904 / 129,608,348 字节，按整个传输动作平均为 95,029 字节每秒。该暂存段 SHA-256 与本地 ZIP 同长度前缀一致。吞吐偏低的底层原因仍为 `UNKNOWN`。保留原始首败和暂存段。

目标机只读收尾确认候选 ZIP 与就绪标记均未生成，解包活动标记不存在。开发根相关进程与任务均为零，holder `a9s1319-20261202` 的调用令牌为空。本轮没有第二次派发。记录见 `execution/execution.jsonl`、`transfer-recovery-check.log` 与 `transfer-prefix-check.json`。

续跑范围由 ADR-0385 签发，状态为 `APPROVED_FOR_IMPLEMENTATION`。新 run 为 `020f1e26-baf2-4602-a105-e1d899df3771`，沿用原截止时间、产品包和 DEV_CHANNEL 范围。首败证据保留。

续跑 `020f1e26…` 于 14:10 UTC `HALTED`。在 Win7 开发通道中，原 ZIP 的 129,608,348 字节通过 en0 同网段上传，SFTP 动作用时 430.7 秒。ZIP SHA-256 和解包后 4,862 个文件核验通过。绑定及配置上传通过。启动器准备返回 `PATH_OUTSIDE_ROOT`，普通 `agent` 产品运行、写入、checkpoint 撤销、配对转移及撤销、重启恢复和产品后飞行均为 `NOT_PERFORMED`。14:13 UTC 只读终态显示开发根内零进程、零任务、无解包活动标记，原 holder 的调用令牌已释放。

14:21 UTC 在 Win7 PowerShell 5.1 中，用失败动作所携带的精确脚本做只读对照。子函数的 PowerShell 自动变量 `$input` 遮蔽脚本作用域里的包根路径，使首个启动文件被解析到 C 盘根，按设计触发 `Safe` 拒绝。候选外脚本用 `$inputPackageRoot` 作为包根变量。修订后 81 个启动文件的源路径和 SHA-256 均匹配，越界路径对照仍被拒绝。修订脚本 SHA-256 为 `a50f941d14a5bcc5512bd4c32f785ece5f6d6570e5dfe2b29b0030c1a21c5fe1`。证据及可复现探针在 `outputs/win7-dev/a9s1319-20261202/bootstrap-path-repair-020f1e26/`。验证仅使用只读管理通道，正式门 A/B 与发布为 `NOT_PERFORMED`。

负责人按 ADR-0386 批准复用已上传包再执行一次，状态为 `APPROVED_FOR_IMPLEMENTATION`。新 run 为 `381f71e7-c6d7-4a54-ab0b-533c0fda23ea`，截止 `2026-12-02T16:00:00Z`。旧失败及证据保留。

运行 `381f71e7…` 于 15:31 UTC `HALTED`。Win7 留存 ZIP 复用成功，`upload_skipped=true`，SHA-256 和 4,862 个文件的解包核验通过。五个绑定与配置文件已落盘。启动器准备的 SSH 会话运行 272.041 秒后退出 255，原始标准错误为 `Timeout, server 192.168.1.4 not responding.`。下一条独立的 SSH 调用成功释放锁。目标机只读核对确认运行目录只有已传的输入，包副本和启动器均未创建，关联进程、任务和该时间窗的 SSH PowerShell 残进程均为零。产品启动、定向功能、产品后飞行、正式门 A/B 与发布均为 `NOT_PERFORMED`。

15:42 UTC 只读复核通过。使用同一份失败动作携带的启动脚本，在 Win7 执行到首次写盘前，包与启动输入哈希、容量和 4,862 个候选文件的目录检查均通过。原 SSH 会话未应答的底层原因仍为 `UNKNOWN`。证据在 `outputs/win7-dev/a9s1319-20261202/retry-381f71e7/`，该次授权已用完。

上一轮的五个控制文件在五次独立取锁和容量检查下累计耗时 19 分钟。启动准备修订将五份固定输入与包准备并在一次锁及一次容量检查下执行。启动脚本按约 10 秒间隔输出扫描进度并复核锁，首次写盘后按阶段保存回执。回执缺少本 run 的 `READY` 时拒绝启动产品。结构化原始异常与部分回执会保留，断线后执行只读回收。

Win7 只读对照扫描了 254,711 个文件，返回 15 条进度，统计字节数 35,128,999,845，与前次状态一致。中途拒绝对照终止了扫描。Win7 PowerShell 5.1 解析组合后的脚本，对五份控制文件实际比对 SHA-256，拒绝篡改对照。新入口绑定旧证据只做本机准入，目标写盘与产品验证均为 `NOT_PERFORMED`。证据在 `outputs/win7-dev/a9s1319-20261202/bootstrap-v2/`。

负责人按 ADR-0387 批准新版启动准备实机执行一次，状态为 `APPROVED_FOR_IMPLEMENTATION`。run 为 `d45a12eb-8f42-4ff0-a052-5382dc94eb77`，截止 `2026-12-02T17:00:00Z`。

`d45a12eb…` 已在实机完成新版启动准备。留存包复用、五份控制输入、五阶段 `READY` 和普通 `agent`（Session 1、Medium）启动通过。首轮 UI 已读到实际工作台，`PORTABLE_FLAG` 与 `PRODUCT_DATA_ROOT` 通过。首次选择目录时回报 `ENOENT`，未选中工作区，驱动记录 `SNAPSHOT_FAILED` 与 `UI_INCOMPLETE_FIRST`。一次业务写入、checkpoint 撤销、配对转移及撤销、重启恢复和产品后飞行均为 `NOT_PERFORMED`。真实产品模型请求为 0。

在此前的证据文件名基础上回收实际截图 `failure-first.png`，SHA-256 为 `a8bd43f37c6cbdb03cc339dba6736818d9a77df583d19f5c6076f7e1363b1e5d`。图中 Win7 报测试工作区父路径 `w` 不存在。旧夹具首次选择时总返回尚未创建的 B。本地用实际产品 IPC 与工作区注册逻辑复现 `ENOENT`，修订夹具提前建 A/B 目录并按顺序选择后，两个工作区快照均成功。修订入口为非 UI 的控制和后飞行阶段增加显式 Electron 退出，入口对照已通过，目标生命周期复验为 `NOT_PERFORMED`。修订产物和本机对照在 `outputs/win7-dev/a9s1319-20261202/ui-fixture-repair-d45a12eb/`。

控制端等满 900 秒，包装器退出文件为 125，身份回收文件未生成，外层记录 `RUN_RECOVERY_FAILED`。已按该 run 定向停止，16:41 UTC 目标确认零关联进程、零任务，锁令牌释放。开发根实测 36,351,932,910 字节。按现有准备区预算再执行需约 37.69 GB，对应容量和时窗须在下一轮确认。正式门 A/B 与发布为 `NOT_PERFORMED`。

负责人按 ADR-0388 批准单次修订夹具复验，状态为 `APPROVED_FOR_IMPLEMENTATION`。run 为 `2ff0f670-a0c9-4e87-9f5b-1d46ff3e5e2c`，临时开发根上限 38 GB，截止 `2026-12-03T02:00:00Z`。

主会话完成渲染回调签名与批准转移轮次的本机对照。修订夹具打开改动面板后执行撤销，按转移回执和审批轮次核对同一 checkpoint，重启按持久化身份重新打开两个工作区。开发机验证和实机只读前检分别位于 `outputs/win7-dev/a9s1319-20261202/ui-fixture-ready-2ff0f670/` 与 `outputs/win7-dev/a9s1319-20261202/retry-2ff0f670/`。

`2ff0f670…` 于 00:54 UTC `HALTED`。Win7 实机复用留存 ZIP `f738a6e6…`，启动引导到达 `READY`。普通 `agent`（Session 1、Medium）启动工作台并激活工作区 A。产品自动启用标准开发，`a9.mode.set` 成功，驱动等待权限弹窗超时，首败为 `TIMEOUT_MODE_DIALOG`。实机截图 SHA-256 为 `c97adf1a799e332c002b37374f8f45378e7a98be967880c18d3f1f8389306921`。产品正常退出，外层任务完整回收退出码 1。真实产品模型请求为 0。业务写入、checkpoint 撤销、配对转移及撤销、重启恢复、产品后飞行、正式门 A/B 与发布均为 `NOT_PERFORMED`。

00:57 UTC 完成只读收尾。开发根内零相关进程与任务，调用令牌已释放。开发根实测 37,574,879,481 字节。单次授权已用完。沿用本轮启动准备预算时，下轮峰值为 38,915,957,100 字节，对应容量和时窗须在下一轮确认。

主会话修订候选外驱动 `fe103f0c…`。A、B 的权限等待以活动工作区 ID 与 `full_access` 快照为准，仍处理产品实际打开的权限弹窗。开发机在绑定提交的渲染器权限逻辑和产品 IPC 上用受控 DOM 与运行时复现旧路径超时，修订路径通过自动启用、实际弹窗与错误工作区对照。本机对照和新驱动位于 `outputs/win7-dev/a9s1319-20261202/ui-mode-repair-2ff0f670/`，Win7 复验为 `NOT_PERFORMED`。

负责人按 ADR-0389 批准权限就绪修订的单次复验，状态为 `APPROVED_FOR_IMPLEMENTATION`。run 为 `7839c428-83b1-41bb-9d2c-1923df64dfa4`，临时开发根上限 39 GB，截止 `2026-12-03T02:30:00Z`。沿用产品提交和留存 ZIP。主会话在开发机核对修订驱动、启动器及新运行目录绑定。实机只读前检核对了留存 ZIP 与清单、普通 agent 活动桌面、holder、进程及任务。按实测占用和当前输入计算，峰值 38,915,958,226 字节。本轮证据位于 `outputs/win7-dev/a9s1319-20261202/retry-7839c428/`。

`7839c428…` 于 01:40 UTC `HALTED`。Win7 实机复用留存 ZIP `f738a6e6…`，引导到达 `READY`。普通 `agent`（Session 1、Medium）通过工作区 A 权限就绪和模型配置，产品已显示“等待回答”。首败为单选点击 `UI_ACTION_UNAVAILABLE`，无 `a9.question.reply` 调用。产品正常退出，外层任务回收退出码 1 并删除。真实外部产品模型请求为 0。业务写入、checkpoint 撤销、配对转移及撤销、重启恢复、产品后飞行、正式门 A/B 与发布均为 `NOT_PERFORMED`。

用登记的 Win7 地址补回 `failure-first.png`。截图显示问答卡和“小样本”单选在首败后已出现。SHA-256 为 `0e6396dcbaf8b1de1ac3923a75930f514389a01756ea40c31a12bd9bf1a4e6e2`。01:43 UTC 只读收尾确认开发根内零相关进程与任务，调用令牌已释放，根目录实测 38,797,899,847 字节。单次授权已用完。沿用本轮启动准备并计入修订驱动字节差值时，下轮峰值估算为 40,138,980,279 字节。

主会话修订候选外驱动 `694d1c93…`。驱动等待页面控件可用后发出原有鼠标事件，确认单选选中后提交。转移和撤销的审批按钮与当前快照中的审批标识、目标摘要、对话、任务和轮次绑定。开发机使用原提交问答卡与审批渲染逻辑，在受控 DOM、输入和快照下复现旧版提前点击。修订版通过选择与单次回复对照，并拒绝缺失控件和旧审批。证据在 `outputs/win7-dev/a9s1319-20261202/ui-control-repair-7839c428/`。新驱动 Win7 复验为 `NOT_PERFORMED`。

负责人按 ADR-0390 批准问答卡时序修订的单次复验，状态为 `APPROVED_FOR_IMPLEMENTATION`。run 为 `c7a6fe51-1c8c-4fa1-ae72-441dbde975e8`，临时开发根上限 42 GB，截止 `2026-12-03T03:10:00Z`。沿用 `1319c146…` 与留存 ZIP。实机只读前检校验活动桌面、哈希、锁、进程、任务与占用。预计峰值为 40,138,980,279 字节。证据位于 `outputs/win7-dev/a9s1319-20261202/retry-c7a6fe51/`。

`c7a6fe51…` 于 02:21 UTC `HALTED`。Win7 实机复用留存 ZIP `f738a6e6…`，引导到达 `READY`，普通 `agent`（Session 1、Medium）启动并正常退出。问答卡选择与提交已到达产品，夹具收到回答后生成 `document_write_copy` 请求。界面收到 `A9_QUESTION_CONTINUATION_FAILED`，夹具原始拒绝为 `FIXTURE_TOOL_RESULT_JSON`，驱动随后报告 `TIMEOUT_TURN_COMPLETED`。业务 DOCX 未生成，同一轮测试种子 `note.txt` 哈希一致。业务写入、checkpoint 撤销、配对转移与撤销、重启恢复和产品后飞行为 `NOT_PERFORMED`。真实外部产品模型请求为 0。

截图 `failure-first.png` 显示当时为“通用”工具场景及夹具 HTTP 400。PNG SHA-256 为 `928999d8959eaf79aa4524fe1b7491de886ea16d441e2e8e5fe17f4608ed1958`。产品进程正常退出，外层任务已删除并回收退出码 1。02:31 UTC 只读收尾确认开发根无关联进程或任务，调用令牌已释放。开发根实测 40,020,993,476 字节，单次授权已用完。沿用相同准备流程并计入修订驱动字节差值时，下一轮峰值估算为 41,362,074,745 字节。

开发机从原 ZIP 提取并核对清单中的 Core、Gateway、Workspace 和 Office 组件。在相同“通用”场景下，原驱动复现产品拒绝未开放的 `document_write_copy`，紧接着夹具拒绝非 JSON 错误回执。旧驱动切换完整工具后能完成写入，`transfer_plan` 仍因缺少 `request` 封装被拒绝。候选外驱动 `dafe1c3e…` 在提交前选择产品已有的“完整工具”场景，夹具只调用当次已公开的工具，并按产品 Schema 封装配对请求。

修订版用同一留存包中的实际组件通过本机问答续接、DOCX 写入、checkpoint 撤销、审批后配对转移、普通撤销拒绝、重建服务后审批并配对撤销。实际 Office Worker 与文件操作使用短路径临时工作区，模型请求走本地夹具。验证记录位于 `outputs/win7-dev/a9s1319-20261202/tool-contract-repair-c7a6fe51/`。修订驱动的 Win7 复验、正式门 A/B 与发布为 `NOT_PERFORMED`。

负责人按 ADR-0391 批准工具契约修订的单次复验，状态为 `APPROVED_FOR_IMPLEMENTATION`。run 为 `32ef26e9-b108-48bb-b78a-6034889dbcf5`，临时开发根上限 42 GB，截止 `2026-12-03T04:00:00Z`。沿用 `1319c146…` 与留存 ZIP。开发机已用原包组件验证问答续接、DOCX 写入与撤销及配对转移、撤销。证据位于 `outputs/win7-dev/a9s1319-20261202/retry-32ef26e9/`。

`32ef26e9…` 于 03:00 UTC `HALTED`。Win7 实机复用留存 ZIP，普通 `agent`（Session 1、Medium）通过问答续接、本轮 DOCX 写入和 checkpoint 撤销。原始回执确认撤销移除了新建 DOCX，种子文件哈希保持一致。工作区 A、B 就绪。驱动在准备发送配对转移请求时等待 `#close-inspector` 超时，首败为 `TIMEOUT_UI_CONTROL_READY`。夹具只记录到 `write_done`。配对转移、配对撤销、重启恢复和产品后飞行均为 `NOT_PERFORMED`。真实外部产品模型请求为 0。

失败截图显示输入区可见且检查器未遮挡。截图 SHA-256 为 `b9bb70282048dbb3ca93666b16056a3845283d683aecff87177c592e649aa5d2`。产品正常退出，外层任务回收退出码 1 并已删除。03:04 UTC 只读终态确认调用令牌已释放，相关进程和任务均为零，开发根实测 41,244,169,266 字节。单次授权已用完。沿用本轮启动准备并计入修订驱动字节差值时，下轮峰值估算为 42,585,252,168 字节。容量以新一轮只读前检为准。

候选外驱动 `8514a4f2…` 在发送前检查输入区控件能否接收点击，只有检查器实际遮挡输入区时才用原有关闭按钮。开发机用绑定版本的检查器逻辑与受控布局复现原驱动超时。修订版通过检查器收起、检查器遮挡、桌面布局和输入区可用对照，其他遮挡仍会报超时。同一 ZIP 的实际组件在开发机短路径临时工作区通过 DOCX 写入及撤销、配对转移、普通撤销拒绝和重开服务后的配对撤销。驱动与开发机证据位于 `outputs/win7-dev/a9s1319-20261202/inspector-ready-repair-32ef26e9/`。修订驱动的 Win7 复验、正式门 A/B 与发布均为 `NOT_PERFORMED`。

负责人按 ADR-0392 批准输入区就绪修订的单次复验，状态为 `APPROVED_FOR_IMPLEMENTATION`。run 为 `46595b68-f0e3-4bf5-828f-f7b0027e3f0e`，开发根临时上限 43 GB，截止 `2026-12-03T04:00:00Z`。沿用 `1319c146…` 与留存 ZIP。新驱动绑定 `8514a4f2…` 的开发机对照回执，通道与批量启动准备本机用例 52 项通过。Win7 只读预检核对普通 `agent` 活动桌面、留存 ZIP 与清单、锁与生命周期，计算本轮峰值为 42,585,252,168 字节。运行目录及证据位于 `outputs/win7-dev/a9s1319-20261202/retry-46595b68/`。

负责人要求后续修复先通过开发机检查，再单独委派 Antigravity Gemini 4 Hydrogen（`gemini-4-hydrogen`，`thought_level=xhigh`）只读审核实际改动、首败证据和回归结果。审核通过后，使用审核所绑定的驱动和产品包安排 Win7 复验。此顺序从 `46595b68…` 派发后的修复起适用。

`46595b68…` 于 03:34 UTC `HALTED`。Win7 实机用普通 `agent`（Session 1、Medium）完成问答续接、DOCX 写入及 checkpoint 撤销。工作区 A、B 均已就绪。切回 A 后，驱动在发送前等待输入区超时，实际首败为 `TIMEOUT_COMPOSER_READY`。夹具只记录到 `write_done`。配对转移、普通撤销拒绝、重启与配对撤销、产品后飞行均为 `NOT_PERFORMED`。真实外部产品模型请求为 0。

失败截图 SHA-256 为 `a992d6502343ffd0d83dc4a32ccfeec2b5d05d752413ef6139b9ae50728fffbe`，显示检查器仍在遮挡输入区。03:42 UTC 只读终态确认锁令牌已释放，相关进程与任务为零，开发根实测 42,467,371,348 字节，C 盘可用 837,663,764,480 字节。单次授权已用完。原始证据位于本次 run 目录。

开发机用留存 ZIP 的实际渲染器、Chromium DOM 和受控 IPC 复现 `TIMEOUT_COMPOSER_READY`。切换结束后，输入框已启用，工具场景选择器仍禁用。旧驱动把选择器可用作为关闭检查器的前置条件。Win7 失败截图确认检查器仍开着，选择器的 `disabled` 属性未在 Win7 采样。

候选外驱动 `dc8699ed…` 把收起检查器移到普通撤销已落盘之后。切回 A 时按渲染器显示的工作区确认输入目标，再按输入、选择完整工具和发送的顺序执行。将提交前同时探测输入框、选择器和发送按钮的等待移到各控件实际操作时。发送前核验原草稿和完整工具，产品功能与审批判据沿用原合同。开发机对照覆盖抽屉、桌面布局、工作区切换与输入重叠、无关弹窗与错误工作区。同一 ZIP 的产品组件通过配对转移和重开服务后的配对撤销。证据位于 `outputs/win7-dev/a9s1319-20261202/workspace-submit-repair-46595b68/`。

已按负责人要求将 `dc8699ed…` 交由独立 AGY Gemini 4 Hydrogen（`xhigh`）审核。该驱动仍含本轮的 04:00 UTC 截止校验，下一轮授权与绑定待定。沿用同一准备流程时，按实机最后占用计算的下轮峰值为 43,808,454,532 字节。修订版 Win7 验证为 `NOT_PERFORMED`。

AGY Gemini 4 Hydrogen（实际 `gemini-4-hydrogen-xhigh`）对 `dc8699ed…` 的独立审核结论为 `BLOCKED`。重启后 B 尚未打开时旧入口被隐藏，B 的渲染器切换未收尾时切回 A 可被静默丢弃。审核还指出检查器退出过渡期间过早继续，以及工具场景选择器在遮挡时仍能被脚本操作。旧版本与审核结论保留。

候选外驱动 `6b926446…` 使用产品项目选择面板重新打开已登记的 B。等面板关闭及 B 渲染后，再用对话列表回到 A 原对话。重启回执直接核验 A 原工作区及对话恢复。检查器通过原生关闭按钮关闭，等抽屉实际退场。发送前核对原草稿、完整工具、控件可点击性和工作区身份。产品包及授权时限校验沿用原字节。

开发机使用留存 ZIP 的实际渲染器、Chromium DOM 与受控主进程响应复现三项审核发现。修订版在 B 开闭两种初态下均等 B 激活收尾后返回 A 原对话，只提交一次。遮挡选择器与无关弹窗对照均不提交。产品组件的配对转移和重开服务后的配对撤销回归通过。证据位于 `outputs/win7-dev/a9s1319-20261202/review-repair-dc8699ed/`。`6b926446…` 已交独立 AGY Gemini 4 Hydrogen（`xhigh`）复核。同流程下轮峰值估算为 43,808,456,140 字节。修订版 Win7 复验为 `NOT_PERFORMED`。

AGY Gemini 4 Hydrogen（`xhigh`）复核 `6b926446…` 后核销前三项，行为结论仍为 `BLOCKED`。重启恢复缓存的 `tool_calling` 后，产品隐藏会话区的模型配置快捷入口。驱动仍尝试点击该入口。复核同时指出，保存失败可能留下旧探测标签。

主会话修订候选外驱动 `3b3f4d4d…`。两阶段均从常驻设置打开模型配置。继续前确认本次配置 IPC 成功、新回环夹具恰好收到一次探测，以及当前快照已绑定新地址和仅内存的本轮密钥。开发机使用留存 ZIP 内的产品运行时、IPC、实际 SQLite 和两个回环端口复现旧配置恢复与新探测。Chromium 对照复现了快捷入口隐藏和旧标签误通过。修订版通过初次配置及重启重绑，拒绝本轮配置失败、无新探测和地址不一致。工作区导航与产品组件回归均通过。复现脚本及回执位于 `outputs/win7-dev/a9s1319-20261202/provider-restart-repair-6b926446/`。`3b3f4d4d…` 已交独立 AGY Gemini 4 Hydrogen（`xhigh`）复核。同流程下轮峰值估算为 43,808,457,350 字节。新窗口待批准，Win7 复验为 `NOT_PERFORMED`。

AGY Gemini 4 Hydrogen（`xhigh`）复核 `3b3f4d4d…` 后核销模型入口和旧探测记录两项，结论为 `BLOCKED`。真实产品运行时和 SQLite 表明，问答与审批续接都使用各自的原轮次，完成三次提交只产生三条轮次记录，旧驱动要求至少四条而误报 `TURN_PERSISTENCE`。

主会话修订候选外驱动 `c5462bcf…`，将问答卡、移动审批和配对撤销审批的轮次 ID 与 SQLite 中原对话的三个已完成轮次逐一核对。开发机使用原 ZIP 内的工作区注册、IPC、产品运行时、回环夹具与 SQLite 完成两段业务，旧判据拒绝同一份三轮数据，新判据通过。新判据也拒绝缺失、多余、错误归属和未完成轮次。通道与启动准备本机检查通过 52 项。

负责人授权持续推进同组实机验证并自行处理合理审批。按 ADR-0393 登记单次开发级 run `7d85276f-b85c-4b65-8cde-a909061640a1`，临时上限 44 GB，截止 `2026-12-03T06:00:00Z`。实施状态为 `APPROVED_FOR_IMPLEMENTATION`，目标机启动须待 AGY 对该精确哈希的独立审核通过。运行材料及本机对照位于 `outputs/win7-dev/a9s1319-20261202/retry-7d85276f/`。

05:01 UTC Win7 只读前检核对留存 ZIP 与清单、普通 `agent` 活动桌面、锁及生命周期。开发根占用 42,467,371,348 字节，本轮规划峰值 43,808,458,269 字节。启动前须按现有入口核验前检时效。候选外驱动已送 AGY Gemini 4 Hydrogen（`xhigh`）独立复核。

05:03 UTC，AGY Gemini 4 Hydrogen（实际 `gemini-4-hydrogen-xhigh`）对最终驱动 `c5462bcf…` 的独立复核为 `PASS`。核对对话归属、三轮持久化、两段产品入口、期限和 run 绑定，重跑正反对照。复核回执 `independent-review.json` 与前检均已核验。单次 Win7 实机执行已委派 Claude Code 与 DeepSeek V4 Flash，结果待回收。

05:28 UTC，`7d85276f…` 从中断的 acquire 恢复后在 Win7 运行。问答续接与 DOCX 写入有实机证据。首个失败为 `UI_ACTION_OCCLUDED`，检查器的改动标签尚在滑入。配对转移、重启、后飞行为 `NOT_PERFORMED`。只读终态确认开发根 43,690,453,245 字节、通道锁不活动、零开发进程和计划任务。截图和原始回执位于 `outputs/win7-dev/a9s1319-20261202/retry-7d85276f/execution/`。

主会话在留存 ZIP 的实际工件上复现失败。抽屉刚开始滑入时 `aria-expanded` 已更新，标签仍无法命中。修订驱动 `2f9cda63…` 等待抽屉进入窗口且标签中心命中。开发机对照通过抽屉开场、固定侧栏和持续遮挡三项。按 ADR-0394 登记一次同范围 `APPROVED_FOR_IMPLEMENTATION` 复验 `a96a016a-25f5-48ee-a16b-35b6152e6250`，临时上限 46 GB，截止 06:55 UTC。精确驱动的 AGY xhigh 审核和 Win7 预检通过后启动。正式验收与发布为 `NOT_PERFORMED`。

05:49 UTC，独立 AGY Gemini 4 Hydrogen（实际 `gemini-4-hydrogen-xhigh`）复核最终驱动 `2f9cda63…` 为 `PASS`。该回执绑定提交、产品包、驱动和运行 ID。Win7 只读前检确认普通 `agent` 活动桌面、留存包哈希、锁不活动、零开发进程和计划任务，规划峰值 45,031,540,896 字节。单次实机复验已委派 Claude Code 与 DeepSeek V4 Flash，结果待回收。回执保存在 `outputs/win7-dev/a9s1319-20261202/retry-a96a016a/`。

06:03 UTC，`a96a016a…` 的 Win7 首段 12 项检查全部通过。确认 DOCX 写入与单轮撤销、审批后的配对转移及字节一致、拒绝单边撤销及移动文件保留。产品正常退出。控制器报 `TIMEOUT_PRODUCT_TREE_ENDED_FIRST` 时产品树为零，开发根中剩余两个启动器自身的 Electron 子实例。重启、SQLite 三轮和后飞行为 `NOT_PERFORMED`。保留 Win7 首段、进程回执和截图。06:07 UTC 只读终态确认零开发进程和计划任务、锁不活动，开发根 44,913,946,416 字节。

主会话修订候选外启动器。控制器和后飞行运行在 Electron 22.3.27 内置 Node，两段产品界面继续使用正常 Electron 模式。开发机使用原实机进程回执复现旧判据触发，使用相同 Electron 版本检验三种启动路径。仍能拦截真实产品残留、未知开发根进程及错误启动模式。按 ADR-0395 登记同范围单次 `APPROVED_FOR_IMPLEMENTATION` 复验 `37035a3f-398f-4bc8-90a7-5923a1d96085`，上限 47 GB，截止 07:35 UTC。独立 AGY xhigh 审核及 Win7 前检通过后启动。材料位于 `outputs/win7-dev/a9s1319-20261202/retry-37035a3f/`。

06:43 UTC，AGY Gemini 4 Hydrogen（实际 `gemini-4-hydrogen-xhigh`）对最终驱动 `df587159…` 和启动脚本 `c4f74c2b…` 的独立审核为开发机 `PASS`。覆盖运行模式分派、同版本 Electron 的 Node 执行、重启 UI 审批对照、后飞行正反例及原判据。审核回执绑定本轮运行与留存产品包。06:19 UTC 的前检已过时效，保留原回执，刷新目标只读前检。

06:47 UTC，Win7 只读前检刷新通过。活动桌面为普通 `agent` Session 1，留存 ZIP 与清单哈希一致，通道锁不活动，零开发进程及计划任务。开发根 44,913,946,416 字节，规划峰值 46,255,034,527 字节，低于 47 GB 上限。已委派 Claude Code 与 DeepSeek V4 Flash 执行 run `37035a3f…`，实机结果待回收。

07:06:58 UTC，Claude Code 与 DeepSeek V4 Flash 完成单次复验 `37035a3f-398f-4bc8-90a7-5923a1d96085`。Win7 实机结论为 `DEV_CHANNEL_COMPLETE`。提交 `1319c146…`、留存 ZIP `f738a6e6…`、清单 `c7e9fd3c…`、驱动 `df587159…` 和启动脚本 `c4f74c2b…` 与本轮绑定一致。两段均由 DCCS-CHAIZL-PC 的普通 `agent` Session 1 运行，完整性为 Medium。

首段 12 项、重启段 9 项检查通过，两段均正常退出。首段通过问答续接、DOCX 写入与单轮撤销、审批后的配对转移及拒绝单边撤销。重启段恢复工作区和原对话，批准配对撤销并逐字节恢复源文件。SQLite 记录同一对话的三条 `completed_with_warnings` 轮次，工作区锁为零。真实外部产品模型请求为零。

后飞行通过，按 ADR-0297 识别一项搜狗输入法环境实例。最终只读回执确认开发根进程、计划任务均为零，通道锁不活动，解包状态明确。开发根为 46,137,671,099 字节，C 盘可用 832,719,945,728 字节。主会话核对了两段回执、下载 SHA-256、启动任务退出及删除回执、后飞行和终态。原件见 `outputs/win7-dev/a9s1319-20261202/retry-37035a3f/execution/`，终态动作见 `outputs/win7-dev/actions/2026-12-03T07-03-29.788Z-status-status-b212acc4-766b-400d-ada7-d04a645069e9/stdout.bin`。本轮单次执行已用完。正式门 A/B 为 `NOT_PERFORMED`。

2026-12-03T07:30:00Z，负责人选定选项甲并按 [ADR-0396](../DECISIONS.md#adr-0396-staging-1319c146-内部开发预览限定接受与同字节发布) 限定接受上述 `1319c146…` 与同字节 ZIP `f738a6e6…`（结论 `A9_78_DEV3_1319C146_PASS_WITH_KNOWN_LIMITS`），批准预览携带经 Win10 双构建与独立复核的静态 PDFium（`ADR-0376` 正式准入保持 `Proposed`）。标签 `v0.3.0-a9.78.dev.3-1319c146` 指向 `1319c14634482ae18514f300e86a99b1935e5320`，GitHub Pre-release ID `467387946` 已于 `https://github.com/allin2/AgentForWin7/releases/tag/v0.3.0-a9.78.dev.3-1319c146` 公开。`Win7CodingAgent-0.3.0-a9.78.dev.3-win7-x64.zip`、`ACCEPTANCE.md`、`A9-78-DEV3-1319C146-RELEASE-EVIDENCE.json` 与 `SHA256SUMS` 共 4 个附件已完成草稿与公开后两次回下载核验（本地、回下载与 GitHub digest 一致，附件 ID 不变）。本地发布档案与回下载核验位于 `outputs/win7-dev/a9s1319-20261202/publish/`。本轮不包含 `scripts/win7-dev/` 临时容量窗口改动与旧工作区未提交文件。

### checkpoint 轮后快照不可变命名修复

本批次为 `APPROVED_FOR_IMPLEMENTATION`。负责人授权修复两项基线 checkpoint 缺陷，指令由协调者转达。
实际分支为 `fix/checkpoint-new-blob-immutability`，基线为 `main` 的 `83d7785…`。
两项缺陷来自[上一批次 R2 复核记录](../STATUS.md#刷盘顺序保留计量与-electron-门禁)。

| 交付 | 行为边界 |
|---|---|
| `recordPostMutation` 先完成哈希与快照写入，再更新内存记录。 | 快照失败时保留上一组已发布事实。清单字段、错误码和失败清理保持原样。 |
| `'new'` 快照改为 `new-<h32>.bin` 不可变命名，见 [ADR-0382](../DECISIONS.md#adr-0382-checkpoint-轮后快照按内容不可变命名)。 | 旧 `new.bin` 清单继续加载。`baseline`、`original`、`current` 路径不变。Schema 4 与绑定版本 `1`、`2` 不变。 |
| `a9-checkpoint-hardening.test.ts` 补充回归与反例。 | 不放宽既有断言。不改其他测试的判据。 |

不包括：旧快照回收、Schema 升级、`src/shell/product/` 新增文件、`authority.cjs:280` 与开发通道到期时间。
必要验证为定向回归、`build`、`verify:tools`、`test:local`、Electron Node 兼容门禁和 `verify:release`。
`docs:check` 与 Git 终检绑定最终纯文档提交。
数据损坏、权限越界或完整性硬门失败时停止下游验证。范围外动作等待负责人授权。
已按负责人“合并”指令快进合入本地 `main`。远端推送、Win10 验收机、Win7 实机与正式门 A/B 均为 `NOT_PERFORMED`。
独立只读复核由 Codex GPT-6.2 Sol（`max`）启动 R1。
R1 在 `verify:release` 末尾被服务风控中断，未出具结论。中断前检出 3 项代码缺陷，已在本批次范围内修复。
R2 由 Gemini 4 Neon（`high`）接替执行，结论为 `FAIL`（P1 2 项），已在本批次范围内修复。
R3 由 Gemini 4 Neon（`high`）执行，结论为 `FAIL`（P1 1 项、P2 1 项），已在本批次范围内修复。
R4 由 Gemini 4 Neon（`high`）执行，绑定代码 `27d28028…` 与文档 `26b990bb…`，结论为 `PASS`（`P0=0`、`P1=0`、`P2=0`）。

| 提交 | 内容 | 开发机结果 |
|---|---|---|
| `6dca1211…` | 范围登记与 ADR-0382。 | 文档提交，无代码改动。 |
| `8948eef0…` | Workspace 修复与 11 项新增回归。 | 硬化测试 49 项 `PASS`。五项全量验证见 [STATUS 的本批次记录](../STATUS.md#checkpoint-轮后快照不可变命名修复)。 |
| `ba6867a1…` | R1 检出 3 项缺陷的修复与 9 项新增回归。 | 硬化测试 58 项 `PASS`。五项全量验证见 [STATUS 的 R1 修复记录](../STATUS.md#r1-复核缺陷修复)。 |
| `30937f14…` | R2 检出 2 项 P1 的修复与 10 项新增回归。 | 硬化测试 68 项 `PASS`。五项全量验证见 [STATUS 的 R2 修复记录](../STATUS.md#r2-复核缺陷修复)。 |
| `27d28028…` | R3 检出 P1、P2 各 1 项的修复与 7 项新增回归。 | 硬化测试 75 项 `PASS`。五项全量验证见 [STATUS 的 R3 修复记录](../STATUS.md#r3-复核缺陷修复)。 |

### 刷盘顺序、保留计量与 Electron 门禁

本批次为 `APPROVED_FOR_IMPLEMENTATION`。负责人指令由协调者转达。
实际分支为 `dev/opt-fsync-retention-gate`，基线为 `e3973eea…`。
R2 独立只读复核（Claude Opus 5.5，`high`）绑定代码 `9fca7e50…` 与文档 `751cb86d…` 结论为 `PASS`（`P0=0`、`P1=0`、`P2=0`）。
已按负责人“合并”指令快进合入本地 `main`。远端推送、Win10 验收机、Win7 实机与正式门 A/B 均为 `NOT_PERFORMED`。

| 交付 | 行为边界 |
|---|---|
| 工作区、checkpoint 与四处 Shell 写入补齐刷盘顺序 | 快照、清单和目标按原有业务顺序落盘。Turn 入口 baseline 保持逐文件免刷盘。保留文件格式、错误码和失败清理。 |
| A9-ST04 阶段一计量与事件保留修复 | 只读计量数据库、恢复目录、迁移备份和 Shell 日志。显式保留调用保护活动记录与托管进程凭据。可按事件 ID 有界分批。SQLite Schema 4 保持原样。 |
| 日常门禁使用随包 Electron 22 / Node 16 | 在 macOS CI 增加兼容运行。原生 SQLite 不适用项记 `NOT_PERFORMED`。工具组增加六个门 A 与开发通道守卫自测。 |

| 待负责人裁决与 ADR | 本批次边界 |
|---|---|
| SQLite `synchronous` 级别 | 仅读取当前连接的实际值。 |
| A9-ST04 阶段二自动清理与断点策略 | 自动删除、空间上限、永久保留开关与断点策略留待裁决。 |
| Win7 开发通道续期与门 A 锁 | 保留五处到期时间与 `authority.cjs:280` 的门 A 锁。 |

沿用 Win7 SP1 x64 的 Electron 22.3.27 与 D-014 本地 SQLite Profile。兼容门禁使用随包 Node 16.17.1。
开发机构建使用 Node 20.17.0。所有验证在本地运行。保护既有 `patches/` 与 `sync-to-mac.bundle`。

必要验证覆盖刷盘故障、只读计量、保留保护、守卫依赖闭包与实际 Node 16 反例。
R1 修复的五项开发机验证绑定代码提交 `9fca7e50…`。
验证入口为 `build`、`verify:tools`、`test:local`、Electron Node 兼容门禁和 `verify:release`。
`docs:check` 和 Git 终检绑定后续的纯文档提交。
检查失败时先定位根因。数据损坏、权限越界或完整性硬门失败时停止下游验证。范围外动作等待负责人授权。
Win10 验收机、Win7 实机、正式门 A/B、推送与发布均为 `NOT_PERFORMED`。

范围登记由 `3b2c78ff…` 提交。Linux x64 开发机定向复验如下。

| 实现提交 | 交付 | 开发机结果 |
|---|---|---|
| `3070f855…` | 工作区、checkpoint 和四处 Shell 写入刷盘。 | Workspace 58 项 `PASS`。Shell 写入及受影响夹具 117 项 `PASS`。 |
| `5ce41182…` | [ADR-0380](../DECISIONS.md#adr-0380-a9-st04-只读存储计量与显式保留保护) 的只读计量与事件保护。 | State 定向 360 项 `PASS`。SQLite 3.43.1 实读 `synchronous=1（NORMAL）`。 |
| `5c89bb10…` | [ADR-0381](../DECISIONS.md#adr-0381-开发机-electron-node-兼容门禁) 的 Electron 门禁与工具守卫。 | 仅安装 Runner 的六个守卫文件共 120 项 `PASS`。迁移后的 SQLite 旅程 1 项 `PASS`。 |

开发机全量计数与独立复核见 [STATUS 的本批次记录](../STATUS.md#刷盘顺序保留计量与-electron-门禁)。

A9-79 第二批办公准备（WPS、内网 IMAP 与离线页面）由负责人批准，执行分支 `dev/a9-79-wps-mail-probes`，基线 `f2ee0f7a…`，提交 `a6d132eb…`。
范围包括 `scripts/win7-dev/a9-79/` 下的独立 WPS/IMAP 探针、离线 HTML/MHTML 提取模块、开发机检查与本地提交，不改 `src/` 产品代码；第 2 节拟定决策按选项 A 暂保留为任务书内部草案，待 Win7 WPS 与内网 IMAP 实机探测有结果后再定编号。
经负责人确认，经 `integration/a9-79-staging` 合入私有 `staging/main` 并登记索引。Win7 SP1 x64 实机、企业内网邮箱连接、外部/动态 CSS 可见性、正式门 A/B 与公开发布均为 `NOT_PERFORMED`。

架构治理选项甲收尾批次（负责人 2026-12-01 UTC 批准，协调者转达）为 `APPROVED_FOR_IMPLEMENTATION`。
实际分支 `fix/gov-option-a`，基线 `91bd84ed…`（`main`）。交付 3 个可独立回退的本地提交：两处既有测试固定时限（`d272c0b5…`）、`D-02` TrustedShell 截断预览（`51bb77ef…`）、`P-02` 17 边界只读对照表与台账订正（纯文档）。
行为边界：测试提交不改产品代码，不放宽断言。`D-02` 只改 `trusted-shell-runner.ts` 及其契约测试，保持退出码、原始日志、原始字节计数、流式 helper、后台进程与协议，不新增 ADR。对照表与台账不改安全或产品实现。
验证覆盖 runner、shell 回归，两个测试文件在 4 核忙载下各 20 次，契约测试 50 次，以及最终 HEAD 的 `docs:check`、`verify:tools`、`build` 与 `test:local`。失败先定位再重试。
仅授权本地提交。合入 `main`、推送、托管 CI、Win10/Win7 实机、正式门 A/B 与发布不在范围内。外部独立复审为 `NOT_PERFORMED`。详情见[统一台账 `10](../plans/ARCHITECTURE_GOVERNANCE_LEDGER.md#10-选项甲收尾批次测试固定时限d-02p-02-对照表与台账订正)。

架构治理 R4 收尾修复根据负责人 `/goal` 与 GPT-6.2 Sol Max 核查发现登记为 `APPROVED_FOR_IMPLEMENTATION`。
实际分支 `gov/arch-governance-r4-claude`（自 `gov/arch-governance-r4-closeout` 的 `bf61eafb…` 派生），基线 `272049c6…`（`staging/main`），最新代码为 `bc02e2ad…`，其后只有纯文档提交。
已先后修复第一轮复审 `5f01f76b…` 的 P2-1～P2-5、第二轮复审 `c9b0de0f…` 的 4 项 P2、第三轮复审 `00c75887…` 的 P2-1～P2-6，以及 Claude 自验发现的 4 项条件导出偏差。
范围为修复 R1 在托管 Windows CI 暴露的 `a9-office-kernel.test.ts` 跨平台测试假设、补齐 `module_graph.mjs` 目录大小写、AST 透明包装/`module.require`/`String.raw`、`package.json` `exports`/`main`/`types`、多段 `node_modules` 跳转与 `@win7-agent/*` 工作区别名检查、清理 `ci.yml` 过时注释及 R2/R3 遗留的 J5 句柄关闭与 `a9-66` 搜索夹具时序定位。不改产品代码与行为、权限、协议或锁文件。
验证覆盖 `docs:check`、`verify:tools`、`build`、`test:local` 与 `a9-package`，由 Claude Opus 5.5（`xhigh`）在开发机自验闭环；全量 `verify:release` 最近一次 `PASS` 绑定 `7488ad3a…`，其后代码为 `NOT_PERFORMED`。第四轮外部独立复审按负责人指令取消，为 `NOT_PERFORMED`。
R4 已按负责人批准随 `91bd84ed…` 合入 `main` 并推送 `staging/main`，托管 CI #46560752891 为 3/3 `PASS`。详情见[统一台账 `9](../plans/ARCHITECTURE_GOVERNANCE_LEDGER.md#9-r4-收尾修复跨平台测试依赖守卫与夹具时序)。

架构治理 R3 根据负责人本轮 `/goal` 指令登记为 `APPROVED_FOR_IMPLEMENTATION`。
执行分支为 `gov/arch-governance-r3`。起点为本地 R2 提交 `c0cf4652…`。
范围为保持行为的内部重构、调用方迁移和相应防回归约束。最多 5 批。
本轮核对 Workspace 差异预览、模块守卫的历史例外和发布工具模块清单。保留公开接口、数据格式、权限语义、正式输入锁和包闭包。
Workspace 改动需构建、日常回归和受影响 Shell 定向回归。发布脚本改动需工具及发布夹具验证。
每批独立只读复审，并运行文档检查。仅授权本地提交。需要修改现有行为或冻结合同的事项写入台账待决策。
在候选收益不足、验证受阻或达到批次上限时停批。R3 已完成三批本地交付并停批。见[统一台账 `8](../plans/ARCHITECTURE_GOVERNANCE_LEDGER.md#8-r3-治理批次)。

架构治理 R2（负责人 `/goal` 任务规范，2026-11-30 UTC）为 `APPROVED_FOR_IMPLEMENTATION`。
实际分支 `gov/arch-governance-r2`，基线 `4b38cfc1…`（`main`）。范围与 R1 相同：保持业务行为的内部重构、调用方迁移、旧实现删除与适度防回归约束，最多 5 个批次。
不改产品行为、Schema IPC、SQLite Schema、对外错误码、权限与安全语义、依赖与技术栈；超出范围的事项与疑似缺陷只写入台账的待决策提案。
必要验证为受影响模块构建与日常回归、新增约束的反例测试、改脚本时的 `npm run verify:tools`，以及 `npm run docs:check`。
每批由未参与实现的独立审核只读复核。
仅授权本地提交。合并 `main`、推送、Win7 实机、正式门 A/B 与发布不在范围内。R2 已完成两批本地交付并停批。见[架构治理统一台账](../plans/ARCHITECTURE_GOVERNANCE_LEDGER.md#7-r2-治理批次)。

架构治理 R1（协调者转达负责人 `/goal` 任务规范，2026-11-29 UTC）为 `APPROVED_FOR_IMPLEMENTATION`。
实际分支 `gov/arch-governance-r1`，基线 `0dea4bbc…`（`main`）；第一轮独立复审（`FAIL`，P1=1、P2=4）的修复在 `gov/arch-governance-r1-fix1`，自 `db530d72…` 派生；第二轮独立复审（`FAIL`，P1=1、P2=3）的修复在 `gov/arch-governance-r1-fix2`，自 `ce7f8a90…` 派生；第三轮 Antigravity · Gemini 4 Hydrogen（`xhigh`）独立复审 `bea0a7ba…`（`FAIL`，P0=0、P1=0、P2=3，S2/S3 已 `CLOSED`）的修复在 `gov/arch-governance-r1-fix3`，自 `bea0a7ba…` 派生；第四轮 Antigravity · Gemini 4 Hydrogen（`xhigh`）独立复审 `898620b3…`（`FAIL`，P0=0、P1=0、P2=5，T3 已 `CLOSED`）的修复在 `gov/arch-governance-r1-fix4`，自 `898620b3…` 派生；第五轮 Antigravity · Gemini 4 Hydrogen（`xhigh`）独立复审 `f2a18fff…`（`FAIL`，P0=0、P1=0、P2=4，第四轮 P2-1/P2-2 当时场景通过）的修复在 `gov/arch-governance-r1-fix5`，自 `f2a18fff…` 派生；第六轮 Antigravity · Gemini 4 Hydrogen（`xhigh`）独立复审 `d7ac864d…`（`FAIL`，P0=0、P1=0、P2=3，第五轮 P2-2/P2-3 与 `static {}` 已 `CLOSED`）的修复在 `gov/arch-governance-r1-fix6`，自 `d7ac864d…` 派生；第七轮 Antigravity · Gemini 4 Hydrogen（`xhigh`）独立复审 `966834cb…`（`FAIL`，P0=0、P1=0、P2=1 及 1 项边缘残留，第六轮 P2-1/P2-2 与 3 项边缘项已 `CLOSED`）的修复在 `gov/arch-governance-r1-fix7`，自 `966834cb…` 派生；第八轮 Antigravity · Gemini 4 Hydrogen（`xhigh`）独立复审 `3f2616e2…`（`FAIL`，P0=0、P1=0、P2=3，第七轮全部记录问题已 `CLOSED`）的修复在 `gov/arch-governance-r1-fix8`，自 `3f2616e2…` 派生；第九轮 Antigravity · Gemini 4 Hydrogen（`xhigh`）独立复审 `b8594b39…`（`FAIL`，P0=0、P1=0、P2=7，第八轮 P2-1～P2-3 已 `CLOSED`）的修复在 `gov/arch-governance-r1-fix9`，自 `b8594b39…` 派生；范围同上。范围限保持业务行为的内部重构、调用方迁移、旧实现删除与适度防回归约束，最多 5 个批次。
第二轮修复按复审发现在默认 CI 的 docs job 增加 `npm run verify:tools` 一步，不新增依赖、权限或密钥。
第九轮修复按负责人选定的路线 A 执行：依赖守卫改用各模块已锁定的 TypeScript AST，docs job 在 `verify:tools` 前执行 `npm ci --prefix src/runner --no-audit --no-fund --ignore-scripts`。不新增依赖，不改 `package.json`、锁文件、权限或密钥。
不改产品行为、Schema IPC、SQLite Schema、对外错误码、权限与安全语义、依赖与技术栈；超出范围的事项只写入台账的待决策提案。
必要验证为受影响模块构建与日常回归、新增约束的反例测试和 `npm run docs:check`。台账见 [架构治理统一台账](../plans/ARCHITECTURE_GOVERNANCE_LEDGER.md)。
仅授权本地提交。第一轮至第九轮独立复审记录保留。按负责人决定（2026-11-30 UTC，协调者转达）取消第十轮外部独立复审，记为 `NOT_PERFORMED`，由单独的 Claude 按 `/goal` 完成开发机自验与收尾。
R1 已停批收口，不启动 B5；已按负责人批准与 `staging/main`（A9-78）一并合入 `main`（`P-01`、`P-02`、`G-10` 在 R1 未实施，后续处置见台账 `4 与 `10）。Win7 实机、正式门 A/B 与公开发布不在范围内。

本轮 A9-76 Alpha.11 正式验收与发布 为 `APPROVED_FOR_IMPLEMENTATION`。负责人明确选择正式验收。
实际分支 `release/a9-alpha11`（保留在 Staging 隔离 Alpha.11 候选构建，`4a523ac5…` 起不含 A9-77；工具与守卫修复已并入 `main`），发布基线 `f2ee0f7a…`。范围为版本打包、同包全阶段 Win7 预演、双干净构建、冻结、独立审核、正式门 A/B 和同字节发布。
沿用已锁定原生输入与现有权限边界。目标窗口、容量例外与模型预算按对应授权执行。门 A/B 与准确产物发布保持逐次签发。

负责人批准 R14 `p07-safe` 观察器本地修复，状态为 `APPROVED_FOR_IMPLEMENTATION`。实际分支 `release/a9-alpha11`，基线 `8309a6d9…`。
范围限候选外写入者观察器。仅在定向回查确认同一进程实例且补齐字段后继续注册，沿用归属、句柄和故障闭锁判据。
验证包括 PowerShell 定向反例和健康对照、控制器测试及 Batch2 合同回归。身份无法确认时保持停止。实机复验、释放锁和恢复 Alpha.10 另行授权。

负责人批准 A9-76 写入者观察器回查的定向取证，状态为 `APPROVED_FOR_IMPLEMENTATION`。实际分支 `release/a9-alpha11`，基线 `9a030905…`。
范围为在现有首败记录加入固定原因码。沿用回查顺序、拒绝、故障闭锁和证据回收判据。验证使用 PowerShell 拒绝反例和健康对照，并运行控制器回归。实机诊断使用另行批准的窗口。
负责人同意以 `A37-01` 和 `A38-03` 的真实 Electron 驱动作为定向诊断样本。范围包括独立 `DEV_CHANNEL` 启动材料和本地核验，沿用现有包、进程身份校验及退出判据。开发机验证覆盖包闭包、隔离目录、回环模型夹具、范围拒绝和管理脚本解析。实机派发及收尾绑定单独批准的窗口和 run。
负责人回复「就做这个」，批准 A9-77 运行中补充本轮（`APPROVED_FOR_IMPLEMENTATION`）。
原在 `dev/a9-turn-steering`（`099109b5…`）从 `f2ee0f7a…` 实施，经云端两轮 P2 修复与 GPT‑6.2 Sol XHigh 独立复审 `PASS`（最终提交 `2699980a…`）后已并入 `main`；临时开发分支随后清理。
审批、问询、取消、工作区单写与验收边界见任务书和 ADR-0367～0369。

A9-78 纯内网办公与执行第 1 批由负责人于 2026-11-28 批准。当前分支为 `dev/a9-78-local-office-power`，基线 `f2ee0f7a…`。交付便携执行、原生文件筛选及会话工具裁剪、按需资料检索、对账及审阅。当前授权包括连续本地开发、开发机验证与本地提交。出现依赖准入或权限完整性问题时停止相关动作，独立模块继续。目标机运行、正式门 A/B、推送及发布为 `NOT_PERFORMED`。

本轮 State/Shell 修复合入私有 Staging（负责人指令“按照建议直接推进”）为 `APPROVED_FOR_IMPLEMENTATION`。
实际分支 `box/staging-state-shell-integration`，基线 `9c7d1ad3…`。移植 `95055739…` 相对 `c6ce8d68…` 的六个 State/Shell 源码和测试文件，并登记 [ADR-0364](../DECISIONS.md#adr-0364-staging-state-与-shell-修复合入)。沿用主线的 Workspace 修复 `76d8327a…`。
保留 SQLite Schema 4、IPC 9、单写锁接管及批准和审计边界。PID 复用导致的接管问题为 `BLOCKED`，另行裁定。
必要验证包括基于同一主线和源码字节的 Linux 开发机 State/Shell 定向回归、文档与差异检查，以及合入前的私有 Staging CI。出现代码漂移、权限语义变化或验证失败时，先定位原因，再继续依赖步骤。
已授权本地提交、本地 `main` 快进、推送集成分支及 CI 通过后合入私有 Staging `main`。Win7 实机、正式门 A/B、公开推送和发版需另行授权。

负责人要求同步本地 `main` 与私有 Staging、检查修复并推进 Win7 实机验证。本轮续期诊断回归修复为 `APPROVED_FOR_IMPLEMENTATION`。
实际分支 `dev/a9-staging-lock-diagnostics`，基线 `040afee4…`。修复交替错误码绕过十分钟诊断节流的问题，保留各错误首次报告、锁续期和接管判据。
验证旧基线反例、新代码回归、私有 Staging CI 和合入提交的开发包。Win7 实机采用 `DEV_CHANNEL`，保留原 Alpha.10 与历史证据。正式门 A/B、公开推送和发布另行授权。
同轮 Windows CI 在 `7c0b0a51…` 复现大文件复制目标身份失败，在 `2b0ebaec…` 复现复制入口的不同文件误判。本地分支 `dev/a9-staging-copy-file-identity` 承接这些修复，统一复制路径的身份精度。
保留复制、取消、权限与路径拒绝契约。稳定外部目录的删除和移动各自验证，保留原夹具和断言。验证使用同一 Windows CI 反例、开发机 Workspace 定向回归和新开发包的 Win7 验证。

本轮 A9-75 提示与 Windows 回归修复（负责人要求“按照推荐修复并推进win7实机验证”）为 `APPROVED_FOR_IMPLEMENTATION`。
实际分支 `dev/a9-75-win7-followup`，基线 `da634c63…`。修复默认权限确认提示、F-022 目录身份验证夹具与 NTFS junction 错误分类。
保留既有权限策略、路径拒绝、批准绑定和审计。验证使用旧基线反例、健康对照、受影响模块和提交字节检查。
在既有开发通道限额内执行 Windows 7 SP1 x64 普通用户桌面验证。绑定实际源码、开发包、执行输入和运行身份。
身份、完整性、权限、容量或生命周期不满足时停止依赖动作。正式门 A/B、公开推送和发版另行授权。
负责人批准独立分支本地提交，以及 `a975-repair` 在已批准时段用 29 GB 上限交接未活动的 `a972dev` 锁。
保留正在运行的 Alpha.10 和历史证据，实机验证使用隔离目录与零外部模型请求。

2026-11-25 UTC 验证结果：开发机复现原权限提示与目录重定向的分类偏差，修复后相关测试合计 234 项通过。开发包绑定源码 `76d8327a…`、ZIP `113c088e…`、manifest `27a492dd…`。
Win7 `DEV_CHANNEL` run `7cd2fb77…`：普通 `agent` / Session 1 / Medium 核验 4,570 个 manifest 文件并正常开窗退出。真实 NTFS junction 的两条拒绝路径均返回 `A9_TRANSFER_REPARSE`。
旧 ACL 夹具在 Win7 拒绝枚举，仍允许已知子文件解析与读取。改后的 F-022 在解析接口定点注入 `EACCES`，取得 `PATH_IDENTITY_UNKNOWN`，健康对照可读。包内 Chromium 和 Preload 的可控 IPC 链路验证了权限未确认与已确认两种通知状态。
实机收尾确认本轮进程、计划任务均为 0，锁未活动。原 Alpha.10 的四个进程保持运行。回收报告和绑定记录在主工作区 `outputs/a9-75-win7-followup/`。
该次实机验证批次的 Windows Server 2022 CI 复跑、正式门 A/B、推送和发布均为 `NOT_PERFORMED`。

本轮全项目体验与交互重构（2026-11-25 UTC，负责人任务书「复杂留给系统，不要留给用户」八条原则及“再次进行独立审核并合并到main”明确指令）：`APPROVED_FOR_IMPLEMENTATION`，实际分支 `t3/ux-interaction-overhaul`（合并 A9-75 主线 `a39d680` 并完成独立复审 P1/P2 修复）。
交付 A9 工作台（`workbench.html`、`a9-workbench.js`、`a9-workbench.css`、`a9-card-renderers.js`、`a9-question-card.js`、`a9-composer-state.js`）的文案去黑话、检查器自动读取、行内/轻量提示、矢量图标、开闭动画、加载态、渐进式设置、图片输入按模型识别与首次工作区自动启用标准开发模式（[ADR-0362](../DECISIONS.md#adr-0362-全项目体验与交互重构复杂留给系统)，Accepted）。
不改 Schema IPC、持久化格式、TrustedShell/Runner 与依赖；旧 A8 入口（`index.html`、`renderer.js`、`session-ui.js`、`a9-agent-panel.js`）仅用于历史 smoke，不在本轮修改范围。
必要验证为开发机全量模块构建与 Jest 回归（含 Shell/Release/Electron 22 真实渲染 smoke）、产品 JS 语法检查、`npm run docs:check`、`git diff --check` 与 Hydrogen 独立复审 `PASS`；Win7 实机、正式门 A/B 与公开推送不在本轮范围内。

本轮私有 `staging` CI 修复（2026-11-24 UTC，负责人回复“同意”）：`APPROVED_FOR_IMPLEMENTATION`，实际分支 `box/staging-ci-fix`，基线 `d757b5dc…`。
交付目标仅限私有远端 `staging`（`allin2/win7-coding-agent-staging`，绝不推送公开 `origin`）：向 `staging` 补推既有历史候选轻量标签 `backup/integrated-snapshot-20260731`（指向 `8b032772…`）、修复 Workspace/Shell/Gateway/Runner/Git Adapter 在 macOS/Windows/Linux CI 的失败用例及 `a9-office-transfer` 8.3 根目录边界与 `fs-denial` 安全约束，并补齐 `ADR-0361` 与 `WIN7_CONSTRAINTS.md` `6 `D-022`。
保持 `docs/status/latest-validation.json`、`scripts/check_docs.mjs`、`.github/workflows/ci.yml` 及主工作树 `/data/workspace/AgentForWin7` 原样不变；不新增产品运行时依赖或系统权限；Win7 SP1 x64 实机、683 秒排查、正式门 A/B 与发版不在本轮范围内。
必要验证为开发机（Node `20.17.0`）`npm run test:local`、80 字符 `TMPDIR` 定向验证、`npm run docs:check`、`git diff --check`、UTF-8 无 BOM / LF 检查，以及独立只读审查达到 `P0=0, P1=0`。
发现新增 P0/P1、源码漂移、权限/安全边界变化或 GitHub PR API 认证缺失时，按实报告阻塞，不绕过安全检查或认证。

本轮 A9-71 与收件箱提醒合入（负责人明确要求“尝试解决问题并合入”）为 `APPROVED_FOR_IMPLEMENTATION`。
在 `integration/a9-71-inbox-main` 以 `8ec0174b…` 为基线合并 `76affa21…`，其包含 A9-71 交接 `8e8caa57…`。
交付本地 `main` 同目录单写多只读、收件箱与提醒。保持 Phase C 的状态转移、锁处置及历史归属，沿用 IPC 9、SQLite Schema 4 与现有工具权限。
原工作树未提交改动单独保留。实际影响为 Core、State、Workspace、Shell 和普通夹具。现有开发机与 Win7 开发证据绑定原分支。
先编译依赖，再用开发机 Electron 22 和本地 SSE 验证同目录写入、只读并发、单会话停止、模式升级与撤销。随后验证提醒生命周期、跨会话归属、Phase C 锁处置以及 State/Shell 日常集合、ADR 和文档。
本地提交与合入在范围内。目标机运行、推送、发布、正式门 A/B 与 683 秒排查属于本轮之外。源码漂移、安全、持久化或生命周期检查失败时，暂停依赖合入直至原因闭环。

本轮 A9-72 alpha.9 集成整合与发布准备（2026-11-20 UTC，负责人明确指示“推动正式发版”，选择选项甲限定接受发版路径）：`APPROVED_FOR_IMPLEMENTATION`，实际分支 `box/phase-abc-p1-repair`，基线 `c00cb8c0…`。
交付 `0.3.0-alpha.9` / `WIN7-63` 发版 Profile 与输入锁 `release/win7-product-v3/a9-alpha9-input-lock.json`（`A9-ALPHA9-INPUTS-D013-V26-MANAGED`），完整整合体检 Phase ABC（C1～C6、B1、B3）及 P1 锁处置修复（ADR-0347～ADR-0353）；
单次构建预发布包 `Win7CodingAgent-0.3.0-alpha.9-win7-x64.zip`；绑定 Windows 7 SP1 x64 DEV_CHANNEL 21/21 PASS 实机证据（`outputs/phase-abc-p1-win7/RESULT_FINAL.json`），出具限定接受记录。
保持 Electron 22.3.27、SQLite 3.43.1/ABI 110 与 D-013 v26 managed 精确原生二进制不变，不新增系统权限；公开推送与发布由负责人逐次批准。任务书见 A9_72_ALPHA9_RELEASE.md。

本轮健康体检与质量提升（负责人授权“同意，sonnet5.5high 修复，opus5.5high审核”、“允许；并开启phaseb”及“继续推进phase C”）：`APPROVED_FOR_IMPLEMENTATION`，实际分支 `main`，基线 `ba7c9de`。
交付 Phase A 快速修复（本地提交 `fda0aee`）、Phase B 体验与质量提升（本地提交 `35678eb`，ADR-0339）、Phase C 长期架构优化批次 1（C5 文档瘦身治理、C4 Gateway 网络策略收敛、C6 Win7 SP1 运行时与供应链安全策略规范，ADR-0340）、Phase C 批次 2（C2 状态机强制转态表、C3 事件驱动快照推送，ADR-0341）以及 Phase C 批次 3（C1 巨石文件拆分模块化与审查加固）。
必要验证为 7 模块编译、设计安全门、全量单元测试与文档一致性检查；证据仅为开发机（Node 20.17.0），Win7/Win10 实机为 `NOT_PERFORMED`。
保护既有未跟踪目录 `scripts/dashboard/`，不新增系统权限，未公开推送。

快照与 SQLite 遗留修复为 `APPROVED_FOR_IMPLEMENTATION`，实际分支 `main`，基线 `234dbd8`。
交付活跃输出期间的快照缓存、托管事实幂等写入与批量归属读取、收件箱批量汇总及事件类型索引。
保持现有 IPC、schema v4、托管事实审计与进程权限。以真实 SQLite 的 State 和 Shell 开发机回归、查询计划与独立只读审查核查。
独立审查中导致启动失败、错误归属或陈旧缓存的问题先修复，再完成开发机回归。提交、推送与 Win7 实机验证另按已批准范围执行。
第 24 轮复核的三项 P1 沿用本范围，修复基于 `staging/box/health-check-phase-abc` 的 `21dbc389…`，在独立工作树实施。
验证同一份反例在交接提交和修复工作树的结果，覆盖同一会话的历史归属、处置诊断与两种关闭选择。归属不明确时保留工作区锁。
第四轮独立复审的三项 P1 沿用本范围。核对原归属、最新相关处置以及跨连接改绑后的实际锁行。两种关闭选择均须保留有损坏工作区的锁，并释放健康工作区的锁。

本轮 A9 Settings 设置项（负责人任务书，基线 0153b394）：`APPROVED_FOR_IMPLEMENTATION`，实际分支 `box/a9-settings`。交付上下文预算、输入框上限、thinking 模式与思考强度设置及其 Provider/Core/Gateway 配置链路；保持 schemaVersion、不改专用 DeepSeek Provider、不新增依赖。必要验证与停止条件见 `A9_SETTINGS_CONTEXT_COMPOSER_THINKING.md`，证据目录为 `outputs/wp-a9-settings/a9-settings/`。

本轮测试临时目录修复（负责人回复“再次进行检查，没有问题的话按照推荐进行修改”）：
`APPROVED_FOR_IMPLEMENTATION`，实际分支 `main`，基线 `7b820785…` 加既有工作区修改，记录见
[ENGINEERING_05](ENGINEERING_05_ALPHA_DELIVERY.md#2026-11-08-测试临时目录生命周期修复)。
交付 Shell/Workspace/Core/State/Runner 测试中确认遗漏的临时目录清理，覆盖断言失败与初始化失败；仅修改测试夹具和交付记录。
必要验证为受影响依赖构建、测试/静态检查、失败路径检查、运行前后残留核对及文档/差异检查；证据仅为开发机。
保留既有修改，不删除现存临时目录，不改产品、系统配置、既有隔离脚本、冻结候选和历史证据，不提交或推送。
发现产品缺陷、需要新增依赖/权限或变更正式验收判据时停止依赖动作。
本轮本地交付 COMPLETE：19 个测试文件、1103 项开发机定向回归和 12 项收尾检查 PASS，各轮隔离目录均为 0 残留。
标准集成入口的既有 State 依赖缺失未修复；定向验证所用现有工具、首败和清理记录见上述任务书。
后继负责人授权删除现存 1273 项，并明确允许按固定清单顺序移入废纸篓：清理 COMPLETE，原位置剩余 0、恢复项 1273。
同卷移动未释放空间，未清空废纸篓；准确清单、逐项校验与恢复路径见上述任务书的后继清理记录。

本轮 CI 维护范围（负责人回复“按照上面的建议推进”）：`APPROVED_FOR_IMPLEMENTATION`，实际分支 `main`，基线 `82729c35…`。
交付两组旧测试与 ADR-0314 对齐、[A9-48 `9](A9_48_ALPHA5_WORKBENCH_RELEASE.md#9-发布时公开仓库-ci-失败补记与本地修复)事实补记，以及公开仓库暗色主题工作流改为手动触发。
仅修改测试夹具、断言、工作流触发条件与相关文档；产品、冻结候选和历史证据保持原字节。
必要验证为 Shell 编译/静态门与完整模块测试、`docs:check`、`git diff --check`；结果只记开发机。
本轮本地交付后由负责人决定提交、公开推送与 PR #14 合并；不新建 Box、不取消已有任务。
出现产品缺陷、权限/依赖变化或无关改动冲突时停止依赖动作，报告具体边界。
本轮本地交付 COMPLETE：开发机 main `82729c35…` 加本次补丁，完整 Shell 63 个文件、1445 项用例 PASS；
七模块依赖编译、Shell 静态门、文档/格式与工作流 YAML 检查 PASS，测试临时目录已删除。
原有其他任务改动保留，远端尚无本次修复结果，详见 A9-48 `9。
后继负责人回复“推送”，授权单独提交本轮改动并推送公开 `origin/main`；PR #14 合并仍待决定。

本轮 A9-64/A9-65 收口（2026-11-12，负责人要求“推进64，65收口”）：
`APPROVED_FOR_IMPLEMENTATION`。实际主线基线 `4dfabf18…`，保留既有 dirty/untracked。
A9-65 收口包含已独立复核返修的本地提交、合入 main、接口决定补记、任务登记及受影响消费者验证。
A9-64 只固定 `923bf875…` 的独立审查输入并登记任务；审查由负责人转交，最终审查结论到达前不合入产品。
后继独审返回P1阻断，负责人将报告转回本收口任务。按原批准范围在a9-64分支修复目录替换竞态、补区分度回归并协调任务书；main只登记状态与文档，独立复核前仍不合入产品。
后继独立复审返回e7905f53…建议合入，原P1反例关闭。按既有收口授权整合本地main、登记ADR-0330并验证组合消费者；保留原FAIL、分支及既有dirty。准确合并8069a5ba…，结果仅开发机。
本轮不新增产品能力、依赖、系统权限或远端写入。Win7 新窗口、打包、门 A/B、公开推送与发布均未授权。
安全、完整性、生命周期或源码漂移失败停止依赖动作；普通集成失败在原范围内最小修复并保留首失败。

批次3、5（2026-11-12，负责人要求使用InstaBox开发）：A9-66/67 已完成开发、独审/G0/G1、本地整合与 Win7 限定接受（WIN7-61，ADR-0332），结论 `A9_66_A9_67_WIN7_61_PASS_WITH_KNOWN_LIMITS`，已移入已关闭任务。任务书定义全部15项finding的复核处置；本地 main 已提交，未公开推送。

本轮 A9-69 alpha.8 集成整合与发布准备（2026-11-16 UTC，负责人确认“同意”，后继批准 `WIN7-62` Win7 窗口并选择选项甲限定接受及公开发布）：
`COMPLETE`，产品源码提交 `585ea92b…`，结论 `A9_69_WIN7_62_PASS_WITH_KNOWN_LIMITS`（ADR-0333 / ADR-0320），已移入已关闭任务。

A9-71 同目录一写多只读并行对话已完成开发机验证和独立复审。负责人于 2026-11-16 回复“批准甲”。
云端接续分支为 `staging/box/a9-71-cloud-handoff`，开发机证据绑定见[任务书 `8](A9_71_SAME_WORKSPACE_READONLY_CONCURRENCY.md#8-云端接续基线)。
左栏分组、提醒和通知见[接续待办](../plans/A9_INBOX_REMINDERS_AND_SAME_WORKSPACE_CONVERSATIONS.md#7-云端接续待办)。

A9-74 为收件箱与提醒的主线任务号。源分支 box/a9-72-inbox-reminders 延续 A9-71 的 8e8caa57…，源尖端为 76affa21…。主线接续决定见 ADR-0357～ADR-0360，Win7 开发证据与组合验证见下表任务书。

| 任务书 | 类型 | 状态 | Phase-Gate | Win7 验证 |
|---|---|---|---|---|
| [A9-76（Alpha.11 正式验收与发布）](A9_76_ALPHA11_RELEASE.md) | PRODUCT_RELEASE | APPROVED_FOR_IMPLEMENTATION | NOT_PERFORMED | NOT_PERFORMED |
| [A9-77（运行中补充本轮，ADR-0367）](A9_77_IN_TURN_STEERING.md) | PRODUCT_EXPERIENCE | APPROVED_FOR_IMPLEMENTATION | A9_77_DEVELOPER_VERIFIED | NOT_PERFORMED |
| [A9-78（纯内网办公与执行优化第 1 批）](A9_78_LOCAL_OFFICE_EXECUTION_BATCH1.md) | PRODUCT_EXPERIENCE | APPROVED_FOR_IMPLEMENTATION | A9_78_IMPLEMENTATION_AUTHORIZED | NOT_PERFORMED |
| [A9-79（第二批办公准备：WPS、内网 IMAP 与离线页面）](A9_79_WPS_AND_INTRANET_MAIL_BATCH2.md) | PRODUCT_EXPERIENCE | APPROVED_FOR_IMPLEMENTATION | A9_79_IMPLEMENTATION_AUTHORIZED | NOT_PERFORMED |
| [A9-74（收件箱与提醒，原功能分支 A9-72，ADR-0358）](A9_72_INBOX_REMINDERS.md) | PRODUCT_EXPERIENCE | APPROVED_FOR_IMPLEMENTATION | A9_74_DEVELOPER_VERIFIED | NOT_PERFORMED |
| [A9-71（同目录一写多只读并行对话，ADR-0357）](A9_71_SAME_WORKSPACE_READONLY_CONCURRENCY.md) | PRODUCT_EXPERIENCE | APPROVED_FOR_IMPLEMENTATION | A9_71_DEVELOPER_VERIFIED | NOT_PERFORMED |
| [A9-70（第一批办公场景改造：文件整理、模板套打与只读邮箱接口；文件整理及配对转移后端已实施，开发机检查中）](A9_70_OFFICE_WORKFLOW_BATCH1.md) | PRODUCT_EXPERIENCE | APPROVED_FOR_IMPLEMENTATION | A9_70_IMPLEMENTATION_AUTHORIZED | NOT_PERFORMED |
| [A9 Settings：上下文预算、输入框上限与 thinking 设置](A9_SETTINGS_CONTEXT_COMPOSER_THINKING.md) | PRODUCT_EXPERIENCE | APPROVED_FOR_IMPLEMENTATION | A9_SETTINGS_IMPLEMENTATION | NOT_PERFORMED |
| [A9-65（已合入本地main；开发机收口完成，Win7未执行）](A9_65_VISIBLE_WAITS_AND_DIAGNOSTICS.md) | PRODUCT_RELIABILITY_HARDENING | APPROVED_FOR_IMPLEMENTATION | A9_65_DEVELOPER_VERIFIED | NOT_PERFORMED |
| [A9-64（已合入本地main；开发机收口完成，Win7未执行）](A9_64_SEARCH_LIST_RESPONSIVENESS.md) | PRODUCT_RELIABILITY_HARDENING | APPROVED_FOR_IMPLEMENTATION | A9_64_DEVELOPER_VERIFIED | NOT_PERFORMED |
| [A9-63（fail-loud 批次 1：清理期限与持久化、Git 投影诊断；开发机交付完成）](A9_63_FAIL_LOUD_BATCH1.md) | Reliability Hardening | APPROVED_FOR_IMPLEMENTATION | A9_63_DEVELOPER_VERIFIED | NOT_PERFORMED |
| [A9-62（主进程诊断落盘与进程级兜底；开发机交付完成，见 ADR-0328）](A9_62_DIAGNOSTIC_FLIGHT_RECORDER.md) | PRODUCT_RELIABILITY_HARDENING | APPROVED_FOR_IMPLEMENTATION | A9_62_DEVELOPER_VERIFIED | NOT_PERFORMED |
| [A9-61（开发机交付完成；Win7复验未执行）](A9_61_CHECKPOINT_RESPONSIVENESS.md) | PRODUCT_RELIABILITY_BUGFIX | APPROVED_FOR_IMPLEMENTATION | A9_61_DEVELOPER_VERIFIED | NOT_PERFORMED |
| [A9-59（alpha.8；Win7与真实DeepSeek开发验证完成，窗口已关闭）](A9_59_ALPHA8_CLOSEOUT.md) | PRODUCT_RELEASE | APPROVED_FOR_IMPLEMENTATION | A9_59_DEVELOPER_VERIFIED | DEV_CHANNEL |
| [A9-58（历史搜索与交付卡；Win7开发验证完成，窗口已关闭，见`7.4）](A9_58_HISTORY_SEARCH_AND_DELIVERY_CARDS.md) | PRODUCT_EXPERIENCE | APPROVED_FOR_IMPLEMENTATION | A9_58_DEVELOPER_VERIFIED | DEV_CHANNEL |
| [A9-57（只读浏览；Win7 开发验证完成，窗口已关闭，见`6.7）](A9_57_BROWSE_WHILE_RUNNING.md) | PRODUCT_EXPERIENCE | APPROVED_FOR_IMPLEMENTATION | A9_57_DEVELOPER_VERIFIED | DEV_CHANNEL |
| [A9-56（默认对话Full Access、底部精简与行右键菜单）](A9_56_CHAT_ENTRY_AND_CONTEXT_MENU.md) | PRODUCT_EXPERIENCE | APPROVED_FOR_IMPLEMENTATION | A9_56_DEVELOPER_VERIFIED | NOT_PERFORMED |
| [A9-55（默认工作目录；Win7开发级运行完成，窗口已关闭，见`9.7）](A9_55_DEFAULT_WORKDIR.md) | PRODUCT_EXPERIENCE | APPROVED_FOR_IMPLEMENTATION | A9_55_DEVELOPER_VERIFIED | DEV_CHANNEL |
| [A9-54（侧边栏“已结束”改为保存的状态；InstaBox 工作包开发）](A9_54_SIDEBAR_SETTLE.md) | PRODUCT_EXPERIENCE | APPROVED_FOR_IMPLEMENTATION | A9_54_DEVELOPER_VERIFIED | DEV_CHANNEL |
| [A9-52（alpha.7 多工作区并行与对话入口）](A9_52_MULTIWORKSPACE_CONVERSATIONS.md) | PRODUCT_EXPERIENCE | APPROVED_FOR_IMPLEMENTATION | A9_52_DEVELOPER_VERIFIED | NOT_PERFORMED |
| [A9-50（Composer 状态与显式排队输入；开发机交付完成）](A9_50_QUEUED_INPUT.md) | PRODUCT_EXPERIENCE | APPROVED_FOR_IMPLEMENTATION | A9_50_DEVELOPER_VERIFIED | NOT_PERFORMED |
| [A9-49（受限运行时接口与 HTTP 错误体有界接收；`8.2 Win7 开发级验证完成）](A9_49_RUNTIME_FAILURE_HARDENING.md) | RELIABILITY_HARDENING | APPROVED_FOR_IMPLEMENTATION | A9_49_DEVELOPER_VERIFIED | DEV_CHANNEL |
| [ENGINEERING_06（InstaBox 开发环境接入；`1.19 三台角色机 Codex 独立账号登录）](ENGINEERING_06_INSTABOX_ENVIRONMENT.md) | ENGINEERING_TOOLING | APPROVED_FOR_IMPLEMENTATION | ENGINEERING_06_WORKFLOW_DEVELOPER_VERIFIED | NOT_PERFORMED |
| [A9-42（Win7 轻量工具与文档能力）](A9_42_LIGHTWEIGHT_AGENT_TOOLS.md) | EXECUTION_CAPABILITY | APPROVED_FOR_IMPLEMENTATION | A9_42_IMPLEMENTATION_AUTHORIZED | DEV_CHANNEL |
| [A9-41（工作台可读性与交互反馈优化）](A9_41_WORKBENCH_UI_POLISH.md) | PRODUCT_EXPERIENCE | APPROVED_FOR_IMPLEMENTATION | A9_41_DEVELOPER_VERIFIED | NOT_PERFORMED |
| [ENGINEERING_05（连续交付、归档与工作树整合）](ENGINEERING_05_ALPHA_DELIVERY.md) | ENGINEERING_TOOLING_AND_BOUNDED_BUGFIX | APPROVED_FOR_IMPLEMENTATION | ENGINEERING_05_DEVELOPER_VERIFIED | DEV_CHANNEL_LOCK_REPAIR_PASS |
| [ENGINEERING_03（Win7开发通道；`10.12文件整理专项DEV_CHANNEL完成，窗口关闭）](ENGINEERING_03_WIN7_DEV_CHANNEL.md) | ENGINEERING_TOOLING | APPROVED_FOR_IMPLEMENTATION | ENGINEERING_03_WIN7_SELFTEST_COMPLETE | DEV_CHANNEL_SELFTEST_PASS |
| [ENGINEERING_04（RC 阶段验收耗时削减，草稿，ADR-0284）](ENGINEERING_04_RC_ACCEPTANCE_TIME_REDUCTION.md) | ENGINEERING_TOOLING | DRAFT_READY_FOR_REVIEW | ENGINEERING_04_DRAFT | NOT_PERFORMED |
| [A9-34（重启恢复清理未确认的用户确认处置出口，ADR-0294）](A9_34_RECOVERED_CLEANUP_DISPOSITION.md) | RELIABILITY_HARDENING | APPROVED_FOR_IMPLEMENTATION | A9_34_DEVELOPER_VERIFIED | DEV_CHANNEL |
| [A9-40（后台任务进展、结束同步、开发输入恢复与定向驱动，ADR-0295/0296/0297）](A9_40_BACKGROUND_PROGRESS_VISIBILITY.md) | PRODUCT_EXPERIENCE | APPROVED_FOR_IMPLEMENTATION | A9_40_DEVELOPER_VERIFIED | DEV_CHANNEL |
| [A9-68（checkpoint 恢复对账非阻塞；开发机 1667 全过；Win7 DEV_CHANNEL 13/13 PASS）](A9_68_CHECKPOINT_RECOVERY_NONBLOCKING.md) | PRODUCT_RELIABILITY_HARDENING | DEVELOPER_VERIFIED | A9_68_DEVELOPER_VERIFIED | DEV_CHANNEL |

旧执行流水已转入 [STATUS_LOG](../STATUS_LOG.md#2026-10-26-迁入的任务索引流水)，不再在索引复制当前状态。

## 已关闭任务

| 任务书 | 类型 | 状态 | Phase-Gate | Win7 验证 |
|---|---|---|---|---|
| [A9-73（Alpha.10 / WIN7-64 启动修复已发布）](A9_73_ALPHA10_STARTUP_REISSUE.md) | PRODUCT_RELEASE | COMPLETE | A9_73_WIN7_64_PASS_WITH_KNOWN_LIMITS | DEV_CHANNEL |
| [A9-72（alpha.9 / WIN7-63 限定接受并授权发布）](A9_72_ALPHA9_RELEASE.md) | PRODUCT_RELEASE | COMPLETE | A9_72_WIN7_63_PASS_WITH_KNOWN_LIMITS | DEV_CHANNEL |
| [A9-69（alpha.8 / WIN7-62 限定接受并授权发布）](A9_69_ALPHA8_RELEASE.md) | PRODUCT_RELEASE | COMPLETE | A9_69_WIN7_62_PASS_WITH_KNOWN_LIMITS | DEV_CHANNEL |
| [A9-66（批次3；WIN7-61 限定接受）](A9_66_LARGE_INPUT_RESPONSIVENESS.md) | PRODUCT_RELIABILITY_HARDENING | COMPLETE | A9_66_A9_67_WIN7_61_PASS_WITH_KNOWN_LIMITS | DEV_CHANNEL |
| [A9-67（批次5；WIN7-61 限定接受）](A9_67_NETWORK_AND_BOUNDARY_HARDENING.md) | PRODUCT_RELIABILITY_HARDENING | COMPLETE | A9_66_A9_67_WIN7_61_PASS_WITH_KNOWN_LIMITS | DEV_CHANNEL |
| [A9-60（Win7模拟确认Checkpoint停顿；持续转圈未复现）](A9_60_BULK_FILE_HANG_DIAGNOSIS.md) | DIAGNOSTIC_TOOLING | COMPLETE | A9_60_DIAGNOSIS_COMPLETE | DEV_CHANNEL |
| [A9-53（alpha.7 / WIN7-60 已验收并发布）](A9_53_ALPHA7_MULTIWORKSPACE_RELEASE.md) | PRODUCT_RELEASE | COMPLETE | A9_53_WIN7_60_PASS_WITH_KNOWN_LIMITS | DEV_CHANNEL |
| [A9-51（alpha.6 / WIN7-59 已验收并发布）](A9_51_ALPHA6_QUEUE_RELEASE.md) | PRODUCT_RELEASE | COMPLETE | A9_51_WIN7_59_PASS_WITH_KNOWN_LIMITS | DEV_CHANNEL |
| [A9-48（alpha.5 / WIN7-58 已验收并发布）](A9_48_ALPHA5_WORKBENCH_RELEASE.md) | PRODUCT_RELEASE | COMPLETE | A9_48_WIN7_58_PASS_WITH_KNOWN_LIMITS | DEV_CHANNEL |
| [A9-47（运行中草稿，随 WIN7-58 接受）](A9_47_DRAFT_WHILE_RUNNING.md) | PRODUCT_EXPERIENCE | COMPLETE | A9_48_WIN7_58_PASS_WITH_KNOWN_LIMITS | DEV_CHANNEL |
| [A9-46（工作台改进，随 WIN7-58 接受）](A9_46_WORKBENCH_MINIMAL_INCREMENT.md) | PRODUCT_EXPERIENCE | COMPLETE | A9_48_WIN7_58_PASS_WITH_KNOWN_LIMITS | DEV_CHANNEL |
| [A9-44（v0.3.0-alpha.4 / WIN7-57 暗色主题，已发布并接受）](A9_44_WORKBENCH_DARK_THEME.md) | PRODUCT_EXPERIENCE | COMPLETE | A9_44_WIN7_57_PASS_WITH_KNOWN_LIMITS | A9_44_WIN7_57_PASS_WITH_KNOWN_LIMITS |
| [A9-45（严格模板 system 消息兼容修复，随 WIN7-57 接受）](A9_45_SYSTEM_MESSAGE_COMPATIBILITY.md) | PRODUCT_COMPATIBILITY_BUGFIX | COMPLETE | A9_44_WIN7_57_PASS_WITH_KNOWN_LIMITS | A9_44_WIN7_57_PASS_WITH_KNOWN_LIMITS |
| [A9-43（v0.3.0-alpha.3 / WIN7-56 已签发并发布，ADR-0311）](A9_43_ALPHA3_WIN7_56_RELEASE.md) | RELEASE_REISSUE_AND_WIN7_ACCEPTANCE | COMPLETE | A9_43_WIN7_56_PASS_WITH_KNOWN_LIMITS | A9_43_WIN7_56_PASS_WITH_KNOWN_LIMITS |
| [ENGINEERING_01](ENGINEERING_01_VERIFICATION_ENTRY_AND_REPORT_PILOT.md) | ENGINEERING_TOOLING | COMPLETE | COMPLETE | NOT_PERFORMED |
| [DOCS_06](DOCS_06_GOVERNANCE_CHECK_AND_LIFECYCLE.md) | DOCUMENTATION_GOVERNANCE | COMPLETE | COMPLETE | N/A |
| [A9-14](A9_14_D013_CMD_VERBATIM_AND_WIN7_22.md) | NATIVE_RUNTIME_COMPATIBILITY_AND_RELEASE_RECOVERY | COMPLETE | A9_14_WIN7_22_GO_FOR_ALPHA | WIN7_22_GO_FOR_ALPHA |
| [A9-15](A9_15_UI_PROGRESS_FEEDBACK.md) | PRODUCT_EXPERIENCE_HARDENING | COMPLETE | A9_15_WIN7_UI_INTEGRATION_PASS | WIN7_28_PASS |
| [A9-22](A9_22_WIN7_38_REISSUE_AND_ACCEPTANCE.md) | RELEASE_REISSUE_AND_WIN7_ACCEPTANCE | COMPLETE | A9_22_WIN7_38_VALIDATION_KIT_DEFECT_NOT_PASS | WIN7_38_G2_FAILED_VALIDATION_KIT_DEFECT |
| [A9-23](A9_23_WIN7_39_REISSUE_AND_ACCEPTANCE.md) | RELEASE_REISSUE_AND_WIN7_ACCEPTANCE | COMPLETE | A9_23_WIN7_39_A9_20_A9_21_PASS | WIN7_39_A9_20_A9_21_PASS_WITH_KNOWN_LIMITS |
| [A9-25](A9_25_WIN7_40_REISSUE_AND_ACCEPTANCE.md) | RELEASE_REISSUE_AND_WIN7_ACCEPTANCE | COMPLETE | A9_25_WIN7_41_A9_24_PASS | WIN7_41_A9_24_PASS_WITH_KNOWN_LIMITS |
| [A9-26](A9_26_RELIABILITY_BATCH_1.md) | RELIABILITY_HARDENING | COMPLETE | A9_26_WIN7_42_PASS | WIN7_42_A9_26_PASS_WITH_KNOWN_LIMITS |
| [A9-27](A9_27_WIN7_42_REISSUE_AND_ACCEPTANCE.md) | RELEASE_REISSUE_AND_WIN7_ACCEPTANCE | COMPLETE | A9_27_WIN7_42_A9_26_PASS | WIN7_42_A9_26_PASS_WITH_KNOWN_LIMITS |
| [A9-28](A9_28_RELIABILITY_CONTRACT_GAPS.md) | RELIABILITY_HARDENING | COMPLETE | A9_28_WIN7_42_PASS | WIN7_42_A9_26_PASS_WITH_KNOWN_LIMITS |
| [A9-29](A9_29_AUDIT_AND_PROVIDER_COMPLETENESS.md) | SECURITY_AND_RUNTIME_HARDENING | COMPLETE | A9_29_WIN7_42_PASS | WIN7_42_A9_26_PASS_WITH_KNOWN_LIMITS |
| [A9](A9_TRUSTED_AGENT_RUNTIME.md) | PRODUCT_RUNTIME | COMPLETE | A9_ALPHA1_PASS | WIN7_19_GO_FOR_ALPHA |
| [DOCS_02](DOCS_02_DOC_CHECK_IGNORED_PATHS.md) | DOCUMENTATION_GOVERNANCE | COMPLETE | COMPLETE | N/A |
| [DOCS_03](DOCS_03_A9_16_PROBE_GATE_EVIDENCE_ISOLATION.md) | EVIDENCE_GOVERNANCE | COMPLETE | COMPLETE | N/A |
| [DOCS_04](DOCS_04_DOC_LINK_TARGETS_TRACKED.md) | DOCUMENTATION_GOVERNANCE | COMPLETE | COMPLETE | N/A |
| [DOCS_05](DOCS_05_REPORT_VAGUE_WORDING_CHECK.md) | DOCUMENTATION_GOVERNANCE | COMPLETE | COMPLETE | N/A |
| [INTEGRATION_03](INTEGRATION_03_A4_A6_A5_CLOSEOUT.md) | INTEGRATION_CLOSEOUT | COMPLETE | A7_GATE_PASS_FOR_WIN7_V1_RC | NO_NEW_WIN7_EXECUTION |
| [RC_01](RC_01_WIN7_RELEASE_CANDIDATE.md) | RELEASE_CANDIDATE | COMPLETE | RC_PASS | PASS |

## 历史合同与保留事项

Phase 1/2、历史 SPIKE 和部分 A9 合同仍有未验证或保留事项。新增实施另立当前任务，不借用历史授权。

| 任务书 | 类型 | 状态 | Phase-Gate | Win7 验证 |
|---|---|---|---|---|
| [A9-39（r100 WIN7-55门B已签发：正式执行总控f9ae2982 PASS+补充组cdb82d32 PASS含M5 sent=22；独立审核0P0/0P1；ADR-0286结论A9_39_WIN7_55_BATCH2_PASS_WITH_KNOWN_LIMITS）](A9_39_ALPHA2_FINAL_CANDIDATE.md) | RELEASE_REISSUE_AND_GATE_A_PREPARATION | APPROVED_FOR_IMPLEMENTATION | A9_39_IMPLEMENTATION_AUTHORIZED | A9_39_WIN7_55_BATCH2_PASS_WITH_KNOWN_LIMITS |
| [A9-38](A9_38_BASIC_CREDENTIAL_REDACTION.md) | PRODUCT_HARDENING | APPROVED_FOR_IMPLEMENTATION | A9_38_DEVELOPER_VERIFIED | NOT_PERFORMED |
| [A9-37（ADR-0247）](A9_37_CHECKPOINT_SECRET_CLASSIFICATION.md) | PRODUCT_HARDENING | APPROVED_FOR_IMPLEMENTATION | A9_37_DEVELOPER_VERIFIED | NOT_PERFORMED |
| [A9-32](A9_32_EXPLICIT_TASK_CONTINUE.md) | EXECUTION_CAPABILITY | APPROVED_FOR_IMPLEMENTATION | A9_32_IMPLEMENTATION_AUTHORIZED | NOT_PERFORMED |
| [A9-33](A9_33_BATCH_2_WIN7_ACCEPTANCE.md) | RELEASE_REISSUE_AND_WIN7_ACCEPTANCE | APPROVED_FOR_IMPLEMENTATION | A9_33_IMPLEMENTATION_AUTHORIZED | A9_33_WIN7_45_BATCH2_PASS_WITH_KNOWN_LIMITS |
| [A9-35](A9_35_MANAGED_START_FAILURE.md) | PRODUCT_HARDENING | APPROVED_FOR_IMPLEMENTATION | A9_35_IMPLEMENTATION_AUTHORIZED | NOT_PERFORMED |
| [A9-36](A9_36_ALPHA2_SUPPLEMENTAL_ACCEPTANCE.md) | ALPHA2_SUPPLEMENTAL_ACCEPTANCE | APPROVED_FOR_IMPLEMENTATION | A9_36_DEVELOPER_VERIFIED | NOT_PERFORMED |
| [ENGINEERING_02](ENGINEERING_02_WIN10_ENTRY_AND_INPUT_BINDING.md) | ENGINEERING_TOOLING | APPROVED_FOR_IMPLEMENTATION | ENGINEERING_02_FINAL_SINGLE_ATTEMPT_HALTED_TOOL_PATH | NOT_PERFORMED |
| [A8](A8_AGENT_FIRST_PRODUCT_EXPERIENCE.md) | PRODUCT_EXPERIENCE | APPROVED_FOR_IMPLEMENTATION | A8_IMPLEMENTATION_AUTHORIZED | NOT_PERFORMED_EXTERNAL_ENV_UNAVAILABLE |
| [A9-17](A9_17_STARTUP_MEMORY_OPTIMIZATION.md) | STARTUP_PERFORMANCE_HARDENING | APPROVED_FOR_IMPLEMENTATION | A9_17_IMPLEMENTATION_AUTHORIZED | NOT_PERFORMED |
| [A9-30](A9_30_SHELL_STREAMING.md) | EXECUTION_CAPABILITY | APPROVED_FOR_IMPLEMENTATION | A9_30_DEVELOPER_VERIFIED | NOT_PERFORMED |
| [A9-31](A9_31_BACKGROUND_PROCESS_TOOLS.md) | EXECUTION_CAPABILITY | APPROVED_FOR_IMPLEMENTATION | A9_31_DEVELOPER_VERIFIED | NOT_PERFORMED |
| [A9-08](A9_08_POST_REVIEW_HARDENING.md) | PRODUCT_HARDENING | APPROVED_FOR_IMPLEMENTATION | FIX_BEFORE_ALPHA | WIN7_20_NOT_PERFORMED |
| [A9-09](A9_09_D013_TRUSTED_SHELL_PROFILE.md) | NATIVE_RUNTIME_HARDENING | APPROVED_FOR_IMPLEMENTATION | A9_09B_READY_FOR_WIN10_DOUBLE_BUILD | WIN7_20_NOT_PERFORMED |
| [A9-10](A9_10_TEXT_READ_HARDENING.md) | PRODUCT_HARDENING | APPROVED_FOR_IMPLEMENTATION | A9_10_DEVELOPER_VERIFIED_PENDING_WIN7 | WIN7_20_NOT_PERFORMED |
| [A9-11](A9_11_POST_V25_USABILITY_SECURITY_HARDENING.md) | PRODUCT_HARDENING | APPROVED_FOR_IMPLEMENTATION | A9_11_DEVELOPER_VERIFIED_PENDING_WIN7 | WIN7_20_NOT_PERFORMED |
| [A9-12](A9_12_POST_REVIEW_RECOVERY_AND_UI_HARDENING.md) | PRODUCT_HARDENING | APPROVED_FOR_IMPLEMENTATION | A9_12_DEVELOPER_VERIFIED_PENDING_WIN7 | WIN7_20_NOT_PERFORMED |
| [A9-13](A9_13_WIN7_19_SCHEMA_V4_COMPATIBILITY.md) | PRODUCT_COMPATIBILITY_AND_RELEASE_RECOVERY | APPROVED_FOR_IMPLEMENTATION | A9_13_G0_SOURCE_FREEZE_APPROVED | WIN7_21_NOT_PERFORMED |
| [A9-16](A9_16_ALPHA2_REVIEW_STREAMING_RESPONSIVE_UI.md) | ALPHA2_PRODUCT_REQUIREMENTS | APPROVED_FOR_IMPLEMENTATION | A9_16_WIN7_36_UI_SUBSET_INTEGRATION_PASS_EQUIVALENCE | WIN7_30_G2_FAILED / WIN7_31_G3_FAILED / WIN7_32_G3_FAILED / WIN7_33_G2_FAILED / WIN7_34_UI_SUBSET_INTEGRATION_PASS / WIN7_35_G3_UI_FAILED / WIN7_36_UI_SUBSET_INTEGRATION_PASS_WITH_REACHABLE_RESPONSIVE_EQUIVALENCE |
| [A9-19](A9_19_LIVE_PROGRESS_AND_WORKBENCH_LAYOUT.md) | PRODUCT_EXPERIENCE | APPROVED_FOR_IMPLEMENTATION | A9_19_WIN7_37_LIVE_PROGRESS_AND_LAYOUT_PASS_EQUIVALENCE | WIN7_37_LIVE_PROGRESS_AND_LAYOUT_PASS_WITH_REACHABLE_RESPONSIVE_EQUIVALENCE |
| [A9-20](A9_20_GIT_CONFIRMATION_CLASSIFIER_HARDENING.md) | SECURITY_HARDENING | APPROVED_FOR_IMPLEMENTATION | A9_20_WIN7_39_PASS | WIN7_39_PASS_WITH_KNOWN_LIMITS |
| [A9-21](A9_21_A9_18_SALVAGE_PORT.md) | RUNTIME_MEMORY_AND_STARTUP_HARDENING | APPROVED_FOR_IMPLEMENTATION | A9_21_DEVELOPER_VERIFIED | WIN7_39_PASS_WITH_KNOWN_LIMITS |
| [A9-24](A9_24_REVIEW_MODE.md) | ALPHA2_PRODUCT_FEATURE | APPROVED_FOR_IMPLEMENTATION | A9_24_DEVELOPER_VERIFIED | WIN7_41_A9_24_PASS_WITH_KNOWN_LIMITS |
| [DOCS_01](DOCS_01_DOCUMENTATION_BASELINE.md) | DOCUMENTATION_GOVERNANCE | APPROVED_FOR_IMPLEMENTATION | READY_FOR_REVIEW | N/A |
| [INTEGRATION_01](INTEGRATION_01_ROBUSTNESS_HARDENING.md) | INTEGRATION_HARDENING | APPROVED_FOR_IMPLEMENTATION | IMPLEMENTED_FOR_A3R_SLICE | A3_REAL_MODEL_PUBLIC_NETWORK_PASS |
| [INTEGRATION_02](INTEGRATION_02_WIN7_NONINTERACTIVE_EXECUTION.md) | INTEGRATION_HARDENING | APPROVED_FOR_IMPLEMENTATION | COMPLETE | A4_D013_A5_T05_AND_H3_WIN7_PASS |
| [MVP_01](MVP_01_WIN7_REAL_MACHINE_ACCEPTANCE.md) | MVP_ACCEPTANCE_HARDENING | MVP_ACCEPTED_WITH_DEFERRALS | MVP_ACCEPTED | OWNER_ACCEPTED_FOR_MVP |
| [PHASE_01](PHASE_01_CAPABILITY_PROBE.md) | FORMAL_PHASE | APPROVED_FOR_IMPLEMENTATION | REPAIR_REQUIRED_BEFORE_E1 | — |
| [PHASE_02](PHASE_02_READONLY_CODE_ANALYSIS.md) | FORMAL_PHASE | APPROVED_FOR_IMPLEMENTATION | APPROVED_FOR_IMPLEMENTATION | NOT_PERFORMED |
| [PHASE_03](PHASE_03_MODEL_GATEWAY.md) | FORMAL_PHASE | APPROVED_FOR_IMPLEMENTATION | APPROVED_FOR_IMPLEMENTATION | NOT_PERFORMED |
| [PHASE_04](PHASE_04_WORKSPACE_WRITE.md) | FORMAL_PHASE | APPROVED_FOR_IMPLEMENTATION | APPROVED_FOR_IMPLEMENTATION | NOT_PERFORMED |
| [PHASE_05](PHASE_05_STATE_AUDIT.md) | FORMAL_PHASE | APPROVED_FOR_IMPLEMENTATION | APPROVED_FOR_IMPLEMENTATION | NOT_PERFORMED |
| [PHASE_06](PHASE_06_AGENT_CORE_RUNNER.md) | FORMAL_PHASE | APPROVED_FOR_IMPLEMENTATION | APPROVED_FOR_IMPLEMENTATION | NOT_PERFORMED |
| [PHASE_07](PHASE_07_DESKTOP_SHELL.md) | FORMAL_PHASE | APPROVED_FOR_IMPLEMENTATION | APPROVED_FOR_IMPLEMENTATION | NOT_PERFORMED |
| [PROTOTYPE](PROTOTYPE_FULL_AGENT_SKELETON.md) | ARCHITECTURE_PROTOTYPE | APPROVED_FOR_IMPLEMENTATION | APPROVED_FOR_IMPLEMENTATION | N/A |
| [SPIKE_01](SPIKE_01_WIN7_RUNTIME_BASELINE.md) | SPIKE | APPROVED_FOR_IMPLEMENTATION | N/A (SPIKE) | NOT_PERFORMED |
| [SPIKE_02](SPIKE_02_TERMINAL_CONTAINMENT.md) | SPIKE | APPROVED_FOR_IMPLEMENTATION | N/A (SPIKE) | NO_GO_INTERACTIVE_WINPTY; WIN7_PASS_FOR_LOW_RISK_NONINTERACTIVE_RUNNER |
| [SPIKE_03](SPIKE_03_GIT_ADAPTER.md) | SPIKE | APPROVED_FOR_IMPLEMENTATION | N/A (SPIKE) | NOT_PERFORMED |
| [SPIKE_04](SPIKE_04_STORAGE_INDEX.md) | SPIKE | APPROVED_FOR_IMPLEMENTATION | N/A (SPIKE) | WIN7_PASS |

## 历史说明（保留原文）

### 合流前主工作区指引：当前工作收束（2026-10-22 UTC）

当前产品与实施记录位于 `codex/a9-alpha2-integration-r2@74ac9ef7…`。
该工作树 `docs/tasks/A9_39_ALPHA2_FINAL_CANDIDATE.md` `11.8.86 已记录 WIN7-51 唯一 M2 诊断结束。
Win7 开发通道主链 37/67 PASS；M2 audit_output 超时、整组 FAIL，根因 UNKNOWN。
M3/M6 为 NOT_PERFORMED，M5 仍受常设授权阻断，完整 Alpha 2 未签发。
本轮整理只更新主工作区状态指引与空间候选，不开放新实现、构建或实机运行。
当前完整结论见 [STATUS](../STATUS.md) 顶部；下方 WIN7-45 指引与表格保留原时点事实。
本指引不迁移分支实现授权，也不修改既有任务状态。

### 合流前主工作区指引：第二批任务同步（2026-10-15 UTC）

A9-32/A9-33/A9-35的最新合同、实施与验收状态见[隔离分支任务索引](https://github.com/allin2/win7-coding-Agent/blob/013cf7966c1f5858e2a2c58542d6f9495e88d29e/docs/tasks/README.md)，固定提交 `013cf7966c1f5858e2a2c58542d6f9495e88d29e`。A9-30/31/32产品已整合到该分支，A9-35本地修复也已整合；本主工作区不因状态同步取得对应分支的实现授权。

WIN7-45正式25用例/43断言PASS，执行、回收及独审已结束；KL-12延期且P1/NOT_PERFORMED保留，门B未签。完整Alpha2剩余项见[当前缺口对账](https://github.com/allin2/win7-coding-Agent/blob/013cf7966c1f5858e2a2c58542d6f9495e88d29e/docs/plans/A9_ALPHA2_GAP_DISPOSITION.md#6-win7-45-之后的当前待办对账2026-10-15-utc)。以下原任务表和本地主工作区修改保留；当前第二批签发状态以上述来源为准。

以下说明属于原索引的历史记录。当前工作入口与结论以本页分区及 STATUS 为准。

> SPIKE 任务书只按正式证据同步验证状态。SPIKE_02 的受限结论只开放低风险非交互 Runner；A7 已完成该 Profile 的 RC 装配和验收。交互 winpty、网络隔离、任意 Shell、高风险及未知 Profile 继续 fail-closed。MVP 独立实测结果见 `validation/README.md`、`docs/STATUS.md` 和 `docs/status/latest-validation.json`，不会把 MVP 证据冒充正式任务 Gate。

> A7 已以非快进整合进入 main；任务状态为 `COMPLETE / RC_PASS / Win7 PASS`。
> 该结论只适用于 manifest 锁定的唯一 RC，不开放交互 winpty、任意 Shell、高风险或未知 Profile。

> A8 以负责人确认的 Agent-first 产品需求合同 v1 为唯一产品体验输入，从干净 main 单独启动
> `0.2.0-alpha.1`。A8 不修改或继承 A7 RC 的产品 PASS；完成开发机、Win10、Win7 新候选三层验收前，
> 仍不得写成 `COMPLETE / A8_RC_PASS`。A8-00 已按
> [`A8-00 冻结合同`](../prds/A8_00_PRODUCT_ARCHITECTURE_AND_DATA_CONTRACT.md)取得文档 Gate PASS；
> A8-01 已取得 `A8_01_CONVERSATION_PASS`；A8-02 已取得
> `A8_02_WORKSPACE_SESSION_CONTEXT_PASS`；A8-03 已取得 `A8_03_REVIEW_APPLY_PASS`；A8-04 已取得
> `A8_04_RUNNER_TERMINAL_BROWSER_SETTINGS_DIAGNOSTICS_PASS`；A8-05 已取得
> `A8_05_PERSISTENCE_RECOVERY_MIGRATION_PASS`；当前串行阶段 A8-06 已达到
> `A8_DEVELOPER_COMPLETE_VALIDATION_READY / A8_06_PACKAGE_AND_VALIDATION_READY`，状态为
> `NOT_PERFORMED_EXTERNAL_ENV_UNAVAILABLE`；Review 准备区进度见
> [`a8_03_review_staging_progress_2026-08-20.html`](../reports/2026-08/a8_03_review_staging_progress_2026-08-20.html)，真实 Electron 移交入口见
> [`a8_03_electron_review_validation_handoff_2026-08-21.html`](../reports/2026-08/a8_03_electron_review_validation_handoff_2026-08-21.html)。A8-04 边界 Gate 与执行包见
> [`a8_04_terminal_browser_settings_gate_2026-08-21.html`](../reports/2026-08/a8_04_terminal_browser_settings_gate_2026-08-21.html) 和
> [`a8-04-boundary-validation-kit-20260821.json`](../status/a8-04-boundary-validation-kit-20260821.json)。A8-05 持久化 Gate 与锁定执行包见
> [`a8_05_persistence_recovery_migration_gate_2026-08-21.html`](../reports/2026-08/a8_05_persistence_recovery_migration_gate_2026-08-21.html) 和
> [`a8-05-persistence-validation-kit-20260821.json`](../status/a8-05-persistence-validation-kit-20260821.json)。A8-06 打包检查点与外部执行包见
> [`a8-06-developer-checkpoint-20260821.json`](../status/a8-06-developer-checkpoint-20260821.json) 和
> [`a8-06-package-validation-kit-20260821.json`](../status/a8-06-package-validation-kit-20260821.json)；这些 Gate 只表示开发机候选和验收准备完成，不代表 A8 三层产品验收通过。

> A9 由 ADR-0089、ADR-0096 和负责人确认的
> [`Windows 7 Trusted Coding Agent 产品需求合同 V1`](../prds/WIN7_TRUSTED_CODING_AGENT_REQUIREMENTS_V1.md)
> 授权，从最新干净 A8 代码基线创建 `codex/a9-trusted-agent-runtime`，目标版本 `0.3.0-alpha.1`。
> A9-09 按 ADR-0102/0103 绑定 Win10 原始返回证据、完整闭包及 clean-HEAD 批准清单；候选外信任根
> P1 已按 ADR-0104 增加独立批准 pin、正式锁和 PE 结构验证，五参数文档 P2 也获独审关闭；最新复审新增
> 已知秘密值/NODE_* 漏拦两项 P1，ADR-0105 整改已获独审关闭；该轮新增的生成器/有序字典两项构建
> 脚本 P1 已按 ADR-0106 本地修复，待再次独审及 Windows PowerShell 5.1 自测。
> 当前批准清单仍未提交，故生产记录保持 fail-closed，阶段仍为 `FIX_BEFORE_ALPHA`。
> A9 复用 A8 UI/Core/State/打包资产，但采用可信工作区 Full Access、通用 PowerShell/CMD Shell、直接文件
> 写入、真实 Git 和开放 OpenAI-compatible Provider。A8 的历史证据保持不变且不构成 A9 PASS。
> A9-00～A9-06 开发机 Gate 已完成；A9-07 最终候选 WIN7-19 来自干净提交
> `781b20e3da277570f85c28286d7ea5bbbdd5fa28`，双构建字节一致，并在 Windows 7 SP1 x64 完成候选身份、
> 5/5 完整性、正式 Electron 生命周期、审批 P0 增量复验和后飞行。四个新 Turn 的审批身份均不同，拒绝
> 与变更目标零执行，快速重复点击只执行一次；无 P0/P1。其余七组未受影响能力按 ADR-0097 使用可追溯
> 继承证据，WIN7-10 Review FAIL 仍保留并按 ADR-0096 延期到 Alpha 2。ADR-0099 已签发
> `A9_ALPHA1_PASS / GO_FOR_ALPHA`；Win10 同候选 smoke 仍须在 RC 前补齐。

> ADR-0100 保留 WIN7-19 与 ADR-0099 的历史现场事实，同时根据合并前独立代码审查开启 A9-08。
> 当前综合状态为 `FIX_BEFORE_ALPHA`，按审批/IPC、秘密/Provider/TLS、进程和 checkpoint/迁移四批修复；
> 全量验证、第二轮独审和 WIN7-20 增量实机复验通过前，PR #3 不得合并。

> A9-08 授权范围内修复、1482 项开发机验证和三路独立复核已通过；ADR-0101/A9-09 保留 v24 历史
> Profile，并已在提交 `7d10032` 完成 v25/协议 v2/Current-User Profile、产品装配、锁定双构建记录器和
> WIN7-20 增量套件。A9-09A 原生逻辑、发布测试、7 模块 1490 tests 及 docs/diff 检查通过；当前为
> 旧 r4～r10 套件继续保持撤销；r11 两次全新 Win10 构建全部 PASS 且 helper 字节一致，正式 v25
> input lock 已生成，当前为 `A9_09B_WIN10_DOUBLE_BUILD_PASS_INPUT_LOCKED`。
> 产品装配与 WIN7-20 实机复验未完成前，
> 状态仍为 `FIX_BEFORE_ALPHA`。

MVP-20260802-14 已由项目负责人按 ADR-0055 以 `OWNER_ACCEPTED_FOR_MVP` 收口，并完成真实 Electron 产品入口的启动、Renderer 诊断和正常退出实测；延期项不改变各正式任务状态，也不解除 Phase 1/2、SPIKE_02/04 或 E7 的正式 Gate。
