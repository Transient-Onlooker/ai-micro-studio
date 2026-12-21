#[cfg(target_os="macos")]
mod mac_media;
#[cfg(target_os="macos")]
mod mac_workbuddy;
mod accessibility;
pub mod config;
pub mod device;
pub mod platform;
pub mod protocol;
mod input_events;
mod layer_awareness;
mod layers;
mod layer_actions;
mod keyboard_simulator;
pub mod runtime;
pub mod workbuddy;
pub mod workbuddy_sessions;
mod workbuddy_focus;
mod workbuddy_ui;
mod workbuddy_scroll;
pub mod claude;
pub mod claude_sessions;
mod claude_focus;
mod claude_integration;
mod integration;
pub mod deepseek;
mod agent_catalog;
mod cursor_agents;
mod agent_plugins;
mod community;
mod window_layout;
mod brightness;
mod cue_preview;
mod native_keymap;
mod device_volume;
mod release_version;
mod updates;
mod update_transport;
mod firmware_update;
#[cfg(target_os = "windows")]
mod windows_hid;
#[cfg(target_os = "windows")]
mod windows_activation;
#[cfg(target_os = "windows")]
mod workbuddy_windows_ipc;
use config::{Config, ConfigStore};
use std::sync::{
    atomic::{AtomicBool, AtomicU64, Ordering},
    Mutex,
};
use tauri::{
    menu::{Menu, MenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    Manager,
};
struct State {
    store: Mutex<ConfigStore>,
    status: Mutex<device::Status>,
    stop: AtomicBool,
    workbuddy: Mutex<integration::Integration>,
    claude: Mutex<claude_integration::Integration>,
    claude_sessions: Mutex<claude_sessions::Service>,
    workbuddy_sessions: Mutex<workbuddy_sessions::Service>,
    deepseek: deepseek::Service,
    cursor: deepseek::Service,
    community: Mutex<community::Registry>,
    integration_revision: AtomicU64,
    brightness_preview: Mutex<brightness::Preview>,
    cue_preview: Mutex<cue_preview::Preview>,
}
impl State {
    fn community(&self) -> Result<std::sync::MutexGuard<'_, community::Registry>, String> {
        self.community.lock().map_err(|_| "社区 Agent 管理服务不可用".into())
    }
    fn bridge(&self,agent:&str)->Result<&deepseek::Service,String>{match agent {"deepseek"=>Ok(&self.deepseek),"cursor"=>Ok(&self.cursor),_=>Err("不支持的 Agent".into())}}
}
#[tauri::command]
fn community_list(state: tauri::State<State>) -> Result<Vec<community::Entry>, String> {
    state.community()?.list()
}
#[tauri::command]
fn community_register(manifest: community::Manifest, state: tauri::State<State>) -> Result<community::Entry, String> {
    state.community()?.register(manifest)
}
#[tauri::command]
fn community_pair(id: String, state: tauri::State<State>) -> Result<community::Pairing, String> {
    state.community()?.pair(&id)
}
#[tauri::command]
fn community_configure(id: String, expected_revision: u64, bindings: std::collections::BTreeMap<String,String>,
    grants: std::collections::BTreeSet<String>, state: tauri::State<State>) -> Result<community::Entry, String> {
    let updated = state.community()?.configure(&id, expected_revision, bindings, grants)?;
    state.integration_revision.fetch_add(1,Ordering::Relaxed);
    Ok(updated)
}
#[tauri::command]
fn community_remove(id: String, state: tauri::State<State>) -> Result<(), String> {
    state.community()?.remove(&id)
}
#[tauri::command]
fn agent_session_slots(agent:String,state:tauri::State<State>)->Result<claude_sessions::Snapshot,String>{
    let service=state.bridge(&agent)?;let mut result=service.hub.lock().map_err(|_|"接入不可用")?.snapshot();
    if let Some(e)=&service.error{result.error=Some(e.clone());}Ok(result)
}
#[tauri::command]
fn configure_agent_slots(agent:String,expected_revision:u64,slot:Option<usize>,id:Option<String>,pinned:bool,enabled:Option<bool>,state:tauri::State<State>)->Result<claude_sessions::Snapshot,String>{
    config::require_enabled(&agent)?;
    let result=state.bridge(&agent)?.hub.lock().map_err(|_|"接入不可用")?.configure(expected_revision,slot,id,pinned,enabled)?;
    state.integration_revision.fetch_add(1,Ordering::Relaxed);Ok(result)
}
#[tauri::command]
async fn open_agent_slot(agent:String,index:usize,id:String,app:tauri::AppHandle)->Result<(),String>{
    config::require_enabled(&agent)?;
    tauri::async_runtime::spawn_blocking(move||deepseek::open_agent_slot(&app,&agent,index,&id)).await.map_err(|_|"会话打开失败")?
}
#[tauri::command]
async fn install_agent_plugin(agent:String)->Result<String,String>{
    config::require_enabled(&agent)?;
    tauri::async_runtime::spawn_blocking(move||agent_plugins::install(&agent)).await.map_err(|_|"插件安装未完成")?
}
#[tauri::command]
async fn ensure_deepseek_plugin(app:tauri::AppHandle)->Result<agent_plugins::Preparation,String>{
    config::require_enabled("deepseek")?;
    let config=app.path().app_config_dir().map_err(|_|"找不到上位机配置目录")?;
    let home=app.path().home_dir().map_err(|_|"找不到用户目录")?;
    tauri::async_runtime::spawn_blocking(move||agent_plugins::ensure_deepseek(&config,&home)).await.map_err(|_|"DeepSeek 接入准备未完成，请重试启用")?
}
#[tauri::command]
async fn launch_cursor_agents(state:tauri::State<'_,State>)->Result<String,String>{
    config::require_enabled("cursor")?;
    let hub=state.cursor.hub.clone();let stop=state.cursor.stop.clone();
    tauri::async_runtime::spawn_blocking(move||cursor_agents::launch(hub,stop)).await.map_err(|_|"Cursor Agents 启动未完成")?
}
#[tauri::command]
async fn read_device_volume(app:tauri::AppHandle)->Result<device_volume::Volume,String>{
    tauri::async_runtime::spawn_blocking(move||layers::preferences::request(&app,None,layers::preferences::Action::Read)).await.map_err(|_|"设备设置读取失败")?
}
#[tauri::command]
async fn save_device_volume(app:tauri::AppHandle,device_id:String,revision:u32,volume:u8,sleep_minutes:Option<u8>)->Result<device_volume::Volume,String>{
    tauri::async_runtime::spawn_blocking(move||layers::preferences::request(&app,Some(device_id),layers::preferences::Action::Save(revision,volume,sleep_minutes))).await.map_err(|_|"设备设置保存失败")?
}
#[tauri::command]
async fn preview_device_volume(app:tauri::AppHandle,device_id:String,volume:u8)->Result<(),String>{
    tauri::async_runtime::spawn_blocking(move||layers::preferences::request(&app,Some(device_id),layers::preferences::Action::Preview(volume)).map(|_|())).await.map_err(|_|"音量试听失败")?
}
#[tauri::command]
async fn read_native_keymap() -> Result<native_keymap::Configuration, String> {
    tauri::async_runtime::spawn_blocking(native_keymap::read).await.map_err(|_| "配置读取未完成")?
}
#[tauri::command]
async fn save_native_keymap(config: native_keymap::Configuration) -> Result<native_keymap::Configuration, String> {
    tauri::async_runtime::spawn_blocking(move || native_keymap::save(config)).await.map_err(|_| "配置保存未完成")?
}
#[tauri::command]
fn read_config(state: tauri::State<State>) -> Result<Config, String> {
    Ok(state
        .store
        .lock()
        .map_err(|_| "配置服务不可用")?
        .config
        .clone())
}
#[tauri::command]
fn save_config(
    config: Config,
    expected_revision: u64,
    state: tauri::State<State>,
) -> Result<Config, String> {
    if updates::is_busy() { return Err("正在检查或安装更新，请稍后保存配置".into()); }
    let mut store = state.store.lock().map_err(|_| "配置服务不可用")?;
    let target=config.active_agent_id.clone();
    let saved=state.community()?.switch(target.as_deref(), || store.save(config, expected_revision))?;
    for agent in ["deepseek","cursor"] {if let Ok(mut h)=state.bridge(agent)?.hub.lock(){h.set_active(saved.active_agent_id.as_deref()==Some(agent));}}
    Ok(saved)
}
#[tauri::command]
fn deepseek_session_slots(state:tauri::State<State>)->Result<claude_sessions::Snapshot,String> {
    let mut snapshot=state.deepseek.hub.lock().map_err(|_|"DeepSeek 接入不可用")?.snapshot();
    if let Some(e)=&state.deepseek.error {snapshot.error=Some(e.clone());}Ok(snapshot)
}
#[tauri::command]
fn configure_deepseek_slots(expected_revision:u64,slot:Option<usize>,id:Option<String>,pinned:bool,enabled:Option<bool>,state:tauri::State<State>)->Result<claude_sessions::Snapshot,String>{
    config::require_enabled("deepseek")?;
    let result=state.deepseek.hub.lock().map_err(|_|"DeepSeek 接入不可用")?.configure(expected_revision,slot,id,pinned,enabled)?;
    state.integration_revision.fetch_add(1,Ordering::Relaxed);Ok(result)
}
#[tauri::command]
async fn open_deepseek_slot(index:usize,id:String,app:tauri::AppHandle)->Result<(),String>{
    config::require_enabled("deepseek")?;
    tauri::async_runtime::spawn_blocking(move||deepseek::open_slot(&app,index,&id)).await.map_err(|_|"DeepSeek 会话打开失败")?
}
#[tauri::command]
fn preview_brightness(owner: String, revision: u64, value: Option<u8>, state: tauri::State<State>) -> Result<(), String> {
    if owner.is_empty() || owner.len() > 64 || value.is_some_and(|v| v > 100) { return Err("亮度参数无效".into()); }
    if value.is_some() {
        let current = state.store.lock().map_err(|_| "配置服务不可用")?.config.revision;
        if current != revision { return Err("配置已变化，请重新打开灯光设置".into()); }
        let status = state.status.lock().map_err(|_| "设备服务不可用")?;
        if !status.device_connected { return Err("设备未连接，连接后可预览".into()); }
        if status.device_brightness.is_none() { return Err("设备亮度控制尚未就绪".into()); }
    }
    state.brightness_preview.lock().map_err(|_| "亮度服务不可用")?
        .update(&owner, revision, value, std::time::Instant::now());
    Ok(())
}
#[tauri::command]
fn cancel_cue_preview(owner: String, state: tauri::State<State>) -> Result<(), String> {
    state.cue_preview.lock().map_err(|_| "预览服务不可用")?.cancel(&owner);
    Ok(())
}
#[tauri::command]
async fn preview_cue(owner: String, revision: u64, kind: String, brightness: u8, app: tauri::AppHandle) -> Result<(), String> {
    if owner.is_empty() || owner.len()>64 || brightness>100 || !matches!(kind.as_str(), "sound" | "completion" | "visual" | "attention" | "failure") {
        return Err("预览参数无效".into());
    }
    let rx = {
        let state=app.state::<State>();
        if state.store.lock().map_err(|_| "配置服务不可用")?.config.revision != revision { return Err("配置已变化，请重新打开灯光设置".into()); }
        let status=state.status.lock().map_err(|_| "设备服务不可用")?;
        if !status.device_connected { return Err("设备未连接，连接后可预览".into()); }
        if !status.cue_preview_ready { return Err("设备提示预览尚未就绪".into()); }
        if matches!(kind.as_str(),"attention"|"failure") && !status.extended_cues { return Err("该 Agent 提示尚未接入".into()); }
        let visual=kind=="visual";
        if visual && brightness==0 { return Err("亮度为 0，请提高亮度后预览".into()); }
        let (tx,rx)=std::sync::mpsc::channel();
        state.cue_preview.lock().map_err(|_| "预览服务不可用")?.push(cue_preview::Request {
            owner, revision, payload: format!("{}:{}:{}:{}",if kind=="attention"{2}else if kind=="failure"{3}else{1},u8::from(!visual),u8::from(visual),brightness),
            created: std::time::Instant::now(), reply: tx,
        });
        rx
    };
    tauri::async_runtime::spawn_blocking(move || rx.recv_timeout(std::time::Duration::from_secs(2))
        .map_err(|_| "预览未收到设备确认，请重试".to_owned())?).await.map_err(|_| "预览未完成")?
}
#[tauri::command]
fn runtime_status(state: tauri::State<State>) -> Result<device::Status, String> {
    let mut status = state.status.lock().map_err(|_| "设备服务不可用")?.clone();
    // Read effective permissions for this running binary, independently of HID readiness.
    device::sanitize_status(&mut status);
    accessibility::update(&mut status);
    Ok(status)
}
#[tauri::command]
fn workbuddy_integration(state: tauri::State<State>) -> Result<integration::IntegrationStatus,String> {
    Ok(state.workbuddy.lock().map_err(|_|"接入服务不可用")?.status.clone())
}
#[tauri::command]
async fn retry_workbuddy_integration(app:tauri::AppHandle,reset_default:bool) -> Result<integration::IntegrationStatus,String> {
    tauri::async_runtime::spawn_blocking(move || {
        let state=app.state::<State>();
        let result=state.workbuddy.lock().map_err(|_|"接入服务不可用")?.retry(reset_default);
        state.integration_revision.fetch_add(1,Ordering::Relaxed);
        result
    }).await.map_err(|_|"接入操作未完成")?
}
#[tauri::command]
async fn choose_workbuddy_directory(app:tauri::AppHandle) -> Result<Option<integration::IntegrationStatus>,String> {
    use tauri_plugin_dialog::DialogExt;
    tauri::async_runtime::spawn_blocking(move || {
        let state=app.state::<State>();
        let current=state.workbuddy.lock().map_err(|_|"接入服务不可用")?.status.directory.clone();
        let start=if std::path::Path::new(&current).is_dir() {std::path::PathBuf::from(current)} else {app.path().home_dir().map_err(|_|"无法获取用户目录")?};
        let mut dialog=app.dialog().file().set_title("选择 WorkBuddy 配置目录（包含 settings.json）").set_directory(start);
        if let Some(window)=app.get_webview_window("main") {dialog=dialog.set_parent(&window);}
        let Some(folder)=dialog.blocking_pick_folder() else {return Ok(None);};
        let path=folder.into_path().map_err(|_|"请选择本地配置目录")?;
        let result=state.workbuddy.lock().map_err(|_|"接入服务不可用")?.select(path);
        state.integration_revision.fetch_add(1,Ordering::Relaxed);
        result.map(Some)
    }).await.map_err(|_|"目录选择未完成")?
}
#[tauri::command]
fn claude_integration(state: tauri::State<State>) -> Result<claude_integration::IntegrationStatus,String> {
    Ok(state.claude.lock().map_err(|_|"接入服务不可用")?.status.clone())
}
#[tauri::command]
async fn retry_claude_integration(app:tauri::AppHandle,reset_default:bool) -> Result<claude_integration::IntegrationStatus,String> {
    tauri::async_runtime::spawn_blocking(move || {
        let state=app.state::<State>();
        let result=state.claude.lock().map_err(|_|"接入服务不可用")?.retry(reset_default);
        state.integration_revision.fetch_add(1,Ordering::Relaxed);
        result
    }).await.map_err(|_|"接入操作未完成")?
}
#[tauri::command]
async fn choose_claude_directory(app:tauri::AppHandle) -> Result<Option<claude_integration::IntegrationStatus>,String> {
    use tauri_plugin_dialog::DialogExt;
    tauri::async_runtime::spawn_blocking(move || {
        let state=app.state::<State>();
        let current=state.claude.lock().map_err(|_|"接入服务不可用")?.status.directory.clone();
        let start=if std::path::Path::new(&current).is_dir() {std::path::PathBuf::from(current)} else {app.path().home_dir().map_err(|_|"无法获取用户目录")?};
        let mut dialog=app.dialog().file().set_title("选择 Claude Code 配置目录（包含 settings.json）").set_directory(start);
        if let Some(window)=app.get_webview_window("main") {dialog=dialog.set_parent(&window);}
        let Some(folder)=dialog.blocking_pick_folder() else {return Ok(None);};
        let path=folder.into_path().map_err(|_|"请选择本地配置目录")?;
        let result=state.claude.lock().map_err(|_|"接入服务不可用")?.select(path);
        state.integration_revision.fetch_add(1,Ordering::Relaxed);
        result.map(Some)
    }).await.map_err(|_|"目录选择未完成")?
}
#[tauri::command]
fn claude_status(state: tauri::State<State>) -> Result<claude::Snapshot,String> {
    let integration=state.claude.lock().map_err(|_|"接入服务不可用")?;
    let server=integration.server.as_ref().ok_or("Claude 尚未接入")?;
    let snapshot=server.hub.lock().map_err(|_|"接入服务不可用")?.snapshot();Ok(snapshot)
}
#[tauri::command]
fn select_claude_request(request: String,state: tauri::State<State>) -> Result<(),String> {
    let integration=state.claude.lock().map_err(|_|"接入服务不可用")?;
    let server=integration.server.as_ref().ok_or("Claude 尚未接入")?;
    let result=server.hub.lock().map_err(|_|"接入服务不可用")?.select(&request);result
}
#[tauri::command]
fn claude_session_slots(state: tauri::State<State>) -> Result<claude_sessions::Snapshot,String> {
    Ok(state.claude_sessions.lock().map_err(|_|"会话服务不可用")?.snapshot())
}
#[tauri::command]
fn configure_claude_slots(expected_revision:u64, slot:Option<usize>, id:Option<String>, pinned:bool, enabled:Option<bool>, source:Option<String>, state:tauri::State<State>) -> Result<claude_sessions::Snapshot,String> {
    let mut service=state.claude_sessions.lock().map_err(|_|"会话服务不可用")?;
    service.change(expected_revision,slot,id,pinned,enabled,source)?;Ok(service.snapshot())
}
#[tauri::command]
async fn open_claude_slot(index:usize,id:String,app:tauri::AppHandle) -> Result<(),String> {
    tauri::async_runtime::spawn_blocking(move||claude_sessions::open(&app,index,&id)).await.map_err(|_|"会话打开未完成")?
}
#[tauri::command]
fn workbuddy_session_slots(state:tauri::State<State>)->Result<claude_sessions::Snapshot,String> {
    Ok(state.workbuddy_sessions.lock().map_err(|_|"会话服务不可用")?.snapshot())
}
#[tauri::command]
fn configure_workbuddy_slots(expected_revision:u64,slot:Option<usize>,id:Option<String>,pinned:bool,enabled:Option<bool>,state:tauri::State<State>)->Result<claude_sessions::Snapshot,String> {
    let mut service=state.workbuddy_sessions.lock().map_err(|_|"会话服务不可用")?;
    service.change(expected_revision,slot,id,pinned,enabled)?;Ok(service.snapshot())
}
#[tauri::command]
async fn open_workbuddy_slot(index:usize,id:String,app:tauri::AppHandle)->Result<(),String> {
    tauri::async_runtime::spawn_blocking(move||workbuddy_sessions::open(&app,index,&id)).await.map_err(|_|"会话打开未完成")?
}
#[cfg(target_os = "windows")]
fn set_taskbar_icon(window: &tauri::WebviewWindow) {
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        GetWindowLongPtrW, LoadIconW, SendMessageW, GWLP_HINSTANCE, ICON_BIG, WM_SETICON,
    };

    let Ok(hwnd) = window.hwnd() else { return };
    // Tauri 只设置标题栏小图标。首次显示窗口前显式设置大图标，避免任务栏沿用旧缓存。
    // SAFETY: 在 setup 的主线程使用当前窗口句柄。LoadIconW 返回与程序同寿命的共享资源。
    unsafe {
        let instance = GetWindowLongPtrW(hwnd.0, GWLP_HINSTANCE);
        if instance == 0 {
            return;
        }
        let resource = tauri::utils::platform::WINDOWS_APP_ICON_RESOURCE_ID;
        let icon = LoadIconW(instance as _, resource as usize as *const u16);
        if !icon.is_null() {
            SendMessageW(hwnd.0, WM_SETICON, ICON_BIG as usize, icon as isize);
        }
    }
}

