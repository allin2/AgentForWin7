# A9-77 — 运行中补充本轮

```text
Status: APPROVED_FOR_IMPLEMENTATION
Task Type: PRODUCT_EXPERIENCE
Target Branch: main (merged from dev/a9-turn-steering -> dev/a9-turn-steering-r2 @ 2699980a76bc48f777d48f4a8a72df6c25aa590c)
Source Baseline: f2ee0f7a08517495d687d42442e359592bfdbeac
Phase-Gate: A9_77_DEVELOPER_VERIFIED
Win7-Validation: NOT_PERFORMED
```

负责人确认同一轮打断旧计划并重排剩余步骤，回复「就做这个」。

- 运行中用「补充本轮」发送文本。发往当前工作区、会话和轮次，每轮累计 8000 字符，同一时间一条待生效。
- 已开始的工具动作完成后，废弃旧模型决策中未分派的动作，并保持工具调用和回执配对。下一次模型请求使用本轮补充，保留已完成事实和轮次的预算、权限、审批及写锁。
- 待生效和已生效分别显示，已生效附模型步骤。未应用的输入不会在重启或下一轮发送。适用时既有恢复事实包含已应用的补充。
- IPC 9 增量动作与现有脱敏审计事件落库，保持 SQLite Schema 4。队列、问询回复和批准仍使用各自入口。
- 先验证前端、Preload、IPC、Core 和真实 SQLite 的现有入口。反例覆盖旧模型回复、同批尾部工具、错会话/错轮次、停止及审计失败，健康对照覆盖原队列和正常 Turn。证据边界为开发机，Win7、发布和正式门不在本轮范围。
- 身份、审计、权限或轮次生命周期有问题时停止依赖动作，保留失败证据。原工作树改动由独立工作树隔离。

## 开发机结果

- Mac Node 20.17.0 / ABI 115 的定向日常集合通过，Core 995 项、State 708 项、Shell 2251 项。Shell 原有日常排除 12 项为 `NOT_PERFORMED`。首轮 Shell 发现受限运行态映射缺项和现有 VM 夹具需要同步，修正后通过。
- Mac Electron 22.3.27 / Node 16.17.1 / SQLite 3.43.1 的真实工作台在 780×620 下完成验证。首个文件已写入，在同一轮第 3 步应用补充。旧回复中的后续写入被跳过，修订计划出现在工作台，新要求写入结果文件。实际 SQLite 完整性正常，活动任务、轮次、运行和锁均为 0。模型仅回环夹具，外部请求 0。
- 基线为 `f2ee0f7a…` 加本工作树差异。实际加载的产品与编译输出哈希、运行身份和收尾在 `outputs/a9-77/steering-electron-r3/RESULT.json`。打包、Win7 实机、正式门 A/B 和发布为 `NOT_PERFORMED`。

## 复核修复

