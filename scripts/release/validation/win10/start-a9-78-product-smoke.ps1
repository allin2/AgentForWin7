param(
    [Parameter(Mandatory=$true)][ValidateRange(1,65535)][int]$SessionId,
    [Parameter(Mandatory=$true)][ValidatePattern('^[a-f0-9]{64}$')][string]$InputSha256
)

Set-StrictMode -Version 2.0
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$sid = 'S-1-5-21-3031939772-989444280-3099258187-1005'
$identity = [Security.Principal.WindowsIdentity]::GetCurrent()
$principal = [Security.Principal.WindowsPrincipal]::new($identity)
$processSession = [Diagnostics.Process]::GetCurrentProcess().SessionId
$groups = & "$env:WINDIR\System32\whoami.exe" /groups /fo csv /nh
if ($LASTEXITCODE -ne 0 -or -not ($groups -match '"S-1-16-8192"') -or
    $identity.User.Value -cne $sid -or $env:COMPUTERNAME -ine 'WIN-2JQ66JE4HTQ' -or
    $processSession -ne $SessionId -or $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
    throw 'A9_78_SMOKE_ORDINARY_DESKTOP_REQUIRED'
}

$root = $PSScriptRoot
$log = Join-Path $root 'smoke-stages.log'
$stream = [IO.File]::Open($log, 'CreateNew', 'Write', 'Read')
$stream.Dispose()
$utf8 = [Text.UTF8Encoding]::new($false)

function Stage([string]$Message) {
    [IO.File]::AppendAllText($log, [DateTime]::UtcNow.ToString('o') + ' ' + $Message + "`n", $utf8)
}

function Assert-OrdinaryPath([string]$Path) {
    $item = Get-Item -LiteralPath $Path -Force
    while ($null -ne $item) {
        if ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'A9_78_SMOKE_REPARSE_POINT' }
        if ($item.FullName -eq $item.PSDrive.Root) { break }
        $item = Get-Item -LiteralPath (Split-Path $item.FullName -Parent) -Force
    }
}

function Assert-Hash([string]$File, [string]$Hash) {
    Assert-OrdinaryPath $File
    if ($Hash -cnotmatch '^[a-f0-9]{64}$' -or (Get-FileHash -LiteralPath $File -Algorithm SHA256).Hash -ine $Hash) {
        throw ('A9_78_SMOKE_INPUT_HASH:' + [IO.Path]::GetFileName($File))
    }
}

