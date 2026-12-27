# Third-Party Components & Trademarks

**English** | [简体中文](THIRD_PARTY.md)

The [MIT License](LICENSE) covers source code authored in this repository. External dependencies retain their respective licenses and notices. Exact versions are recorded in [package-lock.json](package-lock.json) and [src-tauri/Cargo.lock](src-tauri/Cargo.lock).

- The UI depends on React, React DOM, Tauri API, and [Phosphor Icons](https://github.com/phosphor-icons/react) (MIT), built with Vite, TypeScript, and esbuild.
- Desktop services depend on Tauri 2 and its plugins, `hidapi`, `rusqlite`, [serialport](https://crates.io/crates/serialport/4.10.1) (MPL-2.0), and related crates.
- The [local loopback test client](scripts/fixtures/community/) includes test code from AI Micro Agent SDK v0.2.1 under its [original MIT License](scripts/fixtures/community/LICENSE) and is used solely for testing.
- Windows builds generate COM interop declarations from the host OS UI Automation type library via [scripts/generate-workbuddy-uia-interop.ps1](scripts/generate-workbuddy-uia-interop.ps1). This repository does not redistribute Windows system components or pre-generated interop assemblies.

Third-party product names and trademarks are used strictly to indicate compatibility and belong to their respective owners. When redistributing build artifacts, verify included components and notices for your target platform. This page lists major dependencies rather than every transitive dependency across all platforms.
