param([string]$WorkerPath = (Join-Path $PSScriptRoot 'wps-worker.ps1'))

$ErrorActionPreference = 'Stop'
$tokens = $null
$errors = $null
$ast = [System.Management.Automation.Language.Parser]::ParseFile($WorkerPath, [ref]$tokens, [ref]$errors)
if ($errors.Count -ne 0) { throw ($errors | Out-String) }

$main = $ast.EndBlock.Statements | Where-Object { $_ -is [System.Management.Automation.Language.TryStatementAst] }
if ($null -eq $main.Finally) { throw 'Missing worker lifecycle' }
$ownerGuard = $ast.EndBlock.Statements | Where-Object {
    $_ -is [System.Management.Automation.Language.FunctionDefinitionAst] -and $_.Name -eq 'Assert-Owner'
}
if ($null -eq $ownerGuard) { throw 'Missing owner guard' }
. ([ScriptBlock]::Create($ownerGuard.Extent.Text))

# Use the actual worker's startup and finally statements, with Win32 and the COM
# API swapped for fixtures. The script can also load the exact pre-fix worker.
$startupLines = @()
foreach ($statement in $main.Body.Statements) {
    $line = $statement.Extent.Text
    if ($line -eq '$heldHandle = $process.Handle' -or $startupLines.Count -gt 0) { $startupLines += $line }
    if ($line -eq '$ownsApp = $true') { break }
}
$startupCode = $startupLines -join "`n"
$cleanupCode = ($main.Finally.Statements | ForEach-Object { $_.Extent.Text }) -join "`n"
$rotCall = '[Runtime.InteropServices.Marshal]::GetActiveObject'
$releaseCall = '[Runtime.InteropServices.Marshal]::ReleaseComObject'
if (-not $startupCode.Contains($rotCall) -or -not $startupLines.Contains('$ownsApp = $true') -or -not $cleanupCode.Contains($releaseCall)) {
    throw 'Worker fixture did not find the system calls'
}
$startup = [ScriptBlock]::Create($startupCode.Replace($rotCall, '[A9Probe.Fixture]::GetActiveObject'))
$cleanup = [ScriptBlock]::Create($cleanupCode.Replace($releaseCall, '[A9Probe.Fixture]::ReleaseComObject'))
$rotTry = $main.Body.Statements |
    Where-Object { $_ -is [System.Management.Automation.Language.WhileStatementAst] } |
    ForEach-Object { $_.Body.Statements } |
    Where-Object { $_ -is [System.Management.Automation.Language.TryStatementAst] -and $_.Extent.Text.Contains('GetActiveObject') } |
    Select-Object -First 1
if ($null -eq $rotTry -or $rotTry.CatchClauses.Count -ne 1) {
    throw 'Worker fixture did not find the ROT catch block'
}
$rotCatchBody = ($rotTry.CatchClauses[0].Body.Statements | ForEach-Object { $_.Extent.Text }) -join "`n"
$rotCatch = [ScriptBlock]::Create($rotCatchBody)

Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
namespace A9Probe {
    public static class Window {
        public static uint Pid = 123;
        public static uint Thread = 10;
        public static uint GetWindowThreadProcessId(IntPtr hwnd, out uint pid) {
            pid = Pid;
            return Thread;
        }
        public static bool IsProcessInJob(IntPtr handle, IntPtr job, out bool inJob) {
            inJob = handle == new IntPtr(789);
            return true;
        }
    }
    public static class Fixture {
        public const string ImagePath = @"C:\WPS\wps.exe";
        public static int RotMiss = unchecked((int)0x800401E3);
        public static int InitialRotHResult;
        public static int RotCalls;
        public static bool ThrowNonCom;
        public static bool ImageReady;
        public static bool QuitRequested;
        public static bool GracefulExit;
        public static string ActualImagePath;
        public static readonly List<string> Calls = new List<string>();
        public static void Reset() {
            Window.Pid = 123;
            Window.Thread = 10;
            RotCalls = 0;
            InitialRotHResult = 0;
            ThrowNonCom = false;
            ImageReady = true;
            ActualImagePath = ImagePath;
            QuitRequested = false;
            GracefulExit = true;
            Calls.Clear();
        }
        public static FakeApplication GetActiveObject(string progId) {
            Calls.Add("rot");
            RotCalls++;
            if (ThrowNonCom)
                throw new InvalidOperationException("fixture non-com failure");
            if (RotCalls == 1 && InitialRotHResult != 0)
                throw new COMException("fixture ROT response", InitialRotHResult);
            ImageReady = true;
            return new FakeApplication();
        }
        public static int ReleaseComObject(object proxy) {
            Calls.Add(proxy is FakeApplication ? "release-app" : "release-document");
            return 0;
        }
    }
    public class FakeProcess {
        public IntPtr Handle = new IntPtr(789);
        public bool HasExited;
        public int SessionId = 2;
        public int Id = 123;
        public int ExitCode;
        public FakeModule MainModule {
            get {
                Fixture.Calls.Add("image");
                if (!Fixture.ImageReady) throw new InvalidOperationException("fixture image not ready");
                return new FakeModule { FileName = Fixture.ActualImagePath };
            }
        }
        public bool WaitForExit(int milliseconds) {
            Fixture.Calls.Add("wait:" + milliseconds);
            if (Fixture.QuitRequested && Fixture.GracefulExit) HasExited = true;
            return HasExited;
        }
        public void Dispose() {}
    }
    public class FakeModule { public string FileName; }
    public class FakeApplication {
        public int Hwnd = 456;
        public List<int> Documents = new List<int>();
        public List<int> Presentations = new List<int>();
        public void Quit(int saveChanges) {
            Fixture.Calls.Add("quit:" + saveChanges);
            Fixture.QuitRequested = true;
        }
        public void Quit() { Quit(0); }
    }
    public class FakeDocument {
        public int Saved;
        public void Close(int saveChanges) { Fixture.Calls.Add("close:" + saveChanges); }
        public void Close() { Close(0); }
    }
}
'@

