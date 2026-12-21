//! 本机 CLI 复用 Studio 已握手的设备线程，不另开 HID 会话、不监听网络端口。
use super::*;
use serde_json::json;
use std::{
    fs,
    io::Write,
    path::{Path, PathBuf},
    time::{SystemTime, UNIX_EPOCH},
};
use tauri::AppHandle;
use uuid::Uuid;
pub mod editor;
mod patch;
mod structure;

#[derive(Default)]
pub struct Control {
    pending: Mutex<Option<editor::Pending>>,
    ready: AtomicBool,
    settings: AtomicBool,
    unsaved: AtomicBool,
    lock: Mutex<()>,
    session: Uuid,
}
impl Control {
    pub fn new() -> Self {
        Self {
            session: Uuid::new_v4(),
            ..Self::default()
        }
    }
}
fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs()
}
fn dir(app: &AppHandle) -> Result<PathBuf> {
    app.path().app_config_dir().map_err(|e| e.to_string())
}
fn atomic(path: &Path, data: &[u8]) -> Result<()> {
    let mut f = tempfile::NamedTempFile::new_in(path.parent().ok_or("配置目录错误")?)
        .map_err(|e| e.to_string())?;
    f.write_all(data)
        .and_then(|_| f.as_file().sync_all())
        .map_err(|e| e.to_string())?;
    f.persist(path).map_err(|e| e.to_string())?;
    Ok(())
}
fn identifier(app: &AppHandle) -> Result<String> {
    let id = app
        .state::<Service>()
        .cli_id
        .lock()
        .map_err(|_| "无法确认键盘身份")?
        .clone();
    if id.is_empty() {
        return Err("无法识别键盘序列号，请通过 USB 连接".into());
    }
    Ok(id)
}
fn device_tag(id: &str) -> String {
    use sha2::{Digest, Sha256};
    format!("{:x}", Sha256::digest(id.as_bytes()))[..16].to_owned()
}
fn version(app: &AppHandle, s: &Snapshot) -> String {
    format!(
        "{}-{}",
        app.state::<Control>().session.simple(),
        s.generation
    )
}
fn guard(app: &AppHandle) -> Result<()> {
    let c = app.state::<Control>();
    if !c.ready.load(Ordering::Acquire)
        || c.unsaved.load(Ordering::Acquire)
        || c.settings.load(Ordering::Acquire)
    {
        return Err("Studio 正在编辑，请用 aimicro editor 查看当前输入，使用 edit 继续草稿".into());
    }
    if crate::updates::is_busy() {
        return Err("正在检查或安装更新，请稍后再试".into());
    }
    Ok(())
}
fn usb(app: &AppHandle, id: &str) -> Result<()> {
    if app
        .state::<crate::State>()
        .status
        .lock()
        .map_err(|_| "设备状态不可用")?
        .transport
        .as_deref()
        != Some("USB HID")
    {
        return Err("请使用 USB 连接键盘".into());
    }
    crate::native_keymap::select_port(
        serialport::available_ports().map_err(|_| "无法枚举 USB 设备")?,
        Some(id),
    )?;
    Ok(())
}
fn check_revision(app: &AppHandle, s: &Snapshot, r: &Value) -> Result<()> {
    if !s.connected || r["revision"] != version(app, s) {
        return Err("连接或配置版本已变化，请先执行 aimicro get".into());
    }
    Ok(())
}
fn execute(app: &AppHandle, r: Value) -> Result<Value> {
    let state = app.state::<Control>();
    let _lock = state.lock.try_lock().map_err(|_| "CLI 正忙")?;
    let service = app.state::<Service>();
    let cmd = r["cmd"].as_str().ok_or("缺少命令")?;
    if cmd == "editor" {
        if crate::updates::is_busy()
            && !matches!(r["op"].as_str(), Some("editor" | "draft" | "diff"))
        {
            return Err("Studio 正在检查或安装更新，请稍后重试".into());
        }
        return editor::request(app, r);
    }
    let mut s = service.get()?;
    if cmd == "status" {
        return Ok(
            // 旧版 Agent 依赖 status.enabled 判断 CLI 是否可用。
            json!({"channel":s.channel.filter(|_|s.connected),"enabled":true,"connected":s.connected,"message":s.message,
        "editing":state.unsaved.load(Ordering::Acquire)||state.settings.load(Ordering::Acquire),
        "version":env!("CARGO_PKG_VERSION")}),
        );
    }
    if cmd == "diagnose" {
        let work = crate::workbuddy_integration(app.state::<crate::State>())?;
        let claude = crate::claude_integration(app.state::<crate::State>())?;
        let state = app.state::<crate::State>();
        let st = state.status.lock().map_err(|_| "状态不可用")?;
        let mut agents = Vec::new();
        for (agent, configured, has_error) in [
            ("workbuddy", work.configured, work.error.is_some()),
            ("claude-desktop", claude.configured, claude.error.is_some()),
        ] {
            let pos = s
                .layout
                .layers
                .iter()
                .position(|layer| layer.agent == agent);
            agents.push(
                json!({"agent":agent,"configured":configured,"hasError":has_error,
                "layer":if s.connected {pos.map(|n|n+1)}else{None},
                "enabled":s.connected&&pos.is_some_and(|n|s.layout.layers[n].enabled)}),
            );
        }
        return Ok(
            json!({"connected":s.connected,"transport":st.transport,"controlReady":st.control_ready,
            "notifications":st.notification_ready,"accessibilityGranted":st.accessibility_granted,
            "agents":agents,"codex":"plugin"}),
        );
    }
    if cmd == "catalog" {
        return Ok(patch::catalog());
    }
    if cmd == "app-check" {
        let target = tauri::async_runtime::block_on(crate::updates::discover_update(
            app.clone(),
            "app".into(),
            None,
        ))?;
        return Ok(
            json!({"current":env!("CARGO_PKG_VERSION"),"available":target.is_some(),"target":target}),
        );
    }
    if cmd == "connect" && !s.connected {
        super::connect_layers(app.clone())?;
        let start = Instant::now();
        while start.elapsed() < Duration::from_secs(9) {
            if s.connected
                && app
                    .state::<crate::State>()
                    .status
                    .lock()
                    .is_ok_and(|v| v.device_connected)
            {
                break;
            }
            std::thread::sleep(Duration::from_millis(160));
            s = service.get()?;
        }
    }
    if !s.connected {
        return Err(format!("未连接键盘，{}。请执行 aimicro connect", s.message));
    }
    let id = identifier(app)?;
    let device = device_tag(&id);
    let rev = version(app, &s);
    if matches!(cmd, "connect" | "get") {
        let (used, capacity) = if s.capabilities.0 == 2 {
            (compact::pack(&s.layout, &Hints::new())?.len(), LIMIT)
        } else {
            (s.layout.encode()?.len(), LEGACY_LIMIT)
        };
        let status = app.state::<crate::State>();
        let st = status.status.lock().map_err(|_| "状态不可用")?;
        return Ok(
            json!({"channel":s.channel,"device":device,"revision":rev,"active":s.layer,"layout":s.layout,
        "transport":st.transport,"battery":st.battery,"firmware":st.firmware,"systemActions":s.capabilities.1,"layoutCodec":s.capabilities.0,"layoutBytes":used,"capacityBytes":capacity}),
        );
    }
    if matches!(cmd, "volume" | "sleep") {
        let v = preferences::request(app,Some(id.clone()),preferences::Action::Read)?;
        if v.device_id != id {
            return Err("设备设置与当前键盘不匹配".into());
        }
        if cmd == "sleep" {
            return Ok(
                json!({"revision":rev,"prefsRevision":v.revision,"sleepMinutes":v.sleep_minutes}),
            );
        }
        return Ok(
            json!({"revision":rev,"prefsRevision":v.revision,"volume":v.volume_percent,"buzzer":v.buzzer_enabled}),
        );
    }
    if cmd == "export" {
        let (kind, content) = if r["layer"].is_null() {
            ("backup", json!(s.layout))
        } else {
            (
                "layer",
                json!(s.layout.layers[structure::index(&r["layer"], s.layout.layers.len())?]),
            )
        };
        let file = json!({"device":"AI Micro","version":1,"kind":kind,"platform":std::env::consts::OS,"content":content});
        super::export_bytes(&file.to_string())?;
        return Ok(json!({"revision":rev,"file":file}));
    }
    guard(app)?;
    if cmd == "firmware-check" {
        usb(app, &id)?;
        tauri::async_runtime::block_on(crate::updates::check_firmware_update(app.clone()))?;
        let result = crate::updates::update_status(app.clone())?;
        return Ok(json!({"revision":rev,"firmware":result.firmware}));
    }
    check_revision(app, &s, &r)?;
    let dry = r["dryRun"].as_bool().ok_or("缺少 dryRun")?;
    if !dry
        && (cmd == "import" || (cmd == "layer" && r["op"] == "delete"))
        && r["confirm"] != device
    {
        return Err("请通过 --confirm-device 指定 get 返回的设备标识".into());
    }
    if cmd == "disconnect" {
        if !dry {
            tauri::async_runtime::block_on(super::disconnect_layers(app.clone()))?;
        }
        return Ok(json!({"dryRun":dry,"connected":service.get()?.connected}));
    }
    if cmd == "volume-preview" {
        let value = r["value"]
            .as_u64()
            .filter(|v| *v <= 100)
            .ok_or("音量范围为 0–100")? as u8;
        if !dry {
            preferences::request(app,Some(id),preferences::Action::Preview(value))?;
        }
        return Ok(json!({"dryRun":dry,"volume":value,"saved":false}));
    }
    if cmd == "switch" {
        let target = (structure::index(&r["layer"], s.layout.layers.len())? + 1) as u8;
        s.layout.at(target)?;
        let active = if dry {
            s.layer
        } else {
            service
                .submit(Change::Select(target), Some(s.generation), Some(s.epoch))?
                .layer
        };
        return Ok(
            json!({"dryRun":dry,"active":active,"target":target,"previous":s.layer,"verified":!dry&&active==target,"revision":rev}),
        );
    }
    if cmd == "reset" {
        usb(app, &id)?;
        let target = tauri::async_runtime::block_on(reset::prepare_factory_reset(app.clone()))?;
        if json!(target)["id"] != id || json!(target)["generation"] != s.generation {
            return Err("恢复目标不匹配".into());
        }
        if dry {
            return Ok(
                json!({"dryRun":true,"device":device,"effect":"清除键盘设置与蓝牙配对，仅保留出厂 Codex 层"}),
            );
        }
        if r["confirm"] != device {
            return Err("请使用 --confirm-device 指定 get 返回的设备标识".into());
        }
        guard(app)?;
        let confirmed =
            tauri::async_runtime::block_on(reset::confirm_factory_reset(app.clone(), target))?;
        if !confirmed {
            return Err("恢复未确认，请重连核对，勿重复清除".into());
        }
        return Ok(json!({"verified":true,"revision":version(app,&service.get()?)}));
    }
    if cmd == "firmware-install" {
        usb(app, &id)?;
        let v = r["target"].as_str().ok_or("请指定目标固件版本")?;
        let candidate = app
            .state::<crate::updates::Service>()
            .firmware
            .lock()
            .map_err(|_| "更新服务不可用")?
            .clone()
            .ok_or("没有可用的更新，请先执行 firmware check")?;
        if candidate.serial != id
            || candidate.release.firmware_version != v
            || candidate.checked.elapsed() > Duration::from_secs(600)
        {
            return Err("设备、版本或检查时间不匹配，请重新检查".into());
        }
        if dry {
            return Ok(json!({"dryRun":true,"device":device,"target":v}));
        }
        if r["confirm"] != device {
            return Err("请使用 --confirm-device 指定 get 返回的设备标识".into());
        }
        tauri::async_runtime::block_on(crate::updates::install_checked(
            app.clone(),
            Some((id, v.to_string())),
        ))?;
        return Ok(json!({"verified":true,"target":v}));
    }
    let mut preferences = None;
    let mut layout = None;
    let mut apps = BTreeMap::new();
    let is_volume = cmd == "volume-set";
    let is_sleep = cmd == "sleep-set";
    let kind = if is_sleep {
        "sleepMinutes"
    } else if is_volume {
        "volume"
    } else {
        "layout"
    };
    let mut edits = if is_volume || is_sleep {
        let current = preferences::request(app,Some(id.clone()),preferences::Action::Read)?;
        if current.device_id != id {
            return Err("设备设置与当前键盘不匹配".into());
        }
        let original = if is_sleep {
            current.sleep_minutes
        } else {
            current.volume_percent
        };
        if r["prefs"] != current.revision {
            return Err("设备设置版本已变化，请重新读取".into());
        }
        let target = r["value"]
            .as_u64()
            .filter(|v| *v <= if is_sleep { 120 } else { 100 })
            .ok_or(if is_sleep {
                "休眠时间必须为 0–120 分钟"
            } else {
                "音量必须为 0–100"
            })? as u8;
        preferences = Some((
            current.revision,
            if is_sleep {
                current.volume_percent
            } else {
                target
            },
            is_sleep.then_some(target),
        ));
        if target == original {
            vec![]
        } else {
            vec![json!({"field":kind,"before":original,"after":target})]
        }
    } else {
        let next = if cmd == "layer" {
            structure::edit(&s.layout, &r)?
        } else if cmd == "import" {
            structure::import(&s.layout, &r)?
        } else if cmd == "apply" {
            patch::apply(&s.layout, r["patch"].clone(), &mut apps)?
        } else {
            return Err("未知 CLI 命令".into());
        };
        if s.capabilities.1 != 1
            && next
                .layers
                .iter()
                .flat_map(|l| l.keys.values())
                .any(|v| v[0].as_str().is_some_and(|t| compact::SYSTEM.contains(&t)))
        {
            return Err("系统动作需要新版固件".into());
        }
        if s.capabilities.0 != 2 && next.encode()?.len() > LEGACY_LIMIT {
            return Err("当前固件只支持 12 KiB".into());
        }
        let edits = if matches!(cmd, "layer" | "import") {
            structure::edits(&s.layout, &next)
        } else {
            patch::diff(&s.layout, &next)
        };
        layout = Some(next);
        edits
    };
    if dry && !apps.is_empty() {
        // 预演返回识别名，不暴露本机路径或临时动作引用。
        if let Some(next) = layout.as_mut() {
            for l in &mut next.layers {
                for keys in l.keys.values_mut() {
                    if let Some(action) = keys[0].as_str().and_then(|k| apps.get(k)) {
                        keys[0] = json!(action.preview);
                    }
                }
            }
            edits = patch::diff(&s.layout, next);
        }
    }
    if dry || edits.is_empty() {
        return Ok(json!({"dryRun":dry,"changed":!edits.is_empty(),"edits":edits,"revision":rev}));
    }
    guard(app)?;
    check_revision(app, &service.get()?, &r)?;
    if let Some(next) = layout.as_mut() {
        if !apps.is_empty() {
            editor::resolve(app, next, &apps)?;
            edits = patch::diff(&s.layout, next);
            if edits.is_empty() {
                return Ok(json!({"changed":false,"revision":rev}));
            }
        }
    }
    guard(app)?;
    let result = if let Some((n, v, sleep)) = preferences {
        check_revision(app, &service.get()?, &r)?;
        let actual = preferences::request(app,Some(id),preferences::Action::Save(n, v, sleep))?;
        json!({"sleepMinutes":actual.sleep_minutes,"volume":actual.volume_percent,"prefsRevision":actual.revision,"revision":rev})
    } else {
        let next = layout.ok_or("缺少配置")?;
        let hints = crate::layer_actions::host_hints(app)?;
        let actual = service.submit(
            Change::Write(next, hints),
            Some(s.generation),
            Some(s.epoch),
        )?;
        json!({"revision":version(app,&actual),"layout":actual.layout})
    };
    let mut result = result;
    result["verified"] = json!(true);
    result["changed"] = json!(true);
    result["id"] = json!(Uuid::new_v4().to_string());
    result["edits"] = json!(edits);
    Ok(result)
}

