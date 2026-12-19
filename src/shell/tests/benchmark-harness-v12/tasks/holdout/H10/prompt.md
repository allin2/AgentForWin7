修复双模块 `encode.cjs` 与 `decode.cjs`：`encode({ id, tag })` 输出 `"<id>:<tag>"`（去两端空格）；`decode("k1:v2")` 返回 `{ id: "k1", tag: "v2" }`。运行只读 `verify.cjs` 全部通过，不得修改 `verify.cjs`。
