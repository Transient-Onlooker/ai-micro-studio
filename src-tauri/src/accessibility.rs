use serde::Serialize;

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Permissions { pub ax_trusted: bool, pub cg_post_event: bool, pub application_path: String }
/// Both queries execute in the installed application process, never a helper.
/// They do not prompt, reset TCC, or infer authorization from a settings switch.
pub fn permissions() -> Option<Permissions> {
    #[cfg(target_os = "macos")]
    {
        #[link(name = "ApplicationServices", kind = "framework")]
        extern "C" { fn AXIsProcessTrusted() -> bool; fn CGPreflightPostEventAccess() -> bool; }
        Some(unsafe { Permissions { ax_trusted: AXIsProcessTrusted(), cg_post_event: CGPreflightPostEventAccess(), application_path: std::env::current_exe().ok().and_then(|p| p.ancestors().find(|p|p.extension().is_some_and(|e|e=="app")).map(|p|p.to_string_lossy().into_owned())).unwrap_or_default() } })
    }
    #[cfg(not(target_os = "macos"))]
    { None }
}
pub fn granted() -> Option<bool> { permissions().map(|p| p.ax_trusted && p.cg_post_event) }
pub fn update(status: &mut crate::device::Status) {
    status.accessibility_permissions = permissions();
    status.accessibility_granted = status.accessibility_permissions.as_ref().map(|p| p.ax_trusted && p.cg_post_event);
}

/// Called only by an explicit button click. Never grants or resets permission.
#[tauri::command]
pub fn open_accessibility_settings() -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        let result = std::process::Command::new("/usr/bin/open")
            .arg("x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility")
            .status()
            .map_err(|_| "无法打开系统设置，请前往“隐私与安全性 → 辅助功能”".to_string())?;
        if result.success() { Ok(()) }
        else { Err("无法打开系统设置，请前往“隐私与安全性 → 辅助功能”".into()) }
    }
    #[cfg(not(target_os = "macos"))]
    { Err("此权限设置仅适用于 macOS".into()) }
}

/// User-initiated navigation only; does not request, grant or reset TCC access.
#[tauri::command]
pub fn open_input_monitoring_settings() -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        let result = std::process::Command::new("/usr/bin/open")
            .arg("x-apple.systempreferences:com.apple.preference.security?Privacy_ListenEvent")
            .status()
            .map_err(|_| "无法打开系统设置，请前往“隐私与安全性 → 输入监控”".to_string())?;
        if result.success() { Ok(()) }
        else { Err("无法打开系统设置，请前往“隐私与安全性 → 输入监控”".into()) }
    }
    #[cfg(not(target_os = "macos"))]
    { Err("此权限设置仅适用于 macOS".into()) }
}
