# A9-74 — 左栏摘要、收件箱分组、稍后提醒与通知

```text
Status: APPROVED_FOR_IMPLEMENTATION
Task Type: PRODUCT_EXPERIENCE
Target Branch: box/a9-72-inbox-reminders
Source Baseline: 8e8caa57
Phase-Gate: A9_74_DEVELOPER_VERIFIED
Win7-Validation: NOT_PERFORMED
Decision: ADR-0358（Accepted）
```

## 1. 结论与目标

收件箱功能在主线登记为 A9-74。原功能分支、测试及证据沿用其 A9-72 身份。主线 A9-72 对应 Alpha.9 发布任务。

负责人授权在分支 `box/a9-72-inbox-reminders`（起点 A9-71 独立复审通过的 `8e8caa57`）实现 **A9-72**：左栏有界摘要与历史首屏、跨工作区收件箱、稍后提醒和统一通知，需求见[收件箱与同目录多对话需求 §1、§2、§4](../plans/A9_INBOX_REMINDERS_AND_SAME_WORKSPACE_CONVERSATIONS.md)，决定见 **ADR-0358**。授权范围为设计、实现、普通 bug 修复、开发机验证和本地提交；不含推送、Win7/Win10 实机、打包与门 A/B。

## 2. 交付范围

| 编号 | 交付项 | 要点 |
|---|---|---|
| A | 左栏有界摘要与历史首屏 | 左栏刷新只读 `getDirectorySummary()`，不加载任何对话的事实载荷、检查点、时间线（读取范围的准确表述见 ADR-0359）；打开对话只加载目标对话的历史首屏；工作区身份核对改用 `getActiveConversationId()`。 |
| B | 收件箱与撰写区（FR-01～04、FR-12） | 默认跨工作区收件箱，可切「按工作区」并记住选择；组可折叠，组头显示待处理数并可在该目录新建对话；置顶、活跃、运行中、稍后提醒、已结束、归档入口（分组优先级见 §5 末尾）；待审批/待回答优先并可定位原卡片；未读结果在实际显示或手动整理前保留；切换排列和后台对话回到活跃区时保留当前对话、草稿和焦点；撰写区始终标明「可写」或「只读并行」并可跳到写槽位占用者。 |
| C | 提醒（FR-05、06、08） | 右键「稍后提醒」：15 分钟、30 分钟、1 小时、明天 09:00、自定义未来时间；每对话一个提醒，可改时、取消、立即唤醒；设置后进入可折叠「稍后提醒」并显示到期时间，打开对话保留提醒；唤醒后按置顶与运行状态归组，旧定时失效且不再通知；到期记录本机保存，重启补报，休眠恢复重算。 |
| D | 通知（FR-07～09） | 到期提醒、新待审批、新待回答共用一个入口；前台不抢焦点小弹窗（打开对话，多条合并）；最小化或后台使用 Win7 托盘气泡，仅通用文案和数量，点击打开到期列表；非 Windows 软失败并记录结构化诊断。 |

## 3. 行为边界

1. 不新增依赖、原生模块或外部程序，不升级 Electron/Node；不升级 `A9_SCHEMA_VERSION`（保持 4），不新增表或列，提醒保存在 `a9_sessions.metadata_json.reminder`（`version=1`）。
2. IPC 保持 schemaVersion 9，严格绑定 `(workspaceId, conversationId)`；Renderer 不增加文件、进程、凭据或网络权限。
3. 既有动作、参数和错误码不变；新增失败返回结构化错误码，不静默吞掉。
4. 路径支持中文、空格、盘符和反斜杠；新文档与源码使用 UTF-8（无 BOM）、LF。
5. 持久化格式带版本；重启不自动重放请求或写入，队列保持暂停；提醒到期不启动任何模型请求。
6. 手动「结束对话」同时记录已查看（未读标记随之清除）；未读结果不会因空闲时间自动折叠。
7. 不重构、重命名或格式化无关文件。

## 4. 实现位置与测试文件