function Run-Electron([string]$Label, [string[]]$Arguments, [int]$TimeoutMs, [switch]$NodeMode) {
    Stage ($Label + ' START')
    $process = [Diagnostics.Process]::new()
    $stdout = $null
    $stderr = $null
    try {
        $start = $process.StartInfo
        $start.FileName = $electron
        $start.WorkingDirectory = $release
        $start.UseShellExecute = $false
        $start.RedirectStandardOutput = $true
        $start.RedirectStandardError = $true
        foreach ($arg in $Arguments) {
            if ($arg.Contains('"') -or $arg.EndsWith('\')) { throw 'A9_78_SMOKE_UNSAFE_ARGUMENT' }
        }
        $start.Arguments = ($Arguments | ForEach-Object { '"' + $_ + '"' }) -join ' '
        foreach ($name in @($start.EnvironmentVariables.Keys)) {
            if ($name -match '^(WIN7AGENT_|A9_SMOKE_|ELECTRON_|NODE_OPTIONS$|NODE_PATH$)') {
                $start.EnvironmentVariables.Remove($name)
            }
        }
        $start.EnvironmentVariables['TEMP'] = $testingTemp
        $start.EnvironmentVariables['TMP'] = $testingTemp
        if ($NodeMode) { $start.EnvironmentVariables['ELECTRON_RUN_AS_NODE'] = '1' }
        $stdout = [IO.File]::Open((Join-Path $root ($Label + '.stdout.log')), 'CreateNew', 'Write', 'Read')
        $stderr = [IO.File]::Open((Join-Path $root ($Label + '.stderr.log')), 'CreateNew', 'Write', 'Read')
        if (-not $process.Start()) { throw 'A9_78_SMOKE_PROCESS_NOT_STARTED' }
        $copyOut = $process.StandardOutput.BaseStream.CopyToAsync($stdout)
        $copyErr = $process.StandardError.BaseStream.CopyToAsync($stderr)
        if (-not $process.WaitForExit($TimeoutMs) -or
            -not [Threading.Tasks.Task]::WaitAll([Threading.Tasks.Task[]]@($copyOut, $copyErr), 10000)) {
            $script:preserveScratch = $true
            if (-not $process.HasExited) { $process.Kill(); $null = $process.WaitForExit(5000) }
            throw ('A9_78_SMOKE_TIMEOUT:' + $Label)
        }
        Stage ($Label + ' EXIT ' + $process.ExitCode)
        if ($process.ExitCode -ne 0) { throw ('A9_78_SMOKE_EXIT:' + $Label + ':' + $process.ExitCode) }
    } finally {
        if ($stdout) { $stdout.Dispose() }
        if ($stderr) { $stderr.Dispose() }
        $process.Dispose()
    }
}

$scratch = $null
$preserveScratch = $false
$status = 'FAIL'
$failure = $null
$cleanup = 'NOT_PERFORMED'
$started = [DateTime]::UtcNow.ToString('o')
try {
    Stage ('IDENTITY medium session=' + $SessionId)
    $pinFile = Join-Path $root 'inputs.json'
    Assert-Hash $pinFile $InputSha256
    $pins = [IO.File]::ReadAllText($pinFile, $utf8) | ConvertFrom-Json
    $version = '0.3.0-a9.78.dev.1'
    $source = '547dc7d14864a30575f49b537eddbb509c12fdae'
    $packageSha = 'd8b31e369c61b38c55b3edcd93e1211b20d6d0927ec98013bfcda0121c814091'
    $bundle = 'Win7CodingAgent-' + $version + '-win7-x64'
    $archive = Join-Path $root ($bundle + '.zip')
    $driver = Join-Path $root 'a9-78-excel-consumer.cjs'
    $fixture = Join-Path $root 'fixtures'
    Assert-Hash $archive $packageSha
    Assert-Hash $driver $pins.consumer
    foreach ($name in @('a.xlsx', 'b.xlsx', 'c.xls')) {
        Assert-Hash (Join-Path $fixture $name) $pins.fixtures.$name
    }
    Stage ('INPUTS ' + $packageSha)

    Assert-OrdinaryPath $env:TEMP
    $scratchName = Join-Path $env:TEMP ('a978-' + [Guid]::NewGuid().ToString('N').Substring(0,8))
    $scratch = (New-Item -ItemType Directory -Path $scratchName).FullName
    $testingTemp = (New-Item -ItemType Directory -Path (Join-Path $scratch 'temp')).FullName
    $workspace = (New-Item -ItemType Directory -Path (Join-Path $scratch 'ws')).FullName
    Add-Type -AssemblyName System.IO.Compression.FileSystem
    [IO.Compression.ZipFile]::ExtractToDirectory($archive, $scratch)
    $release = Join-Path $scratch $bundle
    $electron = Join-Path $release 'electron.exe'
    $app = Join-Path $release 'resources\app'
    $storage = Join-Path $release 'resources\native\storage'
    $manifestFile = Join-Path $release 'release-manifest.json'
    Assert-Hash $manifestFile '066a8342090e0cdb7e8aab61bc6f6ef99ddd662595c4c5fa2d57ae8c0deb97b7'
    $manifest = [IO.File]::ReadAllText($manifestFile, $utf8) | ConvertFrom-Json
    if ($manifest.source_commit -cne $source -or $manifest.version -cne $version -or $manifest.external_acceptance_eligible) {
        throw 'A9_78_SMOKE_PACKAGE_IDENTITY'
    }

    $report = Join-Path $root 'product-startup.json'
    Run-Electron -Label 'product' -TimeoutMs 80000 -Arguments @($app, '--portable', '--mvp-id=A9-78-WIN10-DEV',
        ('--smoke-report=' + $report), ('--a9-smoke-workspace=' + $workspace), '--smoke-timeout-ms=60000')
    $startup = [IO.File]::ReadAllText($report, $utf8) | ConvertFrom-Json
    $case = @($startup.cases | Where-Object { $_.case_id -ceq 'PRODUCT_ENTRY_START_RENDER_EXIT' })
    if ($startup.exit_code -ne 0 -or $case.Count -ne 1 -or $case[0].status -cne 'PASS' -or
        $case[0].metrics.renderer_ready -ne $true -or $case[0].metrics.runtime_error_count -ne 0 -or
        $startup.environment.platform -cne 'win32' -or $startup.environment.arch -cne 'x64' -or
        $startup.environment.electron -cne '22.3.27' -or $startup.environment.node -cne '16.17.1' -or
        $startup.environment.product_root -ine (Join-Path $app 'product') -or
        $startup.environment.user_data -ine (Join-Path $release 'portable-data')) {
        throw 'A9_78_SMOKE_STARTUP_REPORT'
    }

    Run-Electron -Label 'office' -TimeoutMs 120000 -NodeMode -Arguments @($driver, '--packaged-win10', $storage, $app, $fixture)
    $office = [IO.File]::ReadAllText((Join-Path $root 'office.stdout.log'), $utf8) | ConvertFrom-Json
    if ($office.status -cne 'PASS' -or $office.packagedApp -ine $app -or $office.jobs -ne 7 -or
        $office.python -cne 'PASS' -or $office.busybox -cne 'PASS' -or $office.sqlite -cne 'PASS' -or
        $office.xls -cne 'PASS' -or $office.reconciliation -cne 'PASS' -or $office.abi -cne '110') {
        throw 'A9_78_SMOKE_OFFICE_REPORT'
    }
    if (Get-ChildItem -LiteralPath $testingTemp -Force | Where-Object { $_.Name -match '^win7-agent-(office|a9-78-excel)-' }) {
        throw 'A9_78_SMOKE_OFFICE_TEMP_RESIDUE'
    }
    $status = 'PASS'
} catch {
    $failure = $_.Exception.Message
    Stage ('FAIL ' + $failure)
} finally {
    if ($scratch -and -not $preserveScratch) {
        try {
            Remove-Item -LiteralPath $scratch -Force -Recurse
            if (Test-Path -LiteralPath $scratch) { throw 'A9_78_SMOKE_TEMP_RESIDUE' }
            $cleanup = 'PASS'
        } catch {
            $cleanup = 'FAIL'
            $status = 'FAIL'
            if (-not $failure) { $failure = $_.Exception.Message }
            Stage ('CLEANUP FAIL ' + $_.Exception.Message)
        }
    }
    Stage ('RESULT ' + $status + ' CLEANUP ' + $cleanup)
    $result = [ordered]@{ schema_version = 1; status = $status; evidence_class = 'DEV_CHANNEL';
        package_sha256 = 'd8b31e369c61b38c55b3edcd93e1211b20d6d0927ec98013bfcda0121c814091';
        smoke_inputs_sha256 = $InputSha256; host = $env:COMPUTERNAME; account_sid = $sid;
        session = $SessionId; integrity = 'Medium'; started_utc = $started; finished_utc = [DateTime]::UtcNow.ToString('o');
        cleanup = $cleanup; failure = $failure; win7 = 'NOT_PERFORMED' }
    $pending = Join-Path $root 'smoke-result.pending'
    [IO.File]::WriteAllText($pending, ($result | ConvertTo-Json) + "`n", $utf8)
    [IO.File]::Move($pending, (Join-Path $root 'smoke-result.json'))
}
if ($status -ne 'PASS') { exit 1 }
