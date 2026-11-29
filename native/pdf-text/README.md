# A9-78 文字型 PDF 提取器

该源码用于构建独立 PDFium 提取 CLI。Win10 静态工件及其 PE、CRT 和提取证据已记录。开发包 dev.2 通过包内 D-013 在 Win10 和 Win7 实机完成 `DEV_CHANNEL` 验证。正式准入仍待裁决。见 [A9-78 任务书](../../docs/tasks/A9_78_LOCAL_OFFICE_EXECUTION_BATCH1.md#正式候选准备核对)及 [ADR-0376](../../docs/DECISIONS.md#adr-0376-a9-78-文字型-pdf-独立提取器与准入边界)。

## 提取合同

- 固定入口 `a9_pdf_text --text-v1` 只读取当前工作目录中不超过 4 MiB 的 `input.pdf`。调用方应先从工作区取固定快照，再写入本次专用目录。
- 成功示例为 `{"schemaVersion":1,"pages":[{"page":1,"text":"…"}]}`。页码从 1 起。文本保留 PDFium 阅读顺序。明显横向列分隔写成制表符，用于保留表格文本位置。
- 至少一页须含八个可用文字字符。图像页或只有页码的扫描 PDF 返回 `A9_PDF_SCANNED_UNSUPPORTED`。损坏、需密码或不支持的加密、超过页数或文本上限各有固定错误码。预期失败只写 stderr。

## 构建材料

源码锁位于 [a9-78-pdfium-source-lock.json](../../release/win7-product-v3/a9-78-pdfium-source-lock.json)。Kit 目录内的 `inputs` 保存该锁登记的原始归档，`extractor` 保存当前 `BUILD.gn`、`main.cpp` 与 `smoke.py`。用构建机 CPython 3.8 在新目录装配离线源码和工具。

```text
python stage.py --output <新目录>
```

构建目标为 `//a9_pdf_text:a9_pdf_text`。使用 `is_component_build=false`、`pdf_is_complete_lib=true`、`pdf_is_standalone=true`，关闭 `pdf_enable_v8`、`pdf_enable_xfa`、`pdf_use_skia` 和 `pdf_use_skia_paths`。Windows 正式构建须绑定并检查选用的 VS、Windows SDK 和 Clang，生成 PE 导入与 CRT 证据，并用 `smoke.py` 验证真实 EXE。开发机 CLT 适配仅供诊断。

## Win10 候选构建输入

在仓库根目录使用已归档的 r1 Kit、r8 Win10 构建驱动和通知原件，生成新的 `kit.zip`、`build.py` 和 `prepared.json`。准备器按[补充来源锁](../../release/win7-product-v3/a9-78-pdfium-candidate-source-lock.json)核对输入，在新目录写出结果。

```sh
python3 -B native/pdf-text/prepare-win10-candidate.py \
  --base-kit outputs/a9-78/pdfium-preflight/A9_78_PDFIUM_BUILD_INPUTS_r1.zip \
  --base-driver outputs/a9-78/win10-pdfium-r8/control/build.py \
  --notice-inputs outputs/a9-78/win10-pdfium-r8/upstream-notices \
  --output <新目录>
```

目标机在获准的普通 `a9builder` 桌面中，将同样的 `kit.zip`、`build.py` 分别放入两个新证据目录。分别绑定脚本 SHA-256，再执行 `C:\Python38\python.exe -I -B -X utf8 build.py`。每次编译都新建并清理系统临时构建根。构建使用最小调试符号和相对 PDB 文件名，并经 Chromium 已锁定的模板嵌入 `asInvoker` 和 Win7 兼容清单。

诊断链接写入单独的 EXE 和 PDB。最终比较使用各次普通链接的原始 EXE。保留两份原始回包后，在开发机执行：

```sh
node native/pdf-text/verify-win10-candidate.mjs <prepared.json> <回包A目录> <回包B目录>
```

工具检查构建根、工具输入哈希、PE 导入、嵌入清单及 PDB 文件名，并要求普通输出的 SHA-256 一致及两次提取冒烟均通过。证据仍需按实际链接依赖生成并复核完整通知闭包。新 EXE 的 D-013 pin 要在双构建返回核验后登记。
