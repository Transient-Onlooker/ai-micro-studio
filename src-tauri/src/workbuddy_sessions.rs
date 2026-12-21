//! WorkBuddy 六键会话：只读本地会话元数据，绑定保存在上位机自己的配置目录。
use crate::claude_sessions::{Binding, Session, Slot, Snapshot};
use crate::layer_awareness::{Candidate, StableSlots, slot_file};
use rusqlite::{Connection, OpenFlags};
use serde::{Deserialize, Serialize};
use std::{collections::{BTreeSet,BTreeMap}, fs, path::{Path, PathBuf}, time::{Duration, Instant}};
use tauri::Manager;

#[derive(Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all="camelCase", deny_unknown_fields)]
struct Preferences {
    enabled: bool,
    slots: [Binding; 6],
}
impl Default for Preferences {
    fn default() -> Self { Self { enabled:true, slots:Default::default() } }
}
// 活动记录单独保存，旧版本仍能读取原来的绑定文件。
#[derive(Clone, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all="camelCase", deny_unknown_fields)]
struct ActivityCheckpoint {
    slots:[Binding;6],
    activity:BTreeMap<String,u64>,
    baseline:BTreeMap<String,u64>,
}
const KEY_FEEDBACK_LIMIT:Duration=Duration::from_secs(4);
struct KeyFeedback {id:String,started:Instant,request:u64,foreground_seen:bool}
pub struct Service {
    stable:Option<StableSlots>,
    completed_at:u64,
    prefs: Preferences,
    path: PathBuf,
    sessions: Vec<Session>,
    revision: u64,
    error: Option<String>,
    load_error: bool,
    running: bool,
    selected: Option<String>,
    feedback: Option<KeyFeedback>,
    request_sequence:u64,
    wakeup:Option<std::thread::Thread>,
    focus: crate::workbuddy_focus::FocusTail,
    activity:ActivityCheckpoint,
    saved_activity:Option<ActivityCheckpoint>,
    waiting:usize,
    notice:Option<String>,
}
pub fn valid_id(id:&str)->bool {
    !id.is_empty() && id.len()<=128 && id.bytes().all(|c|c.is_ascii_alphanumeric() || c==b'_' || c==b'-')
}
fn clean(text:String)->String { text.chars().filter(|c|!c.is_control()).take(160).collect() }
pub fn read_catalog(path:&Path)->Result<Vec<Session>,String> {read_catalog_for(path,&[])}
fn read_catalog_for(path:&Path,keep:&[String])->Result<Vec<Session>,String> {
    if !path.is_file() {return Err("未找到 WorkBuddy 会话，请先打开 WorkBuddy 创建对话，或检查接入目录".into());}
    let db=Connection::open_with_flags(path,OpenFlags::SQLITE_OPEN_READ_ONLY|OpenFlags::SQLITE_OPEN_NO_MUTEX)
        .map_err(|_|"无法读取 WorkBuddy 会话数据库")?;
    db.busy_timeout(Duration::from_millis(200)).map_err(|_|"无法读取 WorkBuddy 会话数据库")?;
    db.pragma_update(None,"query_only",true).map_err(|_|"无法设置只读会话查询")?;
    // 只读取元数据。已绑定会话优先入选，避免目录上限把旧绑定误判为已删除。
    let has_activity=db.prepare("SELECT last_activity_at FROM sessions LIMIT 0").is_ok();
    let has_unread=db.prepare("SELECT unread FROM sessions LIMIT 0").is_ok();
    let unread=if has_unread {"coalesce(unread,0)"} else {"0"};
    let activity=if has_activity {"max(coalesce(updated_at,0),coalesce(last_activity_at,0))"} else {"coalesce(updated_at,0)"};
    let placeholders=(0..keep.len()).map(|_|"?").collect::<Vec<_>>().join(",");
    let priority=if keep.is_empty() {String::new()} else {format!("CASE WHEN id IN ({placeholders}) THEN 0 ELSE 1 END,")};
    let sql=format!("SELECT id,substr(coalesce(nullif(custom_title,''),title,id),1,160),lower(coalesce(status,'')),{activity},{unread} FROM sessions WHERE coalesce(deleted_at,0)=0 AND lower(coalesce(status,''))!='archived' ORDER BY {priority}{activity} DESC,id ASC LIMIT 2000");
    let mut stmt=db.prepare(&sql).map_err(|_|"WorkBuddy 会话格式暂不支持")?;
    let rows=stmt.query_map(rusqlite::params_from_iter(keep),|r|Ok((r.get::<_,String>(0)?,r.get::<_,String>(1)?,r.get::<_,String>(2)?,r.get::<_,i64>(3)?,r.get::<_,i64>(4)?)))
        .map_err(|_|"WorkBuddy 会话暂时不可读")?;
    let now=crate::workbuddy::now_ms();
    let mut result=Vec::new();
    for row in rows {
        let (id,title,status,updated,unread)=row.map_err(|_|"WorkBuddy 会话元数据无效")?;
        if !valid_id(&id) {continue;}
        let updated=updated.max(0) as u64;
        let (state,code)=match status.as_str() {
            "running"|"working"|"in_progress" if now.saturating_sub(updated)<1800000 => ("正在处理",2),
            "waiting"|"waiting_for_input" if now.saturating_sub(updated)<1800000 => ("等待处理",3),
            "failed"|"error" => ("发生错误",5),
            // 绿灯对应 WorkBuddy 明确的未读标记，不把 completed 本身当作成功。
            "completed" if unread==1 => ("有未读回复",4),
            "completed" => ("已结束 · 结果待确认",6),
            "pending"|"idle"|"interrupted"|"cancelled"|"canceled" => ("空闲",1),
            _ => ("状态待确认",6),
        };
        result.push(Session {id,title:clean(title),project:String::new(),state:state.into(),code,updated,focused_at:0,archived:false,mapped:true});
    }
    Ok(result)
}
impl Service {
    pub fn open(dir:&Path)->Self {Self::load(dir,false)}
    pub fn open_layered(dir:&Path)->Self {Self::load(dir,true)}
    fn load(dir:&Path,layered:bool)->Self {
        let (path,stable)=slot_file(dir,"workbuddy-session",layered);
        let loaded=match fs::read(&path) {
            Ok(b) if b.len()<=65536 => serde_json::from_slice::<Preferences>(&b).map_err(|_|"WorkBuddy 会话绑定记录无法解析，原文件已保留"),
            Ok(_) => Err("WorkBuddy 会话绑定记录过大，原文件已保留"),
            Err(e) if e.kind()==std::io::ErrorKind::NotFound => Ok(Preferences::default()),
            Err(_) => Err("无法读取 WorkBuddy 会话绑定记录"),
        }.and_then(|p| {
            let ids:Vec<_>=p.slots.iter().filter_map(|b|b.id.as_ref()).collect();
            if ids.iter().any(|id|!valid_id(id)) || ids.iter().collect::<BTreeSet<_>>().len()!=ids.len() {Err("WorkBuddy 会话绑定无效，原文件已保留")}
            else {Ok(p)}
        });
        let error=loaded.as_ref().err().map(|e|e.to_string());
        let prefs=loaded.unwrap_or_default();
        let saved_activity=fs::read(dir.join("workbuddy-session-activity.json")).ok().filter(|b|b.len()<=1024*1024)
            .and_then(|b|serde_json::from_slice::<ActivityCheckpoint>(&b).ok())
            .filter(|a|a.slots==prefs.slots && a.activity.len()<=2500 && a.baseline.len()<=2500
                && a.activity.keys().chain(a.baseline.keys()).all(|id|valid_id(id)));
        // 旧活动缓存包含“查看”时间，不再参与排序；首次读库即重新计算。
        let activity=ActivityCheckpoint::default();
        Self {stable:stable.then(StableSlots::default),completed_at:0,prefs,path,sessions:vec![],revision:0,load_error:error.is_some(),error,running:false,selected:None,feedback:None,request_sequence:0,wakeup:None,focus:Default::default(),activity,saved_activity,waiting:0,notice:None}
    }
    pub(crate) fn completed_at(&self)->u64 {if self.running && self.error.is_none() {self.completed_at} else {0}}
    pub fn enabled(&self)->bool {self.prefs.enabled}
    fn persist(&mut self,next:Preferences)->Result<(),String> {
        if self.load_error {return Err("原会话绑定无法读取，未覆盖配置".into());}
        crate::workbuddy::write_json(&self.path,&next)?;
        if self.prefs!=next {self.prefs=next;self.revision+=1;} Ok(())
    }
    fn persist_activity(&mut self) {
        self.activity.slots=self.prefs.slots.clone();
        if self.saved_activity.as_ref()==Some(&self.activity) {return;}
        if crate::workbuddy::write_json(&self.path.with_file_name("workbuddy-session-activity.json"),&self.activity).is_ok() {
            self.saved_activity=Some(self.activity.clone());self.notice=None;
        } else {self.notice=Some("会话活动记录未能保存，请检查本机配置目录。".into());}
    }
    fn update_rows(&mut self,rows:Result<Vec<Session>,String>,running:bool) {
        let continuous=self.running && running && self.error.is_none();
        self.running=running;
        if self.load_error {return;}
        match rows {
            Err(e)=>{self.error=Some(e);self.sessions.clear();self.selected=None;self.feedback=None;},
            Ok(rows)=>{
                // 只认同一会话从明确的任务状态进入 completed + unread。首次读取、重连、
                // 清除未读、切层或仅有旧回复均不生成完成标志。使用数据库时间避免补播。
                if continuous {
                    let active:BTreeMap<_,_>=self.sessions.iter().filter(|s|matches!(s.code,2|3)).map(|s|(s.id.as_str(),s.updated)).collect();
                    let now=crate::workbuddy::now_ms();
                    for row in &rows {
                        if row.code==4 && row.updated<=now && active.get(row.id.as_str()).is_some_and(|old|*old<=row.updated) {
                            self.completed_at=self.completed_at.max(row.updated);
                        }
                    }
                }
                self.activity.activity=rows.iter().map(|s|(s.id.clone(),s.updated)).collect();
                self.activity.baseline.clear();
                self.sessions=rows;self.error=None;
            }
        }
    }
    pub fn refresh(&mut self,rows:Result<Vec<Session>,String>,running:bool) {
        self.update_rows(rows,running);self.reconcile_slots();
    }
    fn reconcile_slots(&mut self) {
        if self.load_error || self.error.is_some() {return;}
        let mut next=self.prefs.clone();
        self.sessions.sort_by(|a,b|b.updated.cmp(&a.updated).then(a.id.cmp(&b.id)));
        self.waiting=0;
        if let Some(stable)=self.stable.as_mut().filter(|_|next.enabled) {
            let rows=self.sessions.iter().filter(|s|!s.archived).map(|s|Candidate {
                id:&s.id,updated:s.updated,protected:matches!(s.code,2|3),
            });
            stable.assign(&mut next.slots,rows,|_|false,self.feedback.as_ref().map(|f|f.id.as_str()));
            self.waiting=self.sessions.iter().filter(|s|!s.archived && !next.slots.iter().any(|b|b.id.as_ref()==Some(&s.id))).count();
        } else if next.enabled {
            // 原有布局沿用最近更新优先。明确固定的键保持原位。
            let pinned:BTreeSet<_>=next.slots.iter().filter(|b|b.pinned).filter_map(|b|b.id.clone()).collect();
            let mut recent=self.sessions.iter().filter(|s|!s.archived && !pinned.contains(&s.id));
            for binding in &mut next.slots {
                if !binding.pinned {*binding=Binding {id:recent.next().map(|s|s.id.clone()),pinned:false};}
            }
        }
        if next!=self.prefs {if let Err(e)=self.persist(next) {self.error=Some(e);return;}}
        self.persist_activity();
    }
    pub fn change(&mut self,expected:u64,slot:Option<usize>,id:Option<String>,pinned:bool,enabled:Option<bool>)->Result<(),String> {
        if expected!=self.revision {return Err("会话位置已变化，请重新选择".into());}
        let mut next=self.prefs.clone();
        if let Some(enabled)=enabled {next.enabled=enabled;}
        if let Some(index)=slot {
            if index>=6 {return Err("按键位置无效".into());}
            if let Some(id)=&id {
                if !valid_id(id) || !self.sessions.iter().any(|s|&s.id==id) || next.slots.iter().enumerate().any(|(i,b)|i!=index&&b.id.as_ref()==Some(id)) {return Err("会话不可用或已分配到其他按键".into());}
            }
            next.slots[index]=Binding {pinned:pinned && id.is_some(),id};
        }
        self.persist(next)?;self.feedback=None;self.persist_activity();Ok(())
    }
    pub fn bound(&self,index:usize)->Option<String> {self.prefs.slots.get(index).and_then(|b|b.id.clone())}
    pub fn open_url(&self,index:usize,id:&str)->Result<String,String> {
        if !self.enabled() || self.error.is_some() || self.bound(index).as_deref()!=Some(id) || !valid_id(id) || !self.sessions.iter().any(|s|s.id==id) {
            return Err("这个位置的会话不可用，请重新读取会话设置".into());
        }
        Ok(format!("workbuddy://chat/{id}"))
    }
    fn begin_open(&mut self,index:usize,id:&str,now:Instant)->Result<(String,u64),String> {
        let url=self.open_url(index,id)?;
        self.request_sequence=self.request_sequence.wrapping_add(1);
        // 立即反馈这次按键；与已确认的 selected 分开，不把深链受理视为会话成功。
        self.feedback=Some(KeyFeedback {id:id.into(),started:now,request:self.request_sequence,foreground_seen:false});
        if let Some(worker)=&self.wakeup {worker.unpark();}
        Ok((url,self.request_sequence))
    }
    fn open_failed(&mut self,request:u64) {
        if self.feedback.as_ref().is_some_and(|f|f.request==request) {self.feedback=None;}
    }
    fn confirmed_slot(&self)->usize {
        if self.enabled() && self.running && self.error.is_none() {
            self.prefs.slots.iter().position(|b|b.id.is_some() && b.id==self.selected).map_or(0,|i|i+1)
        } else {0}
    }
    fn feedback_slot(&self,now:Instant)->Option<usize> {
        if !self.enabled() || !self.running || self.error.is_some() {return None;}
        self.feedback.as_ref().filter(|f|now.saturating_duration_since(f.started)<KEY_FEEDBACK_LIMIT)
            .and_then(|f|self.prefs.slots.iter().position(|b|b.id.as_ref()==Some(&f.id))).map(|i|i+1)
    }
    pub fn frame(&self)->(String,usize) {self.frame_at(Instant::now())}
    fn frame_at(&self,now:Instant)->(String,usize) {
        let frame=self.prefs.slots.iter().map(|b| {
            if !self.running || self.error.is_some() {return '0';}
            let code=b.id.as_ref().and_then(|id|self.sessions.iter().find(|s|&s.id==id)).map_or(0,|s|s.code);
            char::from(b'0'+code)
        }).collect();
        (frame,self.feedback_slot(now).unwrap_or_else(||self.confirmed_slot()))
    }
    fn poll_focus(&mut self,path:PathBuf,foreground:bool,now:u64) {
        self.focus.set_path(Some(path));
        if !self.running {self.focus.reset();self.selected=None;self.feedback=None;return;}
        self.focus.poll(now);
        self.selected=if foreground && self.enabled() && self.error.is_none() {
            self.focus.current(now).and_then(|e|e.id.as_ref())
                .filter(|id|self.sessions.iter().any(|s|&s.id==*id)).cloned()
        } else {None};
        // 查看回执不改变任务时间。分层布局仅消费用户真正打开的会话。
        if let Some(stable)=&mut self.stable {
            if let Some(id)=self.focus.take_opened(foreground && self.prefs.enabled && self.error.is_none(),self.selected.as_deref(),now) {
                stable.visit(&id,now);
            }
        }
        if let Some(f)=&mut self.feedback {
            let cancelled=f.foreground_seen && !foreground;
            f.foreground_seen|=foreground;
            if cancelled || self.selected.as_deref()==Some(&f.id) || f.started.elapsed()>=KEY_FEEDBACK_LIMIT
                || !self.prefs.enabled || self.error.is_some() {self.feedback=None;}
        }
    }
    pub fn snapshot(&self)->Snapshot {
        Snapshot {stable_slots:self.stable.is_some(),enabled:self.enabled(),revision:self.revision,source:None,source_manual:false,sources:vec![],
            slots:self.prefs.slots.iter().enumerate().map(|(index,b)|Slot {index,id:b.id.clone(),pinned:b.pinned,session:b.id.as_ref().and_then(|id|self.sessions.iter().find(|s|&s.id==id)).cloned()}).collect(),
            sessions:self.sessions.clone(),waiting:self.waiting,
            selected:self.selected.clone(),opening:None,notice:self.notice.clone(),error:self.error.clone(),running:self.running}
    }
    #[cfg(any(target_os="windows",target_os="macos"))]
    pub fn selected_id(&self)->Option<String> { self.selected.clone() }
}
pub fn start(app:tauri::AppHandle) {
    std::thread::spawn(move|| {
        let state=app.state::<crate::State>();
        let mut last_catalog=std::time::Instant::now()-Duration::from_secs(1);
        let mut previous_path=None;let mut was_running=false;let mut last_diagnostic=String::new();
        while !state.stop.load(std::sync::atomic::Ordering::Relaxed) {
            let path=state.workbuddy.lock().ok().map(|i|PathBuf::from(&i.status.directory));
            let mut interval=Duration::from_millis(200);
            if let Some(path)=path {
                let now=crate::workbuddy::now_ms();
                let running=crate::platform::workbuddy_running();
                let foreground=crate::platform::foreground().is_some_and(|p|crate::platform::matches("workbuddy",&p));
                let refresh=previous_path.as_ref()!=Some(&path) || was_running!=running || last_catalog.elapsed()>=Duration::from_millis(800);
                let rows=refresh.then(||{
                    let keep=state.workbuddy_sessions.lock().map(|s|s.prefs.slots.iter().filter_map(|b|b.id.clone()).chain(s.selected.clone()).chain(s.focus.current(now).and_then(|e|e.id.clone())).collect::<BTreeSet<_>>().into_iter().collect::<Vec<_>>()).unwrap_or_default();
                    read_catalog_for(&path.join("workbuddy.db"),&keep)
                });
                if let Ok(mut service)=state.workbuddy_sessions.lock() {
                    service.wakeup=Some(std::thread::current());
                    if let Some(rows)=rows {
                        if previous_path.as_ref()!=Some(&path) {service.running=false;}
                        service.update_rows(rows,running);last_catalog=std::time::Instant::now();
                    }
                    service.running=running;
                    service.poll_focus(path.join("logs/renderer.log"),foreground,now);
                    service.reconcile_slots();
                    // 仅记录状态帧和选中键号；不记录正文、标题、凭据或日志原文。
                    let (frame,lighting_selected)=service.frame();
                    let selected=service.confirmed_slot();
                    let feedback=service.feedback_slot(Instant::now());
                    if feedback.is_some() {interval=Duration::from_millis(50);}
                    let record=serde_json::json!({"pid":std::process::id(),"running":running,"foreground":foreground,
                        "enabled":service.enabled(),"frame":frame,"selected":selected,"lightingSelected":lighting_selected,"keyFeedback":feedback,"error":service.error});
                    let fingerprint=record.to_string();
                    if fingerprint!=last_diagnostic {
                        if let Some(dir)=service.path.parent() {
                            let mut record=record;record["updatedAtMs"]=serde_json::json!(now);
                            let _=crate::workbuddy::write_json(&dir.join("workbuddy-slots-status.json"),&record);
                        }
                        last_diagnostic=fingerprint;
                    }
                }
                previous_path=Some(path);was_running=running;
            }
            std::thread::park_timeout(interval);
        }
    });
}
pub fn open(app:&tauri::AppHandle,index:usize,id:&str)->Result<(),String> {
    let state=app.state::<crate::State>();
    let (url,request)=state.workbuddy_sessions.lock().map_err(|_|"会话服务不可用")?.begin_open(index,id,Instant::now())?;
    let started_at=crate::workbuddy::now_ms();
    let started=Instant::now();
    let result=crate::platform::open_workbuddy_session(&url);
    // 只保留最近一次本机跳转计时，不记录会话 ID、正文或账号信息。
    // 投递完成不是正文已切换；实测仍须核对目标应用的视图回执。
    if let Ok(service)=state.workbuddy_sessions.lock() {
        let _=crate::workbuddy::write_json(&service.path.with_file_name("workbuddy-last-open.json"),&serde_json::json!({
            "slot":index+1,"request":request,"startedAtMs":started_at,"returnedAtMs":crate::workbuddy::now_ms(),
            "elapsedMs":started.elapsed().as_millis(),"dispatchOk":result.is_ok(),
            "foreground":crate::platform::foreground().is_some_and(|p|crate::platform::matches("workbuddy",&p))
        }));
    }
    if result.is_err() {if let Ok(mut service)=state.workbuddy_sessions.lock() {service.open_failed(request);}}
    result
}

