param([string]$RegistryScript = (Join-Path (Split-Path -Parent $PSScriptRoot) 'writer-registry.ps1'))

$ErrorActionPreference = 'Stop'
$controller = Split-Path -Parent $PSScriptRoot
. (Join-Path $controller 'launcher-common.ps1')
$scratch = Join-Path ([IO.Path]::GetTempPath()) ('a9-r14-observer-' + [Guid]::NewGuid().ToString('N'))
$prep = $scratch
$image = 'C:\A9-DEV\test\electron.exe'
$commandLine = $image + ' --test'
$creator = $PID + 1
$parent = @{ProcessId=$creator;CreationDate='20261128092341.000000+000'}
$session = [Diagnostics.Process]::GetCurrentProcess().SessionId
$ownerSid = 'S-1-5-21-1708701742-428676696-1831205153-1001'

function New-Row($overrides, [string]$sid) {
  $properties = @{
    ProcessId=$PID;ParentProcessId=$creator;CreationDate='20261128092342.000000+000'
    ExecutablePath=$image;CommandLine=$commandLine;SessionId=$session;ThreadCount=1;OwnerSid=$sid
  }
  foreach ($field in $overrides.Keys) { $properties[$field] = $overrides[$field] }
  $row = New-Object PSObject -Property $properties
  $row | Add-Member ScriptMethod GetOwnerSid { @{ReturnValue=0;Sid=$this.OwnerSid} }
  return $row
}

function Invoke-RegistrationCase($case) {
  . $RegistryScript
  $script:RegistryFile = Join-Path $scratch ($case.Name + '.jsonl')
  $script:Queries = 0
  # Stub only the WMI/time/Job platform calls. The registration and JSONL are real.
  function Query-PidBounded([int]$processId) {
    if ($processId -ne $snapshot.ProcessId) { throw 'WRONG_PID_QUERIED' }
    $script:Queries++
    return ,$freshRows
  }
  function Creation-Ticks([string]$value) {
    return [DateTime]::ParseExact($value.Substring(0,14),'yyyyMMddHHmmss',[Globalization.CultureInfo]::InvariantCulture).Ticks
  }
  function Launcher-Job([int]$processId) { return @{Json='{}'} }

  $snapshot = New-Row $case.Snapshot $ownerSid
  $freshRows = @()
  if ($null -ne $case.Fresh) {
    $freshSid = if ($case.Sid) { $case.Sid } else { $ownerSid }
    foreach ($fields in $case.Fresh) { $freshRows += (New-Row $fields $freshSid) }
  }
  try {
    $failure = ''
    $detail = ''
    $registrationParent = if ($case.NoParent) { $null } else { $parent }
    try {
      if ($case.Observe) {
        $script:TaskInstance = @{ProcessId=$PID;CreationDate=$parent.CreationDate}
        $script:ObservationComplete = $true
        Observe-Tree @($snapshot)
      } else { Register-Instance $snapshot 'descendant' $registrationParent }
    } catch {
      $failure = $_.Exception.Message
      $detail = Exception-Detail $_
    }
    if ($failure -cne [string]$case.Error) { throw "expected error '$($case.Error)', got '$failure'" }
    if ($script:Queries -ne $case.Queries) { throw "expected $($case.Queries) PID queries, got $script:Queries" }
    if ($case.Observe) {
      $latched = ''
      try { Observe-Tree @($snapshot) } catch { $latched = $_.Exception.Message }
      if ($latched -cne 'EXIT_OBSERVATION_FAULTED') { throw 'observation fault did not stop the next pass' }
      if ($script:Queries -ne $case.Queries) { throw 'faulted observation queried the PID again' }
    }
    if ($case.Error) {
      if ($script:Registered.Count -ne 0 -or [IO.File]::Exists($script:RegistryFile)) { throw 'rejected identity was registered' }
      if ($case.Reason) {
        $expected = $case.Error + ':' + $case.Reason
        if ($detail -cne $expected) { throw "expected stop detail '$expected', got '$detail'" }
      }
      return
    }
    $rows = @([IO.File]::ReadAllLines($script:RegistryFile,$Utf8) | ConvertFrom-Json)
    if ($rows.Count -ne 1 -or $rows[0].state -cne $case.State -or $rows[0].pid -ne $PID -or $rows[0].creation_date -cne $snapshot.CreationDate) {
      throw 'registry row does not record the expected process generation'
    }
    $live = Count-BlockingWriters
    if ($case.State -ceq 'REGISTERED') {
      if ($live -ne 1 -or $rows[0].image_path -cne $image -or $script:Registered[(Instance-Key $snapshot)].CommandLine -cne $commandLine) {
        throw 'registered writer lost its identity or stopped blocking finish'
      }
    } elseif ($live -ne 0) { throw 'confirmed exited process still blocks finish' }
  } finally { Close-Observers }
}

