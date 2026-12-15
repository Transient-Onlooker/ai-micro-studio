//! Windows 内置辅助功能适配。独立进程处理 UIA，不能阻塞 HID 心跳或松键。
use crate::config::Binding;

/// 普通发送不依赖 UIA；只有设备已发起的审批导航才临时接管 K13。
#[derive(Default)]
struct ConfirmGate { pending: usize, selected: bool }
impl ConfirmGate {
    fn tracks(command: &str) -> bool { matches!(command, "next" | "previous" | "confirm") }
    fn queued(&mut self, command: &str) { if Self::tracks(command) { self.pending += 1; } }
    fn finished(&mut self, tracked: bool, selected: bool) {
        if tracked { self.pending = self.pending.saturating_sub(1); self.selected = selected; }
    }
    fn intercepts(&self) -> bool { self.pending > 0 || self.selected }
}

pub fn binding(slot: &str, b: &Binding) -> Option<&'static str> {
    if !b.foreground_only || !b.modifiers.is_empty() || !b.extra_keys.is_empty() { return None; }
    if !slot.starts_with("workbuddy:") { return None; }
    match (b.action.as_str(), b.key.as_str()) {
        ("shortcut", "ArrowUp") => Some("previous"),
        ("shortcut", "ArrowDown") => Some("next"),
        ("shortcut", "Enter") => Some("confirm"),
        ("scroll-up", "") => Some("scroll-up"),
        ("scroll-down", "") => Some("scroll-down"),
        _ => None,
    }
}

#[cfg(target_os = "macos")]
pub use crate::mac_workbuddy::{Service, foreground_window};
#[cfg(target_os = "windows")]
pub use windows::*;
#[cfg(target_os = "windows")]
mod windows {
    use std::{io::{BufRead, BufReader, Write}, process::{Child, Command, Stdio}, sync::{Arc, Mutex,
        atomic::{AtomicBool, Ordering}, mpsc::{self, Receiver, SyncSender}}, time::{Duration, Instant, SystemTime, UNIX_EPOCH}};
    use std::os::windows::process::CommandExt;

