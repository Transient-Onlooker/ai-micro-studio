# AI Micro Studio

**AI Micro Studio，你的 AI Agent 控制中心。**

虾米实验室 AI Micro 键盘的桌面上位机，适用于 Windows 和 macOS。用六个会话键查看任务状态和切换会话，用功能键、旋钮和摇杆控制当前启用的 Agent。

**源码版 0.2.109**　[固件接口](docs/firmware-api.md) · [如何贡献](CONTRIBUTING.md) · [AI 编程指引](AGENTS.md) · [MIT 许可](LICENSE)

这里公开桌面界面、内置 Agent 适配、社区插件接入、USB 和蓝牙 HID 通信、灯光与按键控制、设备配置以及电脑端升级和验签逻辑。键盘内部运行的固件保持闭源。编译本工程无需固件工程、固件镜像或虾米实验室的签名密钥。

## 从哪里开始

| 想做的事 | 入口 |
| --- | --- |
| 新增 Agent 或接入已有插件 | 在本仓库实现并[提交 PR](CONTRIBUTING.md)。有客户端插件接口时参考 [DeepSeek Harness](plugins/deepseek/)，需要控制桌面窗口时参考 [WorkBuddy 会话](src-tauri/src/workbuddy_sessions.rs) |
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
npm run test:core
```

上述步骤会从源码生成 DeepSeek 客户端包、Cursor 扩展，在 Windows 上还会从本机系统类型库生成 WorkBuddy 辅助功能接口声明。请不要提交这些生成物。Node 测试和 Rust 默认测试无需连接键盘，标为忽略的用例按其各自说明准备环境。

- `npm run dev` 启动本机网页预览，适合界面开发，无法验证真实设备能力。
- `npm run tauri -- dev` 启动桌面程序。正式版与本地构建使用相同的应用标识、配置和设备通道。请先退出正在运行的上位机，建议用独立测试用户进行联调。
- Windows x64 安装包使用 `npm run desktop:setup`，输出文件为 `AI-Micro-Studio-Setup.exe`，macOS 应用使用 `npm run tauri -- build --bundles app`。公开源码默认关闭在线更新签名产物生成。安装自编译版本可能覆盖现有上位机。
- 连接实体键盘时，一次只运行一个设备客户端。导入社区插件的 `manifest.json` 只登记元数据，适配器由用户单独运行。请审查第三方代码，配对信息只交给可信的本机进程。

## 从旧版本升级

Windows 0.2.109 兼容新版 WorkBuddy 的主程序名称，修复应用已打开时会话灯不亮、部分按键无响应的问题。使用通用 Agent 固件 0.2.18 的用户可直接更新上位机。切入 WorkBuddy 对话后，按住 K11 说话，松开结束。

软件从 0.2.108 起使用 AI Micro Studio 名称。键盘仍显示为 AI Micro。继续使用原有应用标识、配置目录、开机启动标识及可执行文件名，以便旧版设置和已登记的 Hook 继续生效。

- Windows 升级时请使用原安装目录。新版安装器会检查原安装信息，仅迁移属于该应用的旧入口。
- macOS 通过应用内更新后，应用文件仍可能保留原来的文件名。手动安装请先退出旧版，确认只保留一份应用，按系统提示核对辅助功能和输入监控权限。

## 功能与平台

| 客户端 | 当前范围 |
| --- | --- |
| Codex | 原生模式，需固件声明支持并提供专用 HID 通道 |
| Claude Code | Claude 桌面版 Code 会话、会话绑定及 Hook 交互 |
| WorkBuddy | 会话绑定、完成提醒、窗口、语音和审批选项交互，部分操作依赖系统辅助功能 |
| DeepSeek Harness | 内置插件桥接与会话、状态、控制命令 |
| Antigravity | 当前开放 Windows 桌面快捷键 |
| Cursor | 保留扩展源码和入口，当前未开放启用 |
| 社区 Agent | 支持多个独立卡片，内置与社区 Agent 同一时间只启用一个 |

具体入口以[平台开关](src/agentAvailability.ts)和设备握手结果为准。软件菜单可见、协议应答成功、真实客户端动作完成是三项不同的验收结果。上位机支持的可选状态读回需要固件声明 `agent-state-readback`，通用固件 0.2.19 支持此扩展。0.2.18 保持原有功能。

## 代码导航

- [src](src/) 包含 React 界面、配置页、快捷键和按键布局。
- [src-tauri/src](src-tauri/src/) 包含 Rust 设备服务、系统集成、内置 Agent 及[社区插件协议](src-tauri/src/community/)。
- [plugins](plugins/) 包含随桌面程序构建的客户端适配源码。
- [scripts](scripts/) 包含插件构建、Windows 辅助功能声明生成、安装与回归测试脚本。

项目自有源码按 [MIT](LICENSE) 开源。第三方组件与品牌说明见 [THIRD_PARTY.md](THIRD_PARTY.md)。
