//! 固件更新专用 CDC 通道。与局部改键共用互斥锁，不占用原生 HID。
use serde_json::Value;
use serialport::SerialPort;
use std::{
    io::{Read, Write},
    time::{Duration, Instant},
};

pub struct Connection {
    pub serial: String,
    port: Box<dyn SerialPort>,
    pending: Vec<u8>,
}
impl Connection {
    pub fn open(expected: Option<&str>) -> Result<Self, String> {
        let (serial, port) = crate::native_keymap::open(expected)?;
        Ok(Self {
            serial,
            port,
            pending: Vec::new(),
        })
    }
    pub fn send(&mut self, line: &str) -> Result<(), String> {
        self.port
            .write_all(format!("{line}\n").as_bytes())
            .map_err(|_| "USB 连接中断".into())
    }
    pub fn receive(&mut self, prefixes: &[&str], timeout: u64) -> Result<Value, String> {
        self.receive_typed(prefixes, timeout)
    }
    fn receive_typed<T: serde::de::DeserializeOwned>(&mut self, prefixes: &[&str], timeout: u64) -> Result<T, String> {
        let until = Instant::now() + Duration::from_secs(timeout);
        let mut buf = [0; 1024];
        while Instant::now() < until {
            while let Some(end) = self.pending.iter().position(|v| *v == b'\n') {
                let line: Vec<_> = self.pending.drain(..=end).collect();
                let line = String::from_utf8_lossy(&line);
                if let Some(prefix) = prefixes.iter().find(|p| line.starts_with(**p)) {
                    return serde_json::from_str(line[prefix.len()..].trim())
                        .map_err(|_| "设备响应格式不完整".into());
                }
                if let Some(raw) = line.strip_prefix("CMUPDATE_ERROR\t") {
                    let v: Value = serde_json::from_str(raw.trim()).unwrap_or_default();
                    return Err(v["message"].as_str().unwrap_or("设备拒绝更新").to_owned());
                }
            }
            if self.pending.len() > 32768 {
                return Err("设备响应过长".into());
            }
            match self.port.read(&mut buf) {
                Ok(0) => std::thread::sleep(Duration::from_millis(10)),
                Ok(n) => self.pending.extend_from_slice(&buf[..n]),
                Err(e)
                    if matches!(
                        e.kind(),
                        std::io::ErrorKind::TimedOut | std::io::ErrorKind::WouldBlock
                    ) =>
                {
                    ()
                }
                Err(_) => return Err("USB 连接中断，请重新连接设备".into()),
            }
        }
        Err("等待设备响应超时，请关闭网页串口连接后重试".into())
    }
    pub fn query(&mut self, command: &str, prefixes: &[&str]) -> Result<Value, String> {
        self.query_typed(command, prefixes)
    }
    pub fn query_typed<T: serde::de::DeserializeOwned>(&mut self, command: &str, prefixes: &[&str]) -> Result<T, String> {
        self.pending.clear();
        self.port
            .clear(serialport::ClearBuffer::Input)
            .map_err(|_| "无法清理串口响应")?;
        self.send(command)?;
        self.receive_typed(prefixes, 5)
    }
    pub fn inspect(&mut self) -> Result<(Value, String), String> {
        let info = self.query("UPDATE_INFO", &["CMUPDATE_INFO\t"])?;
        let state = self.query("STATUS", &["CMSTATE\t", "CMSTATE "])?;
        if state["base_mac_valid"] == false {
            return Err("设备身份无效".into());
        }
        let mac = normalize_mac(state["base_mac"].as_str().unwrap_or_default())?;
        Ok((info, mac))
    }
    pub fn write_image(
        &mut self,
        release: &crate::firmware_update::Release,
        hardware: &str,
        bytes: &[u8],
        mut progress: impl FnMut(u64),
    ) -> Result<(), String> {
        let metadata = serde_json::json!({"version":release.firmware_version,"size":bytes.len(),"sha256":release.image.sha256,
            "signature":release.image.signature,"keyId":release.image.key_id,"hardwareRevision":hardware});
        self.pending.clear();
        self.send(&format!("UPDATE_BEGIN\t{metadata}"))?;
        self.receive(&["CMUPDATE_READY\t"], 20)?;
        for (seq, chunk) in bytes.chunks(1024).enumerate() {
            self.port
                .write_all(&frame(seq as u32, chunk))
                .map_err(|_| "固件传输中断；请等待 30 秒后重新连接")?;
            let ack = self.receive(&["CMUPDATE_ACK\t"], 10)?;
            let received = (seq * 1024 + chunk.len()) as u64;
            validate_ack(&ack, seq as u64, received, bytes.len() as u64)?;
            progress(received);
        }
        self.send("UPDATE_END")?;
        let done = self.receive(&["CMUPDATE_COMPLETE\t"], 20)?;
        if done["version"] != release.firmware_version {
            return Err("设备写入回执版本不一致，请重连检查".into());
        }
        Ok(())
    }
}
pub fn normalize_mac(raw: &str) -> Result<String, String> {
    let s = raw.replace([':', '-'], "").to_uppercase();
    if s.len() != 12
        || !s.bytes().all(|b| b.is_ascii_hexdigit())
        || s == "000000000000"
        || s == "FFFFFFFFFFFF"
        || u8::from_str_radix(&s[..2], 16).unwrap_or(1) & 1 != 0
    {
        return Err("设备没有返回有效的芯片身份".into());
    }
    Ok((0..6)
        .map(|i| &s[i * 2..i * 2 + 2])
        .collect::<Vec<_>>()
        .join(":"))
}
fn frame(sequence: u32, bytes: &[u8]) -> Vec<u8> {
    let mut result = b"CMUF".to_vec();
    result.extend(sequence.to_le_bytes());
    result.extend((bytes.len() as u16).to_le_bytes());
    result.extend(crc32fast::hash(bytes).to_le_bytes());
    result.extend(bytes);
    result
}
fn validate_ack(ack: &Value, sequence: u64, received: u64, total: u64) -> Result<(), String> {
    if ack["seq"].as_u64() != Some(sequence)
        || ack["received"].as_u64() != Some(received)
        || ack["total"].as_u64() != Some(total)
    {
        return Err("固件分块确认不匹配，已停止；请等待 30 秒后重新连接".into());
    }
    Ok(())
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn frames_and_ack_guard() {
        let f = frame(7, b"123456789");
        assert_eq!(&f[..10], &[67, 77, 85, 70, 7, 0, 0, 0, 9, 0]);
        assert_eq!(&f[10..14], &0xcbf43926u32.to_le_bytes());
        assert!(validate_ack(
            &serde_json::json!({"seq":7,"received":9,"total":9}),
            7,
            9,
            9
        )
        .is_ok());
        for bad in [
            serde_json::json!({"seq":6,"received":9,"total":9}),
            serde_json::json!({"seq":7,"received":8,"total":9}),
            serde_json::json!({"seq":7,"received":9,"total":10}),
        ] {
            assert!(validate_ack(&bad, 7, 9, 9).is_err());
        }
    }
    #[test]
    fn identity_rejects_missing_multicast_or_zero() {
        for s in [
            "",
            "FFFFFFFFFFFF",
            "000000000000",
            "010000000001",
            "02000000000X",
        ] {
            assert!(normalize_mac(s).is_err());
        }
        assert_eq!(normalize_mac("02000000000a").unwrap(), "02:00:00:00:00:0A");
    }
}
