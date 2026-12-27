param([string]$VsixPath=(Join-Path $PSScriptRoot '..\ai-micro-cursor-0.1.2.vsix'))
$ErrorActionPreference='Stop'
$cli=Join-Path $env:LOCALAPPDATA 'Programs\cursor\resources\app\bin\cursor.cmd'
if(!(Test-Path -LiteralPath $cli)){throw 'Cursor not found—please install Cursor first'}
if(!(Test-Path -LiteralPath $VsixPath)){throw 'Bundled Cursor extension package not found'}
$configDir=Join-Path $env:APPDATA 'cn.diyshare.ai-micro.companion'
New-Item -ItemType Directory -Force $configDir | Out-Null
$tokenPath=Join-Path $configDir 'cursor-bridge-token'
if(!(Test-Path -LiteralPath $tokenPath)){[IO.File]::WriteAllText($tokenPath,[guid]::NewGuid().ToString())}
& $cli --install-extension $VsixPath --force
if($LASTEXITCODE -ne 0){throw 'Cursor extension installation failed'}
Write-Output 'Cursor extension installed. Restart Cursor, then enable Cursor in AI Micro Studio.'
