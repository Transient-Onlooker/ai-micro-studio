//! 本机动作正文与设备布局分开保存。设备只能引用本机已有的动作，不能传入命令文本。
use crate::layers::{Connection, Service};
use serde::{Deserialize, Serialize};
use std::{
    fs,
    io::Write,
    path::PathBuf,
    sync::{
        atomic::{AtomicBool, Ordering},
        Mutex,
    },
};
use tauri::Manager;
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogKind};

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Action {
    id: String,
    kind: String,
    value: String,
}
#[derive(Default)]
pub struct Store {
    lock: Mutex<()>,
    busy: AtomicBool,
}

#[tauri::command]
pub fn list_layer_apps() -> Vec<(String, String)> {
    let mut found = Vec::new();
    for (name, root, path) in [
        ("记事本", "SystemRoot", "System32/notepad.exe"),
        ("计算器", "SystemRoot", "System32/calc.exe"),
        ("画图", "SystemRoot", "System32/mspaint.exe"),
        (
            "Visual Studio Code",
            "LOCALAPPDATA",
            "Programs/Microsoft VS Code/Code.exe",
        ),
        (
            "Chrome",
            "ProgramFiles",
            "Google/Chrome/Application/chrome.exe",
        ),
        ("微信", "ProgramFiles", "Tencent/Weixin/Weixin.exe"),
        (
            "Word",
            "ProgramFiles",
            "Microsoft Office/root/Office16/WINWORD.EXE",
        ),
        (
            "Excel",
            "ProgramFiles",
            "Microsoft Office/root/Office16/EXCEL.EXE",
        ),
        (
            "GitHub Desktop",
            "LOCALAPPDATA",
            "GitHubDesktop/GitHubDesktop.exe",
        ),
    ] {
        if let Some(p) = std::env::var_os(root)
            .map(PathBuf::from)
            .map(|d| d.join(path))
            .filter(|p| p.is_file())
        {
            found.push((name.to_string(), p.to_string_lossy().replace('/', "\\")));
        }
    }
    found
}
#[tauri::command]
pub async fn choose_layer_app(app: tauri::AppHandle) -> Result<Option<String>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        app.dialog()
            .file()
            .add_filter("Applications", &["exe"])
            .blocking_pick_file()
            .map(|p| {
                p.into_path()
                    .map(|x| x.to_string_lossy().into_owned())
                    .map_err(|_| "无效的本地路径".to_string())
            })
            .transpose()
    })
    .await
    .map_err(|_| "无法选择应用程序")?
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Target {
    agent: String,
    binding: crate::config::Binding,
}
fn target(value: &str, slot: &str) -> Result<Target, String> {
    let t: Target = serde_json::from_str(value).map_err(|_| "应用动作格式不正确")?;
    if !matches!(t.agent.as_str(), "workbuddy" | "claude-desktop") {
        return Err("应用未接入".into());
    }
    let mut c = crate::config::Config::default();
    c.bindings.clear();
    c.bindings
        .insert(format!("{}:{slot}", t.agent), t.binding.clone());
    c.validate()?;
    Ok(t)
}

pub fn agent_binding(
    app: &tauri::AppHandle,
    conn: &Connection,
    key: &str,
    id: &str,
) -> Option<crate::config::Binding> {
    let layer = conn.active();
    if !bound(conn, key, id) {
        return None;
    }
    let action = load(&file(app).ok()?)
        .ok()?
        .into_iter()
        .find(|a| a.id == id && a.kind == "agent")?;
    let (slot, _) = crate::protocol::input_slot(&layer.agent, key)?;
    let t = target(&action.value, slot.split_once(':')?.1).ok()?;
    (t.agent == layer.agent).then_some(t.binding)
}

fn bound(conn: &Connection, key: &str, id: &str) -> bool {
    let layer = conn.active();
    !(layer.sessions && crate::claude_sessions::key_index(key).is_some())
        && layer.keys.iter().any(|(slot, steps)| {
            slot.split(':').next() == Some(key)
                && steps.len() == 1
                && steps[0].as_str().and_then(|s| s.strip_prefix("host:")) == Some(id)
        })
}

