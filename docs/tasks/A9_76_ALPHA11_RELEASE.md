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

当前 Win7 预演窗口和临时容量待签。已结束的开发包运行授权绑定其准确产物和 run。正式窗口、真实模型配额与执行预算在门 A 材料中单独绑定。身份、包完整性、权限、审计、单写锁、容量和清理任何一项失败时，停止依赖步骤并保留首个失败。