| 层 | 源码 | 新增或扩展的测试 |
|---|---|---|
| State | `src/state/src/a9-persistence.ts`、`index.ts`（含按到期时间排序、截断诊断）：`setConversationReminder`、`clearConversationReminder`（cancel/wake/ack）、`markConversationReminderDue/Notified`、`listConversationReminders`、`getConversationAttentionKey` | `src/state/tests/a9-reminder-persistence.test.ts`（20 项） |
| 运行时与登记 | `a9-agent-runtime.js`（`getDirectorySummary`、提醒更新、受限运行时拒绝实现）、`a9-workspace-registry.js`（摘要目录、`dueReminders`、`reminderRecords`、`onPersistenceReady`） | `tests/product/a9-reminder-runtime.test.ts`（20 项，真实 SQLite，含全表与返回列探针） |
| IPC 与预加载 | `a9-product-ipc.js`（4 个动作、`dueReminders`、`onReminderChanged`）、`preload.js`（4 个绑定方法、`onA9Notification`） | `tests/product/a9-reminder-runtime.test.ts`、`a9-preload-capability.test.ts`（新增 2 项） |
| 调度与通知 | `a9-reminder-service.js`、`a9-notification-center.js`、`main.js`（接线、托盘、`powerMonitor`） | `a9-reminder-service.test.ts`（12 项）、`a9-notification-center.test.ts`（16 项）、`a9-startup-window.test.ts`（新增 2 项） |
| Renderer | `renderer/a9-inbox-model.js`（纯函数）、`a9-workbench.js/.css`、`workbench.html` | `a9-inbox-model.test.ts`（9 项）、`a9-workbench-contract.test.ts`（新增 16 项） |

## 5. 已改动的既有断言

仅在结构或文案确实改变时修改，原因均为本任务的需求变更：

| 文件 | 原断言 | 新断言 | 原因 |
|---|---|---|---|
| `a9-workbench-contract.test.ts` A9-52 收件箱 | 组头 `['活跃3','已结束1']`，行顺序 待审批、运行中、空闲 | `['活跃2','运行中1','已结束1']`，行顺序 待审批、空闲、运行中；`rows[2]` 为当前行、`rows[1].disabled` | FR-02：未置顶运行中对话进入「运行中」组 |
| 同文件 A9-54 分组 | `'live-running': 'active'` | `'live-running': 'running'` | 同上 |
| 同文件 A9-56 行菜单 | `{活跃:['b1','a1','b2','a2'], 已结束:[…]}` | `{活跃:['b1','b2','a2'], 运行中:['a1'], 已结束:[…]}` | 同上 |
| 同文件 A9-56 视口与键盘 | 方向键 置顶→结束对话→置顶 | 置顶→稍后提醒…→结束对话→置顶 | 菜单新增「稍后提醒…」 |
| `a9-startup-window.test.ts` 夹具 | 本地模块白名单 | 增加两个新模块的直通加载 | `main.js` 新增两个模块 |

分组优先级（复审修复后，口径取自需求稿 FR-06 与 §2）：置顶 > 待处理（待审批、待回答，另含失败、中断、提醒到期）> 稍后提醒（已设待触发提醒，包括正在运行的对话，后台任务继续运行）> 运行中 > 活跃 > 已结束。已设提醒的行在任意分组都在行内可见文字里显示到期时间；立即唤醒后按置顶与当前运行状态归组。本轮没有再修改既有断言（运行中且无提醒的分组结果不变）。

夹具扩展（非断言）：收件箱夹具的 `forScope` 增加 4 个提醒方法，`root` 增加 `win7AgentInboxModel`。

其他必要的产品侧修正：`rowMenuLifecycle` 对运行中分组仍给出不可结束提示（A9-56 原语义），CSS 数字角标字号由 10px 改为 11px（既有字号下限断言）；两个受限运行时补齐新增的 6 个公开方法（既有「公共方法集一致」断言）。

## 6. 必需验证

1. `npm run verify:quick`
2. `npm run test:local -- --module state --module shell`
3. 对新增和受影响的测试文件逐个模块执行 `--test-file`
4. `npm run docs:check`、`git diff --check`
5. Electron 22 真实入口与托盘气泡无法在 Linux 开发机覆盖，记录为 `NOT_PERFORMED`，不得伪造。

## 7. 停止条件

新增依赖、原生模块、系统权限或配置；需要升级 `A9_SCHEMA_VERSION`；变更安全红线、审计、审批或进程权限语义；推送、发布、Win7 或门 A/B；同一类失败两轮后仍未解决（做最小诊断后报告）。

## 8. 验证记录

证据等级均为开发机（Linux，Node 20.17.0；非 Win7，非 Electron 22 实际入口）。

