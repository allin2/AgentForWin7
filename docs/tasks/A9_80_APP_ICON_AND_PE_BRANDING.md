# A9-80 — 桌面应用图标与 PE 资源品牌化（Tier 1 + Tier 2A）

```text
Status: APPROVED_FOR_IMPLEMENTATION
Task Type: PRODUCT_EXPERIENCE
Target Branch: main（特性分支 feat/a9-80-app-icon-pe-branding）
Source Baseline: c88900a6
Phase-Gate: A9_80_IMPLEMENTATION_AUTHORIZED
Win7-Validation: NOT_PERFORMED
Decision: ADR-0399（Accepted）
```

## 1. 范围授权与交付目标（C14）

负责人于 2026-12-05 选定 C3（双域叠境窗匣）图标、授权方案 2（Tier 1 + Tier 2A 一步到位成熟态）并批准干净迁移至已完成 9 轮性能优化的最新 `main` 基线（`c88900a6`），登记为 `APPROVED_FOR_IMPLEMENTATION`。

交付范围（实际特性分支 `feat/a9-80-app-icon-pe-branding`，`main` 的直接快进子提交）：

1. **Tier 1 运行态、托盘、安全策略兼容与工作台图标**：
   - 将 C3 `app-icon.ico`（8 帧，`16..256`）合入 `src/shell/product/assets/app-icon.ico`；将 C3 无 `<filter>` SVG 合入 `rendererRoot` 内的 `src/shell/product/renderer/app-icon.svg`（严格满足 `security-policy.js` 的 `installSessionPolicy`）。
   - `src/shell/product/policy.js`、`src/shell/product/a9-office-preview.js` 与 `src/shell/product/main.js` 接线 `BrowserWindow.icon`、Win32 `AppUserModelID`（`com.win7codingagent.desktop`）、`app.setName('Win7 Coding Agent')` 及通知托盘优先加载 `app-icon.ico`，并保持 `main.js` 启动懒加载与 `ADR-0398` 瘦身路径不变。
   - `src/shell/product/renderer/workbench.html` 与 `a9-workbench.css` 接入 `rel="icon"` 与 `.brand-mark` 内 `app-icon.svg` 渲染，保持 `34×34 px`（窄高度断点 `28×28 px`）布局预算。
2. **Tier 2A 零第三方依赖确定性 PE32+ 资源修补与包组装**：
   - 合入纯 Node.js `scripts/release/pe-resource-patcher.mjs`（修补 `RT_ICON`、`RT_GROUP_ICON`、`RT_VERSION`，原样保留 `RT_MANIFEST`、`RT_CURSOR`、`RT_GROUP_CURSOR` 并回读验证）。
   - 新增开发级品牌化锁 `release/win7-product-v3/a9-80-dev-input-lock.json`（`A9-80-DEVELOPER-INPUTS-D013-OFFICE-PDF-R2`）及 `a9-package-runtime.js`、`a9-78-office-package.mjs`、`build-a9-product-v3.mjs`（`--brand-executable`），输出 `Win7CodingAgent.exe` 并校验闭包；历史所有 Profile 行为不变。
3. **停止条件**：
   - 若 `installSessionPolicy` 放宽权限、上游 `electron.exe` 带签名或 PE 头无节表余量、`ADR-0398` 剔除回归、`docs:check` 或核心回归失败，则立即停止。

## 2. 开发机验证记录

- **源码基线**：基于已完成 9 轮性能优化的 `main`（`c88900a6`）在独立分支 `feat/a9-80-app-icon-pe-branding` 干净合入，决定见 [ADR-0399](../DECISIONS.md#adr-0399-桌面应用图标与-pe-资源品牌化tier-1--tier-2a)。
- **图标资产**：
  - `src/shell/product/assets/app-icon.ico`（8 帧：`16/20/24/32/48/64/128/256`，`143,399` 字节，SHA-256 `221fdb1c0125f51c2ed5c20ffe0573c1b62c0cbdce27d1296c20507e10a6a4e4`）。
  - `src/shell/product/renderer/app-icon.svg`（`34×34` 无 `<filter>` 版，置于 `rendererRoot` 内，SHA-256 `a9dd2c65de198640344079ec751c3fb002036aa1890012707cd51b29b2cade26`）。
- **开发机 Shell 定向验证（Node `v20.17.0`，macOS）**：
  - `tests/product/policy.test.ts`：**6/6 PASS**（确认 `installSessionPolicy` 放行 `renderer/app-icon.svg` 且阻断越权兄弟目录 `assets/app-icon.ico`）。
  - `tests/product/a9-workbench-contract.test.ts`：**PASS**（exit 0，侧栏 `.brand-mark` 布局预算未破坏）。
  - `tests/product/a9-startup-window.test.ts`：**18/18 PASS**（`main.js` 软渲染顺序与窗口引导不变）。
  - `tests/product/a9-package-runtime.test.ts`：**PASS**（exit 0）。
  - `tests/product/a9-notification-center.test.ts`：**16/16 PASS**（托盘与通知气泡回归通过）。
- **开发机发布与工具门验证（Node `v20.17.0`，macOS）**：
  - 7 个发布套件联合执行（`pe-resource-patcher`、`office-lite-runtime`、`release-contract`、`a8-package`、`zip-utils`、`a9-alpha10-identity`、`a9-alpha11-identity`）：**26/26 PASS**，确认保留 `ADR-0398` `ajv`/`office-lite` 剔除与既有候选兼容。
  - `npm run verify:tools`：**5/5 命令 PASS**（含依赖方向守卫与 `check_docs` 29/29）。
- **真实上游 `electron.exe`（`2ed9543796e0962bfcaae175794cfb1b3293f4f9e14fb1c3b37628f7cfd339cb`）PE32+ 双次修补与回读校验**：
  - 对真实 `157,602,304` 字节 `electron.exe` 两次独立执行 `patchExecutableResources`（`append_section` 模式，`iconCount=8`，`preservedCount=45`），产出字节 100% 一致（`Win7CodingAgent.exe` `157,808,128` 字节，SHA-256 `7d86f4b8f4b32a1173b67eba8b97c37e12d0cc323e22c258e8adcec73dc43842`）。
  - `verifyPatchedExecutable` 回读 `ok: true`：全部 8 帧 C3 图标、`Win7 Coding Agent` / `0.3.0-a9.80.dev.1` `RT_VERSION` 字串、`RT_MANIFEST`（`2545f65ac7e70afeeb7850081070f14be63a078172236e206237dce3f3574d65`）及其余 44 个原生资源叶均逐字节无损。
- **未执行范围**：因外部 A9-78 Office/PDF 便携运行包未预解包为本地源目录，带真实 Office/PDF 二进制的完整 `A9-80` ZIP 整包装配、`Win7 SP1 x64` 实机渲染/任务栏固定验证、正式门 A/B 与远端推送均为 `NOT_PERFORMED`。