#[tauri::command]
pub fn cli_editor_state(app: AppHandle, dirty: Option<bool>, settings: Option<bool>) {
    let c = app.state::<Control>();
    if let Some(v) = dirty {
        c.unsaved.store(v, Ordering::Release);
        c.ready.store(true, Ordering::Release);
    }
    if let Some(v) = settings {
        c.settings.store(v, Ordering::Release);
    }
}
fn serve(app: AppHandle) -> Result<()> {
    let base = dir(&app)?;
    let session = app.state::<Control>().session;
    // 单实例启动时只清理上一轮的临时消息，从不重放陈旧请求。
    if let Some(old) = fs::read_to_string(base.join("cli-session"))
        .ok()
        .and_then(|s| Uuid::parse_str(&s).ok())
    {
        let previous = base.join(format!("cli-{old}"));
        if fs::symlink_metadata(&previous).is_ok_and(|m| m.is_dir() && !m.is_symlink()) {
            if let Ok(entries) = fs::read_dir(&previous) {
                for e in entries.flatten() {
                    let p = e.path();
                    if e.file_type().is_ok_and(|t| t.is_file())
                        && matches!(
                            p.extension().and_then(|v| v.to_str()),
                            Some("req" | "res" | "processing")
                        )
                        && p.file_stem()
                            .and_then(|v| v.to_str())
                            .is_some_and(|v| Uuid::parse_str(v).is_ok())
                    {
                        let _ = fs::remove_file(p);
                    }
                }
            }
            let _ = fs::remove_dir(previous);
        }
    }
    let path = base.join(format!("cli-{session}"));
    fs::create_dir(&path).map_err(|e| e.to_string())?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(&path, fs::Permissions::from_mode(0o700)).map_err(|e| e.to_string())?;
    }
    atomic(&base.join("cli-session"), session.to_string().as_bytes())?;
    loop {
        for entry in fs::read_dir(&path).map_err(|e| e.to_string())?.flatten() {
            let file = entry.path();
            if !entry.file_type().is_ok_and(|t| t.is_file())
                || file.extension().and_then(|v| v.to_str()) != Some("req")
            {
                continue;
            }
            let Some(name) = file.file_stem().and_then(|v| v.to_str()) else {
                continue;
            };
            if Uuid::parse_str(name).is_err() {
                continue;
            }
            let claimed = file.with_extension("processing");
            if fs::rename(&file, &claimed).is_err() {
                continue;
            }
            let answer = (|| -> Result<Value> {
                if fs::metadata(&claimed).is_ok_and(|m| m.len() > 270336) {
                    return Err("请求过大".into());
                }
                let bytes = fs::read(&claimed).map_err(|e| e.to_string())?;
                if bytes.len() > 270336 {
                    return Err("请求过大".into());
                }
                let req: Value = serde_json::from_slice(&bytes).map_err(|_| "请求格式错误")?;
                if now().abs_diff(req["time"].as_u64().unwrap_or(0)) > 5 {
                    return Err("请求已过期".into());
                }
                execute(&app, req)
            })();
            let _ = fs::remove_file(claimed);
            let response = match answer {
                Ok(mut value) => {
                    value["ok"] = json!(true);
                    value
                }
                Err(error) => json!({"ok":false,"error":error}),
            };
            let _ = atomic(&file.with_extension("res"), response.to_string().as_bytes());
        }
        std::thread::sleep(Duration::from_millis(220));
    }
}
pub fn start(app: AppHandle) {
    std::thread::spawn(move || {
        if let Err(e) = serve(app) {
            eprintln!("Studio CLI: {e}");
        }
    });
}
