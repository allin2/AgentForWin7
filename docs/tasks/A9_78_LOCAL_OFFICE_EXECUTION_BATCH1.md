# A9-78 — 纯内网办公与执行优化第 1 批

```text
Status: APPROVED_FOR_IMPLEMENTATION
Task Type: PRODUCT_EXPERIENCE
Target Branch: dev/a9-78-local-office-power
Source Baseline: f2ee0f7a08517495d687d42442e359592bfdbeac
Phase-Gate: A9_78_IMPLEMENTATION_AUTHORIZED
Win7-Validation: NOT_PERFORMED
```

负责人于 2026-11-28 批准[两批方案](../plans/A9_OFFICE_AND_WIN7_EXECUTION_OPTIMIZATION.md)，要求 Codex 6.2 Sol 在独立工作树开发。初始授权覆盖本地实现、开发机验证与本地提交。后续获准的 Win7 开发验证记录见本文末节。正式门 A/B、推送与发布为 `NOT_PERFORMED`。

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

路径身份、权限、完整性、持久化与进程清理任一失配时，停止依赖动作。各阶段按实际环境记录通过项。Win7 SP1 x64 正式兼容性验收、内网模型生成、性能预算 [#1～#12](../PERFORMANCE_BUDGET.md) 和正式门均为 `NOT_PERFORMED`。

便携执行回归检查包内固定路径、锁定 SHA-256 与参数模板三者同时匹配。反例覆盖路径偏转、替换映像、冒用显式 Shell、旧协议、后台请求和取消前状态。无有效准入 helper 的启动不能派发便携进程。旧 Shell 请求作为健康对照。

## 开发机接续点（装配前）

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
- Win10 只读预检已用旧地址的可信 ECDSA 主机密钥确认新地址是 `WIN-2JQ66JE4HTQ`。`a9builder` 公钥 SSH 登录成功，运行于 Session 0，系统为 Win10 x64 19045，PowerShell 5.1。已找到 MSVC 14.29.30133 的 x64 `cl.exe`、SDK 10.0.19041.0 x64 `mt.exe` 与版本资源为 3.8.10 的 `C:\Python38\python.exe`。桌面会话查询未找到可用的 `a9builder` 会话。工具链实跑和普通桌面构建身份仍为 `NOT_PERFORMED`。
- AGY Gemini 4 Neon High 对 r2 的开发机独立结论为 `PASS`。源码 `628c61c9…`、模板 `b5e4b0f8…`、ZIP `d718d84b…` 和锁及清单与委派输入一致。r1 的五项发现全部关闭，另测 13 条证据错配全部拒绝。复核只放行 Win10 构建准备。
- Win10 复核后的只读准备确认 `C:\Python38\python.exe` 实际返回 `cpython 3.8.10 8 win-amd64`。`C:\Users\a9builder.WIN-2JQ66JE4HTQ\AppData\Local\A9-78-D013-r2` 尚未存在，祖先无重解析点，NTFS 可用约 26.6 GiB。`query user a9builder` 未返回该用户的桌面行。现有 SSH 用于传输和取证，普通桌面实际令牌仍需核验。
- 待负责人批准的 Win10 范围为上述新目录内上传已复核 r2 ZIP、六份离线输入，分别在 `build-a` 和 `build-b` 按 [套件入口](../../native/helper/build-win10-kit-a9-78-office/README_BUILD.md) 运行独立构建并回传 ZIP 与 sidecar。使用 `a9builder` 的非提升普通桌面。构建夹具用套件在该用户临时目录创建的独立目录，按现有入口自动回收。身份、摘要或首轮构建失败时停止相关下游并保留首次诊断。远端写入、Win10 实编、产品装配、Win7 与门 A/B 均为 `NOT_PERFORMED`。
- 负责人随后授权先确认连通，再推进 Win10 构建，并对实际失败执行本地修复、独立复核和有界重试。严校主机密钥后经 `a9builder` SFTP 写入已登记的新目录。Win10 对 r2 ZIP 和六份离线输入复算 SHA-256 一致。`build-a` 已在 Windows PowerShell 5.1 通过 `TestInputOnly` 和 `TestSmokeRequestOnly`。单次普通桌面启动入口已上传，远端语法与哈希已核验。未查到 `a9builder` 桌面会话，`TestBuildIdentityOnly` 和两次实编仍为 `NOT_PERFORMED`。
- Win10 首次 `runas` 于 `2026-11-29T00:03:27Z` 进入 `build-a` 身份预检。进程为 `a9builder`、Session 1、Medium、非提升，`IsProcessInJob` 返回 `true`。身份预检 `FAIL`，两次实编为 `NOT_PERFORMED`。已回收原始状态与身份日志至 `outputs/a9-78/win10-r2-entry-failure-20261129T000327Z/`。当前 `quser a9builder` 未返回该用户的登录会话。
- 复用同一冻结套件和离线输入，在 Win10 私有构建根下准备 `retry-01`。新入口 `Start-A9-78-r2-retry-01.ps1` 以独立目录解压两份套件并写入各自日志。Win10 PowerShell 5.1 解析错误为零，回读 SHA-256 为 `b9b9f3ba095b41630031762512d9330bea5ffba47bfb1ea1aca981719c9c6550`。待从 `a9builder` 直接登录的桌面启动并通过原身份预检后继续。`retry-01` 实编、Win7 实机及门 A/B 为 `NOT_PERFORMED`。
- Win10 `retry-01` 于 `2026-11-29T00:19:31Z` 进入 `build-a` 身份预检。身份日志与首轮逐字节相同。`a9builder`、Session 1、Medium、非提升，`in_host_job=true`。身份预检 `FAIL`，两次实编为 `NOT_PERFORMED`。原始日志已回收至 `outputs/a9-78/win10-r2-retry-01-entry-failure-20261129T001931Z/`。暂停从现有 Administrator 桌面继续重试，待确认符合原预检的启动入口。
- Win10 已确认 `a9builder` 直接登录 `console` Session 2，Explorer PID 33356 的 `IsProcessInJob` 返回 `false`。原套件、离线输入和 `retry-01` 证据保留。独立运行目录 `retry-02` 已上传启动脚本，Win10 PowerShell 5.1 解析错误为零，回读 SHA-256 为 `5adc5cb88cb2ba20fe5947b3520449d6aa2a4efb5ad393797839752d7aaeae8c`。从 `a9builder` 桌面启动后须通过原身份检查。`retry-02` 双构建、Win7 实机及门 A/B 为 `NOT_PERFORMED`。
- Win10 `retry-02` 于 `2026-11-29T02:20:14Z` 启动。`build-a` 的真实身份、输入和请求预检均 `PASS`，进程实际为 Session 2、Medium、非提升、Host Job 外。首轮实编生成 `logic_tests.exe` 后停止。外层 PowerShell 5.1 把 MSVC 写入 stderr 的版本信息提升为 `NativeCommandError`，当次子进程最终退出码 `UNKNOWN`。原始日志和 Win10 复现证据保存在 `outputs/a9-78/win10-r2-retry-02-build-failure-20261129T022014Z/`。两次独立构建没有完成。
- `retry-03` 仅执行启动函数探针，复现了 `Start-Process -PassThru` 在该 PowerShell 5.1 环境的退出码读回为空，未进入构建。`retry-04` 改用 `System.Diagnostics.Process` 并行保存 stdout 和 stderr，以实际退出码判定。真实 Win10 PS5.1 探针验证带空格参数、stderr 与退出码 0 的健康用例，以及保留 stderr 并拒绝退出码 17 的反例，测试临时目录已清理。冻结 r2 ZIP 摘要保持 `d718d84b…`。
- 负责人要求在 `a9builder` 当前登录会话自动推进。Win10 `retry-04` 的启动器和一次性派发器已上传，语法与回读摘要已核验。派发器绑定普通用户 SID、登录会话、固定启动脚本与摘要，通过按需交互任务让 Explorer 启动构建。新任务须回读通过后运行，无触发器和凭据存储，并在引导程序结束后禁用。AGY 独立复核已派发。`retry-04` 自动派发、双构建回包、Win7 和门 A/B 为 `NOT_PERFORMED`。
- 从 `retry-02` 保留目录单独运行 MSVC 生成的 `logic_tests.exe`。Win10 SSH Session 0 返回退出码 0、`logic_tests: ALL PASS`、stderr 为空。结果保存在同一证据目录的 `standalone-logic-tests-session0.json`。只用于定位首败，普通桌面的双构建仍待执行。Win10 `retry-04` 两件脚本回读摘要一致，`a9builder` 的 console Session 2 保持登录。
- AGY Gemini 4 Neon High 独立复核 `retry-04` 的启动器 `f73e79b4…`、派发器 `778df170…` 和冻结 r2 `d718d84b…`，开发机结论为 `PASS`，允许 Win10 派发。Win10 通过已登录的 `a9builder` console Session 2 自动启动，按需任务 `A9-78-D017-R2-Retry04-Desktop` 已禁用。派发退出码为 0，原始日志位于 `outputs/a9-78/win10-r2-retry-04-evidence/`。真实 `build-a` 身份、输入和请求预检均 `PASS`，随后进入实编。
- Win10 `retry-04` 于 `2026-11-29T02:34:36Z` 完成双构建。Run ID 为 `8fee46af-3676-4bf7-8a19-d4f9d3771f3d` 和 `eb36b27c-0a9e-4b1f-8da2-aa366de1b181`。两个回包与各自 sidecar 已回收并匹配远端摘要。两份 `helper.exe` 的 SHA-256 均为 `8d9bdec9d0a5e641acfc4799c833f930cfbc05135958089ffad5c42e694199e2`。回读确认派发任务已禁用、实例数为 0、最后退出码为 0。
- 旧回包核验器将 `bad-argv` 负例按三个参数比对，Win10 PowerShell 5.1 实际由数组相加生成四个参数。两个原回包均记录 helper 返回准确的 `SHELL_HOST_REJECTED` 和 argv 拒绝说明。核验器改为匹配该冻结生产者的精确四参数形状，并新增回归拒绝旧合成的三参数形状。原回包回放由 `A9_78_RETURN_OFFICE_REQUEST:bad-argv` 转为 `READY_FOR_INDEPENDENT_RETURN_REVIEW`，证据保存在 `outputs/a9-78/win10-r2-retry-04-evidence/`。已派 AGY 复核真实回包和核验器修正。产品装配、Win7 和门 A/B 为 `NOT_PERFORMED`。
- AGY Gemini 4 Neon High 对 Win10 双构建回包和开发机核验器修正给出独立 `PASS`，无阻断项。绑定源码 `628c61c9decbd674b23015a58ded50da1a767ea8`、冻结 r2 ZIP `d718d84b…`、原 Build A ZIP `74b9e85a…`、原 Build B ZIP `69810f7d…` 和本地核验器 `e1be39b3…`。两份 `helper.exe` 均为 369,664 字节且逐字节一致。Office 冒烟、Job 整树取消及兼容性回归的原始证据通过核对。开发机定向回归为 179 项通过、2 项跳过，历史 r1 健康合成回放也通过。Win10 构建与回包阶段收口，产品输入登记与装配、Win7 实机和正式门 A/B 为 `NOT_PERFORMED`。

### 开发包装配

- 开发机在干净源码 `547dc7d14864a30575f49b537eddbb509c12fdae` 上用 `npm run package:win7` 装配 `Win7CodingAgent-0.3.0-a9.78.dev.1-win7-x64.zip`。ZIP SHA-256 为 `d8b31e369c61b38c55b3edcd93e1211b20d6d0927ec98013bfcda0121c814091`，清单 SHA-256 为 `066a8342090e0cdb7e8aab61bc6f6ef99ddd662595c4c5fa2d57ae8c0deb97b7`。开发包完整性为 `PASS`，包和证据位于 `outputs/a9-78/developer-package-547dc7d1/`。
- [开发包输入锁](../../release/win7-product-v3/a9-78-dev-input-lock.json) 绑定 Win10 已复核回包 A 的原字节、双构建证据、办公清单和内置 Excel 脚本。复用按 SHA-256 校验的 Electron 22.3.27 和 D-014 SQLite 3.43.1。ZIP 内含 258 个办公文件，以及 Python、三个锁定 wheel、BusyBox 许可证和对应源码。冻结 r2 套件复验仍为 `KIT_BYTES_VERIFIED`。
- 对 ZIP 与 sidecar 独立复算，核验 4,836 个 payload 文件。从这份 ZIP 在系统临时目录另行解包。真实 Electron 22.3.27 / Node 16.17.1 / ABI 110 读取包内启动描述符、Office 模块和工作区实现，使用包内 wheel 与对账脚本、macOS Python 及 ABI 110 SQLite 完成 XLS 检索及刷新、混合格式精确对账、审批和保存点撤销。7 个办公作业目录与解包夹具已清理。归档身份错配、Electron 文件摘要错配、重复清单记录与 `python38._pth` 篡改均被拒绝。Shell 启动/兼容回归 63 项通过。
- 首轮发布回归报 8 项历史夹具不匹配。Alpha.4～Alpha.10 用例把 A9-78 当前 helper 源码与旧锁比较，改用源码 `7e45ee5c…` 和历史注册表后 17 项通过。WIN7-37 闭包用例在当前产品源码中查找历史模型预览表达式，改用任务书记录的 `dd6cb1a…` 后定向通过。两处修正各自使用系统临时目录和真实核验或构建入口。首败和定向复验记录与开发 ZIP 同目录。
- 在 `b403d63e…` 上复跑 `npm run verify:release` 为 `PASS`，418 项通过，16 项按规则登记为 `NOT_PERFORMED`（Windows PowerShell 5.1、历史归档及历史候选）。完整日志为 `verify-release-final.log`。文档检查、Git 差异检查与 UTF-8 无 BOM / LF 检查通过。发布夹具与记录提交沿用 `547dc7d1…` 装配的开发 ZIP。
- Win10 已确认原生 helper 双构建和冒烟。此 ZIP 的 Windows 产品启动和包内调用、Win7 SP1 x64 实机及性能项 [#1～#12](../PERFORMANCE_BUDGET.md)、门 A/B 为 `NOT_PERFORMED`。PDFium 静态工件及 PDF 路径仍待独立准入。

### Win10 整包冒烟准备

- 通过既有 SSH 主机密钥只读确认 `WIN-2JQ66JE4HTQ` 的 `a9builder` 已在 console Session 2 登录。系统临时目录和既有构建根均无重解析点。计划运行使用独立的 `product-smoke-547dc7d1-r1`，避免混入 helper 双构建历史。
- [启动脚本](../../scripts/release/validation/win10/start-a9-78-product-smoke.ps1) 校验固定 ZIP、输入及普通用户身份。被测产品走包自带的启动测试入口，表格消费者走包内 D-013 和 SQLite。Python、BusyBox、XLS 索引和 Excel 对账撤销用离线夹具执行，日志留在独立运行目录。开发机已从同一 ZIP 解包复跑表格消费者，7 个作业通过。Win10 PowerShell 5.1 解析启动脚本与派发脚本均无语法错误。

### Win10 整包冒烟结果

- 负责人授权运行一次整包验证。`product-smoke-547dc7d1-r1` 于 2026-11-29 05:46:40～05:47:02 UTC 在 Win10 x64 build 19045 的 `a9builder` 普通桌面 Session 2、Medium 完整性完成，结论为 `DEV_CHANNEL PASS`。开发 ZIP 来自 `547dc7d1…`，SHA-256 为 `d8b31e369c61b38c55b3edcd93e1211b20d6d0927ec98013bfcda0121c814091`。测试脚本绑定本地提交 `6dccf2e9…`。9 件上传输入的摘要与本地一致。首次摘要回读超出 Windows 命令行长度，改用循环回读后通过，保留首次日志。
- 产品自带启动测试在 Electron 22.3.27 / Node 16.17.1 加载真实 Renderer，诊断请求返回，运行错误为零，进程退出码为 0。启动报告中的 Main、Preload、Renderer HTML 和 Runner 入口摘要与 ZIP 原始字节相同。
- 通过包内 D-013 执行便携 Python 3.8.10 和 BusyBox，两项均确认 Job Object 进程回收。使用包内 SQLite 及锁定 wheel 验证 XLS 提取、增量索引、三方精确对账、跨 Turn 审批和来源漂移拒绝、生成副本及保存点撤销，共 7 个办公作业通过。
- 原始证据 8 件已按远端哈希回收至 `outputs/a9-78/win10-product-smoke-547dc7d1-r1/evidence/`。两阶段 stderr 均为空。复查临时解包目录已清除，Session 2 中没有这次运行的 Electron、helper、Python 或 BusyBox 进程。一次性计划任务已禁用，实例数为零。Win7 实机、正式门 A/B 和性能项 [#1～#12](../PERFORMANCE_BUDGET.md) 仍为 `NOT_PERFORMED`，PDFium 待独立准入。

### PDFium 独立提取器与 Win10 构建输入

- 基于干净提交 `fed6e781…` 核对 PDFium M108 LTS 精确上游 `752df364098bb89ec20edf7755873f8db9c5b04a`。两次 Gitiles 下载的 gzip SHA-256 不同，但 4,187 个文件的路径、内容和可执行位相同。两次独立 Git 导出 tar 字节相同，绑定已登记 Git 树、`LICENSE` 和 `DEPS`。新的 [PDFium 源码锁](../../release/win7-product-v3/a9-78-pdfium-source-lock.json) 与已验证办公包的输入锁独立。
- [提取器](../../native/pdf-text/README.md) 编译并静态链接了 PDFium，在 macOS arm64 运行。开发机通过中文与空格路径、多页中文、表格列间隔与数值检查。扫描件、仅页码的扫描件、损坏文件、超大文件、超页数及额外参数共 6 项被准确拒绝。探针使用本机 SDK 与 Clang，关闭可选 PartitionAlloc，并在临时构建树中适配旧 Chromium SDK 探测及 zlib 的经典 Mac 分支。原始失败和最终日志均保留于 `outputs/a9-78/pdfium-preflight/`。最终 libtool 报归档中两个同名目标文件，链接及真实提取通过。探针 SHA-256 为 `abc20a79493418f6e0113bf1c0a31f5759de6bab083f4b5ef322b20e020a9789`，仅记录开发机证据。
- Win10 构建输入 Kit `A9_78_PDFIUM_BUILD_INPUTS_r1.zip` 的 SHA-256 为 `cbd6948bbcaa1ed3af1c47e87c8dea16d14b37a9c32d81366f2de093932475e3`。其清单核验 25 件载荷，含固定源码、15 个上游仓库归档和 Win x64 Clang、GN、Ninja。开发机从 ZIP 解包装配离线源码和工具，替换 GN ZIP 后哈希门拒绝，临时目录已清理。

### PDFium Win10 静态构建与提取验证

- 负责人授权在 `WIN-2JQ66JE4HTQ` 的 `a9builder` 会话上传并验证冻结 Kit。Win10 build 19045 的开发级运行 `a9pdf-r7` 于 `2026-11-29T07:04:13Z` 启动，Session 2，Medium，非提升。SSH 与桌面分别承担传输和构建。远端复算 Kit SHA-256 与上段一致，并逐项核验 25 件载荷。冻结 Kit 对应源码提交 `4623b1be`、PDFium `752df364098bb89ec20edf7755873f8db9c5b04a`。
- 首轮入口记录及后续失败保留于 `outputs/a9-78/win10-pdfium-r1` 至 `win10-pdfium-r6`。依次修正 x64 令牌句柄声明、Windows 环境变量键、离线 GN 元数据与宿主 DLL 复制。CRT 预检在真实命令中区分 NASM 的依赖文件参数 `-MD` 与 C/C++ 的动态 CRT 开关。SDK 19041 缺少 `NTDDI_WIN10_FE`，Win7 声明探针又缺少上游动态探测所需的 `GetProcessMitigationPolicy` 类型。r7 改用 SDK 已定义的 `NTDDI_WIN10_VB`，保留上游动态解析及缺失回退，三处失败源文件先定向复编通过。
- r7 仅在临时构建树选择已安装的 MSVC 14.29.30133 和 SDK 10.0.19041.0，生成绑定源码归档时间的 `LASTCHANGE`，并跳过静态配置用不到的宿主运行库与调试 DLL 复制。固定 Clang 16.0.0 `2f3d7c2c…`、GN 2064 和 Ninja 1.11.1 均实跑。950 条 C/C++ 编译命令全部使用 `/MT`，Ninja 静态链接 `pdfium.lib` 与 `a9_pdf_text.exe`。本次关闭可选 PartitionAlloc，沿用无 V8、XFA、Skia 的提取配置。
- `a9_pdf_text.exe` 为 3,359,744 字节，SHA-256 `2cedac87c936c5790f53a474f13d3282ca1e6014858cff71d6a8b85faf23a3be`。Win10 `dumpbin` 和开发机对同一 EXE 的解析一致。PE32+ AMD64 控制台，OS 与子系统头版本均为 5.02。常规导入只有 `KERNEL32.dll` 和 `GDI32.dll`，延迟导入目录为空，无动态 CRT、PDFium DLL 或既有 D-017 检查列出的禁用 API 命中。
- Win10 独立 CLI 提取为 `PASS`。真实 EXE 通过中文及空格路径、多页中文、表格列与数值的健康样例，以及扫描件、仅页码扫描件、损坏文件、超大文件、超页数和额外参数六个拒绝样例。原始回收文件 53 件按远端摘要复核，存于 `outputs/a9-78/win10-pdfium-r7`。七个一次性任务已禁用，实例数均为零，复查无本轮构建或冒烟临时目录残留。
- 本轮证据覆盖 Win10 单次独立 CLI 构建、PE 导入与提取运行。第三方通知闭包、D-013 固定工件接入、产品装配与调用、Win7 SP1 x64 实机、性能项 [#1～#12](../PERFORMANCE_BUDGET.md) 和门 A/B 为 `NOT_PERFORMED`。

- 后续 Win10 `a9pdf-r8` 复用已核验 Kit 与同一普通用户 Session 2，保留七份实际 Ninja 链接响应文件。常规复编的 EXE 与 r7 逐字节一致。附加 `/verbose` 诊断重链改变了链接产物字节，原入口按此判据退出，失败保留。诊断追踪补充说明链接器读取了 `libcmt.lib`、`libcpmt.lib`、`libvcruntime.lib` 和 `libucrt.lib` 的对象。未将诊断产物用于准入。任务已禁用，实例数为零，临时目录已移除。回收并校验 51 件原始文件于 `outputs/a9-78/win10-pdfium-r8`。
- 基于 r8 常规复编响应文件和锁定源归档，生成 17 件候选第三方通知，包括嵌入字体和源文件内的许可证声明。通知清单 `notices-manifest.json` SHA-256 为 `e799bc0516dd56c675aba404a918cc04986f8181d9a08ee28704ec0bfa0d52d4`。保留精确静态 CRT 文件摘要与 PDFium EXE 绑定。产品重新装配和验证通知闭包为 `NOT_PERFORMED`。

### PDF 资料消费源码

- 更新 D-013 源码为 `1.4.3-d013-a9-78-office-pdf`，在 v3 Current User 前台协议中绑定 PDF 固定路径、r7/r8 EXE 哈希、唯一参数及 UTF-8。在现有资料服务中复用工作区文件快照、每工作区串行、取消和清理证明。按页行位置提取文字与列间隔，供现有差异和 SQLite FTS5 使用。已有开发 ZIP 的装配锁保持原样，未准入 PDF 时仍返回 `A9_DOCUMENT_PDF_UNAVAILABLE`。
- 开发机原生逻辑、Runner 和 Shell 定向回归通过。实际 macOS Electron 22.3.27 / Node 16.17.1 / ABI 110 用静态 PDFium CLI 与原生 SQLite 验证提取、数值差异、FTS 刷新、扫描件拒绝及临时目录清理。证据为 `outputs/a9-78/win10-pdfium-r8/macos-pdf-consumer.json`。该运行通过开发机适配器调用真实 CLI，Win10 新 D-013 helper 实编与 Job Object 运行、产品装配、Win7、性能预算 [#1～#12](../PERFORMANCE_BUDGET.md) 和正式门 A/B 为 `NOT_PERFORMED`。
- 新 [D-017 构建套件](../../native/helper/build-win10-kit-a9-78-office/README_PDF_BUILD.md) `A9_78_D013_OFFICE_PDF_BUILDKIT_r1.zip` 生成于 `outputs/a9-78/`。绑定源码 `287d8a3b5fb57ed6cfc08014eebb4d02f0e8752d`，ZIP SHA-256 `3e3d5fc1e4bef3a0780e1e847b774a72132a6e649acd56c4f3690ae3f410ca37`，内部清单 SHA-256 `e39907c7fdf93d66536009aeeb01261551ecaa1b3b4a9a6299ad7d19ebda2dba`。28 项成员独立重生成后逐字节一致。新版核验器通过原 r2 Win10 双回包，并接受新套件的合成健康双回包，拒绝重算归档哈希后的 PDF 输入 pin 漂移与提取页码漂移。新套件的 Windows PowerShell 5.1 实跑和 Win10 双构建为 `NOT_PERFORMED`。
- 开发机发布回归 `npm run verify:release` 为 `PASS`，418 项通过，16 项历史归档、历史候选或 Windows PowerShell 检查为 `NOT_PERFORMED`。固定历史 r2 源文件上复跑新核验器，88 项回归通过。MinGW 仅作 Windows 源码交叉编译诊断。日志与套件摘要位于 `outputs/a9-78/win10-pdfium-r8`。

### PDF helper Win10 双构建

- 负责人批准在同一台 Win10 的 `a9builder` 会话执行 PDF helper 双构建及回收。冻结套件仍绑定 `287d8a3b5fb57ed6cfc08014eebb4d02f0e8752d` 与上段 ZIP、清单摘要。Win10 校验 ZIP、办公原六项输入与原字节 PDFium，七项离线输入摘要均匹配。一次性按需任务在已有登录的 Session 2 经 Explorer 派发，实际构建为普通用户、Medium、非提升、Host Job 外。
- 两份独立构建于 `2026-11-29T08:32:18Z` 至 `08:34:09Z` 完成，run ID 分别为 `465001e8-d0b8-4b34-8333-8c1133a9a693` 与 `6e16982a-5038-4293-ab9e-281599d44fa9`。回包 ZIP SHA-256 分别为 `55193cb8f7c7539e26b5f1186baef95e8cacbf35870fbd2d96201611bdad8fa0` 与 `d634f2a73beeb68658e4edd794af6915afa25ea8d9f26814b234c0db436e3f6f`。两份 `helper.exe` 逐字节一致，371,712 字节，SHA-256 为 `de8d5f88294c9be88a01e969fcc2f1e25f66086fdf26df917fd01cc1282c5fd9`。
- Win10 两轮 PowerShell 5.1 预检、原生逻辑、PE/API/CRT、v1/v2/v3、旧 Python/BusyBox 冒烟及进程树取消均为 `PASS`。x64 helper 以静态 `/MT` 链接，仅导入 `ADVAPI32.dll` 和 `KERNEL32.dll`。两轮 PDF 冒烟均通过固定参数提取中文、多页和表格文本三项断言，并确认 Job Object 进程清理。额外参数、错误包内路径与错误声明哈希三项均返回预期拒绝，未启动提取进程。
- 22 件原始回包与启动日志按 Win10 摘要回收至 `outputs/a9-78/win10-d013-pdf-r1`，每份回包各 135 件成员。开发机严格核验器返回 `READY_FOR_INDEPENDENT_RETURN_REVIEW`，派发任务已禁用，实例为零，两次夹具目录均已清理。产品输入锁更新、装配及包内 PDF 调用、Win7 SP1 x64、性能预算 [#1～#12](../PERFORMANCE_BUDGET.md) 和正式门 A/B 为 `NOT_PERFORMED`。

- AGY Gemini 4 Neon High 对双回包和 PDFium 工件、17 件通知及清单独立复核为 `PASS`。P0、P1 均为零。P2 跟踪项为 PDFium 的绝对 PDB 路径与路径无关复编、Chromium/Skia 通知的上游锁登记及 zlib ARM 注记、Win10 上 PDF 映像与声明哈希同时替换的定向负例，以及诊断重链证据和独立提取器 manifest。按已复核原字节进入开发包，正式发版前跟踪上述事项。复核摘要 `agy-review-receipt.json` 的 SHA-256 为 `9bd787ad1839a3102ef1d1d561c3a1b5d71aed67e09439bbe28fb12faf130552`。
- 新 [PDF 开发输入锁](../../release/win7-product-v3/a9-78-pdf-dev-input-lock.json) 绑定新 helper 两份回包、PDFium、通知清单及来源锁。其独立开发身份为 `0.3.0-a9.78.dev.2`，输入锁 SHA-256 为 `ce08e47eee087b288ff9ecbe2e896a918af5ffe4f612da97b8af6470f8fc65af`。包内路径 `resources/native/office/pdf` 固定，装配及 ZIP 核验覆盖 17 件通知。旧开发包继续使用原输入锁。

### PDF 开发包 dev.2 装配与验证

- 开发机从干净提交 `5677fd22303b6cdf8b4a85061f249f72fd90dac9` 装配开发 ZIP，开发包完整性为 `PASS`。产物和记录在 `outputs/a9-78/developer-package-pdf-5677fd22/`。ZIP 为 `Win7CodingAgent-0.3.0-a9.78.dev.2-win7-x64.zip`，SHA-256 为 `33a2ff6b7356cad72eda27e4bee883bf8ccff6163fdbf7ef10a22900a611840a`。包清单 SHA-256 为 `1d451efd1f40860955e7dd64b57b8b137a847a44189e9dee85d5a5a50fc6f67f`。
- `developer-pdf-zip-verification.json` 记录 4,857 个清单文件、ZIP 摘要、PDFium SBOM 条目及 17 件通知校验。通知缺失与大小写变体附加项均被包闭包校验拒绝。
- `developer-pdf-consumer.json` 记录开发机从该 ZIP 加载包内 Runtime、Runner 和办公服务。Electron 22.3.27 / Node 16.17.1 使用真实 macOS PDFium 和 ABI 110 SQLite，通过多页提取、数值差异、全文检索与缓存命中、扫描件拒绝和临时目录清理。Win10 helper 传输由开发机适配器代行。Win10 dev.2 整包运行、Win7 SP1 x64 实机、性能预算 [#1～#12](../PERFORMANCE_BUDGET.md) 和正式门 A/B 均为 `NOT_PERFORMED`。
- 开发机 Shell 定向回归通过 68 项。发布回归 `npm run verify:release` 为 `PASS`，418 项通过，零失败。16 项历史归档、历史候选或 Windows PowerShell 检查为 `NOT_PERFORMED`。发布回归从装配代码提交 `d97103ad…` 启动。后续装配提交增加开发输入锁和任务记录。发布回归日志位于 `outputs/a9-78/win10-d013-pdf-r1/pdf-package-verify-release.log`。

### PDF 开发包 dev.2 Win10 整包冒烟

- `win10-product-smoke-pdf-5677fd22-r1` 为 `DEV_CHANNEL PASS`。2026-11-29 08:53:15～08:53:35 UTC，Win10 x64 build 19045 的 `a9builder` 在已登录的 Session 2 以普通 Medium 权限运行。同一份 dev.2 ZIP 的 SHA-256 为 `33a2ff6b7356cad72eda27e4bee883bf8ccff6163fdbf7ef10a22900a611840a`。上传的 12 件输入逐项核验，测试输入清单 SHA-256 为 `6be78ea8a2aa8bd78c9fff7087f3d022cb122d6ef8957c7f535120949db0f967`。
- 产品启动入口在 Electron 22.3.27 / Node 16.17.1 加载实际 Renderer、返回诊断请求并正常退出。启动报告的 9 项文件摘要与 ZIP 原字节一致。
- 同一包的 Electron Node 模式用包内办公服务、真实 D-013 和 PDFium 完成 5 次 PDF 调用。通过中文与空格路径、多页文字和表格列提取、数值差异、SQLite FTS5 检索与缓存命中。扫描件返回 `A9_PDF_SCANNED_UNSUPPORTED`。每次调用均确认 Job Object 回收和临时文件清理，PDF 正文未写入 Runner 日志。
- 同一包另通过 Python、BusyBox、SQLite、XLS 及精确对账和撤销的办公回归。办公消费者执行 7 个作业。三个测试阶段的 stderr 均为空。
- 10 件原始证据按 Win10 SHA-256 回收到 `outputs/a9-78/win10-product-smoke-pdf-5677fd22-r1/evidence/`。CIM 收尾查询被普通账户拒绝，保留原始错误。改用只读进程列表、系统版本和任务回读完成核验。一次性任务已禁用，实例为零。解包目录和相关进程无残留。Win7 SP1 x64 实机、性能预算 [#1～#12](../PERFORMANCE_BUDGET.md) 和正式门 A/B 为 `NOT_PERFORMED`。

### Win7 开发验证准备

- 开发机复核同一份 dev.2 ZIP 和输入锁。现有 Win7 开发通道的 ZIP 校验器接受 4,858 个归档文件，总解包字节为 311,810,044，标准解包布局最长路径为 205 字符。两个办公与 PDF 消费者、输入清单和六件夹具的摘要与 Win10 回读一致。目标机解包仍为 `NOT_PERFORMED`。
- [Win7 开发通道 r2](ENGINEERING_03_WIN7_DEV_CHANNEL.md#102-常设授权-r2-续期版签发2026-10-26-utc) 的写入窗口于 `2026-11-28T00:00:00Z` 到期。开发机使用禁用传输的本地检查确认上传入口返回 `AUTHORIZATION_EXPIRED`，传输调用为零。Win7 首次连接及远端动作等待本分支的有效单次窗口。
- 待授权范围为 `DCCS-CHAIZL-PC` 的 Win7 SP1 x64 普通 `agent` 桌面、同一份 dev.2 ZIP、`C:\A9-DEV\` 下单独运行目录。先只读核验主机键、系统、活动会话、空间和锁。远端复验 ZIP 后依次检查包内入口开窗退出、便携 Python 实际加载、D-013/PDFium 提取与扫描件拒绝、检索和办公作业，再回读进程、任务、临时文件和锁。复用 Win10 已验证的办公与 PDF 夹具，桌面派发使用 Win7 开发通道的 PowerShell 2.0 入口。身份、包哈希、系统前置或进程收尾不符时停止。
- 该窗口仅用于一次 `DEV_CHANNEL` 验证，使用独立测试目录和便携配置，外部模型请求为零。Win7 实机结果、性能预算 [#1～#12](../PERFORMANCE_BUDGET.md) 及正式门 A/B 仍为 `NOT_PERFORMED`。

### Win7 开发窗口只读预检

- 负责人于 2026-11-29 批准当前工作树的一次 30 分钟开发验证。2026-11-29 09:07～09:10 UTC 从局域网以既有主机键连接 `192.168.1.4`。Win7 `DCCS-CHAIZL-PC` 的 SP1 x64 build 7601、管理账户和普通 `agent` 活动控制台 Session 1 通过只读身份检查。管理端 PowerShell 为 5.1.14409.1018。系统目录可见 `ucrtbase.dll` 和 UCRT runtime API-set。包内 Python 实际加载仍为 `NOT_PERFORMED`。
- `C:\A9-DEV\` 占用 33,298,788,191 字节，系统盘可用 848,061,919,232 字节。开发根超过默认 20 GB 上限。闲置锁仍归属 `a976-rehearsal`，时间戳为 `2026-11-28T13:47:02.7811530Z`。通道任务为零，无解包活动标记。既有 Alpha.10 包的四个 Electron 进程正常列出。原始状态及独立会话、锁回读位于 `outputs/win7-dev/actions/`。
- 本次装配估算新增 1,076,946,543 字节，含原 ZIP、解包、隔离副本、桌面启动器及测试余量。待负责人批准本次 35 GB 限额和上述闲置锁交接。预检阶段在 Win7 仅读取状态。ZIP 上传、任务派发、实机冒烟和正式门 A/B 为 `NOT_PERFORMED`。

### Win7 dev.2 整包开发验证

- 负责人批准本次 35 GB 限额和上述闲置锁交接。运行 `c0b78688-8d49-440e-9dd0-16bafe9eafce` 使用持有者 `a978-c0b78688`，写入窗口截至 2026-11-29 09:37:00 UTC。一次性通道绑定原闲置锁的持有者和时间戳，复核活动控制台、任务和解包标记后完成交接。时间和容量仅对本次运行生效。
- Win7 收到并复核 dev.2 原 ZIP 的 129,577,002 字节及完整 SHA-256 `33a2ff6b7356cad72eda27e4bee883bf8ccff6163fdbf7ef10a22900a611840a`。开发通道解包并检查 4,858 个文件，返回目录 `C:\A9-DEV\cand\33a2ff6b7356cad7\expanded`。本次执行材料及记录在 `outputs/a9-78/win7-dev2-20261129/`。
- 首次派发在 Win7 普通用户 Session 1 验证了 Electron 22.3.27 的 Node 入口和 Medium 令牌。测试夹具在产品开窗前因物理文件检查失败，原报告保存在 `outputs/win7-dev/runs/c0b78688-office/`。开发机同版 Electron 复现普通 `fs` 将 `default_app.asar` 报告为目录，而 `original-fs` 读得普通文件及真实大小。首轮临时目录、任务和进程已清理。随后以 `original-fs` 在新运行目录重试夹具，沿用原 ZIP。
- `5bdb5846-8e2b-439d-8ae7-63df05817bb0` 的 Win7 整包运行结果为 `DEV_CHANNEL PASS`。2026-11-29 09:34:30～09:34:45 UTC，在 `DCCS-CHAIZL-PC` 的 Win7 SP1 x64 普通 `agent` Session 1、Medium 令牌下执行。运行前逐项核对隔离副本的 4,857 个清单文件。产品 Electron 22.3.27 开窗、渲染并正常退出。启动报告的 9 个文件摘要与包内清单一致，运行目录和便携数据目录与本次运行一致。
- PDF 消费者完成 5 次包内 D-013 / PDFium 调用，覆盖中文路径、多页和表格提取、数值差异、SQLite 全文检索与扫描件拒绝。办公消费者完成 7 个作业，便携 CPython、BusyBox、SQLite、XLS 及 Excel 对账撤销均为 `PASS`。办公夹具输出中的 Win10 字样是沿用的模式标签，本次系统版本和令牌以 Win7 控制器及任务身份报告为准。
- 回收 12 件原始证据，逐件核对大小及 SHA-256，位于 `outputs/win7-dev/a9-78/5bdb5846/`。收尾回读显示本轮任务、进程及测试目录均为零，锁为空闲。原 Alpha.10 的四个进程 PID 与预检一致。正式门 A/B、发布与性能预算 [#1～#12](../PERFORMANCE_BUDGET.md) 仍为 `NOT_PERFORMED`。

### ASAR 校验修复复核与复验

- AGY Gemini 4 Hydrogen xhigh 独立只读复核为 `PASS`，P0、P1、P2 均为零。复核绑定基线 `0e19bf46…`、原 ZIP `33a2ff6b…` 和修复后控制器 `33f61c03…`。控制器改用 `original-fs` 读取普通文件，保留路径、文件类型、大小及 SHA-256 校验。复核确认 Win7 重试材料嵌入了相同的控制器字节。
- 复核完成后，在开发机 Electron 22.3.27 / Node 16.17.1 上执行同一份 ZIP 的三组对照。旧控制器复现同位置断言失败，修复后控制器通过 4,857 项物理文件校验。将临时解包副本中的 `default_app.asar` 末字节翻转一位后，文件长度不变，SHA-256 校验准确拒绝。测试临时目录已清理。
- 开发机复验上一窗口 Win7 运行 `5bdb5846…` 的 12 件回收文件、控制器及 ZIP 摘要绑定和收尾状态，全部通过。两份验证报告位于 `outputs/a9-78/win7-dev2-20261129/asar-review/`。复核后的新一轮 Win7 实机运行和正式门 A/B 为 `NOT_PERFORMED`。

### 正式候选准备核对

- 开发机在 `0b4b2bca…` 用产品发布校验器复核 dev.2 原 ZIP，4,857 项清单文件通过，绑定源码 `5677fd22…` 和 ZIP `33a2ff6b…`。包清单的 `external_acceptance_eligible` 为 `false`。将输入锁的 `development_only` 改为 `false` 的内存反例返回 `A9_78_DEVELOPER_LOCK_INVALID`。正式窗口需由独立发布身份、产品输入锁和候选验收材料共同绑定。
- PDFium r7/r8 常规输出仍逐字节一致。开发机直接解析 `2cedac87…`，确认 PE 保存绝对 PDB 路径且无资源目录。附加诊断重链已留下退出码 1，未作为复编证据。正式跨路径复编须使用两个独立构建根，并对比较的同批产物运行 PE 与提取检查。若 PDFium EXE 字节产生变化，需更新 D-013 的内置 SHA-256，复编并重新锁定 helper。
- 17 件通知均与现有通知清单匹配。正式依赖来源待将 Chromium、Skia 两件许可文本纳入源码锁并复核 zlib ARM 注记。现有 Win10 PDF 冒烟有声明哈希失配的实际证据。PDF 映像和声明哈希同步变化后触发内置 pin 的证据为原生逻辑单测，Win10 产品路径定向负例为 `NOT_PERFORMED`。
- ADR-0376 保持 `Proposed`。dev.2 的 Win10 与 Win7 `DEV_CHANNEL` 证据只绑定原包。正式门 A/B、Win7 性能预算 [#1～#12](../PERFORMANCE_BUDGET.md) 及发布为 `NOT_PERFORMED`。

### 独立候选的 PDFium 构建输入

- 本轮按 A9-78 独立候选准备，以 `fa1b4dbc` 为本地基线。继续使用 Chromium 108 对应的 PDFium 源码和既有 Windows 工具链。构建输入增加 Win7 `asInvoker` 兼容清单和相对 PDB 路径。普通链接与诊断重链各有自己的 EXE 和 PDB。双构建使用两个独立的系统临时根。补充来源锁登记 Chromium 和 Skia 的许可证原件，并记录 zlib 的原始署名。最终通知闭包待按 Win10 新构建的实际链接对象复核。
- 开发机已两次生成字节一致的 `outputs/a9-78/pdfium-candidate-local-r2/kit.zip` 和 `build.py`。Kit SHA-256 为 `c3144bcf50e0811e890bc1c164437cb2b5eb4c3e6ab14f4008e8db0496e3e961`，29 件载荷的清单 SHA-256 为 `2cdc6299bdc52e27dbd22a098b399e9570a92452b4468dde21014bf3269f64bd`。构建驱动 SHA-256 为 `597c9d811c69fa203012b7a298eb3dc2adcf24c9fdc98e5ba65de67dec222da3`。离线装配通过，通知字节被修改的反例被拒绝。
- 开发机使用锁定 Chromium manifest 与 COFF 链接探针在两个临时根产出同字节的测试 EXE。验证通过嵌入资源与仅含文件名的 PDB 记录，拒绝绝对 PDB 路径。真实探针 EXE 配合合成回包通过核验器健康对照。核验器拒绝交换两件暂存工具摘要、冒烟指向别的 EXE 和上游提交不符。证据见同目录的 `local-preflight.json`、`local-coff-probe.json` 和 `local-return-contract-probe.json`。
- 下一窗口在 `WIN-2JQ66JE4HTQ` 的普通 `a9builder` 桌面串行完成同一 Kit 的两次 Win10 构建，回收并核对 EXE、PE 导入、静态 CRT、诊断链接、提取与拒绝测试、通知来源和清理。

### 独立候选的 PDFium Win10 双构建

- 负责人授权本轮 Win10 构建和取证。`a9pc1a` 与 `a9pc1b` 均绑定源码 `3ded6e718192b465194212878802c5889494a7ce` 和上述 Kit、驱动摘要。2026-11-29 10:01:14～10:03:31 UTC 和 10:03:40～10:06:00 UTC 串行执行。环境为 `WIN-2JQ66JE4HTQ` 的 Win10 x64 19045，`a9builder` Session 2，Medium，非提升，MSVC `14.29.30133` 和 SDK `10.0.19041.0`。SSH 的 CIM 预检被拒绝，改用 CPython 和 DriveInfo 回读。首次加载派发脚本遇默认执行策略拒绝。随后使用进程级 `RemoteSigned` 加载同一脚本并启动。
- 两次独立临时目录的普通链接产物均为 3,360,768 字节，逐字节一致，SHA-256 为 `c31290ce1d80108568809635c9b1005f77b09fd702ab09d4996afa032ae169d5`。两次诊断链接均生成单独的 EXE 和 PDB。两轮各通过 1 项正常提取及 6 项拒绝测试。Win10 `dumpbin` 和开发机直接解析均确认 PE32+ x64、子系统 `5.02`、仅从 `KERNEL32.dll` 与 `GDI32.dll` 导入 101 项 API、无延迟导入及动态 CRT。实际 PE 内含 Win7 `asInvoker` 兼容清单，PDB 记录为 `a9_pdf_text.exe.pdb`。每轮 950 条 C/C++ 编译命令均使用 `/MT`，诊断链接确认实际加载静态 CRT 成员。
- 两轮各 66 件原始文件均通过远端回读大小及 SHA-256 校验。任务均已禁用，运行实例、相关进程、临时构建树均已清理。开发机核验器返回 `WIN10_CANDIDATE_PDF_BUILDS_VERIFIED`。原始记录、关停回读和汇总位于 `outputs/a9-78/win10-pdfium-candidate-r1/`。
- 两次诊断链接的归档成员与符号回读均和 r8 一致，6 份依赖响应文件逐字节一致。17 件既有通知经哈希复核后作为 `INHERITED_EVIDENCE` 沿用，追加来自当前锁定 Kit 的 zlib ARM 源码署名。18 件通知清单绑定新 EXE，SHA-256 为 `466411c8bacfa8b904cb699c143062f42ff6d0ac24a999bc1a731df0b603d2b1`。
- 新 PDFium 摘要待绑定至 D-013 并重新双构建。PDF 映像与声明哈希同步替换的实际拒绝测试、产品准入、新包 Win7 实机、正式门 A/B、性能预算 [#1～#12](../PERFORMANCE_BUDGET.md) 和发布仍为 `NOT_PERFORMED`。

### 候选 PDFium 绑定与 D-013 Win10 双构建

- 按负责人要求继续相同 Win10 普通桌面构建。源码 `595576b6702fa5b5e3ff5fc41cb80498c9a61a14` 将 D-013 内置 PDF SHA-256 更新为 `c31290ce…`，版本为 `1.4.4-d013-a9-78-office-pdf`。固定程序路径、协议和权限合同沿用。新套件 `a9-78-office-pdf-r2` 的 ZIP SHA-256 为 `387bcc19faa5103f5e5c03c0917999d48e9edeaa0ac162e713f7982e4c9091b1`，内部清单 SHA-256 为 `e98bfdc43c1ee2e2f5e787e7c57ce072db9c6edaf5f9d775d6c8f4e360bcaf60`。历史 PDF r1 套件重生成逐字节一致，两份历史 Win10 回包继续通过核验。
- 新套件、两份派发脚本和七件离线工件逐项完成 Win10 字节与 SHA-256 回读。两轮均在 `WIN-2JQ66JE4HTQ` 的 Win10 x64 19045，`a9builder` Session 2，Medium、非提升、Host Job 外实际编译和冒烟。运行 `0b9efa2b-bd2e-4ce1-a99e-4eb7d3906608` 和 `3eb756fe-7a67-4a21-a136-87f8e939c374` 于 2026-11-29 10:12:23～10:14:15 UTC 串行完成，回包摘要为 `bad82157b410b2fcd6eec2912f2e2cda1d2ae4c988dd9b78294a27d6569c2f76` 与 `61ecc5a24ada00bab00dc843af1288438f471a777b679504df69f97775d925ca`。两份 `helper.exe` 均为 371,712 字节，逐字节一致，SHA-256 为 `ac59572e52a7d078e2393108b112c668c8a4a3f2057c901a7a2b47d5a6fd8c1e`。
- 两轮均实际用新 PDFium 提取文字和表格。`pdf-replaced-image` 将已锁定便携 `python.exe` 复制到副本包的固定 PDF 路径，复算实际替换文件哈希并写入请求。两轮均收到单一 `SHELL_IDENTITY_REJECTED`，原因为内置 PDF SHA-256 不符。原有声明摘要失配负例仍返回独立原因。两轮 PE、静态 CRT、旧协议、Job 整树取消与测试清理均通过。回收 22 件原始文件均匹配远端摘要，派发任务禁用，实例及相关进程为零，两份夹具目录已删除。
- 开发机原生逻辑通过。同一组新摘要断言在旧源码上准确失败。旧 r2 回归首次读取当前分支文件，触发原套件的源树漂移保护。改用系统临时目录里的 Git 固定输入夹具复验，保留生产守卫。定向回归 180 项通过，2 项开发机无法执行的 Windows PowerShell 5.1 测试跳过。新回包的合成测试验证替换哈希、路径与拒绝原因三类错配。开发机回包核验器返回 `READY_FOR_INDEPENDENT_RETURN_REVIEW`。
- 使用现有打包暂存入口在开发机临时目录复验新 PDFium 和 18 件通知的完整闭包，便携办公清单保持 `c866952f…`。证据在 `outputs/a9-78/win10-d013-pdf-r2/`。产品输入登记等待独立复核结论。新包及其 Win7 实机、正式门 A/B、性能预算 [#1～#12](../PERFORMANCE_BUDGET.md) 和发布仍为 `NOT_PERFORMED`。

### 独立复核与开发包输入登记

- AGY Gemini 4 Neon High 独立复核为 `PASS`，P0、P1、P2 均为零。复核绑定 `595576b6…`、冻结 Kit `387bcc19…`、两份实际 Win10 回包、同字节 helper `ac59572e…`、候选 PDFium `c31290ce…` 及 18 件通知清单 `466411c8…`。新旧双回包核验通过，九项真实回包语义篡改均被拒绝。保留 `outputs/a9-78/win10-d013-pdf-r2/agy-review-receipt.json`。
- 独立正式候选准备继续使用 D-017 已复核的新输入。先用 `0.3.0-a9.78.dev.3` 做开发级整包装配，覆盖新原生输入一起进入安装包后的路径、加载和闭包。新 [开发输入锁](../../release/win7-product-v3/a9-78-pdf-r2-dev-input-lock.json) 绑定双回包、PDFium、两份来源锁和 18 件通知。dev.2 保持原版本、锁和证据。dev.3 的开发验证与正式门 A/B 独立记录。

### dev.3 整包开发机验证

- `Win7CodingAgent-0.3.0-a9.78.dev.3-win7-x64.zip` 由干净提交 `530e8063c4c493c8861596c646d631d7e47590f8` 生成。ZIP SHA-256 为 `6e5c92e32a6afafae8a48018f031237bda15aafa1ea352cb07bfaf9807b1287a`，清单为 `f32c56b6dcaf476f17fcb7b92bc0d21b28cbfe31ef56141b005548ec2323c5d3`，输入锁为 `f0733825481a613d461593e5b3718a2f282fad75d0fe51dffef026adbc30e075`。开发机验证 4,859 个清单文件、随包说明、原生输入和 SBOM。原 dev.2 ZIP 仍通过原锁复验。用原锁验证 dev.3 时因身份不符被拒绝。
- 从实际 ZIP 解包，在开发机用 Electron `22.3.27`、Node `16.17.1` 和 ABI `110` 加载包内 Runtime、Runner、办公服务和工作区。PDF 提取、数字差异、检索及缓存命中、扫描件拒绝与清理通过。Excel/XLS 消费者完成 7 个作业，覆盖对账与撤销。运行使用同源 macOS PDFium、ABI 110 SQLite 和开发机 Python 加载包内 wheel。真实包内 Windows 可执行文件与模块的运行留待桌面验证。对补充来源锁做等长字节改动后，包内 Runtime 准确拒绝。Shell 打包运行时定向回归 63 项通过。
- 包和证明材料位于 `outputs/a9-78/developer-package-pdf-530e8063/`。本地开发通道 ZIP 校验器接受 4,860 个归档文件，所需办公与 PDF 夹具共 8 件已绑定摘要。同版 Electron 的 `original-fs` 读取器通过控制器的 4,859 项物理文件校验，拒绝等长修改的 `default_app.asar`。控制器与验证材料位于 `win7-dev-material/`。
- `dev2-dev3-file-delta.json` 记录两份包的完整文件摘要差异。两包有 4,845 个文件摘要相同，包括 Electron、SQLite、便携 Python 与 BusyBox。新一轮实机仍需直接执行新版 helper、PDFium 和包内入口。
- 开发机 `npm run verify:release` 为 `PASS`，418 项通过、0 项失败。16 项历史归档、历史候选或 Windows PowerShell 5.1 检查记录为 `NOT_PERFORMED`。原始日志为 `outputs/a9-78/dev3-verify-release.log`，文档与 Git 差异检查通过。

### Win7 dev.3 整包开发验证

- 负责人授权一次 30 分钟窗口，并在超过默认容量时批准 35 GB 上限和已确认的旧 A9-78 闲置锁交接。窗口为 2026-11-29 10:40:56～11:10:56 UTC。只读预检确认 `DCCS-CHAIZL-PC`、Win7 SP1 x64 build 7601、普通 `agent` 控制台 Session 1 和 UCRT。开发根为 33,740,299,694 字节，预计峰值为 34,601,718,810 字节。按旧 holder `a978-c0b78688` 的准确时间戳和闲置状态交接。第一次本地生成通道材料时 ASCII 解码失败，启动器在本地授权检查退出，传输调用为零。修正为 UTF-8 后使用同一验证窗口。交接使用既有开发根 ACL，并只读验证 ACL。
- Win7 收到 129,586,122 字节的 dev.3 ZIP，SHA-256 与 `6e5c92e3…` 一致。通过 4,860 件归档文件解包校验后，运行 `e86b6bc8-d905-4c04-9c50-295b7b7355d7` 在隔离副本上以普通 `agent`、Session 1、Medium 权限逐项验证 4,859 个清单文件。Windows 产品在 Electron 22.3.27 / Node 16.17.1 启动、渲染并正常退出。回收报告的 9 个启动文件摘要均和包内原件一致。
- `DEV_CHANNEL PASS`。2026-11-29 10:49:12～10:49:26 UTC，真实 D-013 `ac59572e…` 与 PDFium `c31290ce…` 完成 5 次调用。覆盖中文路径、多页文字和表格、数字差异、SQLite FTS 检索与扫描件拒绝，且每次都有 Job containment 和清理确认。真实 ABI 110 SQLite、便携 Python、BusyBox、XLS 和 Excel 对账撤销均通过，办公消费者完成 7 个作业。办公夹具报告仍使用原模式名 `Win10 packaged D-013 and SQLite`，实际平台由本轮桌面身份与产品启动报告绑定。外部模型请求为零。
- 12 件返回证据全部逐项复算字节数和 SHA-256。最晚回收于 10:49:53 UTC 完成。实机回读确认本轮临时任务、进程及测试目录均为零，锁闲置，原 Alpha.10 的 4 个 PID 与预检相同。原件与 `verified-target-evidence.json` 位于 `outputs/a9-78/win7-dev3-530e8063/`。同一 dev.3 的 Win10 整包运行、正式门 A/B、[性能预算 #1～#12](../PERFORMANCE_BUDGET.md) 和发布仍为 `NOT_PERFORMED`。

### Win10 dev.3 同包开发验证

- 负责人要求继续执行 Win10 整包冒烟。原 dev.3 ZIP SHA-256 为 `6e5c92e32a6afafae8a48018f031237bda15aafa1ea352cb07bfaf9807b1287a`，绑定 `530e8063c4c493c8861596c646d631d7e47590f8` 和原清单 `f32c56b6…`。12 件输入上传后逐项复算 SHA-256，两件派发脚本通过真实 PowerShell 5.1 语法检查。测试输入清单 SHA-256 为 `1f24e9b10ee3f80841f51ff1658bfce188c9fda93cfb920f52255810d6aa49da`。
- `DEV_CHANNEL PASS`。2026-11-29 10:53:16～10:53:40 UTC，Win10 build 19045 `WIN-2JQ66JE4HTQ` 的 `a9builder` 普通桌面 Session 2、Medium 权限实际运行。产品开窗、渲染并正常退出，9 个启动文件摘要与 ZIP 中的原字节一致。包内真实新版 D-013 与 PDFium 完成 5 次调用，覆盖 PDF 文字和表格、数值差异、FTS 检索与缓存命中、扫描件拒绝，每次均确认 Job 回收。Python、BusyBox、SQLite、XLS 和 Excel 对账撤销完成 7 个办公作业。三个阶段的 stderr 均为空。
- 第一次生成本地证据回收器时，引号错误被 Python 语法检查拒绝，未发起传输。修正后回收 10 件原始文件，均匹配 Win10 SHA-256。收尾回读确认一次性任务已禁用、实例为零、解包目录不存在，Session 2 无相关进程。原始记录和 `evidence/verification.json` 位于 `outputs/a9-78/win10-product-smoke-pdf-530e8063-r1/`。
- dev.3 的 Win10 和 Win7 整包开发验证均已完成，证据绑定同一 ZIP。正式候选仍需独立身份和输入锁，核对开发实测中可继承的组件及需复验的启动和执行路径，并补齐适用验收覆盖矩阵。当前已登记 `release/a9-alpha11` 的 `0.3.0-alpha.11` / `WIN7-65`，A9-78 的正式版本号及候选号尚未分配。正式门 A/B、[性能预算 #1～#12](../PERFORMANCE_BUDGET.md) 和发布为 `NOT_PERFORMED`。

### 独立正式候选编号与输入草案

- A9-78 按已确认的独立候选路线准备。暂拟 `0.3.0-alpha.12` / `WIN7-66`，发布身份为 `WIN7-CODING-AGENT-A9-ALPHA12`。开发机检查了本地 refs、标签和相应路径的 Git 历史。Alpha.11 / `WIN7-65` 归 A9-76，本地未见暂拟编号占用。冻结前按届时有效 refs 复查。
- [正式输入锁草案](../../release/win7-product-v3/a9-78-formal-input-lock.draft.json) 登记 Electron、SQLite、D-017 套件与两份回包、独立复核、便携办公闭包、PDFium 双构建与 18 件通知。开发机逐项复算原件和关键归档成员的 SHA-256。草案保留候选源码和构建时间基线待定，构建及正式验收资格均关闭。
- 开发机复算草案直接引用的 21 个文件。现有打包校验器接受 dev.3 开发锁，拒绝草案和仅改用暂拟身份的 dev.3 锁。两项拒绝均为 `A9_INPUT_LOCK_INVALID`。
- 开发机在 `a0838ee0…` 核对 dev.3。原 ZIP `6e5c92e3…`、清单 `f32c56b6…`、锁 `f0733825…` 和两台 Windows 的开发级报告一致。自装配提交 `530e8063…` 至该基线仅有文档变化。Win7 run `e86b6bc8…` 和 Win10 run 的报告均以草案所列完整摘要引用。
- 当前 A9-78 工作树从 `f2ee0f7a…` 起步。与本地 Alpha.11 分支 `4a523ac5…` 已分叉。冻结前核对正式源码基线及 Alpha.11 专有变更的保留范围，特别是启动观察、回读与验收夹具。最终源码提交须以差异和实际打包结果登记。

### 门 A 前验收准备矩阵

本表用于规划当前候选的直接检查。来源为 dev.3 在 Win10 验收机与 Win7 上的 `DEV_CHANNEL` 诊断、开发机检查，以及原生工件在 Win10 验收机的构建证据。当前正式候选各项均为 `NOT_PERFORMED`。原始开发级报告按草案引用，门 B 的覆盖矩阵填入正式运行证据。

| 项目 | 已有证据及适用范围 | 当前候选必查 |
|---|---|---|
| 版本、产品闭包与启动 | dev.3 两台 Windows 均正常开窗、渲染和退出。Win7 逐项核对清单。原生构建证据可按准确输入引用。 | 双干净构建核对同字节。复算最终 ZIP、清单、Sidecar 和 SBOM。核对描述符、锁、发布身份和验收入口。拒绝开发包冒用正式身份、等长篡改和闭包缺件。用普通用户在干净目录实际加载包内运行时与办公工具。 |
| 模块 1 · 便携短命执行 | dev.3 两台 Windows 实跑包内 Python、wheel 和 BusyBox。D-017 两次通过 UTF-8、中文路径、参数模板及诊断检查。 | 从实际产品入口运行 Python 和 BusyBox。在中文及空格路径验证 UTF-8、管道和退出码。核对系统加载器与 UCRT 前置、普通权限和离线运行。检查子进程退出、输出上限和脱敏。 |
| 模块 1 · 权限、身份与取消 | Win10 D-017 通过路径、参数、声明摘要和内置 pin 反例。取消后实际回收 Job 整树。dev.3 的 PDF 调用回读了 containment 和清理。 | 实际产品验证 Read Only 拒绝写及 Python、错误工作区与固定映像拒绝、被替换的 PDF 映像与声明摘要同步变更时触发内置 pin。验证健康对照、用户取消、整树退出、临时文件和审计收尾。 |
| 模块 2 · 原生文件扫描 | 开发机定向回归覆盖筛选、排序、统计与路径守卫。dev.3 两台 Windows 冒烟未覆盖完整扫描矩阵。 | 用生产工具检查 glob、扩展名、大小与时间区间、排序、Top-N 及分组。核对 Top-N 前的聚合、目录替换与重解析拒绝、长路径提示、取消和零 Shell 派发。 |
| 模块 2 · 场景、工具和手动模型切换 | 开发机定向回归覆盖工具 Schema、权限交集和会话模型选择。dev.3 两台 Windows 冒烟的真实模型请求为零。 | 在包内撰写区验证通用、开发和办公资料场景。核对实际发出的工具 Schema、按需展开、禁用工具拒绝、在途任务归属及重启恢复。经独立端点窗口批准后，用已配置的千问 3.6 27B 与 DeepSeek v4 Flash 各完成受控生成并核对实际请求模型。 |
| 模块 3 · 资料适配、PDF 和只读差异 | dev.3 两台 Windows 实跑 5 次 PDF 调用，覆盖多页、表格、数值差异和扫描件拒绝。PDFium 双构建提供 PE、静态 CRT、源码与许可证证据。 | 通过包内工具验证支持格式、统一位置与不可信文本边界。核对文字型 PDF、多页表格、双方差异位置、扫描件错误码及纯只读副作用。检查 PDF 正文与秘密不进 Runner 日志。 |
| 模块 3 · FTS5 与缓存上限 | dev.3 实跑 SQLite 检索。Win10 报告还证明缓存命中。开发机定向检查覆盖中文查询、刷新和容量限制。 | 用真实 ABI 110 SQLite 检查单字、双字和多字命中。同大小替换后复查缓存及旧命中失效。核对仅索引指定文件、页缓存和库容量上限、超限行为、本地盘约束和单工作区串行。 |
| 模块 4 · Excel 对账与撤销 | dev.3 两台 Windows 各 7 个办公作业，覆盖 XLS 读取、精确对账和撤销。开发机有写入及撤销反例。 | 包内走完 XLS / XLSX 输入、合并清洗、筛选汇总、Decimal 三方对账、Dry-run、批准、生成新文件与重开撤销。验证拒绝批准、来源漂移、原件覆盖、第三方修改和失败重试。 |
| 模块 4 · 审阅模板 | 开发机已有文档差异工具和随包模板。dev.3 两台 Windows 冒烟只覆盖实际 PDF 差异消费者。 | 在实际产品使用审阅 Skills、段落与数值差异，核对双方来源。检查离线单文件 HTML 输出和文本转义。 |
| Win7 资源与收尾 | dev.3 两台 Windows 均完成进程、任务、测试目录和锁的收尾回读。Win7 性能预算实测为 `NOT_PERFORMED`。 | 用 Win7 SP1 x64 普通用户和本地 NTFS SSD 按 [#1～#12](../PERFORMANCE_BUDGET.md) 采样。覆盖空闲、重型解析、计算、并发、释放后回落及前台交互。保留原始采样、应用身份和现场进程回读。 |

可评估继承的范围为 D-017 的双构建、PE 和原生协议证据，PDFium 的双构建、静态链接和通知，以及 Electron、SQLite 与便携依赖的字节证据。须逐项确认组件、依赖、配置、调用和原报告符合 [验收规范 §4](../acceptance/ACCEPTANCE_AND_RELEASE_WORKFLOW.md#4-重建复验与证据继承选择)，获准后记为 `INHERITED_EVIDENCE`。新包身份、闭包、启动、关键产品路径和正式运行均取当前证据。

### 正式装配与门 A 的前置项

1. 为 A9-78 登记独立的正式构建与运行时身份。[打包器](../../scripts/release/build-a9-product-v3.mjs) 中的 A9-78 Profile 均为开发用途。[包内加载器](../../src/shell/product/a9-package-runtime.js) 同样按开发身份处理现有办公 Profile。现有正式 Batch 2 路径依赖旧 managed 工件、审批登记与发布授权。正式 A9-78 须独立绑定 D-017 回包、办公闭包、候选身份与适用授权，验证双向身份错配和意外放行均被拒绝。
2. 锁定正式源码，完成 PDF 正式准入裁决。ADR-0376 仍为 `Proposed`。草案须由实际正式 Profile 消费的输入锁、候选运行材料和验收入口接续。dev.3 的发布身份、ZIP、清单和校验结果按原字节保留。
3. 用正式候选的产品和驱动字节完成一次全阶段开发预演。先跑最短真实入口，再按矩阵补齐受影响路径。保留预演 run、工具版本、系统及账户、证据摘要和清理回读。真实模型生成需要明确端点、请求额度和执行窗口。
4. 依 [验收规范 §3.4](../acceptance/ACCEPTANCE_AND_RELEASE_WORKFLOW.md#34-开发级运行与正式验收adr-0289) 完成候选双干净构建、冻结与材料独立复核。门 A 由负责人签发后，在获准窗口执行正式 Win7 验收。门 B 绑定同一 ZIP 和原始运行证据，由负责人另行签发。

本轮交付为开发机材料核对。正式装配、全阶段预演、正式 Win7 执行、门 A/B、内网模型生成、[性能预算 #1～#12](../PERFORMANCE_BUDGET.md) 和发布均为 `NOT_PERFORMED`。

### 私有 staging 本地集成

- 负责人同意先做本地集成验证。集成分支为 `integration/a9-78-staging`，父提交为私有 `staging/main` `0dea4bbc…` 和 A9-78 `c5bc71fa…`。开始时工作树干净。A9-76 的 Alpha.11 发布线仍使用 `4a523ac5…`。
- 核号确认私有主线已占用 ADR-0369～ADR-0371。A9-78 原编号 0369、0370、0371 在集成树分别迁至 0377、0378、0379；标题文字和正文保持原字节。原开发分支与其原始记录保持原编号。
- 本地合并涉及撰写区、提交 IPC、轮次调度和打包器。最短验证链为场景提交、补充后同轮重新规划、开发包实际装配和包内消费者加载。沿用 dev.3 的原生输入锁，核对 helper 与 PDFium 的精确源码和工件。编译、身份、权限或清理检查失败时停止依赖动作并排查。集成树的 Win10、Win7 运行和正式门 A/B 为 `NOT_PERFORMED`。
- 合并提交为 `6b730f69…`。开发机六个非 Shell 模块的日常回归通过。Core 用例在默认工具和开发场景下均确认同轮补充保留工具范围，旧批次未派发工具被废止。Shell 首败为 Excel 对账工具缺少中文时间线名称。补齐对账预览、生成副本及工具展开的名称后，提交 `0928af86…` 的 Shell 日常回归为 105 套件通过、2,306 项通过、12 项 `NOT_PERFORMED`。定向五个套件共 247 项通过。失败运行的临时夹具已清理。
- Alpha.11 身份测试在集成树首次触发 `A9_V26_LOCKED_NATIVE_SOURCE_MISMATCH`。夹具在 Alpha.11 提交 `4a523ac5…` 上调用原生核验器后，三项均通过。发布回归首轮因开发机 Node 堆耗尽退出。以两路并发复跑，422 项通过、16 项历史归档或 Windows 环境检查为 `NOT_PERFORMED`。唯一失败为 WIN7-37 历史夹具用现行函数签名检查旧源码。改用 `dd6cb1a9…` 对应签名后，该项通过实际装配定向复验；其余用例沿用该次结果。修复后的整套发布回归为 `NOT_PERFORMED`。
- 开发机从干净提交 `0928af8663f57aa6cd11ef190353252474b073df` 装配集成 ZIP，SHA-256 为 `5ae3cd3d649c289d79d7f5315052518e95ff2c1262cf6a18fd8b9735769fc659`。清单 SHA-256 为 `4c77743722024da47e12cb8d2c7dc720ee8de3c231c86b0942e68d86abf28f55`。核验 ZIP、Sidecar 和 4,859 个清单文件。旧 Alpha.11 锁与正式锁草案均拒绝该 ZIP。原 dev.3 ZIP 摘要仍为 `6e5c92e3…`。原生 Kit 核验通过，集成树的原生源码及 dev.3 锁与 A9-78 父提交一致。
- 开发机 Electron 22.3.27 / Node 16.17.1 从集成 ZIP 加载 Runtime、办公服务和工作区。实际 macOS PDFium 与 ABI 110 SQLite 通过提取、差异、全文检索、扫描件拒绝和清理。Excel 路径使用开发机 Python 加载包内 wheel，七个作业通过。测试临时目录已清理。证据位于 `outputs/a9-78/staging-integration-0dea4bbc/`。Windows 包内可执行文件运行、整包 GUI、正式门 A/B 和发布为 `NOT_PERFORMED`。
- 开发机文档与五个 ref 的 ADR 检查通过。差异检查单独核对原 Win10 套件补丁的空白上下文行，补丁与 A9-78 父提交字节一致。私有远端回读仍为 `staging/main` `0dea4bbc…` 和 Alpha.11 发布分支 `4a523ac5…`。集成成果位于本地验证分支。

### D-013 v27 helper 性能修订构建套件（2026-12-16，开发机）

- Helper 版本为 `1.4.5-d013-v27-office-pdf`。协议 v3 和 profiles 沿用既有合同。该版本使句柄所有权注释与实现一致，并更新版本横幅。
- `prepare-pdf-kit.mjs` 从冻结 r2 office 套件和指定源码提交确定性生成 R3 套件。源码门禁检查版本横幅、句柄绑定、单次文件 SHA-256 及三项条件变量 API。历史 R1 与 R2 套件重生成逐字节一致。
- 开发机生成 R3 套件并完成原生套件测试。该次套件准备的 Win10 双构建、Win7 实机复测和便携 ZIP 构建状态为 `NOT_PERFORMED`。

### D-013 v27 helper Win10 双干净构建与 R3 开发输入锁（2026-12-16）

- 后续两轮 Win10 构建通过 D-017 普通用户、交互桌面及套件预检，使用 VS2019 16.11、MSVC 14.29、v142、SDK 10.0.19041.0、x64 和静态 CRT。两轮 helper 逐字节一致，共 373,760 字节。
- 两轮均通过逻辑测试、捕获自检、PE/API/CRT、v1/v2/v3 旧协议、流式背压与取消、18 项 packaged-office 用例及夹具清理。机械核验返回 `READY_FOR_INDEPENDENT_RETURN_REVIEW`。
- [A9-78 R3 开发输入锁](../../release/win7-product-v3/a9-78-pdf-r3-dev-input-lock.json) 与 [A9-80 R3 开发输入锁](../../release/win7-product-v3/a9-80-r3-dev-input-lock.json) 引用同一双构建工件。公开锁按原始构建源码逐文件绑定 SHA-256，保留套件、回包与 helper 的原始摘要。公开回包文件名使用 ZIP 摘要作标识。独立审核状态为 `NOT_PERFORMED`。
- 开发机审核修复将 R3 `required_kernel32_apis` 与真实 PE 导入表及 dumpbin 证据逐项比对。缺少任一 API 或由错误 DLL 提供时拒绝。合成负例和历史双回包复核均通过。
- 公开源码快照沿用原工件摘要和历史构建结论，历史证据为 `INHERITED_EVIDENCE`。当前公开提交的 Win10/Win7 实机复测、完整打包、正式门 A/B 和性能预算验证均为 `NOT_PERFORMED`。
