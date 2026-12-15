//! 普通按键由设备 HID 发送；滚动和 Windows 音量使用系统输入 API。

// 严格限制为音量及播放控制虚拟键；每个动作都立即释放，失败时补一次释放。
fn volume_click(action: &str, mut send: impl FnMut(u16, bool) -> bool) -> Result<(), String> {
    let key = match action { "volume-up" => 0xaf, "volume-down" => 0xae, "volume-mute" => 0xad,
        "media-play-pause" => 0xb3, "media-previous" => 0xb1, "media-next" => 0xb0,
        _ => return Err("不支持的媒体动作".into()) };
    let down = send(key, false);
    let released = send(key, true);
    if !released { let _ = send(key, true); }
    if down && released { Ok(()) } else { Err("系统未完整接收媒体动作，请重试".into()) }
}

#[cfg(target_os = "windows")]
pub fn system_volume(action: &str) -> Result<(), String> {
    use windows_sys::Win32::UI::Input::KeyboardAndMouse::{SendInput, INPUT, INPUT_0, INPUT_KEYBOARD, KEYBDINPUT, KEYEVENTF_KEYUP};
    volume_click(action, |key, up| {
        let input = INPUT { r#type: INPUT_KEYBOARD, Anonymous: INPUT_0 { ki: KEYBDINPUT {
            wVk: key, wScan: 0, dwFlags: if up { KEYEVENTF_KEYUP } else { 0 }, time: 0, dwExtraInfo: 0,
        } } };
        unsafe { SendInput(1, &input, std::mem::size_of::<INPUT>() as i32) == 1 }
    })
}
#[cfg(target_os = "macos")]
pub fn system_volume(action: &str) -> Result<(), String> { crate::mac_media::send(action) }
#[cfg(not(any(target_os = "windows",target_os = "macos")))]
pub fn system_volume(_action: &str) -> Result<(), String> {
    Err("系统媒体控制目前仅支持 Windows".into())
}

