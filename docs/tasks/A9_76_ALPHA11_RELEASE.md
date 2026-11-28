# A9-76 — Alpha.11 正式验收与发布

```text
Status: APPROVED_FOR_IMPLEMENTATION
Task Type: PRODUCT_RELEASE
Target Branch: main
Source Baseline: f2ee0f7a08517495d687d42442e359592bfdbeac
Target Version: 0.3.0-alpha.11
Phase-Gate: NOT_PERFORMED
Win7-Validation: NOT_PERFORMED
```

## 1. 范围

负责人要求走发布流程并更新主仓库，随后选择 Alpha.11 的正式验收路线。执行分支为 `release/a9-alpha11`。候选预留编号为 `WIN7-65`，在完成预演和双干净构建后核定。

合入范围是公开 `main` 的 `f2ee0f7a…`。发布分支增加版本身份、精确输入锁和发布验证。沿用 Electron 22.3.27、D-013 v26 managed、SQLite 3.43.1 / Electron ABI 110 的锁定字节。保持现有 IPC、持久化 Schema、权限策略和系统配置。

主仓库源码已快进到 `f2ee0f7a…`。正式门 A/B、Win7 预演窗口及容量例外、真实模型预算和最终标签与发布按适用授权执行。保留正在运行的 Alpha.10 和历史证据。

## 2. 直接验收范围

| 用户可见链路 | 同包 Win7 需验证 |
| --- | --- |
| 安装目录与普通用户桌面 | 精确 ZIP、manifest、原生输入及闭包核验。开窗、退出、重启、隔离数据和进程任务收尾。 |
| A9-75 工作台 | 首次打开、工作区进入、权限确认提示、问询与通知状态。通过实际 Electron main、preload、IPC 和 Chromium 交互核验。 |
| A9-71 与 A9-74 | 同目录一写多只读、切换对话、收件箱与提醒持久化。用健康对照验证已有工作区和数据库可继续使用。 |
| ADR-0364 State / Shell | 损坏元数据只阻断受影响的 Provider 操作。核对目录改名、锁续期、重复诊断节流及收尾。活 PID 身份无法确认时接管保持 fail-closed。 |
| Workspace 文件操作 | NTFS 精确文件身份、大文件复制、路径拒绝与 junction。核对源和目标内容、锁及操作退出。 |
| 共享安全和生命周期 | 执行适用的 A9 批次和当前影响回归。记录权限拒绝、审批绑定、审计、取消及受管进程清理。 |

现有 `f2ee0f7a…` 的私有 CI 与 Win7 开发构建有直接证据。Win7 run `55187a1c-b37b-43fd-801e-b22e73ba39f7` 核对启动、State、锁和复制。该证据归于 `DEV_CHANNEL`，正式候选仍需完成适用阶段。未变化能力只按 [增量验收规范](../acceptance/ACCEPTANCE_AND_RELEASE_WORKFLOW.md) §4 核对继承条件。D-013 和 SQLite 输入历史结果按精确哈希核对，实际加载在新包上直接验证。

## 3. 验收与发布顺序

1. 从干净源码装配发布版本输入，验证独立版本身份、包内加载器、闭包和验收套件。
2. 在批准的 Win7 窗口执行同包全阶段预演，绑定普通用户、Session 和 Medium 完整性。
3. 复核同一源码和输入的两次干净构建。比较 ZIP 字节，核定候选编号并冻结。
4. 准备门 A 的候选、目标、run ID、预算、拒绝集和授权绑定。独立审核后由负责人签发门 A。
5. 执行正式 Win7 验收。取回并核验覆盖矩阵和原始证据。独立审核后由负责人签发门 B。
6. 获得准确产物的发布裁决后，标签指向构建源码。上传并回下载核验同一已验收 ZIP 和公开附件。

负责人已批准 Win7 预演从材料和目标准入就绪起持续 120 分钟，开发根上限 37 GB，产品真实模型请求合计最多 24 次。仅允许 `a976-rehearsal` 接手 `a9staging-real` 的未活动锁。Alpha.10 可在就绪后正常退出，预演完成或中止后恢复普通桌面启动。已结束的开发包运行授权绑定其准确产物和 run。正式窗口、真实模型配额与执行预算在门 A 材料中单独绑定。身份、包完整性、权限、审计、单写锁、容量和清理任何一项失败时，停止依赖步骤并保留首个失败。

## 4. 普通桌面清理会话修正