function Assert-Equal($Actual, $Expected) {
    if ($Actual -cne $Expected) { throw "Expected [$Expected], got [$Actual]" }
}

# Observe the worker's fixed result fields instead of printing its JSON.
function Write-Result([string]$ResultCode, [string]$Phase, [int]$OwnedPid, [string]$CloseCode) {
    $script:observed = @{ Code = $ResultCode; Phase = $Phase; OwnedPid = $OwnedPid; CloseCode = $CloseCode }
}

$script:failed = 0
function Test-Case([string]$Name, [scriptblock]$Check) {
    [A9Probe.Fixture]::Reset()
    $script:observed = $null
    try {
        & $Check
        Write-Output "PASS $Name"
    } catch {
        $script:failed++
        Write-Output "FAIL ${Name}: $($_.Exception.GetBaseException().Message)"
    }
}

Test-Case 'OWNER: valid window, foreign PID, no thread, no window, exited process' {
    $process = [A9Probe.FakeProcess]::new()
    $app = [A9Probe.FakeApplication]::new()
    Assert-Owner $process $app
    foreach ($case in 'pid', 'thread', 'window', 'exit') {
        [A9Probe.Fixture]::Reset()
        [A9Probe.Window]::Pid = 123
        $app.Hwnd = 456
        $process.HasExited = $false
        $expected = 'COM_OWNER_MISMATCH'
        switch ($case) {
            'pid' { [A9Probe.Window]::Pid = 999 }
            'thread' { [A9Probe.Window]::Thread = 0 }
            'window' { $app.Hwnd = 0 }
            'exit' { $process.HasExited = $true; $expected = 'OWNED_PROCESS_EXITED' }
        }
        $message = $null
        try { Assert-Owner $process $app } catch { $message = $_.Exception.Message }
        Assert-Equal $message $expected
    }
}

$desktop = [pscustomobject]@{ SessionId = 2 }
$docRequest = [pscustomobject]@{ kind = 'doc'; wpsPath = [A9Probe.Fixture]::ImagePath }

Test-Case 'P1: a wrapped ROT miss retries and binds the new instance' {
    [A9Probe.Fixture]::InitialRotHResult = [A9Probe.Fixture]::RotMiss
    $self = $desktop
    $request = $docRequest
    $progId = 'KWPS.Application'
    $process = [A9Probe.FakeProcess]::new()
    $app = $null
    $ownsApp = $false
    . $startup
    Assert-Equal ([A9Probe.Fixture]::RotCalls) 2
    Assert-Equal $ownsApp $true
}

Test-Case 'P1: PS 5.1 wrapped MethodInvocationException in catch body retries MK_E_UNAVAILABLE and rejects others' {
    Assert-Equal $rotTry.CatchClauses[0].CatchTypes.Count 0
    $script:sleepCalls = 0
    function Start-Sleep([int]$Milliseconds) { $script:sleepCalls++ }

    $rotMissErr = [System.Management.Automation.ErrorRecord]::new(
        [System.Management.Automation.MethodInvocationException]::new(
            'wrapped',
            [System.Runtime.InteropServices.COMException]::new('rot miss', [A9Probe.Fixture]::RotMiss)),
        'RotMiss', [System.Management.Automation.ErrorCategory]::InvalidOperation, $null)
    @($rotMissErr) | ForEach-Object $rotCatch
    Assert-Equal $script:sleepCalls 1

    $script:sleepCalls = 0
    $deniedErr = [System.Management.Automation.ErrorRecord]::new(
        [System.Management.Automation.MethodInvocationException]::new(
            'wrapped',
            [System.Runtime.InteropServices.COMException]::new('denied', -2147024891)),
        'AccessDenied', [System.Management.Automation.ErrorCategory]::PermissionDenied, $null)
    $threwDenied = $false
    try { @($deniedErr) | ForEach-Object $rotCatch } catch { $threwDenied = $true }
    Assert-Equal $threwDenied $true
    Assert-Equal $script:sleepCalls 0

    $nonComErr = [System.Management.Automation.ErrorRecord]::new(
        [InvalidOperationException]::new('non-com'),
        'NonCom', [System.Management.Automation.ErrorCategory]::InvalidOperation, $null)
    $threwNonCom = $false
    try { @($nonComErr) | ForEach-Object $rotCatch } catch { $threwNonCom = $true }
    Assert-Equal $threwNonCom $true
    Assert-Equal $script:sleepCalls 0
}

