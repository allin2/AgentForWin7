# A9-72 — 左栏摘要、收件箱分组、稍后提醒与通知

```text
Status: APPROVED_FOR_IMPLEMENTATION
Task Type: PRODUCT_EXPERIENCE
Target Branch: box/a9-72-inbox-reminders
Source Baseline: 8e8caa57
Phase-Gate: A9_72_DEVELOPER_VERIFIED
Win7-Validation: NOT_PERFORMED
Decision: ADR-0347（Accepted）
```

## 1. 结论与目标

负责人授权在分支 `box/a9-72-inbox-reminders`（起点 A9-71 独立复审通过的 `8e8caa57`）实现 **A9-72**：左栏有界摘要与历史首屏、跨工作区收件箱、稍后提醒和统一通知，需求见[收件箱与同目录多对话需求 §1、§2、§4](../plans/A9_INBOX_REMINDERS_AND_SAME_WORKSPACE_CONVERSATIONS.md)，决定见 **ADR-0347**。授权范围为设计、实现、普通 bug 修复、开发机验证和本地提交；不含推送、Win7/Win10 实机、打包与门 A/B。

## 2. 交付范围

| 编号 | 交付项 | 要点 |
|---|---|---|
| A | 左栏有界摘要与历史首屏 | 左栏刷新只读 `getDirectorySummary()`，不读其他目录对话正文；打开对话只加载目标对话的历史首屏；工作区身份核对改用 `getActiveConversationId()`。 |
| B | 收件箱与撰写区（FR-01～04、FR-12） | 默认跨工作区收件箱，可切「按工作区」并记住选择；组可折叠，组头显示待处理数并可在该目录新建对话；置顶、活跃、运行中、稍后提醒、已结束、归档入口；待审批/待回答优先并可定位原卡片；未读结果在实际显示或手动整理前保留；切换排列和后台对话回到活跃区时保留当前对话、草稿和焦点；撰写区始终标明「可写」或「只读并行」并可跳到写槽位占用者。 |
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
| State | `src/state/src/a9-persistence.ts`、`index.ts`：`setConversationReminder`、`clearConversationReminder`（cancel/wake/ack）、`markConversationReminderDue/Notified`、`listConversationReminders`、`getConversationAttentionKey` | `src/state/tests/a9-reminder-persistence.test.ts`（19 项） |
| 运行时与登记 | `a9-agent-runtime.js`（`getDirectorySummary`、提醒更新、受限运行时拒绝实现）、`a9-workspace-registry.js`（摘要目录、`dueReminders`、`reminderRecords`、`onPersistenceReady`） | `tests/product/a9-reminder-runtime.test.ts`（19 项，真实 SQLite，含正文读取探针） |
| IPC 与预加载 | `a9-product-ipc.js`（4 个动作、`dueReminders`、`onReminderChanged`）、`preload.js`（4 个绑定方法、`onA9Notification`） | `tests/product/a9-reminder-runtime.test.ts`、`a9-preload-capability.test.ts`（新增 2 项） |
| 调度与通知 | `a9-reminder-service.js`、`a9-notification-center.js`、`main.js`（接线、托盘、`powerMonitor`） | `a9-reminder-service.test.ts`（10 项）、`a9-notification-center.test.ts`（13 项）、`a9-startup-window.test.ts`（新增 1 项） |
| Renderer | `renderer/a9-inbox-model.js`（纯函数）、`a9-workbench.js/.css`、`workbench.html` | `a9-inbox-model.test.ts`（9 项）、`a9-workbench-contract.test.ts`（新增 13 项） |

## 5. 已改动的既有断言

仅在结构或文案确实改变时修改，原因均为本任务的需求变更：

| 文件 | 原断言 | 新断言 | 原因 |
|---|---|---|---|
| `a9-workbench-contract.test.ts` A9-52 收件箱 | 组头 `['活跃3','已结束1']`，行顺序 待审批、运行中、空闲 | `['活跃2','运行中1','已结束1']`，行顺序 待审批、空闲、运行中；`rows[2]` 为当前行、`rows[1].disabled` | FR-02：未置顶运行中对话进入「运行中」组 |
| 同文件 A9-54 分组 | `'live-running': 'active'` | `'live-running': 'running'` | 同上 |
| 同文件 A9-56 行菜单 | `{活跃:['b1','a1','b2','a2'], 已结束:[…]}` | `{活跃:['b1','b2','a2'], 运行中:['a1'], 已结束:[…]}` | 同上 |
| 同文件 A9-56 视口与键盘 | 方向键 置顶→结束对话→置顶 | 置顶→稍后提醒…→结束对话→置顶 | 菜单新增「稍后提醒…」 |
| `a9-startup-window.test.ts` 夹具 | 本地模块白名单 | 增加两个新模块的直通加载 | `main.js` 新增两个模块 |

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


## 9. 未执行项与已知限制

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
- ADR 编号：本分支最高为 ADR-0340，`main` 已用到 ADR-0346；合入时若 ADR-0347 被占用则顺延并同步本文与索引。
