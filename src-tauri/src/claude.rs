//! Claude 桌面 Hook 桥。只转发事件元数据；批准只回复已选中的具体请求。
use serde::{Serialize, Deserialize};
use serde_json::{Value, json};
use std::{collections::{BTreeMap,BTreeSet,VecDeque}, fs, io::{Read,Write}, net::{TcpListener,TcpStream,SocketAddr,Ipv4Addr}, path::{Path,PathBuf}, sync::{Arc,Mutex,atomic::{AtomicBool,AtomicUsize,Ordering}}, time::{Duration,Instant}};
pub(crate) use crate::workbuddy::write_json;
const MARKER: &str="ai-micro-companion-claude-hook";
const OLD_MARKER: &str="ai-micro-claude-code-hook";
const EVENTS: &[&str]=&["SessionStart","UserPromptSubmit","PreToolUse","PostToolUse","PostToolUseFailure","PermissionRequest","Notification","Stop","StopFailure","SessionEnd"];

#[derive(Clone,Serialize,Deserialize)]
pub struct Event {
    pub event: String, pub session: String, pub id: String,
    pub label: String, pub tool: String, pub notification: String, pub stop_active: bool,
}
fn id(s:&str)->bool { !s.is_empty() && s.len()<=128 && s.bytes().all(|c| c.is_ascii_alphanumeric() || b"_-".contains(&c)) }
fn sanitize(raw:&Value,entry:&str)->Option<Event> {
    if !["claude-desktop","claude-desktop-3p"].contains(&entry) || raw.get("agent_id").is_some_and(|v|!v.is_null()) {return None;}
    let event=raw["hook_event_name"].as_str()?;let session=raw["session_id"].as_str()?;
    if !EVENTS.contains(&event) || !id(session) {return None;}
    let label=raw["cwd"].as_str().unwrap_or("").rsplit(['\\','/']).find(|s|!s.is_empty()).unwrap_or("本地会话").chars().take(60).collect();
    Some(Event {event:event.into(),session:session.into(),id:uuid::Uuid::new_v4().simple().to_string(),label,
        tool:raw["tool_name"].as_str().unwrap_or("").chars().take(100).collect(),notification:raw["notification_type"].as_str().unwrap_or("").chars().take(60).collect(),stop_active:raw["stop_hook_active"]==true})
}
#[derive(Clone,Serialize)]
#[serde(rename_all="camelCase")]
pub struct Session {pub id:String,pub label:String,pub state:String, pub running:bool,pub updated:u64,
    #[serde(skip)] pub(crate) active_turn:Option<String>,
    #[serde(skip)] pub(crate) completed_turn:Option<CompletedTurn>,
}
#[derive(Clone)]
pub(crate) struct CompletedTurn {pub id:String,pub stopped_at:u64}
#[derive(Clone,Serialize)]
#[serde(rename_all="camelCase")]
pub struct Pending {pub id:String,pub session:String,pub label:String,pub tool:String,created:u64,#[serde(skip)]decision:Option<bool>}
#[derive(Clone,Serialize)]
#[serde(rename_all="camelCase")]
pub struct Snapshot {pub sessions:Vec<Session>,pub requests:Vec<Pending>,pub selected_request:Option<String>,pub last_event:Option<String>}
#[derive(Default)]
pub struct Hub {
    lease:Option<Instant>, sessions:BTreeMap<String,Session>, requests:BTreeMap<String,Pending>,
    selected:Option<String>, notices:VecDeque<u8>, seen:VecDeque<String>,last_event:Option<String>,
    wakeup:Option<std::thread::Thread>, cancelled:BTreeSet<String>,
}
impl Hub {
    pub fn online(&self)->bool {self.lease.is_some_and(|t|t.elapsed()<Duration::from_millis(1800))}
    pub fn heartbeat(&mut self){self.lease=Some(Instant::now());}
    pub fn set_wakeup(&mut self,worker:std::thread::Thread){self.wakeup=Some(worker);}
    fn wake(&self){if let Some(worker)=&self.wakeup {worker.unpark();}}
    pub fn clear(&mut self){*self=Self::default();}
    // 设备断开只撤销硬件审批租约，保留电脑上的会话状态。
    pub fn detach_device(&mut self){self.lease=None;self.requests.clear();self.selected=None;self.notices.clear();}
    pub fn invalidate_sessions(&mut self){for s in self.sessions.values_mut(){s.running=false;s.state="等待会话状态".into();s.active_turn=None;s.completed_turn=None;}self.detach_device();self.wake();}
    pub fn snapshot(&self)->Snapshot {Snapshot {sessions:self.sessions.values().cloned().collect(),requests:if self.online(){self.requests.values().filter(|p|p.decision.is_none()).cloned().collect()}else{vec![]},selected_request:self.selected.clone(),last_event:self.last_event.clone()}}
    fn clear_session_requests(&mut self,sid:&str){
        self.requests.retain(|_,p|p.session!=sid);
        if self.selected.as_ref().is_some_and(|s|!self.requests.contains_key(s)){self.selected=None;}
    }
    pub fn select(&mut self,request:&str)->Result<(),String>{
        if !self.online() || !self.requests.get(request).is_some_and(|p|p.decision.is_none() && crate::workbuddy::now_ms().saturating_sub(p.created)<45000){return Err("请求已结束，请重新选择".into());}
        let session=&self.requests[request].session;
        if self.requests.values().filter(|p|&p.session==session && p.decision.is_none()).count()!=1{return Err("该会话有多个待批准操作，请直接在 Claude 中处理".into());}
        self.selected=Some(request.into());Ok(())
    }
    pub fn decide(&mut self,allow:bool)->Result<(),String>{
        if !self.online(){return Err("Claude 接入未就绪".into());}
        let key=self.selected.take().ok_or("请在接入设置中选择要处理的请求")?;
        let sid=self.requests.get(&key).ok_or("请求已结束")?.session.clone();
        if self.requests.values().filter(|p|p.session==sid && p.decision.is_none()).count()!=1{return Err("该会话有多个待批准操作，请直接在 Claude 中处理".into());}
        let p=self.requests.get_mut(&key).ok_or("请求已结束")?;
        if p.decision.is_some() || crate::workbuddy::now_ms().saturating_sub(p.created)>=45000 {return Err("请求已结束".into());}
        p.decision=Some(allow);Ok(())
    }
    pub fn interrupt(&mut self){
        let running:Vec<_>=self.sessions.values().filter(|s|s.running).map(|s|s.id.clone()).collect();
        if running.len()==1{self.interrupt_session(&running[0]);}
    }
    pub fn interrupt_session(&mut self, id:&str) -> bool {
        if !self.sessions.get(id).is_some_and(|s|s.running) {return false;}
        self.clear_session_requests(id);
        let s=self.sessions.get_mut(id).unwrap();
        s.running=false;s.state="已请求取消".into();s.active_turn=None;s.completed_turn=None;
        s.updated=crate::workbuddy::now_ms();self.cancelled.insert(id.into());self.wake();true
    }
    fn notice(&mut self,kind:u8){if self.online() && self.notices.len()<16{self.notices.push_back(kind);}}
    pub fn drain(&mut self)->Vec<u8>{self.notices.drain(..).collect()}
    pub fn accept(&mut self,e:&Event)->bool {
        if !id(&e.id) || !id(&e.session) || !EVENTS.contains(&e.event.as_str()) || self.seen.contains(&e.id){return false;}
        // idle_prompt 只说明回复后静置，不是等待输入；保留原状态、轮次及结束时间。
        if e.event=="Notification" && e.notification=="idle_prompt" {return false;}
        if self.sessions.len()>=256 && !self.sessions.contains_key(&e.session){
            if let Some(old)=self.sessions.values().filter(|s|!s.running).min_by_key(|s|s.updated).map(|s|s.id.clone()){self.sessions.remove(&old);self.cancelled.remove(&old);}else{return false;}
        }
        self.seen.push_back(e.id.clone());if self.seen.len()>512{self.seen.pop_front();}
        self.last_event=Some(e.event.clone());
        // 取消后的迟到工具/Stop 不能重新点亮忙灯；真实新一轮开始才解除抑制。
        if ["UserPromptSubmit","SessionStart"].contains(&e.event.as_str()) {self.cancelled.remove(&e.session);}
        else if self.cancelled.contains(&e.session) && e.event!="SessionEnd" {return false;}
        let now=crate::workbuddy::now_ms();
        if ["UserPromptSubmit","PostToolUse","PostToolUseFailure","Stop","StopFailure","SessionEnd"].contains(&e.event.as_str()){self.clear_session_requests(&e.session);}
        let s=self.sessions.entry(e.session.clone()).or_insert(Session{id:e.session.clone(),label:e.label.clone(),state:"已连接".into(),running:false,updated:now,active_turn:None,completed_turn:None});s.updated=now;
        let mut cue=0;
        match e.event.as_str(){
            "UserPromptSubmit"=>{s.active_turn=Some(e.id.clone());s.completed_turn=None;s.running=true;s.state="正在处理".into();cue=4;},
            "SessionStart"=>{s.active_turn=None;s.completed_turn=None;s.running=false;s.state="已连接".into();},
            "PreToolUse"|"PostToolUse"|"PostToolUseFailure"=>{s.completed_turn=None;s.running=true;s.state="正在处理".into();},
            "PermissionRequest"=>{s.state="等待批准".into();cue=2;},
            "Notification" if e.notification=="permission_prompt"=>{if s.state!="等待批准"{cue=2;}s.state="等待批准".into();},
            // 只把同一引擎会话内实际收到的开始/结束配对，键灯与完成提示共用这一轮证据。
            "Stop"=>{if !e.stop_active{if s.running {
                s.completed_turn=s.active_turn.take().map(|id|CompletedTurn{id,stopped_at:now});
                if s.completed_turn.is_some(){cue=1;}
            }s.running=false;s.state="本轮已结束".into();}},
            "StopFailure"=>{s.active_turn=None;s.completed_turn=None;if s.running{cue=3;}s.running=false;s.state="发生错误".into();},
            "SessionEnd"=>{s.active_turn=None;s.completed_turn=None;s.running=false;s.state="会话已结束".into();},
            _=>{}
        }
        if cue>0{self.notice(cue);}
        self.wake();
        if e.event=="PermissionRequest" && self.online() {
            if self.requests.len()>=16{return false;}
            self.requests.insert(e.id.clone(),Pending{id:e.id.clone(),session:e.session.clone(),label:e.label.clone(),tool:e.tool.clone(),created:now,decision:None});
            return true;
        }
        false
    }
}
pub struct HookServer {pub endpoint:String,pub token:String,pub hub:Arc<Mutex<Hub>>,stop:Arc<AtomicBool>}
impl HookServer {
    pub fn start(dir:PathBuf)->Result<Self,String>{
        let listener=TcpListener::bind((Ipv4Addr::LOCALHOST,0)).map_err(|e|e.to_string())?;listener.set_nonblocking(true).map_err(|e|e.to_string())?;
        let endpoint=listener.local_addr().map_err(|e|e.to_string())?.to_string();let token=uuid::Uuid::new_v4().simple().to_string();
        let hub=Arc::new(Mutex::new(Hub::default()));let stop=Arc::new(AtomicBool::new(false));
        let (h,t,s)=(hub.clone(),token.clone(),stop.clone());let clients=Arc::new(AtomicUsize::new(0));
        std::thread::spawn(move||{while !s.load(Ordering::Relaxed){match listener.accept(){
            Ok((stream,_))=>{if clients.load(Ordering::Relaxed)>=24{continue;}clients.fetch_add(1,Ordering::Relaxed);let(h,t,s,c,d)=(h.clone(),t.clone(),s.clone(),clients.clone(),dir.clone());std::thread::spawn(move||{let _=serve(stream,&t,&h,&s,&d);c.fetch_sub(1,Ordering::Relaxed);});},
            Err(e) if e.kind()==std::io::ErrorKind::WouldBlock=>std::thread::sleep(Duration::from_millis(20)),Err(_)=>break
        }}});Ok(Self{endpoint,token,hub,stop})
    }
}
impl Drop for HookServer{fn drop(&mut self){self.stop.store(true,Ordering::Relaxed);if let Ok(mut h)=self.hub.lock(){h.clear();}}}
fn serve(mut stream:TcpStream,token:&str,hub:&Arc<Mutex<Hub>>,stop:&AtomicBool,dir:&Path)->Result<(),String>{
    stream.set_read_timeout(Some(Duration::from_millis(500))).map_err(|e|e.to_string())?;
    stream.set_write_timeout(Some(Duration::from_millis(500))).map_err(|e|e.to_string())?;
    let mut raw=Vec::new();let mut b=[0u8;1];
    while raw.len()<8192 {if stream.read(&mut b).map_err(|_|"read")?==0{return Err("closed".into());}if b[0]==b'\n'{break;}raw.push(b[0]);}
    let v:Value=serde_json::from_slice(&raw).map_err(|_|"json")?;if v["token"]!=token{return Err("unauthorized".into());}
    let e:Event=serde_json::from_value(v["event"].clone()).map_err(|_|"event")?;
    let online=hub.lock().map_err(|_|"hub")?.online();
    let pending=hub.lock().map_err(|_|"hub")?.accept(&e);
    let _=write_json(&dir.join("claude-last-hook.json"),&json!({"event":e.event,"receivedAtMs":crate::workbuddy::now_ms(),"deviceLeaseActive":online,"waitingForDecision":pending}));
    let mut answer=json!({});
    if pending {
        stream.set_nonblocking(true).map_err(|_|"socket")?;let deadline=Instant::now()+Duration::from_secs(45);
        while Instant::now()<deadline && !stop.load(Ordering::Relaxed) {
            {let h=hub.lock().map_err(|_|"hub")?;if !h.online(){break;}
             let Some(p)=h.requests.get(&e.id) else{break;};if let Some(allow)=p.decision{
                answer=json!({"hookSpecificOutput":{"hookEventName":"PermissionRequest","decision":{"behavior":if allow{"allow"}else{"deny"}}}});break;
             }}
            match stream.peek(&mut b){Ok(0)=>break,Err(e) if e.kind()==std::io::ErrorKind::WouldBlock=>{},Err(_)=>break,_=>{}}
            std::thread::sleep(Duration::from_millis(30));
        }
        let mut h=hub.lock().map_err(|_|"hub")?;h.requests.remove(&e.id);if h.selected.as_deref()==Some(&e.id){h.selected=None;}
        stream.set_nonblocking(false).map_err(|_|"socket")?;
    }
    stream.write_all(&serde_json::to_vec(&answer).map_err(|_|"json")?).map_err(|_|"write")?;Ok(())
}
/// 在单实例/GUI 初始化前运行；未接入或断线时退出 0、无输出，不改变原权限流程。
pub fn hook_cli()->bool {
    let args:Vec<_>=std::env::args().collect();if args.get(1).is_none_or(|x|x!="--claude-hook"){return false;}
    let _=(||->Result<(),String>{
        if args.len()!=4 || args[3]!=MARKER{return Err("args".into());}
        let bytes=fs::read(&args[2]).map_err(|_|"bridge")?;if bytes.len()>1024{return Err("bridge".into());}
        let bridge:Value=serde_json::from_slice(&bytes).map_err(|_|"bridge")?;
        if bridge["protocol"]!="ai-micro-claude-v1"{return Err("bridge".into());}
        let token=bridge["token"].as_str().ok_or("token")?;
        let endpoint:SocketAddr=bridge["endpoint"].as_str().ok_or("endpoint")?.parse().map_err(|_|"endpoint")?;
        if endpoint.ip()!=Ipv4Addr::LOCALHOST || token.len()!=32{return Err("endpoint".into());}
        let mut raw=Vec::new();std::io::stdin().take(2*1024*1024+1).read_to_end(&mut raw).map_err(|_|"stdin")?;if raw.len()>2*1024*1024{return Err("size".into());}
        let raw:Value=serde_json::from_slice(&raw).map_err(|_|"json")?;
        let Some(event)=sanitize(&raw,&std::env::var("CLAUDE_CODE_ENTRYPOINT").unwrap_or_default())else{return Ok(());};
        let mut stream=TcpStream::connect_timeout(&endpoint,Duration::from_millis(300)).map_err(|_|"connect")?;
        stream.set_read_timeout(Some(Duration::from_secs(47))).map_err(|_|"timeout")?;stream.set_write_timeout(Some(Duration::from_millis(500))).map_err(|_|"timeout")?;
        let mut bytes=serde_json::to_vec(&json!({"token":token,"event":event})).map_err(|_|"json")?;bytes.push(b'\n');stream.write_all(&bytes).map_err(|_|"send")?;
        let mut response=Vec::new();stream.take(4096).read_to_end(&mut response).map_err(|_|"recv")?;
        let v:Value=serde_json::from_slice(&response).map_err(|_|"json")?;
        if event.event=="PermissionRequest" && ["allow","deny"].contains(&v["hookSpecificOutput"]["decision"]["behavior"].as_str().unwrap_or("")){println!("{}",v);}
        Ok(())
    })();true
}
fn owned(v:&Value)->bool{v["command"].as_str().and_then(|s|s.split_whitespace().last()).is_some_and(|s|[MARKER,OLD_MARKER].contains(&s))}
fn strip(value:&mut Value)->Result<(),String>{
    if let Some(h)=value.get_mut("hooks") {for groups in h.as_object_mut().ok_or("Hook 格式无效")?.values_mut(){
        let groups=groups.as_array_mut().ok_or("Hook 分组无效")?;
        for g in groups.iter_mut(){g.get_mut("hooks").and_then(Value::as_array_mut).ok_or("Hook 条目无效")?.retain(|x|!owned(x));}
        groups.retain(|g|g["hooks"].as_array().is_some_and(|x|!x.is_empty()));
    }}Ok(())
}
pub fn prepare_settings(mut value:Value,command:&str)->Result<Value,String>{
    if value["disableAllHooks"]==true{return Err("Claude 已禁用 Hook，请先在 Claude 设置中开启".into());}
    strip(&mut value)?;let root=value.as_object_mut().ok_or("配置格式无效")?;
    let hooks=root.entry("hooks").or_insert(json!({})).as_object_mut().ok_or("Hook 格式无效")?;
    for event in EVENTS{hooks.entry(*event).or_insert(json!([])).as_array_mut().ok_or("Hook 分组无效")?.push(json!({"matcher":"","hooks":[{"type":"command","command":command,"timeout":if *event=="PermissionRequest"{50}else{3}}]}));}
    Ok(value)
}
fn replace(path:&Path,dir:&Path,original:&[u8],value:&Value)->Result<(),String>{
    fs::create_dir_all(dir.join("backups")).map_err(|e|e.to_string())?;
    fs::write(dir.join("backups").join(format!("claude-settings-{}.json",uuid::Uuid::new_v4().simple())),original).map_err(|e|e.to_string())?;
    if fs::read(path).ok().as_deref()!=Some(original){return Err("Claude 配置正在变化，请重试".into());}
    write_json(path,value)
}
pub fn install_at(directory:&Path,config:&Path,server:&HookServer)->Result<(),String>{
    let path=directory.join("settings.json");let original=fs::read(&path).map_err(|_|"未找到 Claude 配置")?;
    let value:Value=serde_json::from_slice(original.strip_prefix(&[239,187,191]).unwrap_or(&original)).map_err(|_|"Claude 配置格式无效")?;
    let exe=std::env::current_exe().map_err(|e|e.to_string())?;let s=exe.to_str().ok_or("路径编码无效")?;
    let quoted=if cfg!(windows){if s.contains(['\"','%','\n','\r']){return Err("路径包含不支持的字符".into());}format!("\"{}\"",s.replace('\\',"/"))}else{format!("'{}'",s.replace('\'',"'\\''"))};
    let bridge=directory.join("ai-micro-companion-bridge.json");
    let path_text=bridge.to_str().ok_or("路径编码无效")?;
    let bridge_arg=if cfg!(windows){if path_text.contains(['\"','%','\n','\r']){return Err("路径包含不支持的字符".into());}format!("\"{}\"",path_text.replace('\\',"/"))}else{format!("'{}'",path_text.replace('\'',"'\\''"))};
    write_json(&bridge,&json!({"protocol":"ai-micro-claude-v1","endpoint":server.endpoint,"token":server.token}))?;
    let command=format!("{quoted} --claude-hook {bridge_arg} {MARKER}");
    let next=prepare_settings(value.clone(),&command)?;if next!=value{replace(&path,config,&original,&next)?;}Ok(())
}
pub fn remove_at(directory:&Path,config:&Path)->Result<(),String>{
    let path=directory.join("settings.json");let original=fs::read(&path).map_err(|_|"读取原目录失败")?;
    let mut value:Value=serde_json::from_slice(original.strip_prefix(&[239,187,191]).unwrap_or(&original)).map_err(|_|"配置格式无效")?;let before=value.clone();strip(&mut value)?;
    if value!=before{replace(&path,config,&original,&value)?;}
    let bridge=directory.join("ai-micro-companion-bridge.json");
    if fs::read(&bridge).ok().and_then(|b|serde_json::from_slice::<Value>(&b).ok()).is_some_and(|v|v["protocol"]=="ai-micro-claude-v1"){let _=fs::remove_file(bridge);}
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    fn event(name:&str,sid:&str)->Event {sanitize(&json!({"hook_event_name":name,"session_id":sid,"cwd":"C:/project","tool_name":"Bash"}),"claude-desktop-3p").unwrap()}
    #[test] fn completion_requires_paired_live_turn_and_rejects_interruption() {
        let mut h=Hub::default();h.heartbeat();
        h.accept(&event("Stop","one"));assert!(h.sessions["one"].completed_turn.is_none());
        let start=event("UserPromptSubmit","one");h.accept(&start);
        h.accept(&event("Stop","two"));assert!(h.sessions["two"].completed_turn.is_none());
        let mut continuing=event("Stop","one");continuing.stop_active=true;h.accept(&continuing);
        assert!(h.sessions["one"].completed_turn.is_none());assert!(h.sessions["one"].running);
        h.accept(&event("PostToolUse","one"));h.drain();
        let stop=event("Stop","one");h.accept(&stop);h.accept(&stop);
        assert_eq!(h.sessions["one"].completed_turn.as_ref().unwrap().id,start.id);
        assert_eq!(h.drain(),vec![1]);
        h.accept(&event("Stop","one"));assert_eq!(h.sessions["one"].completed_turn.as_ref().unwrap().id,start.id);assert!(h.drain().is_empty());
        h.accept(&event("PostToolUse","one"));assert!(h.sessions["one"].completed_turn.is_none());
        for end in ["StopFailure","SessionEnd","SessionStart"] {
            h.accept(&event("UserPromptSubmit","one"));h.accept(&event(end,"one"));
            h.accept(&event("Stop","one"));assert!(h.sessions["one"].completed_turn.is_none(),"{end}");
        }
        h.accept(&event("UserPromptSubmit","one"));h.interrupt();h.accept(&event("Stop","one"));assert!(h.sessions["one"].completed_turn.is_none());
        h.accept(&event("UserPromptSubmit","one"));h.accept(&event("Stop","one"));h.invalidate_sessions();assert!(h.sessions["one"].completed_turn.is_none());
    }
    #[test] fn targeted_interrupt_preserves_other_running_session_and_never_completes_cancelled_turn() {
        let mut h=Hub::default();h.heartbeat();
        h.accept(&event("UserPromptSubmit","one"));h.accept(&event("UserPromptSubmit","two"));h.drain();
        assert!(!h.interrupt_session("unknown"));
        assert!(h.interrupt_session("one"));assert!(!h.sessions["one"].running);
        assert_eq!(h.sessions["one"].state,"已请求取消");assert!(h.sessions["one"].active_turn.is_none());
        assert!(h.sessions["two"].running);assert!(h.sessions["two"].active_turn.is_some());
        assert!(!h.interrupt_session("one"));assert!(h.drain().is_empty());
        for name in ["PostToolUse","PreToolUse","PostToolUseFailure","PermissionRequest","Stop","StopFailure"] {
            h.accept(&event(name,"one"));assert!(!h.sessions["one"].running);
            assert!(h.sessions["one"].completed_turn.is_none());assert!(h.drain().is_empty());
        }
        assert_eq!(h.sessions["one"].state,"已请求取消");
        h.accept(&event("Stop","two"));assert_eq!(h.drain(),vec![1]);
        h.accept(&event("UserPromptSubmit","one"));assert!(h.sessions["one"].running);h.drain();
        h.accept(&event("Stop","one"));assert_eq!(h.drain(),vec![1]);
    }
    #[test] fn unpaired_tool_events_do_not_emit_completion_cues() {
        // 接入已有任务、进程重启或迟到的工具事件不能补发完成声光提示。
        for tool in ["PreToolUse", "PostToolUse", "PostToolUseFailure"] {
            let mut h=Hub::default();h.heartbeat();
            h.accept(&event(tool,"one"));h.drain();
            h.accept(&event("Stop","one"));
            assert!(h.sessions["one"].completed_turn.is_none());
            assert!(h.drain().is_empty(),"未收到本轮开始事件：{tool}");

            h.accept(&event("UserPromptSubmit","one"));h.drain();
            h.accept(&event("Stop","one"));assert_eq!(h.drain(),vec![1]);
            h.accept(&event(tool,"one"));h.drain();
            h.accept(&event("Stop","one"));
            assert!(h.drain().is_empty(),"迟到工具事件不应重复完成提示：{tool}");
        }
    }
    #[test] fn accepted_event_wakes_parked_session_worker() {
        let (tx,rx)=std::sync::mpsc::channel();let (done,wait)=std::sync::mpsc::channel();
        let worker=std::thread::spawn(move||{tx.send(std::thread::current()).unwrap();std::thread::park();done.send(()).unwrap();});
        let mut h=Hub::default();let thread=rx.recv().unwrap();h.set_wakeup(thread.clone());h.accept(&event("Stop","one"));
        let result=wait.recv_timeout(Duration::from_secs(1));thread.unpark();worker.join().unwrap();assert!(result.is_ok());
    }
    #[test] fn desktop_only_and_metadata_only(){
        let raw=json!({"hook_event_name":"Stop","session_id":"abc","prompt":"secret","tool_input":{"command":"secret"}});
        assert!(sanitize(&raw,"cli").is_none());assert!(sanitize(&raw,"").is_none());
        assert!(!serde_json::to_string(&sanitize(&raw,"claude-desktop").unwrap()).unwrap().contains("secret"));
        let mut child=raw;child["agent_id"]=json!("child");assert!(sanitize(&child,"claude-desktop").is_none());
    }
    #[test] fn idle_notification_preserves_turn_evidence_and_pending_approval(){
        // 正常回复后的空闲通知不是请求输入，不能覆盖绿/白灯或移动结束时间。
        for terminal in ["Stop", "StopFailure", "PermissionRequest", "PreToolUse"] {
            let mut h=Hub::default();h.heartbeat();
            h.accept(&event("UserPromptSubmit","one"));h.accept(&event(terminal,"one"));h.drain();
            h.sessions.get_mut("one").unwrap().updated=123;
            let before=serde_json::to_value(&h.sessions["one"]).unwrap();
            let active=h.sessions["one"].active_turn.clone();
            let completed=h.sessions["one"].completed_turn.as_ref().map(|t|(t.id.clone(),t.stopped_at));
            let pending=h.requests.len();
            if terminal=="PermissionRequest" {assert_eq!(pending,1);assert_eq!(h.sessions["one"].state,"等待批准");}
            let mut idle=event("Notification","one");idle.notification="idle_prompt".into();
            assert!(!h.accept(&idle));
            assert_eq!(serde_json::to_value(&h.sessions["one"]).unwrap(),before,"{terminal}");
            assert_eq!(h.sessions["one"].active_turn,active);
            assert_eq!(h.sessions["one"].completed_turn.as_ref().map(|t|(t.id.clone(),t.stopped_at)),completed);
            assert_eq!(h.requests.len(),pending);assert!(h.drain().is_empty());
        }
        let mut h=Hub::default();let mut idle=event("Notification","unknown");idle.notification="idle_prompt".into();
        h.accept(&idle);assert!(h.sessions.is_empty());
    }
    #[test] fn lifecycle_dedup_and_disconnect(){
        let mut h=Hub::default();h.accept(&event("UserPromptSubmit","one"));assert!(h.sessions["one"].running);assert!(h.drain().is_empty());
        h.accept(&event("Stop","one"));assert!(h.drain().is_empty());h.heartbeat();
        let start=event("UserPromptSubmit","one");h.accept(&start);h.accept(&start);assert_eq!(h.drain(),vec![4]);
        let mut stop=event("Stop","one");stop.stop_active=true;h.accept(&stop);assert!(h.drain().is_empty());
        h.accept(&event("StopFailure","one"));assert_eq!(h.drain(),vec![3]);
        h.accept(&event("Stop","one"));assert!(h.drain().is_empty());
        h.accept(&event("UserPromptSubmit","one"));h.drain();let stop=event("Stop","one");h.accept(&stop);h.accept(&stop);assert_eq!(h.drain(),vec![1]);
        h.clear();assert!(h.snapshot().requests.is_empty());assert!(h.snapshot().sessions.is_empty());
    }
    #[test] fn approval_exact_request_no_default_and_no_reuse(){
        let mut h=Hub::default();h.heartbeat();let a=event("PermissionRequest","one");let b=event("PermissionRequest","two");
        assert!(h.accept(&a));assert!(h.accept(&b));assert!(h.decide(true).is_err());
        h.select(&a.id).unwrap();h.decide(false).unwrap();assert_eq!(h.requests[&a.id].decision,Some(false));assert_eq!(h.requests[&b.id].decision,None);assert!(h.decide(true).is_err());
        h.select(&b.id).unwrap();h.accept(&event("PostToolUse","two"));assert!(h.decide(true).is_err());
        let c=event("PermissionRequest","three");h.accept(&c);h.select(&c.id).unwrap();h.lease=Some(Instant::now()-Duration::from_secs(3));assert!(h.decide(true).is_err());
    }
    #[test] fn unplugging_preserves_states_but_cancels_hardware_approval(){
        let mut h=Hub::default();h.heartbeat();h.accept(&event("UserPromptSubmit","one"));
        let approval=event("PermissionRequest","one");assert!(h.accept(&approval));h.select(&approval.id).unwrap();
        h.detach_device();assert!(!h.online());assert!(h.requests.is_empty());assert!(h.decide(true).is_err());
        assert_eq!(h.sessions["one"].state,"等待批准");assert!(h.drain().is_empty());
        let offline=event("PermissionRequest","two");assert!(!h.accept(&offline));assert!(h.requests.is_empty());
        assert_eq!(h.sessions["two"].state,"等待批准");
        h.accept(&event("PostToolUse","one"));assert_eq!(h.sessions["one"].state,"正在处理");
        h.accept(&event("Stop","one"));assert_eq!(h.sessions["one"].state,"本轮已结束");assert!(h.drain().is_empty());
        h.heartbeat();assert!(h.requests.is_empty());assert_eq!(h.sessions["one"].state,"本轮已结束");
        h.invalidate_sessions();assert!(h.sessions.values().all(|s|!s.running && s.state=="等待会话状态"));
    }
    #[test] fn ambiguous_permission_and_interrupt_are_not_approved_or_completed(){
        let mut h=Hub::default();h.heartbeat();h.accept(&event("UserPromptSubmit","one"));h.drain();
        let a=event("PermissionRequest","one");let b=event("PermissionRequest","one");h.accept(&a);h.select(&a.id).unwrap();h.accept(&b);assert!(h.decide(true).is_err());assert!(h.select(&b.id).is_err());
        h.drain();h.interrupt();h.accept(&event("Stop","one"));assert!(h.drain().is_empty());assert!(h.requests.is_empty());
    }
    #[test] fn settings_preserve_provider_and_replace_only_owned(){
        let v=json!({"model":"preserve","env":{"TOKEN":"preserve","BASE":"preserve"},"permissions":{"allow":["Read"]},"hooks":{"Stop":[{"hooks":[{"type":"command","command":"old ai-micro-claude-code-hook"},{"type":"command","command":"third-party"}]}]}});
        let next=prepare_settings(v.clone(),"new ai-micro-companion-claude-hook").unwrap();
        for k in ["model","env","permissions"]{assert_eq!(v[k],next[k]);}
        assert_eq!(next["hooks"]["Stop"][0]["hooks"][0]["command"],"third-party");
        assert_eq!(prepare_settings(next.clone(),"new ai-micro-companion-claude-hook").unwrap(),next);
        assert!(prepare_settings(json!({"disableAllHooks":true}),"new").is_err());
    }
    #[test] fn loopback_approval_peer_close_and_auth(){
        let dir=tempfile::tempdir().unwrap();let server=HookServer::start(dir.path().into()).unwrap();server.hub.lock().unwrap().heartbeat();
        let send=|e:&Event,token:&str|{let mut stream=TcpStream::connect(&server.endpoint).unwrap();stream.set_read_timeout(Some(Duration::from_secs(2))).unwrap();let mut bytes=serde_json::to_vec(&json!({"token":token,"event":e})).unwrap();bytes.push(b'\n');stream.write_all(&bytes).unwrap();stream};
        let a=event("PermissionRequest","one");let mut stream=send(&a,&server.token);
        let deadline=Instant::now()+Duration::from_secs(1);while !server.hub.lock().unwrap().requests.contains_key(&a.id){assert!(Instant::now()<deadline);std::thread::sleep(Duration::from_millis(10));}
        {let mut h=server.hub.lock().unwrap();h.select(&a.id).unwrap();h.decide(true).unwrap();}
        let mut output=String::new();stream.read_to_string(&mut output).unwrap();let v:Value=serde_json::from_str(&output).unwrap();assert_eq!(v["hookSpecificOutput"]["decision"]["behavior"],"allow");
        let b=event("PermissionRequest","two");let peer=send(&b,&server.token);std::thread::sleep(Duration::from_millis(80));drop(peer);std::thread::sleep(Duration::from_millis(100));assert!(!server.hub.lock().unwrap().requests.contains_key(&b.id));
        let mut bad=send(&event("UserPromptSubmit","bad"),"wrong");let mut ignored=String::new();let _=bad.read_to_string(&mut ignored);assert!(!server.hub.lock().unwrap().sessions.contains_key("bad"));
    }
}
