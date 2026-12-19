# A9 内置浏览器第一阶段

```text
Status: APPROVED_FOR_IMPLEMENTATION
Task Type: PRODUCT_EXPERIENCE
Phase-Gate: A9_BROWSER_PR1_IMPLEMENTATION_AUTHORIZED
Win7-Validation: NOT_PERFORMED
```

状态为 `APPROVED_FOR_IMPLEMENTATION`。本阶段实施 ADR-0423 的内网只读浏览。

- 交付按端口启用的打开、快照、正文、滚动、截图和关闭工具。仅 HTTP(S)。独立持久分区、单窗、超时回收、工作台显隐与清除登录态、打包声明同步交付。交互、接管、外部浏览器和额外依赖在范围外。
- 影响 Core 工具与观察、Shell 主进程、v9 IPC、工作台和 A9 打包。新回环夹具检验旧句柄、截图隔离和回收。开发机运行 Node 20 日常集合、打包测试、文档、工具和差异检查。越权、凭据或图片数据泄漏、清理失效即停止下游并定位。
- Electron 22 图形复跑用 `node scripts/validation/a9-browser/smoke.cjs`。云端不签发图形、真实模型、Win7 或正式门 A/B 结论。
