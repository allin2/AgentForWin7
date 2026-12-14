# 日常开发与交付入口

授权与当前结果分别见 [任务索引](../docs/tasks/README.md) 和 [STATUS](../docs/STATUS.md)。
在已确认需求/版本范围内连续开发、修复和验证（ADR-0290）。主 agent 默认直接完成。

## 本地构建与验证

要求现有各模块依赖可用。开发机 Node 以 `.nvmrc` 为准（20.17.0，先 `nvm use`）；产品随包 Electron 22 / Node 16.17.1，开发机通过不代表 Win7 通过。
根目录 better-sqlite3 按该 Node ABI 编译。运行 State 或 Shell 测试前检查该原生模块能否加载。

```sh
# 最窄有效反馈：模块名 + 模块内真实测试路径。先构建依赖闭包，再测当前输出。
npm run test:local -- --module gateway --test-file tests/a9-r3-external-changes.test.ts
npm run test:local -- --module runner
# 多模块变化可重复 --module；--test-file 只接受单个模块，可重复指定文件。
npm run test:local -- --module core --module gateway
npm run test:local               # 7 模块日常集合
node scripts/verify_integration.mjs --daily --runtime electron-node
npm run verify:quick             # 编译与静态门，不跑测试
npm test                        # 集成完整回归
npm run docs:check              # 文档改动
npm run verify:tools             # 入口/文档工具变化；前置：src/runner 依赖已安装
npm run verify:release           # 打包工具变化或发布准备
```

## PR 离线预检与开发机证据

```sh
nvm use
npm run verify:pr
npm run verify:pr -- --plan-only --base staging/main
npm --silent run verify:pr -- --json --peer staging/feature-a --peer staging/feature-b
npm --silent run verify:pr -- --execute --json --base staging/main --evidence-dir outputs/verify-pr
```

默认只读计划，不构建、不运行测试、不写报告。基线固定为本机 `refs/remotes/staging/main`，
公开仓须显式传 `--base origin/main`。可用本地分支、远端跟踪引用或完整提交号。入口不 fetch，
远端新鲜度为 UNKNOWN。计划合并共同祖先到 HEAD、暂存区、未暂存和非忽略未跟踪四组路径。
自动比较 staging 跟踪分支和有效工作树，按各自共同祖先到基线的第一父链距离筛选（最多 32），
更旧工作树只检查脏差异。重复 `--peer` 会改为只比较指定快照，不限距离。
路径交集和并行 ADR 撞号用于协调，自动合并结果为 UNKNOWN。当前与基线新增同号异文、
已接受正文被改删或当前 ADR 索引错误会失败。仅在实际扫描范围内解读结果。

普通 Markdown 说明更新只查空白及文档。对 `docs/` 变化，离线扫描发布脚本与各模块测试里的
路径字面量和同一文件内的拼接片段，追加工具与发布检查或相应模块的宿主及 Electron 日常检查。
扫描不能推断任意运行时生成的路径。未命中消费者的删除、改名及非 Markdown 资产会扩大范围，
其中 `docs/status/latest-validation.json` 的普通更新由文档检查覆盖。
源码按模块依赖反查消费者，再由原集成入口构建依赖并运行宿主和 Electron。
单模块普通测试可按文件收窄。验证器、依赖和打包输入会扩大范围，未知改动列出专项缺口。
工具目录审计记录静态估算，未设置新预算。全量宿主覆盖慢项，日常排除、原生 ABI 排除和发布规则
认可的跳过逐项记 NOT_PERFORMED。缺失用例数为 UNKNOWN。首次失败后停止派发。

执行要求工作树干净且存在已提交差异，Node 20.17.0 / ABI 115，按计划备齐现有依赖。
同一工作树独占 `outputs/verify-pr/.running`。冲突返回 `RUN_LOCKED`，异常强杀后须人工核对归属及进程再处理。
进度和 15 秒静默心跳写 stderr。每轮仅检查自己的临时根，记录命令退出后的残留并清理，
无法归因绕开临时环境的写入。JSON 模式请配合 npm 的 `--silent`，stdout 仅一份 JSON。
默认在 `outputs/verify-pr/<完整 HEAD>/<run UUID>/` 一次发布 `pr-evidence.json` 和
`pr-evidence.md`。自定义父目录只允许已忽略 outputs 子目录或仓库外独立目录。
Markdown 含 JSON 原始字节 SHA-256，终端 receipt 含两份摘要。摘要用于复核，非签名。
报告含本地协作引用，公开前须审阅。开发机结果不签发 Win7 或正式门结论。

退出码 0 表示计划生成成功（验证 NOT_PERFORMED）或所选检查通过，1 表示违约、缺口、
子命令失败、残留或漂移，2 表示参数、Git、环境、占用或证据发布阻塞。取消返回 130 或 143。

