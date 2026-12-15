//! 内置 Cursor Agents 启动器：自动发现安装位置；仅用户点击时启动，六槽按键不会启动应用。
use std::sync::{Arc, Mutex, atomic::{AtomicBool, Ordering}};
use crate::deepseek::Hub;

static STARTED: AtomicBool = AtomicBool::new(false);

pub fn launch(hub: Arc<Mutex<Hub>>, stop: Arc<AtomicBool>) -> Result<String, String> {
    #[cfg(any(target_os = "windows",target_os = "macos"))]
    {
        if STARTED.compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst).is_err() {
            return Ok("Cursor Agents 接入已启动，请等待会话列表刷新".into());
        }
        match native::start(hub, stop) {
            Ok(()) => Ok("Cursor Agents 已启动，正在连接会话".into()),
            Err(e) => { STARTED.store(false, Ordering::SeqCst); Err(e) }
        }
    }
    #[cfg(not(any(target_os = "windows",target_os = "macos")))]
    { let _ = (hub, stop); Err("Cursor Agents 启动器当前支持 Windows".into()) }
}

#[cfg(any(target_os = "windows",target_os = "macos"))]
mod native {
    use super::*;
    use std::{io::Read, net::{SocketAddr, TcpStream},
        path::{Path, PathBuf}, process::{Child, Command, Stdio}, thread, time::{Duration, Instant}};
    #[cfg(target_os="windows")]
    use std::os::windows::process::CommandExt;
    use serde_json::{json, Value};
    use tungstenite::{WebSocket, Message};
    use crate::deepseek::{Row, Update};

    const DOM: &str = include_str!("../../plugins/cursor/agents-dom.cjs");
    #[cfg(target_os="windows")]
    const DISCOVER: &str = include_str!("cursor-agents-discover.ps1");

