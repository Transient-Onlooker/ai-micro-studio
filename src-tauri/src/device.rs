use crate::{
    config::Config,
    platform,
    protocol,
    runtime::{KeyboardHold, Router, VoiceHold},
    State,
};
use hidapi::{BusType, HidApi};
#[cfg(not(target_os = "windows"))]
use {hidapi::HidDevice, crate::protocol::Decoder};
#[cfg(target_os = "windows")]
#[path = "hid_inbox.rs"]
mod hid_inbox;
use crate::layers::{self,Port};
use serde::Serialize;
use serde_json::Value;
use std::{
    collections::VecDeque,
    sync::atomic::{AtomicBool, AtomicU64, Ordering},
    time::{Duration, Instant},
};
use tauri::Manager;

// 仅用于诊断物理连接是否被重建，不是设备会话令牌。
static CONNECTION_GENERATION: AtomicU64 = AtomicU64::new(0);

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Status {
    pub platform: String,
    pub accessibility_granted: Option<bool>,
    pub accessibility_permissions: Option<crate::accessibility::Permissions>,
    pub device_connected: bool,
    pub battery: Option<u8>,
    pub device_brightness: Option<u8>,
    pub cue_preview_ready: bool,
    pub extended_cues: bool,
    pub control_ready: bool,
    pub reason: String,
    pub connection_issue: Option<String>,
    pub connection_details: Option<String>,
    pub transport: Option<String>,
    pub firmware: Option<String>,
    pub native_available: bool,
    pub last_action: Option<String>,
    pub notification_ready: bool,
    pub completion_count: u64,
}
impl Default for Status {
    fn default() -> Self {
        Self {
            platform: std::env::consts::OS.into(),
            accessibility_granted: None,
            accessibility_permissions: None,
            device_connected: false,
            battery: None,
            device_brightness: None,
            cue_preview_ready: false,
            extended_cues: false,
            control_ready: false,
            reason: "未启用 Agent".into(),
            connection_issue: None,
            connection_details: None,
            transport: None,
            firmware: None,
            native_available: false,
            last_action: None,
            notification_ready: false,
            completion_count: 0,
        }
    }
}
impl Status {
    /// Agent 切换只撤销控制就绪标志；设备仍连接在同一个 HID 句柄上。
    fn suspend_agent(&mut self) {
        self.control_ready = false;
        self.notification_ready = false;
        self.extended_cues = false;
        self.last_action = None;
        self.completion_count = 0;
        self.reason = "设备已连接，正在切换 Agent 配置".into();
    }
}
struct Event {
    value: Value,
    received: Instant,
}
struct Link {
    #[cfg(target_os = "windows")]
    inbox: hid_inbox::Inbox,
    #[cfg(not(target_os = "windows"))]
    device: HidDevice,
    #[cfg(target_os = "windows")]
    writer: crate::windows_hid::Writer,
    bluetooth: bool,
    token: String,
    sequence: u32,
    input_sequence: u64,
    web_requested: Option<Instant>,
    received: Instant,
    #[cfg(not(target_os = "windows"))]
    decoder: Decoder,
    events: VecDeque<Event>,
}
impl Link {
    fn write(&self, line: &str) -> Result<(), String> {
        #[cfg(target_os = "windows")]
        let deadline = Instant::now() + Duration::from_millis(600);
        for packet in protocol::packets(line)? {
            #[cfg(target_os = "windows")]
            {
                let remaining = deadline.checked_duration_since(Instant::now()).ok_or("HID 消息写入超时")?;
                self.writer.write(&packet, remaining)?;
            }
            #[cfg(not(target_os = "windows"))]
            if self.bluetooth {
                self.device
                    .send_output_report(&packet)
                    .map_err(|e| e.to_string())?;
            } else if self.device.write(&packet).map_err(|e| e.to_string())? != 20 {
                return Err("HID 短写".into());
            }
        }
        Ok(())
    }
    #[cfg(target_os = "windows")]
    fn read(&mut self) -> Result<Option<String>, String> {
        Ok(self.inbox.read()?.map(|(at, line)| {
            self.received = at;
            line
        }))
    }
    #[cfg(not(target_os = "windows"))]
    fn read(&mut self) -> Result<Option<String>, String> {
        let mut packet = [0; 64];
        let size = self
            .device
            .read_timeout(&mut packet, 10)
            .map_err(|e| e.to_string())?;
        if size == 0 {
            return Ok(None);
        }
        // macOS 可能为同一物理 HID 设备投递多个 Report ID。
        if packet[0] != 7 { return Ok(None); }
        if size >= 3 && packet[2] & 1 != 0 { self.received = Instant::now(); }
        self.decoder.feed(&packet[..size])
    }
    fn receive_event(&mut self, line: &str) -> Result<(), String> {
        if line == "AMYIELD\tweb" {
            self.web_requested = Some(self.received);
            return Ok(());
        }
        if let Some(v) = crate::input_events::accept(&self.token, &mut self.input_sequence, line)? {
            if self.events.len() >= 32 { return Err("设备输入队列已满".into()); }
            self.events.push_back(Event { value: v, received: self.received });
        }
        Ok(())
    }
    fn request(&mut self, verb: &str, payload: Option<&str>) -> Result<String, String> {
        let (line, expected) = if let Some(payload) = payload {
            self.sequence = self.sequence.checked_add(1).ok_or("设备序号溢出")?;
            let tail = if payload.is_empty() {
                String::new()
            } else {
                format!("\t{payload}")
            };
            (
                format!("{verb}\t{}\t{}{tail}", self.token, self.sequence),
                if verb=="AMREAD" {format!("AMDATA\t{}\t",self.sequence)} else {format!("AMACK\t{}",self.sequence)},
            )
        } else {
            (verb.to_owned(), format!("{verb}\t"))
        };
        self.write(&line)?;
        let deadline = Instant::now() + Duration::from_millis(800);
        while Instant::now() < deadline {
            if let Some(line) = self.read()? {
                if line == expected || ((payload.is_none() || verb=="AMREAD") && line.starts_with(&expected)) {
                    return Ok(line);
                }
                if let Some(reason) = protocol::device_error(&line) {
                    return Err(reason.into());
                }
                self.receive_event(&line)?;
            }
        }
        Err("设备应答超时".into())
    }
    #[cfg(test)]
    fn release(&mut self) {
        let _ = self.request("AMREPORT", Some("00000000000000"));
    }
}
impl Port for Link {
    fn layer_epoch(&mut self) -> Result<u32,String> {
        layers::parse_layer_epoch(&self.request("AMCHK", None)?)
    }
    fn ble_status(&mut self)->Result<String,String>{
        if !self.bluetooth { return Err("连接方式已变化，请重新读取设置".into()); }
        self.request("AMSTATUS", None)
    }
    fn status(&mut self)->Result<layers::Device,String>{
        layers::Device::parse(&self.request("AMSTATUS",None)?)
    }
    fn read_part(&mut self,offset:usize)->Result<Vec<u8>,String>{
        let line=self.request("AMREAD",Some(&offset.to_string()))?;
        layers::decode_chunk(&line,self.sequence,offset)
    }
    fn send(&mut self,verb:&str,payload:&str)->Result<(),String>{
        self.request(verb,Some(payload)).map(|_|())
    }
}