#[cfg(test)]
mod volume_tests {
    use super::*;
    #[cfg(target_os = "windows")]
    #[test]
    #[ignore = "真实改变一次 Windows 系统音量，需由外部验收脚本测量并恢复原音量"]
    fn live_system_volume() {
        let action = std::env::var("AI_MICRO_TEST_VOLUME_ACTION").expect("必须显式指定验收动作");
        system_volume(&action).unwrap();
    }
    #[test]
    fn media_click_is_bounded_and_releases_even_when_down_fails() {
        for (action,key) in [("volume-up",0xaf),("volume-down",0xae),("volume-mute",0xad),("media-play-pause",0xb3),("media-previous",0xb1),("media-next",0xb0)] {
            let mut events=vec![];
            volume_click(action,|k,up|{events.push((k,up));true}).unwrap();
            assert_eq!(events,vec![(key,false),(key,true)]);
        }
        let mut events=vec![];
        assert!(volume_click("volume-mute",|k,up|{events.push((k,up));false}).is_err());
        assert_eq!(events,vec![(0xad,false),(0xad,true),(0xad,true)]);
        assert!(volume_click("shortcut",|_,_|panic!("非法动作不应发送")).is_err());
    }
}
/// 深链接仅由经过校验的本地桌面会话 ID 构造，不经过 cmd/PowerShell。
pub fn open_claude_session(url: &str) -> Result<(),String> {
    crate::claude_sessions::session_id_from_url(url).ok_or("会话链接无效")?;
    #[cfg(target_os="windows")]
    {
        use windows_sys::Win32::UI::{Shell::ShellExecuteW,WindowsAndMessaging::SW_SHOWNORMAL};
        let wide:Vec<u16>=url.encode_utf16().chain(Some(0)).collect();
        let verb:Vec<u16>="open".encode_utf16().chain(Some(0)).collect();
        // 深链接只负责路由；已显示但被遮挡的窗口还需要显式激活。
        // 先尝试激活，让桌面应用接收链接时已有前台权限。失败仍允许正常协议启动。
        let existing=claude_window();
        let _=activate_claude();
        // 已运行时向该桌面程序传递同一条协议链接，省去系统协议解析/激活代理。
        // 路径来自实际窗口进程，不猜安装目录；启动失败或尚未运行时仍走系统协议。
        use std::os::windows::process::CommandExt;
        let sent=existing.as_ref().is_some_and(|(_,path)|std::process::Command::new(path).arg(url)
            .creation_flags(windows_sys::Win32::System::Threading::CREATE_NO_WINDOW).spawn().is_ok());
        if !sent {
            let result=unsafe {ShellExecuteW(std::ptr::null_mut(),verb.as_ptr(),wide.as_ptr(),std::ptr::null(),std::ptr::null(),SW_SHOWNORMAL)};
            if result as isize <=32 {return Err("无法打开 Claude 会话，请检查 Claude 安装及链接权限".into());}
        }
        // 冷启动仍由会话服务在原有 8 秒期限内确认，避免把正常启动误判成激活失败。
        if existing.is_none() {return Ok(());}
        // Windows 激活跨线程异步完成，不能仅以链接已发送或 API 返回值判为置前成功。
        // 仅对这次用户按键做有界重试，不持续抢焦点；会话身份仍由会话服务单独确认。
        for attempt in 0..20 {
            if foreground().is_some_and(|p|matches("claude-desktop",&p)) {return Ok(());}
            if attempt==0 || attempt==8 {let _=activate_claude();}
            std::thread::sleep(std::time::Duration::from_millis(25));
        }
        if foreground().is_some_and(|p|matches("claude-desktop",&p)) {Ok(())}
        else {Err("已发送会话链接，但未能将 Claude 切到前台，请检查窗口是否被系统或其他软件阻止".into())}
    }
    #[cfg(target_os="macos")]
    { std::process::Command::new("/usr/bin/open").arg(url).status().map_err(|_|"无法打开 Claude 会话".to_string()).and_then(|s|if s.success(){Ok(())}else{Err("Claude 未接受会话链接".into())}) }
    #[cfg(not(any(target_os="windows",target_os="macos")))]
    {Err("当前系统尚不支持桌面会话跳转".into())}
}
#[cfg(target_os="windows")]
pub fn claude_running() -> bool { desktop_process_running(&["claude.exe"]) }
#[cfg(target_os="windows")]
fn desktop_process_running(names:&[&str]) -> bool {
    use windows_sys::Win32::{Foundation::{CloseHandle,INVALID_HANDLE_VALUE},System::Diagnostics::ToolHelp::{CreateToolhelp32Snapshot,Process32FirstW,Process32NextW,PROCESSENTRY32W,TH32CS_SNAPPROCESS}};
    unsafe {
        let snapshot=CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS,0);if snapshot==INVALID_HANDLE_VALUE{return false;}
        let mut entry:PROCESSENTRY32W=std::mem::zeroed();entry.dwSize=std::mem::size_of::<PROCESSENTRY32W>() as u32;
        let mut more=Process32FirstW(snapshot,&mut entry);let mut found=false;
        while more!=0 {
            let end=entry.szExeFile.iter().position(|c|*c==0).unwrap_or(entry.szExeFile.len());
            let executable=String::from_utf16_lossy(&entry.szExeFile[..end]);
            if names.iter().any(|name|executable.eq_ignore_ascii_case(name)){found=true;break;}
            more=Process32NextW(snapshot,&mut entry);
        }
        CloseHandle(snapshot);found
    }
}
#[cfg(target_os="macos")]
pub fn claude_running() -> bool {objc2_app_kit::NSWorkspace::sharedWorkspace().runningApplications().iter().any(|a| a.bundleURL().and_then(|u|u.path()).is_some_and(|p|matches("claude-desktop",&p.to_string())))}
#[cfg(not(any(target_os="windows",target_os="macos")))]
pub fn claude_running() -> bool {false}

// 旧版直接运行 WorkBuddy.exe，新版由它启动 versions 目录中的 WorkBuddy-app.exe。
// 进程快照和前台窗口共用精确文件名，避免将升级服务等辅助程序识别为主程序。
const WORKBUDDY_WINDOWS_EXES: &[&str] = &["workbuddy.exe", "workbuddy-app.exe"];

