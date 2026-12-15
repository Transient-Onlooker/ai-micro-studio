param([string]$DshCommand = '')
$ErrorActionPreference='Stop'
# 常见安装目录和卸载登记均可识别，用户不用填写安装路径。
if (!$DshCommand) {
    $roots = @("$env:LOCALAPPDATA\Programs\DeepSeek Harness", "$env:ProgramFiles\DeepSeek Harness")
    foreach ($registryRoot in @('HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall','HKLM:\Software\Microsoft\Windows\CurrentVersion\Uninstall','HKLM:\Software\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall')) {
        foreach ($entry in @(Get-ItemProperty -Path "$registryRoot\*" -ErrorAction SilentlyContinue | Where-Object { $_.DisplayName -eq 'DeepSeek Harness' })) {
            if ($entry.InstallLocation) { $roots += $entry.InstallLocation }
            if ($entry.DisplayIcon) {
                $icon = ($entry.DisplayIcon -replace ',\s*\d+$','').Trim('"')
                if ([IO.Path]::GetExtension($icon) -eq '.exe') { $roots += Split-Path -Parent $icon }
            }
        }
    }
    $DshCommand = $roots | Select-Object -Unique | ForEach-Object { Join-Path $_ 'resources\runtime\cli\bin\dsh.cmd' } | Where-Object { Test-Path -LiteralPath $_ -PathType Leaf } | Select-Object -First 1
}
if (!$DshCommand -or !(Test-Path -LiteralPath $DshCommand -PathType Leaf)) { throw '请先安装 DeepSeek Harness，再启用接入' }
$configDir=Join-Path $env:APPDATA 'cn.diyshare.ai-micro.companion'
$pluginDir=Join-Path $configDir 'plugins\deepseek'
New-Item -ItemType Directory -Force $pluginDir | Out-Null
$tokenPath=Join-Path $configDir 'deepseek-bridge-token'
if(!(Test-Path -LiteralPath $tokenPath)){[IO.File]::WriteAllText($tokenPath,[guid]::NewGuid().ToString())}
$bridgeToken=[IO.File]::ReadAllText($tokenPath).Trim()
$parsed=[guid]::Empty
if(![guid]::TryParse($bridgeToken,[ref]$parsed)){throw '本地接入凭据无效，未覆盖'}
$source=Join-Path $PSScriptRoot '..\plugins\deepseek'
foreach($name in @('package.json','index.js','client.js','client.bundle.js','question-navigation.js','conversation-scroll.js')){Copy-Item -LiteralPath (Join-Path $source $name) -Destination (Join-Path $pluginDir $name)}
$bundlePath=Join-Path $pluginDir 'client.bundle.js'
$bundle=[IO.File]::ReadAllText($bundlePath)
if(!$bundle.Contains('__AI_MICRO_DEEPSEEK_TOKEN__')){throw 'DeepSeek 插件包缺少本机连接模板，请重新构建插件'}
[IO.File]::WriteAllText($bundlePath,$bundle.Replace('__AI_MICRO_DEEPSEEK_TOKEN__',$bridgeToken))
[IO.File]::WriteAllText((Join-Path $pluginDir 'connection.js'),"export const endpoint = 'http://127.0.0.1:27941';`nexport const token = '$bridgeToken';`n")
if(!(Test-Path -LiteralPath $DshCommand)){throw '未找到 DeepSeek 官方桌面命令'}
& $DshCommand plugin --profile desktop add $pluginDir
if($LASTEXITCODE -ne 0){throw 'DeepSeek 插件安装未完成'}
$patchPath=Join-Path $env:USERPROFILE '.dsh\profiles\desktop\cordis.patch.yml'
$original=[IO.File]::ReadAllText($patchPath)
if($original -notmatch '(?m)^\s*(?:-\s*)?id:\s*ai-micro-deepseek\s*$'){
    $meaningful=($original -split "`n" | Where-Object {$_ -notmatch '^\s*(#.*)?$'}) -join "`n"
    if($meaningful.Trim() -eq '[]'){$next="- insert:`n    - id: ai-micro-deepseek`n      name: ai-micro-deepseek`n"}
    elseif($meaningful.TrimStart().StartsWith('-')){$next=$original+"`n- insert:`n    - id: ai-micro-deepseek`n      name: ai-micro-deepseek`n"}
    else{throw '已有插件配置不是预期列表，保留原文件，请通过 Harness 插件页添加 ai-micro-deepseek'}
    if([IO.File]::ReadAllText($patchPath) -ne $original){throw 'Harness 配置刚发生变化，请重试'}
    [IO.File]::WriteAllText($patchPath,$next)
}
Write-Output 'DeepSeek 插件已安装，请重新打开 Harness。其他插件与模型设置保留。'
