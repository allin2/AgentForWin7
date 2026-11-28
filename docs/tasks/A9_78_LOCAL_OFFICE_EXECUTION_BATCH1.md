# A9-78 — 纯内网办公与执行优化第 1 批

```text
Status: APPROVED_FOR_IMPLEMENTATION
Task Type: PRODUCT_EXPERIENCE
Target Branch: dev/a9-78-local-office-power
Source Baseline: f2ee0f7a08517495d687d42442e359592bfdbeac
Phase-Gate: A9_78_IMPLEMENTATION_AUTHORIZED
Win7-Validation: NOT_PERFORMED
```

负责人于 2026-11-28 批准[两批方案](../plans/A9_OFFICE_AND_WIN7_EXECUTION_OPTIMIZATION.md)，要求 Codex 6.2 Sol 在独立工作树开发。授权当前分支本地实现、开发机验证与本地提交。Win7 连接、正式门 A/B、推送与发布为 `NOT_PERFORMED`。

## 范围与验收

| 模块 | 用户可观察结果 | 有效反例及健康对照 |
|---|---|---|
| 1. 短命执行 | 便携 CPython 3.8.10 x64 及锁定 wheel 闭包支持 `run_python`。BusyBox-w32 ash 提供普通 POSIX 命令。执行使用已锁定 D-013 Current-User Job Object。 | Read Only 拒绝 Python，身份失配拒绝启动，脚本含中文空格可运行，取消证明整树回收。 |
| 2. 扫描与模型 | 文件扫描支持 glob、扩展名、体积及修改时间区间、排序 Top-N 与分组统计。撰写区手动切已配置模型。场景裁剪每轮工具，按需展开。 | 过滤前后与默认输出对照。扫描中替换目录后拒绝。Top-N 不截断统计。禁用工具无法直调。A 发起后切 B 保持所属模型。 |
| 3. 资料检索 | 统一版本化结构化资料片段。按需提取已选资料并增量更新本地 SQLite FTS5。支持单字、双字及长中文检索。文字型 PDF 按页提取。 | 同路径替换与同大小修改时刷新。只读检索分离原文和工具指令。页缓存及容量有界。扫描件报 `A9_PDF_SCANNED_UNSUPPORTED`。 |
| 4. 对账与审阅 | 多表清洗、筛选汇总及精确三方对账。先 Dry-run，再批准生成新 XLSX，可撤销。文档差异标出双方位置与数值变化，提供审阅 Skills 与单文件 HTML 模板。 | 源漂移拒绝写入。拒绝覆盖原件及第三方修改。撤销失败可重试，验证重开后的实际状态。 |

## 工程边界

1. 沿用 D-013 v26 已锁定实现及 D-013 v25 Current-User 执行语义。协议、启动路径或工件需变更时，先核对现有实现和 C15/C16。保持目标绑定批准、审计、输出上限、秘密过滤、取消和清理证明。
2. 复用 D-014 SQLite 及 A9-70 办公链路。资料解析和 Excel 计算每工作区同时最多一次。文件路径逐段校验，拒绝重解析偏转。包内工具缺件或身份不明时拒绝启动。
3. 便携 Python 的上游 Win7 先决条件为 KB2533623 或包含同等 API 的后继更新。是否纳入目标机基线待负责人确认。构建与安装过程不修改目标系统配置。
4. PDF 工件优先评估 PDFium，备用独立 Poppler 进程。候选精确依赖、许可、哈希、PE/API/CRT 和运行闭包通过 C15/C16 后接入。先决条件不明时停止相应依赖动作。
5. 排除 WPS 转换探测、IMAP 和 HTML/MHTML 解析产品接入、扫描 PDF/OCR、公式重算、宏及自动模型路由。

## 证据和停止条件

先构建依赖，再跑 Core、Workspace、Runner、State、Shell 的受影响定向测试和 Electron 22 / Node 16 的真实消费者。新增临时夹具在系统临时目录内创建，使用清理钩子。完成文档和 Git 差异检查。

