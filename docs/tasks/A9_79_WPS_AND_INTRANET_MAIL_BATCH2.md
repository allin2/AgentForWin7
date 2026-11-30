# A9-79 — 第二批办公准备（WPS、内网 IMAP 与离线页面）

```text
Status: APPROVED_FOR_IMPLEMENTATION
Task Type: PRODUCT_EXPERIENCE
Target Branch: dev/a9-79-wps-mail-probes
Source Baseline: f2ee0f7a08517495d687d42442e359592bfdbeac
Phase-Gate: A9_79_IMPLEMENTATION_AUTHORIZED
Win7-Validation: NOT_PERFORMED
```

## 1. 范围与基线

负责人批准第二批前置准备。执行分支从本地 `origin/main` 创建，初始工作区干净。
范围包括独立 WPS 和 IMAP 探针、离线页面提取模块、开发机检查和本地提交。
产品接线、Win7 实机、企业邮箱连接、推送发布与门 A/B 均未授权。
任务书先在独立分支登记，索引和 ADR 编号待 A9-78 合流后统一登记。

开发检查使用当前探针和模块源码。进程归属未知、TLS 验证失败、输入完整性失败或
清理未知时，立即停止该链路。其他独立交付继续。性能按
[性能预算](../PERFORMANCE_BUDGET.md) #2、#3、#4、#9、#10 记录，目标性能为 `NOT_MEASURED`。

## 2. 依赖准入与待编号 ADR 草案

状态为 Proposed。以下记录定义独立探针的执行前置和后继产品评审点。

| 组件 | 来源、版本与许可 | 风险、交付与准入 |
|---|---|---|
| JS 探针和页面模块 | 仓库 Apache-2.0 源码，复用 D-009 Electron 22.3.27 / Node 16.17.1 的 Buffer、TextDecoder、worker_threads、net、tls 和 zlib | 固定既有运行时工件锁。无新增 npm 依赖、安装或下载。Win7 直接验证在批准窗口执行 |
| WPS 宿主 | 已装 WPS 的 `wps.exe` / `wpp.exe` 和对应 COM ProgID；Kingsoft 商业许可 | 仅调用本机既有安装。执行前记录版本、签名、安装路径和 SHA-256。无安装、重分发、注册表或配置改写。宿主、可自动化 ProgID、窗口和行为未知时停止 |
| WPS 调度 | 既有 D-013 v26 协议 3、D-019 Windows PowerShell 5.1 / CLR、Win7 `GetWindowThreadProcessId` 与 `IsProcessInJob` | DLL 属 Windows 系统组件。Win32 API 只用于核对 COM 窗口 PID 和 Job 成员身份。执行前锁定 runner、PowerShell 与脚本字节，并记录 OS 和系统组件版本。普通桌面身份、同一 Job、可证实清理均为前置。独立探针源码随提交锁定，仅在授权窗口传入 |
| 密钥设计 | 复用 D-018 Electron `safeStorage` 的 Windows Current User DPAPI | 本轮只冻结适配器契约。实际接入前登记用途，测试加密、重启、明文扫描、失败关闭和清除 |

拟定三项决策。WPS 转换仅开放独立实例探测。内网 IMAP 必须经过 TLS 和只读协议。
离线页面入口只暴露结构化不可信文字。三项均保持独立于 A9-78 的产品路径。

## 3. WPS 转换探针

入口为 [wps-probe.cjs](../../scripts/win7-dev/a9-79/wps-probe.cjs)，COM 操作由
[wps-worker.ps1](../../scripts/win7-dev/a9-79/wps-worker.ps1) 执行。
使用已校验的 A9 离线包和 Electron 的 Node 模式。每次运行只处理一份验收夹具。

1. 确认 Win7 SP1 x64 普通桌面及 Windows PowerShell 5.1 Desktop x64 STA。
2. 在无真实用户数据的专用测试账户运行。禁止该账户访问外部网络和共享目录。
3. 先记录 WPS 文件版本、签名、安装目录、ProgID 和相关后台进程。只使用合成测试样件。
4. 固定 A9 包、manifest、D-013 helper、PowerShell、WPS、探针和夹具的哈希。
5. 将观察证据写到独立目录。先拍启动前进程、桌面和临时目录快照。
6. 用同一套件执行健康对照和下表反例。遇到身份或清理未知时，先保存证据再停止。

