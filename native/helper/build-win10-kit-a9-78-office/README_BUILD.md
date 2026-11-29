# A9-78 D-013/D-017 离线构建套件

`a9-78-office-r2` 锁定 `628c61c9decbd674b23015a58ded50da1a767ea8` 的 13 个 `native/helper` 源文件。产物是
`1.4.2-d013-a9-78-office`，沿用 v1/v2/v3 并增加 `v3-package-office`。套件 ZIP 可复现。实际 D-017 helper 二进制一致性以两份独立构建的返回为准。

## macOS 生成与独立复核

在该仓库使用 `.nvmrc` 指定的 Node 运行。选择未使用的 ZIP 路径。生成要求 13 个源码及办公输入锁、原装配脚本和许可证与锁定提交逐字节相同。

```sh
kit=native/helper/build-win10-kit-a9-78-office
node "$kit/prepare-kit.mjs" prepare outputs/a9-78/A9_78_D013_OFFICE_BUILDKIT_r2.zip
node "$kit/prepare-kit.mjs" verify outputs/a9-78/A9_78_D013_OFFICE_BUILDKIT_r2.zip <独立取得的ZIP-SHA256>
```

`verify` 检查 sidecar 和独立取得的 ZIP SHA-256，重建预期文件集合及归档并逐字节比较。ZIP 使用提交时间和项目的确定性 ZIP 写入器。源码、装配脚本和办公锁来自 Git 对象，构建入口由同一 Git 提交的 A9-31 managed 脚本应用本目录 `build.ps1.patch` 得到。锁内记录原脚本、补丁和生成脚本的准确哈希。历史 A9-31 文件、登记和输入锁由其原合同管理。

## Win10 离线输入

- 已具备 Windows 10 x64、64 位 Windows PowerShell 5.1 和 D-017 工具链。构建从 VS2019 16.11 的 MSVC v142 14.29 x64 目录取工具，使用 Windows SDK 10.0.19041.0。依赖项目登记的 CPython 3.8.10 AMD64 作为**构建机**装配解释器。以上工具由构建机预置。
- 另备一个只读使用的本地目录，含套件中 `release/win7-product-v3/a9-78-office-input-lock.json` 的六个上游文件。即 CPython 嵌入 ZIP、三个 wheel、BusyBox EXE 及 BusyBox 对应源码包。套件和装配程序验证文件名与 SHA-256，无联网步骤。原装配脚本还核验 Python EXE/DLL、许可证和离线搜索路径。
- 使用获授权普通用户的非提升 Medium 会话，且宿主进程在 Job 外。系统临时目录须属于该入口可写的本地磁盘。构建先检查目录链无重解析点，再用目录句柄解析实际长路径并复查。v1 回归验证临时夹具已具备 `WRITE_OWNER`，权限不足时停止。使用普通用户私有临时目录即可避免为构建根增加 ACL。

在实际授权窗口内，先用独立取得的摘要核对 ZIP 并检查 ZIP 成员，再分别解压到两个全新本地目录。下列命令从各自解压目录运行。三项检查与构建使用同一份 `PACKAGE_MANIFEST.json` 摘要。

```powershell
$manifestSha = '<独立复核通过的 PACKAGE_MANIFEST.json SHA-256>'
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\build.ps1 -ExpectedManifestSha256 $manifestSha -TestInputOnly
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\build.ps1 -ExpectedManifestSha256 $manifestSha -TestBuildIdentityOnly
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\build.ps1 -ExpectedManifestSha256 $manifestSha -TestSmokeRequestOnly
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\build.ps1 -ExpectedManifestSha256 $manifestSha -BuildPython 'D:\build-tools\Python38\python.exe' -OfficeArtifactsRoot 'D:\offline\A9-78'
```

构建记录实际身份、编译器及关键链接输入、编译/链接参数和 dumpbin 原文。helper 使用 `/MT`、x64 Console 6.01 和 Win7 目标宏。脚本从 EXE 提取嵌入清单以核验 `asInvoker` 与 Win7 GUID，并拦截非允许 DLL、动态 CRT 和已知的高版本 Win32 导入。Win7 API 静态门覆盖导入表，Win7 运行兼容性仍以目标机为准。

主入口先以该次编译的 helper 验证真实包路径和两条 `package_fixed` 前台请求。Python 从带中文和空格的实际路径启动，核对三个 wheel 确实从包内加载。BusyBox 通过 `ash -c` 在指定 cwd 生成精确文件。十个反例核对具体错误码及静态说明，覆盖错误物理路径、声明 SHA、BusyBox 与 Python 的内置 SHA 和 argv、旧协议、显式 Shell、托管模式和非空环境覆盖。取消前用句柄、创建时间和父关系绑定 helper、Python 及其子进程。返回证据记录 Job 清理回执、实际退出码及耗时。v1 受限令牌及 ACL 回滚、v2 中文路径及环境、v3 流式/编码/取消和 managed release 回归继续执行。一次失败即停止后续相关动作。

## 返回与证据

`result/` 中的返回 ZIP 和对应 sidecar 包含 `output/helper.exe`、完整清单、日志和原始协议字节。失败路径返回诊断或保留已产生的原始文件用于定位。构建产物用于独立审阅，产品登记、输入重锁和装配仍按 A9-78 合同执行。

独立复核使用开发机的只读入口，两个返回包各自附同名 `.sha256`。

```sh
node "$kit/verify-return.mjs" <套件ZIP> <独立取得的套件ZIP-SHA256> <构建A返回ZIP> <构建B返回ZIP>
```

核验器复用 A9-31 的 PE、v3 streaming 和 managed 检查。它用实际 PE 交叉核对 dumpbin、嵌入清单及分析回执，并核对办公装配、v1/v2 原始输入输出、Office 固定请求和取消回执。两个返回须来自不同 run ID，并具有相同的 helper、工具链清单摘要及办公装配清单摘要。结果提交独立复核端。单次 Win10 检查属于构建机证据。Win7、产品装配和正式门 A/B 均为 `NOT_PERFORMED`。
