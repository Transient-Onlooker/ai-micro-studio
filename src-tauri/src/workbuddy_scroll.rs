//! 向 WorkBuddy 的渲染窗口发送带正文坐标的滚轮消息；不移动鼠标、不改变输入焦点。
#[cfg(target_os = "windows")]
use windows_sys::Win32::{Foundation::{HWND, LPARAM, RECT}, UI::{
    WindowsAndMessaging::{EnumChildWindows, GetClassNameW, GetForegroundWindow, GetWindowRect,
        GetWindowThreadProcessId, IsWindowVisible, PostMessageW, WM_MOUSEWHEEL},
    Input::KeyboardAndMouse::{IsWindowEnabled, GetAsyncKeyState, VK_CONTROL, VK_SHIFT, VK_MENU, VK_LWIN, VK_RWIN, VK_LBUTTON, VK_RBUTTON},
}};

// 选择正文上半部，避开左侧会话栏、底部输入框和右侧预览区。
fn body_point(left:i32, top:i32, width:i32, height:i32, dpi:u32) -> Option<(i32,i32)> {
    let scale=dpi.max(96) as i32;
    if width < 640*scale/96 || height < 400*scale/96 {return None;}
    let x=left+(width*2/5).max(320*scale/96);
    let y=top+height*2/5;
    if !(i16::MIN as i32..=i16::MAX as i32).contains(&x) || !(i16::MIN as i32..=i16::MAX as i32).contains(&y) {return None;}
    Some((x,y))
}

#[cfg(target_os = "windows")]
fn render_window(owner:HWND) -> Result<HWND,String> {
    unsafe extern "system" fn visit(hwnd:HWND, param:LPARAM)->i32 {
        let mut class=[0u16;128];
        let len=unsafe {GetClassNameW(hwnd,class.as_mut_ptr(),class.len() as i32)};
        if len>0 && String::from_utf16_lossy(&class[..len as usize])=="Chrome_RenderWidgetHostHWND"
            && unsafe {IsWindowVisible(hwnd)}!=0 && unsafe {IsWindowEnabled(hwnd)}!=0 {
            unsafe {(&mut *(param as *mut Vec<HWND>)).push(hwnd);}
        }
        1
    }
    let mut found=Vec::<HWND>::new();
    unsafe {EnumChildWindows(owner,Some(visit),&mut found as *mut _ as LPARAM);}
    if found.len()!=1 {return Err("WorkBuddy 正文窗口尚未就绪，请稍后再转动旋钮".into());}
    Ok(found[0])
}

#[cfg(target_os = "windows")]
pub fn scroll(up:bool)->Result<(),String> {
    #[link(name="user32")]
    unsafe extern "system" {fn GetDpiForWindow(hwnd:HWND)->u32;}
    unsafe {
        let owner=GetForegroundWindow();
        if owner.is_null() || !crate::platform::foreground().is_some_and(|p|crate::platform::matches("workbuddy",&p)) {
            return Err("请先按会话键切换到 WorkBuddy".into());
        }
        if [VK_CONTROL,VK_SHIFT,VK_MENU,VK_LWIN,VK_RWIN,VK_LBUTTON,VK_RBUTTON].iter().any(|key|GetAsyncKeyState(*key as i32)<0) {
            return Err("请先松开修饰键和鼠标按键".into());
        }
        let target=render_window(owner)?;
        let mut owner_pid=0;let mut target_pid=0;
        GetWindowThreadProcessId(owner,&mut owner_pid);GetWindowThreadProcessId(target,&mut target_pid);
        if owner_pid==0 || owner_pid!=target_pid {return Err("WorkBuddy 正文窗口已变化".into());}
        let mut rect:RECT=std::mem::zeroed();
        if GetWindowRect(target,&mut rect)==0 {return Err("无法读取 WorkBuddy 正文区域".into());}
        let (x,y)=body_point(rect.left,rect.top,rect.right-rect.left,rect.bottom-rect.top,GetDpiForWindow(owner))
            .ok_or("请扩大 WorkBuddy 窗口后浏览正文")?;
        let position=((x as u16 as u32)|((y as u16 as u32)<<16)) as i32 as isize;
        let delta=(if up {120i16}else{-120i16}) as u16 as usize;
        if GetForegroundWindow()!=owner {return Err("WorkBuddy 已离开前台".into());}
        // 消息坐标用于正文命中测试，实际指针及键盘焦点保持原位。
        if PostMessageW(target,WM_MOUSEWHEEL,delta<<16,position)==0 {return Err("系统未接收 WorkBuddy 滚轮事件".into());}
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test] fn body_coordinates_support_dpi_and_negative_monitor_positions() {
        assert_eq!(body_point(1920,3,1920,1032,96),Some((2688,415)));
        assert_eq!(body_point(-1920,0,1000,800,96),Some((-1520,320)));
        assert_eq!(body_point(0,0,1200,900,144),Some((480,360)));
        assert_eq!(body_point(0,0,500,700,96),None);
        assert_eq!(body_point(32700,0,1000,800,96),None);
    }
    #[cfg(target_os="windows")]
    #[test]
    #[ignore = "真实 WorkBuddy 只滚正文；由本地验证脚本显式启动"]
    fn scroll_real_workbuddy_without_moving_pointer() {
        use windows_sys::Win32::{Foundation::POINT,UI::WindowsAndMessaging::{GetCursorPos,GetGUIThreadInfo,GUITHREADINFO}};
        let hwnd=std::env::var("AI_MICRO_WORKBUDDY_SCROLL_HWND").expect("需要明确指定真实窗口").parse::<isize>().unwrap() as HWND;
        crate::windows_activation::activate_from_device(hwnd).unwrap();
        for _ in 0..20 {
            if unsafe {GetForegroundWindow()}==hwnd {break;}
            std::thread::sleep(std::time::Duration::from_millis(25));
        }
        assert!(crate::platform::foreground().is_some_and(|p|crate::platform::matches("workbuddy",&p)));
        unsafe {
            let mut before:POINT=std::mem::zeroed();GetCursorPos(&mut before);
            let thread=GetWindowThreadProcessId(hwnd,std::ptr::null_mut());
            let mut gui:GUITHREADINFO=std::mem::zeroed();gui.cbSize=std::mem::size_of::<GUITHREADINFO>() as u32;
            assert_ne!(GetGUIThreadInfo(thread,&mut gui),0);let focus=gui.hwndFocus;
            let up=std::env::var("AI_MICRO_WORKBUDDY_SCROLL_DIRECTION").unwrap_or_default()!="down";
            for _ in 0..3 {let start=std::time::Instant::now();scroll(up).unwrap();println!("wheel queued in {}us",start.elapsed().as_micros());std::thread::sleep(std::time::Duration::from_millis(100));}
            let mut after:POINT=std::mem::zeroed();GetCursorPos(&mut after);
            assert_eq!((before.x,before.y),(after.x,after.y),"实际指针不能被移动");
            assert_ne!(GetGUIThreadInfo(thread,&mut gui),0);assert_eq!(focus,gui.hwndFocus,"输入焦点不能被改变");
            println!("pointer unchanged: {},{}; focus unchanged",after.x,after.y);
        }
    }
}
