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
3. 负责人于 2026-11-28 确认按目标机已具备 KB2533623 或等效加载器 API，以及 Universal CRT（KB2999226 或等效组件）的假设推进。应用供应便携 Python 与锁定 wheel。用户以普通权限离线解压运行，产品包不携带系统补丁，不安装更新或修改目标系统配置。目标机器实际组件状态仍待在授权窗口核验。
4. PDF 工件优先评估 PDFium，备用独立 Poppler 进程。候选精确依赖、许可、哈希、PE/API/CRT 和运行闭包通过 C15/C16 后接入。先决条件不明时停止相应依赖动作。
5. 排除 WPS 转换探测、IMAP 和 HTML/MHTML 解析产品接入、扫描 PDF/OCR、公式重算、宏及自动模型路由。

## 证据和停止条件

先构建依赖，再跑 Core、Workspace、Runner、State、Shell 的受影响定向测试和 Electron 22 / Node 16 的真实消费者。新增临时夹具在系统临时目录内创建，使用清理钩子。完成文档和 Git 差异检查。

路径身份、权限、完整性、持久化与进程清理任一失配时，停止依赖动作。基于开发机结果记录实际通过项。Win7 SP1 x64 的实际兼容性、内网模型生成、性能预算 [#1～#12](../PERFORMANCE_BUDGET.md) 和正式门均为 `NOT_PERFORMED`。

便携执行回归检查包内固定路径、锁定 SHA-256 与参数模板三者同时匹配。反例覆盖路径偏转、替换映像、冒用显式 Shell、旧协议、后台请求和取消前状态。无有效准入 helper 的启动不能派发便携进程。旧 Shell 请求作为健康对照。

## 开发机接续点

这些结果绑定本任务分支、基线 `f2ee0f7a…` 和同次提交中的源码。ADR-0369～ADR-0374 的编号已与 `origin/main`、`release/a9-alpha11`、`dev/a9-turn-steering` 的本地对象核对。

| 模块 | 开发机直接结果 | 待完成 |
|---|---|---|
| 1. 短命执行 | [输入锁](../../release/win7-product-v3/a9-78-office-input-lock.json) 与[离线预装配](../../scripts/release/stage-a9-78-office-inputs.py) 验证 258 份文件及许可证来源，拒绝单字节破坏。新 D-013 源码、Runner 和工作区宿主接入固定 Python / BusyBox 前台协议。回归覆盖脚本审批、只读拒绝、旧协议、哈希与 argv 反例。 | 新 helper 的 D-017 构建返回、PE/API/静态 CRT 核验、新锁及产品启动装配为 `NOT_PERFORMED`。已有包不启用便携执行。 |
| 2. 扫描与模型 | 已接入查找、筛选、排序、汇总与 Top-N。目录句柄与路径身份在等待前后复验。工具场景绑定手动发送的 Turn。展开单个下一步骤工具也受原权限约束。同一 Base URL 下配置多个 ID 后，可经撰写区切换全应用模型。已验证切换保留上下文和重启选项。 | 不同 Base URL 使用原模型设置入口。队列和跨重启恢复使用原工具目录。真实内网模型验证为 `NOT_PERFORMED`。 |
| 3. 资料 | DOCX、XLSX、EML 与明确编码的纯文本已接入统一片段和 FTS5。XLS 已接入同一资料服务的提取及索引刷新入口，使用锁定 xlrd。开发机实际 XLS 提取返回来源哈希、表行和不可信标记。 | Windows XLS 提取和索引待便携运行时装包。PDFium 仅完成源码与许可证哈希预审；静态 x64 CLI、PDF 页及表格提取、扫描件拒识为 `NOT_PERFORMED`。 |
| 4. 对账与审阅 | DOCX / 纯文本差异、内置审阅 Skill 与[离线审查报告模板](../plans/templates/A9_DOCUMENT_REVIEW_REPORT.html) 已接入。开发机实际进程通过 XLS/XLSX Decimal 对账、Dry-run、审批绑定、独占发布和保存点撤销。 | 对账产品包等待新 helper 与便携闭包装配。PDF 差异等待 PDF 提取工件。 |

### 开发机验证记录

- Node 20.17.0 / ABI 115。先跑 `npm run verify:quick`，7 模块完成构建和静态检查。Workspace 46、Core 20、State 72、Runner 53、Shell 173 项定向回归通过。
- [Electron 22 定向消费者](../../src/shell/tests/product/a9-78-electron-consumer.cjs) 通过。真实 Electron 22.3.27 / Node 16.17.1 / ABI 110 加载 Renderer、Preload、产品 IPC 和 D-014 SQLite 3.43.1。经撰写区切换本机 SSE 模拟模型，办公场景发送 11 个工具定义，检索结果有文件身份及不可信资料边界。该测试使用开发机窗口和回环模型服务。
- 运行方式为 `node src/shell/tests/product/a9-78-electron-consumer.cjs <Electron 二进制> <ABI 110 SQLite 根>`。Node 启动器在 Electron 退出后清理临时根，避免 Chromium 退出时重建缓存。正常运行和缺失 SQLite 运行时的反例均验证零新增残留。
- 旧 A9-06 驱动首次继承 `ELECTRON_RUN_AS_NODE=1` 导致 GUI 启动失败。去掉该变量后开窗，旧驱动的未绑定 IPC 请求被当前 Schema 9 拒绝。广口径旧驱动总结果为 `FAIL`，保留上述定向消费者的独立结论。
- Python 3.9.6 开发机使用离线装配出来的同锁 wheel，3 项通过。覆盖 BIFF2、XLSX 单元格价款原始字面值、来源标识、精确总和、小数位拒绝、预览漂移拒绝及公式文字安全。Windows CPython 3.8.10 启动为 `NOT_PERFORMED`。
- 文档检查、Git 差异检查及新增文本的 UTF-8 无 BOM / LF 检查通过。使用系统临时目录的运行夹具已清理。本次未继承历史 Win7 能力或性能结论。

### 补丁假设确认后的本地接续（起点 `8959f650…`）

- ADR-0375 使用原跨分支检查器对 `origin/main`、`release/a9-alpha11`、`dev/a9-turn-steering` 的本地对象复核，无同号异题。当前分支缺该检查器及回归指南，按主检出目录中的原文件只读执行和核对。
- macOS 原生逻辑测试及 Windows x64 MinGW 交叉编译通过。交叉工件仍导入 UCRT，未按 D-017 的 MSVC v142 `/MT` 产生返回工件，不能锁定为产品 helper。目标机 Job Object 实际启动、取消和整树清理为 `NOT_PERFORMED`。
- [Excel 消费者](../../src/shell/tests/product/a9-78-excel-consumer.cjs) 在 Electron 22.3.27 / Node 16.17.1 使用 macOS Python 3.9.6、三个哈希锁定 wheel 与 ABI 110 SQLite 3.43.1 通过。XLS 的全文索引命中、缓存复用和内容漂移刷新通过。混合 XLS/XLSX 的三方差额准确，另一 Turn 的批准失败，来源改变时拒绝生成，输出人工修改时保留，恢复相同字节后重开撤销成功。七个办公作业目录均已回收。首次测试中 xlrd 的旧 BIFF 警告混入结构化诊断，已隔离库日志。首次索引夹具因数据库名不符合生产格式被拒绝，已用生产命名复验。
- 同一开发机完成定向回归。Core 329 项、Workspace 73 项、Runner 54 项、State 67 项、Shell 104 项通过。Python 引擎 3 项通过。Electron 撰写区、模型切换和资料检索消费者通过。文档检查及 Git 差异检查通过。
- 下一装包输入为按新源码 SHA 构建并记录的 D-017 helper，以及在 `resources/native/office` 按现锁装配的 Python、BusyBox 及许可证闭包。新锁须覆盖 helper、办公 manifest 与内置 Python 脚本。加载器消费审核通过的新输入后再启用，原 A9-31 构建套件不能重绑此源码。PDFium 静态工件是独立准入项。

### D-017 构建准备（2026-11-28）

- Codex Sol 6.2 Max 生成离线构建套件 `a9-78-office-r1`。套件绑定源码 `0ef6d316f4a7481a7ab9dc7814c77f878c626d85`，两次本地导出 ZIP 一致。ZIP SHA-256 为 `8299d53b292af134c68106759162c001139941732647d696d36022dd271c68a5`。已派 AGY Gemini 4 Neon High 独立复核这份输入。
- 六份办公离线输入已在开发机按锁核验并验证可装配，生成的 258 个装配文件用于本地检查。负责人指定 Win10 构建地址 `192.168.1.15`。该地址尚无匹配的本机 SSH 信任记录，Windows 构建身份、工具链预检及实际构建为 `NOT_PERFORMED`。
- AGY Gemini 4 Neon High 对 r1 的独立结论为 `BLOCKED`，绑定上述 ZIP 及源码。返回核验器在开发机放过 13 类证据错配。拒绝用例缺少区分性和 Python 覆盖。构建夹具未规范化可能以 8.3 形式提供的 `%TEMP%`。Codex Sol 6.2 Max 按原边界修复，后继套件需重新绑定源码、回放同一反例并交独立复核。r1 ZIP 和原验证器保留为前版证据。
- r2 绑定原生源码 `628c61c9decbd674b23015a58ded50da1a767ea8`，ZIP SHA-256 为 `d718d84b018721643e71ee55ad9c108df3b1daa021c2f3438c59f2ca8c52c8df`。Mac 已复算 ZIP、锁与清单。两版核验器都接受同一健康合成双返回，r1 放过的 74 个错配由 r2 全部拒绝，另有 7 项 r2 专属反例通过。开发机定向验证 178 项通过，2 项 Windows PowerShell 5.1 相关用例为 `NOT_PERFORMED`。r2 已交 AGY Gemini 4 Neon High 独立复核。Win10 实编、实际 8.3 `%TEMP%`、Win7 验证为 `NOT_PERFORMED`。
