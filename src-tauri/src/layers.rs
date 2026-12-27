//! 分层模式的配置及传输。唯一 HID 会话线程串行读写，界面只看设备确认过的快照。
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::{
    collections::{BTreeMap, HashSet},
    sync::{
        atomic::{AtomicBool, Ordering},
        mpsc, Mutex,
    },
    time::{Duration, Instant},
};
use tauri::Manager;

type Result<T> = std::result::Result<T, String>;
const LIMIT: usize = 32 * 1024;
const LEGACY_LIMIT: usize = 12 * 1024;
const FILE_LIMIT: usize = 256 * 1024;
pub mod cli;
mod compact;
use compact::Hints;
#[cfg(test)]
mod contract;
mod preview;
pub(crate) mod preferences;
pub mod reset;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
pub struct Layout {
    pub v: u8,
    pub brightness: u8,
    pub follow: bool,
    pub remind: bool,
    pub layers: Vec<Layer>,
}
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
pub struct Layer {
    pub name: String,
    pub agent: String,
    pub enabled: bool,
    pub sessions: bool,
    pub color: String,
    pub keys: BTreeMap<String, Vec<Value>>,
}
impl Default for Layout {
    fn default() -> Self {
        Self {
            v: 1,
            brightness: 86,
            follow: false,
            remind: true,
            layers: vec![Layer {
                name: "Codex".into(),
                agent: "codex-desktop".into(),
                enabled: true,
                sessions: true,
                color: "#FFFFFF".into(),
                keys: Default::default(),
            }],
        }
    }
}

fn key_id(id: &str) -> bool {
    if matches!(
        id,
        "ENC_CW" | "ENC_CCW" | "ENC_PRESS" | "JOY_UP" | "JOY_DOWN" | "JOY_LEFT" | "JOY_RIGHT"
    ) {
        return true;
    }
    let (key, gesture) = id.split_once(':').map_or((id, None), |(a, b)| (a, Some(b)));
    matches!(gesture, None | Some("double" | "hold")) && (1..=13).any(|i| key == format!("K{i:02}"))
}
fn chord(text: &str) -> bool {
    if text.len() != 14 || !text.bytes().all(|c| c.is_ascii_hexdigit()) || text == "00000000000000"
    {
        return false;
    }
    static CODES: std::sync::OnceLock<HashSet<u8>> = std::sync::OnceLock::new();
    let codes = CODES.get_or_init(|| {
        let rows: Vec<Value> = serde_json::from_str(include_str!("../../src/keyboard-keys.json"))
            .expect("内置键值目录");
        rows.iter()
            .filter_map(|v| v["usage"].as_u64().map(|n| n as u8))
            .collect()
    });
    let mut used = HashSet::new();
    let mut end = false;
    for i in (2..14).step_by(2) {
        let Ok(n) = u8::from_str_radix(&text[i..i + 2], 16) else {
            return false;
        };
        if n == 0 {
            end = true;
        } else if end || !codes.contains(&n) || !used.insert(n) {
            return false;
        }
    }
    true
}
fn valid_steps(steps: &[Value]) -> bool {
    if let [Value::String(s)] = steps {
        if matches!(s.as_str(), "off" | "vol+" | "vol-" | "mute") || compact::SYSTEM.contains(&s.as_str()) {
            return true;
        }
        if let Some(id) = s.strip_prefix("host:") {
            return id.len() == 36 && uuid::Uuid::parse_str(id).is_ok();
        }
    }
    (1..=16).contains(&steps.len())
        && steps.iter().any(Value::is_string)
        && steps.iter().all(|v| {
            v.as_str().is_some_and(chord) || v.as_u64().is_some_and(|n| (1..=5000).contains(&n))
        })
}
impl Layout {
    fn encode(&self) -> Result<Vec<u8>> {
        self.validated_bytes(false)
    }
    fn validated_bytes(&self, single_file: bool) -> Result<Vec<u8>> {
        if self.v != 1
            || self.brightness > 100
            || !(1..=6).contains(&self.layers.len())
            || (single_file && self.layers.len() != 1)
            || (!single_file && !self.layers[0].enabled)
        {
            return Err("配置格式、亮度或第一层无效".into());
        }
        let mut agents = HashSet::new();
        for layer in &self.layers {
            if layer.name.trim().is_empty()
                || layer.name.len() > 48
                || layer.name.chars().any(char::is_control)
                || layer.color.len() != 7
                || !layer.color.starts_with('#')
                || !layer.color[1..].bytes().all(|c| c.is_ascii_hexdigit())
            {
                return Err("层名称或颜色无效".into());
            }
            if layer.agent.is_empty() {
                if !layer.sessions && (layer.enabled
                        && !layer
                            .keys
                            .values()
                            .any(|s| s.first().is_some_and(|v| v != "off")))
                {
                    return Err("启用的通用层需要分配功能键".into());
                }
            } else if !(matches!(layer.agent.as_str(), "codex-desktop" | "workbuddy" | "claude-desktop")
                || compact::extension(&layer.agent)) || !agents.insert(&layer.agent)
            {
                return Err("应用重复或未适配".into());
            }
            if !layer
                .keys
                .iter()
                .all(|(id, v)| key_id(id) && valid_steps(v))
            {
                return Err("键位、快捷键或宏无效".into());
            }
        }
        let data = serde_json::to_vec(self).map_err(|_| "无法编码布局")?;
        compact::pack(self, &Hints::new())?;
        Ok(data)
    }
    pub fn number(&self, agent: &str) -> Option<u8> {
        self.layers
            .iter()
            .position(|l| l.enabled && !agent.is_empty() && l.agent == agent)
            .map(|i| i as u8 + 1)
    }
    fn at(&self, n: u8) -> Result<&Layer> {
        self.layers
            .get(n.wrapping_sub(1) as usize)
            .filter(|l| l.enabled)
            .ok_or_else(|| "目标层不存在或已停用".into())
    }
}

