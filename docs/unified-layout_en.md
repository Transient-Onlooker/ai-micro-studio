# Unified Firmware Layer Configuration

**English** | [简体中文](unified-layout.md)

Applies to local development builds of mic-free unified firmware `0.3.0-unified-dev.7` and Studio `0.3.0-unified.11`.

## Extended Agent Layers (Local Beta)

Before writing, verify `AMHELLO` includes `agent-layers-v1` and `AMSTATUS.agentLayers` is `1`. Older builds lack this capability—do not write extended layers or repurpose another app's target ID. Each channel supports up to 6 layers, with one active at a time.

| AML2 Target | JSON `agent` | Purpose |
| --- | --- | --- |
| 0 | `""` (empty) | `sessions=false` for general shortcuts; `sessions=true` for an anonymous session layer managed by an external client |
| 1, 2, 3 | `codex-desktop`, `workbuddy`, `claude-desktop` | Legacy built-in Agent layers |
| 4 | `deepseek` | DeepSeek Harness (requires local companion plugin) |
| 4 | `community-openclaw`, `community-agent-2`, etc. | Locally registered community adapters providing sessions and key actions |

**Integration example**: A manifest with `"id": "openclaw"` corresponds to the single-layer JSON below (also available at [examples/openclaw.layer.json](examples/openclaw.layer.json) and importable via **Add Layer → Import Single Layer**). Other community Agents follow the same pattern using target `4`.

```json
{"name":"OpenClaw","agent":"community-openclaw","enabled":true,"sessions":true,"color":"#22BF95","keys":{}}
```

- Community IDs use `community-` + the raw plugin ID (1–48 ASCII chars, starting with a lowercase letter, lowercase letters/digits/hyphens only; no nested `community-` prefix or reserved names—see `validCommunityId` in `src/compactLayout.ts`). Non-empty IDs must be unique within a channel, including disabled layers.
- Studio's **Add Layer** lists plugins compiled into the release; users can also import `manifest.json` manually via **Add Community Agent**. Once saved and switched to that layer, native adapters start automatically while external adapters pair in **App Settings** (see [Plugin Development Guide](plugins_en.md)). Importing a layout never registers plugins, grants permissions, or installs software.
- For standalone HID clients, disconnect Studio first. You may use `target=0` with `sessions=true` without binding K01–K06. In Session Mode, the top 6 keys handle session input while their shortcut bindings are stashed until switching back to Function Mode.

## Session LEDs & Layer Check (Local Beta)

Check `AMHELLO` capabilities before connecting a generic 6-session layer. After switching layers and completing `AMSYNC`, send the initial 6-digit `AMFRAME` and `AMSELECT`; afterward only send changed items. When idle with unchanged LEDs, Studio sends `AMHEARTBEAT` every ~1 second to renew the lease.

- `session-lights-v1`: LEDs track synced sessions while the heartbeat lease is active. Disconnect, layer switch, re-handshake, or 3s timeout clears stale state. Send `000000` and `0` when no sessions exist.
- `layer-check-v1`: Allows parameterless read-only `AMCHK`, returning a single Report 7 such as `AMCHK\t00000003` (8-hex-digit layer generation; `0` = unsynced). Does not consume sequence numbers or renew leases. On generation mismatch or zero, discard pending stale inputs and re-read `AMSTATUS`.
- Both USB and Bluetooth poll layer generation every ~200 ms (falling back to ~600 ms full `AMSTATUS` over Bluetooth when `layer-check-v1` is unavailable).

## Web Bluetooth Configuration (0.3.0-beta.9+)

- Pair `AI Micro #1`, `#2`, or `#3` in OS Bluetooth settings and disconnect Studio before connecting via WebHID. Browsers filter by VID `0x303A`, PID `0x8360`, Usage Page `0xFF31`, and Usage `0x01`.
- `AMSTATUS.transport` reports `usb` or `ble`. When Bluetooth preferences storage is ready, `blePrefs` returns `[prefsRevision, volumePercent, sleepMinutes]`.
- After `AMSYNC`, Bluetooth accepts `AMPTONE` (`revision:volume`, preview only) and `AMPSET` (`revision:volume:sleepMinutes`, volume `0–100`, sleep `0–120` with `0` = never). Firmware upgrades and factory reset remain USB-only.

## USB Connection Handoff

