# AI Micro 通用 Agent 固件通信参考

使用 Studio 0.3.0 时，请先阅读[分层配置和蓝牙偏好接口](unified-layout.md)。本页保留旧协议及离线示例。

本文以通用固件 `0.2.18-ai-micro-agent` 和协议 `ai-micro-agent-v1` 为基线。AI Micro Studio 自 0.2.107 起支持第 11 节的可选扩展。Windows 已在通用固件 0.2.19 的开发版上通过 USB 验证 WorkBuddy 六槽状态及选中位置回读。其他版本请先读取握手能力和各配置接口的版本。

[机器可读的 HID 命令表](firmware-api.json)和[离线编码示例](../scripts/device-protocol.mjs)可配合使用。在仓库运行 `npm run protocol:demo` 查看示例分片。此命令不连接设备，生成的会话仅用于演示。

新增 Agent 时请按[贡献指南](../CONTRIBUTING.md)复用上位机的[设备服务](../src-tauri/src/device.rs)。下面的接口供开发桌面上位机或独立设备客户端时使用。运行独立客户端前先退出原上位机，两个进程同时握手会互相中断。社区适配器配对信息与下文的设备会话各自独立，不能互换。

无麦版统一固件另有[分层配置与 AML2 编码说明](unified-layout.md)。下文的通用版本无需支持该扩展。

## 1. 选择通道

| 任务 | 传输 | 边界 |
| --- | --- | --- |
| 接收硬件动作、更新六键状态、设置即时亮度、请求声光提示 | USB HID 或蓝牙 HID，Report ID 7 | 输入与输出均使用相同分片格式 |
| 输出标准键盘按键 | 主机通过 Report 7 发送 `AMREPORT`，设备通过 Report 1 回送系统 | 由设备的键盘接口输出。上位机不向 Report 1 直接写快捷键 |
| Codex 原生控制 | 专用 HID Report ID 6 | 原生客户端使用，上位机只经 Report 7 选择模式并保活 |
| 保存设备音量、原生键位，诊断及固件更新 | USB CDC 虚拟串口 | 需要 USB 数据连接，不经 HID，也不经蓝牙 |

**枚举。** 桌面端使用 VID `0x303A`、PID `0x8360`、Usage Page `0xFF31`、Usage `0x01` 查找通用 HID。原生 HID 使用 `0xFF00` 页。优先选择 USB，同类候选超过一台时请用户只连接目标设备。USB 已枚举时由 USB 持有控制权。蓝牙需要加密连接、已订阅通用输入报告通知、主机未挂起且未被 USB 接管。仅能在系统中看到蓝牙设备，不能证明控制通道可用。

**切换。** 断连、传输切换、通道重置、进入固件升级或会话超时后，应丢弃旧分片和待发送动作，清除本地按下状态，等待通道就绪并从握手重新开始。不要把未确认的按键或声音请求在新会话中重放。

## 2. Report 7 分片

下表使用 HID API 交给应用的完整 20 字节缓冲区，从偏移 0 开始。部分 API 单独传递 Report ID，此时只提供后面 19 字节。直接处理蓝牙 GATT 的 Report 特征值时，Report Reference 为输入 `(7,1)`、输出 `(7,2)`，特征值是 **19 字节**，勿重复添加 ID。

| 偏移 | 字段 | 规则 |
| --- | --- | --- |
| 0 | Report ID | `07` |
| 1 | 分片标记 | `A1` |
| 2 | 标志 | 位 0 为首片，位 1 为末片。单片为 `03`，首片 `01`、中间片 `00`、末片 `02`。其余位必须为零 |
| 3 | 片号 | 每条消息从 0 开始，逐片加 1 |
| 4 | 有效字节数 | 1–15，非末片必须为 15 |
| 5–19 | 数据 | 只取有效字节，剩余位置全部填零 |

一条消息只含可打印 ASCII（`0x20`–`0x7E`）和制表符（`0x09`）。主机发往设备的消息长 1–127 字节，设备返回的消息长 1–1023 字节。按字节分片，不加回车、换行或结尾空字符。发送时完整发完一条再发下一条，同一方向的消息不能交错。接收时按末片标志判断结束，不能依赖最后一片是否填满。