#[derive(Deserialize)]
#[serde(untagged, deny_unknown_fields)]
enum Step {
    Wait(u32),
    Chord(String),
    App { app: String },
    Text { text: String },
}
fn key_codes(report: &str) -> Result<Vec<u16>, String> {
    if report.len() != 14 || !report.bytes().all(|c| c.is_ascii_hexdigit()) {
        return Err("按键编码无效".into());
    }
    let raw: Vec<u8> = (0..14)
        .step_by(2)
        .map(|i| u8::from_str_radix(&report[i..i + 2], 16).unwrap())
        .collect();
    let mut keys = Vec::new();
    for (bit, vk) in [0xa2, 0xa0, 0xa4, 0x5b, 0xa3, 0xa1, 0xa5, 0x5c]
        .into_iter()
        .enumerate()
    {
        if raw[0] & (1 << bit) != 0 {
            keys.push(vk);
        }
    }
    for &k in &raw[1..] {
        let vk = match k {
            0 => continue,
            4..=29 => k + 61,
            30..=38 => k + 19,
            39 => 48,
            40 => 13,
            41 => 27,
            42 => 8,
            43 => 9,
            44 => 32,
            45..=49 => [189, 187, 219, 221, 220][(k - 45) as usize],
            51..=56 => [186, 222, 192, 188, 190, 191][(k - 51) as usize],
            58..=69 => k + 54,
            73..=82 => [45, 36, 33, 46, 35, 34, 39, 37, 40, 38][(k - 73) as usize],
            _ => return Err("组合宏暂不支持这个按键".into()),
        } as u16;
        if keys.contains(&vk) {
            return Err("按键重复".into());
        }
        keys.push(vk);
    }
    if keys.is_empty() {
        return Err("快捷键为空".into());
    }
    Ok(keys)
}
fn sequence(value: &str) -> Result<Vec<Step>, String> {
    let steps: Vec<Step> = serde_json::from_str(value).map_err(|_| "宏格式无效")?;
    if !(1..=16).contains(&steps.len()) {
        return Err("宏最多 16 步".into());
    }
    for s in &steps {
        match s {
            Step::Wait(1..=5000) => (),
            Step::Wait(_) => return Err("等待时间无效".into()),
            Step::Chord(k) => {
                key_codes(k)?;
            }
            Step::Text { text } => Action {
                id: String::new(),
                kind: "text".into(),
                value: text.clone(),
            }
            .validate()?,
            Step::App { app } => Action {
                id: String::new(),
                kind: "app".into(),
                value: app.clone(),
            }
            .validate()?,
        }
    }
    Ok(steps)
}

pub(crate) fn validate_cli_action(kind:&str, value:&str)->Result<(),String>{
    if !matches!(kind,"text"|"url"|"command"|"app"|"macro-preview"){return Err("CLI 不支持此本机动作".into());}
    Action{id:String::new(),kind:kind.into(),value:value.into()}.validate()
}

impl Action {
    fn validate(&self) -> Result<(), String> {
        if self.value.trim().is_empty() || self.value.len() > 2048 || self.value.contains('\0') {
            return Err("动作内容为空或超过 2048 字节".into());
        }
        match self.kind.as_str() {
            "text" if !self.value.chars().any(|c| c.is_control() && c != '\n') => Ok(()),
            "agent" => target(&self.value, "K11:press").map(|_| ()),
            "macro-preview" => sequence(&self.value).map(|_| ()),
            "prompt" if !self.value.chars().any(char::is_control) => Ok(()),
            "prompt" => Err("提示词仅支持单行文本，避免换行触发发送".into()),
            "app" => {
                let p = std::path::Path::new(&self.value);
                if p.is_absolute()
                    && p.is_file()
                    && p.extension().is_some_and(|e| e.eq_ignore_ascii_case("exe"))
                {
                    Ok(())
                } else {
                    Err("请填写本机已存在的 .exe 绝对路径".into())
                }
            }
            "url" => {
                let url = reqwest::Url::parse(&self.value).map_err(|_| "网址格式错误")?;
                if matches!(url.scheme(), "http" | "https")
                    && url.has_host()
                    && url.username().is_empty()
                    && url.password().is_none()
                    && !self.value.chars().any(char::is_control)
                {
                    Ok(())
                } else {
                    Err("仅支持不带凭据的 HTTP 或 HTTPS 网址".into())
                }
            }
            "command" if !self.value.chars().any(char::is_control) => Ok(()),
            _ => Err("不支持的动作或命令格式".into()),
        }
    }
}