## Agent Harness 辅助脚本

原生 Node.js ESM，无外部依赖；Token 一律按 `src/core/src/token-estimator.ts` 的保守 UTF-8 口径估算（`scripts/lib/token_estimate.mjs`）。

```sh
# 上下文投影：只取任务相关的 AGENTS §1/§4/§5、WIN7_CONSTRAINTS 高相关小节、DECISIONS_INDEX 相关 ADR，默认 <= 2000 Token
node scripts/context_project.mjs --task A9_42 --module office --topic gbk,unc-path [--budget 2000] [--json] [--output <file>]
node scripts/test_context_project.mjs
# 工具面 Token 审计：读取 src/core/dist（先 npm --prefix src/core run build）
node scripts/audit_tool_tokens.mjs [--json] [--baseline <旧报告.json>] [--max-total N] [--max-tool N]
node scripts/test_audit_tool_tokens.mjs
```

`verify:release` 执行当前发布规则检查。单独运行前，用 `npm run build` 生成当前源码的 `dist`，并确认根目录的 better-sqlite3 可在开发机 Node 中加载。
按 A9-43 D4，11 项历史回放在缺归档时记为 `NOT_PERFORMED`。
恢复归档后设置 `A9_WIN10_ARCHIVE_ROOT` 为绝对路径；回放入口按原尺寸与 SHA-256 核验文件。
两项旧 RC 包检查在包缺失时记为 `NOT_PERFORMED`；三项 Windows PowerShell 检查在非 Windows 开发机记同一状态。
总入口只允许准确用例名及原因匹配的上述未执行项。未知跳过、重复跳过、原因变化、TODO 或计数矛盾均失败。
汇总保留真实 `pass`、`skipped` 计数及逐项 `not_performed` 明细。开发机入口 PASS 不代表这些未执行项通过，也不代表 Win7 验收。

`test:local` 复用 verify_integration。入口退出时清理本轮临时夹具，失败诊断通过标准输出和退出码回收。Jest 转换缓存保存在本轮目录之外。
Electron Node 兼容门禁校验 Electron 22.3.27、Node 16.17.1 与模块 ABI 110。
State 和 Shell 原生 SQLite 测试按文件或模块记录 `NOT_PERFORMED`。详见 ADR-0381。
模块清单、`dist` 依赖与构建顺序只在 `scripts/lib/module_graph.mjs` 维护。每次 build/test 前的 design-guards 静态扫描兄弟模块引用。
扫描覆盖 tsc 在 `src/**` 下编译的全部后缀（`.ts`/`.tsx`/`.mts`/`.cts` 及 `.d.*`）和 `.js`/`.jsx`/`.cjs`/`.mjs`。
扫描用各模块已锁定的 TypeScript（`~5.3.3`，只在开发机与 CI 使用，不进入产品包）解析为 AST，再读取字符串与模板静态头。注释、正则、除法和换行规则由编译器判定，本仓库不再维护手写词法状态机。
解析器按顺序查找：被扫描仓库与本仓库的 `node_modules/typescript`、`src/runner/node_modules/typescript`、其余 `src/<模块>/node_modules/typescript`，最后是 Node 默认解析。
全部缺失时报 `MODULE_GRAPH_TYPESCRIPT_MISSING` 并失败，不放行构建；先执行 `npm ci --prefix src/runner`。已安装但损坏的副本直接报错，不跳过。
`.ts`/`.mts`/`.cts` 按 TypeScript、`.tsx` 按 TSX、其余按 JavaScript 解析；`.mjs`/`.mts` 固定为模块。
文件有语法错误，或 JavaScript 中出现编译器读作比较、引擎读作注释的 `a <!--b` 时，报 `unreadable-source` 并失败。八进制转义与八进制数字不算语法错误。
带标签模板的非法转义不报错，`String.raw` 等标签另按原始文本检查。行号按 LF、CRLF、孤立 CR 计算。
`import`、`export … from`、`import x = require()`、`import('…')` 类型、`import()`、`require()`、`require.resolve()`、`module.require()`（含括号、类型断言/`satisfies`/`!`、索引访问与 `String.raw` 实参）的说明符记为 `module`，其他相对路径字面量记为 `path`，两类都检查。历轮反例见 `test_module_graph.mjs`。
`\` 视为分隔符，`./`、`..` 按 POSIX 折叠后，按大小写不敏感匹配判断是否落入兄弟 `src/<模块>/`；三类入口按各自语义区分解析：裸工作区包名（`@win7-agent/<模块>` 及子路径）在 `exports` 非 `null` 时按区分 CJS/ESM 语境的条件声明顺序命中终止、有效 `./` 数组目标校验、大小写精确键与单 `*` 且至少 1 字符并字面插入捕获串的通配符解析，未设 `exports` 或顶层 `exports: null` 时回退 `main`/`module`/`types`/`typings` 与子路径；语境按语法判定，`require`/`require.resolve`/`import x = require()` 在任何文件（含 `.mjs`/`.mts`）都按 CJS，JavaScript 的 `import` 与 `import()` 按 ESM，TypeScript 的 `import()` 与 `.mts` 导入同时按 ESM 和 `module: commonjs` 编译出的 `require` 检查，`.ts` 静态导入按 CJS；打包器专用的 `module` 条件不匹配，空数组与非法目标不回退；显式相对路径（含经 `node_modules/<包名>` 链接的多段 `..` 跳转）始终沿文件系统目录解析而不套用 `exports`，仅 `module` 说明符展开目录入口、普通 `path` 字面量只检查自身目标；TypeScript 源文件（`.ts`/`.tsx`/`.mts`/`.cts`）中的模块语法导入同步按各包 `tsconfig.json` 执行编译期模块解析（`node10` 忽略 `exports` 并解析 `.d.ts`/`.d.cts`/`.ts` 实文件与 `types`/`typings`/`main`）。
扫描执行三条规则。各包 `src/` 不引用兄弟模块。引用兄弟 `dist` 时，被引用模块必须在当前模块的构建闭包内。下层模块测试不能引用 `src/shell/product`。
新增依赖先改 `MODULE_DEPENDENCIES`。需要组合根的测试放入 `src/shell/tests`。构建守卫直接拒绝下层模块对组合根的引用。
默认 CI 的 docs job 先执行 `npm ci --prefix src/runner --ignore-scripts`，再通过 `npm run verify:tools` 执行守卫反例测试。以下不在扫描范围内：运行期拼接的路径、百分号编码的 ESM 说明符与目标、`package.json` 的 `imports`（`#` 前缀）、Node 20.17.0 拒绝的旧式 `./目录/` 文件夹映射、`tsconfig.json` 的 `extends`、经 `paths`/`baseUrl` 映射的非工作区名称。
每次从源码构建所选消费者的依赖闭包；拒绝未知模块、缺失测试文件和编译失败，Jest 无测试仍非零退出。
每步输出真实命令、退出码和耗时；`[verify-timing]` 区分构建与测试。无需为小改动运行全部模块。
日常入口在构建已覆盖同一检查时跳过独立 `lint`。Shell 构建先检查产品 JavaScript 语法，再执行一次 TypeScript 类型检查和编译。直接运行包内 `npm run lint` 仍执行两项检查。自定义 lint、lint 生命周期脚本和未知构建命令保留独立 lint。