例如，无需握手的只读请求 `AMSTATUS` 可编码为一片，下行数据为十六进制。

```text
07 A1 03 00 08 41 4D 53 54 41 54 55 53 00 00 00 00 00 00 00
```

分片校验失败、错序、交错、超长或设备收发消息队列溢出可能令通道重置，无法保证返回文本错误。设备每个通道的收、发队列各容纳 8 条完整消息。建议一次只等待一个请求的应答，同时持续收取输入事件。

## 3. 握手与会话

示例中的 `\t` 代表一个实际制表符。各行是一条独立 HID 消息。箭头只表示方向。不要发送箭头、空格前缀或行尾换行。示例会话值仅供演示，实际连接请每次生成新的 16 字节随机数并编码为 32 位十六进制字符串。

```text
→ AMHELLO\t0123456789abcdef0123456789abcdef
← AMHELLO\t{"protocol":"ai-micro-agent-v1","session":"0123456789abcdef0123456789abcdef","version":"0.2.18-ai-micro-agent","hardware":"AI Micro","slots":6,"capabilities":["input-events","hid-report","slot-states","selected-slot","completion-sound","function-key-lights","completion-light","completion-options","codex-native-mode","global-brightness","cue-preview","agent-cues"]}
```

- 成功握手会取代已有会话，新会话从 `paused` 开始。检查 `protocol`、`hardware`、`slots`，并逐字符核对 `session`。会话值可用大小写十六进制，但后续必须保持与握手相同的大小写。会话值用于区分连接，不能代替访问授权。
- 除握手和状态查询外，请求统一为 `命令\t会话\t序号` 或 `命令\t会话\t序号\t参数`。没有参数时省略最后的分隔符。命令名区分大小写。
- 主机命令序号使用 1–10 位十进制数字，范围 1–4294967295。每次握手后从 1 开始，后续必须大于上次成功接受的序号，允许跳号。不要回绕，耗尽前重新握手。设备上行事件有独立的连续序号。
- 成功返回 `AMACK\t序号`。拒绝返回 `MKERR\t错误码`，其中没有序号。设备拒绝的命令不提交序号，也不续租。等待应答时可能先收到 `AMINPUT`，需立即校验并排队，继续等待原请求的应答。
- 握手建立 **3 秒**会话。成功的带序号请求会续租，结束会话的 `AMBYE` 除外。只查询状态不能续租。上位机约每 500 毫秒更新一次状态帧或发送心跳，握手最多等待 3 秒，普通命令写完后最多等待 800 毫秒。应答超时不能证明动作没有执行。

### 能力协商

| 握手能力 | 含义 |
| --- | --- |
| `input-events`、`hid-report`、`slot-states` | 上位机要求的三项基础能力，分别对应 `AMINPUT`、`AMREPORT`、`AMFRAME` |
| `selected-slot` | `AMSELECT` 选中槽位 |
| `function-key-lights` | `AMKEYMODE` 切换本地按下反馈和会话指示 |
| `completion-sound`、`completion-light`、`completion-options` | 完成声音、灯光和分项控制参数 |
| `codex-native-mode` | `AMMODE` 在通用、暂停和原生模式间切换。原生业务还需要独立的 Report 6 |
| `global-brightness` | `AMBRIGHT` 运行时总亮度 |
| `cue-preview`、`agent-cues` | `AMPREVIEW` 预览及 `AMNOTICE` 事件提示 |

本表是该固件报告的 12 个能力名。客户端应允许未来出现未知能力，只有确认支持的扩展才可使用。USB 串口的偏好和键位版本另行读取。

## 4. 命令索引

下表中“参数”不含会话及序号。握手和状态查询使用各自格式，其他命令均按上节的带序号格式发送。

