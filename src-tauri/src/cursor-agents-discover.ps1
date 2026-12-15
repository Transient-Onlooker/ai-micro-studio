$ErrorActionPreference = 'SilentlyContinue'
$candidates = [System.Collections.Generic.List[string]]::new()
function Add-CursorCandidate([string]$value) {
  if ([string]::IsNullOrWhiteSpace($value)) { return }
  $value = [Environment]::ExpandEnvironmentVariables($value.Trim().Trim('"'))
  if (Test-Path -LiteralPath $value -PathType Container) { $value = Join-Path $value 'Cursor.exe' }
  if ((Split-Path $value -Leaf) -ieq 'Cursor.exe' -and (Test-Path -LiteralPath $value -PathType Leaf)) {
    $item = Get-Item -LiteralPath $value
    if ($item.VersionInfo.ProductName -match 'Cursor' -and (Test-Path -LiteralPath (Join-Path $item.DirectoryName 'resources/app/out/main.js'))) { $candidates.Add($item.FullName) }
  }
}
# 优先实际运行位置，再检查系统登记、快捷方式和常规安装目录；不执行发现的命令文本。
Get-Process -Name Cursor | ForEach-Object { Add-CursorCandidate $_.Path }
foreach ($root in @('HKCU:\Software','HKLM:\Software','HKLM:\Software\WOW6432Node')) {
  $appPath = Get-ItemProperty -LiteralPath "$root\Microsoft\Windows\CurrentVersion\App Paths\Cursor.exe"
  if ($appPath) { Add-CursorCandidate $appPath.'(default)' }
  Get-ItemProperty -Path "$root\Microsoft\Windows\CurrentVersion\Uninstall\*" | Where-Object { $_.DisplayName -match '^Cursor(?:\s|$)' } | ForEach-Object {
    Add-CursorCandidate $_.InstallLocation
    $icon = $_.DisplayIcon
    if ($icon -match '^"([^"]+\.exe)"') { Add-CursorCandidate $Matches[1] }
    elseif ($icon -match '^(.+?\.exe)(?:,\d+)?$') { Add-CursorCandidate $Matches[1] }
  }
}
$shell = New-Object -ComObject WScript.Shell
foreach ($folder in @([Environment]::GetFolderPath('Programs'),[Environment]::GetFolderPath('CommonPrograms'),[Environment]::GetFolderPath('Desktop'))) {
  if ($folder) { Get-ChildItem -LiteralPath $folder -Filter '*Cursor*.lnk' -File -Recurse | Select-Object -First 40 | ForEach-Object { Add-CursorCandidate ($shell.CreateShortcut($_.FullName).TargetPath) } }
}
foreach ($folder in @($env:LOCALAPPDATA,$env:ProgramFiles,${env:ProgramFiles(x86)})) {
  if ($folder) { Add-CursorCandidate (Join-Path $folder 'Programs/Cursor/Cursor.exe'); Add-CursorCandidate (Join-Path $folder 'Cursor/Cursor.exe') }
}
Get-Command Cursor.exe -CommandType Application | ForEach-Object { Add-CursorCandidate $_.Source }
$result = @($candidates | Select-Object -Unique)
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
ConvertTo-Json -InputObject $result -Compress
