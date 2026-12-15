$ErrorActionPreference = 'Stop'
[Console]::InputEncoding = New-Object System.Text.UTF8Encoding($false)
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)
Add-Type -Path (Join-Path $PSScriptRoot 'AiMicro.NativeUia.dll')
$assemblies = @('WindowsBase','System.Windows.Forms','System.Drawing')
foreach ($assembly in $assemblies) { Add-Type -AssemblyName $assembly }
$refs = @((Join-Path $PSScriptRoot 'AiMicro.NativeUia.dll'),[System.Windows.Rect].Assembly.Location,
    [System.Windows.Forms.Form].Assembly.Location,[System.Drawing.Color].Assembly.Location)
Add-Type -TypeDefinition ((Get-Content -LiteralPath (Join-Path $PSScriptRoot 'adapter.cs') -Raw -Encoding UTF8) + [Environment]::NewLine + (Get-Content -LiteralPath (Join-Path $PSScriptRoot 'native.cs') -Raw -Encoding UTF8)) -ReferencedAssemblies $refs
$adapter = New-Object AiMicro.WorkBuddyAdapter
[Console]::WriteLine('{"ready":true}')
while ($null -ne ($line = [Console]::ReadLine())) {
    try {
        $request = $line | ConvertFrom-Json
        $reply = if ($request.action -eq 'inspect') { $adapter.Inspect([long]$request.window) }
            else { $adapter.Execute([long]$request.window, [string]$request.action, [long]$request.expires) }
        [Console]::WriteLine(($reply | ConvertTo-Json -Compress))
    } catch {
        [Console]::WriteLine('{"kind":"error","message":"WorkBuddy 界面暂时不可访问，请检查是否有弹窗或权限限制"}')
    }
}