| 主机请求 | 适用条件 | 参数与作用 |
| --- | --- | --- |
| `AMHELLO` | 当前控制通道 | 仅会话值，返回同名握手消息 |
| `AMSTATUS`、`MKSTATUS` | 可读通道，无需会话 | 无参数，同名返回状态 JSON。固件在控制权检查前处理这两种查询，响应仍取决于通道可用性 |
| `AMMODE` | 任一已握手模式 | `generic` 开启通用事件，`codex` 交给原生客户端，`paused` 暂停按键业务并保留会话 |
| `AMHEARTBEAT` | 任一已握手模式 | 无参数，续租 |
| `AMBYE` | 任一已握手模式 | 无参数，结束会话，返回本次序号的 ACK |
| `AMBRIGHT` | 任一已握手模式 | 1–3 位十进制数字，0–100。更新运行时亮度并结束临时闪灯 |
| `AMPREVIEW` | 任一已握手模式 | 试听或试看，参数见第 6 节 |
| `AMNOTICE` | 任一已握手模式 | 事件提示，参数见第 6 节 |
| `AMKEYMODE` | `generic` | `shortcuts` 本地按下反馈，`sessions` 显示上位机会话灯 |
| `AMFRAME` | `generic` | 6 个连续数字，每位为 0–6，从左至右对应 K01–K06 |
| `AMSELECT` | `generic` | 单个数字，0 清除选中，1–6 指定槽位 |
| `AMCOMPLETE` | `generic` | 完成事件，槽号或四段参数，增加完成计数 |
| `AMREPORT` | `generic` | 14 位十六进制字符串，提交标准键盘状态，见第 7 节 |

真正发生模式切换时，设备清空旧动作并安排释放旧键。重复设置当前模式不能代替释放。进入通用模式后键灯默认使用 `shortcuts`。为避免旧灯态短暂重现，重新建立会话或更换 Agent 时先发送完整帧和选中值，再显示 `sessions`。没有数据时发送 `000000` 与 `0`，不要只靠心跳等待旧帧清空。

### 状态应答

```text
→ AMSTATUS
← AMSTATUS\t{"batteryValid":true,"batteryPercent":76,"mode":"generic","nativeHostReady":false,"completionEvents":2,"buzzerEnabled":true,"firmwareVersion":"0.2.18-ai-micro-agent","brightness":60}
```

只有 `batteryValid` 为真时才显示估算电量 `batteryPercent`。其他字段依次为当前控制模式、原生客户端是否已有业务通信、设备累计接收的完成事件数、蜂鸣器开关、固件版本、运行时总亮度。完成计数不按 Agent 隔离，不能据此判定声音实际播出。当前上位机主要使用 `MKSTATUS`，其字段与 `AMSTATUS` 相同。

## 5. 输入事件与六键灯光

设备只有在通用模式、会话有效且未处于升级流程时才上报通用输入。

```text
← AMINPUT\t{"session":"0123456789abcdef0123456789abcdef","seq":1,"id":"K02","pressed":true}
← AMINPUT\t{"session":"0123456789abcdef0123456789abcdef","seq":2,"id":"K02","pressed":false}
```

先排除不属于当前会话的消息，再检查 `seq`、`id` 和布尔值 `pressed`。事件序号从 1 连续递增，所有控件共用。即使不路由某个控件也应先消耗其合法序号。事件无需回复 `AMACK`。当前上位机最多暂存 32 个待处理事件，遇到缺号、重复、载荷损坏或队列满时中止当前连接并重建，避免沿用错误的按住状态。

| 控件 ID | 事件 |
| --- | --- |
| `K01`–`K13` | 按下为 true，松开为 false。前六键可对应会话 |
| `ENC_CW`、`ENC_CCW` | 旋钮顺转、逆转的单次脉冲，只有 true。若映射为键盘动作，由上位机安排释放 |
| `ENC_PRESS` | 旋钮按下与松开 |
| `JOY_UP`、`JOY_DOWN`、`JOY_LEFT`、`JOY_RIGHT` | 方向与回中。直接改变方向时先释放旧方向，再按下新方向 |
| `TOUCH`、`POWER` | 可收到设备触摸区和电源键事件。固件保留本机手势处理，当前上位机不将其映射为应用快捷键 |

`AMKEYMODE` 控制六键灯光的来源，应用动作由宿主解释。`shortcuts` 下默认白灯，按下蓝灯，短按反馈至少持续约 80 毫秒。灯亮只代表按键触发。`sessions` 下使用全量状态帧与单独的选中值。选中非空槽位有呼吸效果，更新状态帧不会清除选中值。

