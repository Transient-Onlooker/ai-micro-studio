//! AML2 设备布局。备份和编辑态保持原来的 JSON，类型码只供展示。
use super::{BTreeMap, Layer, Layout, Result, Value, LIMIT};

pub(super) type Hints = BTreeMap<String, u8>;
pub(super) fn extension(id: &str) -> bool {
    id == "deepseek" || crate::community::external(Some(id)).is_some()
}
const TARGETS: [&str; 4] = ["", "codex-desktop", "workbuddy", "claude-desktop"];
pub(super) const SYSTEM: [&str; 14] = ["play-pause", "previous", "next", "bright+", "bright-", "wheel-up", "wheel-down", "wheel-left", "wheel-right", "lock-win", "shot-win", "lock-mac", "shot-mac", "sleep"];
const MEDIA: [&str; 4] = ["off", "vol+", "vol-", "mute"];
const INVALID: &str = "紧凑布局无效或版本不兼容，请升级后重新读取。";
pub(super) fn slot(n: u8) -> String {
    match n {
        0..=12 => format!("K{:02}", n + 1),
        13..=19 => [
            "ENC_CW",
            "ENC_CCW",
            "ENC_PRESS",
            "JOY_UP",
            "JOY_RIGHT",
            "JOY_DOWN",
            "JOY_LEFT",
        ][(n - 13) as usize]
            .into(),
        20..=32 => format!("K{:02}:double", n - 19),
        _ => format!("K{:02}:hold", n - 32),
    }
}
fn unhex(s: &str) -> Result<Vec<u8>> {
    (0..s.len())
        .step_by(2)
        .map(|i| u8::from_str_radix(&s[i..i + 2], 16).map_err(|_| INVALID.into()))
        .collect()
}
// 调用前已完成 Layout 的语义校验。
pub(super) fn pack(layout: &Layout, hints: &Hints) -> Result<Vec<u8>> {
    let mut out = b"AML2".to_vec();
    out.extend([
        layout.brightness,
        layout.follow as u8 + 2 * layout.remind as u8,
        layout.layers.len() as u8,
    ]);
    for l in &layout.layers {
        let target = if extension(&l.agent) { 4 } else {
            TARGETS.iter().position(|&s| s == l.agent).ok_or(INVALID)? as u8
        };
        out.extend([
            target,
            l.enabled as u8 + 2 * l.sessions as u8,
        ]);
        out.extend(unhex(&l.color[1..])?);
        out.push(l.name.len() as u8);
        out.extend(l.name.as_bytes());
        if target == 4 {
            out.push(l.agent.len() as u8);
            out.extend(l.agent.as_bytes());
        }
        out.push(l.keys.len() as u8);
        for idx in 0..46 {
            let Some(steps) = l.keys.get(&slot(idx)) else {
                continue;
            };
            out.push(idx);
            let text = steps[0].as_str().unwrap_or("");
            if let Some(op) = MEDIA.iter().position(|&s| s == text) {
                out.push(op as u8);
            } else if let Some(n) = SYSTEM.iter().position(|&s| s == text) {
                out.push(32 + n as u8);
            } else if let Some(id) = text.strip_prefix("host:") {
                let uuid = uuid::Uuid::parse_str(id).map_err(|_| INVALID)?;
                out.push(*hints.get(&uuid.to_string()).unwrap_or(&4));
                out.extend(uuid.as_bytes());
            } else {
                out.push(15 + steps.len() as u8);
                for step in steps {
                    if let Some(ms) = step.as_u64() {
                        out.push(128);
                        out.extend((ms as u16).to_le_bytes());
                    } else {
                        let mut chord = unhex(step.as_str().ok_or(INVALID)?)?;
                        while chord.len() > 1 && chord.last() == Some(&0) {
                            chord.pop();
                        }
                        out.push((chord.len() - 1) as u8);
                        out.extend(chord);
                    }
                }
            }
        }
    }
    if out.len() > LIMIT {
        return Err("布局超过 32 KiB，请减少部分宏步骤。".into());
    }
    Ok(out)
}

