# A9-78 D-013 PDF 开发构建

本套件继承 r2 的 D-017 普通用户、独立目录、静态 CRT 和双构建合同。新套件将文字型 PDF 纳入固定路径、SHA-256 和前台 argv 检查，保留 Python、BusyBox、历史协议和整树取消的原冒烟。需通过两份独立回包，产品装配与 Win7 实机证据独立记录。

验证冻结 ZIP SHA-256 后分别解压到两个新目录。准备原六个离线办公输入与 `a9_pdf_text.exe`。PDF 工件为 3,359,744 字节，SHA-256 为 `2cedac87c936c5790f53a474f13d3282ca1e6014858cff71d6a8b85faf23a3be`，与已通过 Win10 独立提取测试的文件相同。

在 Win10 普通桌面 PowerShell 5.1 使用独立获取的本 ZIP 内部清单 SHA-256，依次执行身份、输入和冒烟请求预检。三项均成功后运行同一入口，删除命令末尾的测试开关。A、B 使用相同工具链和固定输入，分别保留原始回包与 sidecar。

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\build.ps1 -ExpectedManifestSha256 $manifestSha -BuildPython 'C:\Python38\python.exe' -OfficeArtifactsRoot 'D:\offline\A9-78' -TestBuildIdentityOnly
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\build.ps1 -ExpectedManifestSha256 $manifestSha -BuildPython 'C:\Python38\python.exe' -OfficeArtifactsRoot 'D:\offline\A9-78' -TestInputOnly
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\build.ps1 -ExpectedManifestSha256 $manifestSha -BuildPython 'C:\Python38\python.exe' -OfficeArtifactsRoot 'D:\offline\A9-78' -TestSmokeRequestOnly
```
