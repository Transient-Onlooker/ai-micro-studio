# 只提交一个目录，给 AI Micro Studio 增加 Agent

[English](plugins_en.md) | **简体中文**

在 `plugins/<id>/` 中提交适配源码、清单、测试和说明。维护者检查并合并 PR 后，重新编译桌面版，在支持的平台打开「添加层」就能按名称或 ID 搜索。无需手改列表、分配固件编号或给每位用户发描述文件。每个通道可从候选中选择至多六层，包括快捷键层。

## 快速开始

在 Studio 工程根目录执行 `npm ci`，按需选择一种模板。以下命令创建开发目录，不安装软件，也不改键盘。

```sh
npm run plugin:new -- my-ide "My IDE" native
npm run plugin:new -- another-ide "Another IDE" external
```

| 路径 | 维护方式 |
| --- | --- |
| `manifest.json` | 必填。与 SDK 0.2 手动导入的描述文件相同 |
| `studio.json` | 可选。声明运行方式、平台、标记、配色、接入提示、默认键位和可选设置 |
| `adapter.rs` | 仅 native 必填。入口编入 Studio，可拆分同目录子模块并包含本地资源 |
| `README.md`、测试 | 写明支持的应用版本、系统、操作、隐私、安装和停用方法。测试放入插件目录 |

### 选择运行方式

- **native** 适用于能通过本机接口完成接入的应用。桌面版直接编译 Rust 源码。保存并切到这一层后，Studio 调用 `pub fn run(ctx: &mut Context) -> Result<(), String>`。切走、断线或退出时撤销该实例。无需额外安装 Node.js 或配对。参考[可运行模板](plugin-template/adapter.rs)和 [SDK](../src-tauri/src/community/sdk.rs)。模板中的两个会话是模拟数据，提交前换成真实实现。建议用现有工程依赖，新增公共依赖需要单独评审。
- **external** 适用于已有 IDE 扩展、Hook 或独立进程。Studio 编入目录信息和配置，通过本机 HTTP 接收会话。目标软件如果要求安装扩展，仍需用户安装、启动并在「应用设置」里配对。Studio 不运行目录里的任意脚本。参考 [OpenClaw 声明](../plugins/openclaw/manifest.json)、[Node 客户端示例](../scripts/fixtures/community/client.js)和[回环测试](../scripts/verify-community-client.mjs)。声明本身不能读取真实会话。
- 例如为 Cursor 或 Antigravity 提交 IDE 扩展时，可以选用 `cursor-ide` 或 `antigravity-ide`。这两个名字仅举例，旧版内置 ID `cursor`、`antigravity` 保留，不能占用。提交前核对目标客户端真实支持的 API，只声明已实现的能力。

## 清单与设置

以下为一份示例 `plugins/my-ide/manifest.json`。

```json
{
  "id": "my-ide",
  "name": "My IDE",
  "version": "1.0.0",
  "author": "Example",
  "sdkVersion": "0.2",
  "capabilities": {
    "sessions": true,
    "sessionStatus": true,
    "openSession": true,
    "newSession": true
  }
}
```

目录名必须与 `id` 一致。使用 1–48 个小写字母、数字和短横线，首字符为小写字母。不要加 `community-` 前缀。发布后保持 ID 和运行方式稳定。每个 JSON 文件上限 16 KiB。名称、作者和合法的语义化版本号必填。可用的能力为 `sessions`（必须为 true）、`sessionStatus`、`openSession`、`newSession`、`activate`、`approve`、`deny`、`cancel`、`send`、`keyEvents`、`encoder`、`joystick` 和 `notify`。

同目录 `studio.json` 的配置示例（需配套 `adapter.rs`）如下。

```json
{
  "runtime": "native",
  "platforms": ["windows", "macos"],
  "color": "#4680E8",
  "symbol": "MI",
  "setup": "在 My IDE 中开启本地会话接口。",
  "bindings": { "K12": "newSession" },
  "options": { "order": { "label": "会话排序", "values": ["最近使用", "最近创建"] } }
}
```