pub fn workbuddy_running()->bool {
    #[cfg(target_os="windows")]
    {desktop_process_running(WORKBUDDY_WINDOWS_EXES)}
    #[cfg(target_os="macos")]
    {objc2_app_kit::NSWorkspace::sharedWorkspace().runningApplications().iter().any(|a|a.bundleURL().and_then(|u|u.path()).is_some_and(|p|matches("workbuddy",&p.to_string())))}
    #[cfg(not(any(target_os="windows",target_os="macos")))]
    {false}
}
pub fn open_workbuddy_session(url:&str)->Result<(),String> {
    if !url.strip_prefix("workbuddy://chat/").is_some_and(crate::workbuddy_sessions::valid_id) {return Err("会话链接无效".into());}
    #[cfg(target_os="windows")]
    {
        use windows_sys::Win32::UI::{Shell::ShellExecuteW,WindowsAndMessaging::SW_SHOWNORMAL};
        let wide:Vec<u16>=url.encode_utf16().chain(Some(0)).collect();
        let verb:Vec<u16>="open".encode_utf16().chain(Some(0)).collect();
        // 协议链接只负责切换会话；后台窗口须显式唤起，最小化时恢复原布局。
        // 在发送链接前取得前台权限，避免链接已受理但窗口仍留在后台。
        let existing=agent_window("workbuddy");
        if existing.is_some() {let _=activate_windows_agent("workbuddy");}
        // 优先投递给已有主进程，避免 WorkBuddy 第二个进程启动初始化的延迟。
        let ipc_sent=match &existing {
            Some((window,path))=>crate::workbuddy_windows_ipc::send(*window,path,url)?,
            None=>false,
        };
        // 未发现兼容端点或明确拒绝才回退实际程序/系统协议，无需手动配置路径。
        use std::os::windows::process::CommandExt;
        let sent=ipc_sent || existing.as_ref().is_some_and(|(_,path)|std::process::Command::new(path).arg(url)
            .creation_flags(windows_sys::Win32::System::Threading::CREATE_NO_WINDOW).spawn().is_ok());
        if !sent {
            let result=unsafe {ShellExecuteW(std::ptr::null_mut(),verb.as_ptr(),wide.as_ptr(),std::ptr::null(),std::ptr::null(),SW_SHOWNORMAL)};
            if result as isize<=32 {return Err("无法打开 WorkBuddy 会话，请检查 WorkBuddy 安装及链接权限".into());}
        }
        // 未运行时保留原有协议启动行为；已运行时不能用深链成功代替前台确认。
        if existing.is_none() {return Ok(());}
        // 有界重试运行在会话工作线程，不阻塞 HID 心跳，也不持续抢焦点。
        for attempt in 0..20 {
            if foreground().is_some_and(|p|matches("workbuddy",&p)) {return Ok(());}
            if attempt==0 || attempt==8 {let _=activate_windows_agent("workbuddy");}
            std::thread::sleep(std::time::Duration::from_millis(25));
        }
        if foreground().is_some_and(|p|matches("workbuddy",&p)) {Ok(())}
        else {Err("已发送会话链接，但未能将 WorkBuddy 切到前台，请松开修饰键或鼠标、关闭菜单后重试".into())}
    }
    #[cfg(target_os="macos")]
    {
        let was_running=workbuddy_running();
        let mut child=std::process::Command::new("/usr/bin/open").arg(url).spawn().map_err(|_|"无法打开 WorkBuddy 会话")?;
        let start=std::time::Instant::now();
        loop {
            if let Some(exit)=child.try_wait().map_err(|_|"会话链接状态不可用")? {if !exit.success(){return Err("WorkBuddy 未接受会话链接".into());}break;}
            if start.elapsed()>std::time::Duration::from_secs(2) {let _=child.kill();let _=child.wait();return Err("打开会话链接超时".into());}
            std::thread::sleep(std::time::Duration::from_millis(20));
        }
        for attempt in 0..if was_running {40}else{320} {
            if foreground().is_some_and(|p|matches("workbuddy",&p)) {return Ok(());}
            if attempt==0 || attempt==10 {
                for app in objc2_app_kit::NSWorkspace::sharedWorkspace().runningApplications().iter() {
                    if app.bundleURL().and_then(|u|u.path()).is_some_and(|p|matches("workbuddy",&p.to_string())) {
                        let _=app.activateWithOptions(objc2_app_kit::NSApplicationActivationOptions::empty());
                    }
                }
            }
            std::thread::sleep(std::time::Duration::from_millis(25));
        }
        Err("已发送会话链接，但 WorkBuddy 尚未到前台，请检查窗口后重试".into())
    }
    #[cfg(not(any(target_os="windows",target_os="macos")))]
    {Err("当前系统尚不支持桌面会话跳转".into())}
}
#[cfg(target_os = "windows")]
pub fn foreground() -> Option<String> {
    use windows_sys::Win32::{
        Foundation::CloseHandle,
        System::Threading::{
            OpenProcess, QueryFullProcessImageNameW, PROCESS_QUERY_LIMITED_INFORMATION,
        },
        UI::WindowsAndMessaging::{GetForegroundWindow, GetWindowThreadProcessId},
    };
    unsafe {
        let hwnd = GetForegroundWindow();
        if hwnd.is_null() {
            return None;
        }
        let mut pid = 0;
        GetWindowThreadProcessId(hwnd, &mut pid);
        let h = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
        if h.is_null() {
            return None;
        }
        let mut buf = [0u16; 32768];
        let mut size = buf.len() as u32;
        let ok = QueryFullProcessImageNameW(h, 0, buf.as_mut_ptr(), &mut size);
        CloseHandle(h);
        if ok == 0 {
            return None;
        }
        Some(String::from_utf16_lossy(&buf[..size as usize]))
    }
}
#[cfg(target_os = "macos")]
pub fn foreground() -> Option<String> {
    let workspace = objc2_app_kit::NSWorkspace::sharedWorkspace();
    let app = workspace.frontmostApplication()?;
    // Electron 应用的可执行文件可能都叫 Electron，使用系统返回的应用包路径。
    Some(app.bundleURL()?.path()?.to_string())
}
#[cfg(not(any(target_os = "windows", target_os = "macos")))]
pub fn foreground() -> Option<String> {
    None
}
pub fn matches(agent: &str, path: &str) -> bool {
    let executable = path
        .rsplit(['\\', '/'])
        .next()
        .unwrap_or("")
        .to_ascii_lowercase();
    match agent {
        "antigravity" => executable == "antigravity.exe",
        "cursor" => ["cursor.exe", "cursor", "cursor.app"].contains(&executable.as_str()),
        "deepseek" => ["deepseek harness.exe", "deepseek harness", "deepseek harness.app"].contains(&executable.as_str()),
        "workbuddy" => WORKBUDDY_WINDOWS_EXES.contains(&executable.as_str())
            || matches!(executable.as_str(), "workbuddy" | "workbuddy.app"),
        "claude-desktop" => ["claude.exe", "claude", "claude.app"].contains(&executable.as_str()),
        "codex-desktop" => ["codex.exe", "codex", "codex.app"].contains(&executable.as_str()),
        _ => false,
    }
}

