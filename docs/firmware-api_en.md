# AI Micro Generic Agent Firmware Protocol Reference

**English** | [简体中文](firmware-api.md)

Baseline: generic firmware `0.2.18-ai-micro-agent` and protocol `ai-micro-agent-v1`. AI Micro Studio 0.2.107+ also supports the optional Section 11 extension (`0.2.19` dev). Always inspect handshake capabilities and config versions before issuing extended commands.

Pair this document with the [machine-readable HID command table](firmware-api.json) and [offline encoding demo](../scripts/device-protocol.mjs) (`npm run protocol:demo` runs offline without hardware).

When adding a new Agent, reuse the desktop [device service](../src-tauri/src/device.rs) per [CONTRIBUTING_EN.md](../CONTRIBUTING_EN.md). Exit Studio before running a standalone device client—concurrent handshakes interrupt each other. For mic-free unified firmware, see [Unified Firmware Layer Configuration](unified-layout_en.md).

## 1. Transport Channels

| Task | Transport | Boundary |
| --- | --- | --- |
| Hardware input events, 6-key LEDs, runtime brightness, cues | USB HID or Bluetooth HID, Report ID 7 | Identical packet framing for input and output |
| Standard keyboard HID output | Host sends `AMREPORT` on Report 7; device emits Report 1 to OS | Host never writes shortcuts directly to Report 1 |
| Codex native control | Dedicated HID Report ID 6 | Used by native client; Studio selects mode and keeps alive via Report 7 |
| Persisted volume, native keymap, diagnostics, firmware update | USB CDC virtual serial port | USB data connection only (no HID, no Bluetooth) |

**Enumeration**: Generic HID uses VID `0x303A`, PID `0x8360`, Usage Page `0xFF31`, Usage `0x01` (native HID uses `0xFF00`). Prefer USB when both are present; USB owns control whenever enumerated. On disconnect, transport switch, channel reset, firmware update, or session timeout, discard partial packets and pending actions, clear held states, and re-handshake.

## 2. Report 7 Framing

Full 20-byte HID buffer (offset 0 = Report ID). On APIs that pass Report ID separately or over BLE GATT Report characteristics (Report Reference input `(7,1)`, output `(7,2)`), the payload is **19 bytes** without repeating `07`.

| Offset | Field | Rule |
| --- | --- | --- |
| 0 | Report ID | `07` |
| 1 | Marker | `A1` |
| 2 | Flags | Bit 0 = first, bit 1 = last (`03` single, `01` first, `00` middle, `02` last; other bits `0`) |
| 3 | Fragment index | Starts at `0`, increments by `1` per fragment |
| 4 | Payload length | `1–15` (must be `15` on non-final fragments) |
| 5–19 | Payload | Valid bytes only; zero-pad remaining bytes |

Messages contain printable ASCII (`0x20–0x7E`) and TAB (`0x09`) only—no CR/LF/NUL. Host→device length: `1–127` bytes; device→host: `1–1023` bytes. Do not interleave messages in the same direction. Each channel buffers up to 8 complete messages per direction.

Example single-fragment `AMSTATUS`:

```text
07 A1 03 00 08 41 4D 53 54 41 54 55 53 00 00 00 00 00 00 00
```

## 3. Handshake & Session Lease

`\t` denotes a literal TAB; arrows denote direction only. Generate a fresh 16-byte random hex session ID (32 hex chars) per connection:

```text
→ AMHELLO\t0123456789abcdef0123456789abcdef
← AMHELLO\t{"protocol":"ai-micro-agent-v1","session":"0123456789abcdef0123456789abcdef","version":"0.2.18-ai-micro-agent","hardware":"AI Micro","slots":6,"capabilities":["input-events","hid-report","slot-states","selected-slot","completion-sound","function-key-lights","completion-light","completion-options","codex-native-mode","global-brightness","cue-preview","agent-cues"]}
```

- A valid handshake replaces any prior session and starts in `paused` mode. Match `session` case-sensitively on all subsequent commands.
- Sequenced commands use `CMD\tSESSION\tSEQ` or `CMD\tSESSION\tSEQ\tARGS`. `SEQ` is a strictly increasing decimal integer (`1–4294967295`); re-handshake before wraparound.
- Success returns `AMACK\tSEQ`; rejection returns `MKERR\tCODE` (no sequence number, does not advance `SEQ` or renew lease).
- Lease duration is **3 seconds**, renewed by any accepted sequenced command except `AMBYE`. Studio refreshes frames or sends heartbeats every ~500 ms.

### Capabilities

`input-events`, `hid-report`, `slot-states` (required baseline for `AMINPUT`, `AMREPORT`, `AMFRAME`); `selected-slot` (`AMSELECT`); `function-key-lights` (`AMKEYMODE`); `completion-sound`, `completion-light`, `completion-options`; `codex-native-mode` (`AMMODE`); `global-brightness` (`AMBRIGHT`); `cue-preview`, `agent-cues` (`AMPREVIEW`, `AMNOTICE`). Ignore unknown future capability strings.

## 4. Command Index

| Command | Context | Args & Effect |
| --- | --- | --- |
| `AMHELLO` | Active channel | Session ID only; returns handshake JSON |
| `AMSTATUS` / `MKSTATUS` | Readable channel | No args; returns status JSON without a session |
| `AMMODE` | Handshaked | `generic`, `codex`, or `paused` |
| `AMHEARTBEAT` | Handshaked | No args; renews 3s lease |
| `AMBYE` | Handshaked | No args; ends session and returns `AMACK` |
| `AMBRIGHT` | Handshaked | `0–100`; sets runtime global brightness |
| `AMPREVIEW` / `AMNOTICE` | Handshaked | Preview or live cue (Section 6) |
| `AMKEYMODE` | `generic` | `shortcuts` (local press feedback) or `sessions` (host session LEDs) |
| `AMFRAME` | `generic` | 6 digits (`0–6`) for K01–K06 |
| `AMSELECT` | `generic` | `0` (clear) or `1–6` (active slot) |
| `AMCOMPLETE` | `generic` | Completion event (slot or 4-part params); increments completion counter |
| `AMREPORT` | `generic` | 14 hex chars (7-byte keyboard state, Section 7) |

