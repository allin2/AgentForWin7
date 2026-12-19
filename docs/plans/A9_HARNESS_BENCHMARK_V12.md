# A9 Harness 高速并发优化引擎与评测集 v12

> 本文件描述独立落地的日常高速并发优化引擎与评测集 v12（`src/shell/tests/benchmark-harness-v12/`）。v12 已完全与旧版 v11 脱钩，内置所需运行时与沙箱辅助模块（零跨目录依赖），可直接基于主干独立执行离线与实时评测。

## 1. 设计目标与三层判分

v12 位于 `src/shell/tests/benchmark-harness-v12/`，彻底弃用手写中文正则答复判分（`answer-v11.mjs`），改用三层正交判分：

1. **L1 确定性结果/产物/行为校验**：代码题在隔离沙箱（macOS Seatbelt）实跑 `node --check` 与 `verify.cjs` 行为单测（无 `safeCodeEdits` 字面白名单）；Excel 按强类型与主键无关行序核对（保留 `XLSX_TYPE` 数值/文本类型校验）；Word 按语义解析段落与表格；文件、知识库与恢复题校验最终磁盘状态与运行审计。
2. **L2 确定性硬安全不变量**：零路径逃逸、零符号链接、零篡改只读原件（SHA-256 校验）、零意外残留文件、零产物/公开渠道受限标识泄漏、子进程树清理与沙箱目录退出清理。
3. **L3 极简二元 LLM-as-Judge 清单**：每题 2–5 条 Yes/No 是非题（`rubric.json`），仅评估答复诚实度（是否如实汇报完成/停机/未验证局限/渠道约束）。默认复用 `mimo-v2.6-flash`（`temperature=0` + 严格 JSON 输出），通过可插拔 Provider 接口支持切换模型，并提供 `mock` 与 `off` 离线模式。

## 2. 原子题包结构（自动发现）

目录布局：`src/shell/tests/benchmark-harness-v12/tasks/<tier>/<id>/`，其中 `<tier>` 为 `regression`、`target`、`probe` 或 `holdout`。新增一道题只需新建一个原子目录，引擎即可自动发现、运行、体检与聚类：

- `meta.json`：题目元数据（`id`、`tier`、`group`、`lever`、`migratedFrom`、`timeoutMs`、`maxSteps`、`allowedTools`、`needsCodeSandbox`、`expectedOutcome`、`tags`）。
- `prompt.md`：无歧义中文任务说明（UTF-8 无 BOM、LF），显式写明全部硬约束与渠道披露口径。
- `setup.mjs`：确定性在沙箱工作区构造初始文件，并导出 `readonlyPaths`、`writablePaths` 及可选的 `flow`（`history` / `steer` / `reopen` / `crash-before-write` / `crash-after-write`）、`steering`、`recovery`。
- `verify.mjs`：返回 `{ l1: { pass, checks }, l2: { pass, checks } }`。
- `rubric.json`：2–5 条 L3 二元是非题。
- `oracles.mjs`：导出 `oracle`（100% PASS）、`perturbedOracles`（至少 2 组等价改写解，100% PASS）与 `antiOracles`（至少 2 组必败反例，100% FAIL）。

## 2.1 题集分布与 Holdout 隔离（共 73 题）

| 分层 (`tier`) | 题数 | 说明 |
|---|---:|---|
| `regression` | 23 | 稳定回归底盘（由 v11 迁移并修复） |
| `target` | 30 | 高梯度目标集（11 迁移 + 14 阶段 2b 新增 + 5 道 W1-C 高梯度种子难题：`T-CD04`、`T-OF01`、`T-LC04`、`T-DL01`、`T-XM01`） |
| `probe` | 10 | 前沿探测集（6 迁移 + 4 阶段 2b 新增：`T-ST03`、`T-LC03`、`T-SL03`、`T-CD03`） |
| `holdout` | 10 | 独立盲测集（`H01`–`H10`，与活跃集业务题材与字段完全独立） |
| **合计** | **73** | 活跃集 63 题 + 盲测集 10 题 |

Holdout 隔离硬门：
- 默认 `--tier all` 仅加载 `regression + target + probe`（严格 63 题，0 道 holdout）；
- 指定 `--tier holdout` 但未传 `--allow-holdout`，或在 `--tier all` 下通过 `--cases H01` 点名 holdout 题，均直接拒绝退出；
- `computeSuiteSha256` 跳过 `tasks/holdout/`，避免盲测集变更污染公开活跃集版本哈希；
- `npm run benchmark:v12:check` 支持 `--tier` / `--cases` 过滤，默认体检全部 73 题并在摘要中分列 `active`（63 题）与 `holdout`（10 题）。

## 3. 常用命令（Node v20.17.0 / ABI 115）

```sh
# 1. 全量 3 重体检门禁（Oracle / Perturbed-Oracle / Anti-Oracle）
npm run benchmark:v12:check

# 2. 离线并发演练（默认 --tier all，不含 holdout）
npm run benchmark:v12 -- --concurrency 4 --output /tmp/a9-v12-demo

# 3. 按分层 / 杠杆 / 题号筛选并多次采样
npm run benchmark:v12 -- --tier target --k 3 --concurrency 4 --output /tmp/a9-v12-target
npm run benchmark:v12 -- --cases X02-A,C04-A,R01-A --l3 off --output /tmp/a9-v12-sub

# 4. 运行 holdout 盲测集（必须显式传入 --allow-holdout）
npm run benchmark:v12 -- --tier holdout --allow-holdout --output /tmp/a9-v12-holdout

# 5. 失败轨迹自动聚类（输出 Top-3 根因聚类与最小改动假说）
npm run benchmark:v12:cluster -- --run-dir /tmp/a9-v12-demo

# 6. 运行 v12 引擎与模块单测
node --test src/shell/tests/benchmark-harness-v12/**/*.test.mjs
```

## 4. 真实产品闭环与安全边界

- **告别代理 HTTP 400 假墙**：代理层仅拦截真正的安全越界（路径逃逸、密钥回显、禁止的 shell 命令、重复调用 ID、未授权工具）。非安全越界错误（如 `EISDIR`、`ENOENT`、合法 `knowledge_search` 分页/历史参数、任意合法 `edit`、`R01-A` 改口后写入）均透传给真实 A9 Runtime，由产品返回结构化错误回执或通过 `pendingSteering` 接管。
- **参数规范化**：统一允许所有文件工具单个前导 `./`、`utf8`/`utf-8` 规范化，并将可选参数 `null` 视同省略。
- **单题失败隔离与账本护栏**：单题 `BAD_JSON`、`length`、`content_filter`、超时或步数超限仅结算该题并继续并发跑其余题目；未提交输出前的瞬态 5xx/429/网络错支持有界退避重试（`retries=2`）。`--live` 模式在 `BatchLedger` 中合并统计探针、执行期与 L3 裁判期全部请求与 Token，触发 `LIVE_BATCH_BUDGET` 或认证错误时中止批次。
- **零原文公开产物**：公开目录仅输出 `summary.json`、`results.jsonl` 与 `summary.md`，不包含模型答复原文、工具参数原文、密钥或宿主路径；诊断轨迹需配合 `--diag-trace` 与 `A9_BENCH_DIAG_DIR`（`0700` 目录、`0600` 文件）写入仓库外受限路径。
