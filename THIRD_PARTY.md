# 第三方组件与名称

[English](THIRD_PARTY_EN.md) | **简体中文**

[MIT 许可](LICENSE)覆盖本项目自行编写的源码。外部依赖保留各自的许可与声明。准确版本见 [npm 锁文件](package-lock.json) 和 [Cargo 锁文件](src-tauri/Cargo.lock)。

- 界面依赖 React、React DOM、Tauri API 和 [Phosphor 图标](https://github.com/phosphor-icons/react)（MIT），构建使用 Vite、TypeScript 和 esbuild。
- 桌面服务依赖 Tauri 2 及其插件、hidapi、rusqlite、[serialport](https://crates.io/crates/serialport/4.10.1) 等。serialport 4.10.1 采用 MPL-2.0。
- [本地回环测试客户端](scripts/fixtures/community/) 包含来自 AI Micro Agent SDK v0.2.1 的测试用代码，保留[原 MIT 许可](scripts/fixtures/community/LICENSE)。这些文件仅在测试中使用。
- Windows 构建从当前系统的 UI Automation 类型库生成 COM 互操作声明，见[生成脚本](scripts/generate-workbuddy-uia-interop.ps1)。仓库不分发 Windows 系统组件或预生成的接口程序集。

客户端名称和商标用于说明兼容关系，归各自权利人所有。重新分发构建产物时请按实际平台核对包含的组件和声明。本页列举主要依赖，未逐一列出所有平台的传递依赖。
