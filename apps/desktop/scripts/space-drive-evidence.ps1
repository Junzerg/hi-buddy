# Collects raw secure-space drive evidence on any Windows machine: a host baseline or a machine
# inside the DataCloak (DACS) space. Evidence only: no assertions and no pass/fail verdicts, so the
# in-space review can first establish the real ground truth (which drives are actually managed)
# before any expectation is codified into a regression. It mirrors what installer/space.nsh reads:
# the DCubeAgent registration file (content and ACL), the WMI no-size fixed-drive candidate query
# (both via Get-CimInstance and via the installer's exact cscript JS), per-drive
# GetDriveTypeW/GetVolumeInformationW/QueryDosDeviceW output, and the volume-label suffix the
# detection scans for. Run it on the host first, then inside the space, and compare the reports:
#
#   powershell -NoProfile -ExecutionPolicy Bypass -File space-drive-evidence.ps1 [-OutFile <path>]
param([string]$OutFile = (Join-Path $env:TEMP ("space-drive-evidence-{0}.txt" -f (Get-Date -Format 'yyyyMMdd-HHmmss'))))

$ErrorActionPreference = 'Continue'
# Add-Type was suspected to fail inside the DACS sandbox (compiled assembly landing in %TEMP%),
# but a real in-space run on 2026-12-23 compiled it successfully and captured device paths, so
# that failure is unconfirmed; the WMI fallback below is kept purely as robustness (a fallback
# report trades device paths for drive type + WMI labels) and never aborts the report.
$native = $false
try {
  Add-Type -MemberDefinition @'
[DllImport("kernel32.dll", CharSet=CharSet.Unicode)] public static extern uint QueryDosDevice(string lpDeviceName, System.Text.StringBuilder lpTargetPath, int ucchMax);
[DllImport("kernel32.dll", CharSet=CharSet.Unicode)] public static extern uint GetDriveTypeW(string lpRootPathName);
[DllImport("kernel32.dll", CharSet=CharSet.Unicode)] public static extern bool GetVolumeInformationW(string lpRootPathName, System.Text.StringBuilder lpVolumeNameBuffer, uint nVolumeNameSize, out uint lpVolumeSerialNumber, out uint lpMaximumComponentLength, out uint lpFileSystemFlags, System.Text.StringBuilder lpFileSystemNameBuffer, uint nFileSystemNameSize);
'@ -Name SpaceEvidence -Namespace Win
  $native = $true
} catch {
  $native = $false
}

$lines = New-Object System.Collections.Generic.List[string]
function Add-Section([string]$title) { $lines.Add(''); $lines.Add("==== $title ====") }
function Add-Line([string]$text) { $lines.Add($text) }

# The space-label suffix must be built from Unicode code points: this file has no BOM, so Windows
# PowerShell 5.1 parses it in the ANSI codepage (GBK on zh-CN systems) and a literal Chinese
# suffix would arrive garbled and never match a real label. Same trick as space.nsh's ${U+...}
# escapes. This file's comments are ASCII-only for the same reason.
$spaceSuffix = -join ([char]0x672C, [char]0x5730, [char]0x7A7A, [char]0x95F4)

Add-Section 'machine'
Add-Line ("host      : $env:COMPUTERNAME  user: $env:USERNAME")
Add-Line ("time      : $(Get-Date -Format o)   powershell: $($PSVersionTable.PSVersion)")
Add-Line ("program   : $env:PROGRAMDATA")

# The installer gates detection on this file's existence (space.nsh) but never reads it; its
# content, format, and ACL are open questions for the anchor-based hardening, so dump all three.
Add-Section 'diskpath_setting.txt (existence / ACL / raw content)'
$configDir = Join-Path $env:PROGRAMDATA 'DCubeAgent\Config'
$settingFile = Join-Path $configDir 'diskpath_setting.txt'
if (Test-Path -LiteralPath $settingFile) {
  Add-Line "exists    : yes"
  Add-Line (icacls $configDir 2>&1 | Out-String).TrimEnd()
  Add-Line (icacls $settingFile 2>&1 | Out-String).TrimEnd()
  Add-Line '--- raw content (next section) ---'
  Add-Line (Get-Content -LiteralPath $settingFile -Raw 2>&1 | Out-String).TrimEnd()
} else {
  Add-Line "exists    : no ($settingFile)"
}

Add-Section 'Win32_LogicalDisk (all drives, full attributes)'
(Get-CimInstance Win32_LogicalDisk | Select-Object DeviceID, DriveType, Size, FreeSpace, VolumeName, FileSystem, ProviderName |
  Format-Table -AutoSize | Out-String -Width 200).TrimEnd() -split "`r?`n" | ForEach-Object { if ($_.Trim()) { Add-Line $_ } }