#[cfg(target_os = "windows")]
pub fn scroll(agent: &str, up: bool) -> Result<(), String> {
    use windows_sys::Win32::{Foundation::POINT, UI::{
        WindowsAndMessaging::{GetForegroundWindow, GetCursorPos, WindowFromPoint, GetAncestor, GA_ROOT},
        Input::KeyboardAndMouse::{GetAsyncKeyState, SendInput, INPUT, INPUT_MOUSE, INPUT_0, MOUSEINPUT, MOUSEEVENTF_WHEEL, VK_CONTROL, VK_SHIFT, VK_MENU, VK_LWIN, VK_RWIN},
    }};
    unsafe {
        let hwnd = GetForegroundWindow();
        if hwnd.is_null() || !foreground().is_some_and(|p| matches(agent, &p)) { return Err("目标应用不在前台".into()); }
        let mut cursor = POINT { x: 0, y: 0 };
        if GetCursorPos(&mut cursor) == 0 || GetAncestor(WindowFromPoint(cursor), GA_ROOT) != hwnd {
            return Err("请将鼠标停在对话正文上".into());
        }
        if [VK_CONTROL, VK_SHIFT, VK_MENU, VK_LWIN, VK_RWIN].iter().any(|key| GetAsyncKeyState(*key as i32) < 0) {
            return Err("请先松开修饰键".into());
        }
        let input = INPUT { r#type: INPUT_MOUSE, Anonymous: INPUT_0 { mi: MOUSEINPUT {
            dx: 0, dy: 0, mouseData: (if up { 120i32 } else { -120i32 }) as u32,
            dwFlags: MOUSEEVENTF_WHEEL, time: 0, dwExtraInfo: 0,
        } } };
        if GetForegroundWindow() != hwnd { return Err("目标窗口已切换".into()); }
        if SendInput(1, &input, std::mem::size_of::<INPUT>() as i32) != 1 { return Err("系统未接收滚轮事件".into()); }
        Ok(())
    }
}