    pub fn foreground_window() -> isize {
        unsafe { windows_sys::Win32::UI::WindowsAndMessaging::GetForegroundWindow() as isize }
    }
    struct Request { command: String, window: isize, report: Option<String>, at: Instant, expires: u64 }
    pub struct Reply { pub window: isize, pub report: Option<String>, pub message: String, pub failed: bool,
        tracked: bool, pub(super) selected: bool, at: Instant }
    impl Reply { pub fn fresh(&self) -> bool { self.at.elapsed() < Duration::from_millis(900) } }
    pub struct Service {
        tx: SyncSender<Request>, rx: Receiver<Reply>, child: Arc<Mutex<Option<Child>>>, stop: Arc<AtomicBool>, gate: super::ConfirmGate,
        #[cfg(test)] ready: Arc<AtomicBool>,
    }
    fn trace(line: &str) {
        // 仅存阶段、耗时和计数，不记录界面正文、命令、账号或令牌。
        if let Some(base)=std::env::var_os("APPDATA") {
            let path=std::path::PathBuf::from(base).join("cn.diyshare.ai-micro.companion/workbuddy-ui.log");
            let truncate=std::fs::metadata(&path).is_ok_and(|m|m.len()>256*1024);
            if let Ok(mut file)=std::fs::OpenOptions::new().create(true).write(true).append(!truncate).truncate(truncate).open(path) {
                let now=SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default().as_millis();
                let _=writeln!(file,"{now} {} {}",std::process::id(),line.chars().take(240).collect::<String>());
            }
        }
    }
    impl Service {
        pub fn new() -> Self {
            Self::spawn(#[cfg(test)] false)
        }
        #[cfg(test)] pub(super) fn fixture() -> Self { Self::spawn(true) }
        fn spawn(#[cfg(test)] fixture: bool) -> Self {
            let (tx, input) = mpsc::sync_channel::<Request>(12);
            let (output, rx) = mpsc::channel();
            let child = Arc::new(Mutex::new(None)); let shared = child.clone();
            let stop = Arc::new(AtomicBool::new(false)); let cancelled = stop.clone();
            #[cfg(test)] let ready=Arc::new(AtomicBool::new(false));
            #[cfg(test)] let initialized=ready.clone();
            std::thread::spawn(move || {
                let mut pending_window = None;
                let result = (|| -> Result<(), String> {
                    let dir = tempfile::Builder::new().prefix("ai-micro-workbuddy-").tempdir().map_err(|e| e.to_string())?;
                    // 内嵌资源写入本次随机临时目录；不修改 WorkBuddy 安装或用户配置。
                    let source=include_str!("workbuddy-ui.cs").to_string();
                    #[cfg(test)] let source=if fixture {format!("#define AI_MICRO_UI_TEST\n{source}")} else {source};
                    std::fs::write(dir.path().join("adapter.cs"), source).map_err(|e| e.to_string())?;
                    std::fs::write(dir.path().join("native.cs"), include_str!("workbuddy-uia-native.cs")).map_err(|e| e.to_string())?;
                    std::fs::write(dir.path().join("AiMicro.NativeUia.dll"), include_bytes!("../resources/AiMicro.NativeUia.dll")).map_err(|e| e.to_string())?;
                    std::fs::write(dir.path().join("adapter.ps1"), include_str!("workbuddy-ui.ps1")).map_err(|e| e.to_string())?;
                    let shell = std::path::PathBuf::from(std::env::var_os("SystemRoot").unwrap_or("C:\\Windows".into()))
                        .join("System32/WindowsPowerShell/v1.0/powershell.exe");
                    let mut process = Command::new(shell).args(["-NoProfile", "-NonInteractive", "-MTA", "-ExecutionPolicy", "Bypass", "-File"])
                        .arg(dir.path().join("adapter.ps1")).stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::piped())
                        .creation_flags(windows_sys::Win32::System::Threading::CREATE_NO_WINDOW).spawn().map_err(|e| e.to_string())?;
                    let mut stdin = process.stdin.take().ok_or("适配器输入不可用")?;
                    let stdout = process.stdout.take().ok_or("适配器输出不可用")?;
                    let stderr = process.stderr.take().ok_or("适配器诊断不可用")?;
                    std::thread::spawn(move|| { for line in BufReader::new(stderr).lines().map_while(Result::ok) {
                        if line.starts_with("UIA ") { trace(&line); }
                    }});
                    { let mut handle = shared.lock().map_err(|_| "适配器状态不可用")?;
                        if cancelled.load(Ordering::SeqCst) { let _ = process.kill(); let _ = process.wait(); return Ok(()); }
                        *handle = Some(process);
                    }
                    let (lines_tx, lines) = mpsc::channel();
                    std::thread::spawn(move || { for line in BufReader::new(stdout).lines() {
                        match line { Ok(line) => if lines_tx.send(line).is_err() { break; }, Err(_) => break }
                    }});
                    let ready = lines.recv_timeout(Duration::from_secs(15)).map_err(|_| "WorkBuddy 适配器启动失败")?;
                    if !serde_json::from_str::<serde_json::Value>(&ready).is_ok_and(|v| v["ready"] == true) { return Err("WorkBuddy 适配器初始化失败".into()); }
                    trace("ready:native-uia-mta");
                    #[cfg(test)] initialized.store(true,Ordering::SeqCst);
                    while !cancelled.load(Ordering::SeqCst) {
                        let request = match input.recv_timeout(Duration::from_millis(100)) {
                            Ok(r) => r, Err(mpsc::RecvTimeoutError::Timeout) => continue, Err(_) => break,
                        };
                        if request.at.elapsed() >= Duration::from_millis(900) {
                            let _ = output.send(Reply {window:request.window,report:None,at:Instant::now(),failed:false,
                                tracked:super::ConfirmGate::tracks(&request.command),selected:false,
                                message:"WorkBuddy 适配器刚启动，请再按一次".into()}); continue;
                        }
                        let command = serde_json::json!({"action":request.command,"window":request.window,"expires":request.expires});
                        pending_window = Some(request.window);
                        writeln!(stdin, "{command}").and_then(|_|stdin.flush()).map_err(|_| "WorkBuddy 适配器已退出")?;
                        let line = lines.recv_timeout(Duration::from_millis(1100)).map_err(|_| "WorkBuddy 界面响应超时，请再试一次")?;
                        let reply: serde_json::Value = serde_json::from_str(&line).map_err(|_| "WorkBuddy 适配器返回无效")?;
                        // 导航中确认没有审批时，回到原设备 HID 路径，不要求 Edit 控件类型。
                        let report = if reply["kind"] == "pass" { request.report } else { None };
                        // 错误提示可以显示；过期的键盘回退永远不能补发。
                        let at = if report.is_some() { request.at } else { Instant::now() };
                        let _ = output.send(Reply { window:request.window, report, at, failed:false,
                            tracked:super::ConfirmGate::tracks(&request.command),selected:reply["selection"].as_bool()==Some(true),
                            message:reply["message"].as_str().unwrap_or("WorkBuddy 适配器未完成操作").into() });
                        pending_window = None;
                    }
                    Ok(())
                })();
                if let Ok(mut handle) = shared.lock() { if let Some(mut process) = handle.take() { let _ = process.kill(); let _ = process.wait(); } }
                // 出错后不自动重放；新的设备动作得到明确失败信息。
                if let Err(error) = result {
                    if let Some(window) = pending_window {
                        let _ = output.send(Reply {window,report:None,at:Instant::now(),failed:true,tracked:true,selected:false,message:error.clone()});
                    }
                    while !cancelled.load(Ordering::SeqCst) {
                    match input.recv_timeout(Duration::from_millis(100)) {
                        Ok(r) => { let _ = output.send(Reply { window:r.window, report:None, at:Instant::now(), failed:true,
                            tracked:super::ConfirmGate::tracks(&r.command),selected:false,message:error.clone() }); },
                        Err(mpsc::RecvTimeoutError::Timeout) => (), Err(_) => break,
                    }
                }}
            });
            Self { tx, rx, child, stop, gate:Default::default(), #[cfg(test)] ready }
        }
        #[cfg(test)] pub(super) fn ready(&self)->bool { self.ready.load(Ordering::SeqCst) }
        pub fn intercepts_confirm(&self) -> bool { self.gate.intercepts() }
        pub fn send(&mut self, command: &str, report: Option<String>) -> Result<(), String> {
            let expires = SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default().as_millis() as u64 + 850;
            self.tx.try_send(Request {command:command.into(),window:foreground_window(),report,at:Instant::now(),expires})
                .map_err(|_| "WorkBuddy 操作较快，请稍后再试".to_string())?;
            self.gate.queued(command); Ok(())
        }
        pub fn poll(&mut self) -> Option<Reply> {
            let reply = self.rx.try_recv().ok()?;
            self.gate.finished(reply.tracked, reply.selected);
            Some(reply)
        }
    }
    impl Drop for Service { fn drop(&mut self) {
        self.stop.store(true, Ordering::SeqCst);
        if let Ok(mut handle) = self.child.lock() { if let Some(mut process) = handle.take() { let _ = process.kill(); let _ = process.wait(); } }
    }}
}

#[cfg(test)]
mod tests {
    use super::*;
    #[cfg(target_os="windows")]
    #[test]
    #[ignore = "真实 WorkBuddy 问答面板仅上下导航，不提交答案"]
    fn navigate_real_question_without_confirming() {
        use std::time::{Duration,Instant};
        let window=std::env::var("AI_MICRO_QUESTION_WINDOW").unwrap().parse::<isize>().unwrap();
        let hwnd=window as windows_sys::Win32::Foundation::HWND;
        let expected_pid=std::env::var("AI_MICRO_QUESTION_PID").unwrap().parse::<u32>().unwrap();
        unsafe {let mut pid=0;windows_sys::Win32::UI::WindowsAndMessaging::GetWindowThreadProcessId(hwnd,&mut pid);assert_eq!(pid,expected_pid);
            windows_sys::Win32::UI::WindowsAndMessaging::ShowWindow(hwnd,windows_sys::Win32::UI::WindowsAndMessaging::SW_RESTORE);}
        crate::windows_activation::activate_from_device(hwnd).unwrap();
        for _ in 0..20 {if foreground_window()==window {break;} std::thread::sleep(Duration::from_millis(25));}
        assert_eq!(foreground_window(),window);
        let mut adapter=Service::new();let start=Instant::now();
        while !adapter.ready(){assert!(start.elapsed()<Duration::from_secs(15));std::thread::sleep(Duration::from_millis(20));}
        for (command,index) in [("next",1),("next",2),("next",3),("next",4),("previous",3),("previous",2),("previous",1)] {
            let at=Instant::now();adapter.send(command,None).unwrap();
            let reply=loop {if let Some(r)=adapter.poll(){break r;}assert!(at.elapsed()<Duration::from_secs(4));std::thread::sleep(Duration::from_millis(10));};
            println!("{command}: {}ms {}",at.elapsed().as_millis(),reply.message);
            assert!(!reply.failed && reply.selected,"{}",reply.message);
            assert!(reply.message.contains(&format!("已选中：{index}")),"{}",reply.message);
            std::thread::sleep(Duration::from_millis(100));
        }
    }
    #[cfg(target_os="windows")]
    #[test]
    #[ignore = "打开独立测试窗口模拟设备事件，仅测试进程可被操作，不连接真实 WorkBuddy"]
    fn device_events_drive_isolated_uia_fixture() {
        use std::time::{Duration,Instant};
        let path=std::env::var("AI_MICRO_UI_FIXTURE_STATE").expect("必须由隔离窗口测试脚本启动");
        let fixture:serde_json::Value=serde_json::from_str(&std::fs::read_to_string(&path).unwrap()).unwrap();
        let hwnd=fixture["window"].as_i64().unwrap() as windows_sys::Win32::Foundation::HWND;
        let expected_pid=std::env::var("AI_MICRO_UI_FIXTURE_PID").unwrap().parse::<u32>().unwrap();
        unsafe {
            let mut pid=0;windows_sys::Win32::UI::WindowsAndMessaging::GetWindowThreadProcessId(hwnd,&mut pid);
            assert_eq!(pid,expected_pid,"只能激活本次启动的模拟窗口");
            windows_sys::Win32::UI::WindowsAndMessaging::ShowWindow(hwnd,windows_sys::Win32::UI::WindowsAndMessaging::SW_SHOWNORMAL);
        }
        crate::windows_activation::activate_from_device(hwnd).unwrap();
        for _ in 0..20 {if foreground_window()==hwnd as isize {break;} std::thread::sleep(Duration::from_millis(25));}
        assert_eq!(foreground_window(),fixture["window"].as_i64().unwrap() as isize,"测试窗口必须在前台");
        let mut adapter=Service::fixture();
        let started=Instant::now();
        while !adapter.ready() {assert!(started.elapsed()<Duration::from_secs(15),"辅助进程未就绪");std::thread::sleep(Duration::from_millis(20));}
        let defaults=crate::config::default_bindings("windows");
        let mut router=crate::runtime::Router::default();router.switch(Some("workbuddy".into()));
        let kind=std::env::var("AI_MICRO_UI_FIXTURE_KIND").unwrap_or_default();
        let other=kind=="question-other";
        let steps=if other {vec![("JOY_UP",5),("K13",-1)]}
            else if kind=="question" {vec![("JOY_DOWN",1),("JOY_DOWN",2),("JOY_DOWN",3),("JOY_DOWN",4),("JOY_DOWN",5),("JOY_DOWN",1),("JOY_UP",5),("JOY_UP",4),("JOY_UP",3),("JOY_UP",2),("K13",0)]}
            else {vec![("JOY_DOWN",1),("JOY_DOWN",2),("JOY_DOWN",3),("JOY_DOWN",3),("JOY_UP",2),("JOY_UP",1),("JOY_UP",1),("JOY_DOWN",2),("K13",0)]};
        for (input,selected) in steps {
            let (slot,_)=crate::protocol::input_slot("workbuddy",input).unwrap();
            let action=router.press(&slot,true,router.generation,true,true,&defaults[&slot]).unwrap();
            router.press(&slot,false,router.generation,true,true,&defaults[&slot]);
            let command=binding(&slot,&action).unwrap();
            if command=="confirm" {assert!(adapter.intercepts_confirm());}
            let at=Instant::now();adapter.send(command,crate::protocol::report(&action)).unwrap();
            let reply=loop {
                if let Some(reply)=adapter.poll() {break reply;}
                assert!(at.elapsed()<Duration::from_secs(4),"未收到设备模拟动作回执");std::thread::sleep(Duration::from_millis(10));
            };
            println!("{input}: {}ms {}",at.elapsed().as_millis(),reply.message);
            assert!(!reply.failed,"{}",reply.message);
            assert!(reply.report.is_none(),"审批中不能回退发送普通键盘事件");
            if selected>0 {
                assert!(reply.selected,"{}",reply.message);
                assert!(reply.message.contains(&if selected==5 {"已选中：其他补充".to_string()} else {format!("已选中：{selected}")}),"{}",reply.message);
            } else {
                assert!(reply.message.starts_with(if other {"已进入其他补充"} else {"已确认：2"}),"{}",reply.message);
                assert!(!adapter.intercepts_confirm(),"确认后恢复普通发送");
            }
            let state:serde_json::Value=serde_json::from_str(&std::fs::read_to_string(&path).unwrap()).unwrap();
            assert_eq!(state["focus"].as_i64(),Some(if selected>0 {selected}else if other {5}else{2}));
            assert_eq!(state["count"].as_i64(),Some(if selected==0 {1}else{0}),"移动不能自动确认");
        }
        if other {
            // 输入阶段上下键不再导航答案，K13 退出适配接管，走设备普通 Enter。
            adapter.send("next",Some("fixture-keyboard-report".into())).unwrap();
            let at=Instant::now();
            let reply=loop {if let Some(r)=adapter.poll(){break r;}assert!(at.elapsed()<Duration::from_secs(4));std::thread::sleep(Duration::from_millis(10));};
            assert_eq!(reply.report.as_deref(),Some("fixture-keyboard-report"));
            assert!(!adapter.intercepts_confirm());
            let state:serde_json::Value=serde_json::from_str(&std::fs::read_to_string(&path).unwrap()).unwrap();
            assert_eq!(state["count"],0,"进入补充不应提交答案");
        }
    }
    #[test]
    fn normal_send_and_scroll_do_not_require_uia_confirmation() {
        let mut gate=ConfirmGate::default();
        assert!(!gate.intercepts());
        gate.queued("scroll-up"); assert!(!gate.intercepts());
        gate.finished(false,false); assert!(!gate.intercepts());
        // 普通文本中的方向移动结束后，K13 立即恢复原 Enter，不受 Edit 类型影响。
        gate.queued("next"); assert!(gate.intercepts());
        gate.finished(true,false); assert!(!gate.intercepts());
    }
    #[test]
    fn quick_navigation_then_confirm_preserves_order_and_releases_after_decision() {
        let mut gate=ConfirmGate::default();
        gate.queued("next"); gate.queued("confirm");
        gate.finished(true,true); assert!(gate.intercepts());
        gate.finished(true,false); assert!(!gate.intercepts());
        gate.queued("previous"); gate.finished(true,true); assert!(gate.intercepts());
        gate.queued("scroll-down"); gate.finished(false,false); assert!(gate.intercepts());
        gate.queued("confirm"); gate.finished(true,false); assert!(!gate.intercepts());
        // 会话/窗口取消通过新建 Service 清理选择，不继承审批模式。
        assert!(!ConfirmGate::default().intercepts());
    }
    #[test]
    fn only_default_foreground_controls_are_adapted() {
        let defaults = crate::config::default_bindings("windows");
        for (slot, command) in [("JOY:up","previous"),("JOY:down","next"),("K13:press","confirm"),("ENC:ccw","scroll-down"),("ENC:cw","scroll-up")] {
            let key = format!("workbuddy:{slot}"); let original = &defaults[&key];
            assert_eq!(binding(&key, original), Some(command));
            let mut custom = original.clone(); custom.modifiers.push("Ctrl".into()); assert_eq!(binding(&key,&custom),None);
            custom = original.clone(); custom.foreground_only=false; assert_eq!(binding(&key,&custom),None);
            custom = original.clone(); custom.extra_keys.push("A".into()); assert_eq!(binding(&key,&custom),None);
            assert_eq!(binding(&key.replace("workbuddy", "deepseek"),original),None);
        }
        assert_eq!(binding("workbuddy:ENC:press",&defaults["workbuddy:ENC:press"]),None);
    }
    #[test]
    fn preset_question_and_scroll_actions_work_on_reassigned_controls() {
        let defaults=crate::config::default_bindings("windows");
        for (source,command) in [("JOY:up","previous"),("JOY:down","next"),("K13:press","confirm"),("ENC:cw","scroll-up")] {
            let action=&defaults[&format!("workbuddy:{source}")];
            for slot in ["workbuddy:K07:press","workbuddy:ENC:press","workbuddy:JOY:left"] {
                assert_eq!(binding(slot,action),Some(command));
            }
            assert_eq!(binding("deepseek:K07:press",action),None);
        }
    }
}
