# AI Micro Studio Development Conventions

**English** | [简体中文](AGENTS.md)

Read [README.md](README.md) and [CONTRIBUTING_EN.md](CONTRIBUTING_EN.md) first. Communicate in the user's chosen language, and preserve existing edits and configurations.

## When Adding AI Micro Support for an Agent

1. Implement and test inside this repository. Verify the target client version, OS, installation method, authorized session sources, and actually supported actions first. If only partial capabilities are supported, ship the verifiable subset and document limitations clearly.
2. Prefer implementing new plugins in their own directory per the [Plugin Development Guide](docs/plugins_en.md) without editing other plugins or central lists manually. For built-in support, reference `src/model.ts`, `src/agentAvailability.ts`, `src/presets.ts`, `src-tauri/src/config.rs`, and `src-tauri/src/device.rs`. WorkBuddy native control and DeepSeek client plugins represent two distinct integration architectures.
3. Send commands through the shared device service. Check capabilities first and keep fallbacks for older firmware. Do not occupy Codex's dedicated channel, and never let slow window operations block device heartbeats or key releases. Firmware and signing materials are not stored in this repository.
4. Add both happy-path and error-path tests. Verify with `npm ci`, `npm run build`, `npm test`, and `npm run test:core`. Use simulated inputs and temporary directories; never touch real user sessions, submit approvals, overwrite existing installs, flash hardware, push externally, or open PRs without explicit user approval.
5. Report modified files, reproduction steps, checks passed, and unverified areas. Prepare a draft PR description leaving real-world motivation and hands-on test results for the contributor to fill in.
