# PS2/.NET 3.5 helpers, prepended to each stdin operation by win7-dev.mjs.
$ErrorActionPreference = 'Stop'
$Root = 'C:\A9-DEV'
$AgentSid = 'S-1-5-21-1708701742-428676696-1831205153-1001'
$Utf8 = New-Object System.Text.UTF8Encoding($false)
[Console]::OutputEncoding = $Utf8
function J($v) {
  if ($null -eq $v) { return 'null' }
  $s = ([string]$v).Replace('\','\\'); $s = $s.Replace('"','\"')
  for ($c = 0; $c -lt 32; $c++) { $s = $s.Replace(([string][char]$c),('\u00' + $c.ToString('x2'))) }
  return ('"' + $s + '"')
}
function Emit([string]$fields) { [Console]::WriteLine('{"evidence_class":"DEV_CHANNEL",' + $fields + '}') }
function B($v) { if ([bool]$v) { return 'true' } else { return 'false' } }
function Safe([string]$p) {
  $full = [IO.Path]::GetFullPath($p)
  if ($full -ine $Root -and -not $full.StartsWith(($Root + '\'),[StringComparison]::OrdinalIgnoreCase)) { throw 'PATH_OUTSIDE_ROOT' }
  $current = $full
  while ($null -ne $current) {
    $attr = $null
    try { $attr = [IO.File]::GetAttributes($current) } catch {
      $cause = $_.Exception
      while ($null -ne $cause.InnerException) { $cause = $cause.InnerException }
      if (-not ($cause -is [IO.FileNotFoundException]) -and -not ($cause -is [IO.DirectoryNotFoundException])) { throw }
    }
    if ($null -ne $attr -and ($attr -band [IO.FileAttributes]::ReparsePoint) -ne 0) { throw 'REPARSE_POINT' }
    $current = [IO.Path]::GetDirectoryName($current)
  }
  return $full
}
function Make-Dir([string]$p) { $p = Safe $p; [void][IO.Directory]::CreateDirectory($p); [void](Safe $p) }
function Tree([string]$p) {
  $p = Safe $p
  if (-not [IO.Directory]::Exists($p)) { return }
  foreach ($item in (New-Object IO.DirectoryInfo($p)).GetFileSystemInfos()) {
    [void](Safe $item.FullName)
    if (($item.Attributes -band [IO.FileAttributes]::Directory) -ne 0) { Tree $item.FullName } else { $item }
  }
}
function Hash([string]$p) {
  $p = Safe $p
  $f = [IO.File]::OpenRead($p); $h = [Security.Cryptography.SHA256]::Create()
  try { $hex = [BitConverter]::ToString($h.ComputeHash($f)); $hex = $hex.Replace('-',''); return $hex.ToLowerInvariant() } finally { $h.Clear(); $f.Close() }
}
function Write-Text([string]$p,[string]$text) { $p = Safe $p; [IO.File]::WriteAllText($p,$text,$Utf8) }
function Assert-Identity {
  if ([Environment]::MachineName -ine 'DCCS-CHAIZL-PC') { throw 'MACHINE_NOT_BOUND' }
  $os = @(Get-WmiObject Win32_OperatingSystem -ErrorAction Stop)
  if ($os.Count -ne 1 -or $os[0].BuildNumber -ne '7601' -or $os[0].ServicePackMajorVersion -ne 1 -or $os[0].OSArchitecture -notmatch '64') { throw 'WIN7_SP1_X64_REQUIRED' }
  $id = [Security.Principal.WindowsIdentity]::GetCurrent()
  if ($id.Name -ine ([Environment]::MachineName + '\dccs-chaizl')) { throw 'ADMIN_ACCOUNT_NOT_BOUND' }
  $users = @(Get-WmiObject Win32_UserAccount -Filter "LocalAccount=True AND Name='agent'" -ErrorAction Stop)
  if ($users.Count -ne 1 -or $users[0].SID -cne $AgentSid) { throw 'AGENT_SID_NOT_BOUND' }
}
function A976-WindowActive([DateTime]$at) {
  $text = [string]$D['a976_start']
  if ($text -cnotmatch '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$') { return $false }
  $start = [DateTime]::ParseExact($text,'yyyy-MM-ddTHH:mm:ss.fffZ',[Globalization.CultureInfo]::InvariantCulture,[Globalization.DateTimeStyles]'AssumeUniversal,AdjustToUniversal')
  $end = $start.AddMinutes(120)
  return ($at -ge $start -and $at -lt $end -and $end -le [DateTime]::Parse('2026-11-28T00:00:00Z').ToUniversalTime())
}
function Assert-Active {
  if ($D['holder'] -ceq 'a976-rehearsal' -and -not (A976-WindowActive ([DateTime]::UtcNow))) { throw 'A976_WINDOW_INACTIVE' }
  $expiry = [DateTime]::Parse('2026-11-28T00:00:00Z'); $expiry = $expiry.ToUniversalTime()
  if ([DateTime]::UtcNow -ge $expiry) { throw 'AUTHORIZATION_EXPIRED' }
}
function Lock-Rows {
  $p = Safe ($Root + '\LOCK')
  if (-not [IO.File]::Exists($p)) { return @() }
  $rows = [IO.File]::ReadAllLines($p,$Utf8)
  if ($rows.Length -ne 4 -or $rows[0] -cne '1') { throw 'LOCK_FORMAT_UNKNOWN' }
  return $rows
}
function Assert-Writer {
  if ($D['operation'] -ne 'stop' -and $D['operation'] -ne 'close' -and $D['operation'] -ne 'release') { Assert-Active }
  $rows = @(Lock-Rows)
  if ($rows.Count -ne 4 -or $rows[1] -cne $D['holder'] -or $rows[3] -cne $D['token']) { throw 'LOCK_NOT_OWNED' }
}
function Development-Root-Limit([string]$holder, [DateTime]$at) {
  if ($holder -ceq 'a976-rehearsal' -and (A976-WindowActive $at)) { return [long]37000000000 }
  # A9-66/67 2026-11-13: owner-approved 25 GB DEV_CHANNEL window, exact holder.
  $a9667Start = [DateTime]::Parse('2026-11-13T11:00:00.000Z').ToUniversalTime()
  $a9667End = [DateTime]::Parse('2026-11-13T15:00:00.000Z').ToUniversalTime()
  if ($holder -ceq 'a946lanrx' -and $at -ge $a9667Start -and $at -lt $a9667End) { return [long]25000000000 }
  # ENGINEERING_03 section 10.12: owner-approved file sorting probe, this window only.
  $fileSortStart = [DateTime]::Parse('2026-11-11T03:21:21.650Z').ToUniversalTime()
  $fileSortEnd = [DateTime]::Parse('2026-11-11T04:21:21.650Z').ToUniversalTime()
  if ($holder -ceq 'a946lanrx' -and $at -ge $fileSortStart -and $at -lt $fileSortEnd) { return [long]24000000000 }
  # A9-58 section 7.2: owner-approved 24 GB; exact holder and new window.
  $a958Start = [DateTime]::Parse('2026-11-11T01:34:31.856Z').ToUniversalTime()
  $a958End = [DateTime]::Parse('2026-11-11T02:34:31.856Z').ToUniversalTime()
  if ($holder -ceq 'a946lanrx' -and $at -ge $a958Start -and $at -lt $a958End) { return [long]24000000000 }
  # A9-57 section 6.4: owner-approved 23 GB; exact holder and window.
  $a957Start = [DateTime]::Parse('2026-11-10T08:11:28.130Z').ToUniversalTime()
  $a957End = [DateTime]::Parse('2026-11-10T09:11:28.130Z').ToUniversalTime()
  if ($holder -ceq 'a946lanrx' -and $at -ge $a957Start -and $at -lt $a957End) { return [long]23000000000 }
  # A9-44 section 9.18 K6: second alpha.4 shortest-chain run, exact holder and window only.
  $a4wSecondStart = [DateTime]::Parse('2026-11-04T04:41:05.000Z').ToUniversalTime()
  $a4wSecondEnd = [DateTime]::Parse('2026-11-04T06:11:05.000Z').ToUniversalTime()
  if ($holder -ceq 'a4w-c980ca14' -and $at -ge $a4wSecondStart -and $at -lt $a4wSecondEnd) { return [long]24000000000 }
  # A9-44 section 9.18 K3: alpha.4 shortest-chain run, exact holder and window only.
  $a4wStart = [DateTime]::Parse('2026-11-04T04:11:39.000Z').ToUniversalTime()
  $a4wEnd = [DateTime]::Parse('2026-11-04T05:41:39.000Z').ToUniversalTime()
  if ($holder -ceq 'a4w-c0c02003' -and $at -ge $a4wStart -and $at -lt $a4wEnd) { return [long]24000000000 }
  # A9-44 section 9.13: separately approved second window, same holder; no takeover.
  $a944SecondStart = [DateTime]::Parse('2026-11-01T10:20:42.758211Z').ToUniversalTime()
  $a944SecondEnd = [DateTime]::Parse('2026-11-01T11:20:42.758211Z').ToUniversalTime()
  if ($holder -ceq 'a944-0f817a86' -and $at -ge $a944SecondStart -and $at -lt $a944SecondEnd) { return [long]35000000000 }
  # A9-44 section 9.9: exact holder, original window; no general quota change.
  $a944Start = [DateTime]::Parse('2026-11-01T09:33:38.965456Z').ToUniversalTime()
  $a944End = [DateTime]::Parse('2026-11-01T10:24:58.038253Z').ToUniversalTime()
  if ($holder -ceq 'a944-0f817a86' -and $at -ge $a944Start -and $at -lt $a944End) { return [long]35000000000 }
  # ADR-0310: separately approved fifth window.
  $fifthStart = [DateTime]::Parse('2026-10-31T01:16:21.000Z').ToUniversalTime()
  $fifthEnd = [DateTime]::Parse('2026-10-31T02:46:21.000Z').ToUniversalTime()
  if ($holder -ceq 'a942-751c-7f41ca1c' -and $at -ge $fifthStart -and $at -lt $fifthEnd) { return [long]35000000000 }
  # ADR-0308: separately approved fourth window.
  $fourthStart = [DateTime]::Parse('2026-10-30T23:45:35.980Z').ToUniversalTime()
  $fourthEnd = [DateTime]::Parse('2026-10-31T01:15:35.980Z').ToUniversalTime()
  if ($holder -ceq 'a942-751c-7f41ca1c' -and $at -ge $fourthStart -and $at -lt $fourthEnd) { return [long]30000000000 }
  # ADR-0306/0307: exact A9-43 holder and existing third window only.
  $start = [DateTime]::Parse('2026-10-30T15:55:13.975Z').ToUniversalTime()
  $end = [DateTime]::Parse('2026-10-30T18:56:32.708Z').ToUniversalTime()
  if ($holder -ceq 'a942-751c-7f41ca1c' -and $at -ge $start -and $at -lt $end) { return [long]24000000000 }
  return [long]20000000000
}
function Capacity([long]$incoming) {
  $disks = @(Get-WmiObject Win32_LogicalDisk -Filter "DeviceID='C:'" -ErrorAction Stop)
  if ($disks.Count -ne 1 -or $null -eq $disks[0].FreeSpace) { throw 'DISK_SPACE_UNKNOWN' }
  [long]$used = 0
  foreach ($file in @(Tree $Root)) { $used += $file.Length }
  [long]$free = $disks[0].FreeSpace
  [long]$limit = Development-Root-Limit $D['holder'] ([DateTime]::UtcNow)
  if ($free -lt 50000000000 -or $used -gt $limit -or ($free - $incoming) -lt 50000000000 -or ($used + $incoming) -gt $limit) { throw 'DISK_LIMIT' }
  return @($free,$used)
}
function Scheduler {
  $svc = New-Object -ComObject 'Schedule.Service'; $svc.Connect()
  return $svc.GetFolder('\')
}
function Folder-Tasks($folder) {
  foreach ($task in @($folder.GetTasks(1))) { if ($task.Name.StartsWith('A9-DEV-',[StringComparison]::OrdinalIgnoreCase)) { $task } }
  foreach ($child in @($folder.GetFolders(0))) { Folder-Tasks $child }
}
function Dev-Tasks { return @(Folder-Tasks (Scheduler)) }
function Dev-Processes {
  return @(Get-WmiObject Win32_Process -ErrorAction Stop | Where-Object { $_.ExecutablePath -and $_.ExecutablePath.StartsWith(($Root + '\'),[StringComparison]::OrdinalIgnoreCase) })
}
function Run-Prefix([string]$name) {
  if ($name -match '^A9-DEV-([a-f0-9]{8})-') { return $matches[1] }
  if ($name -match '^([a-f0-9]{8})-') { return $matches[1] }
  return $null
}
function Stop-Marker([string]$name) {
  $prefix = Run-Prefix $name
  if ($null -ne $prefix) { return Safe ($Root + '\.channel\stop-' + $prefix) }
  return Safe ($Root + '\.channel\stop')
}
function Console-Session {
  $rows = @(& "$env:SystemRoot\System32\qwinsta.exe" console 2>&1)
  if ($LASTEXITCODE -ne 0) { throw 'CONSOLE_QUERY_FAILED' }
  $found = @()
  $activeChinese = ([string][char]0x8fd0) + ([string][char]0x884c) + ([string][char]0x4e2d)
  foreach ($row in $rows) {
    if ([string]$row -match '^\s*>?\s*console\s+(\S+)\s+(\d+)\s+(\S+)(?:\s+.*)?$') {
      if (($matches[1] -ine 'agent' -and $matches[1] -ine ([Environment]::MachineName + '\agent')) -or ($matches[3] -ine 'Active' -and $matches[3] -cne $activeChinese)) { throw 'AGENT_NOT_ACTIVE_CONSOLE' }
      $found += [int]$matches[2]
    }
  }
  if ($found.Count -ne 1 -or $found[0] -lt 1) { throw 'CONSOLE_SESSION_UNKNOWN' }
  $owners = 0
  foreach ($p in @(Get-WmiObject Win32_Process -Filter "Name='explorer.exe'" -ErrorAction Stop)) {
    if ($p.SessionId -eq $found[0]) { $o = $p.GetOwner(); if ($o.ReturnValue -eq 0 -and $o.User -ieq 'agent' -and $o.Domain -ieq [Environment]::MachineName) { $owners++ } }
  }
  if ($owners -lt 1) { throw 'CONSOLE_OWNER_UNKNOWN' }
  $locked = @(Get-WmiObject Win32_Process -Filter "Name='LogonUI.exe'" -ErrorAction Stop | Where-Object { $_.SessionId -eq $found[0] })
  if ($locked.Count -ne 0) { throw 'CONSOLE_LOCKED' }
  return $found[0]
}