#[cfg(target_os = "macos")]
pub fn scroll(agent: &str, up: bool) -> Result<(), String> {
    use std::ffi::c_void;
    #[repr(C)]
    #[derive(Clone, Copy)]
    struct Point { x: f64, y: f64 }
    #[link(name = "ApplicationServices", kind = "framework")]
    extern "C" {
        fn CGEventCreateScrollWheelEvent(source: *const c_void, units: u32, count: u32, wheel: i32, ...) -> *const c_void;
        fn CGEventCreate(source: *const c_void) -> *const c_void;
        fn CGEventGetLocation(event: *const c_void) -> Point;
        fn CGEventSetLocation(event: *const c_void, point: Point);
        fn CGEventPost(tap: u32, event: *const c_void);
        fn AXUIElementCreateSystemWide() -> *const c_void;
        fn AXUIElementCopyElementAtPosition(element: *const c_void, x: f32, y: f32, result: *mut *const c_void) -> i32;
        fn AXUIElementGetPid(element: *const c_void, pid: *mut i32) -> i32;
        fn CGEventSourceFlagsState(state: i32) -> u64;
    }
    #[link(name = "CoreFoundation", kind = "framework")]
    extern "C" { fn CFRelease(value: *const c_void); }
    if !foreground().is_some_and(|p| matches(agent, &p)) { return Err("目标应用不在前台".into()); }
    let app = objc2_app_kit::NSWorkspace::sharedWorkspace().frontmostApplication().ok_or("目标应用不可用")?;
    unsafe {
        if crate::accessibility::granted() != Some(true) { return Err("请在系统设置中允许 AI Micro Studio 使用辅助功能".into()); }
        if CGEventSourceFlagsState(0) & 0x1e0000 != 0 { return Err("请先松开修饰键".into()); }
        // Route like a real wheel at the current pointer, without moving it.
        // Hit-test the owning process first so another app cannot receive scroll.
        let cursor = CGEventCreate(std::ptr::null());
        if cursor.is_null() { return Err("无法读取鼠标位置".into()); }
        let point = CGEventGetLocation(cursor);
        CFRelease(cursor);
        let system = AXUIElementCreateSystemWide();
        if system.is_null() { return Err("无法确认鼠标指向的应用".into()); }
        let mut element = std::ptr::null();
        let hit = AXUIElementCopyElementAtPosition(system, point.x as f32, point.y as f32, &mut element);
        CFRelease(system);
        let mut owner = 0;
        let target_ok = hit == 0 && !element.is_null()
            && AXUIElementGetPid(element, &mut owner) == 0 && owner == app.processIdentifier();
        if !element.is_null() { CFRelease(element); }
        if !target_ok { return Err("请将鼠标停在目标应用的对话正文上".into()); }
        let event = CGEventCreateScrollWheelEvent(std::ptr::null(), 1, 1, if up { 3 } else { -3 });
        if event.is_null() { return Err("无法创建滚轮事件".into()); }
        if !foreground().is_some_and(|p| matches(agent, &p)) { CFRelease(event); return Err("目标窗口已切换".into()); }
        if objc2_app_kit::NSWorkspace::sharedWorkspace().frontmostApplication()
            .is_none_or(|current| current.processIdentifier() != app.processIdentifier()) {
            CFRelease(event); return Err("目标窗口已切换".into());
        }
        CGEventSetLocation(event, point);
        CGEventPost(0, event);
        CFRelease(event);
    }
    Ok(())
}

