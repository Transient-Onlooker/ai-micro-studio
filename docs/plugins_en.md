# Add an Agent to AI Micro Studio in a Single Directory

**English** | [简体中文](plugins.md)

Submit your adapter source, manifest, tests, and docs under `plugins/<id>/`. Once reviewed, merged, and compiled into the desktop build, your Agent automatically appears in **Add Layer** on supported platforms—no manual list edits, firmware ID allocation, or distributing manifests to users. Each channel can hold up to 6 layers (including shortcut layers).

## Quick Start

Run `npm ci` in the repo root and pick a runtime template. These commands create a dev directory without installing software or touching your keyboard:

```sh
npm run plugin:new -- my-ide "My IDE" native
npm run plugin:new -- another-ide "Another IDE" external
```

| File | Purpose |
| --- | --- |
| `manifest.json` | Required. Same manifest format as manual SDK 0.2 imports |
| `studio.json` | Optional. Declares runtime, platforms, symbol, color, setup hint, default bindings, and options |
| `adapter.rs` | Required for `native` only. Compiled into Studio; may include submodules and local assets |
| `README.md`, tests | Document supported app versions, OS, actions, privacy, setup, and disabling. Place tests inside the plugin folder |

### Choosing a Runtime

- **native**: Best for apps accessible via local OS/IPC APIs. Compiled directly into the desktop Rust binary. When the user saves and switches to this layer, Studio calls `pub fn run(ctx: &mut Context) -> Result<(), String>` and cancels it on layer switch, disconnect, or exit. No Node.js or pairing needed. See [adapter.rs template](plugin-template/adapter.rs) and [SDK](../src-tauri/src/community/sdk.rs). Replace mock sessions with real logic before submitting.
- **external**: Best for IDE extensions, hooks, or standalone processes. Studio bundles catalog metadata and receives sessions over local HTTP (`127.0.0.1` + Bearer token paired in **App Settings**). Studio never executes arbitrary scripts from the directory. See [OpenClaw manifest](../plugins/openclaw/manifest.json), [Node client example](../scripts/fixtures/community/client.js), and [loopback test](../scripts/verify-community-client.mjs).
- Built-in IDs `cursor` and `antigravity` are reserved (use e.g. `cursor-ide` for an IDE extension). Only declare capabilities you actually implement.

## Manifest & Studio Config

Example `plugins/my-ide/manifest.json`:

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

Directory name must match `id` (1–48 lowercase letters, digits, or hyphens, starting with a letter; no `community-` prefix). Max 16 KiB per JSON file. Valid capabilities: `sessions` (must be `true`), `sessionStatus`, `openSession`, `newSession`, `activate`, `approve`, `deny`, `cancel`, `send`, `keyEvents`, `encoder`, `joystick`, `notify`.

Example `studio.json` (with `adapter.rs`):

```json
{
  "runtime": "native",
  "platforms": ["windows", "macos"],
  "color": "#4680E8",
  "symbol": "MI",
  "setup": "Enable the local session interface in My IDE.",
  "bindings": { "K12": "newSession" },
  "options": { "order": { "label": "Session Order", "values": ["Recently Used", "Recently Created"] } }
}
```

- Omitting `studio.json` defaults to `external`. Omitting `platforms` allows all platforms (`windows`, `macos`, `linux`). `symbol` max 3 chars, `setup` max 400 chars.
- `bindings` only allows `newSession` or `activate` on K07–K13, `ENC_CW`, `ENC_CCW`, `ENC_PRESS`, `JOY_UP/DOWN/LEFT/RIGHT` (K01–K06 are managed by the session layer).
- `options` is native-only (up to 16 options, 1–32 values each; read via `ctx.option("order")`). Never store secrets or real chats in manifests, logs, or options.

## Sessions & Commands

1. Fetch real sessions with stable IDs and call `ctx.sync(Snapshot)` with sessions (up to 512, top 6 by descending `updated` ms timestamp), focus state, and active selection. Status codes 1–6: Idle, Running, Awaiting Approval, Completed Unread, Error, Waiting for Input.
2. Deduplicate commands by `cmd.id`, check `ctx.current(&cmd)`, verify target window/session/request IDs, read back the real outcome, and report `Ack` on the next frame. Never fake success via window activation or synthetic Enter alone.
3. Put timeouts on all external I/O and use `ctx.wait` instead of blocking; exit cleanly when `ctx.active()` becomes `false`.
4. External adapters sync via `POST /snapshot` to the paired `127.0.0.1` port with Bearer auth (`instance`, monotonic `sequence`, `focused`, `selected`, `sessions`, optional `ack`/`notify`). See [commands.js](../scripts/fixtures/community/commands.js).
5. Never open HID directly—Studio handles heartbeats, delta LED updates, layer switching, and stale event filtering. See [Unified Layout Protocol](unified-layout_en.md).

## Verification & Submission

```sh
npm run build
npm test
npm run test:core
npm run desktop:build -- --no-bundle
```

Place `*.test.mjs`, `*.test.cjs`, or `*.test.js` at the top level of your plugin folder for Node tests, and `#[cfg(test)]` in `adapter.rs` for Rust tests. Test session selection, focus loss, disconnect, permission revocation, and reconnect. Keep your PR scoped to `plugins/<id>/` and never commit binaries, caches, or user configs.
