# 只编译辅助功能适配器并验证纯规则；不实例化适配器，不读取或操作桌面。
$ErrorActionPreference = 'Stop'
Add-Type -Path (Join-Path $PSScriptRoot '../src-tauri/resources/AiMicro.NativeUia.dll')
foreach ($assembly in @('WindowsBase','System.Windows.Forms','System.Drawing')) { Add-Type -AssemblyName $assembly }
$refs = @((Join-Path $PSScriptRoot '../src-tauri/resources/AiMicro.NativeUia.dll'),[System.Windows.Rect].Assembly.Location,
    [System.Windows.Forms.Form].Assembly.Location,[System.Drawing.Color].Assembly.Location)
Add-Type -TypeDefinition ((Get-Content -LiteralPath (Join-Path $PSScriptRoot '../src-tauri/src/workbuddy-ui.cs') -Raw -Encoding UTF8) + [Environment]::NewLine + (Get-Content -LiteralPath (Join-Path $PSScriptRoot '../src-tauri/src/workbuddy-uia-native.cs') -Raw -Encoding UTF8)) -ReferencedAssemblies $refs
$script:checks = 0
function Check($ok, $message) { if (!$ok) { throw $message }; $script:checks++ }
$allowed = [AiMicro.WorkBuddyAdapter].GetMethod('AllowedProcess', [Reflection.BindingFlags]'NonPublic, Static')
foreach ($name in @('WorkBuddy', 'WorkBuddy-app', 'WORKBUDDY-APP')) {
    Check ($allowed.Invoke($null, @($name))) "应识别主程序 $name"
}
foreach ($name in @('WorkBuddyUpdateService', 'WorkBuddy-app-helper', 'OtherWorkBuddy-app', 'AiMicroWorkBuddyFixture', 'WorkBuddy-app.exe')) {
    Check (!$allowed.Invoke($null, @($name))) "不应识别此进程名 $name"
}
$state = New-Object AiMicro.ChoiceState
Check (!$state.CanConfirm('request-a',3,$true,1000)) '不能默认批准第一项'
Check ($state.Move('request-a',3,1,1000) -eq 0) '首次向下从第一项开始'
Check ($state.Move('request-a',3,1,1001) -eq 1) '下移到第二项'
Check ($state.Move('request-a',3,1,1002) -eq 2) '下移到拒绝'
Check ($state.Move('request-a',3,1,1003) -eq 2) '末尾不循环到允许'
Check ($state.Move('request-a',3,-1,1004) -eq 1) '可以上移'
Check ($state.CanConfirm('request-a',3,$true,1005)) '明确选择且焦点一致可确认'
Check (!$state.CanConfirm('request-b',3,$true,1005)) '新请求不复用上次选择'
Check (!$state.CanConfirm('request-a',3,$false,1005)) '鼠标切走焦点不确认'
Check (!$state.CanConfirm('request-a',3,$true,20000)) '过期选择不确认'
Check ($state.Move('request-b',3,-1,20000) -eq 2) '新请求首次向上选最后一项'
$state.Clear()
Check (!$state.CanConfirm('request-b',3,$true,20001)) '取消后不得再次确认'
Check ([AiMicro.ChoiceState]::IsApproval(@('1 允许','2 本次会话内始终允许','3 拒绝'),'正在尝试访问HTTP地址：存在安全风险')) '识别截图中的三选项授权'
Check ([AiMicro.ChoiceState]::IsApproval(@('Allow once','Deny'),'Permission requested for command')) '支持英文授权'
Check (![AiMicro.ChoiceState]::IsApproval(@('允许','拒绝'),'这是历史说明')) '普通文字不当作授权面板'
Check (![AiMicro.ChoiceState]::IsApproval(@('允许','发送'),'安全风险')) '不混入发送按钮'
Check (![AiMicro.ChoiceState]::IsApproval(@('允许','拒绝','拒绝'),'安全风险')) '重复选项拒绝匹配'
Check (![AiMicro.ChoiceState]::IsApproval(@('本次会话内始终允许','拒绝'),'安全风险')) '不把长期授权当作唯一允许项'
Check ([AiMicro.ChoiceState]::Kind('1 允许访问任何文件') -eq 0) '不通过宽泛子串识别选项'
Check ($state.Move('x',0,1,10) -eq -1) '空面板无选项'
$reply = [AiMicro.UiReply]::new('done','已选中：允许；按 K13 确认') | ConvertTo-Json -Compress | ConvertFrom-Json
Check ($reply.kind -eq 'done' -and $reply.message -eq '已选中：允许；按 K13 确认') '辅助进程回复格式和中文可读取'
# 真实 WorkBuddy 5.11.3 的辅助功能结构：卡片标题、详情和三个按钮同级。
# 用固定布局数据验证匹配，不访问桌面，也不执行任何授权。
function Fragment($id,$name,$x,$y,$width,$height,$button=$false,$enabled=$true) {
    $f=[AiMicro.ApprovalFragment]::new();$f.Id=$id;$f.Name=$name;$f.Left=$x;$f.Top=$y;$f.Width=$width;$f.Height=$height;$f.Button=$button;$f.Enabled=$enabled;return $f
}
$header=Fragment 'h' '正在尝试访问HTTP地址：' 653 773 290 20
$detail=Fragment 'd' '当前命令：curl example.test' 653 830 800 20 $true $false
$one=Fragment 'o1' '1 允许' 645 861 910 40 $true
$two=Fragment 'o2' '2 本次会话内始终允许' 645 901 910 40 $true
$three=Fragment 'o3' '3 拒绝' 645 941 910 40 $true
$flat=@($header,$detail,$one,$two,$three)
$match=[AiMicro.FlatApproval]::Match($flat)
Check ($null -ne $match -and ($match.Options -join ',') -eq 'o1,o2,o3') '平级授权结构按实际行顺序识别'
Check ($null -eq [AiMicro.FlatApproval]::Match(@($detail,$one,$two,$three))) '缺少授权标题不匹配'
Check ($null -eq [AiMicro.FlatApproval]::Match(@($header,$one,$two,$three))) '缺少相邻命令或目标不匹配'
$other=Fragment 'h2' '正在尝试访问文件：' 653 798 290 20
Check ($null -eq [AiMicro.FlatApproval]::Match(@($other)+$flat)) '两个授权标题不能猜测'
$two.Left=1200
Check ($null -eq [AiMicro.FlatApproval]::Match($flat)) '跨列选项不合并'
$two.Left=645;$two.Enabled=$false
Check ($null -eq [AiMicro.FlatApproval]::Match($flat)) '处理中禁用按钮不匹配'
$two.Enabled=$true;$detail.Name='当前命令：curl changed.example.test'
$changed=[AiMicro.FlatApproval]::Match($flat)
Check ($changed.Identity -ne $match.Identity) '授权命令变化产生新的面板身份'
$three.Top=1200
Check ($null -eq [AiMicro.FlatApproval]::Match($flat)) '远处的拒绝按钮不能拼成同一面板'
$three.Top=941;$header.Top=200
Check ($null -eq [AiMicro.FlatApproval]::Match($flat)) '历史正文中的标题不能匹配当前按钮'
# 焦点异步到达、切走前台和超时都不能被当成同步成功。
$script:focusReads=0
Check ([AiMicro.FocusReceipt]::Wait([Func[bool]]{ $script:focusReads++; return $script:focusReads -ge 3 },[Func[bool]]{return $true},150)) '允许焦点回执稍晚到达'
Check ($script:focusReads -eq 3) '收到焦点即结束等待'
$script:focusReads=0
Check (![AiMicro.FocusReceipt]::Wait([Func[bool]]{ $script:focusReads++; return $false },[Func[bool]]{return $script:focusReads -lt 1},150)) '等待期间前台变化立即取消'
Check (![AiMicro.FocusReceipt]::Wait([Func[bool]]{return $false},[Func[bool]]{return $true},10)) '焦点始终未到达不能成功'
Check (![AiMicro.FocusReceipt]::Wait([Func[bool]]{throw '失效后不应查询焦点'},[Func[bool]]{return $false},150)) '过期动作不再查询焦点'
$prev=Fragment 'prev' '上一题' 800 100 24 24 $true $false
$next=Fragment 'next' '下一题' 860 100 24 24 $true $false
$skip=Fragment 'skip' '全部跳过' 900 100 24 24 $true
$title=Fragment 'title' '请选择一个示例' 30 102 400 20
$rows=@(1..4 | ForEach-Object {Fragment "q$_" "$_ 示例$_" 20 (140+($_-1)*40) 920 40 $true})
$other=Fragment 'other' '其他（输入你的答案）' 60 310 872 24
$other.Input=$true
$question=@($prev,$next,$skip,$title,$other)+$rows
$matched=[AiMicro.FlatQuestion]::Match($question)
Check ($null -ne $matched -and ($matched.Options -join ',') -eq 'q1,q2,q3,q4,other') '四选项普通问答按编号识别'
Check ($null -eq [AiMicro.FlatQuestion]::Match($rows)) '正文编号列表缺少问答控件不匹配'
Check ($null -eq [AiMicro.FlatQuestion]::Match(@($prev,$next,$skip,$title)+$rows)) '缺少补充输入框不匹配'
Check ($null -eq [AiMicro.FlatQuestion]::Match(@($prev,$next,$title,$other)+$rows)) '缺少全部跳过不能猜测问答卡片'
$rows[1].Enabled=$false
Check ($null -eq [AiMicro.FlatQuestion]::Match($question)) '自定义答案已输入导致选项禁用时不确认'
$rows[1].Enabled=$true;$rows[1].Name='3 重复编号'
Check ($null -eq [AiMicro.FlatQuestion]::Match($question)) '不接受重复或缺失编号'
$rows[1].Name='2 示例2';$rows[2].Left=1200
Check ($null -eq [AiMicro.FlatQuestion]::Match($question)) '不同列的按钮不能组合成问答卡片'
$rows[2].Left=20;$title.Name='另一个问题'
Check ([AiMicro.FlatQuestion]::Match($question).Identity -ne $matched.Identity) '更换问题不能继承选择'
$title.Name='请选择一个示例';$rows[2].Name='3 新的答案'
Check ([AiMicro.FlatQuestion]::Match($question).Identity -ne $matched.Identity) '答案变化不能沿用旧确认'
$state.Clear()
Check ($state.Move('question',4,-1,1000) -eq 3) '问答首次上拨可以选择第四项'
$state.Clear()
$cycle=@(1..6 | ForEach-Object {$state.Move('cycle',5,1,1000+$_,$true)})
Check (($cycle -join ',') -eq '0,1,2,3,4,0') '向下经过补充后回到第一项'
Check ($state.Move('cycle',5,-1,1010,$true) -eq 4) '第一项向上回到补充'
Check ($state.Move('cycle',5,-1,1011,$true) -eq 3) '补充向上回到第四项'
Check (!$state.CanConfirm('changed-question',5,$true,1012)) '循环后仍拒绝跨题确认'
$state.Clear()
Check ($state.Move('single',1,1,1000,$true) -eq 0 -and $state.Move('single',1,-1,1001,$true) -eq 0) '单项循环不越界'
$state.Clear()
Check ($state.Move('nine-plus-other',10,-1,1000,$true) -eq 9 -and $state.Move('nine-plus-other',10,1,1001,$true) -eq 0) '九项加补充也能首尾循环'
Write-Output "PASS: $script:checks offline checks; adapter compiled; no desktop access"