#[cfg(not(any(target_os = "windows", target_os = "macos")))]
pub fn scroll(_: &str, _: bool) -> Result<(), String> { Err("此系统暂不支持滚动".into()) }
#[cfg(target_os = "windows")]
fn claude_window() -> Option<(windows_sys::Win32::Foundation::HWND,String)> {
    use windows_sys::Win32::{Foundation::{HWND,LPARAM,CloseHandle},System::Threading::{OpenProcess,QueryFullProcessImageNameW,PROCESS_QUERY_LIMITED_INFORMATION},UI::WindowsAndMessaging::{EnumWindows,IsWindowVisible,GetWindowTextLengthW,GetWindowThreadProcessId,GetWindow,GW_OWNER,GetWindowLongW,GWL_EXSTYLE,WS_EX_TOOLWINDOW}};
    unsafe extern "system" fn visit(hwnd:HWND,param:LPARAM)->i32 {
        if IsWindowVisible(hwnd)==0 || GetWindowTextLengthW(hwnd)==0 || !GetWindow(hwnd,GW_OWNER).is_null()
            || GetWindowLongW(hwnd,GWL_EXSTYLE) as u32 & WS_EX_TOOLWINDOW !=0 {return 1;}
        let mut pid=0;GetWindowThreadProcessId(hwnd,&mut pid);let process=OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION,0,pid);
        if process.is_null(){return 1;}let mut buf=[0u16;32768];let mut size=buf.len() as u32;
        let ok=QueryFullProcessImageNameW(process,0,buf.as_mut_ptr(),&mut size);CloseHandle(process);
        if ok==0 {return 1;}
        let path=String::from_utf16_lossy(&buf[..size as usize]);
        if matches("claude-desktop",&path){*(param as *mut Option<(HWND,String)>)=Some((hwnd,path));return 0;}1
    }
    let mut found:Option<(HWND,String)>=None;
    unsafe {EnumWindows(Some(visit),&mut found as *mut _ as LPARAM);}
    found
}
#[cfg(target_os = "windows")]
pub fn activate_claude() -> Result<(),String> {
    use windows_sys::Win32::UI::WindowsAndMessaging::{ShowWindowAsync,IsIconic,GetForegroundWindow,SW_RESTORE,SetForegroundWindow};
    let (hwnd,_)=claude_window().ok_or("请先打开 Claude Code")?;
    unsafe {
        if GetForegroundWindow()==hwnd {return Ok(());}
        // 只还原最小化窗口，保留用户正常/最大化布局；异步操作不等待目标 UI 线程。
        if IsIconic(hwnd)!=0 {ShowWindowAsync(hwnd,SW_RESTORE);}
        if SetForegroundWindow(hwnd)==0{return crate::windows_activation::activate_from_device(hwnd);}}
    Ok(())
}
#[cfg(target_os = "macos")]
pub fn activate_claude() -> Result<(),String> {
    use objc2_app_kit::{NSWorkspace, NSWorkspaceOpenConfiguration};
    let workspace = NSWorkspace::sharedWorkspace();
    for app in workspace.runningApplications().iter() {
        let Some(url) = app.bundleURL() else { continue; };
        if url.path().is_some_and(|p| matches("claude-desktop", &p.to_string())) {
            // Launch Services sends a reopen request to the existing app and
            // restores its windows; deprecated ignoringOtherApps has no effect.
            app.unhide();
            let options = NSWorkspaceOpenConfiguration::configuration();
            options.setActivates(true);
            options.setHides(false);
            options.setHidesOthers(false);
            options.setCreatesNewApplicationInstance(false);
            options.setAddsToRecentItems(false);
            options.setPromptsUserIfNeeded(false);
            workspace.openApplicationAtURL_configuration_completionHandler(&url, &options, None);
            return Ok(()); // Device worker separately verifies actual foreground.
        }
    }
    Err("请先打开 Claude Code".into())
}
#[cfg(not(any(target_os = "windows", target_os = "macos")))]
pub fn activate_claude() -> Result<(),String> {Err("此系统暂不支持唤起应用".into())}

#[cfg(test)]
mod tests {
    use super::matches;

    #[test]
    fn invalid_session_links_are_rejected_before_window_or_process_actions() {
        for url in ["https://claude.ai/epitaxy/local_1", "claude://claude.ai/epitaxy/local_1?q=prompt", "claude://claude.ai/epitaxy/../settings", "claude://claude.ai/epitaxy/local_1\" --flag"] {
            assert_eq!(super::open_claude_session(url),Err("会话链接无效".into()));
        }
        for url in ["https://workbuddy/chat/one", "workbuddy://chat/", "workbuddy://chat/one?q=prompt", "workbuddy://chat/../settings", "workbuddy://chat/one\" --flag"] {
            assert_eq!(super::open_workbuddy_session(url),Err("会话链接无效".into()));
        }
    }

    /// 仅手动运行：实际发送会话跳转，不输入或发送对话内容。
    #[cfg(target_os="windows")]
    #[test]
    #[ignore = "需要用户授权操作已打开的 Claude 窗口，以及 AI_MICRO_TEST_CLAUDE_URL"]
    fn live_claude_session_open() {
        let url=std::env::var("AI_MICRO_TEST_CLAUDE_URL").expect("缺少测试会话链接");
        let before=super::foreground().is_some_and(|p|matches("claude-desktop",&p));
        let started=std::time::Instant::now();
        let result=super::open_claude_session(&url);
        eprintln!("claude_open before_foreground={before} elapsed_ms={} foreground={} result={result:?}",started.elapsed().as_millis(),super::foreground().is_some_and(|p|matches("claude-desktop",&p)));
        assert!(result.is_ok(),"{result:?}");
        assert!(super::foreground().is_some_and(|p|matches("claude-desktop",&p)));
    }

