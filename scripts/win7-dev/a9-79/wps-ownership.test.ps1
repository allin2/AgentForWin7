$ErrorActionPreference = 'Stop'
$worker = Join-Path $PSScriptRoot 'wps-worker.ps1'
$tokens = $null
$errors = $null
$ast = [System.Management.Automation.Language.Parser]::ParseFile($worker, [ref]$tokens, [ref]$errors)
if ($errors.Count -ne 0) { throw ($errors | Out-String) }
$ownerGuard = $ast.Find({
    param($node)
    $node -is [System.Management.Automation.Language.FunctionDefinitionAst] -and $node.Name -eq 'Assert-Owner'
}, $true)
if ($null -eq $ownerGuard) { throw 'Missing owner guard' }
. ([ScriptBlock]::Create($ownerGuard.Extent.Text))

# Stub the system API only. Execute the worker's same PowerShell guard.
Add-Type -TypeDefinition @'
using System;
namespace A9Probe {
    public static class Window {
        public static uint Pid = 123;
        public static uint Thread = 10;
        public static uint GetWindowThreadProcessId(IntPtr hwnd, out uint pid) {
            pid = Pid;
            return Thread;
        }
    }
}
'@

function Assert-Rejected($process, $application, [string]$expected) {
    try { Assert-Owner $process $application }
    catch {
        if ($_.Exception.Message -eq $expected) { return }
        throw
    }
    throw ('Expected rejection: ' + $expected)
}

$process = [pscustomobject]@{ HasExited = $false; Id = 123 }
$application = [pscustomobject]@{ Hwnd = 456 }
Assert-Owner $process $application
[A9Probe.Window]::Pid = 999
Assert-Rejected $process $application 'COM_OWNER_MISMATCH'
[A9Probe.Window]::Pid = 123
[A9Probe.Window]::Thread = 0
Assert-Rejected $process $application 'COM_OWNER_MISMATCH'
[A9Probe.Window]::Thread = 10
Assert-Rejected $process ([pscustomobject]@{ Hwnd = 0 }) 'COM_OWNER_MISMATCH'
Assert-Rejected ([pscustomobject]@{ HasExited = $true; Id = 123 }) $application 'OWNED_PROCESS_EXITED'
'A9-79 WPS PowerShell ownership fixture PASS'