fn config(app: &tauri::AppHandle) -> Result<Config,String> {
    let mut config=app.state::<State>().store.lock().map_err(|_|"配置服务不可用")?.config.clone();
    config.active_agent_id=app.state::<layers::Service>().current();
    Ok(config)
}
fn publish(app: &tauri::AppHandle, mut s: Status) {
    sanitize_status(&mut s);
    crate::accessibility::update(&mut s);
    crate::keyboard_simulator::observe(app, s.last_action.as_deref());
    // 只记录连接诊断，不包含按键内容、聊天、模型配置或凭据。
    // 诊断写入失败不影响控制通道；时间与 PID 用于识别退出后的旧快照。
    if let Ok(dir) = app.path().app_config_dir() {
        let current = config(app).ok();
        let snapshot = serde_json::json!({
            "pid": std::process::id(),
            "updatedAtMs": std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap_or_default().as_millis(),
            "activeAgentId": current.as_ref().and_then(|c|c.active_agent_id.as_deref()),
            "configRevision": current.as_ref().map(|c|c.revision),
            "connectionGeneration": CONNECTION_GENERATION.load(Ordering::Relaxed),
            "status": &s
        });
        let _ = (|| -> std::io::Result<()> {
            use std::io::Write;
            std::fs::create_dir_all(&dir)?;
            let mut file = tempfile::NamedTempFile::new_in(&dir)?;
            file.write_all(serde_json::to_string_pretty(&snapshot)?.as_bytes())?;
            file.persist(dir.join("runtime-status.json"))
                .map_err(|e| e.error)?;
            Ok(())
        })();
    }
    if let Ok(mut status) = app.state::<State>().status.lock() {
        *status = s;
    }
}
fn foreground(app: &tauri::AppHandle) -> Option<String> {
    #[cfg(target_os = "macos")]
    {
        let (tx, rx) = std::sync::mpsc::sync_channel(1);
        app.run_on_main_thread(move || {
            let _ = tx.send(platform::foreground());
        })
        .ok()?;
        return rx.recv_timeout(Duration::from_millis(100)).ok().flatten();
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = app;
        platform::foreground()
    }
}
// User copy is an allowlist: never interpolate a driver/OS error into it.
fn connection_message(error: &str, os: &str) -> (&'static str, &'static str) {
    let lower = error.to_ascii_lowercase();
    let hid = ["hid_open_path", "hidapi", "iohid", "iokit/", "蓝牙 hid", "usb hid"].iter().any(|v| lower.contains(v));
    if os == "macos" && hid && ["e00002e2", "not permitted", "e00002c1", "privilege violation"].iter().any(|v| lower.contains(v)) {
        ("hid-access-blocked", "连接键盘需要开启“输入监控”")
    } else if error == "检测到多台 AI Micro，请只连接需要使用的一台" {
        ("connection-failed", "发现多台键盘，请只保留要连接的那一台。")
    } else if error == "设备身份或协议不匹配" || error == "固件缺少输入能力" || error == "设备缺少能力列表" {
        ("connection-failed", "键盘固件与当前应用不兼容，请检查固件版本。")
    } else if lower.contains("e00002d8") || lower.contains("not ready") {
        ("device-not-ready", "设备暂未准备好，正在自动重连。请保持设备开机，稍后再试。")
    } else if ["disconnected", "device removed", "no such device", "not connected"].iter().any(|v| lower.contains(v)) {
        ("device-disconnected", "设备连接已断开，正在自动重连。请检查设备电源和连接状态。")
    } else if lower.contains("timeout") || lower.contains("timed out") || error.contains("超时") {
        ("device-timeout", "设备暂未响应，正在自动重连。若持续未恢复，请重新连接设备。")
    } else {
        ("connection-failed", "设备连接暂时异常，正在自动重连。若持续未恢复，请重新连接设备。")
    }
}
fn connection_failure(error: &str, os: &str) -> Status {
    let (issue, message) = connection_message(error, os);
    Status {
        reason: message.into(),
        connection_issue: Some(issue.into()),
        // Retain exact evidence in runtime diagnostics, never in normal UI copy.
        connection_details: Some(error.into()),
        ..Status::default()
    }
}
// Device commands can also publish driver errors through last_action. Apply the
// same boundary to those status fields, including direct state writes.
pub fn sanitize_status(status: &mut Status) {
    fn driver_error(value: &str) -> bool {
        let lower = value.to_ascii_lowercase();
        ["hidapi", "iohid", "iokit/", "hid_open_path", "0xe000"].iter().any(|v| lower.contains(v))
    }
    if driver_error(&status.reason) {
        let raw = status.reason.clone();
        let (issue, message) = connection_message(&raw, &status.platform);
        status.reason = message.into();
        status.connection_issue = Some(issue.into());
        status.connection_details = Some(raw);
    }
    if status.last_action.as_deref().is_some_and(driver_error) {
        let raw = status.last_action.take().unwrap();
        status.last_action = Some("设备暂未完成操作，请检查连接后重试。".into());
        status.connection_details = Some(raw);
    }
}
fn device_open_error(raw: &str, os: &str, bluetooth: bool) -> String {
    if os != "macos" { return raw.into(); }
    let transport = if bluetooth { "蓝牙 HID" } else { "USB HID" };
    let lower = raw.to_ascii_lowercase();
    if lower.contains("e00002e2") || lower.contains("not permitted") {
        format!("{transport} 访问被系统拒绝，请检查 AI Micro Studio 的输入监控权限。若更新或重签名后才出现，请移除旧授权，重新添加应用程序中的 AI Micro Studio 并重启应用。原始错误：{raw}")
    } else if lower.contains("e00002c1") || lower.contains("privilege violation") {
        format!("{transport} 打开被系统拒绝；本版本已启用非独占访问，请保留此错误并核对实际运行版本及输入监控权限。原始错误：{raw}")
    } else {
        format!("{transport} 打开失败：{raw}")
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum SessionMode { Idle, Generic, AgentSessions, Codex }
#[derive(Default)]
struct SessionLighting { frame: Option<String>, selected: Option<usize> }
// 与插件本地心跳分开；预留两秒给蓝牙传输和调度抖动。
const DEVICE_REFRESH: Duration = Duration::from_secs(1);
impl SessionLighting {
    // 仅在已协商的会话模式下调用。状态回读只纠正幂等的灯帧，不重放输入或提示音。
    fn reconcile(&mut self, status: &Value) -> Result<(), String> {
        if status["online"] != true || status["mode"] != "generic" || status["keyMode"] != "sessions" {
            return Err("设备会话或按键模式已变化，正在重新连接".into());
        }
        let frame = status["states"].as_str()
            .filter(|s| s.len() == 6 && s.bytes().all(|c| (b'0'..=b'6').contains(&c)))
            .ok_or("设备返回的六键状态无效")?;
        let selected = status["selectedSlot"].as_u64().filter(|n| *n <= 6)
            .ok_or("设备返回的选中位置无效")? as usize;
        if self.frame.as_deref() != Some(frame) {
            self.frame = None;
        }
        if self.selected != Some(selected) {
            self.selected = None;
        }
        Ok(())
    }

    fn sync(&mut self, frame: &str, selected: usize, due: bool, selected_supported: bool,
            mut send: impl FnMut(&str, &str) -> Result<(), String>) -> Result<bool, String> {
        let mut sent = false;
        if self.frame.as_deref() != Some(frame) {
            send("AMFRAME", frame)?;
            self.frame = Some(frame.into());
            sent = true;
        }
        if selected_supported && self.selected != Some(selected) {
            send("AMSELECT", &selected.to_string())?;
            self.selected = Some(selected);
            sent = true;
        }
        // 成功的状态或选中命令已经续租，避免同一轮再发心跳。
        if due && !sent {
            send("AMHEARTBEAT", "")?;
            sent = true;
        }
        Ok(sent)
    }
}
impl SessionMode {
    fn for_agent(agent: Option<&str>) -> Self {
        match agent {
            None => Self::Idle,
            Some("codex-desktop") => Self::Codex,
            Some(_) => Self::Generic,
        }
    }
    #[cfg(test)]
    fn initial_command(self, mode_switch: bool) -> (&'static str, &'static str) {
        match self {
            Self::Codex => ("AMHEARTBEAT", ""),
            Self::Idle if mode_switch => ("AMHEARTBEAT", ""),
            Self::Idle => ("AMFRAME", "000000"),
            Self::Generic => ("AMFRAME", "111111"),
            Self::AgentSessions => ("AMFRAME", "000000"),
        }
    }
    #[cfg(test)]
    fn initialize(self, mode_switch: bool, instant_lights: bool,
        mut send: impl FnMut(&str, &str) -> Result<(), String>) -> Result<(), String> {
        if self == Self::Codex && !mode_switch {
            return Err("Codex 原生模式需要融合版固件，请更新设备固件".into());
        }
        if mode_switch {
            send("AMMODE", match self { Self::Idle => "paused", Self::Generic | Self::AgentSessions => "generic", Self::Codex => "codex" })?;
        }
        // 无 Agent 时仍保持设备会话；融合固件暂停输入，旧固件使用全离线灯帧。
        if matches!(self, Self::Generic | Self::AgentSessions) || (self == Self::Idle && !mode_switch) {
            let (verb, payload) = self.initial_command(mode_switch);
            send(verb, payload)?;
            if instant_lights { send("AMKEYMODE", if self == Self::Generic { "shortcuts" } else { "sessions" })?; }
        }
        Ok(())
    }
    #[cfg(test)]
    fn suspend(self, mode_switch: bool,
        mut send: impl FnMut(&str, &str) -> Result<(), String>) -> Result<(), String> {
        if mode_switch {
            // 固件暂停模式负责释放旧输入、清空队列及旧 Agent 灯态，保留设备会话。
            send("AMMODE", "paused")
        } else {
            send("AMREPORT", "00000000000000")?;
            send("AMFRAME", "000000")
        }
    }
}

fn session(app: &tauri::AppHandle, stop: &AtomicBool) -> Result<(), String> {
    let api = HidApi::new().map_err(|e| e.to_string())?;
    let native = api.device_list().any(|d| {
        d.vendor_id() == 0x303a
            && d.product_id() == 0x8360
            && d.usage_page() == 0xff00
            && d.usage() == 1
    });
    // 原生 Report 6 由 Codex 独占；这里只连接通用 Report 7，不抢读原生通道。
    let matches: Vec<_> = api
        .device_list()
        .filter(|d| {
            d.vendor_id() == 0x303a
                && d.product_id() == 0x8360
                && d.usage_page() == 0xff31
                && d.usage() == 1
                && matches!(d.bus_type(), BusType::Usb | BusType::Bluetooth)
        })
        .collect();
    let usb: Vec<_> = matches
        .iter()
        .copied()
        .filter(|d| matches!(d.bus_type(), BusType::Usb))
        .collect();
    let candidates = if usb.is_empty() { matches } else { usb };
    if candidates.len() > 1 {
        return Err("检测到多台 AI Micro，请只连接需要使用的一台".into());
    }
    let Some(info) = candidates.first() else {
        publish(
            app,
            Status {
                reason: if native {
                    "发现 Codex 原生设备；本应用的自定义键位需要通用 Agent 固件"
                } else {
                    "未发现通用 Agent HID 设备"
                }
                .into(),
                native_available: native,
                ..Status::default()
            },
        );
        return Ok(());
    };
    let bluetooth = matches!(info.bus_type(), BusType::Bluetooth);
    let mut link = Link {
        #[cfg(target_os = "windows")]
        inbox: hid_inbox::Inbox::open(info.open_device(&api).map_err(|e| device_open_error(&e.to_string(), std::env::consts::OS, bluetooth))?)?,
        #[cfg(not(target_os = "windows"))]
        device: info.open_device(&api).map_err(|e| device_open_error(&e.to_string(), std::env::consts::OS, bluetooth))?,
        #[cfg(target_os = "windows")]
        writer: crate::windows_hid::Writer::open(info.path(), bluetooth)?,
        bluetooth,
        token: uuid::Uuid::new_v4().simple().to_string(),
        sequence: 0,
        input_sequence: 0, web_requested: None,
        received: Instant::now(),
        #[cfg(not(target_os = "windows"))]
        decoder: Decoder::default(),
        events: VecDeque::new(),
    };
    // 先查询状态，不打断网页读写或其他客户端的会话。
    let probe=link.request("AMSTATUS",None)?;
    layers::Device::parse(&probe)?;
    let raw:Value=serde_json::from_str(probe.split_once('\t').ok_or("状态不完整")?.1).map_err(|_|"状态不正确")?;
    if raw["online"]==true {return Err("键盘正在使用中，等待当前操作完成…".into());}
    link.write(&format!("AMHELLO\t{}", link.token))?;
    let deadline = Instant::now() + Duration::from_secs(3);
    let mut hello = None;
    while Instant::now() < deadline {
        if let Some(line) = link.read()? {
            if let Some(reason) = protocol::device_error(&line) {
                return Err(reason.into());
            }
            if let Some(json) = line.strip_prefix("AMHELLO\t") {
                hello = Some(serde_json::from_str::<Value>(json).map_err(|_| "握手无效")?);
                break;
            }
        }
    }
    let hello = hello.ok_or("设备握手超时")?;
    if hello["session"].as_str() != Some(&link.token)
        || hello["protocol"] != "ai-micro-agent-v1"
        || hello["hardware"] != "AI Micro"
        || hello["slots"] != 6
    {
        return Err("设备身份或协议不匹配".into());
    }
    let caps = hello["capabilities"].as_array().ok_or("设备缺少能力列表")?;
    if !["input-events", "hid-report", "slot-states","unified-layers-v1"]
        .iter()
        .all(|cap| caps.iter().any(|v| v.as_str() == Some(cap)))
    {
        return Err("固件缺少输入能力".into());
    }
    CONNECTION_GENERATION.fetch_add(1, Ordering::Relaxed);
    let mut status = Status {
        device_connected: true,
        transport: Some(if bluetooth { "蓝牙 HID" } else { "USB HID" }.into()),
        firmware: hello["version"].as_str().map(str::to_owned),
        native_available: native && caps.iter().any(|v| v == "codex-native-mode"),
        ..Status::default()
    };
    // 配置变化留在这个物理连接中处理，不重新枚举、握手或等待重连。
    let result = (|| {
        // 部分蓝牙主机不提供序列号，这时只在本次连接内允许沿用设备设置草稿。
        let serial = info.serial_number().unwrap_or_default();
        *app.state::<layers::Service>().cli_id.lock().map_err(|_|"设备识别失败")? =
            if bluetooth && serial.is_empty() { format!("ble-{}", uuid::Uuid::new_v4()) } else { serial.to_string() };
        let mut layers=layers::Connection::open(&mut link,&app.state::<layers::Service>())?;
        let service = app.state::<layers::Service>();
        if !bluetooth && caps.iter().any(|v| v == "web-handoff-v1") {
            link.request("AMWEBREADY", Some(""))?;
        }
        while !stop.load(Ordering::Relaxed) && !service.paused() && !crate::updates::DEVICE_PAUSED.load(Ordering::SeqCst) {
            match agent_session(app, stop, &mut link, caps, &mut status, &mut layers) {
                Err(reason) if reason==protocol::LAYER_CHANGED=>{
                    link.events.clear();
                    layers.resync(&mut link,&app.state::<layers::Service>())?;
                }
                other=>other?,
            }
        }
        Ok(())
    })();
    let _ = link.request("AMBYE", Some(""));
    // 断开设备时撤销当前层的插件控制权。
    let state=app.state::<State>();
    state.community()?.switch(None, || Ok(()))?;
    for id in ["deepseek","cursor"] {
        state.bridge(id)?.hub.lock().map_err(|_|"Agent 接入不可用")?.set_active(false);
    }
    // 完成设备清理后再撤销连接状态。
    publish(app, Status { reason: "设备连接已结束".into(), ..Status::default() });
    result
}

fn agent_session(app: &tauri::AppHandle, stop: &AtomicBool, link: &mut Link,
    caps: &[Value], status: &mut Status, layers:&mut layers::Connection) -> Result<(), String> {
    let integration_revision = app.state::<State>().integration_revision.load(Ordering::Relaxed);
    let mut initial = config(app)?;
    initial.cues.brightness=layers.layout.brightness;
    let use_sessions=layers.active().sessions;
    let route_epoch=layers.device.epoch;
    let route_generation=layers.generation;
    // 层只保存插件 ID。仅启用本机已经注册的插件，配对信息和授权从不随布局导入。
    let state=app.state::<State>();
    let active=initial.active_agent_id.as_deref();
    let external=crate::community::external(active);
    let (mut community, plugin_error) = {
        let mut registry=state.community()?;
        match registry.switch(active, || Ok(())) {
            Ok(()) => (external.and_then(|id| registry.controller(id)), None),
            Err(reason) => {
                registry.switch(None, || Ok(()))?;
                (None, Some(reason))
            }
        }
    };
    for id in ["deepseek","cursor"] {
        state.bridge(id)?.hub.lock().map_err(|_|"Agent 接入不可用")?.set_active(active==Some(id));
    }
    let claude_slots = use_sessions && initial.active_agent_id.as_deref()==Some("claude-desktop") && app.state::<State>().claude_sessions.lock().map_err(|_|"会话服务不可用")?.prefs.enabled;
    let workbuddy_slots = use_sessions && initial.active_agent_id.as_deref()==Some("workbuddy") && app.state::<State>().workbuddy_sessions.lock().map_err(|_|"会话服务不可用")?.enabled();
    let bridge_agent=initial.active_agent_id.as_deref().filter(|a|crate::deepseek::supported(a));
    let bridge_hub=app.state::<State>().bridge(bridge_agent.unwrap_or("deepseek"))?.hub.clone();
    // 建立设备会话时清除离线期间积压提示。
    bridge_hub.lock().map_err(|_|"Agent 接入不可用")?.drain();
    let bridge_slots=use_sessions && bridge_agent.is_some() && bridge_hub.lock().map_err(|_|"Agent 接入不可用")?.enabled();
    let session_slots = claude_slots || workbuddy_slots || bridge_slots || (use_sessions && community.is_some());
    let session_mode = if plugin_error.is_some() {SessionMode::Idle} else if session_slots {SessionMode::AgentSessions} else {SessionMode::for_agent(initial.active_agent_id.as_deref())};
    let agent = initial.active_agent_id.clone().unwrap_or_default();
    let codex_native = session_mode == SessionMode::Codex;
    let retained = caps.iter().any(|v| v == "session-lights-v1");
    let instant_lights = caps.iter().any(|v| v == "function-key-lights");
    // AMSYNC 后设备已按持久布局进入原生或通用控制。
    // 会话模式首次同步直接发送实际六槽状态，避免先发一帧全灭。
    if session_mode == SessionMode::Generic || plugin_error.is_some() {
        link.send("AMFRAME", if use_sessions { "000000" } else { "111111" })?;
        if use_sessions { link.send("AMSELECT", "0")?; }
    }
    let brightness_supported = caps.iter().any(|v| v == "global-brightness");
    if brightness_supported {
        link.request("AMBRIGHT", Some(&initial.cues.brightness.to_string()))?;
    }
    let cue_options = caps.iter().any(|v| v == "completion-options");
    let hook_error = app.state::<State>().workbuddy.lock().map_err(|_|"接入服务不可用")?.status.error.clone();
    let mut notifications = if agent == "workbuddy" && hook_error.is_none() && cue_options {
        Some(crate::workbuddy::Listener::new(app.path().app_config_dir().map_err(|e|e.to_string())?))
    } else { None };
    let claude_hub = if agent=="claude-desktop" {
        let state=app.state::<State>();let integration=state.claude.lock().map_err(|_|"Claude 接入服务不可用")?;
        if integration.status.configured {integration.server.as_ref().map(|s|s.hub.clone())}else{None}
    } else {None};
    if let Some(hub)=&claude_hub {let mut h=hub.lock().map_err(|_|"Claude 接入服务不可用")?;h.detach_device();h.heartbeat();}
    let extended_cues=caps.iter().any(|v|v=="agent-cues");
    *status = Status {
        device_connected: true,
        cue_preview_ready: caps.iter().any(|v| v == "cue-preview"),
        control_ready: community.is_none() && matches!(session_mode, SessionMode::Generic | SessionMode::AgentSessions),
        notification_ready: notifications.is_some() || claude_hub.is_some() || (crate::deepseek::supported(&agent) && bridge_hub.lock().is_ok_and(|h|h.live())),
        extended_cues: extended_cues && (claude_hub.is_some() || crate::deepseek::supported(&agent) || community.is_some()),
        reason: if let Some(error)=plugin_error {
            format!("社区 Agent 未启用，请在本机检查插件配置。{error}")
        } else if session_slots && !retained {
            "请升级键盘固件，当前固件无法持续显示会话灯".into()
        } else if session_mode == SessionMode::Idle {
            "设备已连接，未启用 Agent".into()
        } else if codex_native {
            "Codex 原生模式已启用，等待桌面应用同步".into()
        } else if agent == "workbuddy" && hook_error.is_some() {
            format!("快捷键已就绪；完成提醒配置失败：{}",hook_error.as_deref().unwrap())
        } else if agent == "workbuddy" && !cue_options {
            "快捷键已就绪；完成提醒需要升级通用固件".into()
        } else if community.is_some() {
            "等待社区插件连接".into()
        } else if bridge_slots {
            format!("{} 六会话模式已启用，状态以本地桥连接为准",crate::deepseek::label(&agent))
        } else if workbuddy_slots {
            "WorkBuddy 六会话模式已启用".into()
        } else if notifications.is_some() {
            "快捷键与 WorkBuddy 完成提醒已就绪".into()
        } else if claude_slots {
            "Claude 六会话模式已启用".into()
        } else if claude_hub.is_some() {
            "Claude 快捷键与 Hook 已配置，等待真实会话事件".into()
        } else if instant_lights {
            "快捷键已就绪；该 Agent 状态提醒待接入".into()
        } else {
            "快捷键已就绪；即时按压灯需升级，状态提醒待接入".into()
        },
        ..status.clone()
    };
    // 初始化期间收集的输入不跨配置执行；序号已由 receive_event 连续校验。
    link.events.clear();
    publish(app, status.clone());
    let mut router = Router::default();
    let mut voice = VoiceHold::default();
    let mut keyboard = KeyboardHold::default();
    router.switch(initial.active_agent_id.clone());
    let probe = layers::LayerProbe::negotiate(link.bluetooth, caps);
    let mut device_refresh = Instant::now();
    let mut plugin_heartbeat = Instant::now();
    let mut health = Instant::now() - Duration::from_secs(10);
    let mut cue_poll = Instant::now() - Duration::from_secs(1);
    let mut applied_brightness = initial.cues.brightness;
    let mut session_keys = [false; 6];
    let mut session_lighting = SessionLighting::default();
    let selected_supported = caps.iter().any(|v|v=="selected-slot");
    let readback = retained && session_slots && instant_lights && caps.iter().any(|v| v == "agent-state-readback");
    let mut brightness_poll = Instant::now();
    #[cfg(any(target_os="windows",target_os="macos"))]
    let mut workbuddy_ui = (agent == "workbuddy").then(crate::workbuddy_ui::Service::new);
    #[cfg(any(target_os="windows",target_os="macos"))]
    let mut workbuddy_window = crate::workbuddy_ui::foreground_window();
    #[cfg(any(target_os="windows",target_os="macos"))]
    let mut workbuddy_view = app.state::<State>().workbuddy_sessions.lock().map_err(|_|"会话服务不可用")?.selected_id();
    let result = (|| -> Result<(), String> {
        while !stop.load(Ordering::Relaxed) {
            let service = app.state::<layers::Service>();
            if link.web_requested.take().is_some_and(|at| at.elapsed() < Duration::from_secs(2))
                && !voice.is_active() && !keyboard.is_active() {
                // 仅接收固件转发的显式请求。繁忙时丢弃，不排队到写入结束后再断开。
                let _ = service.pause("已让网页接手，点击「连接键盘」可重新连接");
            }
            if service.paused() || crate::updates::DEVICE_PAUSED.load(Ordering::SeqCst) { break; }
            if config(app)?.revision != initial.revision || app.state::<State>().integration_revision.load(Ordering::Relaxed) != integration_revision {
                break;
            }
            if layers.poll(link,app,voice.is_active() || keyboard.is_active(),probe)? {
                // 保存或切层期间到达的让出请求不得跨到下一轮路由。
                link.web_requested = None;
                break;
            }
            if use_sessions && agent=="claude-desktop" && app.state::<State>().claude_sessions.lock().map_err(|_|"会话服务不可用")?.prefs.enabled != claude_slots {break;}
            if use_sessions && agent=="workbuddy" && app.state::<State>().workbuddy_sessions.lock().map_err(|_|"会话服务不可用")?.enabled() != workbuddy_slots {break;}
            #[cfg(any(target_os="windows",target_os="macos"))]
            if agent == "workbuddy" {
                let window = crate::workbuddy_ui::foreground_window();
                let view = app.state::<State>().workbuddy_sessions.lock().map_err(|_|"会话服务不可用")?.selected_id();
                if window != workbuddy_window || view != workbuddy_view {
                    #[cfg(target_os="macos")]
                    crate::mac_workbuddy::trace_scroll("service-reset",serde_json::json!({"windowChanged":window!=workbuddy_window,"viewChanged":view!=workbuddy_view}));
                    // 切窗即取消旧进程和排队操作，选择不跨窗口保留。
                    workbuddy_ui = None;
                    workbuddy_window = window;
                    workbuddy_view = view;
                }
                if workbuddy_ui.is_none() && foreground(app).is_some_and(|p|platform::matches("workbuddy",&p)) {
                    workbuddy_ui = Some(crate::workbuddy_ui::Service::new());
                }
                let mut adapter_failed = false;
                if let Some(adapter) = &mut workbuddy_ui {
                    while let Some(reply) = adapter.poll() {
                        if reply.window != window || !reply.fresh() || config(app)?.revision != initial.revision { continue; }
                        if let Some(report) = reply.report {
                            // 回退仍由设备 HID 执行；不与其他已按住的按键合并，防止意外组合键。
                            if !keyboard.is_active() && !voice.is_active() && foreground(app).is_some_and(|p|platform::matches("workbuddy",&p)) {
                                link.request("AMREPORT",Some(&report))?;
                                link.request("AMREPORT",Some("00000000000000"))?;
                            }
                        }
                        adapter_failed |= reply.failed;
                        status.last_action = Some(reply.message); publish(app,status.clone());
                    }
                }
                if adapter_failed { workbuddy_ui = None; }
            }
            if brightness_supported && brightness_poll.elapsed() >= Duration::from_millis(80) {
                let target = app.state::<State>().brightness_preview.lock().map_err(|_| "亮度服务不可用")?
                    .target(initial.revision, initial.cues.brightness, Instant::now());
                if target != applied_brightness {
                    link.request("AMBRIGHT", Some(&target.to_string()))?;
                    let response = link.request("MKSTATUS", None)?;
                    let data: Value = serde_json::from_str(response.split_once('\t').ok_or("状态无效")?.1).map_err(|_| "状态无效")?;
                    if data["brightness"].as_u64() != Some(target as u64) { return Err("设备亮度未同步，正在重试".into()); }
                    applied_brightness = target;
                    status.device_brightness = Some(target);
                    publish(app, status.clone());
                }
                brightness_poll = Instant::now();
            }
            let preview = app.state::<State>().cue_preview.lock().map_err(|_| "预览服务不可用")?
                .take(initial.revision, Instant::now());
            if let Some(preview) = preview {
                let result = link.request("AMPREVIEW", Some(&preview.payload)).map(|_| ());
                let _ = preview.reply.send(result.clone());
                // 物理静音属于可解释的拒绝，不重连或重复播放。
                if let Err(error) = result { if error != "设备蜂鸣器已静音，请双击电源键开启" { return Err(error); } }
            }
            if voice.is_active() && voice.release_if_invalid(foreground(app).as_deref(), Instant::now()) {
                link.request("AMREPORT", Some("00000000000000"))?;
            }
            if keyboard.is_active() {
                if let Some(report) = keyboard.release_if_invalid(foreground(app).as_deref(), Instant::now()) {
                    link.request("AMREPORT", Some(&report))?;
                }
            }
            // 变化立即下发。保活计时以发送前为准，避免把蓝牙应答等待叠加到周期中。
            let now = Instant::now();
            let due = now.duration_since(device_refresh) >= DEVICE_REFRESH;
            if session_slots {
                let (payload, selected)=if let Some(c)=community.as_mut() {c.frame()?} else if bridge_slots {bridge_hub.lock().map_err(|_|"Agent 接入不可用")?.frame()} else if workbuddy_slots {
                    app.state::<State>().workbuddy_sessions.lock().map_err(|_|"会话服务不可用")?.frame()
                } else {app.state::<State>().claude_sessions.lock().map_err(|_|"会话服务不可用")?.frame()};
                if session_lighting.sync(&payload, selected, due, selected_supported,
                    |verb, payload| link.send(verb, payload))? {
                    device_refresh = now;
                }
            } else if due {
                link.send("AMHEARTBEAT", "")?;
                device_refresh = now;
            }
            if plugin_heartbeat.elapsed() >= Duration::from_millis(500) {
                if let Some(n) = &notifications { n.heartbeat()?; }
                if let Some(h)=&claude_hub {h.lock().map_err(|_|"Claude 接入服务不可用")?.heartbeat();}
                plugin_heartbeat = Instant::now();
            }
            if cue_poll.elapsed() >= Duration::from_millis(100) {
                if let Some(n) = &mut notifications {
                    for _ in 0..n.poll()? {
                        if config(app)?.revision != initial.revision { break; }
                        if let Some(payload) = crate::workbuddy::completion_payload(&initial.cues) {
                            link.request("AMCOMPLETE", Some(&payload))?;
                            status.completion_count += 1;
                            publish(app, status.clone());
                        }
                    }
                }
                if let Some(h)=&claude_hub {
                    let cues=h.lock().map_err(|_|"Claude 接入服务不可用")?.drain();
                    for kind in cues {
                        if config(app)?.revision!=initial.revision {break;}
                        let sound=initial.cues.sound && match kind {1=>initial.cues.completion,2=>initial.cues.attention,3=>initial.cues.failure,_=>false};
                        if !sound && !initial.cues.visual {continue;}
                        if kind==1 {
                            link.request("AMCOMPLETE",Some(&format!("1:{}:{}:{}",u8::from(sound),u8::from(initial.cues.visual),initial.cues.brightness)))?;
                            status.completion_count+=1;
                        } else if extended_cues {
                            link.request("AMNOTICE",Some(&format!("{kind}:{}:{}:{}",u8::from(sound),u8::from(initial.cues.visual),initial.cues.brightness)))?;
                        }
                        publish(app,status.clone());
                    }
                }
                if crate::deepseek::supported(&agent) || community.is_some() {
                    let cues=if let Some(c)=&community {
                        let (online,cues)=c.cues()?;
                        if online!=status.control_ready {
                            status.control_ready=online;
                            status.notification_ready=online;
                            status.reason=if online {"社区插件已连接"} else {"等待社区插件连接"}.into();
                            publish(app,status.clone());
                        }
                        cues
                    }else{let mut h=bridge_hub.lock().map_err(|_|"Agent 接入不可用")?;status.notification_ready=h.live();h.drain()};
                    for kind in cues {
                        if config(app)?.revision!=initial.revision {break;}
                        let sound=initial.cues.sound && match kind {1=>initial.cues.completion,2=>initial.cues.attention,3=>initial.cues.failure,_=>false};
                        if !sound && !initial.cues.visual {continue;}
                        if kind==1 || extended_cues {link.request(if kind==1 {"AMCOMPLETE"}else{"AMNOTICE"},Some(&format!("{kind}:{}:{}:{}",u8::from(sound),u8::from(initial.cues.visual),initial.cues.brightness)))?;}
                    }
                }
                cue_poll = Instant::now();
            }
            if link.events.is_empty() && health.elapsed() >= Duration::from_secs(if codex_native { 2 } else { 10 }) {
                let data = link.request("AMSTATUS",None)?;
                if layers::Device::parse(&data)?!=layers.device {return Err(protocol::LAYER_CHANGED.into());}
                let v: Value = serde_json::from_str(data.split_once('\t').ok_or("状态无效")?.1)
                    .map_err(|_| "状态无效")?;
                if readback {
                    session_lighting.reconcile(&v)?;
                }
                status.battery = if v["batteryValid"] == true {
                    v["batteryPercent"]
                        .as_u64()
                        .filter(|n| *n <= 100)
                        .map(|n| n as u8)
                } else {
                    None
                };
                if brightness_supported {
                    let applied = v["brightness"].as_u64().filter(|n| *n <= 100).map(|n| n as u8);
                    if applied != Some(applied_brightness) {
                        return Err("设备亮度未同步，正在重试".into());
                    }
                    status.device_brightness = applied;
                }
                if codex_native {
                    if v["mode"] != "codex" { return Err("设备原生模式已退出，正在重新同步".into()); }
                    status.control_ready = v["nativeHostReady"] == true;
                    status.notification_ready = status.control_ready;
                    status.reason = if status.control_ready {
                        "Codex 原生控制与状态灯已就绪"
                    } else { "原生模式已启用，等待 Codex 连接" }.into();
                }
                publish(app, status.clone());
                health = Instant::now();
            }
            // 等待命令应答时已入队的按键直接分发，避免额外等一次 HID 读取超时。
            if link.events.is_empty() {
                if let Some(line) = link.read()? {
                    link.receive_event(&line)?;
                }
            }
            // Explicit local simulator input joins BEFORE mapping, latch and foreground checks.
            // Its separate protocol session never changes the physical device sequence.
            for value in crate::keyboard_simulator::take_due(app, initial.revision, &agent) {
                if link.events.len() < 32 { link.events.push_back(Event { value, received: Instant::now() }); }
            }
            while let Some(event) = link.events.pop_front() {
                if !layers.device.accepts(&event.value) {continue;}
                let custom=event.value["host"].as_str().and_then(|id|
                    crate::layer_actions::agent_binding(app,layers,event.value["id"].as_str()?,id));
                if let Some(action)=event.value["host"].as_str().filter(|_|custom.is_none()){
                    if event.value["pressed"]==true && !voice.is_active() && !keyboard.is_active() && event.received.elapsed()<Duration::from_millis(200) {
                        let id=event.value["id"].as_str().unwrap_or_default();
                        crate::layer_actions::dispatch(app,layers,id,action);
                    }
                    continue;
                }
                // 未启用 Agent 时丢弃输入；原生事件由 Report 6 直达 Codex，不能重复转发。
                if !matches!(session_mode,SessionMode::Generic | SessionMode::AgentSessions) { continue; }
                let id = event.value["id"].as_str().unwrap_or("");
                let down = event.value["pressed"].as_bool().unwrap_or(false);
                #[cfg(target_os="macos")]
                if agent=="workbuddy" && matches!(id,"ENC_CW"|"ENC_CCW") {
                    crate::mac_workbuddy::trace_scroll("input",serde_json::json!({"id":id,"seq":event.value["seq"].as_u64(),"ageMs":event.received.elapsed().as_millis()}));
                }
                let Some((slot, pulse)) = protocol::input_slot(&agent, id) else {
                    continue;
                };
                if let Some(c)=community.as_mut() {
                    if !use_sessions && crate::claude_sessions::key_index(id).is_some() {continue;}
                    // 社区通道仅发已声明、已授权的语义动作，绝不回落到全局快捷键。
                    let result=c.input(id,down,event.received.elapsed());
                    if let Err(reason)=result {
                        if status.last_action.as_deref()!=Some(&reason) {
                            status.last_action=Some(reason);
                            publish(app,status.clone());
                        }
                    }
                    continue;
                }
                // 松开不受前台/时效限制；其他物理动作先结束语音，避免 Alt 混入组合键。
                if voice.release_for_event(&slot, down) {
                    link.request("AMREPORT", Some("00000000000000"))?;
                }
                // 物理松开永远优先，不受焦点和事件年龄限制。
                if !down {
                    if let Some(report) = keyboard.release(&slot) { link.request("AMREPORT", Some(&report))?; }
                }
                #[cfg(any(target_os="windows",target_os="macos"))]
                if agent == "workbuddy" && down && custom.as_ref().or_else(||initial.bindings.get(&slot)).and_then(|b|crate::workbuddy_ui::binding(&slot,b)).is_none() {
                    // 六会话键、新建、取消以及用户自定义动作都会取消旧审批选择。
                    workbuddy_ui = None;
                }
                if use_sessions && !session_slots && crate::claude_sessions::key_index(id).is_some() {continue;}
                if session_slots {
                    if let Some(index)=crate::claude_sessions::key_index(id) {
                        let repeated=session_keys[index];session_keys[index]=down;
                        if down && !repeated && event.received.elapsed()<Duration::from_millis(200) {
                            if (workbuddy_slots && !platform::workbuddy_running()) || (claude_slots && !platform::claude_running()) {
                                status.last_action=Some(format!("{id} 对应的应用未运行"));
                                publish(app,status.clone());
                                continue;
                            }
                            if !probe.matches(link, &layers.device)? {return Err(protocol::LAYER_CHANGED.into())}
                            if event.received.elapsed()>=Duration::from_millis(300) {continue;}
                            // 六槽键全局定向打开，绝不透传其他快捷键。
                            let bound=if bridge_slots {bridge_hub.lock().map_err(|_|"Agent 接入不可用")?.bound_existing(index)} else if workbuddy_slots {app.state::<State>().workbuddy_sessions.lock().map_err(|_|"会话服务不可用")?.bound(index)} else {app.state::<State>().claude_sessions.lock().map_err(|_|"会话服务不可用")?.prefs.slots[index].id.clone()};
                            let result=bound.as_deref().ok_or("这个位置尚未分配会话".to_string()).and_then(|bound| {
                                if bridge_slots {
                                    let app=app.clone();let bound=bound.to_owned();let target_agent=agent.clone();
                                    tauri::async_runtime::spawn_blocking(move||{if let Err(e)=crate::deepseek::open_agent_slot(&app,&target_agent,index,&bound){if let Ok(mut s)=app.state::<State>().status.lock(){s.last_action=Some(e);}}});Ok(())
                                } else if workbuddy_slots {
                                    // 系统深链调用不能阻塞 HID 心跳及松键。
                                    let app=app.clone();let bound=bound.to_owned();let revision=initial.revision;
                                    tauri::async_runtime::spawn_blocking(move|| {
                                        if platform::workbuddy_running() && app.state::<layers::Service>().live(route_epoch,route_generation) && config(&app).is_ok_and(|c|c.revision==revision && c.active_agent_id.as_deref()==Some("workbuddy")) {
                                            if let Err(e)=crate::workbuddy_sessions::open(&app,index,&bound) {
                                                if let Ok(mut status)=app.state::<State>().status.lock() {status.last_action=Some(format!("K{:02}：{}",index+1,e));}
                                            }
                                        }
                                    });Ok(())
                                } else {crate::claude_sessions::open_guarded(app,index,bound,Some((route_epoch,route_generation)))}
                            });
                            status.last_action=Some(match result {Ok(())=>format!("{id}：已请求打开对应会话"),Err(e)=>format!("{id}：{e}")});publish(app,status.clone());
                        }
                        continue;
                    }
                }
                let Some(binding) = custom.as_ref().or_else(||initial.bindings.get(&slot)) else {
                    continue;
                };
                // 过期按下不能因全局作用域绕过；松开仍须清除锁存。
                if down && event.received.elapsed() >= Duration::from_millis(200) {
                    #[cfg(target_os="macos")]
                    if agent=="workbuddy" && matches!(id,"ENC_CW"|"ENC_CCW") { crate::mac_workbuddy::trace_scroll("input-expired",serde_json::json!({"id":id,"ageMs":event.received.elapsed().as_millis()})); }
                    continue;
                }
                let target = foreground(app);
                let allowed = target
                    .as_ref()
                    .is_some_and(|p| platform::matches(&agent, p));
                let action = router.press(&slot, down, router.generation, true, allowed, binding);
                if pulse {
                    router.press(&slot, false, router.generation, true, false, binding);
                }
                #[cfg(target_os="macos")]
                if agent=="workbuddy" && matches!(id,"ENC_CW"|"ENC_CCW") { crate::mac_workbuddy::trace_scroll("route",serde_json::json!({"id":id,"allowed":allowed,"mapped":action.is_some()})); }
                if down && binding.foreground_only && !allowed {
                    status.last_action = Some(format!("{}：未执行，目标应用不在前台或无法识别", id));
                    publish(app, status.clone());
                }
                if let Some(action) = action {
                    #[cfg(any(target_os="windows",target_os="macos"))]
                    if let Some(command) = crate::workbuddy_ui::binding(&slot,&action).filter(|command|
                        *command != "confirm" || workbuddy_ui.as_ref().is_some_and(|adapter|adapter.intercepts_confirm())) {
                        let outcome = if allowed && config(app)?.revision == initial.revision && !keyboard.is_active() && !voice.is_active() {
                            #[cfg(target_os="windows")]
                            {                            if command=="scroll-up" || command=="scroll-down" {
                                // 旋钮直接定向到正文，不受审批适配器重启或鼠标位置影响。
                                crate::workbuddy_scroll::scroll(command=="scroll-up").map(|()| {
                                    status.last_action=Some(if command=="scroll-up" {"已请求向上浏览正文"} else {"已请求向下浏览正文"}.into());
                                    publish(app,status.clone());
                                })
                            } else {
                                workbuddy_ui.get_or_insert_with(crate::workbuddy_ui::Service::new).send(command, protocol::report(&action))
                            }
                            }
                            #[cfg(target_os="macos")]
                            {workbuddy_ui.get_or_insert_with(crate::workbuddy_ui::Service::new).send(command, protocol::report(&action))}
                        } else { Err("请松开其他按键，并将 WorkBuddy 保持在前台".into()) };
                        if let Err(error) = outcome { status.last_action=Some(error); publish(app,status.clone()); }
                        continue;
                    }
                    if agent=="deepseek" && allowed && foreground(app)==target && config(app)?.revision==initial.revision {
                        if let Some((command,steps))=crate::deepseek::question_binding(&slot,&action) {
                            let outcome={let mut hub=bridge_hub.lock().map_err(|_|"Agent 接入不可用")?;
                                if hub.question_mode(){Some(hub.question_command(command,steps))}else{None}};
                            if let Some(outcome)=outcome {
                                status.last_action=Some(match outcome{Ok(())=>format!("{id}：已请求操作当前问题"),Err(e)=>format!("{id}：{e}")});
                                publish(app,status.clone());continue;
                            }
                        }
                    }
                    if let Some(steps)=crate::deepseek::scroll_binding(&slot,&action) {
                        let outcome=if allowed && foreground(app)==target && config(app)?.revision==initial.revision {
                            bridge_hub.lock().map_err(|_|"Agent 接入不可用")?.scroll_command(steps)
                        }else{Err("DeepSeek 已离开前台".into())};
                        status.last_action=Some(match outcome{Ok(())=>format!("{id}：已请求滚动当前对话"),Err(e)=>format!("{id}：{e}")});
                        publish(app,status.clone());continue;
                    }
                    if let Some(command)=action.action.strip_prefix("deepseek-") {
                        let outcome=if foreground(app)==target && allowed {bridge_hub.lock().map_err(|_|"Agent 接入不可用")?.command(command,None)}else{Err("DeepSeek 已离开前台".into())};
                        status.last_action=Some(match outcome{Ok(())=>format!("{id}：已请求{}",action.name),Err(e)=>format!("{id}：{e}")});publish(app,status.clone());continue;
                    }
                    if action.action.starts_with("volume-") || action.action.starts_with("media-") {
                        if config(app)?.revision != initial.revision { continue; }
                        if action.foreground_only && (foreground(app) != target || !allowed) { continue; }
                        let outcome = platform::system_volume(&action.action);
                        status.last_action = Some(match outcome {
                            Ok(()) => format!("{}：{}", id, action.name),
                            Err(reason) => format!("{}：{}", id, reason),
                        });
                        publish(app, status.clone()); continue;
                    }
                    if action.action.starts_with("claude-") {
                        if config(app)?.revision!=initial.revision {continue;}
                        let result=if action.action=="claude-activate" {
                            #[cfg(target_os="macos")]
                            {let(tx,rx)=std::sync::mpsc::channel();app.run_on_main_thread(move||{let _=tx.send(platform::activate_claude());}).map_err(|_|"窗口操作失败")?;rx.recv_timeout(Duration::from_millis(500)).unwrap_or(Err("窗口操作超时".into()))}
                            #[cfg(not(target_os="macos"))]
                            {platform::activate_claude()}
                        } else if foreground(app)!=target {Err("目标窗口已切换".into())}
                        else if let Some(h)=&claude_hub {h.lock().map_err(|_|"Claude 接入服务不可用")?.decide(action.action=="claude-approve")}
                        else {Err("Claude Hook 尚未接入".into())};
                        #[cfg(target_os="macos")]
                        let result = if action.action == "claude-activate" && result.is_ok() {
                            // Keep the main run loop free while Launch Services activates.
                            let deadline = Instant::now() + Duration::from_millis(900);
                            loop {
                                if foreground(app).is_some_and(|p| platform::matches("claude-desktop", &p)) { break Ok(()); }
                                if Instant::now() >= deadline { break Err("已请求唤起 Claude，但未确认切到前台，请检查窗口或桌面空间".into()); }
                                std::thread::sleep(Duration::from_millis(30));
                            }
                        } else { result };
                        status.last_action=Some(match result {Ok(())=>format!("{}：{}",id,action.name),Err(e)=>format!("{}：{}",id,e)});publish(app,status.clone());continue;
                    }
                    if action.action.starts_with("scroll-") {
                        if config(app)?.revision != initial.revision || foreground(app) != target { continue; }
                        let outcome = platform::scroll(&agent, action.action == "scroll-up");
                        status.last_action = Some(match outcome {
                            Ok(()) => format!("{}：{}", id, action.name),
                            Err(reason) => format!("{}：{}", id, reason),
                        });
                        publish(app, status.clone());
                        continue;
                    }
                    if let Some(report) = protocol::report(&action) {
                        // 写入前再次验证当前配置与前台；排队期间切窗则取消。
                        if config(app)?.revision != initial.revision || foreground(app) != target {
                            continue;
                        }
                        if ["workbuddy-voice", "ime-voice"].contains(&action.action.as_str()) {
                            // 专用语音动作独占修饰键，避免先前组合键混入。
                            if keyboard.is_active() { keyboard.clear(); link.request("AMREPORT", Some("00000000000000"))?; }
                            link.request("AMREPORT", Some(&report))?;
                            voice.start(&slot, target.ok_or("语音目标窗口不可用")?, Instant::now());
                            status.last_action = Some(format!("{}：按住说话", id));
                            publish(app, status.clone());
                            continue;
                        }
                        // 仅输出使用短按；Router 仍等真实回中后才允许下一次触发。
                        let tap = pulse || crate::runtime::momentary_shortcut(&slot,&action);
                        let output = keyboard.start(&slot, report, if action.foreground_only { target.clone() } else { None }, Instant::now(), tap);
                        let Some(output) = output else {
                            status.last_action = Some(format!("{}：同时按住的普通按键超过 6 个，未执行", id));
                            publish(app, status.clone()); continue;
                        };
                        let claude_cancel=agent=="claude-desktop" && allowed && output=="00290000000000";
                        let interrupt_target=if claude_cancel && claude_slots {
                            app.state::<State>().claude_sessions.lock().map_err(|_|"会话服务不可用")?.selected_engine_for_interrupt()
                        } else {None};
                        link.request("AMREPORT", Some(&output))?;
                        if tap { link.request("AMREPORT", Some(&keyboard.report()))?; }
                        if claude_cancel && foreground(app)==target {
                            let confirmed_target=if claude_slots {
                                let current=app.state::<State>().claude_sessions.lock().map_err(|_|"会话服务不可用")?.selected_engine_for_interrupt();
                                interrupt_target.filter(|before|current.as_ref()==Some(before))
                            } else {None};
                            if let Some(h)=&claude_hub {
                                let mut hub=h.lock().map_err(|_|"Claude 接入服务不可用")?;
                                if claude_slots {
                                    if let Some((_,_,engine))=confirmed_target {hub.interrupt_session(&engine);}
                                } else {hub.interrupt();}
                            }
                        }
                        status.last_action = Some(format!("{}：已发送", id));
                        publish(app, status.clone());
                    }
                }
            }
        }
        Ok(())
    })();
    #[cfg(target_os="windows")]
    drop(workbuddy_ui);
    // 让出连接前撤销临时亮度。保存或切层已切换到新布局时不回写旧值。
    if result.is_ok() && applied_brightness != initial.cues.brightness
        && layers.device.epoch == route_epoch && layers.generation == route_generation {
        let _ = link.request("AMBRIGHT", Some(&initial.cues.brightness.to_string()));
    }
    let release_result = if layers.device.epoch==route_epoch && (keyboard.is_active() || voice.is_active()) {
        link.request("AMREPORT", Some("00000000000000")).map(|_| ())
    } else { Ok(()) };
    if let Some(h)=&claude_hub {h.lock().map_err(|_|"Claude 接入服务不可用")?.detach_device();}
    app.state::<State>().brightness_preview.lock().map_err(|_| "亮度服务不可用")?.clear();
    app.state::<State>().cue_preview.lock().map_err(|_| "预览服务不可用")?.clear();
    // 错误交给物理连接层处理，不能保留虚假的在线状态。
    result?;
    release_result?;
    // 切层时设备已释放旧按键并递增 epoch，保持同一物理连接。
    link.events.clear();
    status.suspend_agent();
    publish(app, status.clone());
    Ok(())
}
pub fn start(app: tauri::AppHandle) {
    std::thread::spawn(move || loop {
        let state = app.state::<State>();
        if state.stop.load(Ordering::Relaxed) {
            break;
        }
        let service = app.state::<layers::Service>();
        if service.paused() {
            service.finish_pause();
            std::thread::sleep(Duration::from_millis(100));
            continue;
        }
        if crate::updates::DEVICE_PAUSED.load(Ordering::SeqCst) {
            publish(&app, Status { reason: "正在更新，设备控制暂时暂停".into(), ..Status::default() });
            std::thread::sleep(Duration::from_millis(100));
            continue;
        }
        let revision = config(&app).ok().map(|c| c.revision);
        let result=session(&app,&state.stop);
        if service.paused() {
            service.finish_pause();
            continue;
        }
        // 分层界面及挂起的设备请求共用离线消息。原始错误仅保存在诊断字段。
        if let Err(e) = result {
            let failure = connection_failure(&e, std::env::consts::OS);
            service.offline(&failure.reason);
            publish(&app, failure);
        } else {
            service.offline("没找到键盘，请检查电源和连接。");
        }
        for _ in 0..20 {
            if service.paused() || config(&app).ok().map(|c| c.revision) != revision {
                break;
            }
            if state.stop.load(Ordering::Relaxed) {
                return;
            }
            std::thread::sleep(Duration::from_millis(100));
        }
    });
}

#[cfg(test)]
mod connection_tests {
    #[test]
    fn optional_device_readback_reconciles_only_the_missing_lighting_data() {
        let mut sent = Vec::new();
        let mut lights = super::SessionLighting { frame: Some("241000".into()), selected: Some(2) };
        let mut state = serde_json::json!({"online":true, "mode":"generic", "keyMode":"sessions",
            "states":"241000", "selectedSlot":2});
        lights.reconcile(&state).unwrap();
        lights.sync("241000", 2, false, true, |_, _| panic!("已同步，不重复发送")).unwrap();
        for (frame, slot, expected) in [("000000", 2, "AMFRAME"), ("241000", 0, "AMSELECT")] {
            state["states"] = frame.into();
            state["selectedSlot"] = slot.into();
            lights.reconcile(&state).unwrap();
            lights.sync("241000", 2, false, true, |cmd, _| { sent.push(cmd.to_string()); Ok(()) }).unwrap();
            assert_eq!(sent, [expected]);
            sent.clear();
        }
        for (name, bad) in [("online", false.into()), ("mode", "codex".into()),
            ("keyMode", "shortcuts".into()), ("states", "999999".into()), ("selectedSlot", 7.into())] {
            let mut invalid = state.clone();
            invalid[name] = bad;
            assert!(lights.reconcile(&invalid).is_err());
        }
        assert!(lights.reconcile(&serde_json::json!({"batteryValid":false})).is_err());
    }
    #[test]
    fn stable_lights_send_only_heartbeats_and_changes_renew_the_session() {
        let mut lights = SessionLighting::default();
        let mut sent = Vec::new();
        let mut send = |v: &str, p: &str| { sent.push(format!("{v} {p}")); Ok(()) };
        assert!(lights.sync("240000", 2, false, true, &mut send).unwrap());
        for _ in 0..10 {
            assert!(!lights.sync("240000", 2, false, true, &mut send).unwrap());
            assert!(lights.sync("240000", 2, true, true, &mut send).unwrap());
        }
        assert!(lights.sync("210000", 2, true, true, &mut send).unwrap());
        assert!(lights.sync("210000", 1, true, true, &mut send).unwrap());
        assert_eq!(&sent[..2], ["AMFRAME 240000", "AMSELECT 2"]);
        assert_eq!(&sent[2..12], ["AMHEARTBEAT "; 10]);
        assert_eq!(&sent[12..], ["AMFRAME 210000", "AMSELECT 1"]);
        assert!(lights.sync("210000", 1, true, true, |_, _| Err("timeout".into())).is_err());
    }
    #[test]
    fn claude_lights_send_changes_before_heartbeat_and_retry_unacknowledged_selection() {
        let mut lights=super::SessionLighting::default();let mut sent=Vec::new();
        lights.sync("666666",1,false,true,|v,p|{sent.push((v.to_owned(),p.to_owned()));Ok(())}).unwrap();
        assert_eq!(sent,vec![("AMFRAME".into(),"666666".into()),("AMSELECT".into(),"1".into())]);
        sent.clear();
        lights.sync("666666",2,false,true,|v,p|{sent.push((v.to_owned(),p.to_owned()));Ok(())}).unwrap();
        assert_eq!(sent,vec![("AMSELECT".into(),"2".into())]);
        lights.sync("666666",2,false,true,|_,_|panic!("无变化不得重复下发")).unwrap();
        sent.clear();
        lights.sync("266666",2,false,true,|v,p|{sent.push((v.to_owned(),p.to_owned()));Ok(())}).unwrap();
        assert_eq!(sent,vec![("AMFRAME".into(),"266666".into())]);
        assert!(lights.sync("266666",3,false,true,|_,_|Err("timeout".into())).is_err());
        sent.clear();
        lights.sync("266666",3,true,true,|v,p|{sent.push((v.to_owned(),p.to_owned()));Ok(())}).unwrap();
        assert_eq!(sent,vec![("AMSELECT".into(),"3".into())]);
        let mut legacy=super::SessionLighting::default();
        legacy.sync("666666",1,false,false,|v,_|{assert_eq!(v,"AMFRAME");Ok(())}).unwrap();
    }
    use super::*;

    #[test]
    fn switching_agents_keeps_device_telemetry_but_revokes_old_control() {
        let mut status = Status {
            device_connected: true,
            battery: Some(93),
            transport: Some("蓝牙 HID".into()),
            firmware: Some("0.2.7-ai-micro-agent".into()),
            device_brightness: Some(79),
            cue_preview_ready: true,
            native_available: true,
            control_ready: true,
            notification_ready: true,
            extended_cues: true,
            last_action: Some("旧按键".into()),
            completion_count: 2,
            ..Status::default()
        };
        for agent in [Some("workbuddy"), None, Some("claude-desktop"), None, Some("codex-desktop"), None] {
            let mode = SessionMode::for_agent(agent);
            let mut commands = Vec::new();
            mode.suspend(true, |verb, payload| { commands.push((verb.to_owned(), payload.to_owned())); Ok(()) }).unwrap();
            status.suspend_agent();
            mode.initialize(true, true, |verb, payload| { commands.push((verb.to_owned(), payload.to_owned())); Ok(()) }).unwrap();
            assert_eq!(commands[0], ("AMMODE".into(), "paused".into()));
            assert!(commands.iter().all(|(verb, _)| !["AMHELLO", "AMBYE", "AMREPORT"].contains(&verb.as_str())));
            assert!(status.device_connected && status.cue_preview_ready && status.native_available);
            assert_eq!(status.battery, Some(93));
            assert_eq!(status.transport.as_deref(), Some("蓝牙 HID"));
            assert_eq!(status.device_brightness, Some(79));
            assert_eq!(status.firmware.as_deref(), Some("0.2.7-ai-micro-agent"));
            assert!(!status.control_ready && !status.notification_ready && !status.extended_cues);
            assert!(status.last_action.is_none());
            assert_eq!(status.completion_count, 0);
        }
        // 真实连接错误不能被切换保护吞掉，调用方会发布默认离线状态。
        assert_eq!(SessionMode::Generic.suspend(true, |_,_| Err("device removed".into())), Err("device removed".into()));
        assert!(!Status::default().device_connected);
        assert!(Status::default().battery.is_none());
    }

    #[test]
    fn legacy_switch_releases_held_input_before_clearing_slot_states() {
        let mut commands = Vec::new();
        SessionMode::Generic.suspend(false, |verb, payload| { commands.push((verb.to_owned(), payload.to_owned())); Ok(()) }).unwrap();
        assert_eq!(commands, vec![("AMREPORT".into(), "00000000000000".into()), ("AMFRAME".into(), "000000".into())]);
        let mut calls = 0;
        assert!(SessionMode::Generic.suspend(false, |_,_| {calls += 1; Err("write failed".into())}).is_err());
        assert_eq!(calls, 1);
    }

    #[test]
    fn disabled_agents_keep_device_session_without_enabling_controls() {
        for mode_switch in [false, true] {
            let mode = SessionMode::for_agent(None);
            let mut sent = Vec::new();
            mode.initialize(mode_switch, true, |verb, payload| {
                sent.push((verb.to_owned(), payload.to_owned())); Ok(())
            }).unwrap();
            let expected = if mode_switch {
                vec![("AMMODE", "paused")]
            } else {
                vec![("AMFRAME", "000000"), ("AMKEYMODE", "sessions")]
            };
            assert_eq!(sent, expected.iter().map(|(a,b)| (a.to_string(),b.to_string())).collect::<Vec<_>>());
            assert_eq!(mode.initial_command(mode_switch), if mode_switch { ("AMHEARTBEAT", "") } else { ("AMFRAME", "000000") });
            // 即使旧固件继续上报全局旋钮事件，关闭 Agent 后路由也不能输出。
            let binding = &crate::config::default_bindings("windows")["workbuddy:ENC:press"];
            let mut router = Router::default();
            router.switch(Some("workbuddy".into()));
            assert!(router.press("workbuddy:ENC:press", true, router.generation, true, false, binding).is_some());
            let previous = router.generation;
            router.switch(None);
            assert!(router.press("workbuddy:ENC:press", true, previous, true, false, binding).is_none());
            assert!(router.press("workbuddy:ENC:press", true, router.generation, true, false, binding).is_none());
            router.switch(Some("workbuddy".into()));
            assert!(router.press("workbuddy:ENC:press", true, router.generation, true, false, binding).is_some());
        }
    }

    #[test]
    fn agent_modes_keep_existing_protocol_and_propagate_connection_errors() {
        for agent in ["workbuddy", "claude-desktop", "codex-desktop"] {
            let mode = SessionMode::for_agent(Some(agent));
            let mut sent = Vec::new();
            mode.initialize(true, true, |verb, payload| {
                sent.push((verb.to_owned(), payload.to_owned())); Ok(())
            }).unwrap();
            let expected = if agent == "codex-desktop" {
                vec![("AMMODE", "codex")]
            } else {
                vec![("AMMODE", "generic"), ("AMFRAME", "111111"), ("AMKEYMODE", "shortcuts")]
            };
            assert_eq!(sent, expected.iter().map(|(a,b)| (a.to_string(),b.to_string())).collect::<Vec<_>>());
        }
        let error = SessionMode::Idle.initialize(true, true, |_,_| Err("device removed".into()));
        assert_eq!(error, Err("device removed".into()));
        assert!(SessionMode::Codex.initialize(false, true, |_,_| panic!("旧固件不能发送原生模式命令")).is_err());
    }

    #[test]
    fn claude_sessions_use_individual_state_lights_without_shortcut_feedback() {
        for mode_switch in [false,true] {
            let mut sent=Vec::new();
            SessionMode::AgentSessions.initialize(mode_switch,true,|verb,payload|{sent.push((verb.to_owned(),payload.to_owned()));Ok(())}).unwrap();
            let mut expected=vec![];
            if mode_switch {expected.push(("AMMODE".into(),"generic".into()));}
            expected.extend([("AMFRAME".into(),"000000".into()),("AMKEYMODE".into(),"sessions".into())]);
            assert_eq!(sent,expected);
        }
        assert_eq!(crate::claude_sessions::key_index("K01"),Some(0));
        assert_eq!(crate::claude_sessions::key_index("K06"),Some(5));
        for id in ["K07","K11","ENC","K00"] {assert_eq!(crate::claude_sessions::key_index(id),None);}
    }

    #[test]
    fn mac_open_errors_keep_evidence_and_distinguish_permission_failures() {
        let privilege = "hid_open_path: (0xE00002C1) privilege violation";
        let denied = "hid_open_path: (0xE00002E2) not permitted";
        let message = device_open_error(privilege, "macos", true);
        assert!(message.contains("蓝牙 HID") && message.contains("非独占") && message.contains(privilege));
        let message = device_open_error(denied, "macos", false);
        assert!(message.contains("USB HID") && message.contains("输入监控") && message.contains(denied));
        assert_eq!(device_open_error(privilege, "windows", true), privilege);
        assert_eq!(device_open_error("device removed", "macos", true), "蓝牙 HID 打开失败：device removed");
    }

    #[test]
    fn layer_connection_denials_show_only_chinese_and_keep_driver_diagnostics() {
        for bluetooth in [true, false] {
            for raw in ["hidapi error: hid_open_path: (0xE00002E2) not permitted", "(0xE00002C1) privilege violation"] {
                let details = device_open_error(raw, "macos", bluetooth);
                let failure = connection_failure(&details, "macos");
                assert_eq!(failure.reason, "连接键盘需要开启“输入监控”");
                assert_eq!(failure.connection_issue.as_deref(), Some("hid-access-blocked"));
                assert!(failure.connection_details.unwrap().contains(raw));
            }
        }
    }

    #[test]
    fn connection_guidance_only_classifies_actual_mac_hid_denials() {
        for raw in ["hid_open_path: (0xE00002E2) not permitted", "hid_open_path: (0xE00002C1) privilege violation"] {
            let status = connection_failure(raw, "macos");
            assert_eq!(status.connection_issue.as_deref(), Some("hid-access-blocked"));
            assert_eq!(status.connection_details.as_deref(), Some(raw));
            assert!(!status.reason.contains("hid_open_path"));
            assert_ne!(connection_failure(raw, "windows").connection_issue.as_deref(), Some("hid-access-blocked"));
        }
        for raw in ["device removed", "handshake timeout", "not permitted", "hid_open_path: disconnected"] {
            assert_ne!(connection_failure(raw, "macos").connection_issue.as_deref(), Some("hid-access-blocked"));
        }
        assert!(Status::default().connection_issue.is_none());
    }

    #[test]
    fn connection_errors_have_chinese_copy_even_for_unknown_driver_text() {
        let cases = [
            ("hidapi error: IOHIDDeviceSetReport failed: (0xE00002D8) (iokit/common) not ready", "device-not-ready"),
            ("device removed", "device-disconnected"),
            ("HID request timed out", "device-timeout"),
            ("设备响应超时", "device-timeout"),
            ("Unrecognized driver failure 123 with private/path", "connection-failed"),
            ("连接失败：unknown backend response", "connection-failed"),
        ];
        for (raw, expected) in cases {
            for os in ["macos", "windows"] {
                let status = connection_failure(raw, os);
                assert_eq!(status.connection_issue.as_deref(), Some(expected));
                assert_eq!(status.connection_details.as_deref(), Some(raw));
                assert!(!status.reason.contains(raw));
                assert!(!status.reason.chars().any(|c| c.is_ascii_alphabetic()));
                assert!(status.reason.contains("自动重连"));
            }
        }
    }
    #[test]
    fn driver_failures_in_secondary_status_fields_are_not_user_copy() {
        let raw = "hidapi error: IOHIDDeviceSetReport failed: 0xE00002D8 not ready";
        let mut status = Status { reason: raw.into(), last_action: Some(raw.into()), ..Status::default() };
        sanitize_status(&mut status);
        assert!(status.reason.contains("设备暂未准备好"));
        assert_eq!(status.last_action.as_deref(), Some("设备暂未完成操作，请检查连接后重试。"));
        assert_eq!(status.connection_details.as_deref(), Some(raw));
        let clean=status.reason.clone(); sanitize_status(&mut status); assert_eq!(status.reason,clean);
    }

    // 在 Mac 构建测试时直接检查 HIDAPI 全局策略，无需打开设备或发送报告。
    #[cfg(target_os = "macos")]
    #[test]
    fn mac_hid_is_shared_after_initialization_and_reinitialization() {
        extern "C" { fn hid_darwin_get_open_exclusive() -> std::ffi::c_int; }
        for _ in 0..2 {
            let api = HidApi::new().expect("初始化 HIDAPI");
            assert_eq!(unsafe { hid_darwin_get_open_exclusive() }, 0);
            drop(api);
        }
    }
}

#[cfg(test)]
mod hardware_tests {
    use super::*;

    fn hello(link: &mut Link) -> Result<Value, String> {
        link.write(&format!("AMHELLO\t{}", link.token))?;
        let until = Instant::now() + Duration::from_secs(3);
        while Instant::now() < until {
            if let Some(line) = link.read()? {
                if let Some(json) = line.strip_prefix("AMHELLO\t") {
                    let v: Value = serde_json::from_str(json).map_err(|e| e.to_string())?;
                    assert_eq!(v["session"], link.token);
                    assert_eq!(v["protocol"], "ai-micro-agent-v1");
                    return Ok(v);
                }
            }
        }
        Err("握手超时".into())
    }

    // 实机回归要求预先准备第一层 Codex、第二层通用会话。只切层、读回和显示测试灯。
    #[test]
    #[ignore = "需指定目标通道、序列号或蓝牙设备的测试布局 CRC，并断开日常 Studio"]
    fn unified_lights_hardware() -> Result<(), String> {
        let bluetooth = match std::env::var("AI_MICRO_TEST_TRANSPORT").as_deref() {
            Ok("bluetooth") => true,
            Ok("usb") => false,
            _ => return Err("必须选择测试通道".into()),
        };
        let crc = std::env::var("AI_MICRO_TEST_CRC").map_err(|_| "缺少测试布局 CRC")?
            .parse::<u32>().map_err(|_| "测试布局 CRC 无效")?;
        let serial = std::env::var("AI_MICRO_TEST_SERIAL").ok();
        let api = HidApi::new().map_err(|e| e.to_string())?;
        let matches: Vec<_> = api.device_list().filter(|d| {
            d.vendor_id() == 0x303a && d.product_id() == 0x8360 && d.usage_page() == 0xff31 && d.usage() == 1
                && if bluetooth { matches!(d.bus_type(), BusType::Bluetooth) }
                   else { matches!(d.bus_type(), BusType::Usb) && serial.is_some() && d.serial_number() == serial.as_deref() }
        }).collect();
        if matches.len() != 1 { return Err("没有唯一的目标设备".into()); }
        let mut link = Link {
            #[cfg(target_os = "windows")]
            inbox: hid_inbox::Inbox::open(matches[0].open_device(&api).map_err(|e| e.to_string())?)?,
            #[cfg(not(target_os = "windows"))]
            device: matches[0].open_device(&api).map_err(|e| e.to_string())?,
            #[cfg(target_os = "windows")]
            writer: crate::windows_hid::Writer::open(matches[0].path(), bluetooth)?,
            bluetooth,
            token: uuid::Uuid::new_v4().simple().to_string(),
            sequence: 0,
            input_sequence: 0, web_requested: None,
            received: Instant::now(),
            #[cfg(not(target_os = "windows"))]
            decoder: Decoder::default(),
            events: VecDeque::new(),
        };
        fn state(link: &mut Link) -> Result<Value, String> {
            let line = link.request("AMSTATUS", None)?;
            serde_json::from_str(line.split_once('\t').ok_or("状态格式无效")?.1).map_err(|e| e.to_string())
        }
        let first = state(&mut link)?;
        assert_eq!(first["configCrc"], crc);
        assert_eq!(first["online"], false);
        assert_eq!(first["layer"], 1);
        let h = hello(&mut link)?;
        let caps = h["capabilities"].as_array().unwrap();
        assert!(caps.iter().any(|v| v == "session-lights-v1"));
        assert!(caps.iter().any(|v| v == "layer-check-v1"));
        let service = layers::Service::default();
        let mut layers = layers::Connection::open(&mut link, &service)?;
        assert_eq!(layers.layout.layers.len(), 2);
        assert!(layers.layout.layers[1].sessions);
        link.send("AMLAYER", &format!("2:{}", layers.device.epoch))?;
        assert_eq!(link.layer_epoch()?, 0);
        layers.resync(&mut link, &service)?;
        assert_eq!(layers.device.layer, 2);
        let probe = layers::LayerProbe::negotiate(bluetooth, caps);
        let mut lights = SessionLighting::default();
        let start = Instant::now();
        lights.sync("240000", 2, false, true, |v,p| link.send(v,p))?;
        let mut last = start;
        let mut beats = 0;
        let mut full = vec![];
        let mut short = vec![];
        for n in 0..30 {
            let tick = Instant::now();
            if tick.duration_since(last) >= DEVICE_REFRESH {
                lights.sync("240000", 2, true, true, |v,p| {
                    assert_eq!(v, "AMHEARTBEAT");
                    beats += 1;
                    link.send(v,p)
                })?;
                last = tick;
            }
            let t = Instant::now();
            assert_eq!(link.layer_epoch()?, layers.device.epoch);
            short.push(t.elapsed().as_micros());
            if n % 2 == 0 {
                let t = Instant::now();
                let v = state(&mut link)?;
                full.push(t.elapsed().as_micros());
                assert_eq!(v["states"], "240000");
                assert_eq!(v["selectedSlot"], 2);
            }
            std::thread::sleep(Duration::from_millis(200).saturating_sub(tick.elapsed()));
        }
        println!("full_us={full:?} short_us={short:?} heartbeats={beats} duration_ms={}",start.elapsed().as_millis());
        assert!(beats >= 4);
        assert!(probe.matches(&mut link, &layers.device)?);
        lights.sync("210000", 1, false, true, |v,p| link.send(v,p))?;
        let v = state(&mut link)?;
        assert_eq!(v["states"], "210000");
        assert_eq!(v["selectedSlot"], 1);
        println!("change={}/{} input_events={}",v["states"],v["selectedSlot"],link.events.len());
        link.send("AMLAYER", &format!("1:{}", layers.device.epoch))?;
        assert!(!probe.matches(&mut link, &layers.device)?);
        layers.resync(&mut link, &service)?;
        assert_eq!(layers.device.layer, 1);
        assert_eq!(state(&mut link)?["selectedSlot"], 0);
        link.send("AMBYE", "")
    }

    // 默认跳过。必须明确给出设备序列号并退出上位机后单独运行；不发送字符或组合键。
    #[test]
    #[ignore = "仅适用支持 AMTEST 的旧诊断固件，通用 0.2.18 不提供此命令"]
    fn hid_device_protocol_smoke() -> Result<(), String> {
        let serial = std::env::var("AI_MICRO_TEST_SERIAL").map_err(|_| "必须指定测试设备序列号")?;
        let bluetooth = match std::env::var("AI_MICRO_TEST_TRANSPORT").as_deref() {
            Ok("bluetooth") => true,
            Ok("usb") | Err(_) => false,
            _ => return Err("测试通道必须为 usb 或 bluetooth".into()),
        };
        let api = HidApi::new().map_err(|e| e.to_string())?;
        for d in api.device_list().filter(|d| d.vendor_id() == 0x303a && d.product_id() == 0x8360 && d.usage_page() == 0xff31) {
            println!("TEST_HID serial={:?} bus={:?} usage={}", d.serial_number(), d.bus_type(), d.usage());
        }
        let matches: Vec<_> = api
            .device_list()
            .filter(|d| {
                d.vendor_id() == 0x303a
                    && d.product_id() == 0x8360
                    && d.usage_page() == 0xff31
                    && d.usage() == 1
                    && if bluetooth { matches!(d.bus_type(), BusType::Bluetooth) } else { matches!(d.bus_type(), BusType::Usb) }
                    && d.serial_number() == Some(serial.as_str())
            })
            .collect();
        assert_eq!(matches.len(), 1, "未找到唯一的目标 HID 设备");
        let mut link = Link {
            #[cfg(target_os = "windows")]
            inbox: hid_inbox::Inbox::open(matches[0].open_device(&api).map_err(|e| e.to_string())?)?,
            #[cfg(not(target_os = "windows"))]
            device: matches[0].open_device(&api).map_err(|e| e.to_string())?,
            #[cfg(target_os = "windows")]
            writer: crate::windows_hid::Writer::open(matches[0].path(), bluetooth)?,
            bluetooth,
            token: uuid::Uuid::new_v4().simple().to_string(),
            sequence: 0,
            input_sequence: 0, web_requested: None,
            received: Instant::now(),
            #[cfg(not(target_os = "windows"))]
            decoder: Decoder::default(),
            events: VecDeque::new(),
        };
        fn status(link: &mut Link) -> Result<Value, String> {
            let line = link.request("MKSTATUS", None)?;
            serde_json::from_str(line.split_once('\t').ok_or("状态格式无效")?.1)
                .map_err(|e| e.to_string())
        }
        let identity = hello(&mut link)?;
        let expected_serial = if bluetooth {
            std::env::var("AI_MICRO_TEST_DEVICE_SERIAL").map_err(|_| "蓝牙测试必须指定固件设备序列号")?
        } else { serial.clone() };
        assert_eq!(status(&mut link)?["serial"], expected_serial, "固件设备身份不匹配");
        link.request("AMFRAME", Some("111111"))?;
        link.request("AMKEYMODE", Some("shortcuts"))?;
        let mode = link.request("AMSTATUS", None)?;
        assert!(mode.contains("\"keyMode\":\"shortcuts\""));
        let before = status(&mut link)?;
        let mut ids: Vec<String> = (1..=13).map(|i| format!("K{i:02}")).collect();
        ids.extend(
            [
                "ENC_CW",
                "ENC_CCW",
                "ENC_PRESS",
                "JOY_UP",
                "JOY_DOWN",
                "JOY_LEFT",
                "JOY_RIGHT",
                "TOUCH",
            ]
            .map(str::to_owned),
        );
        let mut latency = vec![];
        for id in &ids {
            for down in [true, false] {
                let started = Instant::now();
                link.write(&format!("AMTEST\t{}\t{id}\t{}", link.token, u8::from(down)))?;
                let until = Instant::now() + Duration::from_millis(800);
                let mut ack = false;
                while Instant::now() < until {
                    if let Some(line) = link.read()? {
                        if line == "MKACK\tAMTEST" {
                            ack = true;
                            break;
                        }
                        link.receive_event(&line)?;
                    }
                }
                assert!(ack, "模拟事件未确认：{id}");
                let event = link.events.pop_front().expect("设备没有返回输入事件");
                assert_eq!(event.value["id"], id.as_str());
                assert_eq!(event.value["pressed"], down);
                assert!(link.events.is_empty());
                latency.push(started.elapsed().as_micros());
            }
            link.request("AMFRAME", Some("111111"))?;
        }
        // 只提交全释放报告，检查设备确认，不向桌面输入文字。
        link.request("AMREPORT", Some("00000000000000"))?;
        link.request("AMCOMPLETE", Some("1"))?;
        let after = status(&mut link)?;
        assert_eq!(
            after["completionEvents"].as_u64(),
            before["completionEvents"].as_u64().map(|v| v + 1)
        );
        if before["buzzerEnabled"] == true {
            assert_eq!(
                after["completionSounds"].as_u64(),
                before["completionSounds"].as_u64().map(|v| v + 1)
            );
        }
        assert_eq!(after["queueOverflows"], before["queueOverflows"]);
        // 停止心跳后必须离线；重握手换 nonce，按键序号重新开始。
        std::thread::sleep(Duration::from_millis(3300));
        let offline = link.request("AMSTATUS", None)?;
        assert!(offline.contains("\"online\":false"));
        link.token = uuid::Uuid::new_v4().simple().to_string();
        link.sequence = 0;
        link.input_sequence = 0;
        link.events.clear();
        hello(&mut link)?;
        link.request("AMFRAME", Some("111111"))?;
        link.request("AMKEYMODE", Some("sessions"))?;
        assert!(link
            .request("AMSTATUS", None)?
            .contains("\"keyMode\":\"sessions\""));
        link.release();
        link.request("AMBYE", Some(""))?;
        latency.sort_unstable();
        println!(
            "DEVICE_SMOKE {}",
            serde_json::json!({"bluetooth":bluetooth,"identity":identity,"inputEvents":latency.len(),"latencyMedianUs":latency[latency.len()/2],"latencyMaxUs":latency.last(),"before":before,"after":after,"watchdogOffline":true,"newSession":true,"sessionModeRestored":true,"noDesktopKeyInjection":true})
        );
        Ok(())
    }
}
