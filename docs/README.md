# 项目文档入口

## 从这里开始

| 要找什么 | 阅读入口 |
|---|---|
| 试用、配置模型和了解产品能力 | [项目介绍与快速开始](../README.md#下载与运行) |
| 了解权限模式、附件与本地预览 | [权限与安全](../README.md#权限与安全)、[A9-83 任务书](tasks/A9_83_COMPOSER_ATTACHMENTS_AND_FULL_AUTO.md) |
| 查询已发布预览、开发机与 Win7 验证、正式门 A/B | [当前状态](STATUS.md)、[版本与验证](../README.md#版本与验证) |
| 按改动范围构建或验证 | [开发入口](../README.md#开发)、[脚本说明](../scripts/README.md) |

近期功能记录包括 [A9-78 本地办公](tasks/A9_78_LOCAL_OFFICE_EXECUTION_BATCH1.md)、[A9-80 桌面品牌化](tasks/A9_80_APP_ICON_AND_PE_BRANDING.md)、[A9-82 工作台](tasks/A9_82_WORKBENCH_UIUX_FUSION.md)和 [A9-83 附件与权限](tasks/A9_83_COMPOSER_ATTACHMENTS_AND_FULL_AUTO.md)。[A9-79 办公探针](tasks/A9_79_WPS_AND_INTRANET_MAIL_BATCH2.md)与 [A9-81 知识检索草稿](tasks/A9_81_KNOWLEDGE_MANAGEMENT_RAG.md)记录后续研究与设计。

## 开发与治理阅读顺序

1. [../AGENTS.md](../AGENTS.md)：最高项目约束与实现授权规则。
2. [WIN7_CONSTRAINTS.md](WIN7_CONSTRAINTS.md)：Win7 平台红线、Runtime Profile 与依赖登记。
3. [STATUS.md](STATUS.md)：当前 Git 基线、工作项结论与阻断项；逐条历史见 [STATUS_LOG.md](STATUS_LOG.md)。
4. 日常构建、定向测试和开发运行：[scripts/README](../scripts/README.md)。
5. [PROJECT_CHARTER.md](PROJECT_CHARTER.md)、[ARCHITECTURE.md](ARCHITECTURE.md)、[ROADMAP.md](ROADMAP.md)：目标、架构和阶段顺序。
6. [tasks/README.md](tasks/README.md)：任务书索引与任务生命周期。
7. [reports/README.md](reports/README.md)：带日期的审计和验证证据。

## 文档职责

| 内容 | 唯一维护位置 |
|---|---|
| 平台约束 | `AGENTS.md`、`WIN7_CONSTRAINTS.md` |
| 架构决策 | `DECISIONS.md`（索引：`DECISIONS_INDEX.md`） |
| 当前状态 | `STATUS.md`（`status/*.json` 仅为其绑定阶段的证据） |
| 状态时间线（历史流水） | `STATUS_LOG.md` |
| 实现授权与验收合同 | `tasks/*.md` |
| 增量构建、实机验收与发版工作规范 | [acceptance/ACCEPTANCE_AND_RELEASE_WORKFLOW.md](acceptance/ACCEPTANCE_AND_RELEASE_WORKFLOW.md) |
| 当前风险 | `ROBUSTNESS_AUDIT.md` |
| 待裁决事项 | `PENDING_CONFIRMATIONS.md` |
| 面向负责人的输出规范 | [OUTPUT_STYLE.md](OUTPUT_STYLE.md) |
| 状态词与流程名词 | [GLOSSARY.md](GLOSSARY.md) |
| 方案与交接（非授权） | `plans/`（索引：`plans/README.md`） |
| 历史证据 | `reports/YYYY-MM/` |
| 本机证据位置、本机外归档与取回 | `acceptance/EVIDENCE_ARCHIVE_RETRIEVAL.md` |
| 历史 PRD | `prds/archive/` |

历史报告是时间点快照，不覆盖当前状态；当前状态必须绑定明确的 Git commit 和执行环境。

## 当前入口与历史记录

| 类别 | 位置 | 用途 |
|---|---|---|
| 当前入口 | `../AGENTS.md`、`STATUS.md`、`WIN7_CONSTRAINTS.md`、`ARCHITECTURE.md`、`SECURITY.md`、`DECISIONS_INDEX.md`、`tasks/README.md` 当前工作分区 | 了解项目现状、约束与决策时先读这些 |
| 历史记录 | `plans/`、`reports/`、`status/`、`prds/archive/`、`STATUS_LOG.md`、`tasks/` 已关闭与历史分区 | 时间点快照与过程材料；被决策记录、检查脚本和打包合同引用，保留在原路径 |

2026-11-03 起，仓库当前树移出了 Python 原型、旧 Spike 离线输入和两份原生工件校验文件；取回方式见[根 README](../README.md#已移出的历史文件)。

[A8 工作台历史演示](WIN7_CODING_AGENT_USER_GUIDE.html)保留 v0.2.0 的模拟交互。当前试用步骤见[快速开始](../README.md#下载与运行)。

WIN7-28 修复证据的用途、目录位置与检索方式见[本机历史修复证据索引](acceptance/EVIDENCE_ARCHIVE_RETRIEVAL.md#本机历史修复证据索引)。

## 本地治理入口（ADR-0192）

实施资格见 [任务索引](tasks/README.md)的当前工作分区。规则同步和检查结果见[统一执行记录](plans/GOVERNANCE_OPTIMIZATION_EXECUTION_RECORD.md)。
