# Folio 安装/覆盖升级/卸载烟测（T-38）
# 用法：
#   powershell -ExecutionPolicy Bypass -File smoke/install.ps1 -Installer <setup.exe> [-NextInstaller <newer.exe>] [-Msi <x.msi>]
# 约定：只动当前用户的安装目录与 %APPDATA%\app.folio.desktop；失败退出码 1。
param(
  [Parameter(Mandatory = $true)][string]$Installer,
  [string]$NextInstaller = "",
  [string]$Msi = ""
)

$ErrorActionPreference = "Stop"
$log = Join-Path $env:TEMP "folio-install-smoke.log"
function Log($m) { $line = "[{0}] {1}" -f (Get-Date -Format "HH:mm:ss"), $m; Write-Host $line; Add-Content -Path $log -Value $line }
function Fail($m) { Log "FAIL: $m"; exit 1 }

function Find-FolioInstall {
  $root = Join-Path $env:LOCALAPPDATA "Folio"
  foreach ($p in @(
      (Join-Path $root "folio-app.exe"),
      (Join-Path $root "Folio.exe")
    )) { if (Test-Path $p) { return $p } }
  $entry = Get-ChildItem "HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall" -ErrorAction SilentlyContinue |
    ForEach-Object { Get-ItemProperty $_.PSPath } |
    Where-Object { $_.DisplayName -like "Folio*" } | Select-Object -First 1
  if ($entry -and $entry.InstallLocation) {
    foreach ($p in @((Join-Path $entry.InstallLocation "folio-app.exe"), (Join-Path $entry.InstallLocation "Folio.exe"))) {
      if (Test-Path $p) { return $p }
    }
  }
  return $null
}

function Wait-Install([int]$seconds = 60) {
  $deadline = (Get-Date).AddSeconds($seconds)
  while ((Get-Date) -lt $deadline) {
    $exe = Find-FolioInstall
    if ($exe) { return $exe }
    Start-Sleep -Milliseconds 500
  }
  Fail "安装后 $seconds 秒内未找到 folio-app.exe"
}

Log "installer: $Installer"
if (-not (Test-Path $Installer)) { Fail "installer not found" }

# 1) NSIS 静默安装
$p = Start-Process -FilePath $Installer -ArgumentList "/S" -Wait -PassThru
if ($p.ExitCode -ne 0) { Fail "NSIS install exit $($p.ExitCode)" }
$exe = Wait-Install
Log "installed: $exe"

# 2) 版本与启动
$ver = (Get-Item $exe).VersionInfo.FileVersion
Log "FileVersion: $ver"
if (-not $ver) { Fail "FileVersion empty" }

$work = Join-Path $env:TEMP ("folio-smoke-" + [guid]::NewGuid().ToString("N"))
New-Item -ItemType Directory -Path $work | Out-Null
$doc = Join-Path $work "smoke.md"
Set-Content -Path $doc -Value "# Smoke`n`n- [ ] task" -Encoding utf8
$app = Start-Process -FilePath $exe -ArgumentList "`"$doc`"" -PassThru
Start-Sleep -Seconds 4
if ($app.HasExited) { Fail "app exited immediately (code $($app.ExitCode))" }
$data = Join-Path $env:APPDATA "app.folio.desktop"
if (-not (Test-Path (Join-Path $data "folio.db"))) { Log "WARN: folio.db not created in $data" }
$marker = Join-Path $data "smoke-marker.txt"
Set-Content -Path $marker -Value "keep-me" -Encoding ascii
Stop-Process -Id $app.Id -Force -ErrorAction SilentlyContinue
Log "launch OK; marker written"

# 3) 覆盖升级（可选）
if ($NextInstaller) {
  Log "upgrade with: $NextInstaller"
  $p = Start-Process -FilePath $NextInstaller -ArgumentList "/S" -Wait -PassThru
  if ($p.ExitCode -ne 0) { Fail "upgrade exit $($p.ExitCode)" }
  $exe = Wait-Install
  if (-not (Test-Path $marker)) { Fail "user data marker lost after upgrade" }
  if (-not (Test-Path (Join-Path $data "folio.db"))) { Fail "folio.db lost after upgrade" }
  Log "upgrade OK; user data preserved"
}

# 4) MSI（可选）
if ($Msi) {
  Log "MSI install: $Msi"
  $p = Start-Process -FilePath "msiexec.exe" -ArgumentList "/i `"$Msi`" /qn /norestart" -Wait -PassThru
  if ($p.ExitCode -ne 0) { Fail "MSI exit $($p.ExitCode)" }
  Log "MSI install OK"
}

# 5) 卸载（NSIS）
$entry = Get-ChildItem "HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall" -ErrorAction SilentlyContinue |
  ForEach-Object { Get-ItemProperty $_.PSPath } |
  Where-Object { $_.DisplayName -like "Folio*" } | Select-Object -First 1
if ($entry -and $entry.UninstallString) {
  $un = $entry.UninstallString.Trim('"')
  Log "uninstall: $un /S"
  $p = Start-Process -FilePath $un -ArgumentList "/S" -Wait -PassThru
  if ($p.ExitCode -ne 0) { Log "WARN: uninstall exit $($p.ExitCode)" }
  Start-Sleep -Seconds 2
  if (Find-FolioInstall) { Fail "uninstall left folio-app.exe behind" }
  Log "uninstall OK"
} else {
  Log "WARN: uninstall entry not found; skip uninstall check"
}

Log "INSTALL SMOKE OK"
Remove-Item -Recurse -Force $work -ErrorAction SilentlyContinue