- 省略 `studio.json` 时默认为 external。`platforms` 省略或为空表示不限平台，可填 `windows`、`macos`、`linux`。构建使用目标平台。`symbol` 最多 3 个字符，`setup` 最多 400 个字符。
- `bindings` 只允许将已声明的 `newSession` 或 `activate` 设为默认动作。可选控件为 K07–K13、ENC_CW、ENC_CCW、ENC_PRESS 和 JOY_UP、JOY_DOWN、JOY_LEFT、JOY_RIGHT。K01–K06 由会话层管理。审批、发送、原始输入、提醒等权限由用户单独开启。撤权后旧命令失效。
- `options` 仅供 native 使用。最多 16 项，每项 1–32 个选项。Studio 自动生成设置下拉框，默认第一项，用户修改后可从 `ctx.option("order")` 读取。不要在清单、日志或选项中保存密钥或真实对话。
- 设备只接收 `community-my-ide` 这一稳定身份和层设置。插件名称、显示顺序和层号均可变。已有同 ID 手动配对优先，不会静默将配对和权限交给另一份代码。清除本机配置后随附条目仍可选择。手动导入的 64 个名额与编译进来的候选分开计算。

## 会话与命令

1. 用稳定 ID 获取真实会话。通过 `ctx.sync(Snapshot)` 提交会话列表、前台状态和真实选中项。按 `updated` 毫秒时间戳降序取前六个。最多 512 条，每条要有唯一 ID。状态码 1–6 分别表示空闲、运行中、待批准、完成未读、错误、等待输入。没有会话就传空列表。
2. 同步会返回零或一条命令。按 `cmd.id` 去重，操作前检查 `ctx.current(&cmd)` 并复核窗口、会话与审批请求 ID。真实操作完成后回读结果，在下一帧携带 `Ack`。不支持的操作要明确失败。不能通过仅激活窗口、模拟回车或预先返回成功来代替回读。
3. 将第三方 I/O 设置为有超时的操作，使用 `ctx.wait` 代替长时间阻塞。`ctx.active()` 为 false 时释放资源并退出。原生代码与 Studio 同进程，停止是协作式的。SDK 检查发往插件的命令，无法替代对原生源码的审核。
4. external 在当前层启用后通过 `POST /snapshot` 同步。使用配对给出的 `127.0.0.1` 端口和 Bearer 凭据。请求带 `instance`、递增 `sequence`、`focused`、`selected`、`sessions` 及可选 `ack`、`notify`。切离时监听关闭，切回后重新连接。处理指令时可参考[动作映射](../scripts/fixtures/community/commands.js)。
5. 不直接打开 HID。Studio 负责设备心跳、灯态差量更新、切层和过期事件过滤。参见[设备分层协议](unified-layout.md)。

## 验证和提交

```sh
npm run build
npm test
npm run test:core
npm run desktop:build -- --no-bundle
```

`npm run build` 只编译前端。插件发现发生在 Cargo 编译桌面端时。启动新编译的程序，检查「添加层」及「应用设置」。保存前确认只改了草稿。测试选择会话、失焦、按住切层、断线、撤权、重连和其他已启用 Agent。将 `*.test.mjs`、`*.test.cjs` 或 `*.test.js` 放在插件目录第一级即可纳入 Node 测试。原生插件可在 `adapter.rs` 中加入 `#[cfg(test)]` 测试。

要在独立开发副本中验证目录发现和真实 SDK 回路，可以执行以下命令。不要将模拟目录提交到产品。

```sh
npm run plugin:new -- studio-demo "模拟会话" native
cargo test --locked --manifest-path src-tauri/Cargo.toml --lib generated_folder_template -- --ignored
```

最后检查 PR 的文件范围。新增插件通常只有 `plugins/<id>/` 一个目录。原生适配器具有 Studio 的进程权限，需审查文件访问、进程启动、外部请求及退出行为。外部配对信息只交给可信的本机进程。不要提交二进制、缓存或用户配置。共享 SDK 新能力、公共依赖或新增设备协议需要另行讨论。
