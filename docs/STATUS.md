# 当前项目状态

更新于 2026-12-04 UTC。当前产品基准为 `main`。本页记录有效基准、当前工作和已知限制。已结算历史记录见 [STATUS_LOG](STATUS_LOG.md#2026-11-17-自-status-迁入的已结算历史交付记录adr-0340)（ADR-0340）。

## 产品与可试用结果

- 最新已发布内部开发预览版为 `v0.3.0-a9.78.dev.3-1319c146`（程序内版本 `0.3.0-a9.78.dev.3`，`development_only: true`）。Windows 7 SP1 x64 普通用户桌面完成 `DEV_CHANNEL` run `37035a3f…` 两段 21 项检查与正常退出，SQLite 三轮归属一致且锁为零，外部模型请求为 0，后飞行与终态清零通过。来源 `1319c146…`，ZIP `f738a6e6…`，清单 `c7e9fd3c…`（4,861 文件）；私有托管 CI `#46855477550`（源码 `587e7b95…`）3/3 作业 `PASS`。负责人按 [ADR-0396](DECISIONS.md#adr-0396-staging-1319c146-内部开发预览限定接受与同字节发布) 限定接受为 `A9_78_DEV3_1319C146_PASS_WITH_KNOWN_LIMITS` 并批准预览携带 PDFium（`ADR-0376` 正式准入仍为 `Proposed`），正式门 A/B 为 `NOT_PERFORMED`。GitHub Pre-release（ID `467387946`，UTC `2026-12-03T07:30:00Z`）4 个附件草稿与公开后回下载核验通过。见 [下载与说明](https://github.com/allin2/AgentForWin7/releases/tag/v0.3.0-a9.78.dev.3-1319c146) 和 [执行与发布记录](tasks/README.md#staging-1319c146-的-win7-开发级定向验证)。
- 上一已发布编号试用版为 `v0.3.0-alpha.10-win7-64`。Windows 7 SP1 x64 普通用户桌面完成同包开窗、正常退出和进程、任务、锁收尾。外部模型请求 0。来源 `5e196294…`，ZIP `ad418073…`。负责人限定接受为 `A9_73_WIN7_64_PASS_WITH_KNOWN_LIMITS`，正式门 A/B 为 `NOT_PERFORMED`。GitHub 4 个附件回下载核验通过。见 [下载与说明](https://github.com/allin2/AgentForWin7/releases/tag/v0.3.0-alpha.10-win7-64) 和 [A9-73](tasks/A9_73_ALPHA10_STARTUP_REISSUE.md)。
- Alpha.9 / `WIN7-63` 的已发布包（源码 `6c8bd75d…`、ZIP `b739cf3c…`）存在普通桌面启动阻断，请使用已换发的 Alpha.10。原发布包、原限定接受记录和较早开发包的实机证据留档。见 [A9-72 §6](tasks/A9_72_ALPHA9_RELEASE.md#6-发布后启动阻断)。
- 旧版回退参考：`v0.3.0-alpha.8-win7-62`，内部预览版；[下载与说明](https://github.com/allin2/AgentForWin7/releases/tag/v0.3.0-alpha.8-win7-62)。详见 [A9-69 §6](tasks/A9_69_ALPHA8_RELEASE.md#6-负责人限定接受与发布授权2026-11-16-utc)。
- Full Access / Read Only 为当前产品能力；Review 保持 fail-closed。完整 Alpha / RC 未签发；当前已知限制见 [A9-43 §8.35](tasks/A9_43_ALPHA3_WIN7_56_RELEASE.md#835-负责人准确确认与-win7-56-验收签发)。历史限制见 A9-39 与 ADR-0286，不把版本名等同完整验收。
- 当前有效需求：[A9 PRD](prds/WIN7_TRUSTED_CODING_AGENT_REQUIREMENTS_V1.md)；后继决定以 [ADR 索引](DECISIONS_INDEX.md) 定位。源码、历史需求和运行结论冲突时按后继决策核实，不以源码替代需求。

## 当前交付、进行中的工作与授权

- A9-83 在物理 Win7 SP1 x64 build 7601 的普通 `agent` 控制台会话完成 `DEV_CHANNEL` 定向验证，12/12 通过。结果绑定 `9a90541c…`、ZIP `66f5f6a5…` 与 run `c8884c70…`。进程和计划任务无残留。正式门 A/B 为 `NOT_PERFORMED`。见 [A9-83 实机记录](tasks/A9_83_COMPOSER_ATTACHMENTS_AND_FULL_AUTO.md#68-win7-实机开发通道验证)。

- [A9-80 桌面应用图标与 PE 资源品牌化](tasks/A9_80_APP_ICON_AND_PE_BRANDING.md)（[ADR-0399](DECISIONS.md#adr-0399-桌面应用图标与-pe-资源品牌化tier-1--tier-2a)，`APPROVED_FOR_IMPLEMENTATION`）：基于已完成 9 轮性能优化的 `main`（`c88900a6`）在本地特性分支 `feat/a9-80-app-icon-pe-branding` 完成 Tier 1（`app-icon.ico`、`renderer/app-icon.svg`、`BrowserWindow.icon`、Win32 `AppUserModelID`、`app.setName`、托盘图标）与 Tier 2A 零第三方依赖 PE32+ 修补，保留 `main.js` 懒加载、`installSessionPolicy` 与 [ADR-0398](DECISIONS.md#adr-0398-打包复制阶段剔除运行时依赖中的非运行期-typescript-与-source-map-文件) 瘦身成果不变。开发机实测：`policy.test.ts` **6/6**、`a9-workbench-contract.test.ts`、`a9-startup-window.test.ts` **18/18**、`a9-package-runtime.test.ts`、`a9-notification-center.test.ts` **16/16**、7 个发布套件 **26/26** 与 `npm run verify:tools`（5/5 命令）全部 `PASS`；真实 `157,602,304` B 上游 `electron.exe` 双次修补 `Win7CodingAgent.exe`（`157,808,128` B，SHA-256 `7d86f4b8…`）逐字节一致且 `verifyPatchedExecutable` 回读 `ok: true`（`manifestSha256: 2545f65a…`、`preservedCount: 45`）。`Win7 SP1 x64` 实机验证、正式门 A/B 与远端推送为 `NOT_PERFORMED`。

- 全项目性能优化（启动时间 / 安装包体积 / 内存占用）在本地 `main` 完成 9 轮独立提交与 R1 独立审核修复（基线 `137f2c4e` → 最终代码 `491d1559`，含 [ADR-0398](DECISIONS.md#adr-0398-打包复制阶段剔除运行时依赖中的非运行期-typescript-与-source-map-文件)）。Codex `gpt-6.2-sol`（`max`）首轮审核 `FAIL`（`P0=0`、`P1=2`、`P2=4`），6 项问题均已修复并补测，原始 7 次采样、仓库 `writeDeterministicZip` 哈希与回归日志归档于 `outputs/perf-opt-137f2c4e/`。开发机基准实测：Electron `22.3.27` 主进程引导 `56.69 ms → 8.73 ms`（-84.6%）、活堆 `5.58 MiB → 2.72 MiB`（-51.3%）；Node `20.17.0` 冷运行时总耗时 `86.14 ms → 38.69 ms`（-55.1%）、活堆 `14.00 MiB → 7.03 MiB`（-49.8%）、加载模块 `506 → 75`（-85.2%）；`resources/app` 未压缩体积 `52,511,660 B → 27,633,951 B`（-47.4%，文件数 `4,464 → 3,250`）、`writeDeterministicZip` `13,678,389 B → 8,147,290 B`（-40.4%）。`491d1559` 开发机 `npm run test:local`（7 模块、277 套件、5,638 `PASS` / 13 跳过）、`npm run verify:tools`（5/5）与 4 套发布打包测试（15/15 `PASS`）均通过。二轮独立复审（R2）、Win10 验收机、Win7 SP1 实机、GUI 首帧、远端推送与正式门 A/B 为 `NOT_PERFORMED`。 [优化明细与提交清单](tasks/README.md#全项目性能优化启动时间--安装包体积--内存占用2026-12-04)

- 全项目体检以 `04b3e30e…` 为基线完成开发机定向修复。索引缓存容量、写锁实例身份及正式候选前置事项待复核。 [本轮修复与待裁决清单](tasks/README.md#全项目体检与确定性修复2026-12-03)

- 全项目删减基于 `04b3e30e…` 及前一轮本地补丁完成开发机验证。移除无调用代码和重复状态，Shell 日常构建执行一次 TypeScript 检查。七模块日常回归 5,634 项 `PASS`，Electron Node 定向 297 项 `PASS`。随后按 [ADR-0397](DECISIONS.md#adr-0397-待复核清理项裁决与低风险清理) 清理 `cleanupAll()`、3 项剩余 TS 未使用诊断与 `.github/workflows/instabox-test.yml`：7 模块未使用符号检查均 0 诊断，`verify:quick` 通过，Runner（58 项）、State（28 项）、Workspace（3 项）与 Shell（2 套件 32 项）定向测试均 `PASS`。本轮 Win7 实机和正式门 A/B 为 `NOT_PERFORMED`。 [删减与待复核清单](tasks/README.md#全项目删减与简化2026-12-03)

- Staging `1319c146…` 的 Win7 定向复验 `37035a3f…` 已达 `DEV_CHANNEL_COMPLETE`，绑定留存 ZIP `f738a6e6…` 与驱动 `df587159…`。普通用户实机完成 DOCX 写入与撤销、配对转移、拒绝单边撤销、重启后配对撤销及字节恢复。两段共 21 项检查通过，SQLite 三轮归属一致且锁为零。后飞行和目标状态通过。负责人已按 [ADR-0396](DECISIONS.md#adr-0396-staging-1319c146-内部开发预览限定接受与同字节发布) 限定接受并发布同字节内部开发预览 `v0.3.0-a9.78.dev.3-1319c146`（Release ID `467387946`，4 个附件草稿及公开回下载核验通过），正式门 A/B 为 `NOT_PERFORMED`。 [执行与回执记录](tasks/README.md#staging-1319c146-的-win7-开发级定向验证)

- 跨平台 CI 目录身份与配对传输修复已合入 `main`。开发机 R2 独立审核 `PASS`，绑定代码 `7954287e…`。私有托管 CI `#46855477550` 的三平台作业 `PASS`，绑定 `587e7b95…`。本页所列 `1319c146…` 预览包包含该修复，完成 Win7 配对传输、撤销与重启恢复的 `DEV_CHANNEL` 定向验证。 [验证计数](#跨平台-ci-目录身份与配对传输修复)

- checkpoint 轮后快照不可变命名修复已完成开发机实施与四轮复核收口，R4 独立只读复核（Gemini 4 Neon，`high`，绑定代码 `27d28028…` 与文档 `26b990bb…`）结论为 `PASS`（`P0=0`、`P1=0`、`P2=0`）。该分支 `fix/checkpoint-new-blob-immutability`（基线 `83d77853…`）已按负责人指令快进合入本地 `main`。远端推送、Win10 验收机、Win7 实机与正式门 A/B 均为 `NOT_PERFORMED`。 [验证计数与复核状态](#checkpoint-轮后快照不可变命名修复)

- 刷盘、保留计量与 Electron 门禁已完成开发机实施与两轮复核收口，R2 独立只读复核（Claude Opus 5.5，`high`，绑定代码 `9fca7e50…` 与文档 `751cb86d…`）结论为 `PASS`（`P0=0`、`P1=0`、`P2=0`），已按负责人指令于 `83d7785…` 合入本地 `main`。远端推送、Win10 验收机、Win7 实机与正式门 A/B 均为 `NOT_PERFORMED`。 [验证计数与独立复核记录](#刷盘顺序保留计量与-electron-门禁)

- [A9-79 第二批办公准备](tasks/A9_79_WPS_AND_INTRANET_MAIL_BATCH2.md) 分支 `dev/a9-79-wps-mail-probes`（`a6d132eb…`）已通过第 4 轮独立只读复审（`P0=0`、`P1=0`、`P2=0`）与 arm64 开发机验证（Node `v22.23.1` 与 Electron `22.3.27` / Node `16.17.1` 各 22/22 `PASS`），并经 `integration/a9-79-staging` 合入私有 `staging/main`，未修改 `src/` 产品代码；第 2 节拟定决策按选项 A 保留在任务书内部草案。Windows PowerShell 5.1、Win7 SP1 x64 真实 WPS、D-013 原生清理、企业内网 IMAP、外部/动态 CSS 可见性、正式门 A/B 与公开推送均为 `NOT_PERFORMED` / `NOT_VERIFIED`。

- [A9-76 Alpha.11 正式验收与发布](tasks/A9_76_ALPHA11_RELEASE.md) 在 `release/a9-alpha11`（`4a523ac5…`）保留独立候选构建线（不含 A9-77），工具、扫描与守卫修复已并入 `main`。r9 已结束；Win7 `DEV_CHANNEL` run `f0b65273…` 为 `HALTED`；p10 证据扫描器已完成开发机修复与隔离验证；通道 r2 期限至 `2026-11-30T00:00:00Z` 与目标 `192.168.1.4` 见 [ADR-0370](DECISIONS.md#adr-0370-win7-开发通道-r2-期限续期至-2026-11-30-及-a9-76-预演授权) 与 [ADR-0371](DECISIONS.md#adr-0371-win7-总控局域网目标地址更新为-19216814)。正式门 A 前仍须处理 `authority.cjs:280` 解锁与 PS2 观察器实测。Win7 复验、正式门 A/B 与发布均为 `NOT_PERFORMED`。

- [架构治理选项甲收尾批次](plans/ARCHITECTURE_GOVERNANCE_LEDGER.md#10-选项甲收尾批次测试固定时限d-02p-02-对照表与台账订正) 由 Claude Opus 5.5（`xhigh`）在本地分支 `fix/gov-option-a` 完成开发机自验，基线 `91bd84ed…`。`d272c0b5…` 消除两个测试文件的固定时限误报（4 核忙载各 20/20）；`51bb77ef…` 修复 `D-02` 截断预览（契约测试 50/50），打包产品不经过该路径；其后为纯文档提交，交付 [17 边界脱敏对照表](plans/CREDENTIAL_REDACTION_BOUNDARY_MATRIX.md)并关闭 `G-10`。`51bb77ef…` 的 `test:local` 第 1 次在 `a9-64-search-list-responsive.test.ts` 的既有竞态用例 `FAIL`，第 2 次 7/7 模块 `PASS`（5559 通过 / 14 跳过）。外部独立复审、全量 `verify:release`、合入、推送、托管 CI、Win10/Win7 实机、Electron 22 真实启动与正式门 A/B 均为 `NOT_PERFORMED`。

- [架构治理 R4 收尾修复](plans/ARCHITECTURE_GOVERNANCE_LEDGER.md#9-r4-收尾修复跨平台测试依赖守卫与夹具时序) 由 Claude Opus 5.5（`xhigh`）在本地分支 `gov/arch-governance-r4-claude` 完成开发机自验闭环，基线为 `staging/main`（`272049c6…`），最新代码为 `bc02e2ad…`，其后只有纯文档提交。范围为跨平台 `a9-office-kernel.test.ts` 修复、`module_graph.mjs` 依赖守卫、`ci.yml` 注释同步及 `a9-05`/`a9-66` 夹具加固。GPT-6.2 Sol（`max`）三轮独立复审均为 `FAIL`（`5f01f76b…` P2=5；`c9b0de0f…` P2=4；`00c75887…` P2=6）：前两轮代码 P2 由 `7488ad3a…` 修复，第三轮 P2-1～P2-5 由 `bf61eafb…` 修复，P2-6 由台账收尾提交关闭；自验另发现 4 项条件导出偏差，由 `bc02e2ad…` 修复。第四轮外部独立复审按负责人指令取消，为 `NOT_PERFORMED`；自验不等于独立复审。`bc02e2ad…` 开发机结果：`verify:tools`、`build`、`a9-package`（113/113）`PASS`；`test:local` 共 3 次全量，前 2 次各在 1 个既有测试文件 `FAIL`（时限敏感，当次触发原因 `UNKNOWN`），第 3 次 7/7 模块 `PASS`（5533 通过 / 14 跳过），见台账 §9.2 第 6 条。全量 `verify:release` 为 `NOT_PERFORMED`（最近一次 `PASS` 绑定 `7488ad3a…`，其后 `src/`、`scripts/release/` 与 `MODULES` 未改）。已随 `91bd84ed…` 合入 `main` 并推送 `staging/main`；托管 CI [#46560752891](https://github.com/allin2/win7-coding-agent-staging/actions/runs/46560752891) 绑定该提交，Ubuntu、macOS、Windows Server 2022 共 3/3 作业 `PASS`。Win10、Win7 实机、Electron 22 真实启动与正式门 A/B 均为 `NOT_PERFORMED`。另记：合流前 `4b38cfc1…` / `1715ef35…` / `272049c6…` 的托管 CI（#20/#21/#22）Ubuntu 与 macOS 均 `PASS`，Windows 均因 `a9-office-kernel.test.ts:103` 退出 `1`（#20 另有 `F-011` 目录移动 30 秒超时）。

- [架构治理 R3](plans/ARCHITECTURE_GOVERNANCE_LEDGER.md#8-r3-治理批次) 在本地分支 `gov/arch-governance-r3` 收口并已并入 `staging/main`（`1715ef35…`）。完成文本差异渲染复用（`61db17e5…`）、反向依赖历史例外删除（`987ea619…`）和打包清单复用（`f65fe7e5…`）。开发机验证和审查见台账 §8。Win7 实机与正式门 A/B 为 `NOT_PERFORMED`。

- [架构治理 R2](plans/ARCHITECTURE_GOVERNANCE_LEDGER.md#7-r2-治理批次) 在本地分支 `gov/arch-governance-r2` 收口并已并入 `staging/main`（`c0cf4652…`）。完成组合层测试迁移（`9145a241…`）和 State 时间戳校验复用（`461f124d…`）。开发机验证、独立审核和 D-02 待决策事项见台账 §7。Win7 实机与正式门 A/B 为 `NOT_PERFORMED`。

- [架构治理 R1](plans/ARCHITECTURE_GOVERNANCE_LEDGER.md) 在本地分支 `gov/arch-governance-r1`（`db530d72…`，基线 `0dea4bbc…`）完成 4 个保持行为的批次：台账、Office 宿主内核单一实现、模块依赖方向守卫、组合根共享规则。第一轮 GPT-6.2 Sol Max 独立复审为 `FAIL`（P0=0、P1=1、P2=4），5 项已在本地分支 `gov/arch-governance-r1-fix1`（`ce7f8a90…`）修复。第二轮 GPT-6.2 Sol Max 独立复审为 `FAIL`（P0=0、P1=1、P2=3），4 项已在本地分支 `gov/arch-governance-r1-fix2`（`bea0a7ba…`，自 `ce7f8a90…` 派生）修复。第三轮 Antigravity · Gemini 4 Hydrogen（`xhigh`）独立复审 `bea0a7ba…` 为 `FAIL`（P0=0、P1=0、P2=3）：第二轮 S2、S3 已 `CLOSED`，S1、S4 剩余的 3 项 P2 已在本地分支 `gov/arch-governance-r1-fix3`（`898620b3…`，自 `bea0a7ba…` 派生）修复。第四轮 Antigravity · Gemini 4 Hydrogen（`xhigh`）独立复审 `898620b3…` 为 `FAIL`（P0=0、P1=0、P2=5）：第三轮 T3 已 `CLOSED`，5 项 P2（均属词法器 S1）已在本地分支 `gov/arch-governance-r1-fix4`（`f2a18fff…`，自 `898620b3…` 派生，代码 `14b35b3f…`）修复。第五轮 Antigravity · Gemini 4 Hydrogen（`xhigh`）独立复审 `f2a18fff…` 为 `FAIL`（P0=0、P1=0、P2=4）：第四轮 P2-1、P2-2 当时场景通过，4 项 P2（均属词法器 S1）与类 `static {}` 块差异已在本地分支 `gov/arch-governance-r1-fix5`（`d7ac864d…`，自 `f2a18fff…` 派生，代码 `343ae6a4…`）修复。第六轮 Antigravity · Gemini 4 Hydrogen（`xhigh`）独立复审 `d7ac864d…` 为 `FAIL`（P0=0、P1=0、P2=3）：第五轮 P2-2、P2-3 与 `static {}` 已 `CLOSED`，3 项 P2（均属词法器 S1，其中 `ADV-1e` 为 fix5 相对 `f2a18fff…` 的回退）已在本地分支 `gov/arch-governance-r1-fix6`（`966834cb…`，自 `d7ac864d…` 派生，代码 `67fb9e3e…`）修复。第七轮 Antigravity · Gemini 4 Hydrogen（`xhigh`）独立复审 `966834cb…` 为 `FAIL`（P0=0、P1=0、P2=1，另有 1 项非阻断边缘残留）：第六轮 P2-1、P2-2 与 3 项边缘项已 `CLOSED`，P2-1（词法器 S1，跨换行泛型函数类型）与边缘残留已在本地分支 `gov/arch-governance-r1-fix7`（`3f2616e2…`，自 `966834cb…` 派生，代码 `6a302f00…`）修复。第八轮 Antigravity · Gemini 4 Hydrogen（`xhigh`）独立复审 `3f2616e2…` 为 `FAIL`（P0=0、P1=0、P2=3）：第七轮全部记录问题已 `CLOSED`（R1-fix7 已 `CLOSED`），3 项 P2（词法器 S1 的既有差异：圆括号返回类型、后缀 `++`/`--` 后的比较、换行后的代码块）已在本地分支 `gov/arch-governance-r1-fix8`（`b8594b39…`，自 `3f2616e2…` 派生，代码 `2ba41782…`）修复，全仓 747 个文件、141891 个字面量与 TypeScript 5.3.3 不一致 0，见台账 §3 R1-fix8。第九轮 Antigravity · Gemini 4 Hydrogen（`xhigh`）独立复审 `b8594b39…` 为 `FAIL`（P0=0、P1=0、P2=7）：第八轮 P2-1～P2-3 已 `CLOSED`，7 项新 P2 均属手写词法器，其中 3 项为 fix8 回退。负责人选定路线 A：删除手写词法器，改用仓库已锁定的 TypeScript（`~5.3.3`）AST。已在本地分支 `gov/arch-governance-r1-fix9`（自 `b8594b39…` 派生，代码 `a91e4a8e…`）修复，`module_graph.mjs` 由 1400 行减至 273 行，`verify:tools` 由 186.7 秒减至 21.9 秒，见台账 §3 R1-fix9。证据层级为开发机。按负责人决定取消第十轮外部独立复审（记为 `NOT_PERFORMED`），由单独的 Claude 按 `/goal` 完成开发机自验与收尾。R1 在 B4 与 fix9 处停批收口，不启动 B5，见台账 §6；已按负责人批准与 `staging/main`（A9-78）一并合入 `main`。本组合的 Win10/Win7 实机、Electron 22 真实启动与正式门 A/B 为 `NOT_PERFORMED`。

- [A9-77 运行中补充本轮](tasks/A9_77_IN_TURN_STEERING.md) 已完成两轮云端 P2 修复并取得 GPT‑6.2 Sol XHigh 独立复审 `PASS`（绑定提交 `2699980a…`），经 Claude Opus 5.5 High 合并前审查与开发机验证后并入 `main`（私有 Staging）。适用合同见 [ADR-0367](DECISIONS.md#adr-0367-同轮补充的轮次绑定与重新规划) ～ [ADR-0369](DECISIONS.md#adr-0369-a9-77-补充接收计量的持久化与草稿消费)。Win7 实机、正式门 A/B 与公开推送均为 `NOT_PERFORMED`。

- [A9-78 纯内网办公与执行第 1 批](tasks/A9_78_LOCAL_OFFICE_EXECUTION_BATCH1.md#win10-dev3-同包开发验证) 的同一开发包 `0.3.0-a9.78.dev.3` 在 Win10 和 Win7 SP1 x64 普通桌面均取得 `DEV_CHANNEL PASS`。源码 `530e8063…`，ZIP `6e5c92e3…`，Win7 运行 `e86b6bc8…`。覆盖产品启动、新 D-013/PDFium 提取与检索、便携 Python/BusyBox、XLS 和 Excel 对账撤销。两轮任务均已收尾，相关进程和临时目录均为零。性能实测、正式门 A/B 与发布为 `NOT_PERFORMED`。dev.2 的 Win10 和 Win7 记录保留在任务书。

- [Staging State 与 Shell 修复合入](tasks/README.md#当前工作与待批准任务) 基于私有主线 `9c7d1ad3…`，移植 `95055739…` 的 State/Shell 修复与对应测试。内容涵盖损坏元数据、Provider 入场、目录改名和锁续期诊断。Linux 开发机的同源码组合通过 State 定向回归 331 项、Shell 定向回归 87 项。Windows 夹具沿用主线 `76d8327a…`。本组合的 Win7 实机验证为 `NOT_PERFORMED`，PID 复用导致的锁接管仍为 `BLOCKED`。见 [ADR-0364](DECISIONS.md#adr-0364-staging-state-与-shell-修复合入)。

- [A9-71 同目录并行](tasks/A9_71_SAME_WORKSPACE_READONLY_CONCURRENCY.md#9-主线集成) 与 [A9-74 收件箱和提醒](tasks/A9_72_INBOX_REMINDERS.md#11-主线集成与验证) 完成开发机集成验证。合并父提交为 `8ec0174b…` 与 `76affa21…`，后者包含 A9-71 交接 `8e8caa57…`。Electron 22 同目录 6 项、跨工作区 10 项、提醒 4 项通过。历史 Win7 r7 绑定 `76affa21…` 的开发包，当前组合的目标机验证为 `NOT_PERFORMED`。

- [健康体检与体验优化（Phase A / Phase B / Phase C）](tasks/README.md#当前工作与待批准任务)：`APPROVED_FOR_IMPLEMENTATION`。负责人授权开展全面体检、Phase A 快速修复、Phase B 体验与质量提升以及 Phase C 长期架构优化。Phase A（已提交 `fda0aee`）、Phase B（已提交 `35678eb`，ADR-0339）、Phase C 批次 1（已提交 `dbf9cf1`，ADR-0340）与 Phase C 批次 2（已提交 `c717f7d`，ADR-0341）均已闭环。当前完成 Phase C 批次 3：C1 巨石文件拆分（`a9-card-renderers.js`、`a9-runtime-office.js`、`a9-runtime-model-failure.js`、`a9-runtime-redaction.js`、`a9-runtime-persisted-context.js`、`a9-runtime-unavailable.js`），并通过代码审查修复加固；开发机通过 Shell、Core、Gateway 全量测试及文档一致性检查。Win10、Win7 实机、正式门 A/B 与公开推送为 `NOT_PERFORMED`。

- [全项目体验与交互重构](tasks/README.md#当前工作与待批准任务)：`APPROVED_FOR_IMPLEMENTATION`，分支 `t3/ux-interaction-overhaul`（合并 A9-75 提交 `a39d680` 并完成独立复审发现项修复）。工作台文案去黑话、检查器自动读取、非阻断提示、矢量图标、动画、加载态、渐进式设置与首次工作区自动启用标准开发模式已在开发机实施；[ADR-0362](DECISIONS.md#adr-0362-全项目体验与交互重构复杂留给系统) 已按负责人“再次进行独立审核并合并到main”指令确认并合入本地 `main`。Win10、Win7 实机、正式门 A/B 与发布为 `NOT_PERFORMED`。

- [Phase C 快照与 SQLite 遗留修复](#phase-c-开发分支交接)：第七轮独立复审确认本地未提交修复差异 `45fde898…` 的 P1 为 0，开发机复审阻断解除。目录创建时间 P2 已在第六轮通过。

- [A9-70](tasks/A9_70_OFFICE_WORKFLOW_BATCH1.md#10-当前交付与接续点)：`APPROVED_FOR_IMPLEMENTATION`。cloud-main 上 OpenCode Hydrogen/xhigh 已基于 `a9-70-p1b` 本地提交 P2～P6 并完成 `claude-opus-5-5`/`high` 独立只读审核（`71b341b..1a3730d` 检出 `P0=0`、`P1=3`、`P2=9`）后的 P1 全量修复与 P2 加固，覆盖流式 ZIP32、DOCX 模板强制数据与边界样张确认门、PPTX 五版式与模板填充、离线单文件 HTML 看板与独立会话 Chromium 108 受限预览、只读邮箱（Worker 隔离、Mock 标 `SURROGATE`、EML/GBK、Win7 危险附件阻断）、办公界面引导/勾选/样张与技能目标确认安装（真实 SQLite checkpoint 撤销）及 `office-lite` 闭包检查。当前均为开发机证据（Node `20.17.0` + Electron `22.3.27`/Node `16.17.1`/Chromium `108`），不声明 Windows Explorer（无 KB2704299 可能乱码 UTF-8 中文名）或 ZIP64，不声明任意排版分页保真，Worker 超时待 Win7 实测；Win10、Win7 实机、正式门 A/B 与公开推送发布为 `NOT_PERFORMED`，不变更 alpha.8 已发布结果。
- [A9-69](tasks/A9_69_ALPHA8_RELEASE.md)：**COMPLETE，`WIN7-62` 限定接受并已发布**，`A9_69_WIN7_62_PASS_WITH_KNOWN_LIMITS`（`0.3.0-alpha.8`，ADR-0333 / ADR-0320）。本地整合、增量只读独立审核复审（`P0=0`、`P1=0`、`P2=0`）及全量开发机检查已通过，干净源码 `585ea92b…` 单次构建 `Win7CodingAgent-0.3.0-alpha.8-win7-x64.zip`（`111,281,027` 字节、ZIP `3e3970a9…`、manifest `a7ce32a8…`、`3,283` 文件）。Win7 `DEV_CHANNEL` `win762` 取得 **14/14 PASS**（真实 DPAPI 100K/双工作区、非阻塞 `a9.snapshot.get` `326 ms`、128K/队列缩容保留/`auto` 清除及 Chromium 108 DOM；回环 `4` 次，外部模型 `0` 次），运行目录已清理、锁 `inactive`、临时容量例外已移除，证据见本机 `outputs/a9-69-alpha8/win7/RESULT_FINAL.json`。标签 `v0.3.0-alpha.8-win7-62` 准确指向 `585ea92b…`，Pre-release 于 UTC `2026-11-16T06:52:07Z` 公开，4 个附件草稿与公开后回下载核验全部一致，见本机 `outputs/a9-69-alpha8/publish/`；正式门 A/B、双构建与冻结为 `NOT_PERFORMED`。
- 已结算任务（A9-68 及更早的 A9-4x～A9-6x 交付、ENGINEERING_03～06 环境与 Win7 开发通道记录）的逐项结论、哈希与限制不再在本页重复，见 [STATUS_LOG](STATUS_LOG.md#2026-11-17-自-status-迁入的已结算历史交付记录adr-0340) 与 [任务索引](tasks/README.md)；ADR-0340 规定迁移规则，不改判任何已签结论。

### 跨平台 CI 目录身份与配对传输修复

执行代理在本地分支 `fix/ci-workspace-win-macos-identity-transfer` 修复托管 CI 运行 `46839271033` 暴露的问题。基线为 `main` 的 `9d4802a3…`。
范围登记与 [ADR-0383](DECISIONS.md#adr-0383-目录锚点与配对传输事实使用精确-64-位文件身份) 由 `ae95bf6c…` 提交。首发修复与回归测试由 `5f6a5dc9…` 提交。
Gemini 4 Neon（`high`）R1 独立复核裁定 `FAIL`（`P0=0`、`P1=1`、`P2=2`），指出旧格式根摘要测试未固定 `source` 的 64 位身份、`assertAnchor` 单侧字段未 fail-closed，以及 `ae95bf6c…` 笔误。
R1 修复代码提交为 `7954287e…`。以下两张历史基线表格绑定代码提交 `5f6a5dc9…`，证据层级为 Linux x64 开发机。

| CI 失败 | 根因 | 修复 |
|---|---|---|
| macOS：`R4 directory snapshot binding` 7 项 | 测试临时根未规范化，`/var` 与 `/private/var` 不一致。 | 测试临时根改用 `fs.realpathSync`。 |
| Windows：`a9-checkpoint-hardening.test.ts` 2 项 | 前置断言假设先解析链接再折叠 `..`。Win32 先词法折叠 `..`。 | 该前置断言只在非 Win32 执行。拒绝未规范化路径的断言在全平台保留。 |
| Windows：`a9-70-office-transfer.test.ts` 11 项 | 64 位 File ID 被截断为 `Number`。发布期间双硬链接叶节点可能解析为临时名。 | 目录锚点与文件事实按 64 位精确身份比较。发布期间只跳过该端点叶节点的规范路径解析。 |

| 新增回归 | 开发机结果 |
|---|---|
| `ino` 为 `9007199254740992n` 与 `9007199254740993n` 的目录替换 | `assertAnchor` 与 `execute()` 均报 `DIRECTORY_IDENTITY_CHANGED`。新目录保持为空，源文件不变。 |
| 仅在 `nlink === 2` 时叶节点解析为临时链接 | `execute()` 与 `executeUndo()` 均成功。叶节点恢复单链接，无临时链接残留。 |
| 临时链接删除后叶节点仍解析到别处 | 移动与撤销均报 `A9_TRANSFER_REPARSE`。临时链接已清理，另一端文件保留。 |
| 旧格式根摘要回执 | `ino` 为 `4242` 时对账与撤销通过。`ino` 为 `9007199254740993` 时报 `A9_TRANSFER_RECEIPT_BINDING_INVALID`。 |

修复前复现：基线产品源码加新回归，6 项中 5 项 `FAIL`。旧格式拒绝用例在修复前后均为 `PASS`。

| 验证入口 | Linux x64 开发机计数（代码提交 `5f6a5dc9…`） |
|---|---|
| `npm run docs:check` | `PASS`，检查 440 个文件、102 个任务书。 |
| `npm run verify:tools` | 5 条命令均为 `PASS`。文档工具 29 项 `PASS`。模块依赖反例 269 项 `PASS`。六个守卫文件共 120 项 `PASS`，0 项跳过。 |
| `npm run test:local -- --module workspace` | 43 套件，总数 789。787 项 `PASS`，0 项 `FAIL`，2 项跳过。 |
| `node scripts/verify_integration.mjs --daily --runtime electron-node` | Electron 22.3.27 / Node 16.17.1。6 个模块，189 套件，总数 3,343。3,341 项 `PASS`，0 项 `FAIL`，2 项跳过。 |
| `npm run test:local` | Node 20.17.0。7 个模块，277 套件，总数 5,640。5,626 项 `PASS`，0 项 `FAIL`，14 项跳过。 |
| `npm run verify:release` | 总数 439。423 项 `PASS`，0 项 `FAIL`。16 项 `NOT_PERFORMED`（历史归档缺失 11、历史候选包缺失 2、Windows PowerShell 5.1 缺失 3）。 |

Electron 门禁中 State 模块与 53 个 Shell 套件共 54 项因原生 SQLite ABI 记为 `NOT_PERFORMED`。
`test:local` 第 1 次全量即为 `PASS`。`workspace` 之外的模块无失败。

| 验证入口 | Linux x64 开发机计数（R1 修复代码提交 `7954287e…`） |
|---|---|
| `npm run test:local -- --module workspace` | Node 20.17.0。43 套件，总数 790（含 `assertAnchor` 半残缺/异常 `devId`/`inoId` 新增回归）。788 项 `PASS`，0 项 `FAIL`，2 项跳过。 |
| `node scripts/verify_integration.mjs --daily --module workspace --runtime electron-node` | Electron 22.3.27 / Node 16.17.1。43 套件，总数 790。788 项 `PASS`，0 项 `FAIL`，2 项跳过，0 项因 SQLite ABI 记为 `NOT_PERFORMED`。 |
| `npm run verify:tools` | 5 条命令均为 `PASS`（文档工具 29 项、模块依赖反例 269 项、守卫测试 120 项）。 |
| `npm run test:local`（非 Workspace 模块）、`npm run verify:release` | 针对 `7954287e…` 为 `NOT_PERFORMED`（上一次通过绑定 `5f6a5dc9…`）。 |

Gemini 4 Neon（`high`）R2 独立只读复核裁定 **`PASS`**（`P0=0`、`P1=0`、`P2=0`，关闭 `P1-1`/`P2-1`/`P2-2`），绑定代码提交 `7954287e…` 与文档提交 `3dc48843…`（证据层级：Linux x64 开发机 Node `20.17.0` 及 Electron `22.3.27` / Node `16.17.1`）。
本批次已按负责人方案 C 授权（“按照c推进”）由 `fix/ci-workspace-win-macos-identity-transfer` 快进合入本地 `main` 并推送私有 `staging/main`（`1058a855…`）。
私有托管 CI 运行 `46853533216`（绑定 `1058a855…`）结果：Ubuntu `Docs and tool checks` `PASS`；macOS `Daily tests` 与 `Daily tests on Electron 22 (Node 16)` 均 `PASS`；Windows `runner` 与 `git-adapter`（`106/106`）`PASS`，`workspace` `42/43` 套件 `PASS`（`a9-checkpoint-hardening.test.ts` 与既有 11 项配对传输失败用例均已 `PASS`），仅新增回归 `a9-70-office-transfer.test.ts:579` 因 Azure `windows-2022` NTFS 高位 `ino` 下 IEEE-754 float64 `ino + 1 === ino` 失败。
测试-only 修复提交为 `7ad02a20…`（仅改 `a9-70-office-transfer.test.ts:579-580`，产品源码相对 `7954287e…` 未变更）；Linux x64 开发机 Node `20.17.0` 与 Electron `22.3.27` / Node `16.17.1` 下 `a9-70-office-transfer.test.ts` 定向复测均为 `52 PASS / 1 跳过 / 0 FAIL`。
私有托管 CI 运行 `46855477550`（绑定 `587e7b95…`）结果：Ubuntu `Docs and tool checks` `PASS`（440 文件、102 任务书、`verify:tools` 5 条命令）；macOS `Daily tests`（Workspace 43/43 套件、`789 PASS / 1 跳过`）与 `Daily tests on Electron 22 (Node 16)`（6 模块、Workspace 43/43 套件 `789 PASS / 1 跳过`，54 项因 SQLite ABI 记为 `NOT_PERFORMED`）均 `PASS`；Windows 第 1 轮中本批次修复目标 `a9-checkpoint-hardening.test.ts` 与 `a9-70-office-transfer.test.ts` 均 `PASS`，仅既有 `a9-66-67-directory-identity.test.ts:342` 触发偶发 5 秒 NTFS 超时，`--failed` 重跑（第 2 轮）后 **`PASS`**（`runner` 13/13 套件 `325 PASS / 1 跳过`、`workspace` 43/43 套件 `787 PASS / 3 跳过`、`git-adapter` 6/6 套件 `106 PASS`）。
后续 `1319c146…` 预览按 ADR-0396 完成 Win7 定向 `DEV_CHANNEL` 验证并公开发布。该包的 Win10 验收机验证及正式门 A/B 为 `NOT_PERFORMED`。见 [实机与发布记录](tasks/README.md#staging-1319c146-的-win7-开发级定向验证)。
[本批次授权](tasks/README.md#跨平台-ci-目录身份与配对传输修复)

### 刷盘顺序、保留计量与 Electron 门禁

本批次已按负责人“合并”指令由 `dev/opt-fsync-retention-gate`（`751cb86d…`，代码提交 `9fca7e50…`）快进合入本地 `main`。
修复提交 `9fca7e50…` 在 Linux x64 开发机的五项验证均为 `PASS`，R2 独立只读复核结果为 `PASS`。
两种写后清单 `EPERM` 回归均验证了续写、恢复三个文件和重启加载。
关闭失败回归覆盖 Workspace、凭据、活动工作区、Provider 和 Shell 设置。

本地分支 `dev/opt-fsync-retention-gate` 基线为 `e3973eea…`。范围登记为 `3b2c78ff…`。
刷盘实现为 `3070f855…`。只读计量与保留修复为 `5ce41182…`。Electron 和工具门禁为 `5c89bb10…`。
三项实现可分别回退。
开发机构建和日常回归使用 Node 20.17.0。兼容门禁使用 Electron 22.3.27 / Node 16.17.1。

| 独立复核 | 开发机提交 | 结论 |
|---|---|---|
| R1 只读复核（Claude Opus 5.5，`high`） | `a876822d…` | `FAIL`。发现 `P0=0`、`P1=1`、`P2=2`。 |
| R2 只读复核（Claude Opus 5.5，`high`） | `9fca7e50…`（文档 `751cb86d…`） | `PASS`。`P0=0`、`P1=0`、`P2=0`，R1 三项发现均 `CLOSED`。 |

| 验证入口 | Linux x64 开发机计数（代码提交 `9fca7e50…`） |
|---|---|
| `npm run build` | 7 个模块和 8 项静态门均为 `PASS`。67 个 Shell product JS 文件通过语法检查。 |
| `npm run verify:tools` | 5 条命令均为 `PASS`。文档工具 29 项 `PASS`。模块依赖反例 269 项 `PASS`。六个守卫文件共 120 项 `PASS`，0 项 `FAIL`，0 项跳过。 |
| `npm run test:local` | 7 个模块，277 套件。总数 5,597。5,583 项 `PASS`，0 项 `FAIL`，14 项跳过。 |
| `node scripts/verify_integration.mjs --daily --runtime electron-node` | 6 个模块，189 套件。总数 3,300。3,298 项 `PASS`，0 项 `FAIL`，2 项跳过。 |
| `npm run verify:release` | 总数 439。423 项 `PASS`，0 项 `FAIL`。16 项 `NOT_PERFORMED`（历史归档缺失 11、历史候选包缺失 2、Windows PowerShell 5.1 缺失 3）。 |

Electron 门禁执行 Gateway、Workspace、Core、Runner、Git Adapter 和 59 个 Shell 套件。
State 模块与 53 个 Shell 套件共 54 项因原生 SQLite ABI 记为 `NOT_PERFORMED`。
开发机真实反例中，`structuredClone` 在 Node 20.17.0 通过，在随包 Node 16.17.1 报 `ReferenceError`。

SQLite `synchronous` 调级、A9-ST04 阶段二自动删除与断点策略留待负责人裁决。
阶段二的空间上限和永久保留开关也待裁决。
Win7 开发通道续期与 `authority.cjs:280` 门 A 锁留待负责人裁决。
R2 复核另记录两项基线 `e3973eea…` 既有 checkpoint 缺陷，均不覆盖用户文件且非本轮回归：
`src/workspace/src/checkpoint-manager.ts:1640` 在 `new.bin` 写入前已更新内存 `newHash`，失败后再次写清单导致重载报 SHA-256 不一致；
`src/workspace/src/checkpoint-manager.ts:523` 对同轮二次写入原地覆盖固定路径 `new.bin`，清单未落盘即崩溃时与旧清单不匹配（改按内容命名须另立 ADR）。
Win10 验收机、Win7 实机、正式门 A/B、托管 macOS CI 与远端推送均为 `NOT_PERFORMED`。
[本批次授权与定向复验](tasks/README.md#刷盘顺序保留计量与-electron-门禁)

### checkpoint 轮后快照不可变命名修复

执行代理在本地分支 `fix/checkpoint-new-blob-immutability` 修复两项基线 checkpoint 缺陷。基线为 `main` 的 `83d77853…`。
范围登记与 [ADR-0382](DECISIONS.md#adr-0382-checkpoint-轮后快照按内容不可变命名) 由 `6dca1211…` 提交。修复与回归测试由 `8948eef0…` 提交。
`recordPostMutation` 在快照写入成功后才更新内存记录。`'new'` 快照改为 `new-<h32>.bin` 不可变命名，旧 `new.bin` 清单继续加载。
Schema 4 与绑定版本 `1`、`2` 保持不变。

| 回归项 | 开发机结果（代码提交 `8948eef0…`） |
|---|---|
| 修复前复现 | 基线源码加新回归：两种快照失败与四种写后清单失败的重载均报 `newBlobPath content SHA-256 mismatch`。 |
| 快照 `fsyncSync` / `renameSync` 失败 | 内存保留 `A1` 事实。续写 `c.txt` 后冷加载成功。撤销恢复 `b.txt`、`c.txt`，`a.txt` 标为漂移。 |
| 写后清单 `EPERM` 后不续写 | 冷加载、异步冷加载、两种复核均加载旧清单与 `A1` 快照。撤销恢复 `b.txt`，`a.txt` 标为漂移。 |
| 旧 `new.bin` 与安全反例 | 旧清单的加载、Diff、Review 与撤销通过。13 类伪造、错绑、越界与链接在同步和异步加载中均被拒绝。 |
| 同名残留与 `A1 → A2 → A1` | 残留内容不一致时拒绝记录且不覆盖。重复内容复用同一文件，Diff 与撤销通过。 |

| 验证入口 | Linux x64 开发机计数（代码提交 `8948eef0…`） |
|---|---|
| `a9-checkpoint-hardening.test.ts` | 49 项 `PASS`，其中新增 11 项。 |
| `npm run build` | 7 个模块和 8 项静态门均为 `PASS`。67 个 Shell product JS 文件通过语法检查。 |
| `npm run verify:tools` | 5 条命令均为 `PASS`。文档工具 29 项 `PASS`。模块依赖反例 269 项 `PASS`。六个守卫文件共 120 项 `PASS`，0 项跳过。 |
| `npm run test:local` | 第 2 次全量为 `PASS`：7 个模块，277 套件，总数 5,608，5,594 项 `PASS`，0 项 `FAIL`，14 项跳过。 |
| `node scripts/verify_integration.mjs --daily --runtime electron-node` | 6 个模块，189 套件。总数 3,311。3,309 项 `PASS`，0 项 `FAIL`，2 项跳过。 |
| `npm run verify:release` | 总数 439。423 项 `PASS`，0 项 `FAIL`。16 项 `NOT_PERFORMED`（历史归档缺失 11、历史候选包缺失 2、Windows PowerShell 5.1 缺失 3）。 |

`test:local` 第 1 次全量在 Shell 的 `a9-visible-waits.test.ts` 有 1 项 `FAIL`。
失败点是关停日志刷新后缺少 `background_manager_dispose` 开始记录，同一用例的关停阶段断言已通过。
该失败的触发原因为 `UNKNOWN`。单独复跑 3 次均为 41 项 `PASS`，第 2 次全量为 `PASS`。
Electron 门禁中 State 模块与 53 个 Shell 套件共 54 项因原生 SQLite ABI 记为 `NOT_PERFORMED`。
旧的未引用 `new-<h32>.bin` 留待 A9-ST04 阶段二保留策略裁决。
合入 `main`、远端推送、Win10 验收机、Win7 实机、超长路径实测与正式门 A/B 均为 `NOT_PERFORMED`。
[本批次授权](tasks/README.md#checkpoint-轮后快照不可变命名修复)

#### R1 复核缺陷修复

R1 检出的 3 项代码缺陷已由 `ba6867a1…` 修复，开发机五项全量验证均为 `PASS`。
R1 由 Codex GPT-6.2 Sol（`max`）执行，绑定代码 `8948eef0…` 与文档 `1d8793d8…`。
R1 在 `verify:release` 末尾被服务风控中断，未出具结论。下表 3 项在中断前检出。
修复只改 `checkpoint-manager.ts` 与 `a9-checkpoint-hardening.test.ts`。ADR-0382 命名契约不变。

| R1 缺陷 | 修复（代码提交 `ba6867a1…`） |
|---|---|
| `new-<h32>.bin` 处的悬空链接被 `existsSync` 漏判并被覆盖。 | 改用 `lstatSync` 探测。非普通文件或内容不符时拒绝记录，原对象保留。 |
| 链接化的 Turn 目录或路径目录经 `realpathSync` 折叠后放行错绑路径。 | 四种角色的文件快照均须词法和规范路径同落在 `snapshots/<turnId>/<relPathHash>/`。Turn 目录、路径目录与条目本身均不得为链接。 |
| 同轮直接写入后，Shell 事实留下旧 `newBlobPath` 或删除后的 `newHash`。 | 哈希不变时才保留 `newBlobPath`。删除清空全部轮后文件字段。无哈希的不可恢复事实同时清空哈希与快照。 |

目录事实路径经审计已清空轮后文件字段，本次未改。
目录快照 `.dir` 的绑定校验未在本次范围内，仍使用 `realpathSync` 比对。

| 回归项 | 开发机结果（代码提交 `ba6867a1…`） |
|---|---|
| 修复前复现 | 基线源码 `8948eef0…` 加新回归：9 项中 5 项 `FAIL`。2 项目录替换用例在修复前已 `PASS`。 |
| 名称占用 | 悬空链接与目录占用 `new-<h32>.bin` 时写入均被拒绝，占用对象不变，冷加载保留 `A1` 事实。 |
| 父目录链接 | 4 类经链接父目录的错绑在同步和异步加载中均被拒绝。路径目录与 Turn 目录被换成链接时同样拒绝。 |
| 同轮混合写入 | Shell 改为 `A2`、删除、保持 `A1`、替换为目录 4 种场景均通过冷加载、Diff、Review 与撤销。 |

| 验证入口 | Linux x64 开发机计数（代码提交 `ba6867a1…`） |
|---|---|
| `a9-checkpoint-hardening.test.ts` | 58 项 `PASS`，其中新增 9 项。 |
| `npm run build` | 7 个模块和 8 项静态门均为 `PASS`。67 个 Shell product JS 文件通过语法检查。 |
| `npm run verify:tools` | 5 条命令均为 `PASS`。文档工具 29 项 `PASS`。模块依赖反例 269 项 `PASS`。六个守卫文件共 120 项 `PASS`，0 项跳过。 |
| `npm run test:local` | 7 个模块，277 套件，总数 5,617，5,603 项 `PASS`，0 项 `FAIL`，14 项跳过。 |
| `node scripts/verify_integration.mjs --daily --runtime electron-node` | 6 个模块，189 套件。总数 3,320。3,318 项 `PASS`，0 项 `FAIL`，2 项跳过。 |
| `npm run verify:release` | 总数 439。423 项 `PASS`，0 项 `FAIL`。16 项 `NOT_PERFORMED`（历史归档缺失 11、历史候选包缺失 2、Windows PowerShell 5.1 缺失 3）。 |

首个代码提交在 Electron 门禁有 1 项 `FAIL`，原因是新测试的清理步骤。
Node `16.17.1` 的 `rmSync` 删除目录链接时报 `EISDIR`。清理改用 `unlinkSync` 后修订为 `ba6867a1…`。
上表全部计数在 `ba6867a1…` 上重跑得出。
Electron 门禁中 State 模块与 53 个 Shell 套件共 54 项因原生 SQLite ABI 记为 `NOT_PERFORMED`。
`verify:release` 首次运行因 `/tmp` 空间不足有 161 项 `FAIL`，均为 `ENOSPC`。
`/tmp` 为 3.9G 内存盘，其他会话的现场占用 3.3G，本次未删除。
将 `TMPDIR` 指向 `/data` 后重跑，结果见上表。
R2 改由 Gemini 4 Neon（`high`）执行，结论见下一节。

#### R2 复核缺陷修复

R2 结论为 `FAIL`（P0 0 项、P1 2 项、P2 0 项），2 项 P1 已由 `30937f14…` 修复。
R2 由 Gemini 4 Neon（`high`）接替 Codex 执行，绑定代码 `ba6867a1…` 与文档 `f296fae6…`。
R2 确认两项基线修复与 R1 第 1 项悬空链接修复为 `PASS`。
修复只改 `checkpoint-manager.ts` 与 `a9-checkpoint-hardening.test.ts`。ADR-0382 命名契约不变。开发机五项全量验证均为 `PASS`。

| R2 缺陷 | 修复（代码提交 `30937f14…`） |
|---|---|
| P1-1：清单中的 `<bindingDir>/link/../<name>` 与相对路径经 `path.resolve` 词法折叠后通过绑定校验。后续读取直接使用原字符串，内核先解析链接，可读到恢复区外的字节。 | 文件快照路径须为绝对路径，且 `path.resolve` 不改变该字符串。目录快照 `originalSnapshotPath` 与 `currentStateSnapshotPath` 执行同一检查。 |
| P1-2：无 `newHash` 的外部文件事实沿用同轮直接写入留下的旧 `newHash` 与 `newBlobPath`。仅传 `newBlobPath` 时新路径与旧哈希配对。 | 外部事实无 `newHash` 时清空 `newHash` 与 `newBlobPath`。`newBlobPath` 只与 `newHash` 一同采用。哈希不变时保留已绑定快照。 |

| 回归项 | 开发机结果（代码提交 `30937f14…`） |
|---|---|
| 修复前复现 | 源码 `ba6867a1…` 加新回归：10 项新增回归全部 `FAIL`。 |
| 文件快照路径 | 链接加 `..` 的 `newBlobPath` 与 `originalBlobPath`、`.` 路径段及 2 种相对路径在同步和异步冷加载中均被拒绝。`getTurnDiff` 与异步 Diff/Review 同样拒绝，未读到恢复区外字节。 |
| 目录快照路径 | 链接加 `..` 与相对路径形式的 `originalSnapshotPath` 在冷加载中被拒绝。恢复区外目录内容与真实快照一致，仅路径检查可拒绝。 |
| 无哈希外部事实 | `recordExternalFact` 与 `recordExternalFactsBatched` 各 4 种：`modified`、`created` 各配无选项和仅 `newBlobPath`。`newHash` 与 `newBlobPath` 均被清空，冷加载通过，Diff 不显示旧内容。撤销将该文件记为漂移并保留现场。 |

| 验证入口 | Linux x64 开发机计数（代码提交 `30937f14…`） |
|---|---|
| `a9-checkpoint-hardening.test.ts` | 68 项 `PASS`，其中新增 10 项。 |
| `npm run build` | 7 个模块和 8 项静态门均为 `PASS`。67 个 Shell product JS 文件通过语法检查。 |
| `npm run verify:tools` | 5 条命令均为 `PASS`。文档工具 29 项 `PASS`。模块依赖反例 269 项 `PASS`。六个守卫文件共 120 项 `PASS`，0 项跳过。 |
| `npm run test:local` | 7 个模块，277 套件，总数 5,627，5,613 项 `PASS`，0 项 `FAIL`，14 项跳过。 |
| `node scripts/verify_integration.mjs --daily --runtime electron-node` | 6 个模块，189 套件。总数 3,330。3,328 项 `PASS`，0 项 `FAIL`，2 项跳过。 |
| `npm run verify:release` | 总数 439。423 项 `PASS`，0 项 `FAIL`。16 项 `NOT_PERFORMED`（历史归档缺失 11、历史候选包缺失 2、Windows PowerShell 5.1 缺失 3）。 |

全部计数在 `30937f14…` 上一次运行得出，`TMPDIR` 指向 `/data/home/tmp`。
Electron 门禁中 State 模块与 53 个 Shell 套件共 54 项因原生 SQLite ABI 记为 `NOT_PERFORMED`。
R3 由 Gemini 4 Neon（`high`）执行，结论见下一节。

#### R3 复核缺陷修复

R3 结论为 `FAIL`（P0 0 项、P1 1 项、P2 1 项），2 项缺陷已由 `27d28028…` 修复。
R3 由 Gemini 4 Neon（`high`）执行，绑定代码 `30937f14…` 与文档 `ab3d7933…`。
R3 确认 R2 的 P1-2（无 `newHash` 外部事实沿用旧哈希）为 `CLOSED`。
修复只改 `checkpoint-manager.ts` 与 `a9-checkpoint-hardening.test.ts`。ADR-0382 命名契约不变。开发机五项全量验证均为 `PASS`。

| R3 缺陷 | 修复（代码提交 `27d28028…`） |
|---|---|
| P1-1：`externalBaseline.directories[*].snapshotPath` 未检查路径是否为规范绝对路径。链接加 `..`、`.` 路径段与相对路径在冷加载中通过。对账会把该字符串原样复制到 `originalSnapshotPath`，撤销会沿原字符串访问恢复区外目录。 | 3 处目录快照字段改用文件快照的同一绑定检查。字段为 `changes[*].originalSnapshotPath`、`changes[*].currentStateSnapshotPath` 与 `externalBaseline.directories[*].snapshotPath`。 |
| P2-1：目录快照只比较规范路径，未检查父目录链接。`<snapshotsRoot>/other-alias/<role>.dir` 与链接到 `turn-1` 的 `turn-2` 绑定目录均通过。 | 清单字符串须为规范绝对路径，词法父目录须为绑定目录。Turn 目录、绑定目录与快照目录三层均不得为链接。快照目录名须为 `<role>.dir`。检查在扫描目录树之前执行。 |

`validateCheckpointSteps` 中恢复区路径字段共 7 个，修复后全部经同一绑定检查。
`pairedTransfers[*].path` 与 `unrecoverable[*].path` 为工作区事实路径，不指向恢复区工件。
既有诊断文本不变：变更目录快照仍报 `is not bound to its turn and file path`，基线目录仍报 `checkpoint external baseline directory binding is invalid`。

| 回归项 | 开发机结果（代码提交 `27d28028…`） |
|---|---|
| 修复前复现 | 源码 `30937f14…` 加新回归：7 项新增回归全部 `FAIL`。 |
| 基线目录路径 | 链接加 `..`、`.` 路径段与相对路径在同步和异步冷加载中均被拒绝。对账与撤销同样拒绝，清单字节不变，未恢复恢复区外目录内容。 |
| 绑定目录别名 | `<snapshotsRoot>/other-alias/<role>.dir` 在 3 个字段的同步和异步冷加载中均被拒绝。 |
| 跨 Turn 链接 | `turn-2` 的绑定目录或 Turn 目录链接到 `turn-1` 时，3 个字段的同步和异步冷加载均被拒绝。移除链接后冷加载通过。 |

| 验证入口 | Linux x64 开发机计数（代码提交 `27d28028…`） |
|---|---|
| `a9-checkpoint-hardening.test.ts` | 75 项 `PASS`，其中新增 7 项。 |
| `npm run build` | 7 个模块和 8 项静态门均为 `PASS`。67 个 Shell product JS 文件通过语法检查。 |
| `npm run verify:tools` | 5 条命令均为 `PASS`。文档工具 29 项 `PASS`。模块依赖反例 269 项 `PASS`。六个守卫文件共 120 项 `PASS`，0 项跳过。 |
| `npm run test:local` | 7 个模块，277 套件，总数 5,634，5,620 项 `PASS`，0 项 `FAIL`，14 项跳过。 |
| `node scripts/verify_integration.mjs --daily --runtime electron-node` | 6 个模块，189 套件。总数 3,337。3,335 项 `PASS`，0 项 `FAIL`，2 项跳过。 |
| `npm run verify:release` | 总数 439。423 项 `PASS`，0 项 `FAIL`。16 项 `NOT_PERFORMED`（历史归档缺失 11、历史候选包缺失 2、Windows PowerShell 5.1 缺失 3）。 |

全部计数在 `27d28028…` 上一次运行得出，`TMPDIR` 指向 `/data/home/tmp`。
Electron 门禁中 State 模块与 53 个 Shell 套件共 54 项因原生 SQLite ABI 记为 `NOT_PERFORMED`。
Gemini 4 Neon（`high`）R4 独立只读复核绑定代码 `27d28028…` 与文档 `26b990bb…`，结论为 `PASS`（`P0=0`、`P1=0`、`P2=0`，R3 `P1-1` 与 `P2-1` 均 `CLOSED`，独立执行 15 项目录绑定反例全部在目录树扫描前拒绝，`verify:release` 在评审侧记为 `NOT_PERFORMED`）。
分支 `fix/checkpoint-new-blob-immutability` 已按负责人“合并”指令快进合入本地 `main`。
远端推送、Win10 验收机、Win7 实机、托管 macOS CI 与正式门 A/B 均为 `NOT_PERFORMED`。

### Phase C 开发分支交接

交接分支为 `staging/box/health-check-phase-abc`。复核基线为 `234dbd8b…`。第 24 轮复核的跟踪差异 SHA-256 为 `69f9f2313c1f767f4245b2e7ae3f3a5ac66e18c73ab9b701ab702d495fba2f67`，新增快照测试的 Git blob 为 `fea71bcdf730d95b874004360af80fddeb0dc4b5`。交接提交在该代码基础上补录本节。

本修复工作树的基线为 `21dbc389…`。本地测试分支 `test-phase-abc` 仍检出该交接提交，尚未合入修复。下表保留第 24 轮的原始问题和验证目标。

| 级别 | 交接提交 `21dbc389…` 在开发机复现的问题 | 修复验证目标 |
|---|---|---|
| P1 | 旧库默认目录从 A 改名为 B，再改绑到 C 时，A 内的截断归属可能漏报。复核在旧版改名保留 `origin: 'auto'` 和旧元数据退化为 JSON `null` 时复现。两种关闭选择均误释放 A 的工作区锁。 | 旧库证据无法确认来源时保留锁，A 返回归属损坏诊断。核对[历史补齐](../src/state/src/a9-persistence.ts#L1110)。 |
| P1 | 会话按 A → B → A 改绑后，B 内已可确认来源的截断句柄前缀（如 `sh-`）会误阻断 A。复核覆盖 A 的 `stopped` 和 `released` 事实。 | 归属读取和历史校验都按事件写入时的工作区判定。两种关闭选择均可正常释放 A 的锁。核对[归属读取](../src/state/src/a9-persistence.ts#L2769)和[历史校验](../src/state/src/a9-persistence.ts#L2923)。 |
| P1 | 同一会话在 A、B 各完成一次处置，再改绑到 C 后，B 内截断的处置事件会遮蔽 A 内的有效回执。当前 A 和 B 都无法关闭。 | A 继续读取有效回执并正常关闭。B 报告本工作区的处置损坏并保留锁。核对[处置事件读取](../src/state/src/a9-persistence.ts#L3022)。 |

第 24 轮独立复核使用开发机 Node 20.17.0 和 SQLite 3.43.1。State 35 套件、643 项以及 Shell 97 套件、2,066 项均通过。独立反例另外复现上述 3 项 P1。Win10、Win7 实机验证、正式门 A/B 与公开发布均为 `NOT_PERFORMED`。

#### 第 24 轮 P1 本地修复

本地修复使用交接提交 `21dbc389386e0865edf612ede3490f4101cd0b1f`。产品和回归用例的差异 SHA-256 为
`ac8535decc83a03bb7c50b4ff2109312f657ad6447f59fc87bc2e921bffb52a5`。
同一组 Shell 回归使用 macOS、Node 20.17.0 和真实 SQLite 3.43.1。在交接提交上 8 项均复现，在修复工作树上 8 项均通过。
用例覆盖旧版改名后的两种元数据、回绑后的 `stopped` 与 `released`、以及处置回执隔离。回归核对两种关闭选择和 SQLite 锁记录。
处置读取查询计划继续使用事件类型索引和会话主键索引。

开发机全量回归通过 State 35 套件、643 项与 Shell 97 套件、2,074 项。首次回归的配对转移用例在 macOS 默认临时目录触发
`A9_TRANSFER_PATH_TOO_LONG`，在交接提交上同样复现。保留首次结果后，使用短临时目录重跑，测试夹具无残留。
本地证据存放于独立工作树的 `outputs/phase-abc-p1/`。

独立复审针对上述差异完成。第 2 项关闭。第 1 项在 `{"workdir":null}` 时仍可误放锁。第 3 项在另一会话的旧版改绑缺少历史分段时仍可误保锁。审核建议暂缓进入实机验证。

#### 独立复审后的 P1 修复

修复基于同一工作树及上一轮已审差异。显式空 `workdir` 保留未知来源。处置查询依据事件写入时的工作区筛选。
旧记录来源无法确认时，回到已知会话的当前工作区和稳定归属会话。截断载荷可辨的完整句柄或前缀用于确认损坏是否可能影响当前回执。

新增反例在已审差异上复现 7 项，涵盖两种关闭选择及 SQLite 最终锁记录。修复后定向回归 14 项通过。
开发机全量回归为 State 35 套件、643 项和 Shell 97 套件、2,080 项，均通过。
本轮产品和回归用例的差异 SHA-256 为 `53fa80e1f536113348c9f0ce142aa73bfac4ea406c3755ef8d122c72f65011a1`。
本地证据存放于 `outputs/phase-abc-p1/review-repair/`。

第二轮独立复审核对同一差异，报告 P0 0、P1 3、P2 0。上一轮反例已通过。旧版默认目录改名会同时迁移省略 `workdir` 的普通会话。后续改绑误记其事件来源会使 A 误放锁，也会排除 A 的完整回执。损坏历史只残留 B、C 的路径时，仍可遗漏 A 并误放锁。复审直接执行 19 个独立场景和 38 次关闭，建议维持开发机复审阻断。

#### 旧库托管事件归属修复

本轮以 `21dbc389386e0865edf612ede3490f4101cd0b1f` 上已审差异 `53fa80e1…` 为基线。
首次观察到的改绑只确定后续事件的边界。此前已有的托管事件保留未知来源。旧补丁写下的首段路径和损坏历史的残余路径均不能用于排除工作区。
原处置回执按事件的会话、Turn、句柄、原归属、请求、PID、启动时间和处置前修订核验。可明确归属 B 的损坏记录仍只影响 B。

开发机使用 Node 20.17.0 和真实 SQLite 3.43.1。历史版本 `35678eb5a94d50d107eb19d48810e2e862ea60b8` 创建数据库、写入归属与回执，并执行旧版目录改名。
同一组升级用例在已审差异上 8 项失败、2 项对照通过。修复后 10 个场景、22 次关闭全部通过，核对实际 SQLite 锁行。用例另覆盖已由旧补丁误记首段的库。
首次回归中有 12 个 State 断言和 8 个 Shell 断言仍要求将首段归为 A。修正元数据断言后，保留了原损坏诊断和锁断言。
State 全量重跑 35 套件、647 项通过。Shell 首轮其余 96 套件通过，受变更的生命周期套件重跑 255 项通过。
本轮产品及两份回归文件的差异 SHA-256 为 `6597add40da3c151469c674137c0407837c32480b220a31f02059047994dfa5b`。
本地证据存放于 `outputs/phase-abc-p1/history-provenance/`，测试临时目录已清理。

第三轮独立复审绑定上述差异。上轮 3 个具体反例已通过。原第 2 项维持关闭，原第 3 项经回执逐字段反例确认关闭。开发机独立复审维持 `BLOCKED`。
扩展验证在本轮与上一轮差异均复现 3 类 P1。旧版改名后直接打开 A 时，当前 B 路径仍会导致旧损坏事件被排除。删除中间分段后，剩余数组格式和上界仍合法，A 的事件会被归入相邻分段。缺少 `owner` 的 `release_unknown` 事件仍可保有原始会话、Turn 和精确句柄，改绑后它在校验前被过滤。三类反例均导致 A 误放锁。
独立复审另跑了 23 组检查、46 次关闭，并逐次读取 SQLite 锁行。来源可证实为 B 时，A 仍可关闭，B 保留锁。

#### 第三轮独立复审后的锁保护修复

本轮基于已审差异 `6597add4…`。绑定完整性摘要覆盖完整分段，旧库没有可靠绑定时保留未知来源。精确句柄、原会话及 Turn 对应的损坏记录继续参与归属验证。
开发机使用 Node 20.17.0、SQLite 3.43.1。升级夹具由历史 State `35678eb5…` 生成。
相同用例在已审基线上有 6 项失败和 10 项通过。修复后 16 个场景、34 次关闭均通过。两种关闭选择均核对了 SQLite 锁行。已证实归属 B 的损坏仍只阻断 B。
State 全量 35 套件、647 项通过。Shell 全量 97 套件、2,096 项通过。首轮回归发现的工作区错误码已在 State 与 Shell 入口恢复。测试临时目录已清理。
本轮产品和回归文件的差异 SHA-256 为 `bee4aa2329c41243e39d8d7b608714c892608aa7863bb236008c86254409b0f2`。
本地证据存放于 `outputs/phase-abc-p1/binding-proof/`。

第四轮独立复审绑定上述差异。独立重跑升级夹具，16 个场景、34 次关闭通过。旧库直接重开和历史整段丢失的反例关闭。开发机独立复审维持 `BLOCKED`，P0 0、P1 3。

- 稳定归属校验仍会漏读可恢复完整句柄的截断记录。复审覆盖同一原会话和 Turn，以及摘要证实记录写于 A、会话已改绑到 B 的情况。两种关闭均误删 A 锁。
- 处置查询会跳过同一原归属的较新损坏记录，读到 A 的旧回执。有效 JSON 字段损坏与截断两类均复现误放锁。
- 跨连接保存可覆盖已提交的新绑定。Shell 初始化入口能回写旧路径和旧摘要，随后误删 B 锁。Shell 收件箱入口可覆盖新摘要并误保 A 锁。State 的普通元数据合并也复现覆盖。

#### 第四轮独立复审后的修复

本轮以 `21dbc389386e0865edf612ede3490f4101cd0b1f` 和第四轮已审差异 `bee4aa23…` 为基线。在开发机使用 Node 20.17.0、SQLite 3.43.1 和实际 Shell Runtime。
原版定向用例复现 6 个 Shell 场景下两种关闭均误放锁，以及 4 个 State 场景的旧绑定覆盖或迁回。
修复后，原会话和 Turn 的完整句柄在载荷截断时仍参与核验。已证实写于 A 的损坏记录在会话改绑后仍归 A。只有最新相关处置通过完整核验才能结算。
并发夹具通过 Shell 初始化和收件箱入口触发真实的 SQLite 写竞争。第二连接在首个写事务完成后重试改绑成功。两种关闭选择各自释放健康的 A 锁，并保留有损坏的 B 锁。旧派生会话再次打开原目录与同路径往返改绑均保留当前绑定。
旧库升级夹具通过 16 个场景、34 次关闭。State 全量 35 套件、652 项通过。Shell 全量 97 套件、2,102 项通过。
本轮产品和回归文件的差异 SHA-256 为 `406b7203c8ef0fa7fa564fd26b54d16a0cc2afbe3dc29b33fbd533ffe359efa6`。
State 实际加载的 `a9-persistence.js` SHA-256 为 `51796af696beb549d8928da66a9272b89998652c99a84959444dd368b96c8e6c`。
实现决定见 ADR-0351，开发机证据存放于 `outputs/phase-abc-p1/settlement-order/`。

第五轮独立复审绑定上述差异，判为 `BLOCKED`，P0 0、P1 1、P2 1。原归属漏读和跨连接绑定覆盖关闭。剩余 P1 为旧库改名后的不同 Turn 处置记录会遮蔽 A 回执。剩余 P2 为 A→B→A 后陈旧保存可恢复旧目录创建时间。

#### 第五轮独立复审后的修复

本轮基于 `21dbc389386e0865edf612ede3490f4101cd0b1f` 和已审差异 `406b7203…`。相同回归在旧差异上复现 3 项 State 失败和 1 项 Shell 失败。
按 ADR-0352 识别处置事件的原 Turn，更晚的其他 Turn 记录不再遮蔽完整回执。可能相关的损坏、缺少 Turn 证据或原归属冲突继续保锁。
由历史 State `35678eb5…` 真实改名的 SQLite 库中，两种关闭均释放 A 的锁，并保留处置记录受损的 B 锁。双连接往返改绑后，Shell 查询的 `createdAt` 保持 `null`。
开发机 Node 20.17.0、SQLite 3.43.1 下，State 全量 35 套件、654 项通过，Shell 全量 97 套件、2,103 项通过。旧库升级夹具的 34 次关闭和两个 Shell 双连接写入夹具均通过。处置查询命中事件类型索引及会话、Turn 主键索引。
本轮产品和回归文件的差异 SHA-256 为 `6e98372182aeee5b451a8e03ca7683867d2966a8e9c8b62855964047bced1dcb`。
State 实际加载的 `a9-persistence.js` SHA-256 为 `bd2d4e4c3b916b0cb0bddd8d486059e3641906ae1dd3f2d3c76999af59078294`。
开发机证据存放于 `outputs/phase-abc-p1/disposition-origin/`。

第六轮独立复审绑定上述差异。目录创建时间通过。处置归属的剩余 P1 为可信范围内的较新回执声明完整原 `owner`，但 `handleId` 缺失或为 `null` 时，两种关闭均误删工作区锁。

#### 第六轮独立复审后的修复

本轮基于 `21dbc389386e0865edf612ede3490f4101cd0b1f` 和已审差异 `6e983721…`。真实 Shell 在旧差异的六种句柄损坏下，两种关闭均误删锁。
修复后，缺失、`null`、空字符串、数字及两种截断的载荷保有完整原归属时，两种关闭均报告 `A9_MANAGED_DISPOSITION_UNCONFIRMED` 并保留 SQLite 锁行。只有嵌套归属、属于其他句柄或可确认写在 B 的对照仍允许健康的 A 退出。旧库升级夹具的 34 次关闭通过。
Node 20.17.0、SQLite 3.43.1 下，State 全量 35 套件、656 项通过，Shell 全量 97 套件、2,109 项通过。文档检查通过。
本轮产品和回归文件的差异 SHA-256 为 `45fde898f00add78ae14e7e029d0aaf1f62790651468136a1402755098ebb0b4`。
State 实际加载的 `a9-persistence.js` SHA-256 为 `aa88f5753cbed2d8ac90122498161e176b28a79726fb8f839a88b4648f1e2ef0`。实现决定见 ADR-0353。
开发机证据存放于 `outputs/phase-abc-p1/disposition-owner/`。

第七轮独立复审绑定上述 HEAD、四文件差异及 State 产物。复审使用 Node 20.17.0、SQLite 3.43.1 和真实 Shell Runtime，独立检查 64 次关闭。两种关闭选择均保留六种损坏场景的锁。健康 A 仍能退出，受损 B 保留锁。第二连接在关闭预检后提交损坏回执时，最终释放事务重新核验并保留锁。复审范围内 P1 为 0，开发机复审阻断解除。全量回归沿用本节记录。

Win10、Win7 实机验证、打包运行、正式门 A/B 与发布为 `NOT_PERFORMED`。

## 日常入口

```sh
nvm use                            # .nvmrc：Node 20.17.0
npm run test:local -- --module gateway --test-file tests/a9-r3-external-changes.test.ts
npm run test:local                 # 日常集合，含依赖构建
npm test                           # 集成完整回归，含慢检查
npm run docs:check                 # 文档与规则修改
```

选择、风险覆盖及 Win7 开发运行见 [研发运行说明](../scripts/README.md)。不要求每次小改动执行全部命令。

## 待负责人决定与阻断

- 新需求范围、重大架构/产品权限语义、系统权限/配置、超预算、正式签发、产品推送及发布仍单独决定。
- 数据损坏、凭据泄露、越权、失控进程、目标平台无法运行阻断依赖交付；非阻断缺陷明确列出后供负责人验收。

## 未签发与已知限制声明

- 正式门 A/B、双构建与冻结、完整 Alpha / RC、完整 Review 均未签发；Win10、Win7 实机、正式性能预算、公开推送发布对 Phase C 与 A9-70 当前改动均为 `NOT_PERFORMED`。
- `alpha.8` / `WIN7-62` 为负责人按 ADR-0333 与 ADR-0320 限定接受的内部预览版，已知限制以 [A9-69 §6](tasks/A9_69_ALPHA8_RELEASE.md#6-负责人限定接受与发布授权2026-11-16-utc) 及 [A9-43 §8.35](tasks/A9_43_ALPHA3_WIN7_56_RELEASE.md#835-负责人准确确认与-win7-56-验收签发) 为准，不把版本名等同完整验收。
- 运行时 EOL 与供应链边界（Electron 22、Node 16.17.1、SQLite 3.43.1）见 [WIN7_CONSTRAINTS §6.2](WIN7_CONSTRAINTS.md) 与 [SECURITY §6.1](SECURITY.md)（ADR-0340）。

## 历史与恢复

旧 STATUS 原文及任务索引旧流水迁入 [STATUS_LOG](STATUS_LOG.md#2026-10-26-迁入的原-status全文历史快照)，保留原时间点结论。
历史候选和原始证据恢复见 [归档取回](acceptance/EVIDENCE_ARCHIVE_RETRIEVAL.md)。
`status/latest-validation.json` 是 A1–A3 历史记录，绑定 `b2019f022f910b2b8df150ad94c3bccdefa1fa7b`，不表示当前 Alpha 状态。