| 命令 | 结果 | 耗时 |
|---|---|---|
| `npm run verify:quick` | 通过：7 个模块编译，Shell 静态门含新增 3 个文件的 `node --check` | 11 s |
| `npm run test:local -- --module state --module shell` | 通过：State 34 套件 / 455 项；Shell 92 套件 / 1852 项通过、12 项跳过 | 91 s（Shell 72.6 s） |
| `--module state --test-file tests/a9-reminder-persistence.test.ts` | 通过：1 套件 / 19 项 | 2 s |
| `--module shell --test-file …`（新增 5 个、受影响 5 个，共 10 个文件） | 通过：10 套件 / 245 项 | 16 s |
| `npm run docs:check` | 通过：`{"ok":true,"checked_files":429,"task_files":96}`（首次因 README 中重复索引同一任务书失败，已改为只在表中索引一次） | |
| `git diff --check` | 通过：无输出，退出码 0 | |

日常集合按既有规则不运行 A9-39 验收评估器的逐行变异检查（约 90 s，`required fields reject absence and wrong types before comparison`），本任务未改动其夹具，状态为 `NOT_PERFORMED`。

首败记录（均已解决，保留原因）：
1. 首次 Shell 定向运行 264 项失败：`src/shell/office-lite/node_modules` 未安装（`emailjs-mime-codec` 缺失），与改动无关；对 office-lite 执行 `npm ci --ignore-scripts`（锁文件内依赖，`node_modules` 已被忽略）后消失。
2. State 新测试首次 1 项失败：把 Schema 版本读成 `PRAGMA user_version`（得到 0）；版本实际在 `a9_meta.schema_version`，测试改为读取该列并与 `A9_SCHEMA_VERSION` 比较。
3. Shell 既有测试 25 项失败（`a9-workbench-contract` 6 项、`a9-startup-window` 11 项、`a9-restricted-runtime` 3 项等）：见 §5；其中受限运行时缺少 6 个新公开方法、启动夹具缺少两个新模块、CSS 出现 10px 字号、运行中分组的菜单不再给出不可结束提示，均已按产品侧修正或夹具同步修复。
4. 新增运行时测试首次 6 项失败：探针把 `listConversations` 里用于推导活动状态的 `EXISTS(… a9_events …)` 当成正文读取（改为只统计首个 `FROM` 是历史表的语句，并保留对照用例证明探针能看见全量快照的正文读取）；`switchConversation` 实为 `activateConversation`；重启用例缺少 `openPersistence`。
5. `a9-startup-window` 新增接线用例首次失败暴露产品缺陷：`main.js` 在 `A9_ACTIONS` 缺失时读取 `CONVERSATION_REMIND_SET` 抛错；改为比较动作字符串字面量后通过。
6. 已知预存问题：基线 `8e8caa57` 上 `a9-batch2-contract` 的 `B2-A37-02 required fields…` 同样超过 60 s 不返回，属日常集合排除的慢检查，不是本任务引入。


## 9. 复审修复轮（独立审核 P0=0、P1=3、P2=8）

证据等级均为开发机（Linux，Node 20.17.0）。不新建分支，不推送。

| 编号 | 修复 | 位置 | 新增测试 |
|---|---|---|---|
| P1-1 | 运行中且设了提醒、没有待处理项的对话进入「稍后提醒」；待处理优先于稍后提醒；已设提醒的行在行内可见文字显示到期时间（运行中、待审批行也显示） | `renderer/a9-workbench.js` `classifyInbox`、`appendConversationRow` | `a9-workbench-contract.test.ts`：运行中 + 提醒进入稍后提醒并显示到期时间；运行中 + 提醒 + 待审批留在活跃区且显示到期时间；唤醒后回到运行中 |
| P1-2 | `markDue` 失败后该提醒按 60 秒退避，同一 id 退避窗口内只记一次诊断，不阻塞其他提醒 | `a9-reminder-service.js` | `a9-reminder-service.test.ts`：`SQLITE_READONLY` 恒抛，10 分钟假时间内重装次数和诊断数有界 |
| P1-3 | 通知中心同时识别 `needs_input` 与目录实际输出的 `waiting_input`；扫描与抑制共用同一判定 | `a9-notification-center.js` `attentionKind` | `a9-notification-center.test.ts`：`waiting_input` 驱动出 question，抑制与扫描一致 |
| P2-1 | 选择 ADR-0359：摘要路径的事件/运行聚合依赖问询配对语义，无法在不改变语义下去掉，故修正读取范围表述；ADR-0358 正文未改 | `docs/DECISIONS.md`、索引、本任务书、STATUS | 见 P2-2 |
| P2-2 | 探针检查每条语句涉及的全部表（含子查询）与返回列；等待状态单独覆盖；对照用例保留 | `a9-reminder-runtime.test.ts` | 同文件 |
| P2-3 | 设定新提醒时先丢弃该对话仍在 400 ms 合并窗口内的旧提醒 | `a9-notification-center.js` `forgetConversationReminders`、`main.js` | 通知中心单测 + 启动夹具顺序检查 |
| P2-4 | 扫描失败诊断同一错误码 60 秒内只记一次，恢复记一次 `A9_NOTIFY_SCAN_RECOVERED` | `a9-notification-center.js` | 通知中心单测 |
| P2-5 | 单次定时器不超过 60 秒，到点按墙钟重算剩余时间 | `a9-reminder-service.js` `SEGMENT_MS` | 服务单测：时钟前跳后在下一段触发；长等待按段重装 |
| P2-6 | 列表按到期时间排序；超过 512 条时只取最早的并加入持久化诊断 `A9_REMINDER_LIST_TRUNCATED`（快照诊断中可见，同码只保留一条） | `a9-persistence.ts` | State 测试：515 条，保留最早 512 条，截断诊断一条 |
| P2-7 | 补「空闲满 7 天仍留在活跃区并显示已完成；看过之后才结束」 | 测试 | `a9-workbench-contract.test.ts` |
| P2-8 | STATUS 中 A9-71 条目改为指向 A9-72；合并弹窗总数扣除被渲染层过滤的条目（主进程截断的条目仍计入）；提醒操作遇到忙或无范围时在行上显示原因 | `docs/STATUS.md`、`a9-workbench.js` | `a9-workbench-contract.test.ts` |