// 只同步动作类型和既有引用。路径、命令及文本保存在本机。
pub(crate) fn host_hints(app: &tauri::AppHandle) -> Result<std::collections::BTreeMap<String, u8>, String> {
    Ok(load(&file(app)?)?.into_iter().map(|a| {
        let code = match a.kind.as_str() {
            "app" => 5,
            "url" => 6,
            "text" | "prompt" => 7,
            "command" => 8,
            "agent" => 9,
            "macro-preview" => 10,
            _ => 4,
        };
        (a.id.to_ascii_lowercase(), code)
    }).collect())
}

fn file(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    Ok(app
        .path()
        .app_config_dir()
        .map_err(|_| "找不到 Studio 配置目录")?
        .join("local-actions.json"))
}
fn load(path: &std::path::Path) -> Result<Vec<Action>, String> {
    match fs::read(path) {
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(vec![]),
        Err(_) => Err("本机动作无法读取".into()),
        Ok(bytes) => {
            serde_json::from_slice(&bytes).map_err(|_| "本机动作文件损坏，已停止写入".into())
        }
    }
}
#[tauri::command]
pub fn list_host_actions(app: tauri::AppHandle) -> Result<Vec<Action>, String> {
    load(&file(&app)?)
}
#[tauri::command]
pub fn save_host_action(
    app: tauri::AppHandle,
    kind: String,
    value: String,
) -> Result<String, String> {
    let action = Action {
        id: uuid::Uuid::new_v4().to_string(),
        kind,
        value,
    };
    action.validate()?;
    let service = app.state::<Store>();
    let _guard = service.lock.lock().map_err(|_| "本机动作服务不可用")?;
    let target = file(&app)?;
    let parent = target.parent().ok_or("配置目录错误")?;
    fs::create_dir_all(parent).map_err(|_| "无法创建本机配置目录")?;
    let mut actions = load(&target)?;
    if let Some(old) = actions
        .iter()
        .find(|a| a.kind == action.kind && a.value == action.value)
    {
        return Ok(old.id.clone());
    }
    let id = action.id.clone();
    actions.push(action);
    let mut tmp = tempfile::NamedTempFile::new_in(parent).map_err(|_| "无法创建本机配置")?;
    serde_json::to_writer(&mut tmp, &actions).map_err(|_| "本机动作写入失败")?;
    tmp.flush()
        .and_then(|_| tmp.as_file().sync_all())
        .map_err(|_| "无法保存本机动作")?;
    tmp.persist(target).map_err(|_| "本机动作文件被占用")?;
    Ok(id)
}

