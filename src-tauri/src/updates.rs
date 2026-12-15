//! 上位机更新只允许安装检查时缓存的签名版本；配置独立保存，升级前额外备份。
use serde::Serialize;
use std::{
    path::Path,
    sync::{
        atomic::{AtomicBool, Ordering},
        Mutex,
    },
    time::Duration,
};
use tauri::Manager;
use tauri_plugin_autostart::ManagerExt;
use tauri_plugin_updater::UpdaterExt;

static BUSY: AtomicBool = AtomicBool::new(false);
pub static DEVICE_PAUSED: AtomicBool = AtomicBool::new(false);
#[derive(Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Item {
    pub phase: String,
    pub current: String,
    pub version: String,
    pub notes: String,
    pub progress: u8,
    pub error: String,
}
#[derive(Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Snapshot {
    pub app: Item,
    pub firmware: Item,
    pub busy: bool,
    pub autostart: bool,
    pub startup_error: String,
    pub prompt: u64,
}
pub struct Service {
    pub snapshot: Mutex<Snapshot>,
    pub firmware: Mutex<Option<crate::firmware_update::Candidate>>,
    pending: Mutex<Option<tauri_plugin_updater::Update>>,
    prompted: Mutex<String>,
}
impl Default for Service {
    fn default() -> Self {
        Self {
            snapshot: Mutex::new(Snapshot {
                app: Item {
                    phase: "idle".into(),
                    current: env!("CARGO_PKG_VERSION").into(),
                    ..Default::default()
                },
                firmware: Item {
                    phase: "idle".into(),
                    ..Default::default()
                },
                ..Default::default()
            }),
            firmware: Mutex::new(None),
            pending: Mutex::new(None),
            prompted: Mutex::new(String::new()),
        }
    }
}
struct Busy;
impl Busy {
    fn take() -> Result<Self, String> {
        BUSY.compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
            .map_err(|_| "另一个更新操作正在进行，请稍后重试")?;
        Ok(Self)
    }
}
impl Drop for Busy {
    fn drop(&mut self) {
        BUSY.store(false, Ordering::SeqCst);
    }
}
pub fn is_busy() -> bool {
    BUSY.load(Ordering::SeqCst)
}
fn modify(app: &tauri::AppHandle, f: impl FnOnce(&mut Snapshot)) {
    if let Ok(mut s) = app.state::<Service>().snapshot.lock() {
        f(&mut s);
    }
}
pub fn set_firmware(
    app: &tauri::AppHandle,
    phase: &str,
    current: &str,
    version: &str,
    notes: &str,
    progress: u8,
) {
    modify(app, |s| {
        s.firmware = Item {
            phase: phase.into(),
            current: current.into(),
            version: version.into(),
            notes: notes.into(),
            progress,
            error: String::new(),
        }
    });
}
pub fn firmware_progress(app: &tauri::AppHandle, phase: &str, progress: u8) {
    modify(app, |s| {
        s.firmware.phase = phase.into();
        s.firmware.progress = progress;
    });
}
#[tauri::command]
pub fn update_status(app: tauri::AppHandle) -> Result<Snapshot, String> {
    let mut snapshot = app
        .state::<Service>()
        .snapshot
        .lock()
        .map_err(|_| "更新服务不可用")?
        .clone();
    snapshot.busy = is_busy();
    snapshot.autostart = app
        .autolaunch()
        .is_enabled()
        .map_err(|_| "无法读取开机启动设置")?;
    Ok(snapshot)
}
#[tauri::command]
pub fn set_autostart(app: tauri::AppHandle, enabled: bool) -> Result<(), String> {
    if enabled {
        app.autolaunch().enable()
    } else {
        app.autolaunch().disable()
    }
    .map_err(|e| format!("无法修改开机启动：{e}"))?;
    let path = app
        .path()
        .app_config_dir()
        .map_err(|_| "配置目录不可用")?
        .join("startup-initialized");
    std::fs::create_dir_all(path.parent().ok_or("配置目录无效")?)
        .map_err(|_| "无法创建启动设置目录")?;
    std::fs::write(path, b"1").map_err(|_| "无法保存开机启动初始化状态")?;
    modify(&app, |s| {
        s.autostart = enabled;
        s.startup_error.clear();
    });
    Ok(())
}
async fn check_app(app: &tauri::AppHandle, background: bool) -> Result<(), String> {
    modify(app, |s| {
        s.app.phase = "checking".into();
        s.app.error.clear();
    });
    let builder = app.updater_builder();
    // NSIS 的 /D 必须是最后一个参数，路径即使含空格也不能加引号。
    // 显式覆盖当前程序目录，不能依赖安装器默认路径或历史注册表记录。
    #[cfg(target_os = "windows")]
    let builder = builder.clear_installer_args().installer_arg(nsis_install_directory(
        &std::env::current_exe().map_err(|_| "无法确定当前程序位置，停止更新")?
    )?);
    let updater = builder
        .timeout(Duration::from_secs(45))
        .header("Cache-Control", "no-cache")
        .map_err(|e| e.to_string())?
        .build()
        .map_err(|e| e.to_string())?;
    let candidate = updater
        .check()
        .await
        .map_err(|_| "无法检查上位机更新，请检查网络后重试".to_owned())?;
    if let Some(update) = &candidate {
        // 下载位置只能是正式官网的安装包目录，不能由清单重定向到任意主机。
        let url = &update.download_url;
        if url.scheme() != "https"
            || url.host_str() != Some("micro.diyshare.cn")
            || !url.path().starts_with("/downloads/ai-micro/")
        {
            return Err("更新包下载地址不受信任".into());
        }
        modify(app, |s| {
            s.app.phase = "available".into();
            s.app.version = update.version.clone();
            s.app.notes = update.body.clone().unwrap_or_default();
            s.app.progress = 0;
        });
        if background {
            let state = app.state::<Service>();
            let mut prompted = state.prompted.lock().map_err(|_| "更新服务不可用")?;
            if *prompted != update.version {
                *prompted = update.version.clone();
                modify(app, |s| s.prompt += 1);
                crate::show_main_window(app);
            }
        }
    } else {
        modify(app, |s| {
            s.app.phase = "latest".into();
            s.app.version.clear();
            s.app.notes.clear();
        });
    }
    *app.state::<Service>()
        .pending
        .lock()
        .map_err(|_| "更新服务不可用")? = candidate;
    Ok(())
}
#[cfg(target_os = "windows")]
fn nsis_install_directory(executable: &Path) -> Result<std::ffi::OsString, String> {
    let directory = executable.parent().filter(|p| p.is_absolute() && p.parent().is_some())
        .ok_or("无法确定安装目录，停止更新")?;
    let text = directory.to_str().ok_or("安装目录编码无效，停止更新")?;
    if text.chars().any(|c| c == '"' || c.is_control()) { return Err("安装目录包含无效字符，停止更新".into()); }
    // Windows 的长路径前缀不交给 NSIS；保留 Unicode 与路径中的空格。
    let text = if let Some(unc) = text.strip_prefix(r"\\?\UNC\") {
        format!(r"\\{unc}")
    } else { text.strip_prefix(r"\\?\").unwrap_or(text).to_owned() };
    Ok(format!("/D={text}").into())
}
#[tauri::command]
pub async fn check_app_update(app: tauri::AppHandle) -> Result<(), String> {
    let _busy = Busy::take()?;
    let result = check_app(&app, false).await;
    if let Err(e) = &result {
        modify(&app, |s| {
            s.app.phase = "error".into();
            s.app.error = e.clone();
        });
    }
    result
}
fn backup_configuration(directory: &Path) -> Result<(), String> {
    let destination = directory.join("update-backups").join(format!(
        "{}-{}",
        env!("CARGO_PKG_VERSION"),
        uuid::Uuid::new_v4().simple()
    ));
    std::fs::create_dir_all(&destination).map_err(|_| "无法创建升级前配置备份")?;
    // 仅备份顶层持久设置和接入路径；不复制会话临时数据或写回默认配置。
    for item in std::fs::read_dir(directory).map_err(|_| "无法读取配置目录")? {
        let item = item.map_err(|_| "无法读取配置文件")?;
        let path = item.path();
        if item.file_type().map_err(|_| "无法读取配置属性")?.is_file()
            && (path.extension().is_some_and(|v| v == "json")
                || item.file_name() == "startup-initialized")
        {
            let bytes = std::fs::read(&path).map_err(|_| "无法备份原配置")?;
            let target = destination.join(item.file_name());
            std::fs::write(&target, &bytes).map_err(|_| "无法写入配置备份")?;
            if std::fs::read(target).map_err(|_| "无法核对配置备份")? != bytes {
                return Err("配置备份校验失败，停止升级".into());
            }
        }
    }
    Ok(())
}
#[tauri::command]
pub async fn install_app_update(app: tauri::AppHandle) -> Result<(), String> {
    let _busy = Busy::take()?;
    let result = async {
        let update = app
            .state::<Service>()
            .pending
            .lock()
            .map_err(|_| "更新服务不可用")?
            .clone()
            .ok_or("请先检查上位机更新")?;
        modify(&app, |s| {
            s.app.phase = "downloading".into();
            s.app.progress = 0;
            s.app.error.clear();
        });
        let mut received = 0u64;
        let bytes = update
            .download(
                |n, total| {
                    received += n as u64;
                    modify(&app, |s| {
                        s.app.progress = total
                            .filter(|v| *v > 0)
                            .map(|v| (received.saturating_mul(100) / v).min(100) as u8)
                            .unwrap_or(0)
                    });
                },
                || modify(&app, |s| s.app.phase = "verifying".into()),
            )
            .await
            .map_err(|_| "下载或签名校验失败，原程序与配置未替换".to_owned())?;
        // 与设置保存共用锁，在签名通过后获取最新配置的完整备份。
        {
            let state = app.state::<crate::State>();
            let _store = state.store.lock().map_err(|_| "配置服务不可用")?;
            backup_configuration(&app.path().app_config_dir().map_err(|_| "配置目录不可用")?)?;
        }
        modify(&app, |s| {
            s.app.phase = "installing".into();
            s.app.progress = 100;
        });
        DEVICE_PAUSED.store(true, Ordering::SeqCst);
        // 让 HID 线程完成释放按键和退出会话，随后由签名更新器启动安装程序。
        tauri::async_runtime::spawn_blocking(|| std::thread::sleep(Duration::from_secs(2)))
            .await
            .map_err(|_| "无法暂停设备连接")?;
        if let Err(e) = update.restart_after_install(true).install(bytes) {
            DEVICE_PAUSED.store(false, Ordering::SeqCst);
            return Err(format!("无法启动更新安装：{e}"));
        }
        #[cfg(not(target_os = "windows"))]
        app.restart();
        Ok(())
    }
    .await;
    if let Err(e) = &result {
        modify(&app, |s| {
            s.app.phase = "error".into();
            s.app.error = e.clone();
        });
    }
    result
}
#[tauri::command]
pub async fn check_firmware_update(app: tauri::AppHandle) -> Result<(), String> {
    let _busy = Busy::take()?;
    firmware_progress(&app, "checking", 0);
    let copy = app.clone();
    let result = tauri::async_runtime::spawn_blocking(move || crate::firmware_update::check(&copy))
        .await
        .map_err(|_| "固件检查未完成".to_owned())
        .and_then(|v| v);
    if let Err(e) = &result {
        modify(&app, |s| {
            s.firmware.phase = "error".into();
            s.firmware.error = e.clone();
        });
    }
    result
}
#[tauri::command]
pub async fn install_firmware_update(app: tauri::AppHandle) -> Result<(), String> {
    let _busy = Busy::take()?;
    DEVICE_PAUSED.store(true, Ordering::SeqCst);
    let copy = app.clone();
    let result = tauri::async_runtime::spawn_blocking(move || {
        std::thread::sleep(Duration::from_secs(2));
        crate::firmware_update::install(&copy)
    })
    .await
    .map_err(|_| "固件更新未完成，请重连检查".to_owned())
    .and_then(|v| v);
    DEVICE_PAUSED.store(false, Ordering::SeqCst);
    if let Err(e) = &result {
        modify(&app, |s| {
            if s.firmware.phase != "pending" {
                s.firmware.phase = "error".into();
            }
            s.firmware.error = e.clone();
        });
    }
    result
}
pub fn start(app: tauri::AppHandle) {
    let initialized = app
        .path()
        .app_config_dir()
        .map(|p| p.join("startup-initialized"));
    if let Ok(path) = initialized {
        if !path.exists() {
            if let Err(e) = set_autostart(app.clone(), true) {
                modify(&app, |s| s.startup_error = e);
            }
        }
    }
    std::thread::spawn(move || {
        // 网络未就绪时下一轮重试；错误不弹窗，用户可在更新面板查看并手动重试。
        std::thread::sleep(Duration::from_secs(20));
        loop {
            if let Ok(_busy) = Busy::take() {
                let result = tauri::async_runtime::block_on(check_app(&app, true));
                if let Err(e) = &result {
                    modify(&app, |s| {
                        s.app.phase = "error".into();
                        s.app.error = e.clone();
                    });
                }
                drop(_busy);
                std::thread::sleep(if result.is_ok() {
                    Duration::from_secs(6 * 3600)
                } else {
                    Duration::from_secs(15 * 60)
                });
            } else {
                std::thread::sleep(Duration::from_secs(60));
            }
        }
    });
}
#[cfg(test)]
mod tests {
    use super::*;
    #[cfg(target_os = "windows")]
    #[test]
    fn update_pins_current_directory_without_quoting_spaces() {
        for path in [r"C:\Users\测试 用户\AppData\Local\Programs\AI Micro\ai-micro-companion.exe", r"D:\我的工具\AI Micro\ai-micro-companion.exe"] {
            assert_eq!(nsis_install_directory(Path::new(path)).unwrap(), std::ffi::OsString::from(format!("/D={}",Path::new(path).parent().unwrap().display())));
        }
        assert_eq!(nsis_install_directory(Path::new(r"\\?\C:\Tools\AI Micro\ai-micro-companion.exe")).unwrap(), r"/D=C:\Tools\AI Micro");
        assert!(nsis_install_directory(Path::new("ai-micro-companion.exe")).is_err());
        assert!(nsis_install_directory(Path::new("C:\\Bad\"Path\\app.exe")).is_err());
    }
    #[test]
    fn backup_keeps_exact_bytes_and_does_not_reset_original() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("settings.json");
        let bytes = b"{\"custom\":true,\"revision\":42}\n";
        std::fs::write(&path, bytes).unwrap();
        backup_configuration(dir.path()).unwrap();
        assert_eq!(std::fs::read(path).unwrap(), bytes);
        let backup = std::fs::read_dir(dir.path().join("update-backups"))
            .unwrap()
            .next()
            .unwrap()
            .unwrap()
            .path();
        assert_eq!(std::fs::read(backup.join("settings.json")).unwrap(), bytes);
    }
}