脚本向 D-013 v26 协议 3 传入既有 PowerShell 参数形状。
`-ExecutionPolicy Bypass` 属 D-013 对该短命进程的固定调用参数。
WPS 仅通过直接创建进程启动，在 D-013 Job 中继承 `TEMP` 和 `TMP`。
与本次启动无关的全部进程只能观察。退出与异常收尾由本次 Job 的句柄控制。
Job 同一进程树按 30 秒固定 deadline 管理。未知归属不得使用 PID 或进程名终止。

COM 仅通过 ROT 查询已运行对象；轮询时兼容解包 Windows PowerShell 5.1 `MethodInvocationException` 内层 `COMException`（仅放行 `MK_E_UNAVAILABLE` `-2147221021` 重试）。探针先核对进程句柄、会话与 Job 成员身份，通过 ROT 取得对象并由 `Assert-Owner` 确认 COM 窗口 PID 归属，再核对 `$process.MainModule.FileName` 与空文档集合，随后才设置 `$ownsApp = $true`、宏强制禁用与无告警模式并回读。没有自动化激活回退。
`.doc` 和 `.ppt` 均显式只读打开。关闭或另存前重新核对 COM 窗口归属。
`finally` 收尾阶段按以下顺序执行：若已退出则跳过 COM 调用并记 `closeCode: 'WPS_EXIT_FAILED'`；未退出时重新校验归属后关闭文档并 `Quit`，释放 `ReleaseComObject` 代理，再通过 `$process.WaitForExit(5000)` 等待自然退出（超时记 `WPS_EXIT_UNCONFIRMED`、非零退出记 `WPS_EXIT_FAILED`），并保留既有的打开/转换原始阶段错误码（仅在原本 `WPS_OK` 时提升为 `WPS_CLOSE_FAILED`），最后仍由 D-013 `TerminateJobObject` 兜底回收。
`.doc` 另存为临时 `.docx`，`.ppt` 另存为临时 `.pptx`。探针校验 OOXML 目录标记和
可选夹具文本，返回输出哈希后丢弃临时文件。输入限制 16 MiB，输出限制 32 MiB。

命令示例在该测试账户的 Windows PowerShell 中执行。
以下路径、哈希及夹具标记由执行代理替换为已取证的准确值。

```powershell
$env:ELECTRON_RUN_AS_NODE = '1'
& $ElectronExe "$Kit\wps-probe.cjs" --isolated-fixture-session `
  "--package-root=$A9Package" "--manifest-sha256=$ManifestSHA" `
  "--wps-exe=$WpsExe" "--wps-sha256=$WpsSHA" "--powershell-sha256=$PowerShellSHA" `
  "--fixture=$FixtureDoc" "--expect-text=A9探测"