#[cfg(test)]
mod tests {
    use super::*;
    fn item(id:&str)->Session {Session {id:id.into(),title:id.into(),project:String::new(),state:"空闲".into(),code:1,updated:0,focused_at:0,archived:false,mapped:true}}
    #[test]
    fn layered_slots_are_stable_until_a_real_view_replaces_only_the_oldest_idle_key() {
        use std::io::Write;
        let dir=tempfile::tempdir().unwrap();let log=dir.path().join("renderer.log");fs::write(&log,"").unwrap();
        let mut s=Service::open_layered(dir.path());
        let mut rows:Vec<_>=(0..7).map(|i|Session {updated:100-i,..item(&format!("s{i}"))}).collect();
        s.refresh(Ok(rows.clone()),true);s.poll_focus(log.clone(),true,200);
        assert!(s.snapshot().stable_slots);assert_eq!(s.waiting,1);
        s.change(s.revision,Some(5),Some("s5".into()),true,None).unwrap();
        let before=s.prefs.slots.clone();
        rows[6].updated=210;rows[4].code=3;rows[3].code=2;
        s.refresh(Ok(rows.clone()),true);
        assert_eq!(s.prefs.slots,before);
        let line=serde_json::json!({"scope":"renderer","level":"info","message":["[expert-adoption-preview] mounted {\"conversationId\":\"s6\",\"currentConversationId\":\"s6\"}"]});
        writeln!(fs::OpenOptions::new().append(true).open(&log).unwrap(),"{line}").unwrap();
        s.poll_focus(log,true,220);s.reconcile_slots();
        let mut expected=before;expected[2].id=Some("s6".into());
        assert_eq!(s.prefs.slots,expected);
        assert_eq!(s.confirmed_slot(),3);
        drop(s);
        let mut s=Service::open_layered(dir.path());rows[2].updated=300;
        s.refresh(Ok(rows),true);
        assert_eq!(s.prefs.slots,expected);
    }
    #[test]
    fn layered_open_preserves_legacy_order_and_pins() {
        let dir=tempfile::tempdir().unwrap();let mut legacy=Service::open(dir.path());
        let mut rows:Vec<_>=(0..7).map(|i|Session {updated:100-i,..item(&format!("s{i}"))}).collect();
        legacy.refresh(Ok(rows.clone()),true);legacy.change(legacy.revision,Some(3),Some("s3".into()),true,None).unwrap();drop(legacy);
        let mut s=Service::open_layered(dir.path());rows[6].updated=200;s.refresh(Ok(rows),true);
        assert!(!s.snapshot().stable_slots);
        assert_eq!(s.bound(0).as_deref(),Some("s6"));assert_eq!(s.bound(3).as_deref(),Some("s3"));
    }
    #[test]
    fn completion_requires_observed_active_session_and_new_unread_completion() {
        let dir=tempfile::tempdir().unwrap();let mut s=Service::open_layered(dir.path());
        let row=|code,updated|Ok(vec![Session {code,updated,..item("a")}]);
        s.refresh(row(4,10),true);assert_eq!(s.completed_at(),0);
        s.refresh(row(2,20),true);s.refresh(row(5,30),true);assert_eq!(s.completed_at(),0);
        s.refresh(row(2,40),true);s.refresh(row(4,50),true);assert_eq!(s.completed_at(),50);
        s.refresh(row(4,60),true);assert_eq!(s.completed_at(),50);
        s.refresh(row(2,70),true);s.refresh(Err("目录忙".into()),true);
        s.refresh(row(4,80),true);assert_eq!(s.completed_at(),50);
    }
    #[test]
    fn defaults_fill_six_and_preserve_order_after_restart_or_read_failure() {
        let dir=tempfile::tempdir().unwrap();let mut s=Service::open(dir.path());assert!(s.enabled());
        s.refresh(Ok((0..8).map(|i|item(&format!("s{i}"))).collect()),true);
        assert_eq!(s.bound(5).as_deref(),Some("s5"));assert_eq!(s.frame().0,"111111");
        let mut s=Service::open(dir.path());s.refresh(Ok((0..8).rev().map(|i|item(&format!("s{i}"))).collect()),true);
        assert_eq!(s.bound(0).as_deref(),Some("s0"));
        s.refresh(Err("暂时不可读".into()),true);assert_eq!(s.frame().0,"000000");assert_eq!(s.bound(0).as_deref(),Some("s0"));
    }
    #[test]
    fn mode_persists_and_rejects_stale_duplicate_and_unsafe_opens() {
        let dir=tempfile::tempdir().unwrap();let mut s=Service::open(dir.path());s.refresh(Ok(vec![item("one"),item("two")]),true);
        assert!(s.change(0,None,None,false,Some(false)).is_err());
        assert!(s.change(s.revision,Some(0),Some("two".into()),false,None).is_err());
        assert!(s.open_url(0,"one/../../bad").is_err());assert!(s.open_url(1,"one").is_err());
        assert_eq!(s.open_url(0,"one").unwrap(),"workbuddy://chat/one");
        s.change(s.revision,None,None,false,Some(false)).unwrap();assert!(s.open_url(0,"one").is_err());
        let s=Service::open(dir.path());assert!(!s.enabled());assert_eq!(s.bound(0).as_deref(),Some("one"));
    }
    #[test]
    fn unreadable_preferences_are_never_overwritten() {
        let dir=tempfile::tempdir().unwrap();let path=dir.path().join("workbuddy-session-slots.json");fs::write(&path,"broken").unwrap();
        let mut s=Service::open(dir.path());s.refresh(Ok(vec![item("one")]),true);assert!(s.change(0,None,None,false,Some(false)).is_err());assert_eq!(fs::read_to_string(path).unwrap(),"broken");
    }
    #[test]
    fn selected_lighting_requires_real_view_foreground_and_session_mode() {
        use std::io::Write;
        let dir=tempfile::tempdir().unwrap();let path=dir.path().join("renderer.log");fs::write(&path,"").unwrap();
        let mut s=Service::open(dir.path());s.refresh(Ok(vec![item("one"),item("two")]),true);
        s.poll_focus(path.clone(),true,1);assert_eq!(s.frame().1,0);
        assert!(s.open_url(0,"one").is_ok());assert_eq!(s.frame().1,0,"发送深链不能伪造选中");
        let line=|id:&str|format!("{}\n",serde_json::json!({"scope":"renderer","level":"info","message":[format!("[expert-adoption-preview] mounted {{\"conversationId\":\"{id}\",\"currentConversationId\":\"{id}\"}}")]}));
        fs::OpenOptions::new().append(true).open(&path).unwrap().write_all(line("two").as_bytes()).unwrap();
        s.poll_focus(path.clone(),true,2);assert_eq!(s.frame().1,2);assert_eq!(s.snapshot().selected.as_deref(),Some("two"));
        s.poll_focus(path.clone(),false,3);assert_eq!(s.frame().1,0);
        s.poll_focus(path.clone(),true,4);assert_eq!(s.frame().1,2);
        s.change(s.revision,None,None,false,Some(false)).unwrap();s.poll_focus(path.clone(),true,5);assert_eq!(s.frame().1,0);
        s.change(s.revision,None,None,false,Some(true)).unwrap();s.poll_focus(path.clone(),true,6);assert_eq!(s.frame().1,2);
        s.poll_focus(path.clone(),true,20_000);assert_eq!(s.frame().1,0);
        fs::OpenOptions::new().append(true).open(&path).unwrap().write_all(line("unknown").as_bytes()).unwrap();
        s.poll_focus(path.clone(),true,20_001);assert_eq!(s.frame().1,0);
        s.running=false;s.poll_focus(path,true,20_002);assert_eq!(s.frame().1,0);assert_eq!(s.bound(0).as_deref(),Some("one"));
    }
    #[test]
    fn immediate_key_feedback_is_bounded_and_never_claims_confirmed_selection() {
        let dir=tempfile::tempdir().unwrap();let mut s=Service::open(dir.path());s.refresh(Ok(vec![item("one"),item("two")]),true);
        let now=Instant::now();let (_,first)=s.begin_open(0,"one",now).unwrap();
        assert_eq!(s.frame_at(now).1,1);assert!(s.snapshot().selected.is_none());assert_eq!(s.confirmed_slot(),0);
        let (_,second)=s.begin_open(1,"two",now).unwrap();s.open_failed(first);
        assert_eq!(s.frame_at(now).1,2,"旧请求失败不能撤销新键反馈");
        assert_eq!(s.frame_at(now+KEY_FEEDBACK_LIMIT).1,0,"没有确认必须超时撤销");
        s.open_failed(second);assert_eq!(s.frame_at(now).1,0);
        s.begin_open(0,"one",now).unwrap();s.change(s.revision,None,None,false,Some(false)).unwrap();assert_eq!(s.frame_at(now).1,0);
    }
    #[test]
    fn actual_view_replaces_feedback_and_background_cancels_it() {
        use std::io::Write;
        let dir=tempfile::tempdir().unwrap();let path=dir.path().join("renderer.log");fs::write(&path,"").unwrap();
        let mut s=Service::open(dir.path());s.refresh(Ok(vec![item("one"),item("two")]),true);
        s.poll_focus(path.clone(),true,1);s.begin_open(1,"two",Instant::now()).unwrap();
        s.poll_focus(path.clone(),true,2);assert_eq!(s.frame().1,2);assert!(s.snapshot().selected.is_none());
        s.poll_focus(path.clone(),false,3);assert_eq!(s.frame().1,0);
        s.begin_open(0,"one",Instant::now()).unwrap();
        let line=serde_json::json!({"scope":"renderer","level":"info","message":["[expert-adoption-preview] mounted {\"conversationId\":\"one\",\"currentConversationId\":\"one\"}"]});
        writeln!(fs::OpenOptions::new().append(true).open(&path).unwrap(),"{line}").unwrap();
        s.poll_focus(path,true,4);assert_eq!(s.confirmed_slot(),1);assert!(s.feedback.is_none());assert_eq!(s.snapshot().selected.as_deref(),Some("one"));
    }
    #[test]
    fn database_filters_archived_deleted_and_unsafe_ids_without_modifying_it() {
        let dir=tempfile::tempdir().unwrap();let path=dir.path().join("workbuddy.db");
        let db=Connection::open(&path).unwrap();db.execute_batch("CREATE TABLE sessions(id TEXT,title TEXT,custom_title TEXT,status TEXT,updated_at INTEGER,deleted_at INTEGER); INSERT INTO sessions VALUES('a','title','custom','Completed',9,NULL),('b','old','','archived',8,NULL),('c','deleted','','idle',7,1),('../bad','bad','','idle',6,NULL);").unwrap();drop(db);
        let before=fs::read(&path).unwrap();let rows=read_catalog(&path).unwrap();assert_eq!(rows.len(),1);assert_eq!(rows[0].title,"custom");assert_eq!(rows[0].code,6);assert_eq!(fs::read(&path).unwrap(),before);
        assert!(!dir.path().join("missing.db").exists());assert!(read_catalog(&dir.path().join("missing.db")).is_err());assert!(!dir.path().join("missing.db").exists());
    }
}

#[cfg(test)]
#[path="workbuddy_slots_tests.rs"]
mod slot_tests;
