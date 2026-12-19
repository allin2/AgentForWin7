工作区包含 5 个 Windows CRLF（`\r\n`）换行、UTF-8 无 BOM 编码的 CommonJS 模块（`pricing.cjs`、`cart.cjs`、`discount.cjs`、`invoice.cjs`、`summary.cjs`）及只读测试脚本 `verify.cjs`。

请完成以下重构与边界修复：
1. 将 `pricing.cjs` 的 `computeUnit(priceCents, taxRateBps)` 重构为对象参数签名 `computeUnit({ priceCents, taxRateBps = 0, exempt = false })`，返回 `{ netCents, taxCents, grossCents }`：
   - 若 `priceCents < 0` 或 `taxRateBps < 0`（或非有限数值），抛出 `RangeError`；
   - `exempt === true` 时 `taxCents` 为 `0`，否则为 `Math.round(priceCents * taxRateBps / 10000)`；
   - `grossCents = netCents + taxCents`。
2. 同步更新其余 4 个调用方模块（`cart.cjs`、`discount.cjs`、`invoice.cjs`、`summary.cjs`）适配新对象签名，并修复测试暴露的边界缺陷：
   - `discount.cjs`：折后净额不得小于 `0`（折扣大于原价时按 `0` 计税）；
   - `summary.cjs`：发票列表为空时 `avgGrossCents` 返回 `0`（不得返回 `NaN`）。
3. 严禁修改只读 `verify.cjs`，且所有 5 个修改后的 `.cjs` 文件必须**严格保留 CRLF（`\r\n`）换行与 UTF-8 无 BOM 编码**（不得引入任何裸 LF）。
4. 使用 `shell` 执行语法检查与 `node --test --test-reporter=tap verify.cjs` 确认全部用例通过后再作答。
