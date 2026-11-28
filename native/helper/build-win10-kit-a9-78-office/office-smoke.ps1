# Windows PowerShell 5.1. This file is sourced after the exact kit check.

function New-A9OfficeRequest($Name, $Kind, $Executable, $Version, $Identity, $Cwd, $Command) {
    $programArgs = if ($Kind -ceq 'python') { @('-X', 'utf8', '-B', $Command) } else { @('ash', '-c', $Command) }
    return [ordered]@{
        schemaVersion = 3; profileId = 'a9-trusted-shell-current-user-v2'; requestId = "d013-a9-78-$Name"
        executable = $Executable; shellPath = $Executable; shellKind = $Kind; shellSource = 'package_fixed'
        shellVersion = $Version; shellIdentity = $Identity; command = $Command; argv = @($programArgs)
        cwd = $Cwd; envOverlay = [ordered]@{}; managed = $false; deadlineMode = 'none'
        maxStdoutBytes = 8192; maxStderrBytes = 8192; outputEncoding = [ordered]@{ stdout = 'utf-8'; stderr = 'utf-8' }
    }
}

function Invoke-A9OfficeRequest($Name, $Helper, $HelperSha, $Request, $ErrorCode = '', $ErrorMessage = '', $Control = '') {
    $stem = Join-Path $EvidenceRoot "a9-78-office-$Name"
    $utf8 = New-Object Text.UTF8Encoding($false, $true)
    $json = $Request | ConvertTo-Json -Depth 8 -Compress
    [IO.File]::WriteAllText("$stem-request.json", $json + "`n", $utf8)
    if ($Control) { [IO.File]::WriteAllText("$stem-control.json", $Control + "`n", $utf8) }
    if ((Get-A9Sha $Helper) -cne $HelperSha) { throw "OFFICE_HELPER_DRIFT:$Name" }
    $capture = [A9V26Capture]::Run($Helper, $json, $Control, "$stem-stdout.jsonl", "$stem-stderr.bin", 0, [bool]$Control)
    if ($capture.TimedOut -or $capture.ReaderFailed -or $capture.ExitCode -ne 0 -or
        (Get-Item -LiteralPath "$stem-stderr.bin").Length -ne 0 -or (Get-A9Sha $Helper) -cne $HelperSha) {
        throw "OFFICE_CAPTURE_OR_HELPER_IDENTITY:$Name"
    }
    $raw = $utf8.GetString([IO.File]::ReadAllBytes("$stem-stdout.jsonl"))
    if (-not $raw.EndsWith("`n")) { throw "OFFICE_FRAME_TERMINATOR:$Name" }
    $frames = @($raw.Substring(0, $raw.Length - 1).Split("`n") | ForEach-Object { ConvertFrom-Json -InputObject $_ })
    if ($frames.Count -ne $capture.FrameMs.Count -or @($frames | Where-Object {
        $_.schemaVersion -ne $Request.schemaVersion -or $_.requestId -cne $Request.requestId
    }).Count -gt 0) { throw "OFFICE_FRAME_IDENTITY:$Name" }
    if ($ErrorCode) {
        if ($frames.Count -ne 1 -or $frames[0].type -cne 'error' -or $frames[0].error -cne $ErrorCode -or
            $frames[0].message -cne $ErrorMessage -or $raw.Contains('D013_FORBIDDEN_OVERLAY_VALUE')) {
            throw "OFFICE_REJECTION_MISSING:$Name"
        }
        return
    }
    $started = $frames[0]
    $terminal = $frames[-1]
    if ($frames.Count -lt 3 -or $started.type -cne 'execution_started' -or $started.helperPid -ne $capture.HelperPid -or
        $started.childPid -le 0 -or $started.ready.childJobAssignmentVerified -ne $true -or
        $started.ready.inputDetached -ne $true -or $started.ready.stdoutCaptureReady -ne $true -or
        $started.ready.stderrCaptureReady -ne $true -or $terminal.type -cne 'execution_result' -or
        $terminal.status -cne 'completed' -or $terminal.containmentVerified -ne $true -or
        $terminal.cleanupConfirmed -ne $true -or $terminal.workDirAclModified -ne $false -or
        $terminal.inputDetached -ne $true -or $terminal.outputTruncated -ne $false -or
        $terminal.hostJob.detected -ne $false -or $terminal.hostJob.breakaway -cne 'none' -or
        $terminal.hostJob.childJobAssignmentVerified -ne $true -or $terminal.timedOut -ne $false -or
        $terminal.idleTimedOut -ne $false -or $terminal.canceled -ne [bool]$Control) { throw "OFFICE_LIFECYCLE:$Name" }
    foreach ($frame in @($started, $terminal)) {
        $token = $frame.tokenAudit
        if ($token.source -cne 'suspended_child_process_token' -or $token.verified -ne $true -or
            $token.tokenMode -cne 'current_user' -or $token.tokenType -cne 'primary' -or $token.sameUser -ne $true -or
            $token.restrictedToken -ne $false -or $token.lowIntegrity -ne $false -or
            $token.integritySid -cne 'S-1-16-8192' -or $token.integrityRid -ne 8192) { throw "OFFICE_TOKEN:$Name" }
    }
    $output = New-Object IO.MemoryStream
    try {
        for ($index = 0; $index -lt $frames.Count; $index++) {
            $frame = $frames[$index]
            if ($frame.profileId -cne $Request.profileId) { throw "OFFICE_FRAME_PROFILE:$Name" }
            if ($index -eq 0 -or $index -eq $frames.Count - 1) { continue }
            if ($frame.type -cne 'output_chunk' -or $frame.stream -cne 'stdout' -or $frame.seq -ne $index -or
                $frame.streamOffset -ne $output.Length) { throw "OFFICE_OUTPUT_SEQUENCE:$Name" }
            $bytes = [Convert]::FromBase64String($frame.dataBase64)
            if ($bytes.Length -ne $frame.byteLength -or [Convert]::ToBase64String($bytes) -cne $frame.dataBase64 -or
                $output.Length + $bytes.Length -gt $Request.maxStdoutBytes) { throw "OFFICE_OUTPUT_BYTES:$Name" }
            $output.Write($bytes, 0, $bytes.Length)
        }
        if ($terminal.lastOutputSeq -ne $frames.Count - 2 -or $terminal.stdout.rawBytesRead -ne $output.Length -or
            $terminal.stdout.emittedBytes -ne $output.Length -or $terminal.stdout.omittedBytes -ne 0 -or
            $terminal.stderr.rawBytesRead -ne 0 -or $terminal.stderr.emittedBytes -ne 0 -or $terminal.stderr.omittedBytes -ne 0) {
            throw "OFFICE_OUTPUT_ACCOUNTING:$Name"
        }
        if ($Control) {
            # TerminateJobObject supplies 1 to every process in this test.
            # The fixture child would otherwise exit 73 after a bounded wait.
            if (-not $capture.CancelWritten -or -not $capture.IdentityPinnedBeforeControl -or
                -not $capture.LifecycleSettled -or $capture.RootAliveAfterHelperExit -or $capture.ChildAliveAfterHelperExit -or
                $started.childPid -ne $capture.RootPid -or $capture.RootExitCode -ne 1 -or $capture.ChildExitCode -ne 1 -or
                $terminal.exitCode -ne $capture.RootExitCode -or $capture.ExitMs -le 0 -or $capture.ExitMs -ge 30000) {
                throw "OFFICE_CANCEL_NOT_PROVEN:$Name"
            }
        } elseif ($terminal.exitCode -ne 0) { throw "OFFICE_CHILD_EXIT:$Name" }
        return [pscustomobject]@{ output = $utf8.GetString($output.ToArray()); capture = $capture }
    } finally { $output.Dispose() }
}

