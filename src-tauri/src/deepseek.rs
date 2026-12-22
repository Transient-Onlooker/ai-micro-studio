//! Agent 本地插件桥（DeepSeek Harness、Cursor）。仅接收会话元数据，命令绑定页面实例、会话及请求身份。
use crate::claude_sessions::{Binding, Session, Slot, Snapshot};
use crate::layer_awareness::{Candidate, StableSlots, slot_file};
use serde::{Deserialize, Serialize};
use tauri::Manager;
use std::{collections::{BTreeSet,VecDeque}, fs, io::{Read, Write}, net::{TcpListener, TcpStream}, path::{Path, PathBuf}, sync::{Arc, Mutex, atomic::{AtomicBool, Ordering}}, time::{Duration, Instant}};

pub const PORT: u16 = 27941;
pub fn supported(agent:&str)->bool {["deepseek","cursor"].contains(&agent)}
pub fn port(agent:&str)->u16 {match agent {"cursor"=>27942,_=>PORT}}
pub fn label(agent:&str)->&str {match agent {"cursor"=>"Cursor",_=>"DeepSeek Harness"}}
#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all="camelCase", deny_unknown_fields)]
struct Preferences { enabled: bool, slots: [Binding;6] }
impl Default for Preferences { fn default()->Self {Self{enabled:true,slots:Default::default()}} }
#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all="camelCase", deny_unknown_fields)]
pub struct Row { pub id:String, pub title:String, pub project:String, pub code:u8, pub updated:u64, #[serde(default)] pub request:Option<String> }
#[derive(Deserialize)]
#[serde(rename_all="camelCase", deny_unknown_fields)]
pub struct Update { instance:String, sequence:u64, selected:Option<String>, focused:bool, sessions:Vec<Row>, #[serde(default)] ack:Option<Ack>, #[serde(default)] question:Option<Question> }
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Ack { id:String, ok:bool }
#[derive(Clone, Debug, PartialEq, Deserialize)]
#[serde(deny_unknown_fields)]
struct Question { session:String, key:String, index:Option<usize> }
#[derive(Clone, Serialize)]
#[serde(rename_all="camelCase")]
pub struct Command { pub(crate) expires_at:u64, pub(crate) id:String, instance:String, pub(crate) action:String, pub(crate) session:String, request:Option<String>, question_index:Option<usize>, steps:i32 }
struct Pending { command:Command, created:Instant }
pub struct Hub {
    stable:Option<StableSlots>,completed_at:u64,
    agent:String, prefs:Preferences, path:PathBuf, load_error:bool, revision:u64,
    rows:Vec<Row>, selected:Option<String>, focused:bool, instance:String, sequence:u64,
    last:Option<Instant>, pending:Option<Pending>, pub notice:Option<String>, cues:Vec<u8>,
    pub active:bool, native_owner:Option<String>, question:Option<Question>, navigation_queue:VecDeque<Pending>,
}
fn valid_id(id:&str)->bool {!id.is_empty() && id.len()<=256 && !id.chars().any(char::is_control)}
pub fn question_binding(slot:&str,b:&crate::config::Binding)->Option<(&'static str,i32)>{
    if !b.extra_keys.is_empty() || !b.modifiers.is_empty(){return None;}
    match (slot,b.action.as_str(),b.key.as_str()) {
        ("deepseek:ENC:cw","scroll-down","")=>Some(("question-move",1)),
        ("deepseek:ENC:ccw","scroll-up","")=>Some(("question-move",-1)),
        ("deepseek:ENC:press","volume-mute","")=>Some(("question-toggle",0)),
        ("deepseek:K13:press","shortcut","Enter")=>Some(("question-confirm",0)),
        _=>None,
    }
}
pub fn scroll_binding(slot:&str,b:&crate::config::Binding)->Option<i32>{
    if !b.extra_keys.is_empty() || !b.modifiers.is_empty() || !b.key.is_empty(){return None;}
    match (slot,b.action.as_str()) {
        ("deepseek:JOY:up","scroll-up")=>Some(-1),
        ("deepseek:JOY:down","scroll-down")=>Some(1),
        _=>None,
    }
}
impl Hub {
    #[cfg(test)]
    fn open(dir:&Path)->Self {Self::for_agent(dir,"deepseek")}
    fn for_agent(dir:&Path,agent:&str)->Self {Self::load(dir,agent,false)}
    fn load(dir:&Path,agent:&str,layered:bool)->Self {
        let (path,stable)=slot_file(dir,agent,layered && agent=="deepseek");
        let (prefs,error)=match fs::read(&path) {
            Ok(b)=>match serde_json::from_slice::<Preferences>(&b) {Ok(p)=> (p,None),Err(_)=>(Preferences::default(),Some("Agent 会话绑定无法读取，原文件未覆盖".into()))},
            Err(e) if e.kind()==std::io::ErrorKind::NotFound=>(Preferences::default(),None),
            Err(_)=>(Preferences::default(),Some("Agent 会话绑定无法读取，原文件未覆盖".into())),
        };
        Self{stable:stable.then(StableSlots::default),completed_at:0,agent:agent.into(),prefs,path,load_error:error.is_some(),revision:0,rows:vec![],selected:None,focused:false,instance:String::new(),sequence:0,last:None,pending:None,notice:error,cues:vec![],active:false,native_owner:None,question:None,navigation_queue:VecDeque::new()}
    }
    pub(crate) fn completed_at(&self)->u64 {if self.live() {self.completed_at} else {0}}
    pub fn live(&self)->bool {self.last.is_some_and(|t|t.elapsed()<Duration::from_secs(3))}
    pub fn enabled(&self)->bool {self.prefs.enabled}
    pub fn bound(&self,index:usize)->Option<String> {self.prefs.slots.get(index).and_then(|b|b.id.clone())}
    pub fn bound_existing(&self,index:usize)->Option<String> {
        if !self.live() || !self.prefs.enabled {return None;}
        self.bound(index).filter(|id|self.rows.iter().any(|row|&row.id==id))
    }
    fn open_bound(&mut self,index:usize,id:&str)->Result<(),String> {
        // 自动重排可能发生在窗口激活期间；在同一把锁内核对身份并入队。
        if self.bound_existing(index).as_deref()!=Some(id) {return Err("会话位置已变化，请重新按键".into());}
        self.command("open",Some(id))
    }
    fn persist(&mut self,next:Preferences)->Result<(),String> {
        if self.load_error {return Err("原会话绑定损坏，未覆盖配置".into());}
        crate::workbuddy::write_json(&self.path,&next)?; self.prefs=next; self.revision+=1;Ok(())
    }
    pub fn configure(&mut self,revision:u64,slot:Option<usize>,id:Option<String>,pinned:bool,enabled:Option<bool>)->Result<Snapshot,String> {
        if revision!=self.revision {return Err("会话绑定已变化，请重新读取".into());}
        let mut next=self.prefs.clone();
        if let Some(enabled)=enabled {next.enabled=enabled;}
        if let Some(i)=slot {
            if i>=6 || id.as_ref().is_some_and(|id|!self.rows.iter().any(|r|&r.id==id)) {return Err("会话已不可用".into());}
            if id.is_some() && next.slots.iter().enumerate().any(|(j,b)|j!=i && b.id==id) {return Err("该会话已绑定其他按键".into());}
            next.slots[i]=Binding{pinned:pinned && id.is_some(),id};
        }
        self.persist(next)?;self.pending=None;self.navigation_queue.clear();Ok(self.snapshot())
    }
    pub(crate) fn claim_native(&mut self,owner:&str)->Result<(),String>{
        if self.agent!="cursor" || self.native_owner.is_some(){return Err("独立 Agents 接入已占用".into());}
        self.disconnect("正在连接独立 Agents 窗口");self.native_owner=Some(owner.into());Ok(())
    }
    pub(crate) fn release_native(&mut self,owner:&str){
        if self.native_owner.as_deref()==Some(owner){self.disconnect("独立 Agents 接入已结束；可重启启动器或使用 IDE 插件");self.native_owner=None;}
    }
    pub fn update(&mut self,u:Update)->Result<Option<Command>,String> {
        if self.native_owner.as_ref().is_some_and(|owner|owner!=&u.instance){return Err("独立 Agents 启动器正在接入，IDE 插件暂不接管".into());}
        if !valid_id(&u.instance) || u.sessions.len()>512 || u.sessions.iter().any(|r|!valid_id(&r.id) || r.title.len()>2048 || r.project.len()>2048 || ![1,2,3,4,5,6].contains(&r.code) || r.request.as_ref().is_some_and(|s|!valid_id(s))) {return Err("会话快照无效".into());}
        let ids:BTreeSet<_>=u.sessions.iter().map(|r|&r.id).collect();
        if ids.len()!=u.sessions.len() || u.selected.as_ref().is_some_and(|s|!ids.contains(s)) {return Err("会话身份不一致".into());}
        if u.question.as_ref().is_some_and(|q|self.agent!="deepseek" || !u.focused || u.selected.as_ref()!=Some(&q.session) || !valid_id(&q.key) || q.index.is_some_and(|i|i>=64)) {return Err("问题身份无效".into());}
        let same=self.instance==u.instance;
        if same && u.sequence<=self.sequence {return Err("过期快照".into());}
        if !same && self.live() {return Err("已有另一个 Agent 窗口接入，请关闭多余页面".into());}
        if !same || !self.live() {self.pending=None;self.navigation_queue.clear();self.cues.clear();if !self.load_error {self.notice=None;}}
        if same && self.live() {
            let now=crate::workbuddy::now_ms();
            if let Some(stable)=self.stable.as_mut().filter(|_|self.prefs.enabled && u.focused && u.selected!=self.selected) {
                if let Some(id)=u.selected.as_deref() {stable.visit(id,now);}
            }
            for r in &u.sessions { if let Some(old)=self.rows.iter().find(|o|o.id==r.id) {
                if matches!(old.code,2|3|6) && r.code==4 && r.updated>=old.updated && r.updated<=now {
                    self.completed_at=self.completed_at.max(r.updated);
                }
                if self.active && old.code!=r.code {match r.code {4=>self.cues.push(1),3|6=>self.cues.push(2),5=>self.cues.push(3),_=>{}}}
            }}
        }
        self.cues.truncate(32);
        if let Some(ack)=u.ack {if self.pending.as_ref().is_some_and(|p|p.command.id==ack.id && p.command.instance==u.instance) {self.notice=Some(if ack.ok {"Agent 已执行按键操作"} else {"Agent 未执行操作：会话、前台或请求已变化"}.into());self.pending=None;if !ack.ok {self.navigation_queue.clear();}}}
        if self.question!=u.question || self.selected!=u.selected || !u.focused {
            self.navigation_queue.clear();
            if self.pending.as_ref().is_some_and(|p|p.command.action.starts_with("question-") || p.command.action=="conversation-scroll"){self.pending=None;}
        }
        self.question=u.question;
        self.instance=u.instance;self.sequence=u.sequence;self.rows=u.sessions;self.selected=u.selected;self.focused=u.focused;self.last=Some(Instant::now());
        let mut next=self.prefs.clone();
        if let Some(stable)=self.stable.as_mut().filter(|_|next.enabled) {
            let rows=self.rows.iter().map(|r|Candidate {
                id:&r.id,updated:r.updated,protected:matches!(r.code,2|3|6),
            });
            let opening=self.pending.as_ref().filter(|p|p.command.action=="open").map(|p|p.command.session.as_str());
            stable.assign(&mut next.slots,rows,|_|false,opening);
        } else if self.agent=="deepseek" {
            if next.enabled {
                // Harness 的真实更新时间决定顺序；查看焦点只影响灯态，不置顶旧会话。
                let pinned:BTreeSet<_>=next.slots.iter().filter(|b|b.pinned).filter_map(|b|b.id.as_deref()).collect();
                let mut candidates:Vec<_>=self.rows.iter().filter(|r|!pinned.contains(r.id.as_str())).collect();
                candidates.sort_by(|a,b|b.updated.cmp(&a.updated).then_with(||a.id.cmp(&b.id)));
                let mut candidates=candidates.into_iter();
                for slot in &mut next.slots {
                    if !slot.pinned {slot.id=candidates.next().map(|r|r.id.clone());}
                }
            }
        } else {
            // 其他桥接 Agent 继续保持原有槽位分配规则。
            let mut candidates=self.rows.clone();candidates.sort_by_key(|r|std::cmp::Reverse((self.selected.as_ref()==Some(&r.id),r.updated)));
            for i in 0..6 {
                if next.slots[i].pinned || next.slots[i].id.as_ref().is_some_and(|id|self.rows.iter().any(|r|&r.id==id)) {continue;}
                next.slots[i].id=candidates.iter().find(|r|!next.slots.iter().any(|b|b.id.as_ref()==Some(&r.id))).map(|r|r.id.clone());
            }
        }
        if next.slots!=self.prefs.slots {if let Err(e)=self.persist(next) {self.notice=Some(e);}}
        if self.pending.as_ref().is_some_and(|p|p.created.elapsed()>Duration::from_secs(2)) {self.pending=None;self.navigation_queue.clear();self.notice=Some("Agent 操作超时，未重放".into());}
        if self.pending.is_none() && self.active {
            while let Some(p)=self.navigation_queue.pop_front() {
                if p.created.elapsed()<Duration::from_secs(2) && p.command.expires_at>crate::workbuddy::now_ms() {self.pending=Some(p);break;}
            }
        }
        Ok(self.pending.as_ref().filter(|_|self.active).map(|p|p.command.clone()))
    }
    pub fn command(&mut self,action:&str,session:Option<&str>)->Result<(),String> {
        if self.native_owner.is_some() && action!="open" {return Err("此会话桥仅支持指定会话切换".into());}
        if !self.active || !self.live() || !self.prefs.enabled {return Err("请启用该 Agent 并等待本地桥连接".into());}
        if action=="open" {
            self.navigation_queue.clear();
            if self.pending.as_ref().is_some_and(|p|p.command.action.starts_with("question-") || p.command.action=="conversation-scroll"){self.pending=None;}
        }
        if self.pending.as_ref().is_some_and(|p|p.created.elapsed()<Duration::from_secs(2)) {return Err("上一次操作尚未确认".into());}
        let id=if action=="open" {session.ok_or("未绑定会话")?} else {
            if !self.focused {return Err("Agent 对话不在前台".into());}
            self.selected.as_deref().ok_or("当前对话不明确")?
        };
        let row=self.rows.iter().find(|r|r.id==id).ok_or("会话已不可用")?;
        if !["open","cancel","approve","deny"].contains(&action) {return Err("不支持的操作".into());}
        if ["approve","deny"].contains(&action) && (row.code!=3 || row.request.is_none()) {return Err("当前对话没有待批准请求".into());}
        self.pending=Some(Pending{created:Instant::now(),command:Command{expires_at:crate::workbuddy::now_ms()+2000,id:uuid::Uuid::new_v4().to_string(),instance:self.instance.clone(),action:action.into(),session:id.into(),request:row.request.clone(),question_index:None,steps:0}});Ok(())
    }
    pub(crate) fn disconnect(&mut self,reason:&str) {
        self.last=None;self.selected=None;self.focused=false;self.pending=None;self.cues.clear();
        self.question=None;self.navigation_queue.clear();
        self.notice=Some(reason.into());
    }
    pub fn set_active(&mut self,active:bool) {if self.active!=active {self.pending=None;self.navigation_queue.clear();self.cues.clear();}self.active=active;}
    pub fn question_mode(&self)->bool {
        self.agent=="deepseek" && self.active && self.live() && self.prefs.enabled && self.focused &&
            self.question.as_ref().is_some_and(|q|self.selected.as_ref()==Some(&q.session))
    }
    pub fn question_command(&mut self,action:&str,steps:i32)->Result<(),String>{
        if !self.question_mode(){return Err("问题面板已离开前台".into());}
        let q=self.question.as_ref().unwrap();
        if q.index.is_none(){return Err("请展开问题面板并完成输入法选字后重试".into());}
        if !["question-move","question-toggle","question-confirm"].contains(&action) ||
            (action=="question-move" && (steps==0 || steps.abs()>32)) {return Err("问题操作无效".into());}
        if self.pending.as_ref().is_some_and(|p|!(p.command.action.starts_with("question-") || p.command.action=="conversation-scroll")){return Err("正在切换会话，请稍后重试".into());}
        let command=Command{expires_at:crate::workbuddy::now_ms()+2000,id:uuid::Uuid::new_v4().to_string(),instance:self.instance.clone(),action:action.into(),session:q.session.clone(),request:Some(q.key.clone()),question_index:q.index,steps};
        self.enqueue_navigation(command)
    }
    pub fn scroll_command(&mut self,steps:i32)->Result<(),String>{
        if self.agent!="deepseek" || !self.active || !self.live() || !self.prefs.enabled || !self.focused {return Err("请启用 DeepSeek 并保持对话在前台".into());}
        if steps==0 || !(-32..=32).contains(&steps) {return Err("滚动步数无效".into());}
        let session=self.selected.as_ref().filter(|id|self.rows.iter().any(|r|&r.id==*id)).ok_or("当前会话不可用")?.clone();
        if self.pending.as_ref().is_some_and(|p|p.command.action=="open"){return Err("正在切换会话，请稍后重试".into());}
        self.enqueue_navigation(Command{expires_at:crate::workbuddy::now_ms()+1000,id:uuid::Uuid::new_v4().to_string(),instance:self.instance.clone(),action:"conversation-scroll".into(),session,request:None,question_index:None,steps})
    }
    fn enqueue_navigation(&mut self,command:Command)->Result<(),String>{
        // 仅合并尚未发送、同方向同上下文的输入；在途指令的 ID 和内容不可变。
        if command.action=="question-move" || command.action=="conversation-scroll" {
            if let Some(last)=self.navigation_queue.back_mut().filter(|p|p.command.action==command.action && p.command.session==command.session && p.command.request==command.request && p.command.question_index==command.question_index && p.command.steps.signum()==command.steps.signum() && p.command.steps.abs()+command.steps.abs()<=32){
                last.command.steps+=command.steps;return Ok(());
            }
        }
        if self.navigation_queue.len()>=32 {return Err("操作过快，请稍后重试".into());}
        let p=Pending{created:Instant::now(),command};
        if self.pending.is_none(){self.pending=Some(p);}else{self.navigation_queue.push_back(p);}
        Ok(())
    }
    pub fn drain(&mut self)->Vec<u8> {if !self.live() {self.cues.clear();}std::mem::take(&mut self.cues)}
    pub fn frame(&self)->(String,usize) {
        let live=self.live();let codes=self.prefs.slots.iter().map(|b|if live {self.rows.iter().find(|r|Some(&r.id)==b.id.as_ref()).map_or(0,|r|r.code)}else{0}).map(|c|char::from(b'0'+c)).collect();
        let selected=if live && self.focused {self.prefs.slots.iter().position(|b|b.id.is_some() && b.id==self.selected).map_or(0,|i|i+1)}else{0};(codes,selected)
    }
    pub fn snapshot(&self)->Snapshot {
        let live=self.live();let sessions:Vec<_>=self.rows.iter().map(|r|Session{id:r.id.clone(),title:r.title.clone(),project:r.project.clone(),state:if !live {"连接已断开"}else{match r.code{2=>"运行中",3=>"等待批准",4=>"本轮结束 · 未查看",5=>"出错",6=>"等待输入",_=>"空闲"}}.into(),code:if live{r.code}else{0},updated:r.updated,focused_at:0,archived:false,mapped:self.prefs.slots.iter().any(|b|b.id.as_ref()==Some(&r.id))}).collect();
        let slots=self.prefs.slots.iter().enumerate().map(|(index,b)|Slot{index,id:b.id.clone(),pinned:b.pinned,session:sessions.iter().find(|s|Some(&s.id)==b.id.as_ref()).cloned()}).collect();
        Snapshot{stable_slots:self.stable.is_some(),enabled:self.prefs.enabled,revision:self.revision,source:None,source_manual:false,sources:vec![],slots,waiting:sessions.iter().filter(|s|!s.mapped).count(),sessions,selected:if live{self.selected.clone()}else{None},opening:self.pending.as_ref().filter(|p|p.command.action=="open").map(|p|p.command.session.clone()),notice:self.notice.clone(),error:(!live).then(||format!("等待 {} 本地桥连接，请查看接入说明",label(&self.agent))),running:live}
    }
}
pub struct Service {pub hub:Arc<Mutex<Hub>>,pub(crate) stop:Arc<AtomicBool>,pub error:Option<String>}
pub fn open_slot(app:&tauri::AppHandle,index:usize,id:&str)->Result<(),String>{open_agent_slot(app,"deepseek",index,id)}
pub fn open_agent_slot(app:&tauri::AppHandle,agent:&str,index:usize,id:&str)->Result<(),String>{
    let state=app.state::<crate::State>();let service=state.bridge(agent)?;
    let check=||->Result<(),String>{
        if app.state::<crate::layers::Service>().current().as_deref()!=Some(agent){return Err("请先切换到目标 Agent 层".into());}
        let h=service.hub.lock().map_err(|_|"会话接入不可用")?;
        if !h.live() {return Err("会话桥未连接，请先完成 Agent 接入".into());}
        if !h.enabled() || h.bound_existing(index).as_deref()!=Some(id){return Err("该位置没有可用会话；新建请使用 K12".into());}Ok(())
    };
    check()?;crate::platform::activate_agent(agent)?;
    for _ in 0..20 {if crate::platform::foreground().is_some_and(|p|crate::platform::matches(agent,&p)){break;}std::thread::sleep(Duration::from_millis(25));}
    if !crate::platform::foreground().is_some_and(|p|crate::platform::matches(agent,&p)){return Err("目标 Agent 未切到前台".into());}
    check()?;
    let result=service.hub.lock().map_err(|_|"会话接入不可用")?.open_bound(index,id);result
}
impl Drop for Service {fn drop(&mut self){self.stop.store(true,Ordering::Relaxed);}}
impl Service {
    pub fn open(dir:&Path)->Self {Self::for_agent(dir,"deepseek")}
    pub fn offline_preview(dir:&Path,agent:&str)->Self {
        // 未纳入第一批分层适配的接入不占用正式版的回环端口。
        Self{hub:Arc::new(Mutex::new(Hub::load(dir,agent,true))),stop:Arc::new(AtomicBool::new(false)),error:Some("分层测试版暂未接入".into())}
    }
    pub fn for_agent(dir:&Path,agent:&str)->Self {Self::load(dir,agent,false)}
    pub fn layered(dir:&Path,agent:&str)->Self {Self::load(dir,agent,true)}
    fn load(dir:&Path,agent:&str,layered:bool)->Self {
        if !crate::config::ENABLED_AGENTS.contains(&agent) {
            // 暂停开放时不监听桥端口，也不改写已有会话槽或接入凭据。
            return Self{hub:Arc::new(Mutex::new(Hub::for_agent(dir,agent))),stop:Arc::new(AtomicBool::new(false)),error:Some("该 Agent 暂未开放".into())};
        }
        assert!(supported(agent));let port=port(agent);
        let hub=Arc::new(Mutex::new(Hub::load(dir,agent,layered)));let stop=Arc::new(AtomicBool::new(false));
        let start=||->Result<(TcpListener,String),String>{
            fs::create_dir_all(dir).map_err(|e|e.to_string())?;
            let token_path=dir.join(format!("{agent}-bridge-token"));
            let token=match fs::read_to_string(&token_path){Ok(t) if uuid::Uuid::parse_str(t.trim()).is_ok()=>t.trim().to_string(),Ok(_)=>return Err("Agent 接入凭据无效，原文件未覆盖".into()),Err(e) if e.kind()==std::io::ErrorKind::NotFound=>{let t=uuid::Uuid::new_v4().to_string();fs::write(token_path,&t).map_err(|e|e.to_string())?;t},Err(e)=>return Err(e.to_string())};
            let listener=TcpListener::bind(("127.0.0.1",port)).map_err(|_|format!("{} 接入端口 {port} 已占用",label(agent)))?;listener.set_nonblocking(true).map_err(|e|e.to_string())?;Ok((listener,token))
        };
        let error=match start(){Ok((listener,token))=>{let hub=hub.clone();let stop=stop.clone();std::thread::spawn(move||while !stop.load(Ordering::Relaxed){match listener.accept(){Ok((stream,_))=>{let _=serve(stream,&token,&hub);},Err(_)=>std::thread::sleep(Duration::from_millis(20))}});None},Err(e)=>Some(e)};
        Self{hub,stop,error}
    }
}
fn serve(mut stream:TcpStream,token:&str,hub:&Arc<Mutex<Hub>>)->Result<(),String>{
    // Windows 接收端可能继承监听器的非阻塞属性，首帧延迟时会提前返回 10035。
    stream.set_nonblocking(false).map_err(|e|e.to_string())?;
    stream.set_read_timeout(Some(Duration::from_millis(700))).map_err(|e|e.to_string())?;
    stream.set_write_timeout(Some(Duration::from_millis(700))).map_err(|e|e.to_string())?;
    let mut bytes=Vec::new();let header_end=loop{let mut b=[0u8;2048];let n=stream.read(&mut b).map_err(|e|e.to_string())?;if n==0{return Err("请求未完成".into());}bytes.extend_from_slice(&b[..n]);if let Some(i)=bytes.windows(4).position(|w|w==b"\r\n\r\n"){break i+4;}if bytes.len()>8192{return Err("请求头过长".into());}};
    let header=std::str::from_utf8(&bytes[..header_end]).map_err(|_|"请求头无效")?;
    let field=|name:&str|header.lines().skip(1).filter_map(|l|l.split_once(':')).find(|(k,_)|k.eq_ignore_ascii_case(name)).map(|(_,v)|v.trim());
    let origin=field("origin").unwrap_or("");
    let cors=if origin=="dsh-app://app" || origin=="http://127.0.0.1:3080" || origin=="http://localhost:3080" {format!("Access-Control-Allow-Origin: {origin}\r\nVary: Origin\r\n")}else{String::new()};
    let length=field("content-length").and_then(|v|v.parse::<usize>().ok()).unwrap_or(0);
    let request=header.lines().next().unwrap_or("").to_string();let auth=field("authorization")==Some(format!("Bearer {token}").as_str());
    let transfer_encoded=field("transfer-encoding").is_some();
    // 有界读取已声明的正文再回包，避免 Windows 在拒绝凭据时因未读数据而复位 TCP。
    // 这里只收取字节；凭据通过前不会解析或执行会话快照。
    if length<=1024*1024 && !transfer_encoded {
        let deadline=Instant::now()+Duration::from_millis(700);
        while bytes.len()<header_end+length {
            let remaining=deadline.checked_duration_since(Instant::now()).ok_or("正文读取超时")?;
            stream.set_read_timeout(Some(remaining)).map_err(|e|e.to_string())?;
            let mut b=[0u8;8192];let limit=b.len().min(header_end+length-bytes.len());
            let n=stream.read(&mut b[..limit]).map_err(|e|e.to_string())?;
            if n==0{return Err("正文未完成".into());}bytes.extend_from_slice(&b[..n]);
        }
    }
    let (status,body)=if request=="OPTIONS /snapshot HTTP/1.1" && !cors.is_empty(){(204,String::new())}
    else if !auth {(401,"{}".into())}
    else if request=="GET /catalog HTTP/1.1" {
        let agent=hub.lock().map_err(|_|"桥不可用")?.agent.clone();
        match crate::agent_catalog::read(&agent) {Ok(rows)=>(200,serde_json::json!({"sessions":rows}).to_string()),Err(_)=>(503,"{}".into())}
    }
    else if request!="POST /snapshot HTTP/1.1" || length>1024*1024 || transfer_encoded{(400,"{}".into())}
    else {
        let updated = serde_json::from_slice::<Update>(&bytes[header_end..header_end+length])
            .map_err(|e| e.to_string())
            .and_then(|u| {
                let mut h = hub.lock().map_err(|_| "接入服务不可用".to_string())?;
                let background = h.agent == "deepseek" && !u.focused;
                h.update(u).map(|command| (command, background))
            });
        match updated {
            Ok((command, background)) => {
                let paced = background && command.is_none();
                if paced {
                    // 等待期间不持有 Hub 锁，设备仍可随时读取灯态或提交操作。
                    std::thread::sleep(Duration::from_millis(350));
                }
                (200, serde_json::json!({"command":command,"backgroundPoll":paced}).to_string())
            }
            Err(_) => (409, "{}".into()),
        }};
    write!(stream,"HTTP/1.1 {status} OK\r\n{cors}Access-Control-Allow-Headers: authorization, content-type\r\nAccess-Control-Allow-Methods: POST, OPTIONS\r\nContent-Type: application/json\r\nCache-Control: no-store\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",body.len(),body).map_err(|e|e.to_string())
}

#[cfg(test)] mod tests {
    use super::*;
    #[test] fn scrolling_keeps_inflight_immutable_and_clears_on_session_change(){
        let dir=tempfile::tempdir().unwrap();let mut h=Hub::open(dir.path());h.set_active(true);h.update(update("p",1,1)).unwrap();
        h.scroll_command(-1).unwrap();let first=h.pending.as_ref().unwrap().command.clone();
        h.scroll_command(-1).unwrap();h.scroll_command(-1).unwrap();h.scroll_command(1).unwrap();
        assert_eq!(h.pending.as_ref().unwrap().command.steps,-1);assert_eq!(h.navigation_queue.len(),2);
        let mut u=update("p",2,1);u.ack=Some(Ack{id:first.id,ok:true});
        let next=h.update(u).unwrap().unwrap();assert_eq!(next.steps,-2);assert_eq!(next.action,"conversation-scroll");
        let mut u=update("p",3,1);u.selected=None;h.update(u).unwrap();
        assert!(h.pending.is_none());assert!(h.navigation_queue.is_empty());assert!(h.scroll_command(1).is_err());
    }
    #[test] fn scroll_bindings_and_context_are_restricted_and_questions_still_work(){
        let defaults=crate::config::default_bindings("windows");
        assert_eq!(scroll_binding("deepseek:JOY:up",&defaults["deepseek:JOY:up"]),Some(-1));
        assert_eq!(scroll_binding("deepseek:JOY:down",&defaults["deepseek:JOY:down"]),Some(1));
        assert!(scroll_binding("deepseek:ENC:cw",&defaults["deepseek:ENC:cw"]).is_none());
        let mut b=defaults["deepseek:JOY:up"].clone();b.action="shortcut".into();assert!(scroll_binding("deepseek:JOY:up",&b).is_none());
        let dir=tempfile::tempdir().unwrap();let mut h=Hub::open(dir.path());h.set_active(true);h.update(question_update(1,0)).unwrap();
        assert!(h.scroll_command(i32::MIN).is_err());h.scroll_command(1).unwrap();h.question_command("question-move",1).unwrap();
        assert_eq!(h.navigation_queue.len(),1);h.command("open",Some("s1")).unwrap();assert!(h.navigation_queue.is_empty());
        h.disconnect("断线");assert!(h.scroll_command(1).is_err());
    }
    #[test] fn empty_deleted_and_disconnected_slots_cannot_open() {
        let dir=tempfile::tempdir().unwrap();let mut h=Hub::open(dir.path());h.set_active(true);
        assert!(h.bound_existing(0).is_none());
        h.update(update("page",1,1)).unwrap();
        assert_eq!(h.bound_existing(0).as_deref(),Some("s1"));
        assert!(h.bound_existing(5).is_none());assert!(h.bound_existing(6).is_none());
        h.configure(h.revision,Some(0),Some("s1".into()),true,None).unwrap();
        let mut empty=update("page",2,1);empty.sessions.clear();empty.selected=None;h.update(empty).unwrap();
        // 固定槽位保留用户配置，但目标已不在实时列表时不得唤起或切换。
        assert_eq!(h.bound(0).as_deref(),Some("s1"));assert!(h.bound_existing(0).is_none());
        assert_eq!(h.frame().0,"000000");assert!(h.command("open",Some("s1")).is_err());assert!(h.pending.is_none());
        h.update(update("page",3,1)).unwrap();assert!(h.bound_existing(0).is_some());
        h.prefs.enabled=false;assert!(h.bound_existing(0).is_none());h.prefs.enabled=true;
        h.last=Some(Instant::now()-Duration::from_secs(4));assert!(h.bound_existing(0).is_none());
        h.disconnect("断线");assert!(h.bound_existing(0).is_none());
    }
    fn question_update(seq:u64,index:usize)->Update{
        let mut u=update("page",seq,6);u.question=Some(Question{session:"s1".into(),key:"question-1".into(),index:Some(index)});u
    }
    #[test]fn navigation_queue_preserves_movement_and_confirmation_order(){
        let dir=tempfile::tempdir().unwrap();let mut h=Hub::open(dir.path());h.set_active(true);h.update(question_update(1,0)).unwrap();
        h.question_command("question-move",1).unwrap();let first=h.pending.as_ref().unwrap().command.clone();
        for _ in 0..5 {h.question_command("question-move",1).unwrap();}
        h.question_command("question-toggle",0).unwrap();h.question_command("question-confirm",0).unwrap();
        assert_eq!(h.pending.as_ref().unwrap().command.steps,1);assert_eq!(h.navigation_queue.len(),3);
        let mut u=question_update(2,0);u.ack=Some(Ack{id:first.id,ok:true});
        let next=h.update(u).unwrap().unwrap();assert_eq!(next.action,"question-move");assert_eq!(next.steps,5);
        let mut u=question_update(3,0);u.ack=Some(Ack{id:next.id,ok:true});
        let next=h.update(u).unwrap().unwrap();assert_eq!(next.action,"question-toggle");
        let mut u=question_update(4,0);u.ack=Some(Ack{id:next.id,ok:true});
        assert_eq!(h.update(u).unwrap().unwrap().action,"question-confirm");
    }
    #[test]fn question_changes_failure_and_background_clear_queued_input(){
        for case in ["next-question","new-request","background","failure","timeout","switch-agent","open-session"] {
            let dir=tempfile::tempdir().unwrap();let mut h=Hub::open(dir.path());h.set_active(true);h.update(question_update(1,0)).unwrap();
            h.question_command("question-move",1).unwrap();h.question_command("question-confirm",0).unwrap();
            let mut u=question_update(2,0);
            match case {
                "next-question"=>u.question.as_mut().unwrap().index=Some(1),
                "new-request"=>u.question.as_mut().unwrap().key="another".into(),
                "background"=>{u.focused=false;u.question=None;},
                "failure"=>u.ack=Some(Ack{id:h.pending.as_ref().unwrap().command.id.clone(),ok:false}),
                "timeout"=>h.pending.as_mut().unwrap().created=Instant::now()-Duration::from_secs(3),
                "switch-agent"=>h.set_active(false),
                "open-session"=>h.command("open",Some("s1")).unwrap(),
                _=>unreachable!(),
            }
            h.update(u).unwrap();assert!(h.navigation_queue.is_empty(),"{case}");
            assert!(!h.pending.as_ref().is_some_and(|p|p.command.action.starts_with("question-") || p.command.action=="conversation-scroll"),"{case}");
        }
    }
    #[test]fn unavailable_question_and_unrelated_bindings_do_not_execute(){
        let dir=tempfile::tempdir().unwrap();let mut h=Hub::open(dir.path());h.set_active(true);
        assert!(h.question_command("question-confirm",0).is_err());
        let mut u=question_update(1,0);u.question.as_mut().unwrap().index=None;h.update(u).unwrap();
        assert!(h.question_mode());assert!(h.question_command("question-confirm",0).is_err());
        let defaults=crate::config::default_bindings("windows");
        for slot in ["deepseek:ENC:cw","deepseek:ENC:ccw","deepseek:ENC:press","deepseek:K13:press"] {assert!(question_binding(slot,&defaults[slot]).is_some());}
        assert!(question_binding("deepseek:K09:press",&defaults["deepseek:K09:press"]).is_none());
        let mut custom=defaults["deepseek:K13:press"].clone();custom.modifiers.push("Ctrl".into());
        assert!(question_binding("deepseek:K13:press",&custom).is_none());
        let mut wrong=question_update(2,0);wrong.question.as_mut().unwrap().session="another-session".into();assert!(h.update(wrong).is_err());
    }
    fn update(instance:&str,seq:u64,code:u8)->Update{Update{instance:instance.into(),sequence:seq,selected:Some("s1".into()),focused:true,sessions:vec![Row{id:"s1".into(),title:"会话一".into(),project:"项目".into(),code,updated:1,request:None}],ack:None,question:None}}
    fn recent_update(seq:u64)->Update {
        let mut u=update("recent",seq,1);
        u.sessions=(1..=8).map(|n|Row{id:format!("s{n}"),title:"同名会话".into(),project:"项目".into(),code:1,updated:n,request:None}).collect();u
    }
    fn slot_ids(h:&Hub)->Vec<Option<String>> {h.prefs.slots.iter().map(|b|b.id.clone()).collect()}
    #[test] fn layered_harness_keeps_positions_and_only_replaces_idle_on_view() {
        let dir=tempfile::tempdir().unwrap();let mut h=Hub::load(dir.path(),"deepseek",true);
        h.update(recent_update(1)).unwrap();
        let before=slot_ids(&h);
        let mut bg=recent_update(2);bg.focused=false;bg.sessions[1].updated=200;bg.sessions[2].code=6;
        h.update(bg).unwrap();assert_eq!(slot_ids(&h),before);
        let mut view=recent_update(3);view.selected=Some("s2".into());view.sessions[2].code=6;
        h.update(view).unwrap();
        let mut expected=before;expected[4]=Some("s2".into());
        assert_eq!(slot_ids(&h),expected);
        let mut working=recent_update(4);working.focused=false;working.sessions[1].code=2;
        h.update(working).unwrap();
        let mut done=recent_update(5);done.focused=false;done.sessions[1].code=4;done.sessions[1].updated=300;
        h.update(done).unwrap();
        assert_eq!(h.completed_at(),300);assert!(h.drain().is_empty());
    }
    #[test] fn deepseek_recent_activity_reorders_all_six_and_moves_lights_by_identity() {
        let dir=tempfile::tempdir().unwrap();let mut h=Hub::open(dir.path());h.set_active(true);
        h.update(recent_update(1)).unwrap();
        assert_eq!(slot_ids(&h),(3..=8).rev().map(|n|Some(format!("s{n}"))).collect::<Vec<_>>());
        // 查看旧会话不参与排序，同一快照也不重复写配置。
        let revision=h.revision;let mut viewed=recent_update(2);viewed.selected=Some("s4".into());
        h.update(viewed).unwrap();assert_eq!(h.revision,revision);assert_eq!(h.frame().1,5);
        let mut changed=recent_update(3);changed.sessions[0].updated=100;changed.sessions[0].code=3;changed.sessions[0].request=Some("approval".into());
        h.update(changed).unwrap();assert_eq!(h.bound(0).as_deref(),Some("s1"));assert_eq!(h.bound(1).as_deref(),Some("s8"));
        assert_eq!(h.frame(),("311111".into(),1));assert_eq!(h.snapshot().waiting,2);
        // 新对话成为最近活动，六键之外最旧的一条自动退出。
        let mut added=recent_update(4);added.sessions.push(Row{id:"new".into(),title:"新对话".into(),project:String::new(),code:2,updated:200,request:None});
        h.update(added).unwrap();assert_eq!(h.bound(0).as_deref(),Some("new"));assert_eq!(h.frame().0,"211111");
    }
    #[test] fn deepseek_recent_order_preserves_pins_without_duplicates_and_unpin_resorts() {
        let dir=tempfile::tempdir().unwrap();let mut h=Hub::open(dir.path());h.update(recent_update(1)).unwrap();
        h.configure(h.revision,Some(2),Some("s6".into()),true,None).unwrap();
        let mut changed=recent_update(2);changed.sessions[5].updated=100;h.update(changed).unwrap();
        assert_eq!(h.bound(0).as_deref(),Some("s8"));assert_eq!(h.bound(2).as_deref(),Some("s6"));
        assert_eq!(slot_ids(&h).into_iter().flatten().collect::<BTreeSet<_>>().len(),6);
        let mut missing=recent_update(3);missing.sessions.retain(|r|r.id!="s6");h.update(missing).unwrap();
        assert_eq!(h.bound(2).as_deref(),Some("s6"));assert!(h.bound_existing(2).is_none());assert_eq!(h.frame().0,"110111");
        h.configure(h.revision,Some(2),None,false,None).unwrap();h.update(recent_update(4)).unwrap();
        assert_eq!(slot_ids(&h),(3..=8).rev().map(|n|Some(format!("s{n}"))).collect::<Vec<_>>());
    }
    #[test] fn deepseek_equal_timestamps_are_stable_across_focus_and_input_order() {
        let dir=tempfile::tempdir().unwrap();let mut h=Hub::open(dir.path());
        let mut u=recent_update(1);for r in &mut u.sessions {r.updated=0;}h.update(u).unwrap();
        let before=slot_ids(&h);let revision=h.revision;
        let mut u=recent_update(2);for r in &mut u.sessions {r.updated=0;}u.sessions.reverse();u.selected=Some("s8".into());h.update(u).unwrap();
        assert_eq!(slot_ids(&h),before);assert_eq!(h.revision,revision);assert_eq!(h.bound(0).as_deref(),Some("s1"));
    }
    #[test] fn deepseek_restart_resorts_legacy_positions_and_disabled_mode_preserves_them() {
        let dir=tempfile::tempdir().unwrap();let mut h=Hub::open(dir.path());h.update(recent_update(1)).unwrap();
        let mut legacy=h.prefs.clone();legacy.slots.reverse();h.persist(legacy).unwrap();
        let mut h=Hub::open(dir.path());assert_eq!(h.bound(0).as_deref(),Some("s3"));h.update(recent_update(1)).unwrap();assert_eq!(h.bound(0).as_deref(),Some("s8"));
        h.configure(h.revision,None,None,false,Some(false)).unwrap();let before=slot_ids(&h);
        let mut u=recent_update(2);u.sessions[0].updated=100;h.update(u).unwrap();assert_eq!(slot_ids(&h),before);
        h.configure(h.revision,None,None,false,Some(true)).unwrap();let mut u=recent_update(3);u.sessions[0].updated=100;h.update(u).unwrap();assert_eq!(h.bound(0).as_deref(),Some("s1"));
        h.disconnect("断线");assert_eq!(h.bound(0).as_deref(),Some("s1"));assert_eq!(h.frame().0,"000000");
    }
    #[test] fn deepseek_reordering_rejects_stale_slot_but_does_not_retarget_inflight_command() {
        let dir=tempfile::tempdir().unwrap();let mut h=Hub::open(dir.path());h.set_active(true);h.update(recent_update(1)).unwrap();
        let old=h.bound(0).unwrap();let mut u=recent_update(2);u.sessions[0].updated=100;h.update(u).unwrap();
        assert!(h.open_bound(0,&old).is_err());assert!(h.pending.is_none());
        h.open_bound(0,"s1").unwrap();let command=h.pending.as_ref().unwrap().command.id.clone();
        h.update(recent_update(3)).unwrap();assert_eq!(h.bound(0).as_deref(),Some("s8"));
        assert_eq!(h.pending.as_ref().unwrap().command.id,command);assert_eq!(h.pending.as_ref().unwrap().command.session,"s1");
    }
    #[test] fn cursor_keeps_existing_slot_positions() {
        let dir=tempfile::tempdir().unwrap();let mut h=Hub::for_agent(dir.path(),"cursor");h.update(recent_update(1)).unwrap();let before=slot_ids(&h);
        let mut u=recent_update(2);u.sessions[1].updated=100;h.update(u).unwrap();assert_eq!(slot_ids(&h),before);
    }
    #[test] fn reconnect_is_baseline_and_stale_commands_do_not_replay(){let dir=tempfile::tempdir().unwrap();let mut h=Hub::open(dir.path());h.set_active(true);h.update(update("page",1,4)).unwrap();assert!(h.drain().is_empty());h.update(update("page",2,2)).unwrap();h.update(update("page",3,4)).unwrap();assert_eq!(h.drain(),vec![1]);assert!(h.update(update("page",3,4)).is_err());h.command("open",Some("s1")).unwrap();h.set_active(false);assert!(h.pending.is_none());assert!(h.command("open",Some("s1")).is_err());}
    #[test] fn binds_persist_and_approvals_require_exact_request(){let dir=tempfile::tempdir().unwrap();let mut h=Hub::open(dir.path());h.set_active(true);h.update(update("page",1,1)).unwrap();assert_eq!(h.bound(0).as_deref(),Some("s1"));assert!(h.command("approve",None).is_err());let mut u=update("page",2,3);u.sessions[0].request=Some("request-1".into());h.update(u).unwrap();h.command("approve",None).unwrap();assert_eq!(h.pending.as_ref().unwrap().command.request.as_deref(),Some("request-1"));assert_eq!(Hub::open(dir.path()).bound(0),h.bound(0));h.last=Some(Instant::now()-Duration::from_secs(4));assert_eq!(h.frame().0,"000000");assert!(h.command("cancel",None).is_err());}
    #[test] fn second_page_cannot_steal_live_session(){let dir=tempfile::tempdir().unwrap();let mut h=Hub::open(dir.path());h.update(update("one",1,1)).unwrap();assert!(h.update(update("two",1,1)).is_err());}
    #[test] fn providers_isolate_bindings_and_disabled_slots_reject_commands(){
        let dir=tempfile::tempdir().unwrap();let mut cursor=Hub::for_agent(dir.path(),"cursor");cursor.set_active(true);cursor.update(update("window",1,1)).unwrap();
        assert!(Hub::open(dir.path()).bound(0).is_none());
        cursor.configure(cursor.revision,None,None,false,Some(false)).unwrap();assert!(cursor.command("open",Some("s1")).is_err());
        cursor.configure(cursor.revision,None,None,false,Some(true)).unwrap();cursor.command("open",Some("s1")).unwrap();
        cursor.last=Some(Instant::now()-Duration::from_secs(4));cursor.update(update("window",2,1)).unwrap();assert!(cursor.pending.is_none());
    }
    #[test] fn cursor_launcher_owner_excludes_ide_and_releases_cleanly(){
        let dir=tempfile::tempdir().unwrap();let mut h=Hub::for_agent(dir.path(),"cursor");h.set_active(true);
        h.update(update("ide",1,1)).unwrap();h.claim_native("native").unwrap();
        assert!(h.update(update("ide",2,1)).is_err());
        h.update(update("native",1,1)).unwrap();assert!(h.command("cancel",None).is_err());
        h.release_native("other");assert!(h.update(update("ide",3,1)).is_err());
        h.release_native("native");assert!(h.update(update("ide",4,1)).is_ok());
    }
    #[test] fn http_requires_token_and_validates_snapshot(){
        let dir=tempfile::tempdir().unwrap();let hub=Arc::new(Mutex::new(Hub::open(dir.path())));
        for (authorization,body,expected) in [("wrong",serde_json::json!({}),401),("secret",serde_json::json!({"instance":"p","sequence":1,"selected":null,"focused":false,"sessions":[]}),200),("secret",serde_json::json!({"instance":"p","sequence":1,"selected":null,"focused":false,"sessions":[]}),409)] {
            let listener=TcpListener::bind("127.0.0.1:0").unwrap();let address=listener.local_addr().unwrap();let hub=hub.clone();
            let thread=std::thread::spawn(move||serve(listener.accept().unwrap().0,"secret",&hub).unwrap());
            let mut stream=TcpStream::connect(address).unwrap();let body=body.to_string();write!(stream,"POST /snapshot HTTP/1.1\r\nAuthorization: Bearer {authorization}\r\nContent-Length: {}\r\n\r\n",body.len()).unwrap();
            // 刻意分开发送，覆盖请求头先到时的 401 断连回归。
            std::thread::sleep(Duration::from_millis(20));stream.write_all(body.as_bytes()).unwrap();
            let mut result=String::new();stream.read_to_string(&mut result).unwrap();thread.join().unwrap();assert!(result.starts_with(&format!("HTTP/1.1 {expected}")));
        }
    }
}
