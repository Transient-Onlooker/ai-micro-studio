# AI Micro Studio

**English** | [简体中文](README_ZH.md)

AI Micro Studio is the open-source desktop companion app for the AI Micro keyboard, supporting Windows and macOS. Configure dedicated function layers for different apps and use the keys, dial, and joystick to switch AI sessions, trigger shortcuts, or control volume.

> **Interface Language**: Studio includes a built-in **English / 简体中文** live language switcher in **Settings → General → Language** (and a quick `EN / 中文` toggle in the Settings header), defaulting automatically to your OS language.

**Windows 0.3.2 · macOS 0.3.1** [Download](https://micro.xiami-lab.com/firmware/#download) · [User Guide](https://micro.xiami-lab.com/firmware/#guide) · [Web Configurator](https://micro.xiami-lab.com/firmware/#editor) · [Firmware Update](https://micro.xiami-lab.com/firmware/#update)

![AI Micro Studio home screen using the Codex layer, with WorkBuddy, Claude Code, and Office Shortcuts selectable at the bottom](docs/screenshots/studio-home.png)

The top bar shows the layer currently active on your keyboard. Single-click a layer at the bottom to edit its configuration; double-click to switch the active layer on the keyboard. New devices ship with only the Codex layer by default—the screenshot shows an example with additional layers added.

## Windows 0.3.2 Connection Improvements

The Windows build uses a dedicated thread to continuously read keyboard messages, reducing response timeouts caused by read latency during continuous dial turns. For the mic-free keyboard edition, upgrading to firmware 0.3.4 is recommended to fix Bluetooth packet fragmentation drops and stale joystick directions when reversing quickly.

## 0.3.1 Community Agent Plugins

Using community plugins requires firmware 0.3.1 or later on the mic-free AI Micro. Over Bluetooth, Studio only sends full LED state updates when status changes or resync is required, keeping the connection alive with lightweight heartbeats when idle.

**Add Layer** lists plugins compatible with your current OS. You can keep more than six candidate Agents, and configure up to six layers per channel (including shortcut layers). OpenClaw requires running its external adapter separately and pairing it in **App Settings**.

Developers can start with the [Plugin Development Guide](docs/plugins_en.md) and scaffold a template via `npm run plugin:new -- my-ide "My IDE" native`. Replace the mock sessions with real integration logic, add tests and docs, and submit the `plugins/<id>/` directory. Once reviewed, merged, and rebuilt into the desktop app, the plugin appears in **Add Layer**.

## Configure Keys with the Radial Command Dial

Click a key on the keyboard, choose **Click**, **Double-Click**, or **Long Press**, and pick an action from the radial dial on the right. For example, keep single-click on the Confirm key as-is while assigning double-click to Mute. When done, click **Save to Keyboard** in the top right.

![With K08 Confirm selected, choose Shortcuts, Applications, Insert Text, Macros, System Controls, or Advanced actions from the radial command dial](docs/screenshots/studio-action-wheel.png)

Both screenshots show the Windows layout using the simulated device and sample config. **Follow Plugin** on the Codex layer means that trigger is controlled by the Codex Micro plugin—remove the custom binding to restore plugin control.

## Let Your Desktop AI Agent Configure the Keyboard

Once Studio is running and your keyboard is connected, any local AI Agent with CLI access can remap keys on your behalf. For example, this prompt keeps the other triggers on the Confirm key intact:

> Read the current channel configuration from AI Micro, set double-click on the Confirm key in the Codex layer to Mute while keeping single-click and long-press unchanged, save it, and read back to verify.

You can also inspect the device, current layout, and CLI help directly in your terminal:

```sh
aimicro status
aimicro get
aimicro guide
```

See [CLI Commands & Agent Usage Examples](docs/agent/SKILL_EN.md) for details. While Studio is running, programs under the same OS user account can modify keyboard settings via the CLI—only run trusted programs. Local actions (apps, commands, text) require Studio to be running, while standard shortcuts run directly on the keyboard.

## Developer Entry Points

This repository contains the desktop UI, Agent integrations, CLI, USB/Bluetooth transport, and updater/signature verification logic. Keyboard firmware is maintained separately; building the desktop client does not require firmware source, images, or release signing keys.

| Goal | Entry Point |
| --- | --- |
| Add a new Agent or connect an existing plugin | Implement in this repo and [open a PR](CONTRIBUTING_EN.md). Reference [DeepSeek Harness](plugins/deepseek/) for client plugin APIs, or [WorkBuddy Sessions](src-tauri/src/workbuddy_sessions.rs) for desktop window control |
| Understand multi-layer, 3-channel & Bluetooth config | [Unified Layout Protocol](docs/unified-layout_en.md) · [Layout Model](src/layers.ts) · [Device Service](src-tauri/src/layers.rs) |
| Extend Settings UI & key bindings | Start with [Agent Model](src/model.ts), [Platform Flags](src/agentAvailability.ts), and [Default Presets](src/presets.ts), plus [Config Validation](src-tauri/src/config.rs) |
| Build your own desktop device client | Read the [Firmware API Reference](docs/firmware-api_en.md), [Machine-Readable Command Table](docs/firmware-api.json), and [Offline Protocol Demo](scripts/device-protocol.mjs) |
| Report a security issue | Follow the [private disclosure guide](SECURITY_EN.md); never post real credentials or chat data in public Issues |

## Running Locally

Running the offline protocol demo only requires Node.js 22.12 or a newer 22.x release. The commands below do not access your keyboard or Agent accounts:

```sh
git clone https://github.com/xiami-lab/ai-micro-studio.git
cd ai-micro-studio
npm run protocol:demo
```

Building the desktop app also requires npm, Python 3, a stable Rust toolchain, and [Tauri 2 prerequisites](https://v2.tauri.app/start/prerequisites/). Windows x64 requires MSVC C++ Build Tools, Windows SDK, WebView2, and Windows PowerShell 5.1; macOS requires Xcode Command Line Tools.

Starting from `v0.2.107-preview.3`, building and testing only requires cloning this repository. If you checked out an earlier preview tag, switch to `main` or a newer tag before running `npm ci`.

```sh
npm ci
npm run build
npm test
node --test src/layers.test.mjs
npm run design:check
npm run test:core
```

These commands generate the DeepSeek client package, Cursor extension, and (on Windows) WorkBuddy Accessibility type declarations from local system type libraries. Do not commit generated artifacts. Node tests and default Rust tests do not require a physical keyboard; ignored tests document their own environment prerequisites.

- `npm run dev` launches the local web preview for UI development (real hardware features are unavailable).
- `npm run tauri -- dev` launches the desktop app. Local builds share the same app ID, config, and device channel as the release build—quit any running release instance first, and consider using a separate OS test user.
- Build the Windows x64 installer with `npm run desktop:setup` (outputs `AI-Micro-Studio-Setup.exe`) or the macOS bundle with `npm run tauri -- build --bundles app`. Public source builds disable signed updater artifacts by default.
- Only run one device client at a time when connected to physical hardware. Importing a community plugin's `manifest.json` registers metadata only—run external adapters separately and only share pairing secrets with trusted local processes.

## Upgrading from Older Versions

Both Windows 0.3.2 and macOS 0.3.1 are recommended with firmware 0.3.4 (mic-free edition). Back up old settings first, connect via USB, and check direct upgrade eligibility on the [Firmware Update page](https://micro.xiami-lab.com/firmware/#update).

All three Bluetooth channels store independent layouts. Connecting over USB edits whichever channel is currently active (e.g., Bluetooth channel #2). Chime volume and auto-sleep timer are shared across all three channels and can be adjusted over USB or Bluetooth.

- On Windows, upgrade into the original installation directory so the installer migrates existing entries cleanly.
- On macOS, quit the old version before manual installation, keep only a single copy of the app, and verify Accessibility and Input Monitoring permissions when prompted.

## Agent Support

- **Codex**: Native actions are configured via the Codex Micro plugin; Studio can assign general actions to specific triggers.
- **WorkBuddy & Claude Code**: Session and task status sync requires running Studio locally and completing setup prompts. Feature coverage depends on OS, client version, and system permissions.
- Earlier adapter and community plugin sources remain in the repo; available features in the current build are governed by the layer templates and Agent settings in Studio.

## Codebase Map

- [design](design/) — Keyboard visuals, radial command dial, settings center, and simulated device preview (`npm run design` to preview in browser).
- [src](src/) — React UI, config pages, shortcuts, key layouts, and `src/i18n/` localization (`zh-CN` / `en`).
- [src-tauri/src](src-tauri/src/) — Rust device services, OS integration, built-in Agents, and [community plugin protocol](src-tauri/src/community/).
- [plugins](plugins/) — Client adapter sources bundled with the desktop app.
- [scripts](scripts/) — Plugin build, Windows accessibility typelib generation, packaging, and regression test scripts.

Project source code is licensed under [MIT](LICENSE). See [THIRD_PARTY.md](THIRD_PARTY_EN.md) for third-party components and trademarks.