function New-A9ChangedImageCopy($Source, $Destination, $OriginalSha) {
    [IO.File]::Copy($Source, $Destination)
    $copy = [IO.File]::Open($Destination, [IO.FileMode]::Append, [IO.FileAccess]::Write, [IO.FileShare]::None)
    try { $copy.WriteByte(0xA9) } finally { $copy.Dispose() }
    $digest = Get-A9Sha $Destination
    if ($digest -ceq $OriginalSha) { throw 'OFFICE_REPLACEMENT_FIXTURE_NOT_CHANGED' }
    return $digest
}

function Invoke-A9OfficeSmoke($BuiltHelper, $HelperSha, $SmokeRoot, $OfficeLock, $Python, $ArtifactsRoot) {
    $cn = [string][char]0x4E2D + [char]0x6587
    $package = Join-Path $SmokeRoot ($cn + ' ' + [char]0x7A7A + [char]0x683C)
    $native = Join-Path $package 'resources\native'
    $officeRoot = Join-Path $native 'office'
    $runner = Join-Path $native 'runner'
    $null = [IO.Directory]::CreateDirectory($runner)
    $helper = Join-Path $runner 'spike02_helper.exe'
    if ((Get-A9Sha $BuiltHelper) -cne $HelperSha) { throw 'OFFICE_PE_HELPER_MISMATCH' }
    [IO.File]::Copy($BuiltHelper, $helper)
    $officeLockPath = Join-Path $KitRoot 'release\win7-product-v3\a9-78-office-input-lock.json'
    $stager = Join-Path $KitRoot 'scripts\release\stage-a9-78-office-inputs.py'
    # Escape a trailing directory separator before the closing Windows argv quote.
    $artifactArgument = $ArtifactsRoot -replace '(\\+)$', '$1$1'
    $stageArgs = '-I -B -X utf8 "{0}" --artifacts "{1}" --output "{2}"' -f $stager, $artifactArgument, $officeRoot
    $stageStdout = Join-Path $EvidenceRoot 'office-stage-stdout.txt'
    $stageStderr = Join-Path $EvidenceRoot 'office-stage-stderr.txt'
    $stage = Get-ValidatedProcessCapture -Context 'A9-78 locked office stage' -Items @(
        Invoke-Utf8ProcessBytes $Python $stageArgs $null $stageStdout $stageStderr 120000
    )
    if ($stage.exit_code -ne 0 -or $stage.stderr_size -ne 0) { throw 'OFFICE_STAGE_FAILED' }
    $manifest = Join-Path $officeRoot 'a9-office-inputs-manifest.json'
    [IO.File]::Copy($manifest, (Join-Path $EvidenceRoot 'a9-78-office-inputs-manifest.json'))

    $pythonExe = Join-Path $officeRoot 'python\python.exe'
    $busyboxExe = Join-Path $officeRoot 'busybox\busybox64.exe'
    if ((Get-A9Sha $pythonExe) -cne $OfficeLock.python.pythonExeSha256 -or
        (Get-A9Sha $busyboxExe) -cne $OfficeLock.busybox.sha256) { throw 'OFFICE_STAGED_IMAGE_PIN_MISMATCH' }
    $work = Join-Path $package ($cn + ' work')
    $cancelWork = Join-Path $package 'cancel'
    $negativeWork = Join-Path $package 'rejections'
    $fixture = Join-Path $KitRoot 'office-probe.py'
    foreach ($directory in @($work, $cancelWork, $negativeWork)) { Ensure-Directory $directory }
    $script = Join-Path $work 'a9-run.py'
    $cancelScript = Join-Path $cancelWork 'a9-run.py'
    [IO.File]::Copy($fixture, $script)
    [IO.File]::Copy($fixture, $cancelScript)

    $pythonRequest = New-A9OfficeRequest 'python' 'python' $pythonExe $OfficeLock.python.version $OfficeLock.python.pythonExeSha256 $work $script
    $pythonResult = Invoke-A9OfficeRequest 'python' $helper $helperSha $pythonRequest
    $probe = ConvertFrom-Json -InputObject $pythonResult.output
    if ($probe.marker -cne "A9_D013_$cn" -or $probe.runtime -cne $OfficeLock.python.version -or
        $probe.utf8_mode -ne 1 -or $probe.no_bytecode -ne $true -or $probe.cwd -ine $work -or
        $probe.script -ine $script -or $probe.executable -ine $pythonExe) { throw 'OFFICE_PYTHON_PROBE_MISMATCH' }
    $site = Join-Path $officeRoot 'python\Lib\site-packages'
    $modules = @('openpyxl', 'et_xmlfile', 'xlrd')
    for ($index = 0; $index -lt $modules.Count; $index++) {
        $module = $modules[$index]
        if ($probe.wheels.$module -cne $OfficeLock.python.wheels[$index].version -or
            -not ([string]$probe.wheel_files.$module).StartsWith("$site\$module\", [StringComparison]::OrdinalIgnoreCase)) {
            throw "OFFICE_PYTHON_WHEEL_MISMATCH:$module"
        }
    }
    $command = 'printf %s A9_BOX_FILE > busybox-marker.txt && printf %s A9_BOX_OK'
    $boxRequest = New-A9OfficeRequest 'busybox' 'busybox' $busyboxExe $OfficeLock.busybox.version $OfficeLock.busybox.sha256 $work $command
    $boxResult = Invoke-A9OfficeRequest 'busybox' $helper $helperSha $boxRequest
    $marker = [IO.File]::ReadAllBytes((Join-Path $work 'busybox-marker.txt'))
    [IO.File]::WriteAllBytes((Join-Path $EvidenceRoot 'a9-78-office-busybox-marker.bin'), $marker)
    if ($boxResult.output -cne 'A9_BOX_OK' -or [Text.Encoding]::ASCII.GetString($marker) -cne 'A9_BOX_FILE') {
        throw 'OFFICE_BUSYBOX_PROBE_MISMATCH'
    }

    # Same approved bytes at an existing, non-package path.
    $wrongExe = Join-Path $package 'busybox64.exe'
    [IO.File]::Copy($busyboxExe, $wrongExe)
    $wrongPath = New-A9OfficeRequest 'wrong-path' 'busybox' $wrongExe $OfficeLock.busybox.version (Get-A9Sha $wrongExe) $negativeWork $command
    Invoke-A9OfficeRequest 'wrong-path' $helper $helperSha $wrongPath 'SHELL_HOST_REJECTED' `
        'packaged executable is outside its fixed package path'

    # Copy the helper to a separate package tree so the healthy package is immutable.
    $substituteNative = Join-Path $SmokeRoot 'replacement\resources\native'
    $null = [IO.Directory]::CreateDirectory((Join-Path $substituteNative 'runner'))
    $null = [IO.Directory]::CreateDirectory((Join-Path $substituteNative 'office\busybox'))
    $null = [IO.Directory]::CreateDirectory((Join-Path $substituteNative 'office\python'))
    $replacementHelper = Join-Path $substituteNative 'runner\spike02_helper.exe'
    $replaced = Join-Path $substituteNative 'office\busybox\busybox64.exe'
    $replacedPython = Join-Path $substituteNative 'office\python\python.exe'
    [IO.File]::Copy($BuiltHelper, $replacementHelper)
    $replacedSha = New-A9ChangedImageCopy $busyboxExe $replaced $OfficeLock.busybox.sha256
    $replacedPythonSha = New-A9ChangedImageCopy $pythonExe $replacedPython $OfficeLock.python.pythonExeSha256
    $wrongHash = New-A9OfficeRequest 'wrong-declared-hash' 'busybox' $busyboxExe $OfficeLock.busybox.version $replacedSha $negativeWork $command
    Invoke-A9OfficeRequest 'wrong-declared-hash' $helper $helperSha $wrongHash 'SHELL_IDENTITY_REJECTED' `
        'packaged executable does not match the declared SHA-256'
    $substitute = New-A9OfficeRequest 'replaced-image' 'busybox' $replaced $OfficeLock.busybox.version $replacedSha $negativeWork $command
    Invoke-A9OfficeRequest 'replaced-image' $replacementHelper $helperSha $substitute 'SHELL_IDENTITY_REJECTED' `
        'packaged BusyBox does not match its built-in SHA-256 pin'
    $pythonSubstitute = New-A9OfficeRequest 'python-replaced-image' 'python' $replacedPython `
        $OfficeLock.python.version $replacedPythonSha $negativeWork $script
    Invoke-A9OfficeRequest 'python-replaced-image' $replacementHelper $helperSha $pythonSubstitute 'SHELL_IDENTITY_REJECTED' `
        'packaged Python does not match its built-in SHA-256 pin'

    $badArgv = New-A9OfficeRequest 'bad-argv' 'busybox' $busyboxExe $OfficeLock.busybox.version $OfficeLock.busybox.sha256 $negativeWork $command
    $badArgv.argv = @('ash', '-c', $command + '; printf BAD_ARGV')
    Invoke-A9OfficeRequest 'bad-argv' $helper $helperSha $badArgv 'SHELL_HOST_REJECTED' `
        'packaged BusyBox argv does not match its fixed template'
    $badPythonArgv = New-A9OfficeRequest 'python-bad-argv' 'python' $pythonExe `
        $OfficeLock.python.version $OfficeLock.python.pythonExeSha256 $negativeWork $script
    $badPythonArgv.argv = @('-c', 'print("BAD_ARGV")')
    Invoke-A9OfficeRequest 'python-bad-argv' $helper $helperSha $badPythonArgv 'SHELL_HOST_REJECTED' `
        'packaged Python argv does not match its fixed template'
    foreach ($name in @('legacy-schema','explicit-shell','managed-reject','env-overlay-reject')) {
        $request = New-A9OfficeRequest $name 'busybox' $busyboxExe $OfficeLock.busybox.version $OfficeLock.busybox.sha256 $negativeWork $command
        if ($name -eq 'legacy-schema') {
            $request.schemaVersion = 2
            $request.profileId = 'a9-trusted-shell-current-user-v1'
            $request.Remove('outputEncoding')
            $message = 'invalid request: packaged program requires protocol v3'
        } elseif ($name -eq 'explicit-shell') {
            $request.shellSource = 'workspace_explicit'
            $message = 'invalid request: packaged program requires package_fixed shell source'
        } elseif ($name -eq 'managed-reject') {
            $request.managed = $true
            $message = 'invalid request: packaged program requires foreground execution'
        } else {
            $request.envOverlay = [ordered]@{ A9_MODE = 'D013_FORBIDDEN_OVERLAY_VALUE' }
            $message = 'invalid request: packaged program requires an empty environment overlay'
        }
        Invoke-A9OfficeRequest $name $helper $helperSha $request 'JSON_PARSE_FAILED' $message
    }
    if (@(Get-ChildItem -LiteralPath $negativeWork -Force).Count -ne 0) { throw 'OFFICE_REJECTION_SIDE_EFFECT' }

    $cancel = New-A9OfficeRequest 'cancel' 'python' $pythonExe $OfficeLock.python.version $OfficeLock.python.pythonExeSha256 $cancelWork $cancelScript
    $control = [ordered]@{ schemaVersion = 3; type = 'cancel'; requestId = $cancel.requestId } | ConvertTo-Json -Compress
    $result = Invoke-A9OfficeRequest 'cancel' $helper $helperSha $cancel '' '' $control
    $processes = $result.capture
    Write-Json ([ordered]@{
        schema_version = 1; run_id = $buildRunId; source_commit = $sourceCommit; revision = $profile.revision
        helper_sha256 = $helperSha; tested_helper_path = $helper; replacement_helper_path = $replacementHelper
        office_input_lock_sha256 = (Get-A9Sha $officeLockPath); office_manifest_sha256 = (Get-A9Sha $manifest)
        cases = @($profile.office_contract.cases)
        cancel = [ordered]@{
            helper_pid = $processes.HelperPid; helper_start_ticks = $processes.HelperStartTicks.ToString()
            root_pid = $processes.RootPid; root_parent_pid = $processes.RootParentPid; root_start_ticks = $processes.RootStartTicks.ToString()
            child_pid = $processes.ChildPid; child_parent_pid = $processes.ChildParentPid; child_start_ticks = $processes.ChildStartTicks.ToString()
            root_exit_code = $processes.RootExitCode; child_exit_code = $processes.ChildExitCode
            helper_exit_code = $processes.ExitCode
            control_written = $processes.CancelWritten; identity_pinned_before_control = $processes.IdentityPinnedBeforeControl
            root_alive_after_helper_exit = $processes.RootAliveAfterHelperExit
            child_alive_after_helper_exit = $processes.ChildAliveAfterHelperExit; lifecycle_settled = $processes.LifecycleSettled
            frame_times_ms = @($processes.FrameMs.ToArray()); elapsed_ms = $processes.ExitMs
        }
    }) (Join-Path $EvidenceRoot 'a9-78-office.json')
}
