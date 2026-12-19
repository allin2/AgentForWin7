# A9-78 D-013 PDF / v27 性能修订开发构建

本套件继承 r2 的 D-017 普通用户、独立目录、静态 CRT 和双构建合同。
`a9-78-office-pdf-r3` 绑定 D-013 v27 helper 源码，二进制版本为
`1.4.5-d013-v27-office-pdf`：64 KiB 阻塞 stdout/stderr 读线程、256 KiB 写队列有界背压等待
（5000 ms 上限）、截断后无锁丢弃、单次文件 SHA-256 句柄绑定（不重复打开或哈希可执行文件）。
协议 v3 与全部 profiles 不变；源码必须不含旧 `DrainStreaming` 并包含
`InitializeConditionVariable`、`SleepConditionVariableCS`、`WakeAllConditionVariable` 调用。
构建套件由冻结的 r2 office 套件与锁定源码提交确定性生成，准备入口会拒绝不匹配的源码合同。
公开源码提交可生成新套件。套件内的提交和时间戳取自所指定的提交。重放历史 R3 套件需要原始源码历史。

```sh
kit=native/helper/build-win10-kit-a9-78-office
node "$kit/prepare-pdf-kit.mjs" prepare <r2-office-kit.zip> <source-commit> <new-r3-kit.zip>
node "$kit/prepare-pdf-kit.mjs" verify <r2-office-kit.zip> <source-commit> <kit.zip> <kit-sha256>
```

历史 `a9-78-office-pdf-r1` / `r2` 仍由同一入口按各自版本横幅与源码提交逐字节重建；
`a9-78-office-pdf-r3` 的返回包仍使用 `A9_78_D013_OFFICE_PDF_ARTIFACTS_<run-id>.zip`，
需两份独立回包与产品装配、Win7 实机独立记录。

验证冻结 ZIP SHA-256 后分别解压到两个新目录。准备原六个离线办公输入与 `a9_pdf_text.exe`。
PDF 工件为 3,360,768 字节，SHA-256 为 `c31290ce1d80108568809635c9b1005f77b09fd702ab09d4996afa032ae169d5`，
来自已通过 Win10 双构建和提取验证的候选输入。

副本包中的固定 PDF 路径放入同批已锁定的 `python.exe`。冒烟复算替换文件哈希并将该值写入请求，
要求 helper 使用内置 PDF pin 拒绝，返回单一错误帧且不启动子进程。

在 Win10 普通桌面 PowerShell 5.1 使用独立获取的本 ZIP 内部清单 SHA-256，依次执行身份、输入和
冒烟请求预检。三项全部成功后运行同一入口，删除命令末尾的测试开关。A、B 使用相同工具链和固定输入，
分别保留原始回包与 sidecar。

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\build.ps1 -ExpectedManifestSha256 $manifestSha -BuildPython 'C:\Python38\python.exe' -OfficeArtifactsRoot 'D:\offline\A9-78' -TestBuildIdentityOnly
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\build.ps1 -ExpectedManifestSha256 $manifestSha -BuildPython 'C:\Python38\python.exe' -OfficeArtifactsRoot 'D:\offline\A9-78' -TestInputOnly
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\build.ps1 -ExpectedManifestSha256 $manifestSha -BuildPython 'C:\Python38\python.exe' -OfficeArtifactsRoot 'D:\offline\A9-78' -TestSmokeRequestOnly
```

独立返回核验使用：

```sh
node "$kit/verify-return.mjs" <r3-kit.zip> <kit-sha256> <return-a.zip> <return-b.zip> <r2-office-kit.zip> <source-commit>
```
