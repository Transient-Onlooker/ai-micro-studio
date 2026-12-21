//! 蓝牙复用已同步的 HID 会话，USB 沿用串口 PREFS。偏好写入不改变布局版本。
use super::{Change, Device, Port, Result, Service};
use crate::device_volume::{self, Volume};
use serde::Deserialize;
use tauri::{AppHandle, Manager};

pub(crate) enum Action {
    Read,
    Preview(u8),
    Save(u32, u8, Option<u8>),
}

pub(crate) fn request(app: &AppHandle, expected: Option<String>, action: Action) -> Result<Volume> {
    let service = app.state::<Service>();
    let current = service.get()?;
    if !current.connected {
        return Err("请先连接键盘".into());
    }
    let id = service.cli_id.lock().map_err(|_| "无法识别键盘")?.clone();
    if id.is_empty() || expected.as_ref().is_some_and(|e| e != &id) {
        return Err("键盘已变化，请重新读取设备设置".into());
    }
    let transport = app
        .state::<crate::State>()
        .status
        .lock()
        .map_err(|_| "设备状态不可用")?
        .transport
        .clone();
    match transport.as_deref() {
        Some("蓝牙 HID") => service
            .submit(
                Change::Preference(id, action),
                Some(current.generation),
                Some(current.epoch),
            )?
            .preference
            .ok_or_else(|| "设备未返回设置".into()),
        Some("USB HID") => match action {
            Action::Read => device_volume::read_for(&id),
            Action::Save(rev, level, sleep) => device_volume::save(id, rev, level, sleep),
            Action::Preview(level) => device_volume::preview_for(id, level),
        },
        _ => Err("请先连接键盘".into()),
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Status {
    transport: Option<String>,
    ble_prefs: Option<(u32, u8, u8)>,
    buzzer_enabled: Option<bool>,
}

fn read(port: &mut impl Port, device: &Device, id: String) -> Result<Volume> {
    let line = port.ble_status()?;
    if !device.synced || Device::parse(&line)? != *device {
        return Err("键盘状态已变化，请重新读取设置".into());
    }
    let state: Status = serde_json::from_str(line.trim_start_matches("AMSTATUS\t"))
        .map_err(|_| "蓝牙设备设置格式异常")?;
    let (Some("ble"), Some((revision, volume, sleep)), Some(enabled)) = (
        state.transport.as_deref(),
        state.ble_prefs,
        state.buzzer_enabled,
    ) else {
        return Err("当前固件未提供蓝牙设备设置，请连接 USB 或更新固件".into());
    };
    if volume > 100 || sleep > 120 {
        return Err("蓝牙设备设置超出范围".into());
    }
    Ok(Volume {
        device_id: id,
        revision,
        volume_percent: volume,
        sleep_minutes: sleep,
        buzzer_enabled: enabled,
        preview_supported: true,
    })
}

pub(super) fn exchange(
    port: &mut impl Port,
    device: &Device,
    id: String,
    action: Action,
) -> Result<Volume> {
    let before = read(port, device, id.clone())?;
    match action {
        Action::Read => Ok(before),
        Action::Preview(level) if level <= 100 => {
            port.send("AMPTONE", &format!("{}:{level}", before.revision))?;
            Ok(before)
        }
        Action::Save(rev, level, sleep) if level <= 100 && sleep.is_none_or(|n| n <= 120) => {
            if rev != before.revision {
                return Err("设备设置已变化，请重新读取后调节".into());
            }
            let minutes = sleep.unwrap_or(before.sleep_minutes);
            if (level, minutes) == (before.volume_percent, before.sleep_minutes) {
                return Ok(before);
            }
            let next = rev.checked_add(1).ok_or("设备设置版本已满")?;
            port.send("AMPSET", &format!("{rev}:{level}:{minutes}"))?;
            let after = read(port, device, id)?;
            if (after.revision, after.volume_percent, after.sleep_minutes) != (next, level, minutes)
            {
                return Err("设备设置回读不一致，请重新读取核对".into());
            }
            Ok(after)
        }
        _ => Err("音量或休眠时间超出范围".into()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    struct Ble {
        before: String,
        after: Option<String>,
        sent: Vec<String>,
    }
    impl Port for Ble {
        fn status(&mut self) -> Result<Device> {
            Device::parse(&self.before)
        }
        fn ble_status(&mut self) -> Result<String> {
            Ok(if self.sent.is_empty() {
                &self.before
            } else {
                self.after.as_ref().unwrap_or(&self.before)
            }
            .clone())
        }
        fn send(&mut self, verb: &str, payload: &str) -> Result<()> {
            self.sent.push(format!("{verb} {payload}"));
            Ok(())
        }
        fn read_part(&mut self, _: usize) -> Result<Vec<u8>> {
            panic!("偏好请求不得读取布局")
        }
    }
    fn state(p: serde_json::Value) -> String {
        format!(
            "AMSTATUS\t{}",
            json!({"synced":true,"channel":1,"savedBrightness":63,"epoch":3,"layer":1,"generation":4,"configSize":0,"configCrc":0,"transport":"ble","blePrefs":p,"buzzerEnabled":true})
        )
    }
    fn mock() -> Ble {
        Ble {
            before: state(json!([7, 25, 15])),
            after: None,
            sent: vec![],
        }
    }
    fn run(b: &mut Ble, a: Action) -> Result<Volume> {
        let d = b.status()?;
        exchange(b, &d, "test".into(), a)
    }
    #[test]
    fn preview_and_read_do_not_save() {
        let mut b = mock();
        assert_eq!(run(&mut b, Action::Read).unwrap().volume_percent, 25);
        assert_eq!(run(&mut b, Action::Preview(87)).unwrap().revision, 7);
        run(&mut b, Action::Save(7, 25, None)).unwrap();
        assert_eq!(b.sent, ["AMPTONE 7:87"]);
    }
    #[test]
    fn save_keeps_sleep_or_volume_and_checks_readback() {
        for (v, m) in [(0, None), (100, Some(120)), (25, Some(0))] {
            let mut b = mock();
            let minutes = m.unwrap_or(15);
            b.after = Some(state(json!([8, v, minutes])));
            assert_eq!(run(&mut b, Action::Save(7, v, m)).unwrap().revision, 8);
            assert_eq!(b.sent, [format!("AMPSET 7:{v}:{minutes}")]);
        }
        let mut b = mock();
        assert!(run(&mut b, Action::Save(7, 55, None)).is_err());
        assert_eq!(b.sent.len(), 1);
    }
    #[test]
    fn stale_invalid_and_unsupported_are_not_written() {
        let mut b = mock();
        for a in [
            Action::Preview(101),
            Action::Save(6, 20, None),
            Action::Save(7, 20, Some(121)),
        ] {
            assert!(run(&mut b, a).is_err());
        }
        let d = b.status().unwrap();
        for pre in [
            state(json!(null)),
            state(json!([7, 110, 20])),
            b.before.replace("ble\"", "usb\""),
            b.before.replace("channel\":1", "channel\":2"),
        ] {
            b.before = pre;
            assert!(exchange(&mut b, &d, "test".into(), Action::Save(7, 20, None)).is_err());
        }
        assert!(b.sent.is_empty());
    }
}
