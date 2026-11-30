param([Parameter(Mandatory=$true)][string]$RequestPath)

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$process = $null
$imageHandle = $null
$app = $null
$document = $null
$ownsApp = $false
$code = 'WPS_PREFLIGHT_FAILED'
$phase = 'preflight'

function Write-Result([string]$ResultCode, [string]$Phase, [int]$OwnedPid, [string]$CloseCode = '') {
    $value = @{ schemaVersion = 1; code = $ResultCode; phase = $Phase; ownedPid = $OwnedPid }
    if ($CloseCode) { $value.closeCode = $CloseCode }
    [Console]::WriteLine(($value | ConvertTo-Json -Compress))
}

function Assert-Owner($Process, $Application) {
    if ($Process.HasExited) { throw 'OWNED_PROCESS_EXITED' }
    $window = [IntPtr]([long]$Application.Hwnd)
    [uint32]$owner = 0
    $thread = [A9Probe.Window]::GetWindowThreadProcessId($window, [ref]$owner)
    if ($window -eq [IntPtr]::Zero -or $thread -eq 0 -or $owner -ne $Process.Id -or $Process.HasExited) {
        throw 'COM_OWNER_MISMATCH'
    }
}

try {
    if ($PSVersionTable.PSEdition -ne 'Desktop' -or $PSVersionTable.PSVersion.Major -ne 5 -or
        $PSVersionTable.PSVersion.Minor -ne 1 -or [Threading.Thread]::CurrentThread.GetApartmentState() -ne 'STA' -or
        -not [Environment]::Is64BitProcess -or -not [Environment]::UserInteractive) {
        throw 'WINDOWS_POWERSHELL_51_STA_REQUIRED'
    }
    $self = [Diagnostics.Process]::GetCurrentProcess()
    $identity = [Security.Principal.WindowsIdentity]::GetCurrent()
    $principal = [Security.Principal.WindowsPrincipal]::new($identity)
    if ($self.SessionId -eq 0 -or $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
        throw 'ORDINARY_DESKTOP_REQUIRED'
    }
    $request = [IO.File]::ReadAllText($RequestPath, [Text.Encoding]::UTF8) | ConvertFrom-Json
    if ($request.kind -eq 'doc') {
        $progId = 'KWPS.Application'
        $alertMode = 0
        $format = 16
    } elseif ($request.kind -eq 'ppt') {
        $progId = 'KWPP.Application'
        $alertMode = 1
        $format = 24
    } else { throw 'INVALID_FIXTURE_KIND' }

    foreach ($existing in [Diagnostics.Process]::GetProcesses()) {
        try {
            if ($existing.ProcessName -in @('wps', 'wpp', 'et') -and $existing.SessionId -eq $self.SessionId) {
                $code = 'WPS_SESSION_IN_USE'
                throw 'OFFICE_ALREADY_RUNNING'
            }
        } finally { $existing.Dispose() }
    }

    Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
namespace A9Probe {
    public static class Window {
        [DllImport("user32.dll")]
        public static extern uint GetWindowThreadProcessId(IntPtr hwnd, out uint pid);
        [DllImport("kernel32.dll", SetLastError=true)]
        public static extern bool IsProcessInJob(IntPtr process, IntPtr job, out bool inJob);
    }
}
'@
    [bool]$inJob = $false
    if (-not [A9Probe.Window]::IsProcessInJob($self.Handle, [IntPtr]::Zero, [ref]$inJob) -or -not $inJob) {
        throw 'WORKER_JOB_REQUIRED'
    }
    $phase = 'ownership'
    $code = 'WPS_OWNERSHIP_UNPROVEN'
    $imageHandle = [IO.File]::Open($request.wpsPath, [IO.FileMode]::Open, [IO.FileAccess]::Read, [IO.FileShare]::Read)
    $digest = [Security.Cryptography.SHA256]::Create()
    try { $imageHash = [BitConverter]::ToString($digest.ComputeHash($imageHandle)).Replace('-', '').ToLowerInvariant() }
    finally { $digest.Dispose() }
    if ($imageHash -cne $request.wpsHash) { throw 'WPS_IMAGE_CHANGED' }
    $start = New-Object Diagnostics.ProcessStartInfo
    $start.FileName = $request.wpsPath
    $start.UseShellExecute = $false
    $start.WorkingDirectory = [IO.Path]::GetDirectoryName($RequestPath)
    $start.Arguments = '/Automation'
    $process = [Diagnostics.Process]::Start($start)
    if ($null -eq $process) { throw 'PROCESS_START_FAILED' }
    # Open and hold the exact process object until the document and COM proxy close.
    $heldHandle = $process.Handle
    if ($heldHandle -eq [IntPtr]::Zero -or $process.HasExited -or $process.SessionId -ne $self.SessionId) {
        throw 'PROCESS_IDENTITY_MISMATCH'
    }
    $inJob = $false
    if (-not [A9Probe.Window]::IsProcessInJob($heldHandle, [IntPtr]::Zero, [ref]$inJob) -or -not $inJob) {
        throw 'WPS_JOB_REQUIRED'
    }

    $wait = [Diagnostics.Stopwatch]::StartNew()
    while ($null -eq $app -and $wait.ElapsedMilliseconds -lt 8000 -and -not $process.HasExited) {
        try {
            # ROT lookup only. COM activation could launch a process outside the D-013 Job.
            $app = [Runtime.InteropServices.Marshal]::GetActiveObject($progId)
        } catch {
            $com = $_.Exception
            while ($null -ne $com -and -not ($com -is [Runtime.InteropServices.COMException])) {
                $com = $com.InnerException
            }
            if ($null -eq $com -or $com.HResult -ne -2147221021) { throw }
            Start-Sleep -Milliseconds 150
        }
    }
    if ($null -eq $app) { throw 'ACTIVE_OBJECT_UNAVAILABLE' }
    Assert-Owner $process $app
    if (-not [string]::Equals($process.MainModule.FileName, $request.wpsPath, [StringComparison]::OrdinalIgnoreCase)) {
        throw 'PROCESS_IDENTITY_MISMATCH'
    }
    if (($request.kind -eq 'doc' -and $app.Documents.Count -ne 0) -or
        ($request.kind -eq 'ppt' -and $app.Presentations.Count -ne 0)) { throw 'INSTANCE_NOT_EMPTY' }
    $ownsApp = $true

    $phase = 'configure'
    $code = 'WPS_SILENT_MODE_UNPROVEN'
    $app.AutomationSecurity = 3
    $app.DisplayAlerts = $alertMode
    if ([int]$app.AutomationSecurity -ne 3 -or [int]$app.DisplayAlerts -ne $alertMode) {
        throw 'AUTOMATION_OPTIONS_NOT_APPLIED'
    }

    $phase = 'open'
    $code = 'WPS_OPEN_FAILED'
    Assert-Owner $process $app
    if ($request.kind -eq 'doc') {
        # ConfirmConversions=false, ReadOnly=true, AddToRecentFiles=false, fixed
        # wrong password on encrypted fixtures, Visible=false, NoEncodingDialog=true.
        $missing = [Type]::Missing
        $wrongPassword = [Guid]::NewGuid().ToString('N')
        $document = $app.Documents.Open($request.inputPath, $false, $true, $false, $wrongPassword,
            $missing, $false, $wrongPassword, $missing, $missing, $missing, $false, $false, $missing, $true)
        if (-not $document.ReadOnly) { throw 'READ_ONLY_REQUIRED' }
    } else {
        # ReadOnly=msoTrue, Untitled=msoFalse, WithWindow=msoFalse.
        $document = $app.Presentations.Open($request.inputPath, -1, 0, 0)
        if ([int]$document.ReadOnly -ne -1) { throw 'READ_ONLY_REQUIRED' }
    }

    $phase = 'save'
    $code = 'WPS_CONVERSION_FAILED'
    Assert-Owner $process $app
    if ([IO.File]::Exists($request.outputPath)) { throw 'OUTPUT_EXISTS' }
    $document.SaveAs($request.outputPath, $format)
    $code = 'WPS_OK'
} catch {
    # COM exceptions may contain document names or contents. Report only the fixed phase.
} finally {
    $closeCode = ''
    if ($ownsApp) {
        if ($process.HasExited) {
            $closeCode = 'WPS_EXIT_FAILED'
        } else {
            try {
                Assert-Owner $process $app
                if ($null -ne $document) {
                    if ($request.kind -eq 'doc') { $document.Close(0) }
                    else { $document.Saved = -1; $document.Close() }
                }
                Assert-Owner $process $app
                if ($request.kind -eq 'doc') { $app.Quit(0) }
                else { $app.Quit() }
            } catch {
                $closeCode = 'WPS_CLOSE_FAILED'
            }
        }
    }
    if ($null -ne $document) {
        try { [void][Runtime.InteropServices.Marshal]::ReleaseComObject($document) }
        catch { if (-not $closeCode) { $closeCode = 'WPS_CLOSE_FAILED' } }
    }
    if ($null -ne $app) {
        try { [void][Runtime.InteropServices.Marshal]::ReleaseComObject($app) }
        catch { if (-not $closeCode) { $closeCode = 'WPS_CLOSE_FAILED' } }
    }
    if ($ownsApp -and $null -ne $process) {
        try {
            if (-not $process.WaitForExit(5000)) {
                if (-not $closeCode) { $closeCode = 'WPS_EXIT_UNCONFIRMED' }
            } elseif ($process.ExitCode -ne 0) {
                if (-not $closeCode) { $closeCode = 'WPS_EXIT_FAILED' }
            }
        } catch {
            if (-not $closeCode) { $closeCode = 'WPS_EXIT_UNCONFIRMED' }
        }
    }
    if ($closeCode -and $code -eq 'WPS_OK') {
        $code = 'WPS_CLOSE_FAILED'
        $phase = 'close'
    }
    $ownedPid = 0
    if ($ownsApp) { $ownedPid = $process.Id }
    if ($null -ne $process) { $process.Dispose() }
    if ($null -ne $imageHandle) { $imageHandle.Dispose() }
    if ($code -eq 'WPS_OK') { $phase = 'complete' }
    Write-Result $code $phase $ownedPid $closeCode
}
if ($code -ne 'WPS_OK') { exit 1 }
exit 0