路径身份、权限、完整性、持久化与进程清理任一失配时，停止依赖动作。基于开发机结果记录实际通过项。Win7 SP1 x64 的实际兼容性、内网模型生成、性能预算 [#1～#12](../PERFORMANCE_BUDGET.md) 和正式门均为 `NOT_PERFORMED`。

## 开发机接续点

这些结果绑定本任务分支、基线 `f2ee0f7a…` 和同次提交中的源码。ADR-0369～ADR-0374 的编号已与 `origin/main`、`release/a9-alpha11`、`dev/a9-turn-steering` 的本地对象核对。

| 模块 | 开发机直接结果 | 待完成 |
|---|---|---|
| 1. 短命执行 | [输入锁](../../release/win7-product-v3/a9-78-office-input-lock.json) 钉住 CPython、三个 wheel、BusyBox x64 与同版本源包。[离线预装配](../../scripts/release/stage-a9-78-office-inputs.py) 验证 258 份文件及许可证来源。单字节破坏在输出目录创建前被拒绝。PS 2.0 / 5.1 工具事实已补齐避坑提示。 | Win7 已装 KB2533623 或等效更新的支持基线待确认。CPython 的 Universal CRT 前置待确认。锁定的 D-013 v26 只接受系统 CMD、PowerShell 和用户显式 Bash。包内固定身份的执行协议与新工件尚未验证。因此 `run_python`、BusyBox 默认值及正式产品装配保持待实施。 |
| 2. 扫描与模型 | 已接入查找、筛选、排序、汇总与 Top-N。目录句柄与路径身份在等待前后复验。工具场景绑定手动发送的 Turn。展开单个下一步骤工具也受原权限约束。同一 Base URL 下配置多个 ID 后，可经撰写区切换全应用模型。已验证切换保留上下文和重启选项。 | 不同 Base URL 使用原模型设置入口。队列和跨重启恢复使用原工具目录。真实内网模型验证为 `NOT_PERFORMED`。 |
| 3. 资料 | DOCX、XLSX、EML 与明确编码的纯文本已接入统一片段、带来源引用的 FTS5 搜索。仅索引请求中选择的资料。验证中文单字、双字、多字与同大小同修改时间更新。命中受原文件、解析、缓存和 SQLite 容量限制。 | XLS 资料适配与 Python Runner 绑定待实施。PDFium 仅完成源码与许可证哈希预审。静态 x64 CLI 工件、页及表格提取、扫描件拒识为 `NOT_PERFORMED`。 |
| 4. 对账与审阅 | DOCX / 纯文本差异与内置审阅 Skill 已接入。[离线审查报告模板](../plans/templates/A9_DOCUMENT_REVIEW_REPORT.html) 可独立填写。Python 对账引擎在开发机使用锁定 wheel 验证 XLS / XLSX、多表精确汇总、Dry-run 摘要和输出复读。 | Excel 产品工具、精确目标批准、副本发布及 Checkpoint 撤销待便携 Runner 接入。PDF 差异等待 PDF 提取工件。 |

### 开发机验证记录

- Node 20.17.0 / ABI 115。先跑 `npm run verify:quick`，7 模块完成构建和静态检查。Workspace 46、Core 20、State 72、Runner 53、Shell 173 项定向回归通过。
- [Electron 22 定向消费者](../../src/shell/tests/product/a9-78-electron-consumer.cjs) 通过。真实 Electron 22.3.27 / Node 16.17.1 / ABI 110 加载 Renderer、Preload、产品 IPC 和 D-014 SQLite 3.43.1。经撰写区切换本机 SSE 模拟模型，办公场景发送 11 个工具定义，检索结果有文件身份及不可信资料边界。该测试使用开发机窗口和回环模型服务。
- 运行方式为 `node src/shell/tests/product/a9-78-electron-consumer.cjs <Electron 二进制> <ABI 110 SQLite 根>`。Node 启动器在 Electron 退出后清理临时根，避免 Chromium 退出时重建缓存。正常运行和缺失 SQLite 运行时的反例均验证零新增残留。
- 旧 A9-06 驱动首次继承 `ELECTRON_RUN_AS_NODE=1` 导致 GUI 启动失败。去掉该变量后开窗，旧驱动的未绑定 IPC 请求被当前 Schema 9 拒绝。广口径旧驱动总结果为 `FAIL`，保留上述定向消费者的独立结论。
- Python 3.9.6 开发机使用离线装配出来的同锁 wheel，3 项通过。覆盖 BIFF2、XLSX 单元格价款原始字面值、来源标识、精确总和、小数位拒绝、预览漂移拒绝及公式文字安全。Windows CPython 3.8.10 启动为 `NOT_PERFORMED`。
- 文档检查、Git 差异检查及新增文本的 UTF-8 无 BOM / LF 检查通过。使用系统临时目录的运行夹具已清理。本次未继承历史 Win7 能力或性能结论。