| 状态码 | 上位机语义 | 指示色 |
| --- | --- | --- |
| 0 | 空槽、离线 | 熄灭 |
| 1 | 空闲 | 白 `#FFFFFF` |
| 2 | 运行中 | 蓝 `#304FFE` |
| 3 | 等待批准 | 橙 `#FF6D00` |
| 4 | 本轮完成未读 | 绿 `#00FF4C` |
| 5 | 出错 | 红 `#FF0033` |
| 6 | 等待输入或状态待确认，具体语义取决于适配器 | 白 `#FFFFFF` |

颜色为逻辑目标值，实际显示还受设备亮度和灯效影响。灯上 1 与 6 同色，保留原状态码供软件区分。

### 示例 A · 按下会话键后更新灯光

以下演示紧接第 3 节握手的独立会话。为便于阅读，`S` 表示该次握手完整的 32 位会话值，JSON 中同样需要替换。示例假设 K01 正在运行，K02 完成未读。切换到第二个会话后，目标应用确认已选中 K02 且已清除未读状态。

```text
→ AMMODE\tS\t1\tgeneric
← AMACK\t1
→ AMFRAME\tS\t2\t240000
← AMACK\t2
→ AMSELECT\tS\t3\t1
← AMACK\t3
→ AMKEYMODE\tS\t4\tsessions
← AMACK\t4
← AMINPUT\t{"session":"S","seq":1,"id":"K02","pressed":true}
← AMINPUT\t{"session":"S","seq":2,"id":"K02","pressed":false}
→ AMFRAME\tS\t5\t210000
← AMACK\t5
→ AMSELECT\tS\t6\t2
← AMACK\t6
→ AMBYE\tS\t7
← AMACK\t7
```

按下时锁定该键对应的会话，松开时结束按住状态。上位机根据应用实际回读结果更新灯光。若未确认切换，保留实际选中项，不能用设备 ACK 代替目标应用的执行回执。应用响应慢时仍需并行读取事件和定期续租。

## 6. 亮度与声光提示

`AMBRIGHT` 设置当前运行时的总亮度百分比，0 关闭常规灯光。该值不写入固件持久配置，也不代表每颗灯珠的物理亮度。上位机连接时重发设置，运行中调整后可以通过 `MKSTATUS` 的 `brightness` 核对。

三个提示命令都接收一段或四段十进制参数，使用半角冒号连接。单段格式等同于补齐声音 1、灯光 1、亮度 100。四段格式的第 2、3 段各为 0 或 1，分别表示是否请求声音、灯光。第 4 段为 0–100，0 不闪灯。

| 命令 | 参数形式 | 效果 |
| --- | --- | --- |
| `AMCOMPLETE` | `槽号:声音:灯光:亮度`，槽号 1–6 | 每接受一次增加一次完成计数，可播放完成音并让环境灯绿闪约 180 毫秒。亮度受总亮度限制，不会写入对应槽的状态 |
| `AMPREVIEW` | `类别:声音:灯光:亮度`，类别 1–4 | 一次预览。请求声音且蜂鸣器关闭时返回 `buzzer_muted`，该次预览不执行 |
| `AMNOTICE` | 与 `AMPREVIEW` 相同 | 一次实际提示。物理静音时仍可接受并显示灯光 |

后两种命令均不增加完成计数，灯光持续约 400 毫秒，使用参数中的预览亮度。类别 1 为完成绿灯，2 为注意橙灯，3 为失败红灯，4 为蓝灯且没有对应声音。类别 4 建议明确关闭声音。当前上位机主要使用类别 1–3。示例 `AMNOTICE\tS\t8\t2:0:1:40` 在有效会话中发出一次无声的注意灯光提示。

## 7. 键盘报告与释放

`AMREPORT` 用 14 个十六进制字符表示 7 字节。第一个字节是修饰键位图，后六个字节是普通键的 HID Usage。设备补上保留字节后，以 8 字节键盘报告发送给系统。