    #[cfg(target_os="windows")]
    #[test]
    #[ignore = "需要用户授权真实窗口与临时热键测试，且 Claude 当前不在前台"]
    fn live_claude_hotkey_activation_and_cleanup() {
        use windows_sys::Win32::UI::Input::KeyboardAndMouse::{RegisterHotKey,UnregisterHotKey,MOD_NOREPEAT,VK_F24,GetAsyncKeyState};
        let (hwnd,_)=super::claude_window().expect("Claude 未打开");
        assert!(!super::foreground().is_some_and(|p|matches("claude-desktop",&p)),"需要后台 Claude");
        let start=std::time::Instant::now();
        crate::windows_activation::activate_from_device(hwnd).unwrap();
        while start.elapsed()<std::time::Duration::from_millis(500) && !super::foreground().is_some_and(|p|matches("claude-desktop",&p)) {std::thread::sleep(std::time::Duration::from_millis(10));}
        assert!(super::foreground().is_some_and(|p|matches("claude-desktop",&p)));
        unsafe {
            assert!(GetAsyncKeyState(VK_F24 as i32)>=0,"F24 必须已释放");
            assert_ne!(RegisterHotKey(std::ptr::null_mut(),0x414A,MOD_NOREPEAT,VK_F24 as u32),0,"临时热键必须已注销");
            UnregisterHotKey(std::ptr::null_mut(),0x414A);
        }
        eprintln!("hotkey_activation foreground_verified_ms={} key_released=true registration_released=true",start.elapsed().as_millis());
    }

    #[test]
    fn workbuddy_recognizes_both_windows_main_executables_only() {
        for path in [r"C:\Apps\WorkBuddy\WorkBuddy.exe", r"E:\Apps\WorkBuddy\versions\5.13.1\WorkBuddy-app.exe", "WORKBUDDY-APP.EXE"] {
            assert!(matches("workbuddy", path));
            assert!(!matches("claude-desktop", path));
        }
        for name in ["WorkBuddyUpdateService.exe", "WorkBuddy-app-helper.exe", "OtherWorkBuddy-app.exe",
                     "WorkBuddy-app.exe.bak", "WorkBuddy-app.app", "AiMicroWorkBuddyFixture.exe"] {
            assert!(!matches("workbuddy", name));
        }
    }

    #[test]
    fn foreground_matches_exact_application_bundles_and_windows_executables() {
        for (agent, name) in [("workbuddy", "WorkBuddy"), ("claude-desktop", "Claude"), ("codex-desktop", "Codex")] {
            assert!(matches(agent, &format!("/Applications/{name}.app")));
            assert!(matches(agent, &format!("/Users/test/Applications/{name}.app")));
            assert!(matches(agent, &format!("C:\\Programs\\{name}\\{name}.exe")));
            assert!(!matches(agent, "/Applications/Unrelated.app"));
            assert!(!matches(agent, &format!("/Applications/{name} Helper.app")));
            assert!(!matches(agent, &format!("/Applications/{name}.app/Contents/MacOS/Electron")));
            assert!(!matches(agent, &format!("/Applications/{name}.app.backup")));
        }
        assert!(!matches("workbuddy", "/Applications/Claude.app"));
        assert!(!matches("unknown", "/Applications/WorkBuddy.app"));
    }
}