日常集合移出两项，运行时打印 `NOT_PERFORMED`（ADR-0290、ADR-0291）：

| 移出项 | 覆盖的风险 | 何时仍须运行 |
|---|---|---|
| `workspace/tests/unit/a9-19-baseline-yield.test.ts` | 6000 个真实文件下全树扫描的结果与事件循环让出 | 改基线扫描、分片、外部变化收集；集成回归；发布准备 |
| Shell 中名称含 `required fields reject absence and wrong types before comparison` 的 12 个用例（约 90 秒） | A9-39 验收判定器对每行每个必需字段缺失或类型错误都判 FAIL，防止正式验收假 PASS | 改 `src/shell/tests/product/a9-batch2-driver-entry.cjs` 判定器或 `release/win7-product-v3/a9-batch2-fixtures.cjs`；集成回归；正式门 A 前 |

```sh
node scripts/verify_integration.mjs --module workspace --test-file tests/unit/a9-19-baseline-yield.test.ts
node scripts/verify_integration.mjs --module shell --test-file tests/product/a9-batch2-contract.test.ts
```

未缩小容量样本或断言；同一用例组的正例、单项反例、信封字段反例仍在日常集合，容量边界、安全、审批、审计、进程生命周期也在。
`--test-file` 定向运行和 `npm test` 不做任何移出。`src/runner/dist` 不再被 Git 跟踪，构建后不会出现生成物改动。

开发机实测（macOS，Node 20.17.0，单次样本，非性能承诺）：

| 范围 | 调整前 | 调整后 |
|---|---|---|
| 日常集合 `npm run test:local` | 168.99 秒，Shell 121.72 秒（1662903 之前的首轮记录） | 107.74 秒，Shell 33.28 秒，7 模块 PASS；与后台哈希任务并行，构建偏慢 |
| 非 `.nvmrc` 的 Node 22 | Shell 合同 186 项失败，约 19 秒后才暴露 | 1 秒内停止，提示 ABI 原因，未运行测试 |
运行结果明确打印移出项 `NOT_PERFORMED`；不要将日常集合写成完整回归。
已通过且输入未变的检查不重复。普通夹具变更只复验受影响链路；新原生按其 Profile 构建验证。

## Win7 开发运行与正式验收

