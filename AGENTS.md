# AI Micro Studio 开发约定

[English](AGENTS_EN.md) | **简体中文**

先读 [README](README.md) 和[贡献指南](CONTRIBUTING.md)。按用户选择的语言沟通。保留其他人的修改和现有配置。

## 接到“给某个 Agent 增加 AI Micro 支持”时

1. 在本仓库完成适配和测试。先核对目标客户端版本、平台、安装方式、可授权读取的会话来源和实际可用的操作。只支持部分能力时先交付可验证的部分，说明限制。
2. 新插件优先按[插件开发指南](docs/plugins.md)在单独目录实现，不手改其他插件或中心列表。需要内置支持时参考 `src/model.ts`、`src/agentAvailability.ts`、`src/presets.ts`、`src-tauri/src/config.rs` 和 `device.rs`。WorkBuddy 原生控制与 DeepSeek 客户端插件是两种不同的实现路径。
3. 使用公共设备服务发送命令。先检查能力，保留旧固件回退。不要占用 Codex 的专用通道，不要让耗时窗口操作阻塞设备心跳和松键。固件和签名材料不在本仓库。
4. 同步添加正常及异常路径测试。用 `npm ci`、`npm run build`、`npm test` 和 `npm run test:core` 验证。使用模拟输入和临时目录，未经用户同意不要操作真实会话、提交审批、覆盖现有安装、刷写设备、对外推送或创建 PR。
5. 汇报涉及文件、复现步骤、实际通过的检查和未验证项。为提交人准备 PR 草稿，留给本人填写真实动机和亲测结果。
