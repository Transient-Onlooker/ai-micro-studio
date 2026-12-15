# AI Micro Companion

虾米实验室 AI Micro 键盘的桌面上位机，适用于 Windows 和 macOS。用六个会话键查看任务状态和切换会话，用功能键、旋钮和摇杆控制当前启用的 Agent。

**源码版 0.2.107**　[固件接口](docs/firmware-api.md) · [如何贡献](CONTRIBUTING.md) · [AI 编程指引](AGENTS.md) · [Agent SDK](https://github.com/xiami-lab/ai-micro-agent-sdk) · [MIT 许可](LICENSE)

这里公开桌面界面、内置 Agent 适配、社区插件接入、USB 和蓝牙 HID 通信、灯光与按键控制、设备配置以及电脑端升级和验签逻辑。键盘内部运行的固件保持闭源。编译本工程无需固件工程、固件镜像或虾米实验室的签名密钥。

## 从哪里开始

| 想做的事 | 入口 |
| --- | --- |
| 把已有 Agent 插件接进 AI Micro | 在 [Agent SDK 仓库](https://github.com/xiami-lab/ai-micro-agent-sdk/blob/main/docs/ai-development.md)开发独立适配器并提交 PR。支持导入清单、授权、本机配对与独立打包 |
| 新增内置 Agent、扩展设置界面或实现原生交互 | 在本仓库修改源码并[提交 PR](CONTRIBUTING.md)。可参考 [DeepSeek Harness](plugins/deepseek/) 和 [WorkBuddy 会话](src-tauri/src/workbuddy_sessions.rs) |
| 开发自己的电脑端设备客户端 | 阅读[固件通信参考](docs/firmware-api.md)、[机器可读命令表](docs/firmware-api.json)和[离线示例](scripts/device-protocol.mjs) |
| 排查安全问题 | 参照[私下报告指引](SECURITY.md)，不要把真实凭据或聊天数据贴到公开 Issue |

## 本地运行

仅查看协议示例需 Node.js 22.12 或更新的 22.x 版本。以下命令不会访问键盘或 Agent 账号。

```sh
git clone https://github.com/xiami-lab/ai-micro-companion.git
cd ai-micro-companion
npm run protocol:demo
```

编译桌面版还需要 npm、Python 3、稳定版 Rust 工具链和 [Tauri 2 平台依赖](https://v2.tauri.app/start/prerequisites/)。Windows x64 使用 MSVC C++ 编译工具、Windows SDK、WebView2 和系统 Windows PowerShell 5.1。macOS 使用 Xcode 命令行工具。首次安装依赖会访问 npm、GitHub 和 crates.io，社区联调测试使用锁定到公开提交的 Agent SDK。

```sh
npm ci
npm run build
npm test
npm run test:core
```

上述步骤会从源码生成 DeepSeek 客户端包、Cursor 扩展，在 Windows 上还会从本机系统类型库生成 WorkBuddy 辅助功能接口声明。请不要提交这些生成物。Node 测试和 Rust 默认测试无需连接键盘，标为忽略的用例按其各自说明准备环境。

- `npm run dev` 启动本机网页预览，适合界面开发，无法验证真实设备能力。
- `npm run tauri -- dev` 启动桌面程序。正式版与本地构建使用相同的应用标识、配置和设备通道。请先退出正在运行的上位机，建议用独立测试用户进行联调。
- Windows 安装包使用 `npm run tauri -- build --bundles nsis`，macOS 应用使用 `npm run tauri -- build --bundles app`。公开源码默认关闭在线更新签名产物生成。安装自编译版本可能覆盖现有上位机。
- 连接实体键盘时，一次只运行一个设备客户端。导入社区插件的 `manifest.json` 只登记元数据，适配器由用户单独运行。请审查第三方代码，配对信息只交给可信的本机进程。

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

具体入口以[平台开关](src/agentAvailability.ts)和设备握手结果为准。软件菜单可见、协议应答成功、真实客户端动作完成是三项不同的验收结果。上位机支持的可选状态读回需要固件声明 `agent-state-readback`，已发布的通用固件 0.2.18 不含此扩展。

## 代码导航

- [src](src/) 包含 React 界面、配置页、快捷键和按键布局。
- [src-tauri/src](src-tauri/src/) 包含 Rust 设备服务、系统集成、内置 Agent 及[社区插件协议](src-tauri/src/community/)。
- [plugins](plugins/) 包含随桌面程序构建的客户端适配源码。
- [scripts](scripts/) 包含插件构建、Windows 辅助功能声明生成、安装与回归测试脚本。

项目自有源码按 [MIT](LICENSE) 开源。第三方组件与品牌说明见 [THIRD_PARTY.md](THIRD_PARTY.md)。
