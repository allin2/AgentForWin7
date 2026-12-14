# AgentForWin7

[![CI](https://github.com/allin2/AgentForWin7/actions/workflows/ci.yml/badge.svg)](https://github.com/allin2/AgentForWin7/actions/workflows/ci.yml)
[![License](https://img.shields.io/badge/License-Apache%202.0-blue.svg)](LICENSE)
[![Platform](https://img.shields.io/badge/Platform-Windows%207%20SP1%20x64-brightgreen.svg)](docs/WIN7_CONSTRAINTS.md)

**Win7 Coding Agent** 是面向 **Windows 7 SP1 x64** 的本地桌面 Coding Agent。它在本机管理工作区、会话、文件变更、命令和审计记录，通过 OpenAI 兼容接口连接远程或企业内网模型服务。

可下载的便携包是包含 A9-83 的内部开发预览，包内版本为 `0.3.0-a9.80.dev.1`。 [项目状态](docs/STATUS.md)

## 下载与运行

| 项目 | 要求 |
|---|---|
| 操作系统 | Windows 7 SP1 x64（Build 7601），建议使用本地 NTFS 磁盘 |
| 系统补丁 | SHA-2 签名建议基线为 KB4474419、KB4490628 或等效更新。使用默认协议标志的 WinHTTP 客户端还需关注 KB3140245。各网络栈前置条件见 [Win7 约束 §4](docs/WIN7_CONSTRAINTS.md#4-win7-系统能力矩阵) |
| 模型服务 | 支持工具调用的 OpenAI 兼容端点。准备 Base URL、API Key 和模型名 |
| 便携办公扩展 | 包内 Python 需要 KB2533623 或等效 DLL 加载器更新，以及 Universal CRT（KB2999226 或等效组件）。请在目标机上预先准备 |

1. 下载 `Win7CodingAgent-0.3.0-a9.80.dev.1-win7-x64.zip`。 [内部开发预览版](https://github.com/allin2/AgentForWin7/releases/tag/v0.3.0-a9.80.dev.1-c276e5f4)
2. 将 ZIP 的 SHA-256 与发布页的 `SHA256SUMS` 核对。
3. 解压到新的本地目录，用普通 Windows 用户运行包内的 `Win7CodingAgent.exe`。运行时随包提供。
4. 打开一个受信工作区，在设置中填写模型端点并测试连接。
5. 新建对话，描述要完成的任务。

升级前请退出旧版并备份完整用户数据。回退时请恢复升级前的数据备份，或为旧版使用独立数据目录。[历次预览与已知限制](docs/STATUS.md#产品与可试用结果)

## 主要能力

- **工作区与会话**：打开和切换多个本地工作区。会话、历史与操作事件保存在本机，可重启恢复。运行中可以补充指示或把后续消息加入队列。同一工作区的并发对话采用一写多只读。
- **工作台（A9-82）**：收件箱、悬浮输入栏、思考强度切换、上下文用量和生成速率提示。单窗口可并排打开两个对话。焦点栏是活动对话，另一栏实时显示已保存的内容与状态。 [A9-82 任务书](docs/tasks/A9_82_WORKBENCH_UIUX_FUSION.md)
- **文件、命令与 Git**：在工作区内搜索、读取和编辑，查看每轮 Diff，并在满足恢复条件时用检查点撤销。命令支持输出限制、取消和进程树清理。Git 使用用户环境中的 Git。
- **附件与预览（A9-83）**：从文件选择器、剪贴板或拖放暂存附件。发送时将文件复制到工作区的 `附件/`，并在请求卡片中显示清单。只读分析下附件写入关闭。工作区 HTML 与图片可在信息面板受限预览，HTML 禁用脚本和联网。HTTP(S) 链接交给系统默认浏览器。 [A9-83 任务书](docs/tasks/A9_83_COMPOSER_ATTACHMENTS_AND_FULL_AUTO.md)
- **工具场景**：发送时可选通用、开发或办公场景，各自提供不同的初始工具目录。Agent 可按需展开额外工具，每次调用仍受当前权限约束。 [A9-78 工具场景与执行](docs/tasks/A9_78_LOCAL_OFFICE_EXECUTION_BATCH1.md)
- **本地办公与文档守卫**：提供便携 CPython 3.8.10、BusyBox-w32、文字型 PDF 提取、SQLite FTS5 检索、文档差异和 XLS/XLSX 对账。批量写入先预演、再确认，并在满足条件时支持撤销。模板处理拒绝宏、外部关系和 XML 外部实体。Office Lite 支持有界 DOCX/XLSX 读写，适用范围为内容处理。扫描件 OCR、宏执行与公式重算超出该范围。 [办公与文档处理](docs/tasks/A9_70_OFFICE_WORKFLOW_BATCH1.md)

## 权限与安全

A9-83 提供三种权限。工作区保存各自的选择。具有独立权限的对话单独保存其选择。 [ADR-0410](docs/DECISIONS.md#adr-0410-权限三选一只读分析请求审批完全访问完全访问按工作区保存a9-83)

| 模式 | 行为 |
|---|---|
| **只读分析** | 查看、搜索和分析工作区。写入、附件保存和 Shell 执行关闭 |
| **请求审批**（默认） | 高影响操作按目标逐项确认 |
| **完全访问** | 对运行 Python、永久删除和指定本地 Git 操作自动批准并逐条留痕。直接发出的外部写入、系统级变更、办公批量写入和无法完整分析的命令仍需确认 |

重新关联对话后，权限取自目标工作区，对话原有的权限覆盖随关联清除。默认目录改名时会先清除旧路径及新名称上的完全访问标记，再将原设置应用到改名后的目录。前置清除失败时拒绝操作。改名后若无法保存原授权，新目录回到请求审批。 [ADR-0411](docs/DECISIONS.md#adr-0411-重新关联的对话沿用目标工作区的权限改名与关联前先清除旧位置的完全访问a9-83)

命令、脚本和 Git hooks 按当前 Windows 用户的真实权限运行，沿用该用户的网络访问。Python 脚本内部的操作不会逐项审批。请用受限账号在可信、可恢复的工作副本中执行，检查点只覆盖符合恢复条件的文件变更。完整 Review 仍保持 fail-closed。 [安全说明](docs/SECURITY.md#10-a9-trusted-full-access-风险接受)

Renderer 通过 Schema IPC 请求宿主操作。模型凭据由 Windows DPAPI 保护，日志进行脱敏，连接保留默认 TLS 验证。模型会收到完成任务所需的对话与工具上下文。 [网络与凭据](docs/SECURITY.md#5-网络模型与凭据) · [私密报告安全漏洞](docs/SECURITY.md#报告安全漏洞)

## 版本与验证

| 范围 | 已记录结果 |
|---|---|
| 最新已发布内部开发预览 | `v0.3.0-a9.80.dev.1-c276e5f4` 绑定构建源码 `ee68c948…` 与 ZIP `63902435…`。Win7 实机 r4 的 `DEV_CHANNEL` 定向检查 12/12 `PASS`。正式门 A/B 为 `NOT_PERFORMED`。 [下载与说明](https://github.com/allin2/AgentForWin7/releases/tag/v0.3.0-a9.80.dev.1-c276e5f4) · [ADR-0412](docs/DECISIONS.md#adr-0412-a9-83-内部开发预览限定接受与同字节发布) |
| A9-82 工作台 | 开发机七模块日常回归通过。该批次的 Win7 专项验证为 `NOT_PERFORMED`。 [A9-82 验证记录](docs/tasks/A9_82_WORKBENCH_UIUX_FUSION.md#57-batch-3-追加另一栏实时只读adr-04062026-12-08) |
| A9-83 开发机 | 源码 `9a90541c…` 的 Node 20.17.0 七模块日常回归通过 6,025 项，另有 14 项跳过。Electron Node 定向检查通过 3,536 项，58 条原生 SQLite ABI 相关记录为 `NOT_PERFORMED`。 [A9-83 开发机记录](docs/tasks/A9_83_COMPOSER_ATTACHMENTS_AND_FULL_AUTO.md#67-l2-聚焦收口2026-12-09) |
| A9-83 Win7 开发级运行 | Win7 SP1 x64 普通用户桌面 r4 覆盖附件、受限预览、审批、工作区权限隔离及目录改名与重新关联。模型使用本地回环夹具，文件选择器使用隔离夹具。 [A9-83 Win7 记录](docs/tasks/A9_83_COMPOSER_ATTACHMENTS_AND_FULL_AUTO.md#r4-开发构建与公开发布) |
| 正式验收与发布 | A9-83 正式门 A/B 为 `NOT_PERFORMED`。完整 Alpha 与 RC 尚未签发。正式发布须绑定冻结候选，由负责人授权执行并签发结论。 [验收与发版规范](docs/acceptance/ACCEPTANCE_AND_RELEASE_WORKFLOW.md) |

## 架构

Win7 产品锁定 **Electron 22.3.27 / Chromium 108 / Node 16.17.1**，并随包提供匹配该运行时的原生 SQLite 绑定与 D-013 Win32 helper。 [Win7 运行时约束](docs/WIN7_CONSTRAINTS.md)

```mermaid
flowchart LR
    User["用户"] --> Shell["Shell · Electron Renderer<br/>工作台 / 附件 / 审批 / Diff"]
    Shell -->|"Preload / Schema IPC"| Core["Core · Electron Main<br/>Agent 循环 / 工具 / 策略"]
    Core <--> State["State · 同一主进程<br/>SQLite WAL / 会话 / 审计"]
    Core <--> Gateway["Gateway<br/>OpenAI 兼容协议 / TLS"]
    Gateway <--> Model["远程或内网模型"]
    Core --> Workspace["Workspace<br/>文件 / 检查点 / 撤销"]
    Core --> Runner["Runner<br/>D-013 / Win32 Job Object"]
    Core --> Git["Git Adapter<br/>结构化状态与 Diff"]
```

[架构说明](docs/ARCHITECTURE.md#11-a9-trusted-agent-runtime-投影)

## 开发

开发机使用 `.nvmrc` 锁定的 **Node 20.17.0**。根目录的 `better-sqlite3` 需能被当前 Node 加载，才可执行依赖它的 State 和 Shell 测试。

```bash
git clone https://github.com/allin2/AgentForWin7.git
cd AgentForWin7
nvm use

for package in . src/core src/gateway src/git-adapter src/runner src/shell src/shell/office-lite src/state src/workspace; do
  npm ci --prefix "$package" || exit 1
done

npm run docs:check                     # 文档一致性
npm run build                          # 编译与静态门
npm run test:local -- --module gateway # 构建依赖闭包并验证单个模块
npm run test:local                     # 七模块日常回归
npm run verify:tools                   # 工具与守卫检查
npm test                               # 完整集成回归
```

`docs:check` 使用历史提交与候选 tag，请采用完整克隆。打包工具或发布准备的检查入口是 `npm run verify:release`，请先运行 `npm run build`。 [构建和验证入口](scripts/README.md)

### 打包

打包需要当前 Runtime Profile 的输入锁，以及锁定的 Electron、Runner 与 Storage ZIP。以下使用 A9-78 PDF 开发锁为例，请填写实际 ZIP 路径和新输出目录。

```bash
npm run package:win7 -- \
  --electron-zip path/to/electron.zip \
  --runner-zip path/to/runner.zip \
  --storage-zip path/to/storage.zip \
  --formal-input-lock release/win7-product-v3/a9-78-pdf-r2-dev-input-lock.json \
  --output path/to/new-output-directory
```

打包器核验输入哈希，默认要求源码绑定到干净的 HEAD。A9-80 品牌化开发 Profile 的入口文件为 `Win7CodingAgent.exe`，其他包请查看对应发布说明。 [A9-80 品牌化任务书](docs/tasks/A9_80_APP_ICON_AND_PE_BRANDING.md) · [打包与发布规范](docs/acceptance/ACCEPTANCE_AND_RELEASE_WORKFLOW.md)

## 仓库与文档

| 路径 | 内容 |
|---|---|
| `src/` | Core、Gateway、Runner、Shell、Workspace、State、Git Adapter 七个产品模块 |
| `native/` | D-013 Win32 helper 与 PDFium 文字提取器 |
| `scripts/` | [构建、验证、打包与 Win7 开发通道](scripts/README.md) |
| `release/` | [输入锁、发布合同与验证驱动](release/win7-product-v3/README.md) |
| `validation/`、`spikes/` | [实机验证索引](validation/README.md)与[早期技术验证](spikes/README.md) |
| `docs/` | [阅读导航](docs/README.md)、[当前状态](docs/STATUS.md)、[任务索引](docs/tasks/README.md)和[决策索引](docs/DECISIONS_INDEX.md) |

参与贡献前请阅读 [贡献说明](.github/CONTRIBUTING.md) 和 [AGENTS.md](AGENTS.md)。

## 已移出的历史文件

2026-11-03 的仓库整理移出了 Python 原型、早期 Spike 离线输入和两份原生工件校验文件。可按路径从 Git 历史取回。

```bash
git checkout archive/pre-cleanup-20261103 -- <路径>
```

## 许可证

原创代码与文档采用 [Apache License 2.0](LICENSE)。第三方依赖、运行时与构建工件遵循各自的许可证。