## 5. Input Events & 6-Key LEDs

Reported in `generic` mode only: `AMINPUT\t{"session":"...","seq":1,"id":"K02","pressed":true}`. Controls: `K01–K13`, `ENC_CW`/`ENC_CCW` (pulse `true` only), `ENC_PRESS`, `JOY_UP/DOWN/LEFT/RIGHT`, `TOUCH`, `POWER`.

| Status Code | Studio Semantics | Indicator Color |
| --- | --- | --- |
| `0` | Empty / offline | Off |
| `1` | Idle | White `#FFFFFF` |
| `2` | Running | Blue `#304FFE` |
| `3` | Awaiting approval | Orange `#FF6D00` |
| `4` | Turn completed (unread) | Green `#00FF4C` |
| `5` | Error | Red `#FF0033` |
| `6` | Waiting for input / unconfirmed | White `#FFFFFF` |

## 6. Brightness & Audio/Light Cues

`AMCOMPLETE`, `AMPREVIEW`, and `AMNOTICE` accept 1-part (`id`) or 4-part (`id:sound:light:brightness`, where `sound`/`light` are `0|1` and `brightness` is `0–100`). Categories for `AMPREVIEW`/`AMNOTICE`: `1` = Done (green), `2` = Attention (orange), `3` = Failed (red), `4` = Blue (silent). `AMPREVIEW` returns `buzzer_muted` if sound is requested while physically muted; `AMNOTICE` still flashes the LED when muted.

## 7. Keyboard Reports (`AMREPORT`)

14 hex chars = 1 modifier bitmask byte (`LCtrl, LShift, LAlt, LGUI, RCtrl, RShift, RAlt, RGUI`) + 6 HID keycode bytes (`00` = empty, no duplicate non-zero keys; standard desktop range `04–65`, see [src/keyboard-keys.json](../src/keyboard-keys.json)). Send `00000000000000` on release or before switching Agents/disconnecting. Device queues up to 16 reports.

## 8. HID Errors (`MKERR`)

`inactive_transport`, `invalid_session`, `stale_session`, `invalid_mode`, `mode_owner`, `invalid_payload`, `invalid_brightness`, `invalid_key_mode`, `invalid_frame`, `invalid_selection`, `invalid_completion`, `invalid_preview`, `buzzer_muted`, `invalid_report`, `report_overflow` (aborts session—clear held keys and re-handshake without replaying), `unknown_command`.

## 9. USB CDC Configuration Extensions

115200 baud with DTR asserted; single-line `CMD\tJSON\n` (max 2,047 bytes, each JSON includes unsigned 32-bit `id`).

- **9.1 Volume & Preferences (v1)**: `PREFS_GET`, `PREFS_PREVIEW` (`volumePercent: 0–100`), `PREFS_TEST`, `PREFS_SET` (`version: 1`, `revision`, `sleepMinutes: 0–120`, `volumePercent: 0–100`, optional `standbyMinutes`/`standbyPowered`/`standbyBluetooth` all-or-nothing). Response prefix: `CMPREFS\t`.
- **9.2 Native Keymap (v3)**: `KEYMAP_GET`, `KEYMAP_SET` (`version: 3`, `revision`, `agentKeysMode`: `task|custom`, full 20-entry `bindings`), `KEYMAP_TEST`, `KEYMAP_CANCEL`. Response prefix: `CMKEYMAP\t`. Indices: `0–6` = K07–K13, `7–10` = Joystick U/D/L/R, `11–13` = Dial CW/CCW/Press, `14–19` = K01–K06. Modes: `keyboard`, `native` (0–13 only), `apple_fn`, `disabled` (14–19 only).
- **9.3 Saving**: Always GET before SET and verify `revision + 1` via GET afterward. Handle `revision_conflict`, `invalid_config`, `storage_failed`, `updating`, `keys_held`, `invalid_test`, `unknown_command`.

## 10. Diagnostics & Firmware Update Boundaries

- Read-only USB CDC diagnostics: `STATUS` (`CMSTATE`), `DIAG`, `LOGS`, `BATLOGS`, `PLOGS`. Sanitize device IDs, addresses, and user data before sharing logs.
- Firmware updates use signed packages over an exclusive serial session (`UPDATE_INFO`, `UPDATE_BEGIN`, `CMUPDATE_READY`, binary chunks + `CMUPDATE_ACK`, `UPDATE_END`, `UPDATE_COMPLETE`, `CMUPDATE_ERROR`).

## 11. Optional State Readback (Generic Firmware 0.2.19)

Only parse extra `AMSTATUS` fields (`online`, `keyMode`, `states`, `selectedSlot`) when `AMHELLO` explicitly advertises `agent-state-readback`; missing fields on older firmware must not be treated as all-off.

## Desktop Implementation References

- [src-tauri/src/protocol.rs](../src-tauri/src/protocol.rs), [src-tauri/src/input_events.rs](../src-tauri/src/input_events.rs), [src-tauri/src/device.rs](../src-tauri/src/device.rs)
- [src-tauri/src/device_volume.rs](../src-tauri/src/device_volume.rs), [src-tauri/src/native_keymap.rs](../src-tauri/src/native_keymap.rs), [src-tauri/src/update_transport.rs](../src-tauri/src/update_transport.rs)
