# AI Micro Studio

[English](README_EN.md) | **简体中文**

AI Micro Studio 是 AI Micro 键盘的开源桌面软件，支持 Windows 和 macOS。你可以为不同应用设置独立的功能层，通过按键、旋钮和摇杆切换会话、执行快捷键或控制音量。

**Windows 0.3.2 · macOS 0.3.1**　[下载客户端](https://micro.xiami-lab.com/firmware/#download) · [使用指南](https://micro.xiami-lab.com/firmware/#guide) · [在线配置](https://micro.xiami-lab.com/firmware/#editor) · [固件更新](https://micro.xiami-lab.com/firmware/#update)

![AI Micro Studio 首页，当前使用 Codex 层，底部可选择 WorkBuddy、Claude Code 和办公快捷键](docs/screenshots/studio-home.png)

顶部显示键盘正在使用的层。单击底部的层可以编辑配置，双击才会切换键盘实际使用的层。新设备默认只有 Codex 层，图中展示的是添加其他层后的示例。

## Windows 0.3.2 连接优化

Windows 版使用独立线程持续读取键盘消息，减少连续转动旋钮时因读取延迟造成的应答超时。建议无麦克风版键盘同步升级到 0.3.4 固件，修复蓝牙消息分片中断和摇杆快速反向时旧方向未及时释放的问题。

## 0.3.1 新增社区 Agent 插件

使用社区插件需将无麦克风版 AI Micro 的固件升级到 0.3.1 或更高版本。蓝牙连接时，Studio 仅在状态变化或需要重新同步时发送完整灯态，空闲时通过心跳保持连接。

「添加层」会列出适用于当前系统的插件。候选 Agent 可以超过六个，每个通道最多配置六层，快捷键层也计入。OpenClaw 需要另行运行外部适配器，并在「应用设置」里配对。

开发者可以从[插件开发指南](docs/plugins.md)开始，使用 `npm run plugin:new -- my-ide "My IDE" native` 生成模板。将模拟会话替换为真实接入逻辑，补齐测试及说明后，通常只需提交 `plugins/<id>/` 目录。维护者审核合并并重新编译桌面版后，插件就会出现在「添加层」中。

## 用环形指令盘配置按键

点选键盘上的按键，再选单击、双击或长按，就能从右侧转盘选择动作。比如，保留确认键的单击功能，把双击设为静音。修改完成后，点击右上角的「保存到键盘」。

![选中 K08 确认键后，在右侧环形指令盘中选择快捷键、应用程序、文本输入、动作宏、系统控制或高级操作](docs/screenshots/studio-action-wheel.png)

两张截图均来自 Windows 布局，使用模拟设备和示例配置。Codex 层的「跟随插件」表示该按法由 Codex Micro 插件决定。要恢复插件控制，可以移除对应的自定义绑定。

## 让电脑上的 Agent 配置键盘

启动 Studio 并连接键盘后，支持本机命令的 Agent 就能按你的要求改键。下面这条示例会保留确认键的其他按法。

> 请先读取 AI Micro 当前通道的配置，把 Codex 层确认键的双击改为静音。保留单击和长按，保存后读回检查。

也可以在终端中先查看设备、当前布局和命令说明。

```sh
aimicro status
aimicro get
aimicro guide
```

详见 [CLI 命令和 Agent 使用示例](docs/agent/SKILL.md)。Studio 运行时，同一系统账户下的程序可通过 CLI 修改键盘配置，请只运行可信的程序。应用、命令和文本等本机动作需要 Studio 运行，普通快捷键可由键盘独立执行。

## 开发者入口

本仓库包含桌面界面、Agent 适配、CLI、USB 和蓝牙通信、更新及验签逻辑。键盘固件单独维护。构建客户端无需固件源码、镜像或发布密钥。

| 想做的事 | 入口 |
| --- | --- |
| 新增 Agent 或接入已有插件 | 在本仓库实现并[提交 PR](CONTRIBUTING.md)。有客户端插件接口时参考 [DeepSeek Harness](plugins/deepseek/)，需要控制桌面窗口时参考 [WorkBuddy 会话](src-tauri/src/workbuddy_sessions.rs) |
| 了解新版分层、三通道与蓝牙配置 | [分层协议](docs/unified-layout.md) · [布局模型](src/layers.ts) · [设备服务](src-tauri/src/layers.rs) |
| 扩展设置界面和按键配置 | 从 [Agent 定义](src/model.ts)、[平台开关](src/agentAvailability.ts) 和[默认按键](src/presets.ts)开始，配套修改[配置校验](src-tauri/src/config.rs) |
| 开发自己的电脑端设备客户端 | 阅读[固件通信参考](docs/firmware-api.md)、[机器可读命令表](docs/firmware-api.json)和[离线示例](scripts/device-protocol.mjs) |
| 排查安全问题 | 参照[私下报告指引](SECURITY.md)，不要把真实凭据或聊天数据贴到公开 Issue |

## 本地运行

仅查看协议示例需 Node.js 22.12 或更新的 22.x 版本。以下命令不会访问键盘或 Agent 账号。

```sh
git clone https://github.com/xiami-lab/ai-micro-studio.git
cd ai-micro-studio
npm run protocol:demo
```

编译桌面版还需要 npm、Python 3、稳定版 Rust 工具链和 [Tauri 2 平台依赖](https://v2.tauri.app/start/prerequisites/)。Windows x64 使用 MSVC C++ 编译工具、Windows SDK、WebView2 和系统 Windows PowerShell 5.1。macOS 使用 Xcode 命令行工具。

从 `v0.2.107-preview.3` 起，构建和测试只需要克隆本仓库。使用前两个预览标签的开发者请先切换到 `main` 或更新的标签，再运行 `npm ci`。已安装的上位机仍支持原有社区插件的导入、配对和授权。

```sh
npm ci
npm run build
npm test
node --test src/layers.test.mjs
npm run design:check
npm run test:core
```

上述步骤会从源码生成 DeepSeek 客户端包、Cursor 扩展，在 Windows 上还会从本机系统类型库生成 WorkBuddy 辅助功能接口声明。请不要提交这些生成物。Node 测试和 Rust 默认测试无需连接键盘，标为忽略的用例按其各自说明准备环境。

- `npm run dev` 启动本机网页预览，适合界面开发，无法验证真实设备能力。
- `npm run tauri -- dev` 启动桌面程序。正式版与本地构建使用相同的应用标识、配置和设备通道。请先退出正在运行的上位机，建议用独立测试用户进行联调。
- Windows x64 安装包使用 `npm run desktop:setup`，输出文件为 `AI-Micro-Studio-Setup.exe`，macOS 应用使用 `npm run tauri -- build --bundles app`。公开源码默认关闭在线更新签名产物生成。安装自编译版本可能覆盖现有上位机。
- 连接实体键盘时，一次只运行一个设备客户端。导入社区插件的 `manifest.json` 只登记元数据，适配器由用户单独运行。请审查第三方代码，配对信息只交给可信的本机进程。

## 从旧版本升级

Windows 0.3.2 和 macOS 0.3.1 均建议搭配 AI Micro 无麦克风版 0.3.4 固件使用。升级前请先备份旧设置，通过 USB 连接键盘，在[固件更新页](https://micro.xiami-lab.com/firmware/#update)检查设备是否支持直接升级。旧版官方固件升级后将无法继续使用 Input，旧布局可能需要重新配置。

三个蓝牙通道分别保存布局。插上 USB 后沿用当前通道，例如蓝牙选在 #2，有线编辑的也是 #2 的布局。提示音和自动休眠时间由三个通道共用，可通过 USB 或蓝牙调整。

- Windows 升级时请使用原安装目录。新版安装器会检查原安装信息，仅迁移属于该应用的旧入口。
- macOS 通过应用内更新后，应用文件仍可能保留原来的文件名。手动安装请先退出旧版，确认只保留一份应用，按系统提示核对辅助功能和输入监控权限。

## Agent 支持

- **Codex** 的原生操作通过 Codex Micro 插件设置。Studio 可对指定按法设置通用动作。
- **WorkBuddy 和 Claude Code** 的会话与任务状态联动需要在本机启动 Studio，并按应用提示完成接入。支持范围取决于平台、客户端版本和系统权限。
- 仓库保留早期适配器和社区插件的源码。当前版本可用的功能以 Studio 里的层模板和 Agent 设置为准。

## 代码导航

- [design](design/) 包含键盘外观、环形指令盘、设置面板以及模拟设备预览。运行 `npm run design` 可在浏览器中查看。
- [src](src/) 包含 React 界面、配置页、快捷键和按键布局。
- [src-tauri/src](src-tauri/src/) 包含 Rust 设备服务、系统集成、内置 Agent 及[社区插件协议](src-tauri/src/community/)。
- [plugins](plugins/) 包含随桌面程序构建的客户端适配源码。
- [scripts](scripts/) 包含插件构建、Windows 辅助功能声明生成、安装与回归测试脚本。

项目自有源码按 [MIT](LICENSE) 开源。第三方组件与品牌说明见 [THIRD_PARTY.md](THIRD_PARTY.md)。
