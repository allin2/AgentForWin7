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