Test-Case 'P1: unexpected COM and non-COM failures are not retried' {
    [A9Probe.Fixture]::InitialRotHResult = -2147024891
    $self = $desktop
    $request = $docRequest
    $progId = 'KWPS.Application'
    $process = [A9Probe.FakeProcess]::new()
    $app = $null
    $ownsApp = $false
    $hresult = 0
    try { . $startup } catch { $hresult = $_.Exception.GetBaseException().HResult }
    Assert-Equal $hresult -2147024891
    Assert-Equal ([A9Probe.Fixture]::RotCalls) 1
    Assert-Equal $ownsApp $false

    [A9Probe.Fixture]::Reset()
    [A9Probe.Fixture]::ThrowNonCom = $true
    $app = $null
    $ownsApp = $false
    $message = $null
    try { . $startup } catch { $message = $_.Exception.GetBaseException().Message }
    Assert-Equal $message 'fixture non-com failure'
    Assert-Equal ([A9Probe.Fixture]::RotCalls) 1
    Assert-Equal $ownsApp $false
}

Test-Case 'P2: a cold image is checked only after the owned ROT window is ready' {
    [A9Probe.Fixture]::ImageReady = $false
    $self = $desktop
    $request = $docRequest
    $progId = 'KWPS.Application'
    $process = [A9Probe.FakeProcess]::new()
    $app = $null
    $ownsApp = $false
    . $startup
    Assert-Equal ([A9Probe.Fixture]::Calls -join ',') 'rot,image'
    Assert-Equal $ownsApp $true
}

Test-Case 'P2: a different image path still fails before acquiring COM ownership' {
    [A9Probe.Fixture]::ActualImagePath = 'C:\Other\wps.exe'
    $self = $desktop
    $request = $docRequest
    $progId = 'KWPS.Application'
    $process = [A9Probe.FakeProcess]::new()
    $app = $null
    $ownsApp = $false
    $message = $null
    try { . $startup } catch { $message = $_.Exception.Message }
    Assert-Equal $message 'PROCESS_IDENTITY_MISMATCH'
    Assert-Equal $ownsApp $false
}

Test-Case 'P2: give the exact process a bounded exit window after releasing COM' {
    $request = $docRequest
    $process = [A9Probe.FakeProcess]::new()
    $app = [A9Probe.FakeApplication]::new()
    $document = [A9Probe.FakeDocument]::new()
    $imageHandle = $null
    $ownsApp = $true
    $code = 'WPS_OK'
    $phase = 'save'
    . $cleanup
    Assert-Equal ([A9Probe.Fixture]::Calls -join ',') 'close:0,quit:0,release-document,release-app,wait:5000'
    Assert-Equal $script:observed.Code 'WPS_OK'
    Assert-Equal $script:observed.Phase 'complete'
}

Test-Case 'P2: exited process and cleanup failure preserve the original open failure' {
    $request = $docRequest
    $process = [A9Probe.FakeProcess]::new()
    $process.HasExited = $true
    $process.ExitCode = 9
    $app = [A9Probe.FakeApplication]::new()
    $document = $null
    $imageHandle = $null
    $ownsApp = $true
    $code = 'WPS_OPEN_FAILED'
    $phase = 'open'
    . $cleanup
    Assert-Equal $script:observed.Code 'WPS_OPEN_FAILED'
    Assert-Equal $script:observed.Phase 'open'
    Assert-Equal $script:observed.CloseCode 'WPS_EXIT_FAILED'
    Assert-Equal ([A9Probe.Fixture]::Calls -join ',') 'release-app,wait:5000'
}

Test-Case 'P2: a process still alive after its grace period does not report success' {
    [A9Probe.Fixture]::GracefulExit = $false
    $request = $docRequest
    $process = [A9Probe.FakeProcess]::new()
    $app = [A9Probe.FakeApplication]::new()
    $document = [A9Probe.FakeDocument]::new()
    $imageHandle = $null
    $ownsApp = $true
    $code = 'WPS_OK'
    $phase = 'save'
    . $cleanup
    Assert-Equal $script:observed.Code 'WPS_CLOSE_FAILED'
    Assert-Equal $script:observed.Phase 'close'
    Assert-Equal $script:observed.CloseCode 'WPS_EXIT_UNCONFIRMED'
}

if ($script:failed -ne 0) { exit 1 }
'A9-79 WPS PowerShell ownership and lifecycle fixtures PASS'