2026-11-26 UTC，负责人批准将 Alpha.11 验收清理绑定到实测 Session 1。适用范围及停止条件见 ADR-0366。r9 在首个阶段的请求时效校验停止。发起器修正为读取本轮绑定的 180 秒。原记录保留。

r9 的实机窗口于 2026-11-26 11:01:10.066 UTC 结束。修正后的本地包使用独立身份与演练输入。直接 Win7 预演、正式门 A/B 与发布均为 `NOT_PERFORMED`。

## 5. p10-postflight 开发机修复

Win7 实机 `DEV_CHANNEL` run `f0b65273-4b70-419e-8e30-5e586854249e` 保持 `HALTED`。该 run 绑定源码
`4345434f8b1c8066f8ba4545a5d7e7b1cd062d24` 和 ZIP `87058dccfbf69ebedb2105861f24b0fc7aff98f048d6b2eb0a524eda5abedbaa`。
包内 p10 用例 1/1 通过。外层 finish 的证据扫描耗时 63.812 秒，超过该阶段 120 秒总限的剩余时间。
随后出现的 `EPERM` 缺少系统调用和路径，原因仍为 `UNKNOWN`。

本地修复预编译 Phase 2 各编码的固定凭据字节，并在单文件内复用相同前缀的搜索结果。前缀命中后仍匹配完整字节。
包内 G4 和外层 finish 共用这一扫描器。扫描范围、正控判据、进程和清理检查、阶段与总时限沿用原合同。
开发机 Node 20.17.0 对 R7 哈希匹配的 83 个文件运行新旧扫描器，扫描结果逐项相等。扫描耗时从 17.320 秒降到 1.413 秒。
157,602,304 字节的 `electron.exe` 从 893 次整文件字节搜索降到 21 次。新增回归覆盖该开销、仅前缀命中的健康输入及三种编码的泄漏拒绝。 [扫描器](../../release/win7-product-v3/a9-batch2-smoke.cjs) [回归](../../scripts/release/test/a9-batch2-scan.test.mjs)
同一新增回归在基线 1 通过、1 失败，修复后 2 通过。控制器与授权相关回归 65 通过。
完整 Batch2 为 723 通过、6 失败。六项均为 `snapshot is not defined`，使用基线扫描器定向复现同样的六项失败。

扫描器和本任务书随 Alpha.11 ZIP 装配。后续使用固定版本时需要新源码提交、新 ZIP、manifest、kit 和新 run 绑定。
候选外执行工具的逐文件哈希已核对，执行工具清单仍须按新包 `source_commit` 生成。开发构建、修复版 Win7 复验、正式门 A/B 和发布为 `NOT_PERFORMED`。

## 6. 门 A 前待办与合入边界

1. **分支隔离**：Staging 远端保留 `release/a9-alpha11`（当前基准 `4a523ac5…`）。Alpha.11（`WIN7-65`）候选构建沿该发布分支推进，不含已并入 `main` 的 A9-77 功能变更；`main` 同时整合 A9-76 准备工具修复与 A9-77。
2. **正式门 A 解锁**：[authority.cjs](../../scripts/release/validation/win7-alpha3/authority.cjs#L280) 的 `validateFormal` 当前刻意仍锁定为 `WIN7_56_EXECUTION_BINDING`（仅 `DEV_CHANNEL` 放行 `WIN7_65_EXECUTION_BINDING`）。进入正式门 A 前须按独立授权放行 `WIN7_65_EXECUTION_BINDING` 并重新生成执行工具清单。
3. **Win7 写入者观察器测试**：[writer-registry.test.ps1](../../scripts/release/validation/win7-alpha3/controller/test/writer-registry.test.ps1) 当前包含 `$PSScriptRoot` 与 `ConvertFrom-Json`（PS 3+ 语法），在 Linux 宿主未执行且无法直接在 Win7 PowerShell 2.0 原样运行；预演或门 A 前须在 Win7 / 兼容 PS2 条件下完成对应观测器实测补证。
4. **续期与地址决策**：开发通道 r2 期限续期至 `2026-11-30T00:00:00Z` 与局域网目标 `192.168.1.4` 已由 [ADR-0370](../DECISIONS.md#adr-0370-win7-开发通道-r2-期限续期至-2026-11-30-及-a9-76-预演授权) 与 [ADR-0371](../DECISIONS.md#adr-0371-win7-总控局域网目标地址更新为-19216814) 追认；历史 `WIN7-56` 冻结字节守卫已改为按 `7e45ee5c…` 历史输入校验以解耦主线演进。