#[cfg(target_os = "windows")]
fn agent_window(agent:&str) -> Option<(windows_sys::Win32::Foundation::HWND,String)> {
    use windows_sys::Win32::{Foundation::{HWND,LPARAM,CloseHandle},System::Threading::{OpenProcess,QueryFullProcessImageNameW,PROCESS_QUERY_LIMITED_INFORMATION},UI::WindowsAndMessaging::{EnumWindows,IsWindowVisible,GetClassNameW,GetWindowTextW,GetWindowTextLengthW,GetWindowThreadProcessId,GetWindow,GW_OWNER,GetWindowLongW,GWL_EXSTYLE,WS_EX_TOOLWINDOW}};
    unsafe extern "system" fn visit(hwnd:HWND,param:LPARAM)->i32 {
        if GetWindowTextLengthW(hwnd)==0 || !GetWindow(hwnd,GW_OWNER).is_null()
            || GetWindowLongW(hwnd,GWL_EXSTYLE) as u32 & WS_EX_TOOLWINDOW !=0 {return 1;}
        let mut pid=0;GetWindowThreadProcessId(hwnd,&mut pid);let process=OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION,0,pid);
        if process.is_null(){return 1;}let mut buf=[0u16;32768];let mut size=buf.len() as u32;
        let ok=QueryFullProcessImageNameW(process,0,buf.as_mut_ptr(),&mut size);CloseHandle(process);
        if ok==0 {return 1;}
        let path=String::from_utf16_lossy(&buf[..size as usize]);
        let state=&mut *(param as *mut (&str,Option<(HWND,String)>));
        if !matches(state.0,&path) { return 1; }
        if IsWindowVisible(hwnd) != 0 {
            state.1 = Some((hwnd, path));
            return 0;
        }
        if state.0 == "deepseek" && state.1.is_none() {
            let mut class = [0u16; 64];
            let n = GetClassNameW(hwnd, class.as_mut_ptr(), class.len() as i32);
            let mut title = vec![0u16; GetWindowTextLengthW(hwnd) as usize + 1];
            let len = GetWindowTextW(hwnd, title.as_mut_ptr(), title.len() as i32);
            if String::from_utf16_lossy(&class[..n as usize]) == "Chrome_WidgetWin_1"
                && String::from_utf16_lossy(&title[..len as usize]).ends_with("DeepSeek Harness") {
                state.1 = Some((hwnd, path));
            }
        }
        1
    }
    let mut state:( &str,Option<(HWND,String)>)=(agent,None);
    unsafe {EnumWindows(Some(visit),&mut state as *mut _ as LPARAM);}
    state.1
}
#[cfg(target_os = "windows")]
pub fn activate_agent(agent:&str) -> Result<(),String> {
    if !crate::deepseek::supported(agent){return Err("不支持的 Agent".into());}
    activate_windows_agent(agent)
}
#[cfg(target_os = "windows")]
fn activate_windows_agent(agent:&str) -> Result<(),String> {
    use windows_sys::Win32::UI::WindowsAndMessaging::{ShowWindowAsync,IsWindowVisible,IsIconic,GetForegroundWindow,SW_RESTORE,SetForegroundWindow};
    let (hwnd,executable)=agent_window(agent).ok_or("请先打开目标 Agent")?;
    unsafe {
        if agent == "deepseek" && IsWindowVisible(hwnd) == 0 {
            // 让 Harness 的单实例入口恢复 Electron 页面。直接显示 HWND 会留下停在旧会话的画面。
            std::process::Command::new(executable).spawn()
                .map_err(|_| "无法从托盘唤起 DeepSeek Harness")?;
            let deadline = std::time::Instant::now() + std::time::Duration::from_secs(3);
            while IsWindowVisible(hwnd) == 0 {
                if std::time::Instant::now() >= deadline {
                    return Err("DeepSeek Harness 未恢复主窗口".into());
                }
                std::thread::sleep(std::time::Duration::from_millis(25));
            }
        }
        if GetForegroundWindow()==hwnd {return Ok(());}
        if IsIconic(hwnd)!=0 {ShowWindowAsync(hwnd,SW_RESTORE);}
        if SetForegroundWindow(hwnd)==0{return crate::windows_activation::activate_from_device(hwnd);}}
    Ok(())
}

#[cfg(target_os="macos")]
pub fn activate_agent(agent:&str)->Result<(),String>{
    use objc2_app_kit::{NSWorkspace, NSWorkspaceOpenConfiguration};
    if !crate::deepseek::supported(agent){return Err("不支持的 Agent".into());}
    let workspace=NSWorkspace::sharedWorkspace();
    let apps:Vec<_>=workspace.runningApplications().iter().filter(|app|
        app.bundleURL().and_then(|u|u.path()).is_some_and(|p|matches(agent,&p.to_string()))).collect();
    if apps.len()!=1{return Err("请先打开且只保留一个目标 Agent 实例".into());}
    let app=&apps[0];let url=app.bundleURL().ok_or("目标应用路径不可用")?;
    app.unhide();
    let options=NSWorkspaceOpenConfiguration::configuration();
    options.setActivates(true);options.setHides(false);options.setHidesOthers(false);
    options.setCreatesNewApplicationInstance(false);options.setAddsToRecentItems(false);options.setPromptsUserIfNeeded(false);
    workspace.openApplicationAtURL_configuration_completionHandler(&url,&options,None);
    Ok(()) // 会话服务继续核对实际前台，不以 API 返回代替验收。
}
#[cfg(not(any(target_os="windows",target_os="macos")))]
pub fn activate_agent(_agent:&str)->Result<(),String>{Err("当前系统尚不支持 Agent 会话切换".into())}

/// Cursor 主应用运行检查，启动器不能复用已经运行且没有调试端口的实例。
pub fn cursor_agents_running()->bool {
    #[cfg(target_os="windows")] {desktop_process_running(&["Cursor.exe"])}
    #[cfg(target_os="macos")] {objc2_app_kit::NSWorkspace::sharedWorkspace().runningApplications().iter().any(|a|a.bundleURL().and_then(|u|u.path()).is_some_and(|p|matches("cursor",&p.to_string())))}
    #[cfg(not(any(target_os="windows",target_os="macos")))] {false}
}