fn show_main_window(app: &tauri::AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.show();
        let _ = window.unminimize();
        let _ = window.set_focus();
    }
}
pub fn run() {
    let context = tauri::generate_context!();
    #[cfg(any(target_os = "windows", target_os = "macos"))]
    let context = {
        // 创建窗口前指定顶栏，保持键盘编辑区与预览同尺寸。
        let mut context = context;
        if let Some(main) = context.config_mut().app.windows.iter_mut().find(|w| w.label == "main") {
            #[cfg(target_os = "windows")]
            {
                main.decorations = false;
            }
            #[cfg(target_os = "macos")]
            {
                main.title_bar_style = tauri::TitleBarStyle::Overlay;
                main.hidden_title = true;
                // AppKit 保留原生窗口按钮。y 是容器附加高度，按 48pt 顶栏实测对齐。
                main.traffic_light_position = Some(tauri::utils::config::LogicalPosition { x: 16.0, y: 26.0 });
            }
        }
        context
    };
    // 分层本地版沿用 Studio 标识与既有启动项，不自动更新。
    tauri::Builder::default()
        .manage(updates::Service::default())
        .manage(layers::Service::default())
        .manage(layers::cli::Control::new())
        .manage(layer_actions::Store::default())
        .plugin(tauri_plugin_autostart::Builder::new().app_name("AI Micro").arg("--background").build())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_single_instance::init(|app, args, _| {
            if !args.iter().any(|a| a == "--background") { show_main_window(app); }
        }))
        .setup(|app| {
            #[cfg(target_os="macos")]
            mac_workbuddy::initialize(app.handle().clone());
            if let Some(window) = app.get_webview_window("main") {
                #[cfg(target_os = "windows")]
                set_taskbar_icon(&window);
                window_layout::fit_work_area(&window)?;
            }
            let path = app.path().app_config_dir()?.join("settings.json");
            let mut store = ConfigStore::open(path).map_err(std::io::Error::other)?;
            let mut community = community::Registry::open(&app.path().app_config_dir()?);
            // 插件被删除或端口冲突时不要影响内置 Agent 和已有键位，保留磁盘配置。
            if community.switch(store.config.active_agent_id.as_deref(), || Ok(())).is_err() {
                store.config.active_agent_id = None;
            }
            let offline_check = std::env::args().any(|arg| arg == "--layers-offline-check");
            let home = app.path().home_dir()?;
            let dir = app.path().app_config_dir()?;
            let integration = if offline_check {
                integration::Integration::offline_check(home.clone(), dir.clone())
            } else {
                integration::Integration::open(home.clone(), dir.clone())
            };
            let claude = if offline_check {
                claude_integration::Integration::offline_check(home, dir)
            } else {
                claude_integration::Integration::open(home, dir)
            };
            let cursor=deepseek::Service::offline_preview(&app.path().app_config_dir()?,"cursor");
            if let Ok(mut h)=cursor.hub.lock(){h.set_active(store.config.active_agent_id.as_deref()==Some("cursor"));}
            let deepseek=deepseek::Service::offline_preview(&app.path().app_config_dir()?,"deepseek");
            if let Ok(mut hub)=deepseek.hub.lock(){hub.set_active(store.config.active_agent_id.as_deref()==Some("deepseek"));}
            app.manage(State {
                store: Mutex::new(store),
                status: Mutex::new(device::Status::default()),
                stop: AtomicBool::new(false),
                workbuddy: Mutex::new(integration),
                deepseek, cursor,
                community: Mutex::new(community),
                claude: Mutex::new(claude),
                claude_sessions: Mutex::new(claude_sessions::Service::open_layered(&app.path().app_config_dir()?)),
                workbuddy_sessions: Mutex::new(workbuddy_sessions::Service::open_layered(&app.path().app_config_dir()?)),
                integration_revision: AtomicU64::new(0),
                brightness_preview: Mutex::new(brightness::Preview::default()),
                cue_preview: Mutex::new(cue_preview::Preview::default()),
            });
            let show = MenuItem::with_id(app, "show", "打开 AI Micro Studio", true, None::<&str>)?;
            let quit = MenuItem::with_id(app, "quit", "退出 AI Micro Studio", true, None::<&str>)?;
            let hud = MenuItem::with_id(app, "hud", "显示或隐藏键位速查", true, None::<&str>)?;
            let menu = Menu::with_items(app, &[&show, &hud, &quit])?;
            let mut tray = TrayIconBuilder::new()
                .tooltip("AI Micro Studio")
                .menu(&menu)
                .show_menu_on_left_click(false)
                .on_tray_icon_event(|tray, event| {
                    // 单击松开时打开；右键交由系统显示菜单。
                    if matches!(event, TrayIconEvent::Click {
                        button: MouseButton::Left,
                        button_state: MouseButtonState::Up,
                        ..
                    }) {
                        show_main_window(tray.app_handle());
                    }
                })
                .on_menu_event(|app, event| match event.id.as_ref() {
                    "show" => {
                        show_main_window(app);
                    }
                    "hud" => {
                        if let Some(window)=app.get_webview_window("hud"){
                            if window.is_visible().unwrap_or(false){let _=window.hide();}else{let _=window.show();}
                        }else{
                            let _=tauri::WebviewWindowBuilder::new(app,"hud",tauri::WebviewUrl::App("index.html".into()))
                                .title("AI Micro · 键位速查").inner_size(580.,440.)
                                .resizable(false).always_on_top(true).decorations(false)
                                .focused(false).focusable(false).skip_taskbar(true).build();
                        }
                    }
                    "quit" => {
                        if updates::is_busy() { show_main_window(app); return; }
                        app.state::<State>().stop.store(true, Ordering::Relaxed);
                        let app = app.clone();
                        std::thread::spawn(move || {
                            std::thread::sleep(std::time::Duration::from_millis(1000));
                            app.exit(0);
                        });
                    }
                    _ => {}
                });
            if let Some(icon) = app.default_window_icon() {
                tray = tray.icon(icon.clone());
            }
            tray.build(app)?;
            if !offline_check { layers::cli::start(app.handle().clone()); }
            // 只有用户明确请求连接时才启动设备和会话线程。
            if !std::env::args().any(|a| a == "--background" || a == "--layers-offline-check") { show_main_window(app.handle()); }
            Ok(())
        })
        .on_window_event(|window, event| {
            if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                if window.hide().is_ok() {
                    api.prevent_close();
                }
            }
        })
        .invoke_handler(tauri::generate_handler![
            updates::discover_update, updates::update_status, updates::check_app_update, updates::install_app_update,
            updates::check_firmware_update, updates::install_firmware_update, updates::set_autostart,
            layer_actions::list_layer_apps, layer_actions::choose_layer_app,
            layers::cli::editor::cli_take, layers::cli::editor::cli_reply, layers::cli::editor::cli_stage,
            layers::cli::cli_editor_state,
            layers::export_layers_file, layers::get_layers, layers::connect_layers, layers::disconnect_layers, layers::write_layers, layers::select_layer,
            layer_actions::list_host_actions, layer_actions::save_host_action,
            read_config,
            save_config,
            community_list,
            community_register,
            community_configure,
            community_pair,
            community_remove,
            runtime_status,
            accessibility::open_accessibility_settings,
            accessibility::open_input_monitoring_settings,
            preview_brightness,
            read_device_volume, save_device_volume, preview_device_volume,
            layers::reset::prepare_factory_reset, layers::reset::confirm_factory_reset, layers::reset::check_factory_reset,
            preview_cue,
            cancel_cue_preview,
            workbuddy_integration,
            retry_workbuddy_integration,
            choose_workbuddy_directory,
            claude_integration,
            retry_claude_integration,
            choose_claude_directory,
            claude_status,
            claude_session_slots,
            configure_claude_slots,
            workbuddy_session_slots,
            configure_workbuddy_slots,
            open_workbuddy_slot,
            agent_session_slots, configure_agent_slots, open_agent_slot, launch_cursor_agents, install_agent_plugin, ensure_deepseek_plugin,
            deepseek_session_slots,
            configure_deepseek_slots,
            open_deepseek_slot,
            open_claude_slot,
            select_claude_request
        ])
        .build(context)
        .expect("AI Micro Studio 启动失败，原配置已保留")
        .run(|_app, _event| {
            // 关闭窗口后程序仍在托盘运行；点击 macOS Dock 图标时恢复主窗口。
            #[cfg(target_os = "macos")]
            if matches!(_event, tauri::RunEvent::Reopen { .. }) {
                show_main_window(_app);
            }
        });
}
