# A9-78 D-013 PDF 开发构建

本套件继承 r2 的 D-017 普通用户、独立目录、静态 CRT 和双构建合同。新套件将文字型 PDF 纳入固定路径、SHA-256 和前台 argv 检查，保留 Python、BusyBox、历史协议和整树取消的原冒烟。需通过两份独立回包，产品装配与 Win7 实机证据独立记录。

验证冻结 ZIP SHA-256 后分别解压到两个新目录。准备原六个离线办公输入与 `a9_pdf_text.exe`。PDF 工件为 3,360,768 字节，SHA-256 为 `c31290ce1d80108568809635c9b1005f77b09fd702ab09d4996afa032ae169d5`，来自已通过 Win10 双构建和提取验证的候选输入。

副本包中的固定 PDF 路径放入同批已锁定的 `python.exe`。冒烟复算替换文件哈希并将该值写入请求，要求 helper 使用内置 PDF pin 拒绝，返回单一错误帧且不启动子进程。

在 Win10 普通桌面 PowerShell 5.1 使用独立获取的本 ZIP 内部清单 SHA-256，依次执行身份、输入和冒烟请求预检。三项均成功后运行同一入口，删除命令末尾的测试开关。A、B 使用相同工具链和固定输入，分别保留原始回包与 sidecar。

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\build.ps1 -ExpectedManifestSha256 $manifestSha -BuildPython 'C:\Python38\python.exe' -OfficeArtifactsRoot 'D:\offline\A9-78' -TestBuildIdentityOnly
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\build.ps1 -ExpectedManifestSha256 $manifestSha -BuildPython 'C:\Python38\python.exe' -OfficeArtifactsRoot 'D:\offline\A9-78' -TestInputOnly
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\build.ps1 -ExpectedManifestSha256 $manifestSha -BuildPython 'C:\Python38\python.exe' -OfficeArtifactsRoot 'D:\offline\A9-78' -TestSmokeRequestOnly
```
