//! 观察型 Hook：只接收明确的最终结果，不读取聊天，不执行审批或操作界面。
use crate::config::Cues;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{collections::BTreeMap, fs, io::{Read, Write}, net::{Ipv4Addr, SocketAddr, TcpListener, TcpStream, Shutdown}, path::{Path, PathBuf}, sync::{Arc, atomic::{AtomicBool, Ordering}}, time::Duration};

const MARKER: &str = "ai-micro-companion-workbuddy-hook";
const OLD_MARKER: &str = "ai-micro-workbuddy-hook";

/// WorkBuddy 子进程可能看到隔离后的文件目录；通过回环端口把事件交给上位机读取自身状态。
pub struct HookServer { endpoint: SocketAddr, token: String, stop: Arc<AtomicBool> }
impl HookServer {
    pub fn start(dir: PathBuf) -> Result<Self,String> {
        let listener=TcpListener::bind((Ipv4Addr::LOCALHOST,0)).map_err(|_|"无法启动本机 Hook 接收端")?;
        listener.set_nonblocking(true).map_err(|_|"无法配置本机 Hook 接收端")?;
        let endpoint=listener.local_addr().map_err(|_|"无法读取 Hook 端口")?;
        let token=uuid::Uuid::new_v4().simple().to_string();
        let stop=Arc::new(AtomicBool::new(false));
        let (thread_stop,thread_token)=(stop.clone(),token.clone());
        std::thread::spawn(move || {
            while !thread_stop.load(Ordering::Relaxed) {
                match listener.accept() {
                    Ok((mut stream,_)) => { let _=receive_hook(&mut stream,&dir,&thread_token); }
                    Err(e) if e.kind()==std::io::ErrorKind::WouldBlock => std::thread::sleep(Duration::from_millis(20)),
                    Err(_) => break,
                }
            }
        });
        Ok(Self {endpoint,token,stop})
    }
}
impl Drop for HookServer { fn drop(&mut self) { self.stop.store(true,Ordering::Relaxed); } }
fn receive_hook(stream:&mut TcpStream,dir:&Path,token:&str) -> Result<(),String> {
    stream.set_read_timeout(Some(Duration::from_millis(300))).map_err(|_|"timeout")?;
    stream.set_write_timeout(Some(Duration::from_millis(300))).map_err(|_|"timeout")?;
    let mut bytes=Vec::new();
    (&mut *stream).take(4097).read_to_end(&mut bytes).map_err(|_|"read")?;
    if bytes.len()>4096 { return Err("too-large".into()); }
    let request:Value=serde_json::from_slice(&bytes).map_err(|_|"json")?;
    if request["token"].as_str()!=Some(token) { return Err("unauthorized".into()); }
    let result=capture(dir,&request["event"]);
    // 忽略过期或断线时的事件；不重试、不补发历史提醒。
    stream.write_all(if result==Ok(true) { b"queued\n" } else { b"ignored\n" }).map_err(|_|"write")?;
    Ok(())
}
fn forward_hook(endpoint:&str,token:&str,raw:&Value) -> Result<(),String> {
    let endpoint:SocketAddr=endpoint.parse().map_err(|_|"endpoint")?;
    if endpoint.ip()!=Ipv4Addr::LOCALHOST || endpoint.port()==0 { return Err("endpoint".into()); }
    if token.len()!=32 || !token.bytes().all(|c|c.is_ascii_hexdigit()) { return Err("token".into()); }
    // 只转发已校验的最终结果元数据，原始载荷中的正文与路径不离开 Hook 进程。
    let raw_event=sanitize(raw,&Lease {epoch:String::new(),updated:now_ms()},now_ms()).ok_or("invalid-event")?;
    let request=json!({"token":token,"event":{"hook_event_name":"FinalStop","session_id":raw_event.session,
        "generation_id":raw_event.generation,"final_stop_reason":raw_event.reason}});
    let mut stream=TcpStream::connect_timeout(&endpoint,Duration::from_millis(400)).map_err(|_|"connect")?;
    stream.set_read_timeout(Some(Duration::from_millis(600))).map_err(|_|"timeout")?;
    stream.set_write_timeout(Some(Duration::from_millis(300))).map_err(|_|"timeout")?;
    stream.write_all(&serde_json::to_vec(&request).map_err(|_|"json")?).map_err(|_|"write")?;
    stream.shutdown(Shutdown::Write).map_err(|_|"shutdown")?;
    let mut ack=Vec::new();stream.take(32).read_to_end(&mut ack).map_err(|_|"read")?;
    if ack!=b"queued\n" && ack!=b"ignored\n" { return Err("ack".into()); }
    Ok(())
}
pub fn now_ms() -> u64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap_or_default().as_millis() as u64
}
pub(crate) fn write_json(path: &Path, value: &impl Serialize) -> Result<(), String> {
    let parent = path.parent().ok_or("路径无效")?;
    fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    let mut tmp = tempfile::NamedTempFile::new_in(parent).map_err(|e| e.to_string())?;
    tmp.write_all(&serde_json::to_vec(value).map_err(|e| e.to_string())?).map_err(|e| e.to_string())?;
    tmp.persist(path).map_err(|e| e.to_string())?;
    Ok(())
}
fn owned(hook: &Value) -> bool {
    hook["command"].as_str().and_then(|s| s.split_whitespace().last())
        .is_some_and(|s| [MARKER, OLD_MARKER].contains(&s))
}
pub fn remove_at(directory: &Path, config_dir: &Path) -> Result<(),String> {
    let path=directory.join("settings.json");
    if !path.exists() { return Ok(()); }
    let original=fs::read(&path).map_err(|_|"无法读取原目录配置")?;
    let mut value:Value=serde_json::from_slice(original.strip_prefix(&[239,187,191]).unwrap_or(&original)).map_err(|_|"原目录配置无法解析")?;
    let before=value.clone();
    if let Some(hooks)=value.get_mut("hooks").and_then(Value::as_object_mut) {
        for groups in hooks.values_mut() {
            let groups=groups.as_array_mut().ok_or("原目录 Hook 格式无效")?;
            for group in groups.iter_mut() {
                let items=group.get_mut("hooks").and_then(Value::as_array_mut).ok_or("原目录 Hook 格式无效")?;
                items.retain(|h|!owned(h));
            }
            groups.retain(|g|g["hooks"].as_array().is_some_and(|a|!a.is_empty()));
        }
        hooks.retain(|_,g|g.as_array().is_some_and(|a|!a.is_empty()));
    }
    if before==value {return Ok(());}
    let backups=config_dir.join("backups");fs::create_dir_all(&backups).map_err(|_|"无法备份原目录配置")?;
    fs::write(backups.join(format!("workbuddy-path-change-{}.json",uuid::Uuid::new_v4().simple())),&original).map_err(|_|"无法备份原目录配置")?;
    if fs::read(&path).ok().as_ref()!=Some(&original) {return Err("原目录配置正在变化".into());}
    write_json(&path,&value)
}
pub fn prepare_settings(mut value: Value, command: &str) -> Result<Value, String> {
    let root = value.as_object_mut().ok_or("WorkBuddy 设置格式无效")?;
    if root.get("disableAllHooks").and_then(Value::as_bool) == Some(true) {
        return Err("WorkBuddy 已禁用 Hook".into());
    }
    let hooks = root.entry("hooks").or_insert(json!({})).as_object_mut().ok_or("Hook 设置格式无效")?;
    for groups in hooks.values_mut() {
        let groups = groups.as_array_mut().ok_or("Hook 分组格式无效")?;
        for group in groups.iter_mut() {
            let items = group.get_mut("hooks").and_then(Value::as_array_mut).ok_or("Hook 条目格式无效")?;
            items.retain(|item| !owned(item));
        }
        groups.retain(|g| g["hooks"].as_array().is_some_and(|a| !a.is_empty()));
    }
    hooks.retain(|_, groups| groups.as_array().is_some_and(|a| !a.is_empty()));
    // Stop 可能继续执行或被取消，不能作为成功依据。
    hooks.entry("FinalStop").or_insert(json!([])).as_array_mut().ok_or("FinalStop 格式无效")?
        .push(json!({"matcher":"","hooks":[{"type":"command","command":command,"timeout":3}]}));
    Ok(value)
}
pub fn install_at(directory: &Path, config_dir: &Path, server: &HookServer) -> Result<(), String> {
    let path = directory.join("settings.json");
    if !directory.is_absolute() || !directory.is_dir() { return Err("未找到 WorkBuddy 配置目录".into()); }
    if !path.is_file() { return Err("所选目录中没有 settings.json，请选择 WorkBuddy 配置目录".into()); }
    let original = match fs::read(&path) {
        Ok(bytes) => bytes,
        Err(e) => return Err(e.to_string()),
    };
    let value: Value = serde_json::from_slice(original.strip_prefix(&[239,187,191]).unwrap_or(&original)).map_err(|_| "WorkBuddy 设置无法解析")?;
    let exe = std::env::current_exe().map_err(|e| e.to_string())?;
    let quote = |p: &Path| -> Result<String,String> {
        let s = p.to_str().ok_or("路径编码无效")?;
        if cfg!(windows) {
            if s.contains(['"','%','\n','\r']) { return Err("Hook 路径包含不支持的字符".into()); }
            Ok(format!("\"{}\"",s.replace('\\',"/")))
        } else { Ok(format!("'{}'",s.replace('\'',"'\\''"))) }
    };
    let command = format!("{} --workbuddy-hook {} {} {MARKER}",quote(&exe)?,server.endpoint,server.token);
    let next = prepare_settings(value.clone(), &command)?;
    if value == next { return Ok(()); }
    let backup = config_dir.join("backups").join(format!("workbuddy-settings-{}.json",now_ms()));
    fs::create_dir_all(backup.parent().unwrap()).map_err(|e| e.to_string())?;
    fs::write(backup, &original).map_err(|e| e.to_string())?;
    if fs::read(&path).unwrap_or_else(|_| b"{}".to_vec()) != original { return Err("WorkBuddy 设置正在变化，请重启 AI Micro Studio 重试".into()); }
    write_json(&path, &next)
}
#[derive(Clone, Serialize, Deserialize)]
pub struct Lease { pub epoch: String, pub updated: u64 }
#[derive(Clone, Serialize, Deserialize)]
pub struct Event { epoch: String, session: String, generation: String, reason: String, received: u64 }
fn valid_id(s: &str) -> bool { !s.is_empty() && s.len() <= 128 && s.bytes().all(|c| c.is_ascii_alphanumeric() || b"_-".contains(&c)) }
fn sanitize(raw: &Value, lease: &Lease, now: u64) -> Option<Event> {
    if raw["hook_event_name"] != "FinalStop" || lease.updated > now || now - lease.updated > 2500 { return None; }
    let session = raw["session_id"].as_str()?;
    let generation = raw["generation_id"].as_str()?;
    let reason = raw["final_stop_reason"].as_str()?;
    if !valid_id(session) || !valid_id(generation) || !["completed","cancelled","interrupted","failed"].contains(&reason) { return None; }
    Some(Event {epoch:lease.epoch.clone(),session:session.into(),generation:generation.into(),reason:reason.into(),received:now})
}
pub fn capture(dir: &Path, raw: &Value) -> Result<bool,String> {
    let now = now_ms();
    let mut diagnostic = json!({"receivedAtMs":now,"finalStop":raw["hook_event_name"]=="FinalStop",
        "validSession":raw["session_id"].as_str().is_some_and(valid_id),
        "validGeneration":raw["generation_id"].as_str().is_some_and(valid_id)});
    let result = (|| -> Result<bool,String> {
        let bytes = fs::read(dir.join("workbuddy-lease.json")).map_err(|_| "lease-unavailable")?;
        let lease: Lease = serde_json::from_slice(&bytes).map_err(|_| "lease-invalid")?;
        diagnostic["leaseAgeMs"] = json!(now.saturating_sub(lease.updated));
        let Some(event) = sanitize(raw, &lease, now) else { return Ok(false); };
        let spool = dir.join("workbuddy-events");
        write_json(&spool.join(format!("{}-{}.json",event.received,uuid::Uuid::new_v4().simple())), &event)
            .map_err(|_| "queue-write-failed")?;
        Ok(true)
    })();
    // 固定字段、固定错误码，不保存原始载荷或对话；只保留最后一次接收诊断。
    diagnostic["result"] = json!(match &result { Ok(true)=>"queued",Ok(false)=>"ignored",Err(code)=>code.as_str() });
    let _ = write_json(&dir.join("workbuddy-last-hook.json"), &diagnostic);
    result
}
/// 在创建 GUI / 单实例插件之前处理；所有错误退出 0，不阻塞 WorkBuddy。
pub fn hook_cli() -> bool {
    let args: Vec<_> = std::env::args_os().collect();
    if args.get(1).is_none_or(|a| a != "--workbuddy-hook") { return false; }
    let _ = (|| -> Result<(),String> {
        if args.len()!=5 || args[4]!=MARKER { return Err("参数无效".into()); }
        let mut raw = Vec::new();
        std::io::stdin().take(2*1024*1024+1).read_to_end(&mut raw).map_err(|e|e.to_string())?;
        if raw.len()>2*1024*1024 { return Err("事件过大".into()); }
        forward_hook(args[2].to_str().ok_or("端口无效")?, args[3].to_str().ok_or("接入凭据无效")?,
            &serde_json::from_slice::<Value>(&raw).map_err(|e|e.to_string())?)?;
        Ok(())
    })();
    true
}
pub struct Listener { dir: PathBuf, epoch: String, seen: BTreeMap<String,u64> }
impl Listener {
    pub fn new(dir: PathBuf) -> Self {
        let mut seen:BTreeMap<String,u64> = fs::read(dir.join("workbuddy-seen.json")).ok().filter(|b|b.len()<=4*1024*1024)
            .and_then(|b|serde_json::from_slice(&b).ok()).unwrap_or_default();
        seen.retain(|_, t| now_ms().saturating_sub(*t)<7*24*60*60*1000);
        Self { dir, epoch: uuid::Uuid::new_v4().simple().to_string(), seen }
    }
    pub fn heartbeat(&self) -> Result<(),String> { write_json(&self.dir.join("workbuddy-lease.json"), &Lease {epoch:self.epoch.clone(),updated:now_ms()}) }
    fn accept(&mut self, event: Event, now: u64) -> bool {
        if event.epoch!=self.epoch || event.received>now || now-event.received>5000 || !valid_id(&event.session) || !valid_id(&event.generation) { return false; }
        let key=format!("{}:{}",event.session,event.generation);
        if self.seen.contains_key(&key) { return false; }
        self.seen.retain(|_, t| now.saturating_sub(*t)<7*24*60*60*1000);
        if self.seen.len()>=16384 { return false; }
        self.seen.insert(key,now);
        event.reason=="completed"
    }
    pub fn poll(&mut self) -> Result<usize,String> {
        let spool=self.dir.join("workbuddy-events");
        fs::create_dir_all(&spool).map_err(|e|e.to_string())?;
        let mut paths:Vec<_>=fs::read_dir(&spool).map_err(|e|e.to_string())?.filter_map(Result::ok).map(|e|e.path()).filter(|p|p.extension().is_some_and(|e|e=="json")).collect();
        paths.sort();
        let had_events=!paths.is_empty();
        let mut count=0;
        for path in paths.into_iter().take(64) {
            if let Ok(meta)=fs::symlink_metadata(&path) {
                if meta.is_file() && !meta.file_type().is_symlink() && meta.len()<=2048 {
                    if let Ok(bytes)=fs::read(&path) {
                        if let Ok(event)=serde_json::from_slice(&bytes) { if self.accept(event,now_ms()) {count+=1;} }
                    }
                }
            }
            let _=fs::remove_file(path);
        }
        // 先持久化去重，再发设备指令；崩溃或 ACK 丢失时宁可漏一次，不重复响。
        if had_events { write_json(&self.dir.join("workbuddy-seen.json"), &self.seen)?; }
        Ok(count)
    }
}
impl Drop for Listener { fn drop(&mut self) { let _=fs::remove_file(self.dir.join("workbuddy-lease.json")); } }
pub fn completion_payload(prefs: &Cues) -> Option<String> {
    let sound=prefs.sound && prefs.completion;
    let visual=prefs.visual && prefs.brightness>0;
    (sound || visual).then(||format!("1:{}:{}:{}",u8::from(sound),u8::from(visual),prefs.brightness))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test] fn loopback_bridge_authentication_deduplication_and_disconnect() {
        let dir=tempfile::tempdir().unwrap();
        let mut listener=Listener::new(dir.path().into());listener.heartbeat().unwrap();
        let server=HookServer::start(dir.path().into()).unwrap();
        let endpoint=server.endpoint.to_string();
        let raw=json!({"hook_event_name":"FinalStop","session_id":"s","generation_id":"g","final_stop_reason":"completed","prompt":"PRIVATE","transcript_path":"PRIVATE"});
        assert!(forward_hook(&endpoint,&"0".repeat(32),&raw).is_err());
        assert_eq!(listener.poll().unwrap(),0);
        forward_hook(&endpoint,&server.token,&raw).unwrap();assert_eq!(listener.poll().unwrap(),1);
        forward_hook(&endpoint,&server.token,&raw).unwrap();assert_eq!(listener.poll().unwrap(),0);
        let diagnostic=fs::read_to_string(dir.path().join("workbuddy-last-hook.json")).unwrap();
        assert!(!diagnostic.contains("PRIVATE"));assert!(diagnostic.contains("queued"));
        assert!(forward_hook("192.0.2.1:1",&server.token,&raw).is_err());
        drop(listener);
        forward_hook(&endpoint,&server.token,&raw).unwrap();
        assert!(fs::read_to_string(dir.path().join("workbuddy-last-hook.json")).unwrap().contains("lease-unavailable"));
        assert_eq!(fs::read_dir(dir.path().join("workbuddy-events")).unwrap().count(),0);
    }
    fn event(l:&Listener,session:&str,generation:&str,reason:&str)->Event {Event{epoch:l.epoch.clone(),session:session.into(),generation:generation.into(),reason:reason.into(),received:now_ms()}}
    #[test] fn independent_sessions_duplicates_cancel_and_stale() {
        let dir=tempfile::tempdir().unwrap();let mut l=Listener::new(dir.path().into());let now=now_ms();
        for s in ["foreground","background","space","unbound"] {assert!(l.accept(event(&l,s,"one","completed"),now_ms()));}
        assert!(!l.accept(event(&l,"foreground","one","completed"),now_ms()));
        assert!(l.accept(event(&l,"foreground","two","completed"),now_ms()));
        for r in ["cancelled","interrupted","failed","unknown"] {assert!(!l.accept(event(&l,r,"one",r),now_ms()));assert!(!l.accept(event(&l,r,"one","completed"),now_ms()));}
        let mut e=event(&l,"old","one","completed");e.received=now-6000;assert!(!l.accept(e,now_ms()));
        let mut e=event(&l,"old","two","completed");e.epoch="previous".into();assert!(!l.accept(e,now_ms()));
    }
    #[test] fn hook_metadata_only_fresh_lease_and_preferences() {
        let dir=tempfile::tempdir().unwrap();let mut l=Listener::new(dir.path().into());l.heartbeat().unwrap();
        let raw=json!({"hook_event_name":"FinalStop","session_id":"s","generation_id":"g","final_stop_reason":"completed","prompt":"PRIVATE","transcript_path":"PRIVATE"});
        assert!(capture(dir.path(),&raw).unwrap());
        let p=fs::read_dir(dir.path().join("workbuddy-events")).unwrap().next().unwrap().unwrap().path();assert!(!fs::read_to_string(p).unwrap().contains("PRIVATE"));
        assert_eq!(l.poll().unwrap(),1);assert!(capture(dir.path(),&raw).unwrap());assert_eq!(l.poll().unwrap(),0);
        drop(l);let mut l=Listener::new(dir.path().into());l.heartbeat().unwrap();assert!(capture(dir.path(),&raw).unwrap());assert_eq!(l.poll().unwrap(),0);
        let lease=Lease{epoch:"x".into(),updated:1};assert!(sanitize(&raw,&lease,3000).is_none());
        let mut raw=raw;raw["hook_event_name"]=json!("Stop");assert!(sanitize(&raw,&Lease{epoch:"x".into(),updated:3000},3000).is_none());
        let mut p=Cues::default();assert_eq!(completion_payload(&p).unwrap(),"1:1:1:70");p.sound=false;assert_eq!(completion_payload(&p).unwrap(),"1:0:1:70");p.visual=false;assert!(completion_payload(&p).is_none());
    }
    #[test] fn installer_preserves_unrelated_hooks_and_is_idempotent() {
        let original=json!({"model":"keep","hooks":{"Stop":[{"matcher":"*","hooks":[{"command":"custom"},{"command":"old ai-micro-workbuddy-hook"}]}]}});
        let command="new ai-micro-companion-workbuddy-hook";
        let next=prepare_settings(original,command).unwrap();assert_eq!(next["model"],"keep");assert_eq!(next["hooks"]["Stop"][0]["hooks"].as_array().unwrap().len(),1);
        assert_eq!(prepare_settings(next.clone(),command).unwrap(),next);
        assert!(prepare_settings(json!({"disableAllHooks":true}),command).is_err());
    }
}
