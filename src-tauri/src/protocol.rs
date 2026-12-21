use crate::config::Binding;
// 只显示已知的错误说明，不把外设返回的任意字符串写到界面或日志中。
pub const LAYER_CHANGED: &str = "键盘已切层，正在核对新的按键配置";
pub fn device_error(line: &str) -> Option<&'static str> {
    let code = line.strip_prefix("MKERR\t").or_else(|| (line == "MKERR").then_some(""))?;
    Some(match code {
        "stale_layer" => LAYER_CHANGED,
        "voice_busy" => "请先松开语音按键，再切换键盘层",
        "input_busy" => "请松开按键并让摇杆回中，再保存布局",
        "invalid_layout_or_storage" => "设备未接受布局，未确认保存，请核对键位和可用空间",
        "invalid_generation_or_size" => "键盘配置已变化或文件过大，请重新读取",
        "session_busy" => "另一客户端正在控制测试键盘",
        "buzzer_muted" => "设备蜂鸣器已静音，请双击电源键开启",
        "inactive_transport" => "当前通道未取得设备控制权，请检查 USB 和蓝牙连接",
        "stale_session" | "invalid_session" => "设备会话失效，正在重新握手",
        "mode_owner" | "invalid_mode" => "设备控制模式不匹配",
        "invalid_frame" | "invalid_selection" | "invalid_key_mode" => "设备拒绝了会话灯或键位模式设置",
        "invalid_preview" | "invalid_completion" => "设备不接受这组声光参数",
        "invalid_brightness" => "设备亮度应为 0 至 100",
        "revision_conflict" => "设备设置已变化，请重新读取后调节",
        "invalid_report" => "键盘报告格式无效",
        "report_overflow" => "设备报告队列已满，正在重新连接",
        "unknown_command" => "固件不支持此命令，请检查版本和设备能力",
        _ => "设备拒绝命令",
    })
}
pub fn packets(line: &str) -> Result<Vec<[u8; 20]>, String> {
    if line.is_empty()
        || line.len() > 127
        || !line.bytes().all(|c| c == 9 || (32..=126).contains(&c))
    {
        return Err("无效 HID 命令".into());
    }
    let count = line.len().div_ceil(15);
    Ok(line
        .as_bytes()
        .chunks(15)
        .enumerate()
        .map(|(i, part)| {
            let mut p = [0; 20];
            p[0] = 7;
            p[1] = 0xa1;
            p[2] = u8::from(i == 0) | if i + 1 == count { 2 } else { 0 };
            p[3] = i as u8;
            p[4] = part.len() as u8;
            p[5..5 + part.len()].copy_from_slice(part);
            p
        })
        .collect())
}
#[derive(Default)]
pub struct Decoder {
    partial: Option<Vec<u8>>,
    index: u8,
}
impl Decoder {
    pub fn feed(&mut self, p: &[u8]) -> Result<Option<String>, String> {
        if p.len() != 20 || p[0] != 7 || p[1] != 0xa1 || p[2] & !3 != 0 || !(1..=15).contains(&p[4])
        {
            return Err("无效 HID 报告".into());
        }
        let size = p[4] as usize;
        if p[5 + size..].iter().any(|v| *v != 0) {
            return Err("HID 填充异常".into());
        }
        if p[2] & 1 != 0 {
            if p[3] != 0 || self.partial.is_some() {
                return Err("HID 消息交错".into());
            }
            self.partial = Some(vec![]);
            self.index = 0;
        }
        let buf = self.partial.as_mut().ok_or("HID 缺首片")?;
        if p[3] != self.index || (p[2] & 2 == 0 && size != 15) {
            return Err("HID 分片乱序".into());
        }
        buf.extend_from_slice(&p[5..5 + size]);
        self.index += 1;
        if buf.len() > 1023 || !buf.iter().all(|c| *c == 9 || (32..=126).contains(c)) {
            return Err("HID 消息越界".into());
        }
        if p[2] & 2 != 0 {
            return Ok(Some(
                String::from_utf8(self.partial.take().unwrap()).map_err(|_| "编码无效")?,
            ));
        }
        Ok(None)
    }
}
pub fn input_slot(agent: &str, id: &str) -> Option<(String, bool)> {
    let (control, gesture, pulse) = match id {
        "ENC_CW" => ("ENC", "cw", true),
        "ENC_CCW" => ("ENC", "ccw", true),
        "ENC_PRESS" => ("ENC", "press", false),
        "JOY_UP" => ("JOY", "up", false),
        "JOY_DOWN" => ("JOY", "down", false),
        "JOY_LEFT" => ("JOY", "left", false),
        "JOY_RIGHT" => ("JOY", "right", false),
        // 触摸区由固件独占，用于三个蓝牙通道的配置，不路由为应用快捷键。
        "TOUCH" => return None,
        k if (1..=13).any(|i| k == format!("K{i:02}")) => (k, "press", false),
        _ => return None,
    };
    Some((format!("{agent}:{control}:{gesture}"), pulse))
}
pub fn report(b: &Binding) -> Option<String> {
    if b.action == "ime-voice" {
        return Some("40000000000000".into()); // HID 右 Alt / 右 Option
    }
    if b.action == "workbuddy-voice" {
        return Some("04000000000000".into());
    }
    if b.action != "shortcut" {
        return None;
    }
    let mut modifiers = 0u8;
    for m in &b.modifiers { modifiers |= modifier_bit(m)?; }
    let mut keys = Vec::new();
    for key in std::iter::once(&b.key).chain(b.extra_keys.iter()) {
        if key.is_empty() {
            if !b.extra_keys.is_empty() { return None; }
            continue;
        }
        let usage = key_usage(key)?;
        if keys.contains(&usage) || keys.len() == 6 { return None; }
        keys.push(usage);
    }
    if modifiers == 0 && keys.is_empty() { return None; }
    keys.resize(6, 0);
    Some(format!("{modifiers:02X}{}", keys.iter().map(|k| format!("{k:02X}")).collect::<String>()))
}
pub fn modifier_bit(name: &str) -> Option<u8> {
    Some(match name {
        "Ctrl"=>1, "Shift"=>2, "Alt"=>4, "Meta"=>8,
        "RightCtrl"=>16, "RightShift"=>32, "RightAlt"=>64, "RightMeta"=>128,
        _=>return None,
    })
}
pub fn key_usage(key: &str) -> Option<u8> {
    #[derive(serde::Deserialize)]
    struct Key { key: String, usage: u8 }
    static KEYS: std::sync::OnceLock<Vec<Key>> = std::sync::OnceLock::new();
    KEYS.get_or_init(|| serde_json::from_str(include_str!("../../src/keyboard-keys.json")).expect("内置按键目录无效"))
        .iter().find(|k| k.key == key).map(|k| k.usage)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn protocol_errors_hide_untrusted_text_and_distinguish_inactive_transport() {
        assert_eq!(device_error("AMACK\t1"), None);
        assert_eq!(device_error("MKERR\tunknown test"), Some("设备拒绝命令"));
        assert!(device_error("MKERR\tinactive_transport").unwrap().contains("USB"));
        assert!(device_error("MKERR\tstale_session").unwrap().contains("握手"));
    }
    #[test]
    fn keyboard_catalog_and_sided_modifiers_match_hid_reports() {
        let mut b = crate::config::default_bindings("windows")["workbuddy:ENC:press"].clone();
        b.key.clear(); b.modifiers = vec!["RightAlt".into()];
        assert_eq!(report(&b).as_deref(), Some("40000000000000"));
        for (name, bit) in [("Ctrl",1),("Shift",2),("Alt",4),("Meta",8),("RightCtrl",16),("RightShift",32),("RightAlt",64),("RightMeta",128)] {
            b.modifiers = vec![name.into()]; assert_eq!(report(&b).unwrap(), format!("{bit:02X}000000000000"));
        }
        b.modifiers.clear(); b.key="NumpadEnter".into(); b.extra_keys=vec![";".into(), "\\".into(), "'".into()];
        assert_eq!(report(&b).as_deref(), Some("00583331340000"));
        assert_eq!(key_usage("Enter"),Some(40)); assert_eq!(key_usage("NumpadEnter"),Some(88));
        let keys: Vec<serde_json::Value> = serde_json::from_str(include_str!("../../src/keyboard-keys.json")).unwrap();
        assert_eq!(keys.len(),98);
        for k in keys { assert_eq!(key_usage(k["key"].as_str().unwrap()), Some(k["usage"].as_u64().unwrap() as u8)); }
    }
    #[test]
    fn fragments_and_bad_sequences() {
        let s = "AMHELLO\t0123456789abcdef0123456789abcdef";
        let p = packets(s).unwrap();
        let mut d = Decoder::default();
        let mut got = None;
        for part in &p {
            got = d.feed(part).unwrap();
        }
        assert_eq!(got.as_deref(), Some(s));
        assert!(Decoder::default().feed(&p[1]).is_err());
        let mut bad = p[0];
        bad[2] = 4;
        assert!(Decoder::default().feed(&bad).is_err());
    }
    #[test]
    fn shortcuts_and_rotation() {
        let b = Binding {
            name: "".into(),
            action: "shortcut".into(),
            modifiers: vec!["Meta".into()],
            key: "N".into(),
            extra_keys: vec![],
            foreground_only: true,
        };
        assert_eq!(report(&b).unwrap(), "08110000000000");
        assert!(input_slot("workbuddy", "ENC_CW").unwrap().1);
        assert!(input_slot("workbuddy", "POWER").is_none());
        assert!(input_slot("workbuddy", "TOUCH").is_none());
    }
}
