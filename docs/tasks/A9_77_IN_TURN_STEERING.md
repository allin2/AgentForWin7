# A9-77 — 运行中补充本轮

```text
Status: APPROVED_FOR_IMPLEMENTATION
Task Type: PRODUCT_EXPERIENCE
Target Branch: dev/a9-turn-steering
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