#[cfg(target_os = "windows")]
fn run(
    app: &tauri::AppHandle,
    action: Action,
    agent: &str,
    live: &dyn Fn() -> bool,
) -> Result<(), String> {
    use std::os::windows::process::CommandExt;
    use std::process::Command;
    use windows_sys::Win32::UI::{
        Input::KeyboardAndMouse::*,
        Shell::ShellExecuteW,
        WindowsAndMessaging::{GetForegroundWindow, SW_SHOWNORMAL},
    };
    action.validate()?;
    if !live() {
        return Err("键盘已切换，已取消动作".into());
    }
    match action.kind.as_str() {
        "command" => {
            let dir = app.path().home_dir().map_err(|_| "用户目录不可用")?;
            let approved = app
                .dialog()
                .message(format!(
                    "Run the following command with cmd.exe in {}?\n\n{}",
                    dir.display(),
                    action.value
                ))
                .title("AI Micro Studio · Confirm Command")
                .kind(MessageDialogKind::Warning)
                .buttons(MessageDialogButtons::OkCancelCustom(
                    "Run".into(),
                    "Cancel".into(),
                ))
                .blocking_show();
            if !approved || !live() {
                return Err("命令已取消或层已变化".into());
            }
            let system = std::env::var_os("SystemRoot").ok_or("缺少系统目录")?;
            Command::new(PathBuf::from(system).join("System32/cmd.exe"))
                .args(["/D", "/S", "/C"])
                .raw_arg(&action.value)
                .current_dir(dir)
                .creation_flags(0x08000000)
                .spawn()
                .map_err(|_| "命令启动失败")?;
        }
        "app" => {
            Command::new(&action.value)
                .spawn()
                .map_err(|_| "应用启动失败")?;
        }
        "url" => {
            let wide: Vec<u16> = action.value.encode_utf16().chain(Some(0)).collect();
            let result = unsafe {
                ShellExecuteW(
                    std::ptr::null_mut(),
                    std::ptr::null(),
                    wide.as_ptr(),
                    std::ptr::null(),
                    std::ptr::null(),
                    SW_SHOWNORMAL,
                )
            };
            if result as isize <= 32 {
                return Err("打开网址失败".into());
            }
        }
        "macro-preview" => {
            let start_window = unsafe { GetForegroundWindow() };
            let mut launched = None;
            for step in sequence(&action.value)? {
                if !live() {
                    return Err("层已变化，宏已停止".into());
                }
                if let Step::Wait(ms) = step {
                    std::thread::sleep(std::time::Duration::from_millis(ms as u64));
                    continue;
                }
                if let Step::App { app: path } = step {
                    launched = Some(Command::new(path).spawn().map_err(|_| "启动应用失败")?.id());
                    continue;
                }
                let window = unsafe { GetForegroundWindow() };
                let mut pid = 0;
                unsafe {
                    windows_sys::Win32::UI::WindowsAndMessaging::GetWindowThreadProcessId(
                        window, &mut pid,
                    );
                }
                if window.is_null()
                    || launched.map_or(window != start_window, |expected| pid != expected)
                {
                    return Err("前台窗口已变化或应用尚未就绪，宏已停止".into());
                }
                let active = || live() && unsafe { GetForegroundWindow() } == window;
                match step {
                    Step::Text { text } => run(
                        app,
                        Action {
                            id: String::new(),
                            kind: "text".into(),
                            value: text,
                        },
                        agent,
                        &active,
                    )?,
                    Step::Chord(report) => {
                        let keys = key_codes(&report)?;
                        let events: Vec<INPUT> = keys
                            .iter()
                            .map(|k| (k, 0))
                            .chain(keys.iter().rev().map(|k| (k, KEYEVENTF_KEYUP)))
                            .map(|(&w_vk, up)| INPUT {
                                r#type: INPUT_KEYBOARD,
                                Anonymous: INPUT_0 {
                                    ki: KEYBDINPUT {
                                        wVk: w_vk,
                                        wScan: 0,
                                        dwFlags: up
                                            | if matches!(
                                                w_vk,
                                                33..=40 | 45 | 46 | 91 | 92 | 163 | 165
                                            ) {
                                                KEYEVENTF_EXTENDEDKEY
                                            } else {
                                                0
                                            },
                                        time: 0,
                                        dwExtraInfo: 0,
                                    },
                                },
                            })
                            .collect();
                        if !active()
                            || [VK_CONTROL, VK_SHIFT, VK_MENU, VK_LWIN, VK_RWIN]
                                .iter()
                                .any(|&k| unsafe { GetAsyncKeyState(k as i32) } < 0)
                            || unsafe {
                                SendInput(
                                    events.len() as u32,
                                    events.as_ptr(),
                                    std::mem::size_of::<INPUT>() as i32,
                                )
                            } != events.len() as u32
                        {
                            return Err("输入被中断，宏已停止".into());
                        }
                    }
                    _ => unreachable!(),
                }
            }
        }
        "prompt" | "text" => {
            // 使用 Unicode 键盘事件，不占用剪贴板，也不发送回车。
            let window = unsafe { GetForegroundWindow() };
            if window.is_null()
                || (action.kind == "prompt"
                    && !agent.is_empty()
                    && !crate::platform::foreground()
                        .is_some_and(|p| crate::platform::matches(agent, &p)))
            {
                return Err("提示词未输入，请先选中目标输入框".into());
            }
            let events: Vec<INPUT> = action
                .value
                .encode_utf16()
                .flat_map(|w| {
                    [0, KEYEVENTF_KEYUP].map(|up| INPUT {
                        r#type: INPUT_KEYBOARD,
                        Anonymous: INPUT_0 {
                            ki: KEYBDINPUT {
                                wVk: 0,
                                wScan: w,
                                dwFlags: KEYEVENTF_UNICODE | up,
                                time: 0,
                                dwExtraInfo: 0,
                            },
                        },
                    })
                })
                .collect();
            if !live()
                || unsafe { GetForegroundWindow() } != window
                || [VK_CONTROL, VK_SHIFT, VK_MENU, VK_LWIN, VK_RWIN]
                    .iter()
                    .any(|&k| unsafe { GetAsyncKeyState(k as i32) } < 0)
                || unsafe {
                    SendInput(
                        events.len() as u32,
                        events.as_ptr(),
                        std::mem::size_of::<INPUT>() as i32,
                    )
                } != events.len() as u32
            {
                return Err("焦点已变化、修饰键按下或系统未接收输入".into());
            }
        }
        _ => return Err("未知动作".into()),
    }
    Ok(())
}
#[cfg(not(target_os = "windows"))]
fn run(_: &tauri::AppHandle, _: Action, _: &str, _: &dyn Fn() -> bool) -> Result<(), String> {
    Err("本机动作目前只在 Windows 测试版启用".into())
}