负责人指令「进行修复」覆盖复核中的 3 项 P1 与 1 项 P2。适用合同见 [ADR-0368](../DECISIONS.md#adr-0368-a9-77-补充审计失败审批恢复与持久化)。

- 原轮的补充接收审计写入失败后，旧模型回复不能派发工具。验证使用真实 SQLite 的拒写触发器，观察原轮、后续调用与工作区文件。Core 另验证 Shell 基线冻结期间的取消。
- 运行中的审批恢复在决定和事件落库后开放补充。验证审批挂起时拒绝、拒绝审批后在同一轮成功补充、重复审批返回在途状态。
- 已应用内容在重开工作区时进入原轮的 Provider 上下文。验证同端点恢复、换端点隔离、清理旧事件后恢复，以及 SQLite 事实写入失败时回滚应用事件。
- 显式继续和重启问询恢复保留按顺序应用的补充。验证单轮 8000 字符、跨轮累计 13000 字符、剩余 3000 字符的接收边界。
- 原实现的 5 个反例复现记录在 `outputs/a9-77/review-repair-red.log`。审批反例的旧回复写入记录在 `outputs/a9-77/review-repair-approval-red.log`。原复核和首轮开发机证据保留。
- 同一组 5 个反例及 62 个对照通过，结果见 `outputs/a9-77/review-repair-green.log`。扩展后的开发机日常回归共通过 3961 项，Core 996、State 709、Shell 2256。Shell 的 12 项日常排除为 `NOT_PERFORMED`。结果见 `outputs/a9-77/review-repair-daily.log`。
- Mac Electron 22.3.27、Node 16.17.1 / ABI 110 的工作台通过同轮补充正常路径，SQLite 完整性正常，活动任务、轮次、运行及锁均为 0。结果及加载文件哈希见 `outputs/a9-77/steering-electron-repair-r1/RESULT.json`。
- 修复证据绑定 `f2ee0f7a…` 加 `dev/a9-turn-steering` 的本地差异。该差异待合入。打包、Win7 实机、正式门 A/B 和发布为 `NOT_PERFORMED`。

## 云端接续

从私有 Staging 的 `dev/a9-turn-steering` 检出本分支。用于复现的源码提交为 `2985c1701776b0c20cd2ea96c953d4fec2f65496`，父提交为 `f2ee0f7a08517495d687d42442e359592bfdbeac`。复审输入中，原跟踪差异的 SHA-256 为 `dd2777c54b80425e686c8b4bf726c35345593ad131829b6672883fe6cf305e84`，当时未跟踪的任务书 SHA-256 为 `afdc50c28f5f5b4cbbc306a42973d6053cec66076f61e1b840fa4cd123a6cb27`。

开发机独立复审结论为 `FAIL`（P0 0 项，P1 0 项，P2 2 项）。原三项 P1 已闭环，覆盖接收审计拒写、同端点重开恢复及审批后重新开放。跨轮恢复已带入有序文本和未知副作用事实，仍有下列两项待修。

1. **脱敏后继续原任务返还已用额度。** [Shell 接收](../../src/shell/product/a9-agent-runtime.js#L3477) 按原文和脱敏文本中较长者计量。[State 恢复](../../src/state/src/a9-persistence.ts#L1925) 重新按脱敏文本长度计算。真实 SQLite 探针中，两轮各计入 8000 字符。第二轮脱敏后保留 56 字符。第三轮显式继续时余量显示 7944 字符，且接受了新补充。验证时让接收和恢复沿用同一持久化计数。覆盖每轮 8000、每任务 16000、旧格式兼容以及不保存原始敏感文本。
2. **切换对话后，已接收的补充重新载入草稿。** [切换流程](../../src/shell/product/renderer/a9-workbench.js#L4005) 先保存输入并更新视图代际。[补充回执](../../src/shell/product/renderer/a9-workbench.js#L4692) 在代际变化后跳过清稿。Renderer 延迟回执探针确认原对话重新载入已接收文本。验证时保留另一会话草稿、发送后新增的编辑和 IPC 失败时的原草稿。成功回执只消费原工作区、会话中对应的草稿版本。

对同一反例先验证上述源码提交失败，再验证修复通过。使用隔离临时夹具，复跑受影响的 State、Shell 定向用例。按 ADR-0368 保留权限、审批、写槽、Provider 输入预算及无自动重放约束。交回修复提交和红绿证据做独立复审。

### 开发机证据摘录

原始记录在本机 `outputs/a9-77/`，以下为交接用摘录与校验值。独立复审在隔离目录复跑现有定向测试 247 项，并用真实 SQLite 与 Renderer 延迟回执探针复现上述两项。Mac Electron 正常路径为复用证据。

| 记录 | 结果 | 原文件 SHA-256 |
| --- | --- | --- |
| `review-repair-red.log` | 原实现 5 项失败、62 项通过 | `387172442a8ca102cfa71de50e64bf349abf9b3b5d4ea9b890b06212cf0451e9` |
| `review-repair-approval-red.log` | 原审批恢复入口拒绝同轮补充，旧回复仍写入文件 | `b72bb7448be3e498161a462f56b04b5e3e84a31df57acc2b90acdc72a7a817e4` |
| `review-repair-green.log` | 67 项通过 | `1c7490be4b8a4dbe2630341b78d633fd1934a51f0efaafb4aa5fc669af47c8af` |
| `review-repair-daily.log` | 3961 项通过、12 项日常排除 | `a44538b6de7a9a1ccc3de04f597bae06b2682437f6bb1101b66de8296b0024ce` |
| `steering-electron-repair-r1/RESULT.json` | Mac Electron 22.3.27 同轮补充通过，SQLite 完整性正常，活动任务、轮次、运行和锁均为 0 | `2dfd21e670f9766a2490f44dd0b9edd103991083599cdc24892e57a8560b5118` |

本轮交接的范围是独立开发分支。真实 Provider、Win7、打包和正式门 A/B 为 `NOT_PERFORMED`。

## 云端 P2 修复

两项 P2 已在 Linux 开发机修复，待独立复审。适用合同见 [ADR-0369](../DECISIONS.md#adr-0369-a9-77-补充接收计量的持久化与草稿消费)。基线为交接提交 `099109b5…`，源码与 `2985c170…` 相同。

1. **接收计量跨轮保持一致。** Shell 把接收时的计量写入应用审计。State 在同一事务中把脱敏文本和计量存入 `schemaVersion: 2` 的轮次记录。显式继续和重启问询按恢复的计量扣减任务余量。旧记录无法还原计量，恢复时只带入文本，此后本任务关闭补充。
2. **成功回执只消费原草稿版本。** Renderer 按工作区和会话记录发送时的草稿。原会话可见时立即清空，否则在再次载入原会话草稿时消费。发送后的编辑、其他会话草稿以及失败或结果未知的原草稿均保留。

反例与验证：

- 旧源码用同一组最终测试复跑，State 3 项失败，Shell 7 项失败。显式继续恢复 7965 字符余量并接受新补充。重启问询余量为 7966，应为 3000。旧格式恢复缺少计量标记。Renderer 回到原会话后重新出现已接收文本，发送后重新输入的同一文字被清空，切换失败后回执不清稿。另有 1 项为审计事件新增 `meteredChars` 的期望。
- 修复后同一组 State 28 项、Shell 99 项通过。覆盖每轮 8000 与每任务 16000 的精确边界、非法计量拒写、拒写审计时不留事实和计量、未生效补充不跨轮计入，以及数据库中不含原始秘密。原三项 P1 的健康对照通过，包括接收审计中止、换端点隔离和审批后同轮补充。
- Linux Node 20.17.0 的日常集合通过，State 713 项，Shell 2267 项。Shell 的 12 项日常排除为 `NOT_PERFORMED`。Core 源码未改，未复跑。
- 证据等级：State 与 Shell 为真实 SQLite 和本地回环 Provider。显式继续经 Shell Runtime 入口调用 `steerTurn`，重启问询经 IPC 9。Renderer 为完整产品脚本加作用域 preload 替身，回执时序由夹具控制。

| 记录（本机 `outputs/a9-77/cloud-p2/`） | 结果 | SHA-256 |
| --- | --- | --- |
| `red-final-state.log` | 旧源码 3 项失败、25 项通过 | `07cff55da49f671ab5ab9eee17bbc4c9a5e9709aa0b3212fded8060a29bfea2b` |
| `red-final-shell.log` | 旧源码 7 项失败、92 项通过 | `2f1986f29215cdf217f1983d530a84b78d74f08e7d7fb374a397cb8740b69817` |
| `green-final-state.log` | 28 项通过 | `0800088cc0953db430f175408224517992925cdf598af72cf2d51761ace89818` |
| `green-final-shell.log` | 99 项通过 | `e9f62a2994b24f7022ed77b94b55c2fe939730cbd1566872d4a89430a58a7708` |
| `daily-state-shell.log` | State 713 项、Shell 2267 项通过，12 项日常排除 | `7b3ff6fe95b3938138c55c736f6411d9911c35d57adaeecea11051b0a06df7f7` |

已接收回执后、回到原会话前若重启应用，原会话草稿仍显示已发送文本。文本不会被重放或再次发送。Electron 工作台、打包、Win7 实机、正式门 A/B 和发布为 `NOT_PERFORMED`。

## 云端 P2 第二轮修复

GPT‑6.2 Sol 对 `82d77d2a…` 的独立复审结论为开发机 FAIL，P0 与 P1 为 0，P2 为 1。原两项 P2 和三项 P1 均为 PASS。本轮在 `dev/a9-turn-steering-r2` 上从 `82d77d2a…` 修复唯一遗留的 P2，待独立复审。

- **问题。** 在原会话 A 保存草稿并发送补充，回执到达前打开同工作区的归档会话 D 只读查看。回执成功后返回执行对话，A 的草稿没有保存为空，重新载入仍显示已发送的文本。只读查看仍绑定 A，回执清空了隐藏的输入框，但保存被只读守卫跳过。返回时没有补做保存。
- **修复。** 只读查看期间收到的成功回执既不改动输入框，也不发起写入，满足 A9-57 只读零写。退出只读查看时，如果执行作用域不变，就按原工作区、会话和草稿版本清空并保存空草稿。点「返回执行对话」、点执行行、点同工作区其他会话切换、跨工作区切换都走这条路径，保存都在切换请求之前，落在 A 自己的作用域。测试覆盖前两种入口和跨工作区切换，同工作区切换与跨工作区共用同一退出调用，未单独加测。执行作用域本身变化导致的退出不在退出时写入，等再次载入 A 的草稿时消费，与常规切换一致。发送后的编辑、失败或结果未知的回执以及其他会话草稿仍保留。

反例与验证（Linux Node 20.17.0 / ABI 115）：

- 新增 6 项 Renderer 反例：两种返回入口、拒绝与结果未知两种回执、跨工作区切换、执行作用域变化。`82d77d2a…` 源码上两种返回入口失败：只读期间输入框被清空，返回后未保存空草稿。复审探针在旧源码上同样失败，观测为 `savedOnReturn: 0`，`persistedA` 与 `reloadedA` 仍为已发送文本，`draftB` 保留。
- 修复后 `a9-browse-workbench` 35 项通过，复审探针 35 项通过。`test:local --module shell` 以四个指定文件 `a9-task-continue`、`a9-multiworkspace`、`a9-browse-workbench`、`a9-workbench-contract` 运行，含设计静态门、各模块编译与 Shell lint，203 项通过。涉及草稿、补充或 `saveDraft` 的 18 个 Shell 测试文件 1094 项通过，包括 A9-57 只读零写、未保存草稿返回后保存、常规 A→B→A 切换、发送后编辑或重输相同文字、失败回执和其他工作区草稿。
- State、Core 和 IPC 未改，未复跑。Shell 全量日常集合、Electron 工作台、打包、Win7 实机、正式门 A/B 和发布为 `NOT_PERFORMED`。

| 记录（本机 `outputs/a9-77/cloud-p2-r2/`） | 结果 | SHA-256 |
| --- | --- | --- |
| `red-82d77d2.log` | 旧源码 2 项失败、33 项通过 | `3048686072a88eddf81bac6b1db1b6d42b1fbe1a97e4b9122ff04086ac2f6363` |
| `red-82d77d2-review-probe.log` | 复审探针在旧源码上 1 项失败、34 项通过 | `426663caf7cb9c3472af081faf5353ef77607824ff708662528957b8782c21f7` |
| `green-browse.log` | 35 项通过 | `005cd5c3956d70ada48166202b2233fff30de0428c6b7bd72fba918c6e9e7398` |
| `green-review-probe.log` | 复审探针 35 项通过 | `decc8f0643313613c13d92f927efcd0a41c70d8b63d652d5e2b64176c5d5514a` |
| `green-verify-shell.log` | 静态门、编译、lint 与四个指定文件 203 项通过 | `c18c07d34e507bf55a5bd11d075a26d30b506e92faf9aba52a23ec719a87006d` |
| `green-shell-draft-related.log` | 18 个文件 1094 项通过 | `68f464d148c10864fdb693baf39edc00867928bc60351fa1d77b2666ce0bd295` |

### 独立复审闭环与合入

GPT‑6.2 Sol XHigh 对 `2699980a76bc48f777d48f4a8a72df6c25aa590c` 的第二轮独立只读复审结论为开发机 **PASS**（P0 0 项，P1 0 项，P2 0 项）：复验了父提交 `82d77d2a…` 上只读查看期间回执未清空保存的反例及本轮所有退出路径（返回按钮、点击执行行、从 D 直切同工作区 B、跨工作区切换、作用域变化与失败/未知回执边界），四个指定 Shell 文件 203/203 通过；P2-1 额度与原三项 P1 由同字节 `a9-persistence.ts`、`a9-agent-runtime.js` 的第一轮直接探针及本轮 Shell 回归共同覆盖。随后经 Claude Opus 5.5 High 合并前审查与开发机 7 模块验证并入 `main`（私有 Staging）。Win7 实机、打包、正式门 A/B 与公开推送均为 `NOT_PERFORMED`。