沿用 [win7-dev](win7-dev/README.md) 和 [ENGINEERING_03](../docs/tasks/ENGINEERING_03_WIN7_DEV_CHANNEL.md)。
先核对主机、有效授权、当前锁/会话与预算。当前登记主机以已验证配置为准，旧 README 默认地址只作历史默认值。
锁属于另一 holder 时不接管、不冒用、不自动 close。开发构建单次构建，以提交、ZIP SHA 和新 run UUID 记录。
打包入口为 `npm run package:win7 -- --electron-zip <已锁定输入> --runner-zip <已锁定输入> --storage-zip <已锁定输入> --formal-input-lock <对应 Profile 的输入锁> --output <新目录>`；缺少 `--formal-input-lock` 时入口拒绝执行；按当前 Runtime Profile 和输入锁装配，不能借旧候选号签结论。
A9-34/A9-40 开发构建可按 ADR-0296 使用 `--runner-product-zip <固定 WIN7-55 产品 ZIP>` 替代 `--runner-zip`，同时显式指定 `--formal-input-lock release/win7-product-v3/a9-32-input-lock.json`。入口核对产品 ZIP、来源清单和 helper 的固定哈希，开发包清单与 SBOM 记录恢复来源；仅接受 A9-32 开发锁，正式构建拒绝此参数。
两项功能的候选外定向驱动为 `scripts/win7-dev/a9-3440-trial.cjs`，仅适用于 [A9-40 §5](../docs/tasks/A9_40_BACKGROUND_PROGRESS_VISIBILITY.md#5-两项改进联合试用已批准) 的准确开发包和零真实模型请求范围；配置、时限、锁和准备记录按该任务执行。开发机入口为 `node --test scripts/win7-dev/test/a9-3440-trial.test.mjs`，不连接目标机；通过不等于包内运行时或 Win7 产品链路通过。
A9-42 Office真实界面驱动为 `scripts/win7-dev/a9-42-office-journey.cjs`，范围、准确包和窗口以
[A9-42 §7](../docs/tasks/A9_42_LIGHTWEIGHT_AGENT_TOOLS.md#7-r4实际办公界面win7试用提案proposed未授权)为准。
开发机数据/HTTP/身份反例入口为 `node --test scripts/win7-dev/test/a9-42-office-journey.test.mjs`。
Mac原生点击夹具使用已锁定Electron22/Node16执行：
`env -u ELECTRON_RUN_AS_NODE <Electron.app/Contents/MacOS/Electron> scripts/win7-dev/test/a9-42-office-ui.cjs --output=<绝对新目录>`。
夹具直接检查原生details点击、滚动、禁用、遮挡及关闭抽屉后输入，使用产品CSS；不运行产品main/Office/SQLite或连接Win7。
它保留独立user-data及RESULT，不自动删除输出。实际Win7断点仍须在批准窗口复验。
A9-42真实模型试用驱动为 `scripts/win7-dev/a9-42-real-model-trial.cjs`，资源采样器为 `a9-42-resource-sampler.cjs`；
范围与窗口以 [A9-42 §8](../docs/tasks/A9_42_LIGHTWEIGHT_AGENT_TOOLS.md#8-真实模型小规模试用与轻量资源测量proposed未授权) 为准。
开发机入口为 `node --test scripts/win7-dev/test/a9-42-real-model-trial.test.mjs` 与同目录 `a9-42-resource-sampler.test.mjs`，只用本机假上游，不访问DeepSeek。
当前按负责人决定使用产品直连，见任务书§8.4；不启动中继，不再要求中继专用的无密钥网络预检或新密钥文件。
同普通agent账户只读复制默认userData中必要的加密Provider材料至全新portable目录，由产品恢复DPAPI。
发送前的HTTPS计数器拒绝超额请求，TLS与产品传输不改写；开发机直接检查另见 `test/a9-42-real-model-direct.test.mjs`。
实际Electron22/Node16本机传输入口为 `ELECTRON_RUN_AS_NODE=1 <Electron> scripts/win7-dev/test/a9-42-direct-runtime.cjs --output=<绝对新目录>`。
此入口不测试Win7 DPAPI或公网TLS；旧中继材料和证据保持原字节，真实模型执行仍须批准窗口和费用预算。
开发运行只作 DEV_CHANNEL 诊断；正式冻结、双构建、独立审核、门 A/B 只在正式节点执行。
产品推送/发布、正式签发、新系统权限/配置或超预算仍由负责人决定。

## 历史材料与空间

按 [归档取回](../docs/acceptance/EVIDENCE_ARCHIVE_RETRIEVAL.md) 下载指定集合，使用原密钥与恢复工具。
历史 FAIL/UNKNOWN 不改判。归档和实际恢复核验通过后才给准确删除清单；集中确认后逐项执行。
当前开发、已发布可用版本、必要回滚和未提交/未推送工作树保留本地。
