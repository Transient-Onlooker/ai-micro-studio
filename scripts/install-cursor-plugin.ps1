param([string]$VsixPath=(Join-Path $PSScriptRoot '..\ai-micro-cursor-0.1.2.vsix'))
$ErrorActionPreference='Stop'
$cli=Join-Path $env:LOCALAPPDATA 'Programs\cursor\resources\app\bin\cursor.cmd'
if(!(Test-Path -LiteralPath $cli)){throw '未找到 Cursor，请先安装 Cursor'}
if(!(Test-Path -LiteralPath $VsixPath)){throw '未找到配套 Cursor 扩展包'}
$configDir=Join-Path $env:APPDATA 'cn.diyshare.ai-micro.companion'
New-Item -ItemType Directory -Force $configDir | Out-Null
$tokenPath=Join-Path $configDir 'cursor-bridge-token'
if(!(Test-Path -LiteralPath $tokenPath)){[IO.File]::WriteAllText($tokenPath,[guid]::NewGuid().ToString())}
& $cli --install-extension $VsixPath --force
if($LASTEXITCODE -ne 0){throw 'Cursor 扩展安装失败'}
Write-Output 'Cursor 扩展已安装。请自行重启 Cursor，再在 AI Micro 中启用 Cursor。'