- 修饰位从低到高分别为左 Ctrl、左 Shift、左 Alt、左 GUI、右 Ctrl、右 Shift、右 Alt、右 GUI。GUI 对应 Windows 键或 Command。
- 普通键用 `00` 表示空位，非零值不能重复。通用报告解析器接受 `04`–`DF`，该版本键盘描述符的常规键上限为 `65`。建议使用[上位机键码表](../src/keyboard-keys.json)，不要因解析成功就假定操作系统支持其他键码。
- 每条消息描述当前完整键盘状态，多个键按住时合并发送。最后一个键松开后发送 `00000000000000`，也可在切换 Agent 或主动断开前清空。松开事件不能因为前台窗口变化被丢弃。
- `AMACK` 只表示报告已进入设备队列，队列最多容纳 16 份报告。它不确认目标软件收到了按键。请限制发送速率，避免积压。

### 示例 B · 按住到释放

这是一次全新握手之后的示例。将 K07 映射为左 Shift，仅在受控测试环境验证。箭头与 `S` 的规则同上。

```text
→ AMMODE\tS\t1\tgeneric
← AMACK\t1
→ AMKEYMODE\tS\t2\tshortcuts
← AMACK\t2
← AMINPUT\t{"session":"S","seq":1,"id":"K07","pressed":true}
→ AMREPORT\tS\t3\t02000000000000
← AMACK\t3
← AMINPUT\t{"session":"S","seq":2,"id":"K07","pressed":false}
→ AMREPORT\tS\t4\t00000000000000
← AMACK\t4
→ AMMODE\tS\t5\tpaused
← AMACK\t5
→ AMBYE\tS\t6
← AMACK\t6
```

## 8. HID 错误与恢复

| `MKERR` 后的错误码 | 含义与处理 |
| --- | --- |
| `inactive_transport` | 当前通道没有控制权。重新枚举并优先选择 USB |
| `invalid_session` | 握手会话值格式错误或参数多余，使用新的完整会话值 |
| `stale_session` | 会话失效、通道不符、序号非法或不递增、字段过多。核对字段并在需要时重新握手 |
| `invalid_mode`、`mode_owner` | 模式名错误或当前模式无权执行命令。仅在确实取得控制权时切换模式 |
| `invalid_payload` | `AMHEARTBEAT` 或 `AMBYE` 携带了非空参数 |
| `invalid_brightness` | 检查亮度格式及范围 |
| `invalid_key_mode`、`invalid_frame`、`invalid_selection` | 检查键灯模式、六位状态串、选中槽号 |
| `invalid_completion`、`invalid_preview` | 检查提示类型和分段。预览与普通提示都可能返回后者 |
| `buzzer_muted` | 预览要求声音而蜂鸣器已关闭，可改用纯灯光预览 |
| `invalid_report` | 检查 14 位十六进制格式、键码范围与重复键 |
| `report_overflow` | 键盘报告队列已满，设备中止会话。清除本地按住状态并重新握手，禁止直接重放旧队列 |
| `unknown_command` | 当前通用模式无法识别该命令。核对能力和名称，非通用模式可能先返回 `mode_owner` |

不完整的分片、无效传输、通道资源不足也可能没有文本应答。遇到应答超时，先停止新增动作，在会话仍可用时尝试释放，随后断开重连。

## 9. USB CDC 配置扩展

这些命令使用 USB 虚拟串口，和 Report 7 的分片、序号、应答互相独立。桌面端以 115200 打开串口，设置 DTR，确认只连接一台目标设备，保存时重新核实设备身份。不要让网页端、配置工具和升级工具并发占用同一端口。

配置请求为 `命令\t单行JSON\n`，这里的 `\n` 是实际换行。固件忽略回车，行内容最多 2047 字节。每个 JSON 对象要带 `id`，取值为无符号 32 位整数，建议从 1 开始。串口上可能夹有其他输出，只处理前缀和 `id` 均匹配的响应。成功时 `ok` 为 true，失败时检查 `error`。无效请求可能以 `id: 0` 返回 `invalid_request`。超长行会触发 `CMKEYMAP` 前缀的 `line_too_long` 错误。

### 9.1 音量与偏好，版本 1

```text
→ PREFS_GET\t{"id":1}\n
← CMPREFS\t{"id":1,"ok":true,"error":"","version":1,"revision":7,"sleepMinutes":15,"volumePercent":53,"buzzerEnabled":true,"storageReady":true,"previewSupported":true,"standbyMinutes":5,"standbyPowered":true,"standbyBluetooth":false}\n
```

