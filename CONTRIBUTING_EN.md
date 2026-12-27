# Contributing to AI Micro Studio

**English** | [简体中文](CONTRIBUTING.md)

## New Plugins: Submit Only Your Own Directory

Read the [Plugin Development Guide](docs/plugins_en.md) first. Scaffold an adapter template with `npm run plugin:new -- my-ide "My IDE" native` (or `external` for external apps). Submit your source code, manifest, docs, and tests under `plugins/<id>/`. Once compiled into the desktop build, your plugin automatically appears in **Add Layer**. Declared capabilities in the manifest must match real implemented behavior—do not submit mock templates.

Native adapters compile into Studio and run when the user switches to that layer. Maintainers review all native code, data access, permissions, error handling, and layer-exit cleanup. For external adapters that require separate installation, document setup steps clearly.

## Extending the Main Project

Submit PRs to this repository for new built-in Agents, improved integrations, and Settings UI extensions. Include runnable code, tests, and config documentation.

- For apps with client plugin APIs, reference the [DeepSeek Harness](plugins/deepseek/) bridge under `plugins/` and connect session, status, and key handling.
- For desktop window automation, reference [WorkBuddy Sessions](src-tauri/src/workbuddy_sessions.rs). Declare actual per-platform availability and required OS permissions.
- For new device protocol commands, describe the use case, current command limits, proposed request/response format, and legacy fallback. Firmware is maintained separately by Xiami Lab.

## Development Workflow

1. Open an [Issue](https://github.com/xiami-lab/ai-micro-studio/issues/new) first describing the target app/version, OS, expected interaction, and which actions can be reliably read back. Check whether a maintainer is already working on it.
2. Fork the repo and create a branch from `main`. Keep each PR focused on one change. See [AGENTS.md](AGENTS_EN.md) if using AI tools. Contributors must be able to explain their changes and personally verify permissions, error handling, and tests.
3. Install dependencies per [README_EN.md](README.md). Back up your current config before editing. Tests must use mock sessions and temp directories—never write to real user Agent configs.
4. Run `npm ci`, `npm run build`, `npm test`, and `npm run test:core` in a clean workspace. If changing protocol behavior, update [docs/firmware-api.json](docs/firmware-api.json), [docs/firmware-api.md](docs/firmware-api_en.md), offline demos, and edge-case tests.
5. Open a [Pull Request](https://github.com/xiami-lab/ai-micro-studio/compare) (draft PR preferred) with implementation, regression tests, and concise usage notes.

## Checklist for Adding a New Agent

- Sync the home screen, platform flags, native config validation, default keys, and integration cleanup logic. Unknown platforms default to disabled. Preserve existing user bindings and leave no stray keys or listeners after disconnecting.
- Target sessions by stable session ID and read back the real active selection. Titles can collide, and window activation alone does not prove a session switched. Document limitations if only status display is supported.
- Test K01–K06 binding/switching, required function keys, dial, and joystick actions. Cover missing targets, expired requests, Agent switching, focus loss, disconnect/reconnect, and press/release. Approvals must match the active request—never auto-approve or silently send.
- Document data read/write locations, required OS permissions, and external access. Strip real chats, project names, device addresses, personal paths, accounts, pairing tokens, and secrets from code, screenshots, and logs.
- Only submit code you have the right to license under MIT. Never commit firmware binaries, signing keys, installers, third-party binaries, dependency caches, or generated local configs.

Before merging, maintainers verify affected code, tests, and key workflows on real clients/hardware. Merging, app releases, and firmware releases are handled separately.