Remove-Item Env:ELECTRON_RUN_AS_NODE
```

`.ppt` 指定 `wpp.exe` 和对应夹具。仅健康夹具指定单一 XML 文本运行中的已知标记。
Office COM 格式和冒烟参数来源于 Microsoft 的公开接口。WPS 对这些参数、
`/Automation`、ROT 注册、`.Hwnd`、`AutomationSecurity`、`Presentations.Open` 对加密 `.ppt`（无口令参数）是否弹出模态密码框，以及 D-013 Job（`kJobProcessMemoryLimit = 512 MiB`）下 WPS 与 `Add-Type` 调用 `csc.exe`（中文/空格 `TEMP`）的内存与后台服务行为均仍为 `UNKNOWN`。
已装 WPS 不提供这些信号或超限失控时，探针关闭该路径。参考
[Windows Job](https://learn.microsoft.com/en-us/windows/win32/procthread/job-objects) 和
[GetWindowThreadProcessId](https://learn.microsoft.com/en-us/windows/win32/api/winuser/nf-winuser-getwindowthreadprocessid)。

| 实机用例 | 必须观察的结果 |
|---|---|
| 中文空格路径的健康 DOC / PPT，各连续三次 | 读到指定样件标记，输出 OOXML 类型正确，原件 SHA-256 不变。身份为普通桌面、Medium、COM PID 与本次启动对象相同。每次退出后 D-013 确认回收，临时目录消失 |
| 截断文件、加密文件、带宏提示文件，各测 DOC 和 PPT | 检查全过程桌面窗口和持有文件句柄。拒绝或在时限内返回，不得出现影响操作员的模态框。宏夹具为无害标记，监测标记未执行。自动修复或打开密码可写副本均不合格 |
| 已在同会话运行 WPS | 预先打开一份合成对照文档。返回 `WPS_SESSION_IN_USE`。原窗口可操作、PID 和文件哈希相同，且未收到打开、关闭或保存操作 |
| ROT 对象归属失配、不可用或实例已退出 | `WPS_OWNERSHIP_UNPROVEN`。原实例无设置、打开、保存或 Quit 调用。回收只限本次 Job |
| 可控卡住、超时、取消 | 使用独立 fixture 和正常对照。30 秒后 D-013 回收，返回 `WPS_TIMEOUT`，取消返回 `WPS_CANCELLED`。原 WPS 窗口继续可操作。清理无法证明时报告 `WPS_CLEANUP_UNPROVEN`、停止后续动作 |
| 退出与资源 | 绑定 run ID、普通账户、进程句柄、关闭后进程及临时目录清单。检查 WPS 后台服务、窗口、文件句柄和测试账户新增文件。比较峰值与退出后回落，使用性能预算 #4、#9、#10。累计三轮内存不回收、实机资源未测或有残留时不开产品路径 |

`processCleanup` 表示 D-013 对自有 Job 的回收证据。`tempCleanup` 表示探针目录删除结果。
实机结论还须关联独立观察，覆盖 WPS 通过既有服务启动的进程和写到探针目录外的文件。
WPS 或约束条件不满足时保留旧格式原件，并由操作员在已批准的桌面工具中手工转换。
本轮 Windows PowerShell、COM、模态框和实机 D-013 回收均为 `NOT_PERFORMED`。

## 4. IMAP 探针与实际核验

入口为 [imap-probe.cjs](../../scripts/win7-dev/a9-79/imap-probe.cjs)。
每次使用一个由操作员指定的完整内网主机名。IMAPS 固定 993，STARTTLS 固定 143。
TLS 保留证书链和主机名验证，最低 TLS 1.2。私有 CA 由操作员提供公用 PEM 信任根。
STARTTLS 握手前只接收正常问候并发送 STARTTLS。握手失败直接结束。
默认只报告能力。认证需人工在本地终端输入专用 IMAP 凭据，CLI 参数、环境变量和管道均不接收口令。
探针支持已验证 TLS 上的 SASL PLAIN 或 LOGIN，其他认证能力只作发现。探针不保管凭据。

```powershell
$env:ELECTRON_RUN_AS_NODE = '1'
& $ElectronExe "$Kit\imap-probe.cjs" "--host=$IntranetMailHost" --mode=imaps "--ca=$IntranetCA"
& $ElectronExe "$Kit\imap-probe.cjs" "--host=$IntranetMailHost" --mode=starttls "--ca=$IntranetCA"
& $ElectronExe "$Kit\imap-probe.cjs" "--host=$IntranetMailHost" --mode=imaps "--ca=$IntranetCA" --authenticate "--uid=$FixtureUid"
Remove-Item Env:ELECTRON_RUN_AS_NODE
```

先用专用验收账户确认后台配置，再由操作员准备一封受控未读样本。
`EXAMINE INBOX` 必须返回 `[READ-ONLY]` 和有效的 `UIDVALIDITY`。
对已知 UID 拉取 FLAGS 与大小。只读取 1 至 4,096 字节的单封已知未读样本。
使用 `UID FETCH … BODY.PEEK[]<0.4096>`，核对回包 UID、文字节数、`UIDVALIDITY` 和读取后的 FLAGS。
`\Seen` 出现变化、来源失配或服务返回超限时终止。结果只记录模式、端口、TLS 版本、
已知认证机制、认证结果和样本字节数。原始问候、服务端错误、用户名、主体、认证数据和内容不写证据。
线上对照由操作员从受控邮箱确认样本仍未读。其证明规则以
[IMAP4rev1](https://www.rfc-editor.org/rfc/rfc3501.html) 为依据。

每次运行最多 30 秒。服务器应答总量最多 128 KiB，单行最多 16 KiB。
失败必须记下阶段和固定错误码。分开记录 143、993、TLS、认证及 PEEK 结果。
能力发现不能替代认证或 FLAGS 实测。真实内网服务能力为 `UNKNOWN`，本轮连接为 `NOT_PERFORMED`。
若后台未开放或缺少受控凭据，使用 A9-70 的本地 `.eml` 或本任务的离线页面入口。
网页邮箱由操作员在原浏览器中操作。Chromium 108 自动浏览、点击、登录均禁止。

## 5. ImapMailAdapter v1 接入契约

以下规格冻结本任务的设计输出。产品实现须另行取得范围批准和内网实测证据。
A9-70 当前 [a9-office-mail.ts](../../src/workspace/src/a9-office-mail.ts)、[a9-workspace-service.ts](../../src/workspace/src/a9-workspace-service.ts) 与 [a9-office-workflow.js](../../src/shell/product/a9-office-workflow.js) 的多处联合类型与白名单均为封闭集合。接入时须同步扩展：
- `MailSourceAdapter` 显式增加 `kind: 'imap'` 与 `evidenceClass: 'LIVE_IMAP'`（`isSurrogate: false`），继续使用 `schemaVersion: 1` 及现有四方法结构；
- `SourcedMailTodo.evidenceClass` 与 `extractSourcedTodos(params.evidenceClass)` 同步扩展为 `'SURROGATE' | 'LOCAL_EML_EXPORT' | 'LIVE_IMAP'`；
- `MailExtractPlanInput` / `MailExtractPlan` / `MailExtractApprovalBinding` / `MailExtractResult` 同步扩展 `source: 'mock' | 'eml' | 'imap'` 与 `evidenceClass`，`OfficeMailService` 增加可选 `imapAdapter` 并扩展 `adapterFor`、`list`、`read`（同步更新 `A9WorkspaceService` 的 `officeMailImapAdapter`、`listMailSource`、`readMailMessage`）；
- `src/shell/product/a9-office-workflow.js` 的 `mail_source_list`、`mail_source_read`、`mail_extract_plan` 字段白名单及 `HELP`（`office_workflow_help`）同步放行 `imap` 过滤字段并拒绝 `source === 'imap'` 时传入 `emlDir`/`mockPath`。既有 `mock` / `eml` 及其证据语义保持兼容。

| 方法 | 接口及绑定 |
|---|---|
| `listFolders(options?, signal?)` | 复用 `MailFolderInfo[]`。主进程为受控账户固定 `sourceId`。用 `LIST` 和只读 `STATUS (MESSAGES)` 读取可访问文件夹及计数，最多 50 项。返回不透明 `folderId`。无法验证的计数返回结构化错误；按账户代次缓存 5 分钟，显式刷新或清除凭据时失效 |
| `listMessages(options?, signal?)` | IMAP 专用选项增加必填 `folder`、`since`、`before` 与至少一个 `from`、`subject`，以及可选 `includeFolders` / `refreshFolders`。上述字段贯通 `MailSourceAdapter.listMessages`、`OfficeMailService.list`、`A9WorkspaceService.listMailSource` 与 `mail_source_list` 白名单。`OfficeMailService.list` 对 `imap` 不再无条件先调用 `listFolders`：仅当显式传 `includeFolders: true` / `refreshFolders: true`（或独立主进程文件夹入口）时刷新列表，`cursor` 翻页跳过 `listFolders`，避免重复 50 次 `STATUS` 冲击 30 秒单链路预算。用 `EXAMINE` 与 `UID SEARCH` 建立有界快照，用 PEEK 获取摘要，按 UID 降序分页；单独冻结 `imapMaxListLimit = 20`（保留 `OFFICE_MAIL_LIMITS.maxListLimit = 50` 供 `mock`/`eml`），超限显式报错不静默截断。游标绑定账户代次、文件夹、`UIDVALIDITY`、查询摘要和偏移，5 分钟过期 |
| `readMessage(messageId, options?, signal?)` | 保留 `MailMessageDetail` 字段。消息 ID 只由主进程从当前有界查询签发，绑定账户代次、文件夹、`UIDVALIDITY` 与 UID。重验归属和读取预算。仅抓取正文 `BODY.PEEK[section]` 与附件 `BODYSTRUCTURE` 元数据，不预先下载全部附件字节；返回纯文本 `textBody`（不返回 `htmlBody`）与扩展后的 `MailAttachmentMeta`（`sha256?: string`、`hashStatus: 'computed' | 'deferred_until_plan'`；`mock`/`eml` 保持 `'computed'`） |
| `readAttachmentBytes(messageId, attachmentId, options?, signal?)` | 仅主进程邮件入口可调用。附件 ID 绑定上述消息身份及 MIME section。通过 `BODY.PEEK[section]` 流式读取并计算解码 `sizeBytes` 与 `sha256`：1）预览计划阶段 `planExtract` 先按 `classifyAttachmentFilename` 与 `BODYSTRUCTURE` 估算大小过滤危险扩展名或 >16 MiB 附件（直接进 `blocked` 不下载），仅对合规候选拉取字节并计入预览链路 64 MiB 聚合预算，算毕即释放缓冲并写入 `MailExtractApprovalBinding`；2）批准后 `executeExtract` 在**独立 64 MiB 执行预算与 30 秒超时**内再次调用本方法重新校验 `UIDVALIDITY`、`UID`、精确 `sizeBytes` 与 `sha256` 后再写入临时文件（不跳过校验，也不把已释放的预览字节重复扣减执行预算；失配以 `MAIL_SOURCE_DRIFT` 中止） |

### 5.1 五条安全底线

1. **物理级只读。** 使用服务端专用最小权限账户，实测只读 ACL。
   请求构造器只接受能力发现、认证、LIST、STATUS、EXAMINE、UID SEARCH、
   UID FETCH 的 UID / FLAGS / RFC822.SIZE / BODYSTRUCTURE / BODY.PEEK 项及 LOGOUT。
   其他操作在 IPC、适配器和协议构造层均拒绝。禁止任何写命令入口，包括发送、回复、转发、
   已读标记、删除、移动、APPEND、STORE、SELECT、CLOSE 和 EXPUNGE。
2. **人工授权与密钥隔离。** 操作员通过本机受信配置入口输入专用 IMAP 应用口令或批准的令牌。
   不读取浏览器保存的密码和验证码，不自动登录网页。主进程仅在解密后立即完成 TLS 认证。
   密文版本为 1，按账户 ID 存入应用私有目录，绑定 Win7 Current User DPAPI。
   DPAPI、同用户身份或 TLS 验证失败时关闭凭据路径。清除操作停止在途连接、清除内存、
   删除该账户加密记录并作脱敏审计，旧游标和旧计划同时失效。
3. **单域白名单与离线正文。** 主进程保存一次明确配置的唯一内网 FQDN、固定协议端口和 CA。
   校验 DNS 解析属于获准内网地址范围，同一握手绑定实际地址和 TLS 主机名。
   拒绝用户输入 URL、代理转发、重定向、第二主机或会话内变更地址。HTML 只生成结构化文字，
   丢弃脚本、事件属性、隐藏内容、外链、跟踪像素及远端资源。正文和附件不得发出网络请求。
4. **不可信数据与落盘确认。** A9-70 现有邮件返回外层的 `untrustedData: true` 和 notice 覆盖
   文件夹名、发件人、主题、摘要、正文、提取的待办和附件名。显示为纯文本。任何内容均无权触发工具、
   变更权限、执行命令或自动打开文件。复用 A9-70 的 `classifyAttachmentFilename`、工作区边界与
   Dry-run 勾选确认。执行绑定 `workspaceId`、`conversationId`、`turnId`、plan、账户代次、
   邮箱、`UIDVALIDITY`、UID、附件 ID、目录、文件身份、内容哈希和大小。重新核验所选项。
   目标存在、重定向、身份不一致或危险扩展名拒绝执行。排他创建并保存恢复/审计记录。
5. **有界拉取。** 时间范围最长 31 天，`before` 为排他上界。
   搜索至少包含一个受限发件人或主题谓词。同时指定时取交集。
   一次查询最多 50 个匹配 UID，每页最多 20 封（`imapMaxListLimit = 20`）。超出时拒绝查询或要求操作员缩小条件。
   每个正文最多 64 KiB 字符，单邮件传输最多 16 MiB，附件最多 16 MiB 解码后且每计划最多 50 件。
   `planExtract` 与 `executeExtract` 各按独立单次运行的 64 MiB 聚合字节上限在流入、解码和落盘前扣减。账户每次只运行一条读取链路。
   每条链路最多 30 秒。超限及取消时终止 socket 和 Worker，释放内存和自有暂存，返回固定错误码。

筛选和文件夹参数通过验证后经长度受限的协议编码器构造，避免 IMAP 命令注入。
不把原始邮件、服务器应答或认证秘密写事件、日志、审批文本、快照或模型上下文。
正文可经隔离标记进入模型数据区。账户配置仅在主进程可见。
旧游标、认证失败、身份变更、超限、计划失效、取消及目录不安全使用结构化错误。
同一会话的其他读取仍需原工作区批准链，邮件数据不继承写入权限。

## 6. HTML / MHTML 离线提取模块

入口为 [offline-page.cjs](../../scripts/win7-dev/a9-79/offline-page.cjs) 的
`parseOfflinePage(bytes, extension, { signal })`。调用方传入已在宿主读取的工作区文件字节。
结果为 `{ schemaVersion: 1, kind: 'OFFLINE_PAGE_EXPORT', format, charset, untrustedData: true, text, tables }`。
`tables[].rows[][]` 记录格内文字、`header`、`rowSpan` 和 `colSpan`。
调用方把整份结果放入不可信数据区。界面使用纯文本 DOM API 显示。

解析保留字节直到应用 MIME 传输解码与字符集规则。
支持 UTF-8、GBK、GB2312、GB18030、Big5 和有界西文字符集，支持 QP、Base64 与原始字节。
字符集无效时返回错误。UTF-8 BOM 优先，然后取 MIME charset、页面头部 charset 或默认 UTF-8。
MHTML 按 `multipart/related` 的 `start` 或首 part 识别根页面，支持根中的 `multipart/alternative`。
未选 MIME part 的正文不解码。全部非根资源与附件均丢弃，附件不能成为根 HTML。
规则参照 [MHTML](https://www.rfc-editor.org/rfc/rfc2557.html) 和
[multipart/related](https://www.rfc-editor.org/rfc/rfc2387.html)。

A9-70 的 `emailjs-mime-parser 2.0.7` 仍用于 EML。
离线页面采用窄 MIME 扫描器，在根选择前跳过非根正文，限制 part 数和嵌套深度。
采用无渲染的 HTML 提取器，输出中没有 DOM、HTML、属性、事件处理器、连接地址或附件字节。
`<title>` 按 RCDATA 规则消费并整体丢弃，避免置于 `<body>` 内泄露标题文本或向 `<style>` 注入规则。
移除常见隐藏属性、内联隐藏声明及可静态识别的内嵌样式规则；解析 `<style>` 与内联 `style` 前先剥离注释、带转义引号的 CSS 字符串字面量以及不带引号的 `url(...)`（`<url-token>` / `<bad-url-token>`，避免其中 `/*`、`'`、`"`、`)` 等吞掉后续声明），同时在规则与声明切分阶段配平 `(...)` / `[...]` 简单块并跳过反斜杠转义（如 `\}`、`\7d `、`\7b `、`\;`），再按声明逐条解码 CSS 转义，防止字符串、URL、简单块或转义字符提前截断规则或伪造隐藏声明。
支持标签、ID、类、简单后代选择器与 `@media`/`@supports` 嵌套静态规则，显式跳过 `@keyframes`/`@font-face`/`@page` 等非元素隐藏规则，并覆盖办公导出常见的零长度单位（`0pt`、`.0cm`、`0mm`、`0ch` 等）。
声明隐藏但无法解释的选择器（含含 CSS 转义的隐藏选择器）或隐藏性 CSS 嵌套规则返回 `PAGE_VISIBILITY_UNSUPPORTED`。
归档资源、外部样式表和动态 CSS 状态不参与布局。这里的结构化文字只代表静态提取结果。
基于外部或运行时样式的隐藏状态为 `NOT_VERIFIED`。原页面和提取结果都不执行。

HTML 上限 2 MiB，MHTML 8 MiB，解码根 2 MiB。MIME 限 96 个 part、6 层嵌套和每头 16 KiB。
HTML 限 4 万 token、128 层元素、64 KiB 文字、64 表与总 4,000 格。
Worker 按需启动，单宿主模块同一时间一个请求，V8 old generation 48 MiB、young generation 8 MiB。
Worker 上限不含进程共享开销和外部缓冲区；输入与输出有独立上限。
五秒超时或 AbortSignal 触发终止。所有结果都等 Worker 的 `exit` 事件后返回。
Win7 内存峰值、回收及真实工作区入口均为 `NOT_PERFORMED`。

## 7. 开发机验证与合流

从仓库根运行。

```sh
node --test scripts/win7-dev/a9-79/*.test.cjs
for f in scripts/win7-dev/a9-79/*.test.cjs; do ELECTRON_RUN_AS_NODE=1 A9_79_REQUIRE_ELECTRON=1 "$ELECTRON" "$f" || exit 1; done
npm run docs:check
git diff --check
```

| 不变量 | 开发机最窄反例与健康对照 |
|---|---|
| WPS 所有写入仅到自有临时输出，进程清理只接受本请求的 Medium Job 证明 | Unicode 路径和真实协议参数；归属未知、非 Medium、超时、错误 run、协议截断；健康 OOXML 与原始、错类型及宏标记对照 |
| IMAP 每个下游动作只在身份、TLS、权限及上一阶段满足时开始 | 回环 TLS 正反证书、STARTTLS、认证失败、READ-WRITE、错 UID、UIDVALIDITY 变化、临时断线、异常字面量和 `\Seen` 变化；未读样本正常对照 |
| MHTML 只提取正确根、输出结构化不可信文字，完成后 Worker 已退出 | 真 Worker 的中文编码、根选择、MIME 附件、XSS 属性、提示注入、畸形输入、超限和在途取消；取消后推进健康样本 |
| 测试只拥有本次临时目录 | TLS 临时证书与 WPS 输出夹具在系统临时目录，由 `finally` 清理。运行前后核对本任务前缀的目录集合 |

回归矩阵参考本地 Git 对象 `d6b60484` 中的 `docs/acceptance/REGRESSION_PREVENTION.md`。
该文档未进入本轮 `origin/main`，本轮按对象阅读。

开发机无 Windows PowerShell 5.1 Desktop x64 STA。额外的 [PowerShell 归属夹具](../../scripts/win7-dev/a9-79/wps-ownership.test.ps1)
用 AST 运行实际的归属检查函数、ROT 异常解包分支与生命周期收尾逻辑，用替身替代 User32 与 COM。
PowerShell 5.1、真实 WPS、实机 D-013、企业邮箱、外部/动态 CSS 可见性、发布和门 A/B 保持 `NOT_PERFORMED` / `NOT_VERIFIED`。

本轮修复后在 arm64 开发机直接执行了 22 项 JavaScript 测试（IMAP 7 项、离线页面 10 项、WPS 5 项）：
本地 Node `v22.23.1` 与 Electron `22.3.27` 内置 Node `16.17.1` 各通过 22 项，离线页面 10 项均通过实际 Worker 入口；
另在提交 `a4572054`（`wps-worker.ps1` 与当前提交逐字节一致）上以官方便携 PowerShell `7.4.21`（macOS arm64 安装包 SHA-256 `f1a3fe4e7b75c5220cfffc6ec0d1c1189610bed187537d3d7c4cfaebfff58f9e`）执行上述 PowerShell 夹具，对旧版 `c7bb7ec5` 复现 `5/9` 失败（RED），对修复版 `9/9` 通过（GREEN）；随后 `wps-ownership.test.ps1` 增补的 1 行 `Assert-Equal $rotTry.CatchClauses[0].CatchTypes.Count 0` 断言未在本机 `pwsh` 重跑（对应无类型 `catch` 守卫已在 `wps-probe.test.cjs` 经 Node/Electron 实测通过）。
代码与 PowerShell 测试产生的临时目录残留为 0。Electron 可执行文件 SHA-256 为
`f30bba8002b233cc96f8998e4357da4165e2345ea4f47ca817e82341c6884fb8`。

本分支 `npm run docs:check` 仅报 `docs/tasks/README.md` 缺少 `A9_79_WPS_AND_INTRANET_MAIL_BATCH2.md` 的
`task-index` 与 `task-lifecycle` 两项错误（按 A9-78 并行隔离策略刻意留待合流），本文档及全库其余文档检查均无报错；`git diff --check` 无输出。
合流时在任务索引当前分区加入本文元数据对应行并重跑检查，再为 §2 草案分配顺延编号。