| 请求 | 除 `id` 外的字段与作用 |
| --- | --- |
| `PREFS_GET` | 无。读取偏好版本、修订号、音量、休眠和待机设置、蜂鸣器状态、存储及试听能力 |
| `PREFS_PREVIEW` | `volumePercent` 整数 0–100。按指定音量试听，不保存。先确认 `previewSupported` |
| `PREFS_TEST` | 无。按现有音量播放设置反馈，不修改蜂鸣器开关。固件支持，当前上位机音量面板主要使用 `PREFS_PREVIEW` |
| `PREFS_SET` | `version` 为 1、`revision` 为最近读到的修订号、`sleepMinutes` 为 0–120、`volumePercent` 为 0–100。其他设置见下文 |

`standbyMinutes`（1–120）、`standbyPowered`（布尔）、`standbyBluetooth`（布尔）可全部省略以保留旧值，若填写则三项必须齐全。通用版返回这些字段并不表示所有待机策略都已启用。上位机调音量时原样保留休眠与待机设置，音量未变时跳过写入。不要把音量值当成 `buzzerEnabled` 开关。这里的设备音量与电脑系统媒体音量相互独立。

### 9.2 原生模式键位，版本 3

```text
→ KEYMAP_GET\t{"id":2}\n
```

响应前缀为 `CMKEYMAP\t`，JSON 包含 `id`、`ok`、可选 `error`、`version`、`revision`、`storageReady`、`agentKeysMode`、`bindings` 与 `status`。其中 `status` 包含 `usbReady`、`bleReady`、`usbSent`、`usbCompleted`、`bleSent`、`pending`、`overflows`，用于诊断键盘报告通路。读写配置必须使用 USB，保存后的原生配置可随设备用于 USB 和蓝牙。

| 请求 | 参数与行为 |
| --- | --- |
| `KEYMAP_GET` | 只需 `id`，读取全部配置 |
| `KEYMAP_SET` | 与 `id` 一并提交 `version: 3`、当前 `revision`、`agentKeysMode` 和完整 20 项 `bindings`。部分改键也要保留全部其余项 |
| `KEYMAP_TEST` | 可选测试，设备会实际触发已配置的自定义动作。附带零基索引 `key`（0–19）、`delayMs`（500–30000）、`durationMs`（30–1000）。仅在专用环境且操作者主动选择时使用 |
| `KEYMAP_CANCEL` | 只需 `id`，取消待执行的原生键位测试并释放相关输出 |

桌面端常规配置流程只使用 GET 与 SET。键位测试不能用于模拟 `AMINPUT`，也不能触发 `native`、`disabled` 或当前未启用的自定义键。

| `bindings` 数组下标 | 物理位置 |
| --- | --- |
| 0–6 | K07–K13 |
| 7–10 | 摇杆上、下、左、右 |
| 11–13 | 旋钮顺转、逆转、按下 |
| 14–19 | K01–K06 |

每项格式如 `{"mode":"keyboard","modifiers":2,"keys":[4]}`。示例为左 Shift 和 A 键。这里使用 JSON 数字，取值规则与 `AMREPORT` 的文本格式有区别。

- `keyboard` 的 `modifiers` 为 0–255，修饰位同第 7 节。`keys` 最多 6 个互不重复的整数，每项为 4–101。修饰位和普通键不能同时为空。
- `native`、`apple_fn`、`disabled` 都要求 `modifiers` 为 0 且 `keys` 为空数组。`native` 只用于前 14 项，`disabled` 只用于最后 6 项。`apple_fn` 用于 Mac Fn，实际表现取决于系统支持。
- `agentKeysMode` 统一控制最后六键。`task` 保留任务功能，`custom` 启用这些位置的自定义配置。切换时保留已配置的键位。这里配置的是 Codex 原生模式，通用模式中的会话与快捷键由上位机处理。
- 桌面端还可识别其他固件的键位版本 2 和 4。本文版本使用 **v3**，不能发送 v4 的 `consumer` 或 `wheel` 键位类型。

### 9.3 保存与错误处理

