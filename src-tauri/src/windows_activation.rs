//! 用户按下设备唤起键时，把后台请求转换为本进程接收的临时系统热键。
//! 仅直接激活失败时使用；不发送 Alt、不连接输入队列、不永久注册快捷键。
use std::{sync::Mutex, time::{Duration, Instant}};
use windows_sys::Win32::{Foundation::HWND, UI::{
    Input::KeyboardAndMouse::{GetAsyncKeyState, RegisterHotKey, UnregisterHotKey, SendInput,
        INPUT, INPUT_0, INPUT_KEYBOARD, KEYBDINPUT, KEYEVENTF_KEYUP, MOD_NOREPEAT,
        VK_CONTROL, VK_SHIFT, VK_MENU, VK_LWIN, VK_RWIN, VK_LBUTTON, VK_RBUTTON, VK_F24},
    WindowsAndMessaging::{GetForegroundWindow, GetWindowThreadProcessId, GetGUIThreadInfo,
        GUITHREADINFO, GUI_INMENUMODE, GUI_POPUPMENUMODE, GUI_SYSTEMMENUMODE,
        PeekMessageW, MSG, PM_NOREMOVE, PM_REMOVE, WM_HOTKEY, SetForegroundWindow},
}};

static ACTIVATING: Mutex<()> = Mutex::new(());
const HOTKEY_ID: i32 = 0x4149;

struct Hotkey;
impl Drop for Hotkey {
    fn drop(&mut self) { unsafe { UnregisterHotKey(std::ptr::null_mut(),HOTKEY_ID); } }
}

pub fn activate_from_device(hwnd: HWND) -> Result<(),String> {
    let _lock=ACTIVATING.try_lock().map_err(|_|"已有窗口激活正在处理，请稍后再按")?;
    unsafe {
        if GetForegroundWindow()==hwnd {return Ok(());}
        let keys_down=[VK_CONTROL,VK_SHIFT,VK_MENU,VK_LWIN,VK_RWIN,VK_LBUTTON,VK_RBUTTON,VK_F24]
            .iter().any(|key|GetAsyncKeyState(*key as i32)<0);
        let thread=GetWindowThreadProcessId(GetForegroundWindow(),std::ptr::null_mut());
        let mut gui:GUITHREADINFO=std::mem::zeroed();gui.cbSize=std::mem::size_of::<GUITHREADINFO>() as u32;
        if GetGUIThreadInfo(thread,&mut gui)==0 {return Err("无法确认前台输入状态".into());}
        let menu_or_capture=gui.flags & (GUI_INMENUMODE|GUI_POPUPMENUMODE|GUI_SYSTEMMENUMODE)!=0 || !gui.hwndCapture.is_null();
        if keys_down || menu_or_capture {return Err("请先松开修饰键或鼠标、关闭菜单后再按会话键".into());}
        let mut message:MSG=std::mem::zeroed();
        // 建立当前工作线程的消息队列；保留其他消息。
        PeekMessageW(&mut message,std::ptr::null_mut(),WM_HOTKEY,WM_HOTKEY,PM_NOREMOVE);
        if RegisterHotKey(std::ptr::null_mut(),HOTKEY_ID,MOD_NOREPEAT,VK_F24 as u32)==0 {
            return Err("窗口激活热键被其他软件占用".into());
        }
        let _hotkey=Hotkey;
        let key=|flags| INPUT{r#type:INPUT_KEYBOARD,Anonymous:INPUT_0{ki:KEYBDINPUT{
            wVk:VK_F24,wScan:0,dwFlags:flags,time:0,dwExtraInfo:0x41494D49,
        }}};
        let input=[key(0),key(KEYEVENTF_KEYUP)];
        let sent=SendInput(2,input.as_ptr(),std::mem::size_of::<INPUT>() as i32);
        if sent!=2 {
            if sent==1 {let release=key(KEYEVENTF_KEYUP);SendInput(1,&release,std::mem::size_of::<INPUT>() as i32);}
            return Err("系统未接收窗口激活事件，请检查当前窗口权限".into());
        }
        let deadline=Instant::now()+Duration::from_millis(150);
        while Instant::now()<deadline {
            if PeekMessageW(&mut message,std::ptr::null_mut(),WM_HOTKEY,WM_HOTKEY,PM_REMOVE)!=0
                && message.wParam==HOTKEY_ID as usize {
                // 收到归本线程所有的热键后再激活，不能用 PostMessage 冒充输入收据。
                if SetForegroundWindow(hwnd)!=0 || GetForegroundWindow()==hwnd {return Ok(());}
                return Err("系统仍未允许切换到目标 Agent".into());
            }
            std::thread::sleep(Duration::from_millis(5));
        }
        Err("未收到窗口激活事件，保留当前前台窗口".into())
    }
}