首败与证据：
1. P1-2 在旧服务上复现：同一假时钟脚本 1001 次循环，重装 1001 次、诊断 1001 条、假时间前进 0 ms（0 ms 空转）；修复后同样 1001 次循环对应假时间 60,000,000 ms，即每 60 秒一次。
2. 新增 P1-1 UI 用例首次失败是我的断言漏算了基础快照里已有提醒的 `a2`；改为期望 `['a2','a3','b2']`。随后一次失败是把自动「已查看」调用当成提醒调用，改为排除 `visit`。
3. 新增 P2-2 探针用例首次类型检查失败（better-sqlite3 声明里没有 `columns()`），改为 `any` 访问。
4. 新增启动夹具用例首次类型检查失败（`productMain` 只在夹具函数内），改为直接读取 `main.js` 路径；该次全量 Shell 运行因此 1 个套件无法编译，修正后重跑。
5. ADR-0359 初稿写成“最外层都是 a9_sessions”，与等待状态下的单 id 查询不符；已改写，并增加有待审批项时的探针用例证明只读取单 id、不返回载荷列。

复审修复后的验证（开发机）：

| 命令 | 结果 | 耗时 |
|---|---|---|
| `npm run verify:quick` | 通过：7 个模块 | 10 s |
| `npm run test:local -- --module state --module shell` | 通过：State 34 套件 / 456 项；Shell 92 套件 / 1862 项通过、12 项跳过 | 85 s |
| `--module state --test-file tests/a9-reminder-persistence.test.ts` | 通过：1 套件 / 20 项 | 3 s |
| `--module shell --test-file …`（与首轮相同的 10 个文件） | 通过：10 套件 / 255 项 | 16 s |
| `npm run docs:check` | `{"ok":true,"checked_files":429,"task_files":96}` | – |
| `git diff --check` | 通过，退出码 0 | – |

A9-39 逐行变异慢检查仍按日常集合规则 `NOT_PERFORMED`。ADR-0359 所述聚合成本在大数据量下的耗时未做基准：`NOT_PERFORMED`。

### 9.1 第二轮独立审核（2026-11-22 UTC）

第二轮独立审核结论为 **P0=0、P1=0、P2=7，建议合入**，绑定提交 `82ccde5`，证据等级为开发机（Linux，Node 20.17.0）。审核未修改任何被跟踪文件。

第一轮 3 项 P1 与 8 项 P2 全部判定关闭。P1-1 的新用例已由审核在临时副本中对 `c21981a` 的旧实现实测失败，判别力不再是 `UNKNOWN`。

本轮由编排器执行的文档与注释修正：

| 项 | 修正 | 位置 |
|---|---|---|
| P2-1 | 摘要路径注释改为与 ADR-0359 一致：不读事实载荷、检查点、时间线、消息与工具结果，但仍执行有界聚合，且不声明与历史长度无关 | `src/shell/product/a9-agent-runtime.js` |
| P2-1 | 用例标题去掉「read no conversation bodies」的不实表述 | `a9-reminder-runtime.test.ts` |
| P2-2 | 新增 ADR-0360，记录分组优先级与 60 秒调度分段，并登记索引；ADR-0358、ADR-0359 正文未改 | `docs/DECISIONS.md`、`docs/DECISIONS_INDEX.md` |
| P2-7 | 服务注释去掉不存在的 `recorded` 字段 | `src/shell/product/a9-reminder-service.js` |