- Disconnecting from Studio's top bar or **Settings → Device** (or handing off to the web configurator) pauses auto-reconnect until the user clicks **Connect Keyboard**.
- Desktop checks `web-handoff-v1` and sends `AMWEBREADY` after USB sync (`AMSTATUS` then reports `webHandoff=true`).
- On explicit user connect, the web app sends `AMYIELD`; firmware replies `AMYIELD\tweb` or `AMYIELD\tbusy`. Studio releases keys when idle and sends `AMBYE`; the web app waits for `online=false` before handshaking.

## Read, Write & Migration

- Query `AMSTATUS` over Report 7 and verify `AMHELLO` advertises `unified-layers-v1` (`layoutCodec=2` / `compact-layout-v2` for AML2).
- `AMREAD` reads up to 256 bytes per offset; inspect the first 4 bytes (`AML2` vs JSON) after verifying `configSize` and `configCrc`.
- Manual saves write AML2 (max 32,768 bytes) on newer firmware or UTF-8 JSON (max 12,288 bytes) on older unified firmware. Studio backup files remain JSON (max 256 KiB).
- From `beta.11`, `AMSTATUS.channel` is `1–3`; both USB and Bluetooth read/write the active channel. `savedBrightness` overrides cached layout brightness. Always re-read on channel change—never write a draft across channels.
- `AMBEGIN` carries `channel:generation:byteLength:crc32` (decimal), followed by `AMCHUNK` (`offset:hex`, up to 32 bytes per chunk) and `AMCOMMIT`, then full readback verification and `AMSYNC`.
- Direct upgrade from mic-free lab firmware is supported for `0.1.33–0.1.44`, `0.1.46`, `0.1.60`, `0.1.64`, `0.1.76`, `0.1.77`, `0.1.79`, and `0.1.80`. Non-default legacy keymaps are backed up to `Downloads/AI-Micro-Codex-*.json` before flashing the inactive A/B partition.

## Upgrading from Official Firmware

Mic-free official firmware `0.1.1–0.1.13` can check for unified firmware over USB via the web Firmware Update page or Studio **Settings → General → Check for Updates → Device Firmware**. Upgrading disables legacy Input mode without auto-migrating Input keymaps; signed A/B flashing with boot self-test rollback remains enforced.

## AML2 Binary Format

All unspecified widths are unsigned 1-byte integers; colors are 3-byte RGB. Reject unknown opcodes, misaligned fields, duplicate bindings, truncation, or trailing bytes.

| Section | Layout (left to right) |
| --- | --- |
| Global | ASCII `AML2`, brightness `0–100`, flags (bit 0 = `follow`, bit 1 = `remind`), layer count `1–6` |
| Per Layer | target, flags, RGB, name length `1–48`, UTF-8 name, optional target-4 extension, binding count `0–46`, bindings |
| Per Binding | slot index, action code, action payload |

Target 4 adds a 1-byte ID length + ASCII ID bytes (no null terminator, e.g. `0x12` + `community-openclaw`). Layer flags: bit 0 = enabled, bit 1 = session mode (layer 1 must be enabled). Slot indices: `0–12` = K01–K13, `13–15` = dial CW/CCW/press, `16–19` = joystick up/right/down/left, `20–32` = K01–K13 double-click, `33–45` = K01–K13 long press (ascending order, omitting unbound slots).

| Action Code | Payload & Meaning |
| --- | --- |
| `0–3` | None. Disabled, Volume Up, Volume Down, Mute |
| `4–10` | 16-byte UUID. Unknown host action, App, URL, Text, Command, Agent Action, Host Macro |
| `16–31` | Steps = `code - 15`. Each step: key count (`0–6`) + modifier bitmask + HID keycodes; delay step = `0x80` + 2-byte LE ms (`1–5000`); at least one key step required |
| `32–36` | Play/Pause, Previous Track, Next Track, Screen Brightness Up, Screen Brightness Down |
| `37–40` | Scroll Up, Down, Left, Right (1 detent per trigger) |
| `41–44` | Windows Lock, Windows Screenshot, macOS Lock, macOS Screenshot |
| `45` | Computer Sleep (behavior governed by OS power policy) |

Action codes `32–45` have no extra payload and require `AMSTATUS.systemActions === 1`. Host action metadata (paths, commands, text) is never written to hardware—only the 16-byte UUID and type hint are stored on-device.

Reference implementations: [src/compactLayout.ts](../src/compactLayout.ts) and [src-tauri/src/layers/compact.rs](../src-tauri/src/layers/compact.rs). Verify with `node --test src/layers.test.mjs` and `cargo test --manifest-path src-tauri/Cargo.toml --lib compact_boundary_and_host_hints`.