$unknown = 'PROCESS_FIELDS_UNKNOWN'
$cases = @(
  @{Name='complete-snapshot';Snapshot=@{};Queries=0;State='REGISTERED'}
  @{Name='fills-image';Snapshot=@{ExecutablePath=$null};Fresh=@{};Queries=1;State='REGISTERED'}
  @{Name='fills-command';Snapshot=@{CommandLine=''};Fresh=@{};Queries=1;State='REGISTERED'}
  @{Name='multiple-recheck-rows';Snapshot=@{ExecutablePath=$null};Fresh=@(@{},@{ProcessId=$PID+2});Queries=1;Error=$unknown;Reason='RECHECK_ROW_COUNT'}
  @{Name='different-pid';Snapshot=@{ExecutablePath=$null};Fresh=@{ProcessId=$PID+2};Queries=1;Error=$unknown;Reason='RECHECK_PID_MISMATCH'}
  @{Name='reused-pid';Snapshot=@{ExecutablePath=$null};Fresh=@{CreationDate='20261128092343.000000+000'};Queries=1;Error=$unknown;Reason='RECHECK_CREATION_DATE_MISMATCH'}
  @{Name='snapshot-parent-missing';Snapshot=@{ExecutablePath=$null;ParentProcessId=$null};Fresh=@{};NoParent=$true;Queries=1;Error=$unknown;Reason='SNAPSHOT_PARENT_PID_MISSING'}
  @{Name='different-parent';Snapshot=@{ExecutablePath=$null};Fresh=@{ParentProcessId=$creator+1};Queries=1;Error=$unknown;Reason='RECHECK_PARENT_PID_MISMATCH'}
  @{Name='snapshot-session-missing';Snapshot=@{ExecutablePath=$null;SessionId=$null};Fresh=@{};Queries=1;Error=$unknown;Reason='SNAPSHOT_SESSION_MISSING'}
  @{Name='different-session';Snapshot=@{ExecutablePath=$null};Fresh=@{SessionId=$session+1};Queries=1;Error=$unknown;Reason='RECHECK_SESSION_MISMATCH'}
  @{Name='still-missing-image';Snapshot=@{ExecutablePath=$null};Fresh=@{ExecutablePath=$null};Queries=1;Error=$unknown;Reason='RECHECK_IMAGE_MISSING'}
  @{Name='still-missing-command';Snapshot=@{ExecutablePath=$null};Fresh=@{CommandLine=$null};Queries=1;Error=$unknown;Reason='RECHECK_COMMAND_LINE_MISSING'}
  @{Name='conflicting-image';Snapshot=@{CommandLine=$null};Fresh=@{ExecutablePath='C:\Other\electron.exe'};Queries=1;Error=$unknown;Reason='RECHECK_IMAGE_MISMATCH'}
  @{Name='conflicting-command';Snapshot=@{ExecutablePath=$null};Fresh=@{CommandLine='different command'};Queries=1;Error=$unknown;Reason='RECHECK_COMMAND_LINE_MISMATCH'}
  @{Name='observation-latches-first-reason';Observe=$true;Snapshot=@{ProcessId=$PID+2;ParentProcessId=$PID;ExecutablePath=$null};Fresh=@{ProcessId=$PID+2;ParentProcessId=$PID;ExecutablePath=$null;CommandLine=$null};Queries=1;Error=$unknown;Reason='RECHECK_IMAGE_MISSING'}
  @{Name='checks-owner';Snapshot=@{ExecutablePath=$null};Fresh=@{};Sid='S-1-5-18';Queries=1;Error='TREE_OWNER_MISMATCH'}
  @{Name='exited-before-register';Snapshot=@{ExecutablePath=$null};Queries=1;State='EXITED_BEFORE_REGISTER'}
  @{Name='contradictory-exit-row';Snapshot=@{ExecutablePath=$null;CommandLine=$null;ThreadCount=0};Fresh=@{};Queries=1;Error=$unknown}
)

$failures = 0
try {
  $tools = [IO.Directory]::CreateDirectory((Join-Path $prep 'tools'))
  Copy-Item -LiteralPath (Join-Path $controller 'environment-process.ps1') -Destination $tools.FullName
  foreach ($case in $cases) {
    try { Invoke-RegistrationCase $case; Write-Output "PASS $($case.Name)" }
    catch { $failures++; Write-Output "FAIL $($case.Name): $($_.Exception.Message)" }
  }
} finally { if ([IO.Directory]::Exists($scratch)) { [IO.Directory]::Delete($scratch,$true) } }
Write-Output "writer registry: $($cases.Count - $failures) passed, $failures failed"
if ($failures -ne 0) { exit 1 }