保留不修的 P2（记录为已知限制）：

1. 窄宽度与 125% DPI 下「待审批 · 提醒 明天 09:00」的外观为 `UNKNOWN`，需真实渲染或 Win7 实机核对。
2. 提醒列表取 512 条窗口；活跃会话超过 512 条且大量到期未确认时，更晚的待触发提醒可能进不了窗口。该场景需要超过 512 个带提醒的活跃会话。
3. 探针正则不覆盖逗号连接与带库名前缀的表，返回列只按 3 个列名匹配；等待问询路径只有单 id 断言。
4. `markDue` 或扫描持续失败时，诊断速率有界但总量无上限；诊断缓冲区满 32 条时新条目被丢弃。
5. 截断诊断写入后不随恢复清除。

## 10. 未执行项与已知限制

| 项目 | 状态 |
|---|---|
| Win7/Win10 实机（最小化托盘气泡、125% DPI、重启补报、NTFS 句柄） | NOT_PERFORMED |
| Electron 22 真实入口与 `Tray.displayBalloon` | NOT_PERFORMED：Linux 开发机无 Windows 托盘，仅用假托盘覆盖调用形状、文案和销毁时机 |
| 内嵌 16×16 托盘图标在 Win7 的显示 | NOT_PERFORMED |
| 打包、门 A/B、推送、发布 | NOT_PERFORMED |

已知限制：
- 主进程每 2 秒扫描一次目录摘要来发现新待审批和待回答，开销随驻留工作区数线性增长（已是有界摘要）。
- 首次扫描和首次出现的工作区只建立基线，启动前已经在等待的审批不会补发通知（左栏和待处理列表仍显示）。
- 未驻留工作区的到期提醒只出现在待处理列表，打开时才可清除。
- 设置提醒时，该对话当前已在等待的审批或问询视为已通知。
- 关窗后的托盘常驻和系统级定时不在本任务范围内。
- 主线编号映射见 §11。

## 11. 主线集成与验证

本轮以 8ec0174b… 为基线合并 76affa21…。A9-71 交接提交 8e8caa57… 为功能分支祖先。
主线采用 ADR-0358、ADR-0359、ADR-0360。对应原功能分支的 ADR-0347、ADR-0348、ADR-0349，原 Accepted 正文保留。

组合保持 SQLite Schema 4、IPC 9、同目录单写槽位、会话来源与持久化锁不变量。提醒与托管进程终态仍按各自的完整身份处理。
最短链路使用 Electron 22、回环 SSE 与真实 SQLite，从界面验证同目录只读并行、单会话停止和释放后升级。
受影响回归覆盖 Phase C 锁处置、问询恢复和提醒通知。开发机验证结果如下。

| 验证 | 结果 |
|---|---|
| Node 20.17.0 / ABI 115 编译及静态门 | 七模块通过 |
| State 和 Shell 日常集合 | State 677 项通过。Shell 2205 项通过，12 项按日常入口规则排除 |
| 受影响的 Core、Workspace 定向回归 | Agent Loop 35 项，Workspace Service 16 项通过 |
| Electron 22.3.27 / ABI 110 真入口 | 同目录 6 项、跨目录及重启 10 项、提醒 4 项通过。真实 SQLite 3.43.1 完整性为 `ok`，活动轮次、任务和运行均为 0，工作区锁为 0 |
| 跨分支 ADR、文档与差异检查 | 通过 |

修正了 SQLite 会话列表漏读模式覆盖，以及快照重复查询造成的缓存回归。确认归属的恢复会话可以查看和处置，未知归属或未确认结算仍阻断切换与写入。审批留痕继续在 Core 校验后、动作执行前落库。三条 Electron 运行均正常退出，提醒运行发起 0 个模型请求。

首败、复跑与合并提交绑定见主工作区 `outputs/a9-71/main-integration-8ec0174b-76affa21/RESULT.json`。

历史 76affa21… / ZIP 5dbfe806… 在 Win7 DEV_CHANNEL 运行 a972-win7-r7，19/19 通过且正常退出。
原报告为主工作区 outputs/win7-dev/runs/a972r7c/controller.json。当前集成提交的 Win7、打包、正式门 A/B、推送与发布为 NOT_PERFORMED。
