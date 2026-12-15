param([Parameter(Mandatory=$true)][string]$EvidenceDirectory,[ValidateSet('approval','question','question-other')][string]$Kind='approval')
$ErrorActionPreference='Stop'
$appRoot=Split-Path $PSScriptRoot -Parent
$evidence=Join-Path ([IO.Path]::GetFullPath($EvidenceDirectory)) ('run-'+[DateTime]::UtcNow.ToString('yyyyMMddHHmmssfff'))
New-Item -ItemType Directory -Force -Path $evidence | Out-Null
$fixture=Join-Path $evidence 'AiMicroWorkBuddyFixture.exe'
$state=Join-Path $evidence 'fixture-state.json'
if (!(Test-Path -LiteralPath $fixture)) {
    Add-Type -TypeDefinition (Get-Content -LiteralPath (Join-Path $PSScriptRoot 'workbuddy-ui-fixture.cs') -Raw -Encoding UTF8) -ReferencedAssemblies System.Windows.Forms,System.Drawing,Accessibility -OutputAssembly $fixture -OutputType WindowsApplication
}
# 控制台隐藏；模拟面板本身用于验证真实 UIA 焦点和蓝框显示。
$process=Start-Process -FilePath $fixture -ArgumentList ('"'+$state+'" '+$Kind) -WindowStyle Hidden -PassThru
try {
    $deadline=[DateTime]::UtcNow.AddSeconds(10)
    while(!(Test-Path -LiteralPath $state)) {if([DateTime]::UtcNow -gt $deadline){throw '模拟窗口未启动'}; Start-Sleep -Milliseconds 50}
    $env:AI_MICRO_UI_FIXTURE_STATE=$state
    $env:AI_MICRO_UI_FIXTURE_KIND=$Kind
    $env:AI_MICRO_UI_FIXTURE_PID=[string]$process.Id
    Push-Location $appRoot
    try {
        & cargo test --manifest-path src-tauri/Cargo.toml --lib workbuddy_ui::tests::device_events_drive_isolated_uia_fixture -- --ignored --exact --nocapture
        if($LASTEXITCODE -ne 0){throw '设备事件模拟测试失败'}
    } finally {Pop-Location}
} finally {
    Remove-Item Env:AI_MICRO_UI_FIXTURE_KIND -ErrorAction SilentlyContinue
    Remove-Item Env:AI_MICRO_UI_FIXTURE_STATE -ErrorAction SilentlyContinue
    Remove-Item Env:AI_MICRO_UI_FIXTURE_PID -ErrorAction SilentlyContinue
    if(!$process.HasExited){Stop-Process -Id $process.Id -Force}
}