#[derive(Debug, Clone, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Device {
    #[serde(default)]
    pub channel: Option<u8>,
    #[serde(default)]
    saved_brightness: Option<u8>,
    pub layer: u8,
    pub epoch: u32,
    pub generation: u32,
    #[serde(default)]
    layout_codec: u8,
    #[serde(default)]
    system_actions: u8,
    #[serde(default)]
    agent_layers: u8,
    config_size: usize,
    config_crc: u32,
    pub synced: bool,
}
impl Device {
    pub fn parse(line: &str) -> Result<Self> {
        let json = line.strip_prefix("AMSTATUS\t").ok_or("缺少设备状态")?;
        let info: Self =
            serde_json::from_str(json).map_err(|_| "当前设备不支持分层。请先导出旧版键位，保留原软件，再检查固件更新。")?;
        if info.channel.is_some_and(|n| !(1..=3).contains(&n))
            || info.saved_brightness.is_some_and(|n| n>100)
            || info.channel.is_some()!=info.saved_brightness.is_some()
            || !(1..=6).contains(&info.layer)
            || info.config_size > LIMIT
            || info.layout_codec > 2
            || (info.layout_codec != 2 && info.config_size > LEGACY_LIMIT)
            || (info.config_size == 0 && info.config_crc != 0)
        {
            return Err("设备报告的分层信息异常".into());
        }
        Ok(info)
    }
    fn same_layout(&self, other: &Self) -> bool {
        self.channel == other.channel && self.saved_brightness == other.saved_brightness &&
        (self.generation, self.config_crc, self.config_size)
            == (other.generation, other.config_crc, other.config_size)
    }
    pub fn accepts(&self, event: &Value) -> bool {
        self.synced
            && event["layer"] == self.layer
            && event["epoch"] == self.epoch
            && event["generation"] == self.generation
    }
}
// 旧蓝牙固件需要读取整份状态，降低频率。应用跟随仍按原来的 200ms 检查。
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum LayerProbe {
    LegacyUsb,
    LegacyBle,
    Compact,
}
impl LayerProbe {
    pub fn negotiate(bluetooth: bool, caps: &[Value]) -> Self {
        if caps.iter().any(|v| v == "layer-check-v1") { Self::Compact }
        else if bluetooth { Self::LegacyBle }
        else { Self::LegacyUsb }
    }
    fn interval(self) -> Duration {
        Duration::from_millis(if self == Self::LegacyBle { 600 } else { 200 })
    }
    pub fn matches(self, port: &mut impl Port, device: &Device) -> Result<bool> {
        if self == Self::Compact {
            let epoch = port.layer_epoch()?;
            return Ok(device.synced && epoch != 0 && epoch == device.epoch);
        }
        Ok(port.status()? == *device)
    }
}
pub fn parse_layer_epoch(line: &str) -> Result<u32> {
    let hex = line.strip_prefix("AMCHK\t")
        .filter(|s| s.len() == 8 && s.bytes().all(|b| b.is_ascii_hexdigit()))
        .ok_or("层代次应答无效")?;
    u32::from_str_radix(hex, 16).map_err(|_| "层代次应答无效".into())
}
pub trait Port {
    fn layer_epoch(&mut self) -> Result<u32> { Err("设备不支持简短切层查询".into()) }
    fn status(&mut self) -> Result<Device>;
    fn ble_status(&mut self) -> Result<String> { Err("当前连接不支持蓝牙设备设置".into()) }
    fn read_part(&mut self, offset: usize) -> Result<Vec<u8>>;
    fn send(&mut self, verb: &str, payload: &str) -> Result<()>;
}
pub fn decode_chunk(line: &str, sequence: u32, offset: usize) -> Result<Vec<u8>> {
    let hex = line
        .strip_prefix(&format!("AMDATA\t{sequence}\t{offset}\t"))
        .ok_or("分层配置读回顺序不一致")?;
    if hex.is_empty() || hex.len() > 512 || hex.len() % 2 != 0 || !hex.is_ascii() {
        return Err("配置块长度无效".into());
    }
    (0..hex.len())
        .step_by(2)
        .map(|i| u8::from_str_radix(&hex[i..i + 2], 16).map_err(|_| "配置数据不是十六进制".into()))
        .collect()
}
fn read_config(port: &mut impl Port, status: &Device) -> Result<(Layout, Hints)> {
    let (mut layout,hints)=read_stored_layout(port,status)?;
    // 布局内亮度是该通道上次提交时的值，三个通道共用最新一次保存的亮度。
    if let Some(level)=status.saved_brightness {layout.brightness=level;}
    Ok((layout,hints))
}
fn read_stored_layout(port: &mut impl Port, status: &Device) -> Result<(Layout, Hints)> {
    if status.config_size == 0 {
        return Ok((Layout::default(), Hints::new()));
    }
    let mut bytes = Vec::with_capacity(status.config_size);
    while bytes.len() < status.config_size {
        let part = port.read_part(bytes.len())?;
        if part.len() != (status.config_size - bytes.len()).min(256) {
            return Err("配置块不完整".into());
        }
        bytes.extend_from_slice(&part);
    }
    if crc32fast::hash(&bytes) != status.config_crc {
        return Err("配置读回校验失败".into());
    }
    if status.layout_codec == 2 && bytes.starts_with(b"AML2") {
        return compact::unpack(&bytes);
    }
    let layout: Layout = serde_json::from_slice(&bytes).map_err(|_| "设备上的布局版本不兼容")?;
    layout.encode()?;
    Ok((layout, Hints::new()))
}
fn transfer(port: &mut impl Port, status: &Device, next: &Layout, hints: &Hints) -> Result<()> {
    use std::fmt::Write;
    let json = next.encode()?;
    if status.agent_layers != 1 && next.layers.iter().any(|l|
        compact::extension(&l.agent) || (l.agent.is_empty() && l.sessions)) {
        return Err("请先更新键盘固件，当前版本不支持扩展 Agent 会话层。".into());
    }
    if status.system_actions != 1 && next.layers.iter().any(|l| l.keys.values().any(|a|
        a.first().and_then(Value::as_str).is_some_and(|id| compact::SYSTEM.contains(&id)))) {
        return Err("新系统动作需要新版固件，请先更新键盘固件。".into());
    }
    let bytes = if status.layout_codec == 2 {
        compact::pack(next, hints)?
    } else if json.len() <= LEGACY_LIMIT {
        json
    } else {
        return Err("当前固件仅支持 12 KiB，请先导出配置并更新固件，或减少宏步骤。".into());
    };
    let crc = crc32fast::hash(&bytes);
    let prefix=status.channel.map(|n|format!("{n}:")).unwrap_or_default();
    port.send("AMBEGIN", &format!("{prefix}{}:{}:{crc}", status.generation, bytes.len()))?;
    for (n, chunk) in bytes.chunks(32).enumerate() {
        let mut payload = format!("{}:", n * 32);
        for byte in chunk {
            write!(&mut payload, "{byte:02X}").unwrap();
        }
        port.send("AMCHUNK", &payload)?;
    }
    port.send("AMCOMMIT", "")?;
    let check = port.status()?;
    if check.channel != status.channel
        || check.saved_brightness.is_some_and(|value| value!=next.brightness)
        || check.config_size != bytes.len()
        || check.config_crc != crc
        || check.generation == status.generation
    {
        return Err("设备未确认新布局，请重新读取".into());
    }
    Ok(())
}
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Snapshot {
    // 只用于单次请求的返回值，不进入布局、备份或轮询快照。
    #[serde(skip)]
    preference: Option<crate::device_volume::Volume>,
    #[serde(skip_serializing_if="Option::is_none")]
    channel: Option<u8>,
    #[serde(skip)]
    factory_empty: bool,
    #[serde(skip)]
    capabilities: (u8,u8),
    connected: bool,
    layout: Layout,
    layer: u8,
    epoch: u32,
    generation: u64,
    message: String,
}
impl Default for Snapshot {
    fn default() -> Self {
        Self {
            preference: None,
            channel: None,
            factory_empty: false,
            capabilities: (0,0),
            connected: false,
            layout: Layout::default(),
            layer: 1,
            epoch: 0,
            generation: 0,
            message: "未连接键盘，可离线编辑".into(),
        }
    }
}
enum Change {
    Preference(String, preferences::Action),
    Write(Layout, Hints),
    Select(u8),
}
struct Request {
    change: Change,
    generation: u64,
    epoch: u32,
    created: Instant,
    reply: mpsc::Sender<Result<Snapshot>>,
}
#[derive(Default)]
pub struct Service {
    pub started: AtomicBool,
    pub cli_id: Mutex<String>,
    paused: AtomicBool,
    // 由唯一的设备线程在 AMBYE 和释放 HID 句柄后确认断开。
    release: Mutex<Option<(&'static str, mpsc::Sender<()>)>>,
    preview: Mutex<preview::Preview>,
    snapshot: Mutex<Snapshot>,
    pending: Mutex<Option<Request>>,
    busy: AtomicBool,
}
impl Service {
    pub fn paused(&self) -> bool {
        self.paused.load(Ordering::Acquire)
    }
    pub fn pause(&self, reason: &'static str) -> Result<mpsc::Receiver<()>> {
        let mut pending = self.release.lock().map_err(|_| "连接服务不可用")?;
        if !self.get()?.connected {
            return Err("键盘已断开".into());
        }
        if crate::updates::is_busy() || self.busy.swap(true, Ordering::AcqRel) {
            return Err("设备正在操作，请完成后再断开".into());
        }
        let (tx, rx) = mpsc::channel();
        *pending = Some((reason, tx));
        self.paused.store(true, Ordering::Release);
        Ok(rx)
    }
    pub fn finish_pause(&self) {
        if let Ok(mut pending) = self.release.lock() {
            if let Some((reason, tx)) = pending.take() {
                self.offline(reason);
                self.busy.store(false, Ordering::Release);
                let _ = tx.send(());
            }
        }
    }
    fn resume(&self) -> Result<()> {
        let pending = self.release.lock().map_err(|_| "连接服务不可用")?;
        if pending.is_some() { return Err("正在断开连接，请稍后重试".into()); }
        if self.paused() {
            self.offline("正在查找键盘…");
            self.paused.store(false, Ordering::Release);
        }
        Ok(())
    }
    // 仅给编辑窗口返回离线预览，不更改控制协议使用的真实快照。
    fn for_editor(&self, app: &tauri::AppHandle) -> Result<Snapshot> {
        let snapshot = self.get()?;
        if let (Ok(path), Ok(mut preview)) = (app.path().app_config_dir(), self.preview.lock()) {
            return Ok(preview.display(snapshot, &path));
        }
        Ok(snapshot)
    }
    fn get(&self) -> Result<Snapshot> {
        Ok(self.snapshot.lock().map_err(|_| "布局服务不可用")?.clone())
    }
    pub fn current(&self) -> Option<String> {
        let s = self.snapshot.lock().ok()?;
        if !s.connected {
            return None;
        }
        let agent = &s.layout.at(s.layer).ok()?.agent;
        (!agent.is_empty()).then(|| agent.clone())
    }
    pub fn live(&self, epoch: u32, generation: u64) -> bool {
        self.snapshot
            .lock()
            .is_ok_and(|s| s.connected && s.epoch == epoch && s.generation == generation)
    }
    pub fn offline(&self, why: &str) {
        if let Ok(mut s) = self.snapshot.lock() {
            s.connected = false;
            s.message = why.into();
        }
        if let Ok(mut q) = self.pending.lock() {
            if let Some(r) = q.take() {
                let _ = r.reply.send(Err(why.into()));
            }
        }
    }
    fn submit(
        &self,
        change: Change,
        generation: Option<u64>,
        epoch: Option<u32>,
    ) -> Result<Snapshot> {
        if self.busy.swap(true, Ordering::AcqRel) {
            return Err("上一项设备操作尚未完成".into());
        }
        let result = (|| {
            let (tx, rx) = mpsc::channel();
            {
                let mut pending = self.pending.lock().map_err(|_| "设备服务不可用")?;
                let s = self.get()?;
                if !s.connected {
                    return Err("请先连接使用分层固件的键盘".into());
                }
                if generation.is_some_and(|g| g != s.generation)
                    || epoch.is_some_and(|e| e != s.epoch)
                {
                    return Err("键盘已经变化，请重新核对布局".into());
                }
                if pending.is_some() {
                    return Err("设备忙，请稍后重试".into());
                }
                *pending = Some(Request {
                    change,
                    generation: s.generation,
                    epoch: s.epoch,
                    created: Instant::now(),
                    reply: tx,
                });
            }
            rx.recv_timeout(Duration::from_secs(90))
                .map_err(|_| "请求中断或超时，请核对设备实际配置")?
        })();
        self.busy.store(false, Ordering::Release);
        result
    }
}

// 系统保存窗口仅返回用户选择的目标。渲染进程不能传入文件路径或导出任意本机数据。
fn export_bytes(json: &str) -> Result<(&'static str, Vec<u8>)> {
    if json.len() > FILE_LIMIT {
        return Err("配置文件过大".into());
    }
    let doc: Value = serde_json::from_str(json).map_err(|_| "导出内容不是 JSON")?;
    if !doc.as_object().is_some_and(|obj| obj.len() == 5)
        || doc["device"] != "AI Micro"
        || doc["version"] != 1
        || doc["platform"] != std::env::consts::OS
    {
        return Err("导出文件信息无效".into());
    }
    let name = match doc["kind"].as_str() {
        Some("backup") => {
            let layout: Layout =
                serde_json::from_value(doc["content"].clone()).map_err(|_| "整机配置无效")?;
            layout.encode()?;
            "AI-Micro-backup.json"
        }
        Some("layer") => {
            let layer: Layer =
                serde_json::from_value(doc["content"].clone()).map_err(|_| "单层布局无效")?;
            // 允许导出暂未启用的单层，不把它误当作完整设备的首层。
            Layout {
                layers: vec![layer],
                ..Layout::default()
            }
            .validated_bytes(true)?;
            "AI-Micro-layer.json"
        }
        _ => return Err("无法识别的导出类型".into()),
    };
    Ok((
        name,
        serde_json::to_vec_pretty(&doc).map_err(|_| "导出失败")?,
    ))
}
#[tauri::command]
pub async fn export_layers_file(app: tauri::AppHandle, json: String) -> Result<bool> {
    use std::io::Write;
    use tauri_plugin_dialog::DialogExt;
    let (name, bytes) = export_bytes(&json)?;
    tauri::async_runtime::spawn_blocking(move || {
        let mut dialog = app
            .dialog()
            .file()
            .set_title("Save AI Micro Layout")
            .add_filter("JSON Config", &["json"])
            .set_file_name(name);
        if let Some(window) = app.get_webview_window("main") {
            dialog = dialog.set_parent(&window);
        }
        let Some(chosen) = dialog.blocking_save_file() else {
            return Ok(false);
        };
        let path = chosen.into_path().map_err(|_| "请选择本地文件")?;
        if !path
            .extension()
            .is_some_and(|x| x.eq_ignore_ascii_case("json"))
        {
            return Err("请使用 .json 扩展名".into());
        }
        let dir = path.parent().ok_or("找不到保存目录")?;
        let mut temp = tempfile::NamedTempFile::new_in(dir).map_err(|_| "无法写入保存目录")?;
        temp.write_all(&bytes)
            .and_then(|_| temp.as_file().sync_all())
            .map_err(|_| "无法写入布局文件")?;
        temp.persist(&path)
            .map_err(|_| "无法保存文件，请确认文件未被占用")?;
        Ok(true)
    })
    .await
    .map_err(|_| "文件保存未完成")?
}

#[tauri::command]
pub fn get_layers(state: tauri::State<Service>, app: tauri::AppHandle) -> Result<Snapshot> {
    let result = state.for_editor(&app)?;
    // 仅用于独立可执行文件的离线启动验收。主界面完成配置读取、状态读取和布局渲染后才发起此请求。
    if std::env::args().any(|s| s == "--layers-offline-check") {
        std::thread::spawn(move || {
            std::thread::sleep(Duration::from_millis(450));
            app.exit(0);
        });
    }
    Ok(result)
}
#[tauri::command]
pub fn connect_layers(app: tauri::AppHandle) -> Result<Snapshot> {
    if std::env::args().any(|s| s == "--layers-offline-check") {
        return Err("离线检查不连接设备".into());
    }
    let service = app.state::<Service>();
    service.resume()?;
    if !service.started.swap(true, Ordering::AcqRel) {
        service.offline("正在查找使用分层固件的键盘…");
        crate::device::start(app.clone());
        crate::workbuddy_sessions::start(app.clone());
        crate::claude_sessions::start(app.clone());
    }
    service.for_editor(&app)
}
#[tauri::command]
pub async fn disconnect_layers(app: tauri::AppHandle) -> Result<Snapshot> {
    tauri::async_runtime::spawn_blocking(move || {
        let service = app.state::<Service>();
        service.pause("已断开连接，可离线编辑")?
            .recv_timeout(Duration::from_secs(12))
            .map_err(|_| "设备还在断开中，请稍后查看连接状态")?;
        service.for_editor(&app)
    }).await.map_err(|_| "断开任务已结束")?
}
#[tauri::command]
pub async fn write_layers(
    layout: Layout,
    generation: u64,
    app: tauri::AppHandle,
) -> Result<Snapshot> {
    layout.encode()?;
    tauri::async_runtime::spawn_blocking(move || {
        let hints = crate::layer_actions::host_hints(&app)?;
        app.state::<Service>()
            .submit(Change::Write(layout, hints), Some(generation), None)
    })
    .await
    .map_err(|_| "写入任务已结束")?
}
#[tauri::command]
pub async fn select_layer(layer: u8, epoch: u32, app: tauri::AppHandle) -> Result<Snapshot> {
    tauri::async_runtime::spawn_blocking(move || {
        app.state::<Service>()
            .submit(Change::Select(layer), None, Some(epoch))
    })
    .await
    .map_err(|_| "切层任务已结束")?
}

// 屏幕上的 generation 是当前连接的草稿基线。设备重连时，即使设备版本数值碰巧相同也要作废。
pub struct Connection {
    hints: Hints,
    pub device: Device,
    pub layout: Layout,
    pub generation: u64,
    poll_at: Instant,
    probe_at: Instant,
    awareness: crate::layer_awareness::Awareness,
}
impl Connection {
    pub fn open(port: &mut impl Port, service: &Service) -> Result<Self> {
        let device = port.status()?;
        let (layout, hints) = read_config(port, &device)?;
        let mut c = Self {
            device,
            layout,
            hints,
            generation: 0,
            poll_at: Instant::now(),
            probe_at: Instant::now(),
            awareness: Default::default(),
        };
        c.sync(port, service, true)?;
        Ok(c)
    }
    fn sync(&mut self, port: &mut impl Port, service: &Service, changed: bool) -> Result<Snapshot> {
        let active = self.layout.at(self.device.layer)?;
        port.send(
            "AMSYNC",
            &format!("{}:{}", self.device.layer, self.device.epoch),
        )?;
        let current = port.status()?;
        self.device.synced = true;
        self.probe_at = Instant::now();
        self.awareness.reset_foreground();
        if current != self.device {
            return Err(crate::protocol::LAYER_CHANGED.into());
        }
        let mut s = service.snapshot.lock().map_err(|_| "无法更新设备状态")?;
        if changed {
            self.generation = s.generation.wrapping_add(1);
        }
        *s = Snapshot {
            preference: None,
            capabilities: (self.device.layout_codec,self.device.system_actions),
            channel: self.device.channel,
            factory_empty: self.device.config_size == 0 && self.device.generation == 0,
            layout: self.layout.clone(),
            layer: self.device.layer,
            connected: true,
            epoch: self.device.epoch,
            generation: self.generation,
            message: format!("第 {} 层 · {}", self.device.layer, active.name),
        };
        Ok(s.clone())
    }
    // 触摸切层可能正好发生在状态查询和下一个灯帧之间。只接管新层，不重试前一层的业务命令。
    pub fn resync(&mut self, port: &mut impl Port, service: &Service) -> Result<()> {
        let current = port.status()?;
        let changed = !current.same_layout(&self.device);
        if changed {
            (self.layout, self.hints) = read_config(port, &current)?;
        }
        self.device = current;
        self.sync(port, service, changed)?;
        self.poll_at = Instant::now();
        Ok(())
    }
    pub fn active(&self) -> &Layer {
        &self.layout.layers[self.device.layer as usize - 1]
    }
    fn activate(
        &mut self,
        port: &mut impl Port,
        service: &Service,
        target: u8,
    ) -> Result<Snapshot> {
        self.layout.at(target)?;
        if target == self.device.layer {
            return service.get();
        }
        port.send("AMLAYER", &format!("{target}:{}", self.device.epoch))?;
        let next = port.status()?;
        if next.layer != target
            || next.epoch == self.device.epoch
            || !next.same_layout(&self.device)
        {
            return Err("未确认目标层，请重新核对".into());
        }
        self.device = next;
        self.sync(port, service, false)
    }
    fn update(
        &mut self,
        port: &mut impl Port,
        service: &Service,
        change: Change,
    ) -> Result<Snapshot> {
        match change {
            Change::Preference(id, action) => {
                let mut reply = service.get()?;
                if *service.cli_id.lock().map_err(|_|"无法确认键盘身份")? != id || !reply.connected {
                    return Err("键盘已变化，请重新读取设置".into());
                }
                reply.preference = Some(preferences::exchange(port, &self.device, id, action)?);
                Ok(reply)
            }
            Change::Select(n) => self.activate(port, service, n),
            Change::Write(layout, local) => {
                let mut hints = self.hints.clone();
                hints.extend(local);
                transfer(port, &self.device, &layout, &hints)?;
                let updated=port.status()?;
                if updated.channel!=self.device.channel {return Err("键盘通道已变化，请重新连接".into());}
                self.device = updated;
                (self.layout, self.hints) = read_config(port, &self.device)?;
                if compact::pack(&self.layout, &self.hints)? != compact::pack(&layout, &self.hints)? {
                    return Err("写入后的配置与预览不一致".into());
                }
                self.sync(port, service, true)
            }
        }
    }
    // true 表示立即撤销旧路由。延迟到达的语音、灯帧和审批均不能越过 epoch。
    pub fn poll(
        &mut self,
        port: &mut impl Port,
        app: &tauri::AppHandle,
        held: bool,
        probe: LayerProbe,
    ) -> Result<bool> {
        let service = app.state::<Service>();
        if !held {
            let next = service.pending.lock().map_err(|_| "设备请求不可用")?.take();
            if let Some(req) = next {
                if req.generation != self.generation
                    || req.epoch != self.device.epoch
                    || req.created.elapsed() > Duration::from_secs(5)
                {
                    let _ = req.reply.send(Err("设备状态已变化，请再次确认".into()));
                    return Ok(false);
                }
                if matches!(req.change, Change::Preference(..)) {
                    // 偏好冲突不打断当前 HID 会话，真实断连由常规状态轮询处理。
                    let _ = req.reply.send(self.update(port, &service, req.change));
                    return Ok(false);
                }
                let result = (|| {
                    if port.status()? != self.device {
                        return Err(crate::protocol::LAYER_CHANGED.into());
                    }
                    self.update(port, &service, req.change)
                })();
                let _ = req.reply.send(result.clone());
                result?;
                return Ok(true);
            }
        }
        if self.poll_at.elapsed() < Duration::from_millis(200) {
            return Ok(false);
        }
        self.poll_at = Instant::now();
        if self.probe_at.elapsed() >= probe.interval() {
            self.probe_at = self.poll_at;
            if !probe.matches(port, &self.device)? {
                // 与命令返回 stale_layer 共用恢复路径，先撤销旧事件，再完整回读并同步。
                return Err(crate::protocol::LAYER_CHANGED.into());
            }
        }
        let events = self
            .awareness
            .poll(&app.state::<crate::State>(), self.layout.follow);
        if !held {
            if let Some(n) = events
                .follow
                .and_then(|id| self.layout.number(id))
                .filter(|&n| n != self.device.layer)
            {
                self.activate(port, &service, n)?;
                return Ok(true);
            }
        }
        if self.layout.remind {
            for id in events.completed {
                if let Some(n) = self.layout.number(id).filter(|&n| n != self.device.layer) {
                    port.send("AMFLASH", &self.layout.at(n)?.color[1..])?;
                }
            }
        }
        Ok(false)
    }
}