    #[cfg(target_os="windows")]
    fn candidates(output: &[u8]) -> Result<Vec<PathBuf>, String> {
        let text = std::str::from_utf8(output).map_err(|_| "Cursor Agents 安装位置读取失败")?.trim_start_matches('\u{feff}').trim();
        let values: Vec<String> = serde_json::from_str(text).map_err(|_| "Cursor Agents 安装位置读取失败")?;
        let mut result = vec![];
        for value in values {
            let path = PathBuf::from(value);
            if path.is_absolute() && path.file_name().is_some_and(|n| n.to_string_lossy().eq_ignore_ascii_case("Cursor.exe"))
                && !path.to_string_lossy().starts_with("\\\\") && !result.contains(&path) { result.push(path); }
        }
        Ok(result)
    }
    #[cfg(target_os="windows")]
    fn discover() -> Result<PathBuf, String> {
        let powershell = PathBuf::from(std::env::var_os("SystemRoot").ok_or("找不到 Windows 目录")?)
            .join("System32/WindowsPowerShell/v1.0/powershell.exe");
        // 固定脚本，不拼接安装路径或用户输入，不使用命令解释器启动 Cursor Agents。
        let output = Command::new(powershell).args(["-NoProfile", "-NonInteractive", "-Command", DISCOVER])
            .creation_flags(0x08000000).stdin(Stdio::null()).output().map_err(|_| "无法自动查找 Cursor Agents")?;
        if !output.status.success() { return Err("无法自动查找 Cursor Agents，请检查安装是否完成".into()); }
        candidates(&output.stdout)?.into_iter().find(|p| p.is_file() && p.parent().is_some_and(|d| d.join("resources/app/out/main.js").is_file()))
            .ok_or_else(|| "未找到已安装的 Cursor Agents，请先完成安装后重试；无需填写路径".into())
    }
    // Electron 在本机实测不会写 DevToolsActivePort。仅查找本次子进程拥有的
    // IPv4 回环监听端口，再校验 /json/list 中的安装路径；不扫描或接管其他进程。
    #[cfg(target_os="windows")]
    fn owned_loopback_ports(pid: u32) -> Vec<u16> {
        use windows_sys::Win32::NetworkManagement::IpHelper::{GetExtendedTcpTable, TCP_TABLE_OWNER_PID_LISTENER};
        let mut bytes=0u32;
        unsafe { GetExtendedTcpTable(std::ptr::null_mut(), &mut bytes, 0, 2, TCP_TABLE_OWNER_PID_LISTENER, 0); }
        if !(4..=4*1024*1024).contains(&bytes) { return vec![]; }
        let mut buffer=vec![0u32;(bytes as usize).div_ceil(4)];
        let result=unsafe { GetExtendedTcpTable(buffer.as_mut_ptr().cast(), &mut bytes, 0, 2, TCP_TABLE_OWNER_PID_LISTENER, 0) };
        if result!=0 { return vec![]; }
        // MIB_TCPTABLE_OWNER_PID：DWORD 条数，随后每行六个 DWORD。
        let count=buffer[0] as usize;
        if count>(buffer.len()-1)/6 { return vec![]; }
        buffer[1..1+count*6].chunks_exact(6).filter(|r| r[5]==pid && r[1]==u32::from_ne_bytes([127,0,0,1]))
            .map(|r|u16::from_be(r[2] as u16)).filter(|p|*p>1024).take(16).collect()
    }
    #[cfg(target_os="macos")]
    fn discover()->Result<PathBuf,String>{
        let home=PathBuf::from(std::env::var_os("HOME").ok_or("找不到用户目录")?);
        for app in [PathBuf::from("/Applications/Cursor.app"),home.join("Applications/Cursor.app")] {
            let exe=app.join("Contents/MacOS/Cursor");
            let id=Command::new("/usr/bin/plutil").args(["-extract","CFBundleIdentifier","raw","-o","-"]).arg(app.join("Contents/Info.plist")).output();
            if exe.is_file() && app.join("Contents/Resources/app/out/main.js").is_file() && id.is_ok_and(|o|o.status.success() && String::from_utf8_lossy(&o.stdout).trim()=="com.todesktop.230313mzl4w4u92") {return Ok(exe);}
        }
        Err("未找到已安装的 Cursor Agents，请先完成安装".into())
    }
    #[cfg(target_os="macos")]
    fn owned_loopback_ports(pid:u32)->Vec<u16>{
        let output=Command::new("/usr/sbin/lsof").args(["-nP","-a","-p",&pid.to_string(),"-iTCP","-sTCP:LISTEN","-Fn"])
            .stdin(Stdio::null()).stderr(Stdio::null()).output();
        let Ok(output)=output else{return vec![];};
        if !output.status.success(){return vec![];}
        String::from_utf8_lossy(&output.stdout).lines().filter_map(|line|
            line.strip_prefix("n127.0.0.1:").and_then(|p|p.parse::<u16>().ok())).filter(|p|*p>1024).take(16).collect()
    }
    fn same_path(a:&Path,b:&Path)->bool{
        #[cfg(target_os="windows")] {a.to_string_lossy().replace('/',"\\").eq_ignore_ascii_case(&b.to_string_lossy().replace('/',"\\"))}
        #[cfg(target_os="macos")] {a==b}
    }
    fn main_socket(value:&str,port:u16)->bool{
        reqwest::Url::parse(value).ok().is_some_and(|u|u.scheme()=="ws" && u.host_str()==Some("127.0.0.1") && u.port()==Some(port) && u.username().is_empty() && u.password().is_none() && u.query().is_none() && u.fragment().is_none() && u.path().strip_prefix('/').is_some_and(|s|uuid::Uuid::parse_str(s).is_ok()))
    }
    fn page_socket(value: &str, port: u16) -> bool {
        reqwest::Url::parse(value).ok().is_some_and(|u| u.scheme()=="ws" && u.host_str()==Some("127.0.0.1")
            && u.port()==Some(port) && u.username().is_empty() && u.password().is_none() && u.query().is_none() && u.fragment().is_none()
            && u.path().strip_prefix("/devtools/page/").is_some_and(|id| !id.is_empty() && id.bytes().all(|b| b.is_ascii_alphanumeric() || b==b'-')))
    }
    fn target_url(targets: &Value, executable: &Path, port: u16) -> Result<String, String> {
        #[cfg(target_os="windows")]
        let expected = executable.parent().ok_or("Cursor Agents 路径无效")?.join("resources/app/out/vs/code/electron-sandbox/workbench/workbench.html");
        #[cfg(target_os="macos")]
        let expected=executable.parent().and_then(Path::parent).ok_or("Cursor Agents 路径无效")?.join("Resources/app/out/vs/code/electron-sandbox/workbench/workbench.html");
        let pages: Vec<_> = targets.as_array().ok_or("Cursor Agents 页面接口无效")?.iter().filter(|p| {
            p["type"]=="page" && p["title"].as_str().is_some_and(|t|t.contains("Cursor Agents")) &&
            p["url"].as_str().and_then(|s|reqwest::Url::parse(s).ok()).is_some_and(|u|{
                if u.scheme()!="vscode-file" || u.host_str()!=Some("vscode-app") || !u.username().is_empty() || u.password().is_some(){return false;}
                let Ok(file)=reqwest::Url::parse(&format!("file://{}",u.path())) else{return false;};
                file.to_file_path().ok().is_some_and(|p|{
                    #[cfg(target_os="windows")] {p.to_string_lossy().replace('/',"\\").eq_ignore_ascii_case(&expected.to_string_lossy().replace('/',"\\"))}
                    #[cfg(target_os="macos")] {p==expected}
                })
            })
        }).collect();
        if pages.len()!=1 { return Err("请只保留一个 Cursor Agents 主窗口，并等待页面加载".into()); }
        let socket = pages[0]["webSocketDebuggerUrl"].as_str().ok_or("Cursor Agents 页面尚未就绪")?;
        if !page_socket(socket, port) { return Err("Cursor Agents 未提供有效的本机连接".into()); }
        Ok(socket.into())
    }
    struct Cdp { socket: WebSocket<TcpStream>, sequence: u64 }
    impl Cdp {
        fn connect(executable: &Path, port: u16) -> Result<Self, String> {
            let client = reqwest::blocking::Client::builder().no_proxy().timeout(Duration::from_millis(800)).build().map_err(|e| e.to_string())?;
            let response = client.get(format!("http://127.0.0.1:{port}/json/list")).send().and_then(|r|r.error_for_status()).map_err(|_| "等待 Cursor Agents 本机接口")?;
            let mut bytes = vec![]; response.take(2*1024*1024).read_to_end(&mut bytes).map_err(|_| "Cursor Agents 页面接口读取失败")?;
            let targets: Value = serde_json::from_slice(&bytes).map_err(|_| "Cursor Agents 页面接口无效")?;
            let url = target_url(&targets, executable, port)?;
            let stream = TcpStream::connect_timeout(&SocketAddr::from(([127,0,0,1],port)),Duration::from_millis(800)).map_err(|_| "连接 Cursor Agents 超时")?;
            stream.set_read_timeout(Some(Duration::from_millis(800))).map_err(|e|e.to_string())?;
            stream.set_write_timeout(Some(Duration::from_millis(800))).map_err(|e|e.to_string())?;
            let config = tungstenite::protocol::WebSocketConfig::default().max_message_size(Some(2*1024*1024));
            let (socket, _) = tungstenite::client::client_with_config(url.as_str(), stream, Some(config)).map_err(|_| "Cursor Agents 连接握手失败")?;
            Ok(Self { socket, sequence: 0 })
        }
        fn connect_main(executable:&Path,pid:u32,port:u16)->Result<Self,String>{
            if !owned_loopback_ports(pid).contains(&port){return Err("主进程端口归属已变化".into());}
            let client=reqwest::blocking::Client::builder().no_proxy().timeout(Duration::from_millis(500)).build().map_err(|e|e.to_string())?;
            let response=client.get(format!("http://127.0.0.1:{port}/json/list")).send().and_then(|r|r.error_for_status()).map_err(|_|"等待 Cursor 主进程接口")?;
            let mut bytes=vec![];response.take(65536).read_to_end(&mut bytes).map_err(|_|"主进程接口读取失败")?;
            let targets:Value=serde_json::from_slice(&bytes).map_err(|_|"主进程接口格式无效")?;
            let pages=targets.as_array().ok_or("主进程接口格式无效")?;
            if pages.len()!=1 || pages[0]["type"]!="node"{return Err("不是唯一 Cursor 主进程接口".into());}
            let url=pages[0]["webSocketDebuggerUrl"].as_str().ok_or("主进程连接不可用")?;
            if !main_socket(url,port){return Err("主进程接口必须为本机回环".into());}
            let stream=TcpStream::connect_timeout(&SocketAddr::from(([127,0,0,1],port)),Duration::from_millis(500)).map_err(|_|"主进程连接超时")?;
            stream.set_read_timeout(Some(Duration::from_millis(700))).map_err(|e|e.to_string())?;stream.set_write_timeout(Some(Duration::from_millis(700))).map_err(|e|e.to_string())?;
            let config=tungstenite::protocol::WebSocketConfig::default().max_message_size(Some(65536));
            let (socket,_)=tungstenite::client::client_with_config(url,stream,Some(config)).map_err(|_|"主进程握手失败")?;
            let mut api=Self{socket,sequence:0};
            let identity=api.raw_evaluate("({pid:process.pid,executable:process.execPath,electron:process.versions.electron})",false)?;
            if !identity["electron"].as_str().is_some_and(|v|!v.is_empty()) || identity["pid"].as_u64()!=Some(pid as u64) || !identity["executable"].as_str().is_some_and(|p|same_path(Path::new(p),executable)) || !owned_loopback_ports(pid).contains(&port){return Err("Cursor 主进程身份不匹配".into());}
            Ok(api)
        }
        fn navigate_agents(&mut self,executable:&Path,id:&str,rows:&[Row],expires:u64)->Result<bool,String>{
            #[cfg(target_os="macos")] let expected=executable.parent().and_then(Path::parent).ok_or("应用路径无效")?.join("Resources/app/out/vs/code/electron-sandbox/workbench/workbench.html");
            #[cfg(target_os="windows")] let expected=executable.parent().ok_or("应用路径无效")?.join("resources/app/out/vs/code/electron-sandbox/workbench/workbench.html");
            let script=include_str!("../../plugins/cursor/agents-main.cjs").split("\nmodule.exports").next().ok_or("窗口脚本无效")?;
            let expression=format!("(()=>{{{script}\nreturn openCursorAgents({},{},{},{});}})()",json!(expected.to_string_lossy()),json!(id),json!(rows),expires);
            Ok(self.raw_evaluate(&expression,true)?==true)
        }
        fn evaluate(&mut self, action: &str, id: Option<&str>, rows: &[Row], expires: u64) -> Result<Value, String> {
            let script = DOM.split("\nmodule.exports").next().ok_or("Cursor Agents 接入脚本无效")?;
            let expression = format!("(()=>{{{script}\nreturn cursorAgentsDom({},{},{},{});}})()", json!(action), json!(id), json!(rows), expires);
            self.raw_evaluate(&expression,false)
        }
        fn raw_evaluate(&mut self,expression:&str,await_promise:bool)->Result<Value,String>{
            self.sequence+=1;
            let message = json!({"id":self.sequence,"method":"Runtime.evaluate","params":{"expression":expression,"returnByValue":true,"awaitPromise":await_promise}});
            self.socket.send(Message::Text(message.to_string().into())).map_err(|_| "Cursor Agents 连接已断开")?;
            let began=Instant::now();
            while began.elapsed()<Duration::from_millis(1000) {
                let data = self.socket.read().map_err(|_| "Cursor Agents 页面应答超时")?;
                if let Message::Text(data) = data {
                    let result: Value = serde_json::from_str(&data).map_err(|_| "Cursor Agents 页面应答无效")?;
                    if result["id"].as_u64()!=Some(self.sequence) { continue; }
                    if result.get("error").is_some() || result["result"].get("exceptionDetails").is_some() { return Err("Cursor Agents 页面结构暂不兼容".into()); }
                    return Ok(result["result"]["result"]["value"].clone());
                }
            }
            Err("Cursor Agents 页面应答超时".into())
        }
        fn open(&mut self, id: &str, rows: &[Row], expires: u64) -> Result<bool, String> {
            if crate::workbuddy::now_ms()>=expires { return Ok(false); }
            if !crate::platform::foreground().is_some_and(|p|crate::platform::matches("cursor",&p)){return Ok(false);}
            while crate::workbuddy::now_ms()<expires {
                if self.evaluate("snapshot",None,rows,0)?["focused"]==true{break;}
                thread::sleep(Duration::from_millis(20));
            }
            while crate::workbuddy::now_ms()<expires {
                let view=self.evaluate("snapshot",None,rows,0)?;
                if view["selected"]==id && view["focused"]==true { return Ok(true); }
                thread::sleep(Duration::from_millis(40));
            }
            Ok(false)
        }
    }
    pub(super) fn start(hub: Arc<Mutex<Hub>>, stop: Arc<AtomicBool>) -> Result<(), String> {
        if crate::platform::cursor_agents_running() { return Err("Cursor Agents 已在运行。请正常退出 Cursor Agents 后再点击启动；不会自动关闭你的窗口或任务".into()); }
        let executable=discover()?;
        // 发现路径后再次核对，避免发现期间用户自行启动而把参数交给旧实例。
        if crate::platform::cursor_agents_running() { return Err("Cursor Agents 已打开，请正常退出后重试启动器".into()); }
        let mut child=Command::new(&executable).args(["--glass","--inspect=127.0.0.1:0","--remote-debugging-address=127.0.0.1","--remote-debugging-port=0"])
            .stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null()).spawn().map_err(|_| "无法启动已安装的 Cursor Agents")?;
        // 启动由用户明确点击触发；不改写第三方程序、快捷方式或配置。
        let deadline=Instant::now();
        let mut port=None;let mut main_port=None;
        while deadline.elapsed()<Duration::from_secs(25) && !stop.load(Ordering::Relaxed) {
            if child.try_wait().map_err(|_| "无法检查 Cursor Agents 进程")?.is_some() { return Err("Cursor Agents 已退出，未接入会话".into()); }
            for candidate in owned_loopback_ports(child.id()) {
                if Cdp::connect(&executable,candidate).is_ok() && owned_loopback_ports(child.id()).contains(&candidate){port=Some(candidate);}
                else if Cdp::connect_main(&executable,child.id(),candidate).is_ok(){main_port=Some(candidate);}
            }
            if port.is_some() && main_port.is_some() { break; }
            thread::sleep(Duration::from_millis(200));
        }
        let port=port.ok_or("Cursor Agents 会话接口未就绪；请等待窗口加载后正常退出，再重试启动器")?;
        let main_port=main_port.ok_or("Cursor 主进程接口不可用，请正常退出后重新从启动器连接")?;
        let owner=uuid::Uuid::new_v4().to_string();
        hub.lock().map_err(|_|"Cursor 会话服务不可用")?.claim_native(&owner)?;
        thread::spawn(move|| {
            worker(&mut child, &executable, port, main_port, &hub, &stop,&owner);
            if let Ok(mut h)=hub.lock() { h.release_native(&owner); }
            STARTED.store(false,Ordering::SeqCst);
        });
        Ok(())
    }
    fn worker(child: &mut Child, executable: &Path, port: u16, main_port:u16, hub: &Arc<Mutex<Hub>>, stop: &Arc<AtomicBool>, owner:&str) {
        let mut cdp=None; let mut sequence=0; let instance=owner.to_string(); let mut ack: Option<Value>=None;
        while !stop.load(Ordering::Relaxed) && matches!(child.try_wait(),Ok(None)) {
            let tick=(||->Result<(),String> {
                if cdp.is_none() { cdp=Some(Cdp::connect(executable,port)?);ack=None; }
                let api=cdp.as_mut().unwrap();
                let rows=crate::agent_catalog::read("cursor")?;
                let mut view=api.evaluate("snapshot",None,&rows,0)?;
                sequence+=1;view["instance"]=json!(instance);view["sequence"]=json!(sequence);view["ack"]=json!(ack.take());
                let update: Update=serde_json::from_value(view).map_err(|_| "Cursor Agents 会话快照不兼容")?;
                let command=hub.lock().map_err(|_| "Cursor Agents 会话服务不可用")?.update(update)?;
                if let Some(command)=command {
                    // 每条命令最多执行一次；回执由下一次快照送回，不在断线后重放。
                    // 每次操作重新核对端口归属、唯一 Agents 页面，防止新窗口出现后沿用旧目标。
                    let ok=if command.action=="open" && owned_loopback_ports(child.id()).contains(&port){
                        Cdp::connect_main(executable,child.id(),main_port)?.navigate_agents(executable,&command.session,&rows,command.expires_at)? && Cdp::connect(executable,port)?.open(&command.session,&rows,command.expires_at)?
                    }else{false};
                    ack=Some(json!({"id":command.id,"ok":ok}));
                }
                Ok(())
            })();
            if let Err(error)=tick { cdp=None;ack=None;if let Ok(mut h)=hub.lock(){h.disconnect(&error);} }
            for _ in 0..3 { if stop.load(Ordering::Relaxed){break;}thread::sleep(Duration::from_millis(70)); }
        }
    }
    #[cfg(test)] mod tests {
        use super::*;
        #[test] fn endpoint_rejects_ide_duplicates_remote_or_other_installation(){
            #[cfg(target_os="macos")] let exe=Path::new("/Applications/Cursor.app/Contents/MacOS/Cursor");
            #[cfg(target_os="macos")] let url="vscode-file://vscode-app/Applications/Cursor.app/Contents/Resources/app/out/vs/code/electron-sandbox/workbench/workbench.html";
            #[cfg(target_os="windows")] let exe=Path::new("C:\\Apps\\Cursor\\Cursor.exe");
            #[cfg(target_os="windows")] let url="vscode-file://vscode-app/C:/Apps/Cursor/resources/app/out/vs/code/electron-sandbox/workbench/workbench.html";
            let page=json!({"type":"page","title":"Cursor Agents","url":url,"webSocketDebuggerUrl":"ws://127.0.0.1:4567/devtools/page/abc-123"});
            assert!(target_url(&json!([page.clone()]),exe,4567).is_ok());
            assert!(target_url(&json!([page.clone(),page.clone()]),exe,4567).is_err());
            let mut ide=page.clone();ide["title"]=json!("Cursor");assert!(target_url(&json!([ide]),exe,4567).is_err());
            let mut bad=page.clone();bad["webSocketDebuggerUrl"]=json!("ws://example.com:4567/devtools/page/abc");assert!(target_url(&json!([bad]),exe,4567).is_err());
            let mut bad=page;bad["url"]=json!("https://example.com/workbench.html");assert!(target_url(&json!([bad]),exe,4567).is_err());
        }
        #[test] fn owned_ports_are_loopback_and_pid_bound(){
            let socket=std::net::TcpListener::bind("127.0.0.1:0").unwrap();let port=socket.local_addr().unwrap().port();
            assert!(owned_loopback_ports(std::process::id()).contains(&port));assert!(!owned_loopback_ports(u32::MAX).contains(&port));
        }
    }
}