struct Input<'a>(&'a [u8]);
impl<'a> Input<'a> {
    fn take(&mut self, n: usize) -> Result<&'a [u8]> {
        let (head, tail) = self.0.split_at_checked(n).ok_or(INVALID)?;
        self.0 = tail;
        Ok(head)
    }
    fn byte(&mut self) -> Result<u8> {
        Ok(self.take(1)?[0])
    }
}
pub(super) fn unpack(bytes: &[u8]) -> Result<(Layout, Hints)> {
    if bytes.len() > LIMIT {
        return Err(INVALID.into());
    }
    let mut r = Input(bytes.strip_prefix(b"AML2").ok_or(INVALID)?);
    let brightness = r.byte()?;
    let flags = r.byte()?;
    let count = r.byte()?;
    if flags > 3 || !(1..=6).contains(&count) {
        return Err(INVALID.into());
    }
    let mut hints = Hints::new();
    let mut layers = Vec::new();
    for _ in 0..count {
        let target = r.byte()?;
        let mask = r.byte()?;
        let color = format!("#{:02X}{:02X}{:02X}", r.byte()?, r.byte()?, r.byte()?);
        let n = r.byte()?;
        if mask > 3 || n > 48 {
            return Err(INVALID.into());
        }
        let name = std::str::from_utf8(r.take(n as usize)?)
            .map_err(|_| INVALID)?
            .to_owned();
        let agent = if target == 4 {
            let n = r.byte()? as usize;
            let id = std::str::from_utf8(r.take(n)?).map_err(|_| INVALID)?;
            if !extension(id) { return Err(INVALID.into()); }
            id.to_string()
        } else {
            TARGETS.get(target as usize).ok_or(INVALID)?.to_string()
        };
        let mut keys = BTreeMap::new();
        let entries = r.byte()?;
        if entries > 46 {
            return Err(INVALID.into());
        }
        for _ in 0..entries {
            let idx = r.byte()?;
            if idx >= 46 {
                return Err(INVALID.into());
            }
            let op = r.byte()?;
            let mut steps = Vec::new();
            match op {
                0..=3 => steps.push(Value::from(MEDIA[op as usize])),
                32..=45 => steps.push(Value::from(SYSTEM[op as usize - 32])),
                4..=10 => {
                    let uuid = uuid::Uuid::from_slice(r.take(16)?)
                        .map_err(|_| INVALID)?
                        .to_string();
                    steps.push(Value::from(format!("host:{uuid}")));
                    hints.insert(uuid, op);
                }
                16..=31 => {
                    for _ in 0..op - 15 {
                        let size = r.byte()?;
                        if size == 128 {
                            steps.push(Value::from(u16::from_le_bytes([r.byte()?, r.byte()?])));
                        } else {
                            if size > 6 {
                                return Err(INVALID.into());
                            }
                            let src = r.take(size as usize + 1)?;
                            if src[1..].contains(&0) {
                                return Err(INVALID.into());
                            }
                            let mut chord = [0u8; 7];
                            chord[..src.len()].copy_from_slice(src);
                            steps.push(Value::from(
                                chord.iter().map(|v| format!("{v:02X}")).collect::<String>(),
                            ));
                        }
                    }
                }
                _ => return Err(INVALID.into()),
            }
            if keys.insert(slot(idx), steps).is_some() {
                return Err(INVALID.into());
            }
        }
        layers.push(Layer {
            name,
            agent,
            enabled: mask & 1 != 0,
            sessions: mask & 2 != 0,
            color,
            keys,
        });
    }
    if !r.0.is_empty() {
        return Err(INVALID.into());
    }
    let layout = Layout {
        v: 1,
        brightness,
        follow: flags & 1 != 0,
        remind: flags & 2 != 0,
        layers,
    };
    layout.encode()?;
    Ok((layout, hints))
}