两组设置各有独立的 `revision`。写前重新 GET，确认版本、设备、修订号和 `storageReady`。SET 成功后再 GET，核对新修订号等于旧值加一、内容符合预期。若出现 `revision_conflict`，先重新读取并提示用户确认差异。`invalid_config` 表示配置字段或取值不合规，`storage_failed` 表示保存不可确认，`updating` 表示升级占用，`unknown_command` 表示不支持的子命令。原生按键设置还可能返回 `keys_held` 或 `invalid_test`，请先松开实体按键和旋钮、使摇杆回中并结束测试。设备断开或应答超时后必须先回读，再决定是否重试。

## 10. 诊断与更新边界

- **只读诊断。** USB CDC 的 `STATUS` 返回 `CMSTATE`，与 HID 的 `AMSTATUS`、`MKSTATUS` 无关。固件还有 `DIAG`、`LOGS`、`BATLOGS`、`PLOGS` 等维护查询。日志可能包含本机信息，公开问题报告前应去除设备身份、地址及用户数据。清除日志、蓝牙维护、恢复出厂均有额外副作用，不要在普通连接或自动测试中触发。
- **固件更新。** 仅使用桌面升级流程和与设备匹配的正式签名包。读信息使用 `UPDATE_INFO` / `CMUPDATE_INFO`。更新阶段由独占的串口连接协调 `UPDATE_BEGIN`、`CMUPDATE_READY`、二进制数据及 `CMUPDATE_ACK`、`UPDATE_END` 和 `CMUPDATE_COMPLETE`。错误返回 `CMUPDATE_ERROR`。接收二进制的阶段不能插入普通文本查询或把 `UPDATE_ABORT` 当成任意时刻都可发送的指令。升级前停止普通控制，重启后重新枚举、握手并核对版本。
- **接口边界。** 本文不定义固件镜像、签名制作及恢复出厂流程。上位机中针对其他版本或受控环境的测试命令不代表此版本具备该能力。例如 `AMTEST` 不在本版的 HID 命令集中。

## 11. 通用固件 0.2.19 的可选状态回读

**`agent-state-readback` 不包含在 0.2.18 中。** 仅当固件在握手能力数组中显式声明此项时，客户端才可按下表解读 `AMSTATUS` 新增字段。已有状态字段全部保留，兼容查询 `MKSTATUS` 不增加这些字段。

| 字段 | 类型 | 意义 |
| --- | --- | --- |
| `online` | 布尔值 | 发起本次状态查询的链路持有有效设备会话租约 |
| `keyMode` | 字符串 | 本链路在线且 `mode` 为 `generic` 时，值为 `shortcuts` 或 `sessions`。其他情形为 `inactive` |
| `states` | 六位字符串 | 仅本链路在线、处于 `generic` 并使用 `sessions` 时返回六槽状态，其余情况统一为 `000000` |
| `selectedSlot` | 整数 0–6 | 与 `states` 相同的条件下返回选中槽位，其余情况为 0 |

旧版或未声明扩展的固件，客户端应允许上述字段完全缺失，不能把缺失误判成六槽全部熄灭。上位机 0.2.107 在会话键模式且握手同时包含 `function-key-lights` 与 `agent-state-readback` 时，使用 `AMSTATUS` 进行周期检查。槽位帧或选中项与已发送的值不一致时，只重新发送对应灯光数据，不重放按键或审批。设备报告已离线、模式不匹配或字段格式错误时重新连接。这些字段只表达设备接受的逻辑状态，不能证明应用已执行操作或用户实际看到了灯光。

以下为扩展版响应示例，仅用于与新能力联调。

```text
← AMSTATUS\t{"batteryValid":true,"batteryPercent":76,"mode":"generic","nativeHostReady":false,"completionEvents":2,"buzzerEnabled":true,"firmwareVersion":"0.2.19-ai-micro-agent","brightness":60,"online":true,"keyMode":"sessions","states":"241000","selectedSlot":2}
```

## 电脑端实现参考

- [HID 分片与键值转换](../src-tauri/src/protocol.rs)、[事件序号校验](../src-tauri/src/input_events.rs)、[设备会话](../src-tauri/src/device.rs)
- [音量与偏好](../src-tauri/src/device_volume.rs)、[原生键位](../src-tauri/src/native_keymap.rs)、[更新传输](../src-tauri/src/update_transport.rs)