pub fn dispatch(app: &tauri::AppHandle, conn: &Connection, key: &str, id: &str) {
    let layer = conn.active();
    if !bound(conn, key, id) {
        return;
    }
    if app.state::<Store>().busy.swap(true, Ordering::AcqRel) {
        return;
    }
    let (epoch, generation) = (conn.device.epoch, conn.generation);
    let app = app.clone();
    let id = id.to_owned();
    let agent = layer.agent.clone();
    let start = std::time::Instant::now();
    std::thread::spawn(move || {
        let result = (|| {
            let action = load(&file(&app)?)?
                .into_iter()
                .find(|a| a.id == id)
                .ok_or("本机没有绑定此动作")?;
            if start.elapsed().as_millis() > 200 {
                return Err("动作已过期".into());
            }
            run(&app, action, &agent, &|| {
                app.state::<Service>().live(epoch, generation)
            })
        })();
        if let Ok(mut status) = app.state::<crate::State>().status.lock() {
            status.last_action = Some(result.err().unwrap_or_else(|| "本机动作已执行".into()));
        }
        app.state::<Store>().busy.store(false, Ordering::Release);
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn validates_mixed_steps_and_rejects_untyped_commands() {
        assert_eq!(key_codes("01060000000000").unwrap(), vec![162, 67]);
        assert!(sequence(r#"["01060000000000",200,{"text":"中文"}]"#).is_ok());
        for bad in [
            r#"[{"command":"whoami"}]"#,
            r#"[{"text":"x","app":"y"}]"#,
            "[0]",
            "[5001]",
            "[]",
            r#"["00000000000000"]"#,
        ] {
            assert!(sequence(bad).is_err());
        }
    }
    #[test]
    fn actions_are_typed_and_never_accept_newline_submit() {
        let valid = |kind: &str, value: &str| {
            Action {
                id: "test".into(),
                kind: kind.into(),
                value: value.into(),
            }
            .validate()
            .is_ok()
        };
        assert!(valid("prompt", "帮我看一下这段代码"));
        assert!(!valid("prompt", "发送\r\n"));
        assert!(!valid("url", "file:///C:/x.exe"));
        assert!(!valid("url", "https://name:pw@site.invalid"));
        assert!(valid("url", "https://example.org/"));
        assert!(!valid("app", "example.exe"));
        assert!(!valid("command", ""));
    }
}