# The installer's candidate list is this exact filter (space.nsh); the cscript run below adds the
# installer's real code path (JScript + WMI scripting host) on top of the CIM equivalent.
Add-Section 'installer-view WMI candidates (DriveType = 3 AND (Size IS NULL OR Size = 0))'
Add-Line ('cim      : ' + ((Get-CimInstance Win32_LogicalDisk -Filter 'DriveType = 3 AND (Size IS NULL OR Size = 0)' |
  Select-Object -ExpandProperty DeviceID | Sort-Object) -join ' '))
$queryJs = Join-Path $env:TEMP 'space-evidence-managed-drive.js'
@'
var e = new Enumerator(GetObject("winmgmts:\\\\.\\root\\cimv2").ExecQuery("SELECT DeviceID FROM Win32_LogicalDisk WHERE DriveType = 3 AND (Size IS NULL OR Size = 0)"));
var s = "";
for (; !e.atEnd(); e.moveNext()) s += e.item().DeviceID;
WScript.Echo(s);
'@ | Set-Content -LiteralPath $queryJs -Encoding Ascii
$cscript = (& cscript //nologo $queryJs 2>&1 | Out-String).TrimEnd()
Add-Line "cscript  : $cscript"
Remove-Item -LiteralPath $queryJs -ErrorAction SilentlyContinue

# Per-drive view: what the installer actually probes (GetDriveTypeW fixed check, the volume-label
# suffix scan) plus the device path that distinguishes real volumes, DACS virtual disks
# (\Device\DACSVDiskVolume*), and SUBST aliases (\??\...). When native P/Invoke is unavailable
# (sandbox), the WMI row substitutes: its DriveType matches (3 = fixed) and VolumeName has the label.
Add-Section 'per-drive view (C-Z: drive type / label / device path)'
$nameBuffer = New-Object System.Text.StringBuilder 512
$fsBuffer = New-Object System.Text.StringBuilder 512
$serial = 0
$maxComponent = 0
$fsFlags = 0
$wmiByLetter = @{}
Get-CimInstance Win32_LogicalDisk | ForEach-Object { $wmiByLetter[$_.DeviceID.Substring(0, 1)] = $_ }
$driveInfos = @()
foreach ($letterCode in 67..90) {
  $root = "$([char]$letterCode):"
  $info = @{ root = $root; type = $null; label = ''; labelReadable = $false; device = 'n/a' }
  if ($native) {
    $info.type = [Win.SpaceEvidence]::GetDriveTypeW("$root\")
    if ($info.type -eq 1) { continue } # DRIVE_NO_ROOT_DIR: no such letter, keep the report tight
    if ([Win.SpaceEvidence]::GetVolumeInformationW("$root\", $nameBuffer, 512, [ref]$serial, [ref]$maxComponent, [ref]$fsFlags, $fsBuffer, 512)) {
      $info.label = $nameBuffer.ToString()
      $info.labelReadable = $true
    }
    $target = New-Object System.Text.StringBuilder 1024
    if ([Win.SpaceEvidence]::QueryDosDevice($root, $target, 1024) -gt 0) { $info.device = $target.ToString() } else { $info.device = 'QueryDosDeviceW failed' }
  } else {
    $wmi = $wmiByLetter[$root.Substring(0, 1)]
    if (-not $wmi) { continue } # WMI only enumerates existing letters
    $info.type = $wmi.DriveType
    if ($wmi.VolumeName) { $info.label = $wmi.VolumeName; $info.labelReadable = $true }
  }
  $driveInfos += $info
  Add-Line ("{0}  type:{1}  label:[{2}]  device:{3}" -f $info.root, $info.type, $info.label, $info.device)
}
if (-not $native) { Add-Line '(native P/Invoke unavailable - WMI fallback in effect; QueryDosDeviceW device paths not captured)' }

Add-Section ('volume-label suffix scan ("' + $spaceSuffix + '" tail, as InstallerResolveSecureSpace applies it)')
$matched = $false
foreach ($info in $driveInfos) {
  if ($info.type -ne 3) { continue }
  if (-not $info.labelReadable) {
    Add-Line ("unreadable: {0}  (label query failed; a labeled but locked managed root would also be invisible to the installer)" -f $info.root)
    continue
  }
  if ($info.label.Length -ge 4 -and $info.label.Substring($info.label.Length - 4) -eq $spaceSuffix) {
    Add-Line ("match    : {0}  label:[{1}]" -f $info.root, $info.label)
    $matched = $true
  } else {
    Add-Line ("no match : {0}  label:[{1}]" -f $info.root, $info.label)
  }
}
if (-not $matched) { Add-Line 'no drive label ends with the space suffix; the installer treats this host as outside the space' }

Set-Content -LiteralPath $OutFile -Value $lines -Encoding UTF8
Write-Output ($lines -join "`r`n")
Write-Output "`nreport saved to: $OutFile"
