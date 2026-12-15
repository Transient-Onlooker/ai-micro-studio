//! 复用 WorkBuddy/Electron 的单实例会话链接投递，避免为每个按键启动第二个进程。
//! 协议依据 Chromium 138 chrome_process_finder.cc 和 Electron 37 的 ProcessSingleton 补丁。
use windows_sys::Win32::{Foundation::HWND, System::DataExchange::COPYDATASTRUCT,
    UI::WindowsAndMessaging::{FindWindowExW,GetWindowTextW,GetWindowThreadProcessId,
        SendMessageTimeoutW,AllowSetForegroundWindow,HWND_MESSAGE,WM_COPYDATA,SMTO_ABORTIFHUNG,SMTO_ERRORONEXIT}};

fn payload(exe:&str,url:&str)->Result<Vec<u16>,String> {
    if !std::path::Path::new(exe).is_absolute() || !crate::platform::matches("workbuddy",exe)
        || exe.contains(['\0','"']) || !url.strip_prefix("workbuddy://chat/").is_some_and(crate::workbuddy_sessions::valid_id) {
        return Err("WorkBuddy 会话投递参数无效".into());
    }
    let directory=std::path::Path::new(exe).parent().and_then(|p|p.to_str()).ok_or("WorkBuddy 安装路径无效")?;
    // 路径与 URL 是两个独立带引号的参数；不携带命令、额外数据或用户正文。
    Ok(format!("START\0{directory}\0\"{exe}\" \"{url}\"\0").encode_utf16().collect())
}

fn candidate_matches(pid:u32,owner:u32,title:&str)->bool {
    pid!=0 && pid==owner && std::path::Path::new(title).is_absolute()
}

fn receipt(sent:bool,accepted:usize)->Result<bool,String> {
    if !sent {
        // 超时可能已送达，不再启动第二个进程重复投递同一会话。
        Err("WorkBuddy 会话投递未及时确认，请稍后再按".into())
    } else {Ok(accepted!=0)}
}

/// Ok(false) 表示未找到兼容端点或明确拒绝，可退回常规协议。
pub fn send(main_window:HWND,exe:&str,url:&str)->Result<bool,String> {
    let data=payload(exe,url)?;
    let class:Vec<u16>="Chrome_MessageWindow".encode_utf16().chain(Some(0)).collect();
    unsafe {
        let mut owner=0;
        if GetWindowThreadProcessId(main_window,&mut owner)==0 || owner==0 {return Ok(false);}
        let mut previous=std::ptr::null_mut();let mut target:Option<HWND>=None;
        // 只接受实际 WorkBuddy 主窗口所属进程的唯一具名消息窗口。
        // 其他 Chromium 应用、剪贴板/未命名消息窗口绝不参与投递。
        for _ in 0..1024 {
            let window=FindWindowExW(HWND_MESSAGE,previous,class.as_ptr(),std::ptr::null());
            if window.is_null() {break;}
            previous=window;
            let mut pid=0;GetWindowThreadProcessId(window,&mut pid);
            if pid!=owner {continue;}
            let mut title=[0u16;32768];let count=GetWindowTextW(window,title.as_mut_ptr(),title.len() as i32);
            if count<=0 {continue;}
            if candidate_matches(pid,owner,&String::from_utf16_lossy(&title[..count as usize])) {
                if target.is_some() {return Ok(false);}
                target=Some(window);
            }
        }
        let Some(target)=target else {return Ok(false);};
        let mut pid=0;GetWindowThreadProcessId(target,&mut pid);
        let mut current_owner=0;GetWindowThreadProcessId(main_window,&mut current_owner);
        if pid!=owner || current_owner!=owner {return Ok(false);}
        AllowSetForegroundWindow(owner);
        let copy=COPYDATASTRUCT {dwData:0,cbData:(data.len()*2) as u32,lpData:data.as_ptr() as *mut _};
        let mut accepted=0;
        let sent=SendMessageTimeoutW(target,WM_COPYDATA,0,&copy as *const _ as isize,
            SMTO_ABORTIFHUNG|SMTO_ERRORONEXIT,250,&mut accepted);
        receipt(sent!=0,accepted)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test] fn only_safe_workbuddy_session_arguments_and_utf16_frame_are_allowed() {
        let current=r"C:\Apps\WorkBuddy\versions\5.13.1\WorkBuddy-app.exe";
        assert!(payload(current,"workbuddy://chat/session-123").is_ok());
        assert!(payload(r"C:\Apps\WorkBuddy\WorkBuddyUpdateService.exe","workbuddy://chat/session-123").is_err());
        let exe=r"E:\应用 目录\WorkBuddy\WorkBuddy.exe";
        let data=payload(exe,"workbuddy://chat/session-123").unwrap();
        let decoded=String::from_utf16(&data).unwrap();
        assert_eq!(decoded.split('\0').collect::<Vec<_>>(),vec!["START",r"E:\应用 目录\WorkBuddy",
            "\"E:\\应用 目录\\WorkBuddy\\WorkBuddy.exe\" \"workbuddy://chat/session-123\"",""]);
        for url in ["workbuddy://chat/../bad","workbuddy://chat/one?prompt=x","workbuddy://chat/a\0b","workbuddy://chat/a\" --flag","https://example.com"] {
            assert!(payload(exe,url).is_err());
        }
        for exe in ["WorkBuddy.exe",r"C:\Other.exe","C:\\bad\0\\WorkBuddy.exe","C:\\bad\"\\WorkBuddy.exe"] {
            assert!(payload(exe,"workbuddy://chat/one").is_err());
        }
    }
    #[test] fn endpoint_requires_same_process_and_named_profile() {
        assert!(candidate_matches(42,42,r"C:\Users\test\AppData\Roaming\WorkBuddy"));
        assert!(!candidate_matches(43,42,r"C:\Users\test\Chrome"));
        assert!(!candidate_matches(0,0,r"C:\Profile"));
        assert!(!candidate_matches(42,42,""));
        assert!(!candidate_matches(42,42,"clipboard"));
    }
    #[test] fn ambiguous_timeout_never_requests_duplicate_delivery() {
        assert_eq!(receipt(true,1),Ok(true));
        assert_eq!(receipt(true,0),Ok(false));
        assert!(receipt(false,0).is_err());
        assert!(receipt(false,1).is_err());
    }
}
