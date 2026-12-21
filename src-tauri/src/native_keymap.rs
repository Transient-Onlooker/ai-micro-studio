//! 与网页实验室版共用 USB CDC KEYMAP 协议，不读取 Codex 的原生 HID 通道。
use serde::{Deserialize, Serialize};
use serialport::{SerialPort, SerialPortInfo, SerialPortType};
use std::{io::{Read, Write}, sync::{Mutex, atomic::{AtomicU32, Ordering}}, time::{Duration, Instant}};

pub(crate) static ACCESS: Mutex<()> = Mutex::new(());
static REQUEST: AtomicU32 = AtomicU32::new(1);

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Binding { pub mode: String, pub modifiers: u8, pub keys: Vec<u8> }
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Configuration {
    pub device_id: String,
    pub version: u8,
    pub revision: u32,
    pub storage_ready: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub agent_keys_mode: Option<String>,
    pub bindings: Vec<Binding>,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Response {
    id: u32, ok: bool, error: Option<String>, version: u8, revision: u32,
    storage_ready: bool, bindings: Vec<Binding>,
    #[serde(default)]
    agent_keys_mode: Option<String>,
}
fn validate(version: u8, bindings: &[Binding], agent_keys_mode: Option<&str>) -> Result<(), String> {
    if version == 1 { return Err("旧版七键配置仅支持升级前备份".into()); }
    validate_read(version,bindings,agent_keys_mode)
}
fn validate_read(version: u8, bindings: &[Binding], agent_keys_mode: Option<&str>) -> Result<(), String> {
    let count = match version { 1 => 7, 2 => 14, 3 | 4 => 20, _ => return Err("不支持此按键配置协议，请更新软件或设备固件".into()) };
    if bindings.len() != count { return Err("按键配置数量与版本不一致，请重新读取".into()); }
    if (version >= 3 && !matches!(agent_keys_mode, Some("task" | "custom"))) ||
        (version < 3 && agent_keys_mode.is_some()) { return Err("Agent 六键模式无效，请重新读取".into()); }
    for (index, b) in bindings.iter().enumerate() {
        if (index >= 14 && b.mode == "native") || (index < 14 && b.mode == "disabled") {
            return Err("Agent 六键必须整体切换模式，不能单独保留任务功能".into());
        }
        let valid = match b.mode.as_str() {
            "native" | "apple_fn" | "disabled" => b.modifiers == 0 && b.keys.is_empty(),
            "consumer" => version >= 4 && b.modifiers == 0 && b.keys.len() == 1 && matches!(b.keys[0], 0xe9 | 0xea | 0xe2 | 0xcd | 0xb5 | 0xb6),
            "wheel" => version >= 4 && b.modifiers == 0 && b.keys.len() == 1 && (1..=4).contains(&b.keys[0]),
            "keyboard" => (b.modifiers != 0 || !b.keys.is_empty()) && b.keys.len() <= 6 &&
                b.keys.iter().enumerate().all(|(i,k)| (4..=0x65).contains(k) && !b.keys[..i].contains(k)),
            _ => false,
        };
        if !valid { return Err("快捷键配置无效：请选择按键或修饰键，普通按键最多 6 个且不能重复".into()); }
    }
    Ok(())
}
pub(crate) fn select_port(ports: Vec<SerialPortInfo>, expected: Option<&str>) -> Result<(String, String), String> {
    let mut candidates = std::collections::BTreeMap::new();
    for p in ports {
        let SerialPortType::UsbPort(info) = p.port_type else { continue };
        if info.vid != 0x303a || info.pid != 0x8360 { continue; }
        let Some(serial) = info.serial_number.filter(|s| !s.is_empty()) else { continue };
        // macOS 为同一个 CDC 端口同时枚举 cu/tty 名称。只合并同序列号、同路径后缀
        // 的别名，优先使用 cu；不能仅按序列号合并，以免隐藏同序列号的不同设备。
        let canonical = p.port_name.strip_prefix("/dev/tty.")
            .map(|suffix| format!("/dev/cu.{suffix}"))
            .unwrap_or_else(|| p.port_name.clone());
        let name = candidates.entry((serial, canonical)).or_insert_with(|| p.port_name.clone());
        if p.port_name.starts_with("/dev/cu.") { *name = p.port_name; }
    }
    if candidates.is_empty() { return Err("请用 USB 数据线连接 AI Micro 后读取配置。蓝牙可使用已保存的配置".into()); }
    if candidates.len() != 1 { return Err("检测到多个 AI Micro，请只连接要配置的设备".into()); }
    let ((id, _), name) = candidates.into_iter().next().unwrap();
    if expected.is_some_and(|value| value != id) { return Err("连接的设备已变化，请重新读取配置".into()); }
    Ok((id, name))
}
pub(crate) fn open(expected: Option<&str>) -> Result<(String, Box<dyn SerialPort>), String> {
    let ports = serialport::available_ports().map_err(|_| "无法枚举 USB 设备")?;
    let (id, name) = select_port(ports, expected)?;
    let mut port = serialport::new(&name, 115200).timeout(Duration::from_millis(100)).open()
        .map_err(|_| "无法打开设备配置端口，请关闭网页串口连接或其他串口工具后重试")?;
    port.write_data_terminal_ready(true).map_err(|_| "无法开启 USB 配置会话")?;
    port.clear(serialport::ClearBuffer::Input).map_err(|_| "无法清理旧的串口响应")?;
    Ok((id, port))
}
fn request<T: Read + Write + ?Sized>(port: &mut T, verb: &str, mut body: serde_json::Value, device_id: &str) -> Result<Configuration, String> {
    let id = REQUEST.fetch_add(1, Ordering::Relaxed);
    body["id"] = id.into();
    let message = format!("{verb}\t{body}\n");
    port.write_all(message.as_bytes()).map_err(|_| "设备连接中断，发送失败")?;
    let until = Instant::now() + Duration::from_secs(5);
    let mut line = Vec::new();
    let mut buf = [0; 512];
    while Instant::now() < until {
        let n = match port.read(&mut buf) {
            Ok(n) => n,
            Err(e) if matches!(e.kind(), std::io::ErrorKind::TimedOut | std::io::ErrorKind::WouldBlock) => continue,
            Err(_) => return Err("设备连接中断，请重新读取配置".into()),
        };
        for byte in &buf[..n] {
            if *byte != b'\n' {
                if line.len() >= 8192 { return Err("设备响应过长，请重新连接".into()); }
                line.push(*byte); continue;
            }
            let text = String::from_utf8_lossy(&line);
            if let Some(raw) = text.trim_end().strip_prefix("CMKEYMAP\t") {
                let reply: Response = serde_json::from_str(raw).map_err(|_| "设备配置响应无效")?;
                if reply.id == id {
                    if !reply.ok { return Err(match reply.error.as_deref() {
                        Some("revision_conflict") => "设备配置已被其他程序修改，请重新读取后再编辑",
                        Some("keys_held") => "请松开按键和旋钮，让摇杆回中后再保存",
                        Some("updating") => "固件更新期间不能修改按键",
                        Some("storage_failed") => "设备保存未确认，请重新读取检查",
                        _ => "设备拒绝了按键配置，原配置保留",
                    }.into()); }
                    validate_read(reply.version, &reply.bindings, reply.agent_keys_mode.as_deref())?;
                    return Ok(Configuration { device_id: device_id.into(), version: reply.version, revision: reply.revision,
                        storage_ready: reply.storage_ready, bindings: reply.bindings, agent_keys_mode: reply.agent_keys_mode });
                }
            }
            line.clear();
        }
    }
    Err("未收到配置响应，请确认固件支持局部改键，重新连接 USB 后重试".into())
}
// 在升级已锁定的同一串口读取，避免重新枚举后备份了其他设备。
pub(crate) fn legacy_keys(port: &mut dyn SerialPort, serial: &str) -> Result<Option<serde_json::Value>,String> {
    let cfg = request(port, "KEYMAP_GET", serde_json::json!({}), serial)
        .map_err(|e| format!("读取旧键位失败，未写入固件。{e}"))?;
    legacy_content(cfg)
}

fn legacy_content(cfg: Configuration) -> Result<Option<serde_json::Value>,String> {
    if !cfg.storage_ready { return Err("旧键位存储不可用，未写入固件。".into()); }
    if cfg.agent_keys_mode.as_deref() != Some("custom") && cfg.bindings.iter().enumerate()
        .all(|(i,b)| b.mode == if i < 14 { "native" } else { "disabled" }) {
        return Ok(None);
    }
    let mut content = serde_json::json!({"version":cfg.version,"revision":cfg.revision,"bindings":cfg.bindings});
    if let Some(mode)=cfg.agent_keys_mode { content["agentKeysMode"]=serde_json::json!(mode); }
    Ok(Some(content))
}

pub fn read() -> Result<Configuration, String> {
    let _guard = ACCESS.try_lock().map_err(|_| "正在操作设备，请稍后重试")?;
    let (id, mut port) = open(None)?;
    request(port.as_mut(), "KEYMAP_GET", serde_json::json!({}), &id)
}
pub fn save(config: Configuration) -> Result<Configuration, String> {
    validate(config.version, &config.bindings, config.agent_keys_mode.as_deref())?;
    let _guard = ACCESS.try_lock().map_err(|_| "正在操作设备，请稍后重试")?;
    let (id, mut port) = open(Some(&config.device_id))?;
    save_on_port(port.as_mut(), &id, &config)
}
fn save_on_port<T: Read + Write + ?Sized>(port: &mut T, id: &str, config: &Configuration) -> Result<Configuration, String> {
    validate(config.version, &config.bindings, config.agent_keys_mode.as_deref())?;
    let next = config.revision.checked_add(1).ok_or("配置版本已满")?;
    let before = request(port, "KEYMAP_GET", serde_json::json!({}), id)?;
    if before.version != config.version { return Err("设备配置协议已变化，请重新读取后再编辑".into()); }
    if before.revision != config.revision { return Err("设备配置已变化，请重新读取后再编辑".into()); }
    if !before.storage_ready { return Err("设备存储尚未就绪，不能保存".into()); }
    let mut payload = serde_json::json!({"version":config.version,"revision":config.revision,"bindings":config.bindings});
    if let Some(mode) = &config.agent_keys_mode { payload["agentKeysMode"] = mode.clone().into(); }
    let saved = request(port, "KEYMAP_SET", payload, id)?;
    let actual = request(port, "KEYMAP_GET", serde_json::json!({}), id)?;
    if saved.version != config.version || actual.version != config.version ||
        saved.revision != next || actual.revision != next || saved.bindings != config.bindings || actual.bindings != config.bindings ||
        saved.agent_keys_mode != config.agent_keys_mode || actual.agent_keys_mode != config.agent_keys_mode ||
        !saved.storage_ready || !actual.storage_ready {
        return Err("保存后的回读不一致，请重新读取设备配置".into());
    }
    Ok(actual)
}

#[cfg(test)]
mod tests {
    use super::*;
    fn configuration(version: u8) -> Configuration {
        let mut bindings = vec![Binding { mode:"native".into(), modifiers:0, keys:vec![] };14];
        if version >= 3 { bindings.extend(vec![Binding { mode:"disabled".into(), modifiers:0, keys:vec![] };6]); }
        Configuration { device_id:"a".into(), version, revision:41, storage_ready:true,
            agent_keys_mode: (version >= 3).then(|| "task".into()), bindings }
    }
    #[test]
    fn lab_backups_keep_only_import_fields() {
        for version in 1..=4 {
            let mut cfg = configuration(version);
            if version==1 { cfg.bindings.truncate(7); }
            validate_read(version,&cfg.bindings,cfg.agent_keys_mode.as_deref()).unwrap();
            assert_eq!(legacy_content(cfg.clone()).unwrap(),None);
            cfg.bindings[3]=Binding{mode:"keyboard".into(),modifiers:0,keys:vec![42]};
            let saved=legacy_content(cfg.clone()).unwrap().unwrap();
            assert_eq!(saved["bindings"][3]["keys"][0],42);
            assert_eq!(saved.get("agentKeysMode").is_some(),version>=3);
            assert!(saved.get("deviceId").is_none());
            cfg.storage_ready=false;
            assert!(legacy_content(cfg).is_err());
        }
    }
    #[test]
    fn versions_and_six_key_modes_are_validated_together() {
        for version in [2,3,4] {
            let mut c = configuration(version);
            assert!(validate(version,&c.bindings,c.agent_keys_mode.as_deref()).is_ok());
            c.agent_keys_mode=Some("custom".into());
            assert_eq!(validate(version,&c.bindings,c.agent_keys_mode.as_deref()).is_ok(), version>=3);
            c.agent_keys_mode=None;
            assert_eq!(validate(version,&c.bindings,None).is_ok(), version==2);
        }
        let mut c=configuration(3);
        for mode in [None,Some("individual"),Some("")] { assert!(validate(3,&c.bindings,mode).is_err()); }
        c.bindings[14].mode="native".into();
        assert!(validate(3,&c.bindings,Some("custom")).is_err());
        c.bindings[14].mode="disabled".into();
        c.bindings[0].mode="disabled".into();
        assert!(validate(3,&c.bindings,Some("task")).is_err());
        assert!(validate(3,&c.bindings[..14],Some("task")).is_err());
    }
    #[test]
    fn media_and_wheel_require_v4_and_valid_usages() {
        let mut c=configuration(4);
        for (mode,values) in [("consumer",vec![0xe9,0xea,0xe2,0xcd,0xb5,0xb6]),("wheel",vec![1,2,3,4])] {
            for key in values {
                c.bindings[14]=Binding{mode:mode.into(),modifiers:0,keys:vec![key]};
                assert!(validate(4,&c.bindings,Some("custom")).is_ok());
                assert!(validate(3,&c.bindings,Some("custom")).is_err());
            }
            c.bindings[14].keys=vec![0];
            assert!(validate(4,&c.bindings,Some("custom")).is_err());
            c.bindings[14].keys.clear();
            assert!(validate(4,&c.bindings,Some("custom")).is_err());
        }
    }
    // 使用完整 GET → SET → GET 流程验证模式和键位写入及回读，模拟设备而不连接串口。
    struct DeviceFake { state: Configuration, output: std::collections::VecDeque<u8>, sets: usize, mismatch: Option<&'static str> }
    impl Write for DeviceFake {
        fn write(&mut self, bytes:&[u8])->std::io::Result<usize>{
            let text=String::from_utf8_lossy(bytes);
            let (verb,raw)=text.split_once('\t').unwrap();
            let body:serde_json::Value=serde_json::from_str(raw.trim()).unwrap();
            if verb=="KEYMAP_SET" {
                self.sets+=1;
                assert_eq!(body["revision"],self.state.revision);
                self.state.bindings=serde_json::from_value(body["bindings"].clone()).unwrap();
                self.state.agent_keys_mode=body["agentKeysMode"].as_str().map(str::to_owned);
                self.state.revision+=1;
                if self.state.version==2 { assert!(body.get("agentKeysMode").is_none()); }
            }
            let mut reply=serde_json::to_value(&self.state).unwrap();
            if verb=="KEYMAP_GET" && self.sets>0 {
                match self.mismatch {
                    Some("mode") => reply["agentKeysMode"]="task".into(),
                    Some("binding") => reply["bindings"][14]=serde_json::json!({"mode":"disabled","modifiers":0,"keys":[]}),
                    Some("revision") => reply["revision"]=99.into(),
                    Some("storage") => reply["storageReady"]=false.into(),
                    Some("version") => reply["version"]=3.into(),
                    _=>{}
                }
            }
            reply["id"]=body["id"].clone();reply["ok"]=true.into();
            self.output.extend(format!("CMKEYMAP\t{reply}\n").bytes());Ok(bytes.len())
        }
        fn flush(&mut self)->std::io::Result<()>{Ok(())}
    }
    impl Read for DeviceFake {
        fn read(&mut self,buf:&mut[u8])->std::io::Result<usize>{
            let n=buf.len().min(23).min(self.output.len());
            for byte in &mut buf[..n]{*byte=self.output.pop_front().unwrap();}
            if n==0{return Err(std::io::ErrorKind::BrokenPipe.into());}Ok(n)
        }
    }
    #[test]
    fn saves_modes_and_all_bindings_and_preserves_custom_on_task_return() {
        for version in [2,3,4] {
            let mut c=configuration(version);
            let mut fake=DeviceFake{state:c.clone(),output:Default::default(),sets:0,mismatch:None};
            c.bindings[0]=Binding{mode:"keyboard".into(),modifiers:1,keys:vec![6]};
            if version>=3 {
                c.agent_keys_mode=Some("custom".into());
                for i in 14..20 { c.bindings[i]=Binding{mode:"keyboard".into(),modifiers:1,keys:vec![i as u8]}; }
            }
            let mut saved=save_on_port(&mut fake,"a",&c).unwrap();
            assert_eq!(saved.bindings,c.bindings);assert_eq!(saved.agent_keys_mode,c.agent_keys_mode);
            if version>=3 {
                saved.agent_keys_mode=Some("task".into());
                let actual=save_on_port(&mut fake,"a",&saved).unwrap();
                assert_eq!(actual.bindings,c.bindings);assert_eq!(actual.agent_keys_mode.as_deref(),Some("task"));
            }
        }
    }
    #[test]
    fn refuses_conflicts_and_any_readback_mismatch() {
        for mismatch in ["mode","binding","revision","storage","version"] {
            let mut c=configuration(4);
            let mut fake=DeviceFake{state:c.clone(),output:Default::default(),sets:0,mismatch:Some(mismatch)};
            c.agent_keys_mode=Some("custom".into());
            c.bindings[14]=Binding{mode:"keyboard".into(),modifiers:1,keys:vec![6]};
            assert!(save_on_port(&mut fake,"a",&c).unwrap_err().contains("回读不一致"));
        }
        for failure in ["revision","version","storage"] {
            let c=configuration(4);
            let mut fake=DeviceFake{state:c.clone(),output:Default::default(),sets:0,mismatch:None};
            match failure { "revision"=>fake.state.revision+=1,"version"=>fake.state.version=3,_=>fake.state.storage_ready=false }
            assert!(save_on_port(&mut fake,"a",&c).is_err());assert_eq!(fake.sets,0);
        }
    }
    fn usb(name: &str, serial: &str) -> SerialPortInfo {
        SerialPortInfo { port_name: name.into(), port_type: SerialPortType::UsbPort(serialport::UsbPortInfo {
            vid: 0x303a, pid: 0x8360, serial_number: Some(serial.into()), manufacturer: None, product: None,
        }) }
    }
    #[test]
    fn macos_aliases_select_callout_in_either_order() {
        let ports = vec![usb("/dev/tty.usbmodem101", "a"), usb("/dev/cu.usbmodem101", "a")];
        for ports in [ports.clone(), ports.into_iter().rev().collect()] {
            assert_eq!(select_port(ports, Some("a")).unwrap(), ("a".into(), "/dev/cu.usbmodem101".into()));
        }
    }
    #[test]
    fn distinct_devices_remain_ambiguous_even_with_same_serial() {
        for second_serial in ["a", "b"] {
            let ports = vec![usb("/dev/cu.usbmodem101", "a"), usb("/dev/tty.usbmodem101", "a"),
                usb("/dev/cu.usbmodem201", second_serial), usb("/dev/tty.usbmodem201", second_serial)];
            assert!(select_port(ports, Some("a")).unwrap_err().contains("多个 AI Micro"));
        }
        assert!(select_port(vec![usb("COM3", "a"), usb("COM4", "a")], None).unwrap_err().contains("多个 AI Micro"));
        assert!(select_port(vec![usb("/dev/cu.usbmodem101", "a"), usb("/dev/tty.usbmodem101", "b")], None).is_err());
    }
    #[test]
    fn single_ports_and_device_identity_checks_are_preserved() {
        for name in ["/dev/cu.usbmodem101", "/dev/tty.usbmodem101", "COM3", "/dev/ttyACM0"] {
            assert_eq!(select_port(vec![usb(name, "a")], None).unwrap(), ("a".into(), name.into()));
            assert!(select_port(vec![usb(name, "a")], Some("b")).unwrap_err().contains("设备已变化"));
        }
        let port = usb("COM3", "a");
        assert_eq!(select_port(vec![port.clone(), port], None).unwrap(), ("a".into(), "COM3".into()));
    }
    #[test]
    fn unrelated_and_unidentified_ports_are_ignored() {
        let mut wrong_pid = usb("COM4", "b");
        if let SerialPortType::UsbPort(info) = &mut wrong_pid.port_type { info.pid = 0x1001; }
        let mut wrong_vid = usb("COM5", "c");
        if let SerialPortType::UsbPort(info) = &mut wrong_vid.port_type { info.vid = 0x1234; }
        let mut no_serial = usb("COM6", "d");
        if let SerialPortType::UsbPort(info) = &mut no_serial.port_type { info.serial_number = None; }
        let ignored = vec![wrong_pid, wrong_vid, no_serial, usb("COM7", ""),
            SerialPortInfo { port_name: "COM8".into(), port_type: SerialPortType::Unknown }];
        assert!(select_port(ignored.clone(), None).unwrap_err().contains("USB 数据线"));
        let mut ports = ignored;
        ports.push(usb("COM3", "a"));
        assert_eq!(select_port(ports, None).unwrap(), ("a".into(), "COM3".into()));
    }
    struct Fake { output: std::collections::VecDeque<u8>, error: Option<&'static str>, malformed: bool }
    impl Write for Fake {
        fn write(&mut self, bytes: &[u8]) -> std::io::Result<usize> {
            let text = String::from_utf8_lossy(bytes);
            let body: serde_json::Value = serde_json::from_str(text.split_once('\t').unwrap().1.trim()).unwrap();
            let mut response = serde_json::json!({"id":body["id"],"ok":self.error.is_none(),"error":self.error,"version":2,"revision":42,"storageReady":true,
                "bindings":vec![serde_json::json!({"mode":"native","modifiers":0,"keys":[]});14]});
            // 异步诊断和其他请求的响应不得被当作本次成功。
            self.output.extend(b"diagnostic\r\n".iter().copied());
            let mut stale=response.clone();stale["id"]=serde_json::json!(0);
            self.output.extend(format!("CMKEYMAP\t{stale}\n").bytes());
            if self.malformed { response["bindings"]=serde_json::json!([]); }
            self.output.extend(format!("CMKEYMAP\t{response}\r\n").bytes());
            Ok(bytes.len())
        }
        fn flush(&mut self)->std::io::Result<()>{Ok(())}
    }
    impl Read for Fake {
        fn read(&mut self, buf:&mut [u8])->std::io::Result<usize>{
            let n=buf.len().min(17).min(self.output.len());
            for byte in &mut buf[..n] { *byte=self.output.pop_front().unwrap(); }
            if n==0 {return Err(std::io::ErrorKind::BrokenPipe.into());} Ok(n)
        }
    }
    #[test]
    fn fragmented_response_ignores_logs_and_unmatched_ids() {
        let mut fake=Fake{output:Default::default(),error:None,malformed:false};
        let read=request(&mut fake,"KEYMAP_GET",serde_json::json!({}),"device-a").unwrap();
        assert_eq!(read.revision,42);assert_eq!(read.device_id,"device-a");assert_eq!(read.bindings.len(),14);
    }
    #[test]
    fn device_conflict_and_invalid_response_are_not_success() {
        let mut fake=Fake{output:Default::default(),error:Some("revision_conflict"),malformed:false};
        assert!(request(&mut fake,"KEYMAP_SET",serde_json::json!({}),"a").unwrap_err().contains("其他程序"));
        let mut fake=Fake{output:Default::default(),error:None,malformed:true};
        assert!(request(&mut fake,"KEYMAP_GET",serde_json::json!({}),"a").is_err());
    }
    #[test]
    fn rejects_incomplete_or_unsafe_bindings() {
        let mut bindings = vec![Binding { mode:"native".into(), modifiers:0, keys:vec![] };14];
        assert!(validate(2,&bindings,None).is_ok());
        assert!(validate(1,&bindings[..7],None).is_err());
        bindings[11] = Binding { mode:"keyboard".into(),modifiers:4,keys:vec![] };
        assert!(validate(2,&bindings,None).is_ok());
        bindings[11].modifiers=0;
        assert!(validate(2,&bindings,None).is_err());
        bindings[11].keys=vec![4,4];
        assert!(validate(2,&bindings,None).is_err());
        bindings[11].keys=vec![0x66];
        assert!(validate(2,&bindings,None).is_err());
        bindings[11].keys=vec![4];
        bindings[11].mode="native".into();
        assert!(validate(2,&bindings,None).is_err());
    }
}
