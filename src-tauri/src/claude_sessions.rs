//! Claude Desktop 六会话槽位。只读桌面会话元数据，不读对话正文、不修改 Claude 文件。
use crate::layer_awareness::{Candidate, StableSlots, slot_file};
use serde::{Deserialize, Serialize};
use std::{collections::{BTreeMap, BTreeSet}, fs, io::{BufReader, Read}, path::{Path, PathBuf}, time::Duration};
use tauri::Manager;

pub const COUNT: usize = 6;
// 直接定位本地会话；code/continue 在 Claude 的第三方模型模式下会被忽略。
// 使用 Claude 自身的会话路由，仍由其协议处理器执行权限与策略检查。
const SESSION_URL_PREFIX: &str = "claude://claude.ai/epitaxy/";
pub fn valid_desktop_id(id: &str) -> bool {
    id.strip_prefix("local_").is_some_and(|s| !s.is_empty() && s.len() <= 64 && s.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-'))
}
pub fn session_url(id: &str) -> Result<String, String> {
    if !valid_desktop_id(id) { return Err("会话标识无效，未打开 Claude".into()); }
    Ok(format!("{SESSION_URL_PREFIX}{id}"))
}
pub fn session_id_from_url(url: &str) -> Option<&str> {
    url.strip_prefix(SESSION_URL_PREFIX).filter(|id| valid_desktop_id(id))
}
pub fn key_index(id: &str) -> Option<usize> { (0..COUNT).find(|i| id == format!("K{:02}", i + 1)) }

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Metadata {
    pub session_id: String,
    #[serde(default)] pub cli_session_id: Option<String>,
    #[serde(default)] pub title: Option<String>,
    #[serde(default)] pub cwd: String,
    #[serde(default)] pub created_at: u64,
    #[serde(default)] pub last_activity_at: u64,
    #[serde(default)] pub last_focused_at: u64,
    #[serde(default)] pub completed_turns: Option<u64>,
    #[serde(default)] pub latest_user_frame_at: u64,
    #[serde(default)] pub is_archived: bool,
}
impl Metadata {
    fn activity_at(&self)->u64 {self.last_activity_at.max(self.last_focused_at).max(self.created_at).max(self.latest_user_frame_at)}
}
#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Binding { pub id: Option<String>, pub pinned: bool }
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Preferences {
    pub enabled: bool,
    pub source: Option<String>,
    #[serde(default)] pub source_manual: bool,
    #[serde(default)] pub source_verified: bool,
    pub slots: [Binding; COUNT],
    pub seen: BTreeSet<String>,
    pub pending: Vec<String>,
}
impl Default for Preferences {
    fn default() -> Self { Self { enabled: true, source: None, source_manual:false,source_verified:false,slots: Default::default(), seen: BTreeSet::new(), pending: vec![] } }
}
// 独立于旧版绑定格式，回退旧版时不会因新增字段而无法读取原配置。
#[derive(Clone, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct ActivityCheckpoint {
    source: Option<String>,
    slots: [Binding; COUNT],
    activity: BTreeMap<String, u64>,
    // 旧版没有活动记录：历史候补必须出现新的活动，才能替换已有绑定。
    baseline: BTreeMap<String, u64>,
    source_baseline: BTreeMap<String, u64>,
}
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Session {
    pub id: String, pub title: String, pub project: String,
    pub state: String, pub code: u8, pub updated: u64, pub focused_at: u64,
    pub archived: bool, pub mapped: bool,
}
impl Session {
    fn protected(&self) -> bool { matches!(self.code, 2 | 3) }
}
#[derive(Clone, Debug, Serialize)]
pub struct Source { pub id: String, pub label: String }
#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Slot { pub index: usize, pub id: Option<String>, pub pinned: bool, pub session: Option<Session> }
#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Snapshot {
    pub stable_slots:bool,
    pub enabled: bool, pub revision: u64, pub source: Option<String>, pub source_manual:bool, pub sources: Vec<Source>,
    pub slots: Vec<Slot>, pub sessions: Vec<Session>, pub waiting: usize,
    pub selected: Option<String>, pub opening: Option<String>, pub notice: Option<String>, pub error: Option<String>,
    pub running: bool,
}
struct Opening { id: String, focused_at: u64, deadline: u64, focus_sequence:u64 }
struct Completion { user_frame_at: u64, observed_at: u64, read: bool }
struct LiveCompletion { id:String, stopped_at:u64, observed_at:u64, read:bool }
struct TurnObservation {
    engine: Option<String>, count: Option<u64>, completion: Option<Completion>,
    live:Option<LiveCompletion>,
}
impl TurnObservation {
    fn observe(&mut self, m: &Metadata, now: u64) {
        if self.engine != m.cli_session_id || m.completed_turns < self.count {
            self.completion=None;self.live=None;
        } else if let (Some(before),Some(after))=(self.count,m.completed_turns) {
            if after>before {
                // 用本轮用户消息时间关联 Stop，不能用不断推进的轮询时间排除较晚落盘的结果。
                self.completion=Some(Completion {user_frame_at:m.latest_user_frame_at,observed_at:now,read:false});
            }
        }
        self.engine=m.cli_session_id.clone();self.count=m.completed_turns;
    }
    fn ended(&mut self, m: &Metadata, hook: &crate::claude::Session, selected: bool, now:u64) -> (String,u8) {
        if let Some(turn)=hook.completed_turn.as_ref().filter(|t|m.latest_user_frame_at<=t.stopped_at) {
            // 不等 completedTurns 落盘；同一轮的已读状态也不被较晚到达的计数重置。
            if self.live.as_ref().is_none_or(|c|c.id!=turn.id) {
                self.live=Some(LiveCompletion{id:turn.id.clone(),stopped_at:turn.stopped_at,observed_at:now,read:false});
            }
            let c=self.live.as_mut().unwrap();
            c.read |= selected || m.last_focused_at>=c.stopped_at;
            return if c.read {("已查看 · 本轮已结束".into(),1)} else {("本轮已结束 · 未查看".into(),4)};
        }
        let stop_at=hook.updated;
        if let Some(c)=&mut self.completion {
            if c.user_frame_at>0 && m.latest_user_frame_at==c.user_frame_at && stop_at>=c.user_frame_at && stop_at<=c.observed_at.saturating_add(5000) {
                c.read |= selected || m.last_focused_at>=stop_at;
                return if c.read {("已查看 · 本轮已结束".into(),1)} else {("本轮已结束 · 未查看".into(),4)};
            }
        }
        ("本轮已结束 · 结果待确认".into(),6)
    }
}
pub struct Service {
    stable:Option<StableSlots>,
    completed_at:u64,
    consumed_view:u64,
    pub prefs: Preferences,
    sessions: BTreeMap<String, Session>,
    sources: Vec<Source>,
    revision: u64, selected: Option<String>, opening: Option<Opening>,
    error: Option<String>, notice: Option<String>, running: bool,
    path: PathBuf, load_error: bool,
    turns: BTreeMap<String, TurnObservation>,
    catalog_cache: CatalogCache,
    catalog_notice: Option<String>,
    catalog_unavailable: BTreeSet<String>,
    source_activity_at: u64,
    wakeup: Option<std::thread::Thread>,
    open_confirmed_after_ms: Option<u64>,
    focus: crate::claude_focus::FocusTail,
    activity: ActivityCheckpoint,
    saved_activity: Option<ActivityCheckpoint>,
    migrate_activity: bool,
}
fn clean(s: &str, max: usize) -> String { s.chars().filter(|c| !c.is_control()).take(max).collect() }
fn hook_code(state: &str) -> u8 {
    match state { "正在处理" => 2, "等待批准" | "等待输入" => 3, "发生错误" => 5, "本轮已完成" | "本轮已结束" => 6, "已连接" | "已停止" | "已请求取消" => 1, _ => 0 }
}
impl Service {
    pub fn open(directory:&Path)->Self {Self::load(directory,false)}
    pub fn open_layered(directory:&Path)->Self {Self::load(directory,true)}
    fn load(directory: &Path,layered:bool) -> Self {
        let (path,stable)=slot_file(directory,"claude-session",layered);
        let loaded = match fs::read(&path) {
            Ok(b) if b.len() <= 1024 * 1024 => serde_json::from_slice::<Preferences>(&b).map_err(|_| "会话绑定记录无法解析，原文件已保留"),
            Ok(_) => Err("会话绑定记录过大，原文件已保留"),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(Preferences::default()),
            Err(_) => Err("无法读取会话绑定记录"),
        }.and_then(|p| {
            let ids: Vec<_> = p.slots.iter().filter_map(|s| s.id.as_ref()).collect();
            if ids.iter().any(|id| !valid_desktop_id(id)) || ids.iter().collect::<BTreeSet<_>>().len() != ids.len()
                || p.seen.len() > 10000 || p.pending.len() > 1000 { Err("会话绑定记录无效，原文件已保留") } else { Ok(p) }
        });
        let error = loaded.as_ref().err().map(|s| s.to_string());
        let prefs=loaded.unwrap_or_default();
        let saved_activity=fs::read(directory.join("claude-session-activity.json")).ok()
            .filter(|b|b.len()<=1024*1024)
            .and_then(|b|serde_json::from_slice::<ActivityCheckpoint>(&b).ok())
            .filter(|c|c.source==prefs.source && c.slots==prefs.slots && c.activity.len()<=10000 && c.baseline.len()<=10000 && c.source_baseline.len()<=10000
                && c.activity.keys().chain(c.baseline.keys()).all(|id|valid_desktop_id(id)));
        let mut activity=saved_activity.clone().unwrap_or_default();
        // 忙碌/选中保护属于运行态，重启后不能把此前等待的旧候补当成新活动。
        // 离线期间确有新增活动时，其时间会超过这里保存的观察基线。
        for (id,time) in &activity.activity {
            if !prefs.slots.iter().any(|b|b.id.as_ref()==Some(id)) {
                activity.baseline.entry(id.clone()).and_modify(|v|*v=(*v).max(*time)).or_insert(*time);
            }
        }
        let migrate_activity=saved_activity.is_none() && prefs.slots.iter().any(|b|b.id.is_some());
        let source_activity_at=activity.activity.values().copied().max().unwrap_or(0);
        Self { stable:stable.then(StableSlots::default),completed_at:0,consumed_view:0,prefs, sessions: BTreeMap::new(), sources: vec![], revision: 0,
            selected: None, opening: None, load_error: error.is_some(), error, notice: None, running: false, path, turns:BTreeMap::new(),catalog_cache:BTreeMap::new(),catalog_notice:None,catalog_unavailable:BTreeSet::new(),source_activity_at,wakeup:None,open_confirmed_after_ms:None,focus:Default::default(),activity,saved_activity,migrate_activity }
    }
    pub(crate) fn completed_at(&self)->u64 {if self.running && self.error.is_none() {self.completed_at} else {0}}
    fn persist_activity(&mut self) {
        self.activity.source=self.prefs.source.clone();self.activity.slots=self.prefs.slots.clone();
        if self.saved_activity.as_ref()==Some(&self.activity) {return;}
        if crate::workbuddy::write_json(&self.path.with_file_name("claude-session-activity.json"),&self.activity).is_ok() {
            self.saved_activity=Some(self.activity.clone());
        } else {
            self.notice=Some("会话活动记录未能保存；重启时将保留原有绑定".into());
        }
    }
    fn persist(&mut self, previous: Preferences) -> Result<(), String> {
        if previous == self.prefs { return Ok(()); }
        if let Err(e) = crate::workbuddy::write_json(&self.path, &self.prefs) {
            self.prefs = previous; self.error = Some("会话绑定未能保存，请检查磁盘权限".into()); return Err(e);
        }
        self.revision += 1; Ok(())
    }
    pub fn snapshot(&self) -> Snapshot {
        let mut sessions: Vec<_> = self.sessions.values().cloned().collect();
        sessions.sort_by(|a,b| b.updated.cmp(&a.updated).then(a.id.cmp(&b.id)));
        Snapshot { stable_slots:self.stable.is_some(),enabled: self.prefs.enabled, revision: self.revision, source: self.prefs.source.clone(), source_manual:self.prefs.source_manual,sources: self.sources.clone(),
            slots: self.prefs.slots.iter().enumerate().map(|(index,b)| Slot { index, id: b.id.clone(), pinned: b.pinned, session: b.id.as_ref().and_then(|id| self.sessions.get(id)).cloned() }).collect(),
            sessions, waiting: self.prefs.pending.len(), selected: self.selected.clone(), opening: self.opening.as_ref().map(|o| o.id.clone()),
            notice: self.notice.clone().or_else(||self.catalog_notice.clone()), error: self.error.clone(), running: self.running }
    }
    // 取消只能关联当前已确认且唯一映射的会话；切换中或来源不明时不猜测。
    pub fn selected_engine_for_interrupt(&mut self) -> Option<(Option<String>,String,String)> {
        if !self.prefs.enabled || !self.running || self.error.is_some() { return None; }
        let now=crate::workbuddy::now_ms();
        self.focus.poll(now);
        // 物理取消可能先于 75ms 会话轮询到达，直接消费 Claude 的新焦点回执。
        // 打开请求本身和旧焦点记录都不能作为取消目标。
        if let Some(open)=&self.opening {
            let confirmed=self.focus.current().is_some_and(|e|e.sequence>open.focus_sequence && e.id.as_deref()==Some(&open.id));
            if !confirmed {return None;}
            self.selected=Some(open.id.clone());
            self.open_confirmed_after_ms=Some(now.saturating_sub(open.deadline.saturating_sub(8000)));
            self.opening=None;
        }
        let latest_focus=self.sessions.values().map(|s|s.focused_at).max().unwrap_or(0);
        let id=match self.focus.current().filter(|e|e.observed_at>=latest_focus) {
            Some(e)=>e.id.as_ref()?,
            None=>self.selected.as_ref()?,
        };
        let session=self.sessions.get(id).filter(|s| !s.archived && s.mapped)?;
        Some((self.prefs.source.clone(),id.clone(),self.turns.get(&session.id)?.engine.clone()?))
    }
    pub fn frame(&self) -> (String, usize) {
        let frame = self.prefs.slots.iter().map(|b| {
            let code = if self.error.is_some() || !self.running {0} else {b.id.as_ref().and_then(|id| self.sessions.get(id)).filter(|s| !s.archived).map_or(0, |s| s.code)};
            char::from(b'0' + code)
        }).collect();
        let selected = if self.error.is_none() && self.running { self.prefs.slots.iter().position(|b| b.id.is_some() && b.id == self.selected).map_or(0, |i| i + 1) } else {0};
        (frame, selected)
    }
    pub fn change(&mut self, expected: u64, slot: Option<usize>, id: Option<String>, pinned: bool, enabled: Option<bool>, source: Option<String>) -> Result<(), String> {
        if self.load_error { return Err(self.error.clone().unwrap_or_default()); }
        if expected != self.revision { return Err("会话位置已变化，请重新选择".into()); }
        let old = self.prefs.clone();
        if let Some(value) = enabled { self.prefs.enabled = value; }
        if let Some(source) = source {
            if source!="auto" {self.prefs=old;return Err("会话来源已改为自动识别".into());}
            self.prefs.source_manual=false;self.prefs.source_verified=false;
        }
        if let Some(index) = slot {
            if index >= COUNT || id.as_ref().is_some_and(|id| !self.sessions.get(id).is_some_and(|s| !s.archived)) {
                self.prefs = old; return Err("会话已不可用，请刷新".into());
            }
            if let Some(id) = &id {
                if self.prefs.slots.iter().enumerate().any(|(i,b)| i != index && b.id.as_ref() == Some(id)) {
                    self.prefs = old; return Err("这个会话已在其他按键上".into());
                }
                self.prefs.seen.insert(id.clone()); self.prefs.pending.retain(|v| v != id);
            }
            self.prefs.slots[index] = Binding { pinned: pinned && id.is_some(), id };
        }
        self.persist(old)?;self.persist_activity();Ok(())
    }
    fn adopt_source(&mut self, source:String) {
        if self.prefs.source.as_ref()==Some(&source) {return;}
        self.prefs.source=Some(source);self.source_activity_at=0;self.prefs.source_verified=false;self.prefs.slots=Default::default();self.prefs.seen.clear();self.prefs.pending.clear();
        self.activity=Default::default();self.saved_activity=None;self.migrate_activity=false;
        self.stable=self.stable.as_ref().map(|_|StableSlots::default());
        self.sessions.clear();self.turns.clear();self.focus.set_path(None);self.selected=None;self.opening=None;self.notice=None;
    }
    pub fn begin_open(&mut self, index: usize, expected_id: &str, now: u64) -> Result<String, String> {
        if !self.prefs.enabled || self.error.is_some() { return Err(self.error.clone().unwrap_or("会话模式未启用".into())); }
        let binding = self.prefs.slots.get(index).ok_or("会话按键无效")?;
        if binding.id.as_deref() != Some(expected_id) { return Err("该按键的会话已改变，请重新按下".into()); }
        let s = self.sessions.get(expected_id).filter(|s| !s.archived).ok_or("这个会话已经结束或归档")?;
        let url = session_url(&s.id)?;
        // 先消费请求前已存在的焦点记录，防止把旧日志当成本次切换收据。
        self.focus.poll(now);
        self.opening = Some(Opening { id: s.id.clone(), focused_at: s.focused_at, deadline: now + 8000,focus_sequence:self.focus.sequence() });
        self.open_confirmed_after_ms=None;
        if let Some(worker)=&self.wakeup {worker.unpark();}
        self.notice = Some("正在打开会话，等待 Claude 确认…".into()); Ok(url)
    }
    pub fn open_failed(&mut self, id: &str, message: String) {
        if self.opening.as_ref().is_some_and(|o|o.id==id) {self.opening = None; self.notice = Some(message);}
    }
    pub fn reconcile(&mut self, metadata: Vec<Metadata>, hooks: &[crate::claude::Session], running: bool, foreground: bool, now: u64) {
        if self.load_error { return; }
        let continuous=self.running && running && self.error.is_none();
        self.running = running; self.error = None;
        let old = self.prefs.clone();
        let mut counts = BTreeMap::new();
        for m in &metadata { if let Some(id) = &m.cli_session_id { *counts.entry(id.clone()).or_insert(0usize) += 1; } }
        let latest=metadata.iter().filter(|m| !m.is_archived && m.last_focused_at>0).max_by_key(|m|m.last_focused_at);
        let selected=if running && foreground {
            match self.focus.current().filter(|e|latest.is_none_or(|m|m.last_focused_at<=e.observed_at)) {
                Some(e)=>e.id.as_ref().filter(|id|metadata.iter().any(|m| &m.session_id==*id && !m.is_archived)).cloned(),
                None=>latest.map(|m|m.session_id.clone()),
            }
        } else {None};
        if let Some(stable)=&mut self.stable {
            // 只消费前台新增的焦点回执。回到窗口、重连和后台任务更新不等于打开新会话。
            if let Some(id)=selected.as_deref().filter(|_|self.prefs.enabled && continuous) {
                let opened=self.focus.current().is_some_and(|e|e.sequence>self.consumed_view &&
                    e.id.as_deref()==Some(id) && now.saturating_sub(e.observed_at)<=2500);
                let newly_focused=latest.is_some_and(|m|m.session_id==id && m.last_focused_at<=now
                    && now-m.last_focused_at<=2500
                    && self.sessions.get(id).is_none_or(|s|s.focused_at<m.last_focused_at));
                if opened || newly_focused {stable.visit(id,now);}
            }
            self.consumed_view=self.focus.sequence();
        }
        if !running {self.turns.clear();}
        self.sessions = metadata.iter().map(|m| {
            let hook = m.cli_session_id.as_ref().filter(|id| counts.get(*id) == Some(&1)).and_then(|id| hooks.iter().find(|h| &h.id == id));
            let mapped = m.cli_session_id.is_some() && m.cli_session_id.as_ref().is_some_and(|id| counts.get(id) == Some(&1));
            let observation=self.turns.entry(m.session_id.clone()).or_insert_with(||TurnObservation {engine:m.cli_session_id.clone(),count:m.completed_turns,completion:None,live:None});
            observation.observe(m,now);
            let (state,code) = if m.is_archived {("已归档".into(),0)} else if !running {("Claude 未运行".into(),0)} else if let Some(h) = hook {
                match hook_code(&h.state) {
                    6=>{
                        // 仅接受桌面 Code 唯一映射的真实 UserPromptSubmit → Stop 回执。
                        if let Some(turn)=h.completed_turn.as_ref().filter(|t|m.latest_user_frame_at<=t.stopped_at && t.stopped_at<=now) {
                            self.completed_at=self.completed_at.max(turn.stopped_at);
                        }
                        observation.ended(m,h,selected.as_ref()==Some(&m.session_id),now)
                    },
                    0=>("会话可打开 · 状态待同步".into(),6),
                    code=>(h.state.clone(),code),
                }
            } else if m.cli_session_id.is_some() && !mapped {("会话状态来源不唯一".into(),0)}
            else {("会话可打开 · 状态待同步".into(),6)};
            let title = m.title.as_deref().filter(|t| !t.trim().is_empty()).unwrap_or("未命名会话");
            let project = m.cwd.rsplit(['/', '\\']).find(|p| !p.is_empty()).unwrap_or("");
            let updated=self.activity.activity.entry(m.session_id.clone()).or_default();
            *updated=(*updated).max(m.activity_at()).max(hook.map_or(0,|h|h.updated));
            (m.session_id.clone(), Session { id: m.session_id.clone(), title: clean(title,100), project: clean(project,60), state, code,
                updated: *updated, focused_at: m.last_focused_at, archived: m.is_archived, mapped })
        }).collect();
        self.turns.retain(|id,_|self.sessions.contains_key(id));
        // Claude 在前台时标记最近查看的 Code 会话。此时间戳不能识别 Chat 等其他页面。
        self.selected = selected;
        if let Some(open) = &self.opening {
            let fresh_focus=self.focus.current().is_some_and(|e|e.sequence>open.focus_sequence && e.id.as_deref()==Some(&open.id));
            if self.selected.as_deref() == Some(&open.id) && (fresh_focus || self.sessions.get(&open.id).is_some_and(|s| s.focused_at > open.focused_at)) {
                self.open_confirmed_after_ms=Some(now.saturating_sub(open.deadline.saturating_sub(8000)));
                self.notice = Some("已打开对应会话".into()); self.opening = None;
            } else if now >= open.deadline {
                self.notice = Some("已请求打开，但未确认 Claude 切到该会话；请检查 Claude 窗口。".into()); self.opening = None;
            }
        }
        if let Some(stable)=&mut self.stable {
            if self.prefs.enabled {
                let rows=self.sessions.values().filter(|s|!s.archived).map(|s|Candidate {
                    id:&s.id,updated:s.updated,protected:s.protected(),
                });
                stable.assign(&mut self.prefs.slots,rows,|id|self.catalog_unavailable.contains(id),self.opening.as_ref().map(|o|o.id.as_str()));
                self.prefs.pending=self.sessions.values()
                    .filter(|s|!s.archived && !self.prefs.slots.iter().any(|b|b.id.as_ref()==Some(&s.id)))
                    .take(1000).map(|s|s.id.clone()).collect();
            }
            self.migrate_activity=false;
            self.activity.activity.retain(|id,_|self.sessions.contains_key(id)||self.catalog_unavailable.contains(id));
            if self.persist(old).is_ok() {self.persist_activity();}
            return;
        }
        for slot in &mut self.prefs.slots {
            if slot.id.as_ref().is_some_and(|id| !self.catalog_unavailable.contains(id) && !self.sessions.get(id).is_some_and(|s| !s.archived)) && !slot.pinned { *slot = Binding::default(); }
        }
        // 候选始终按真实活动排序；旧会话重新活跃也能回到六键。
        // 只换最旧的可替换位置，其余按键不重排；同一时间戳不反复互换。
        let bound:BTreeSet<_>=self.prefs.slots.iter().filter_map(|b|b.id.clone()).collect();
        if self.migrate_activity {
            self.activity.baseline=self.sessions.values().filter(|s|!bound.contains(&s.id)).map(|s|(s.id.clone(),s.updated)).collect();
            self.migrate_activity=false;
        }
        let mut available:Vec<_>=self.sessions.values().filter(|s|!s.archived && !bound.contains(&s.id)).cloned().collect();
        available.sort_by(|a,b|b.updated.cmp(&a.updated).then(a.id.cmp(&b.id)));
        self.prefs.pending.clear();
        for candidate in available {
            let empty=self.prefs.slots.iter().position(|b|b.id.is_none() && !b.pinned);
            let changed=self.activity.baseline.get(&candidate.id).is_none_or(|time|candidate.updated>*time);
            let replace=self.prefs.slots.iter().enumerate()
                .filter(|_|changed)
                .filter(|(_,b)|!b.pinned && b.id!=self.selected && !self.opening.as_ref().is_some_and(|o|b.id.as_ref()==Some(&o.id)))
                .filter_map(|(i,b)|b.id.as_ref().and_then(|id|self.sessions.get(id)).filter(|s|!s.protected()).map(|s|(i,s.updated)))
                .min_by_key(|(i,t)|(*t,*i)).filter(|(_,updated)|candidate.updated>*updated).map(|(i,_)|i);
            if self.prefs.enabled {
                if let Some(index)=empty.or(replace) {
                    self.prefs.slots[index]=Binding{id:Some(candidate.id.clone()),pinned:false};
                    continue;
                }
            }
            let oldest=self.prefs.slots.iter().filter_map(|b|b.id.as_ref().and_then(|id|self.sessions.get(id))).map(|s|s.updated).min();
            if empty.is_some() || (changed && oldest.is_some_and(|time|candidate.updated>time)) {self.prefs.pending.push(candidate.id);}
        }
        self.prefs.seen.extend(self.sessions.keys().cloned());
        // 只保留当前目录内已知 ID，避免长期记录无限增长。
        self.prefs.seen.retain(|id| self.sessions.contains_key(id));
        self.activity.activity.retain(|id,_|self.sessions.contains_key(id)||self.catalog_unavailable.contains(id));
        self.activity.baseline.retain(|id,_|self.sessions.contains_key(id)||self.catalog_unavailable.contains(id));
        if self.persist(old).is_ok() {self.persist_activity();}
    }
}

fn windows_data_dirs(roaming: Option<&Path>, local: Option<&Path>) -> Vec<PathBuf> {
    let mut roots = vec![];
    if let Some(appdata) = roaming { for name in ["Claude", "Claude 3p", "Claude-3p"] { roots.push(appdata.join(name)); } }
    if let Some(local) = local {
            // 新版桌面第三方接入将 userData 放在 Local，而不是 Roaming/MSIX 缓存目录。
            for name in ["Claude", "Claude 3p", "Claude-3p"] { roots.push(local.join(name)); }
            let packages = local.join("Packages");
            if let Ok(entries) = fs::read_dir(packages) { for e in entries.flatten().take(2000) {
                if e.file_name().to_string_lossy().starts_with("Claude_") { for name in ["Claude", "Claude 3p", "Claude-3p"] { roots.push(e.path().join("LocalCache/Roaming").join(name)); } }
            } }
    }
    roots
}
pub fn discover_roots(home: &Path) -> Vec<PathBuf> {
    let roots = if cfg!(windows) {
        let roaming=std::env::var_os("APPDATA").map(PathBuf::from);
        let local=std::env::var_os("LOCALAPPDATA").map(PathBuf::from);
        windows_data_dirs(roaming.as_deref(),local.as_deref())
    } else { ["Claude", "Claude 3p", "Claude-3p"].iter().map(|name|home.join("Library/Application Support").join(name)).collect() };
    roots.into_iter().map(|p|p.join("claude-code-sessions")).filter(|p| p.is_dir()).collect()
}
fn source_id(path: &Path) -> String {
    use sha2::{Digest,Sha256}; format!("{:x}",Sha256::digest(path.to_string_lossy().as_bytes()))
}
// 缓存提取后的少量字段（含失败状态），不缓存 JSON 正文。总文件体积不再决定可用性。
type CatalogCache = BTreeMap<PathBuf,(std::time::SystemTime,u64,Option<Metadata>)>;
const MAX_METADATA_BYTES:u64=2*1024*1024;
const RECENT_CATALOG_LIMIT:usize=512;
#[cfg(test)]
pub fn read_catalog(roots: &[PathBuf]) -> Result<Vec<(Source, Vec<Metadata>)>, String> {
    read_catalog_cached(roots,&mut BTreeMap::new())
}
#[cfg(test)]
fn read_catalog_cached(roots:&[PathBuf],cache:&mut CatalogCache)->Result<Vec<(Source,Vec<Metadata>)>,String> {
    read_catalog_prioritized(roots,cache,&BTreeSet::new(),&BTreeSet::new()).map(|(catalog,_,_)|catalog)
}
fn read_metadata(path:&Path,size:u64,modified:Option<std::time::SystemTime>)->Option<Metadata> {
    if size>MAX_METADATA_BYTES {return None;}
    // 流式跳过不需要的字段，并限制单文件实际读取量，避免正在增长的文件无限占用内存。
    let file=fs::File::open(path).ok()?;
    let mut record:Metadata=serde_json::from_reader(BufReader::new(file.take(MAX_METADATA_BYTES+1))).ok()?;
    let after=fs::metadata(path).ok()?;
    if after.len()!=size || after.modified().ok()!=modified || !valid_desktop_id(&record.session_id)
        || path.file_name()?.to_str()?!=format!("{}.json",record.session_id) {return None;}
    record.title=record.title.map(|s|clean(&s,100));record.cwd=clean(&record.cwd,1024);
    if record.cli_session_id.as_ref().is_some_and(|id|id.len()>128) {record.cli_session_id=None;}
    Some(record)
}
fn read_catalog_prioritized(roots:&[PathBuf],cache:&mut CatalogCache,keep:&BTreeSet<String>,engines:&BTreeSet<String>)
    ->Result<(Vec<(Source,Vec<Metadata>)>,usize,BTreeMap<String,BTreeSet<String>>),String> {
    let mut result=vec![];let mut seen=BTreeSet::new();let mut skipped=0;let mut unavailable=BTreeMap::<String,BTreeSet<String>>::new();
    for root in roots {
        // 按组织/账号分别形成来源。历史账号的坏文件不能阻断当前账号。
        let mut dirs=vec![(root.clone(),0)];
        while let Some((dir,depth))=dirs.pop() {
            let mut records=vec![];
            let entries=match fs::read_dir(&dir) {Ok(e)=>e,Err(_)=>{skipped+=1;continue;}};
            for entry in entries {
                let entry=match entry {Ok(e)=>e,Err(_)=>{skipped+=1;continue;}};
                let kind=match entry.file_type() {Ok(k)=>k,Err(_)=>{skipped+=1;continue;}};
                if kind.is_symlink(){continue;}
                let path=entry.path();
                if kind.is_dir() && depth<2 {dirs.push((path,depth+1));continue;}
                let name=entry.file_name();let name=name.to_string_lossy();
                if !kind.is_file() || !name.starts_with("local_") || !name.ends_with(".json"){continue;}
                seen.insert(path.clone());
                let info=match entry.metadata(){Ok(i)=>i,Err(_)=>{skipped+=1;continue;}};
                let size=info.len();let modified=info.modified().ok();
                let record=if let Some((_,_,record))=cache.get(&path).filter(|(time,len,_)|Some(*time)==modified && *len==size) {
                    record.clone()
                } else {
                    let record=read_metadata(&path,size,modified);
                    if let Some(time)=modified {cache.insert(path.clone(),(time,size,record.clone()));}
                    record
                };
                if let Some(record)=record {
                    if !record.is_archived || keep.contains(&record.session_id) {records.push(record);}
                } else {
                    skipped+=1;
                    if let Some(id)=path.file_stem().and_then(|s|s.to_str()).filter(|id|valid_desktop_id(id)) {
                        unavailable.entry(source_id(&dir)).or_default().insert(id.to_owned());
                    }
                }
            }
            // 返回近期候选与已绑定/正在运行会话，限制界面及持久化的规模，不按遍历顺序截断。
            records.sort_by(|a,b|b.activity_at().cmp(&a.activity_at()).then(a.session_id.cmp(&b.session_id)));
            let mut recent=0;
            records.retain(|m| {
                if keep.contains(&m.session_id) || m.cli_session_id.as_ref().is_some_and(|id|engines.contains(id)){return true;}
                recent+=1;recent<=RECENT_CATALOG_LIMIT
            });
            if !records.is_empty() {
                let label=format!("{} · {} 个会话",root.parent().and_then(Path::file_name).unwrap_or_default().to_string_lossy(),records.len());
                result.push((Source{id:source_id(&dir),label},records));
            }
        }
    }
    cache.retain(|path,_|seen.contains(path));
    if result.is_empty() && skipped>0 {return Err("Claude 会话暂不可读，请检查目录权限或稍后重试".into());}
    result.sort_by(|a,b|a.0.id.cmp(&b.0.id));Ok((result,skipped,unavailable))
}
// 按会话内的真实活动时间选来源，不使用目录名称或文件复制时间。
fn source_activity(records:&[Metadata],hooks:&[crate::claude::Session],now:u64)->(bool,u64) {
    let available:Vec<_>=records.iter().filter(|m|!m.is_archived).collect();
    let engines:BTreeSet<_>=available.iter().filter_map(|m|m.cli_session_id.as_deref()).collect();
    let metadata_time=available.iter().map(|m|m.activity_at()).max().unwrap_or(0);
    let event_time=hooks.iter().filter(|h|h.updated<=now && now.saturating_sub(h.updated)<=120_000 && engines.contains(h.id.as_str())).map(|h|h.updated).max().unwrap_or(0);
    (!available.is_empty(),metadata_time.max(event_time))
}
fn automatic_source(catalog:&[(Source,Vec<Metadata>)],hooks:&[crate::claude::Session],current:Option<&str>,now:u64)->Option<String> {
    catalog.iter().map(|(source,records)|(source,source_activity(records,hooks,now)))
        .max_by(|(a,ta),(b,tb)|ta.cmp(tb)
        .then((current==Some(a.id.as_str())).cmp(&(current==Some(b.id.as_str()))))
        .then(b.id.cmp(&a.id))).map(|(source,_)|source.id.clone())
}
// Electron 的 macOS 日志在 Library/Logs，Windows 日志在 userData/logs。
fn focus_log_path(user_data:&Path, macos:bool)->PathBuf {
    if macos {
        if let (Some(library),Some(name))=(user_data.parent().and_then(Path::parent),user_data.file_name()) {
            return library.join("Logs").join(name).join("main.log");
        }
    }
    user_data.join("logs/main.log")
}
pub fn refresh(service: &mut Service, roots: &[PathBuf], hooks: &[crate::claude::Session], running: bool, foreground: bool, now: u64) {
    if service.load_error { return; }
    let keep=service.prefs.slots.iter().filter_map(|b|b.id.clone()).chain(service.selected.clone()).chain(service.opening.as_ref().map(|o|o.id.clone())).collect();
    let engines=hooks.iter().filter(|h|matches!(hook_code(&h.state),2|3)).map(|h|h.id.clone()).collect();
    let (catalog,skipped,unavailable)=match read_catalog_prioritized(roots,&mut service.catalog_cache,&keep,&engines) {
        Ok(c)=>c,Err(e)=>{service.catalog_cache.clear();service.error=Some(e);service.selected=None;return;}
    };
    service.catalog_notice=(skipped>0).then(||format!("有 {skipped} 个会话文件暂不可读，其余会话可正常使用。"));
    service.sources = catalog.iter().map(|(s,_)|s.clone()).collect();
    let old = service.prefs.clone();
    // 兼容旧配置中的手动选择，统一恢复自动识别；不要求用户发消息或选目录。
    service.prefs.source_manual=false;
    // Keep the current source's last valid activity across incomplete polls.
    // A readable older account is not a switch; genuinely newer activity is.
    service.source_activity_at=service.source_activity_at.max(service.sessions.values().filter(|s|!s.archived).map(|s|s.updated).max().unwrap_or(0));
    if let Some((_,records))=catalog.iter().find(|(s,_)|Some(&s.id)==service.prefs.source.as_ref()) {
        service.source_activity_at=service.source_activity_at.max(source_activity(records,hooks,now).1);
    }
    let incomplete=service.prefs.source.as_ref().is_some_and(|id|
        unavailable.contains_key(id) || (skipped>0 && !catalog.iter().any(|(s,_)|&s.id==id)));
    if service.migrate_activity {
        service.activity.source_baseline=catalog.iter().filter(|(s,_)|Some(&s.id)!=service.prefs.source.as_ref())
            .map(|(s,records)|(s.id.clone(),source_activity(records,hooks,now).1)).collect();
    }
    if let Some(source)=automatic_source(&catalog,hooks,service.prefs.source.as_deref(),now) {
        let newer=service.source_activity_at>0 && catalog.iter().find(|(s,_)|s.id==source)
            .is_some_and(|(_,records)|source_activity(records,hooks,now).1>service.source_activity_at);
        let current_readable=catalog.iter().any(|(s,records)|Some(&s.id)==service.prefs.source.as_ref() && records.iter().any(|m|!m.is_archived));
        let changed=service.activity.source_baseline.get(&source).is_none_or(|baseline|catalog.iter().find(|(s,_)|s.id==source).is_some_and(|(_,r)|source_activity(r,hooks,now).1>*baseline));
        if (newer && changed) || (!incomplete && (!current_readable || service.prefs.source.as_ref()==Some(&source))) {
            service.adopt_source(source);service.prefs.source_verified=true;
        }
    }
    service.catalog_unavailable=service.prefs.source.as_ref().and_then(|id|unavailable.get(id)).cloned().unwrap_or_default();
    if let Err(e)=service.persist(old) { service.error=Some(e);return; }
    let Some((_,records)) = catalog.into_iter().find(|(s,_)|Some(&s.id)==service.prefs.source.as_ref()) else {
        service.error=Some("未找到桌面 Code 会话，请在 Claude 中新建一个本地会话".into());
        service.selected=None;return;
    };
    // 当前已选来源所属 userData 的日志；其他来源的 ID 不能点亮本组按键。
    let log=roots.iter().find(|root|service.catalog_cache.keys().any(|p|p.starts_with(root) && p.parent().is_some_and(|d|Some(source_id(d))==service.prefs.source)))
        .and_then(|root|root.parent()).map(|dir|focus_log_path(dir,cfg!(target_os="macos")));
    service.focus.set_path(log);
    if running {service.focus.poll(now);} else {service.focus.reset();}
    service.reconcile(records,hooks,running,foreground,now);
}
pub fn start(app: tauri::AppHandle) {
    std::thread::spawn(move || {
        if let Ok(mut service)=app.state::<crate::State>().claude_sessions.lock() {service.wakeup=Some(std::thread::current());}
        let mut was_running = false;
        let mut last_diagnostic=String::new();
        while !app.state::<crate::State>().stop.load(std::sync::atomic::Ordering::Relaxed) {
            let mut interval=Duration::from_millis(800);
            let state=app.state::<crate::State>();
            let running=crate::platform::claude_running();
            let hooks = state.claude.lock().ok().and_then(|i| i.server.as_ref().map(|s| s.hub.clone())).and_then(|hub| {
                let mut hub=hub.lock().ok()?;
                hub.set_wakeup(std::thread::current());
                if was_running && !running { hub.invalidate_sessions(); }
                Some(hub.snapshot().sessions)
            }).unwrap_or_default();
            was_running=running;
            if let Ok(home)=app.path().home_dir() {
                let roots=discover_roots(&home);
                let foreground=crate::platform::foreground().is_some_and(|p|crate::platform::matches("claude-desktop",&p));
                if let Ok(mut service)=state.claude_sessions.lock() {
                    refresh(&mut service,&roots,&hooks,running,foreground,crate::workbuddy::now_ms());
                    interval=Duration::from_millis(if service.opening.is_some() {75} else if foreground {200} else {800});
                    // 故障定位只记录标识、状态帧和来源，不写会话正文、标题、项目路径或凭据。
                    let (frame,selected)=service.frame();
                    let diagnostic=serde_json::json!({"pid":std::process::id(),"running":running,"enabled":service.prefs.enabled,"source":service.prefs.source,"sources":service.sources,"error":service.error,"frame":frame,"selected":selected,"opening":service.opening.as_ref().map(|o|&o.id),"notice":service.notice,"slots":service.prefs.slots.iter().map(|b| {
                        let observation=b.id.as_ref().and_then(|id|service.turns.get(id));
                        serde_json::json!({"id":b.id,"code":b.id.as_ref().and_then(|id|service.sessions.get(id)).map(|s|s.code),
                            "completedTurns":observation.and_then(|o|o.count),
                            "liveCompletion":observation.and_then(|o|o.live.as_ref()).map(|c|serde_json::json!({"stoppedAtMs":c.stopped_at,"observedAtMs":c.observed_at,"read":c.read})),
                            "completion":observation.and_then(|o|o.completion.as_ref()).map(|c|serde_json::json!({"userFrameAtMs":c.user_frame_at,"observedAtMs":c.observed_at,"read":c.read}))})
                    }).collect::<Vec<_>>(),"hookSessions":hooks.iter().map(|h|serde_json::json!({"id":h.id,"state":h.state,"updated":h.updated})).collect::<Vec<_>>()});
                    let fingerprint=diagnostic.to_string();
                    if fingerprint!=last_diagnostic {
                        let mut record=diagnostic;record["updatedAtMs"]=serde_json::json!(crate::workbuddy::now_ms());
                        record["openConfirmedAfterMs"]=serde_json::json!(service.open_confirmed_after_ms);
                        record["focusSignal"]=serde_json::json!(if service.focus.current().is_some() {"claude-focus-log"} else {"metadata"});
                        if crate::workbuddy::write_json(&service.path.with_file_name("claude-session-status.json"),&record).is_ok() {last_diagnostic=fingerprint;}
                    }
                }
            }
            // 实体键发起跳转时立即唤醒；打开期间短轮询，确认后恢复前台/后台节奏。
            std::thread::park_timeout(interval);
        }
    });
}
pub fn open(app: &tauri::AppHandle, index: usize, id: &str) -> Result<(), String> {
    open_guarded(app,index,id,None)
}
pub(crate) fn open_guarded(app:&tauri::AppHandle,index:usize,id:&str,route:Option<(u32,u64)>)->Result<(),String> {
    let state=app.state::<crate::State>();
    let url=state.claude_sessions.lock().map_err(|_|"会话服务不可用")?.begin_open(index,id,crate::workbuddy::now_ms())?;
    // 系统唤起可能等待应用启动，不能阻塞 HID 心跳、松键和电量轮询。
    let app=app.clone();let id=id.to_owned();
    tauri::async_runtime::spawn_blocking(move|| {
        if route.is_some_and(|(epoch,generation)| !crate::platform::claude_running() || !app.state::<crate::layers::Service>().live(epoch,generation)) {
            if let Ok(mut service)=app.state::<crate::State>().claude_sessions.lock(){service.open_failed(&id,"应用未运行或已切换到其他层".into());}
            return;
        }
        if let Err(e)=crate::platform::open_claude_session(&url) {
            if let Ok(mut service)=app.state::<crate::State>().claude_sessions.lock() {service.open_failed(&id,e);}
        }
    });
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    fn meta(i:u64) -> Metadata { Metadata {session_id:format!("local_{i}"),cli_session_id:Some(format!("engine-{i}")),title:Some(format!("对话 {i}")),cwd:"C:/同一项目".into(),created_at:i,last_activity_at:i,last_focused_at:0,completed_turns:None,latest_user_frame_at:0,is_archived:false} }
    fn hook(i:u64,state:&str)->crate::claude::Session {crate::claude::Session{id:format!("engine-{i}"),label:"同一项目".into(),state:state.into(),running:state=="正在处理",updated:i,active_turn:None,completed_turn:None}}
    fn ids(s:&Service)->Vec<Option<String>> {s.prefs.slots.iter().map(|s|s.id.clone()).collect()}
    fn service()->(tempfile::TempDir,Service) {let dir=tempfile::tempdir().unwrap();let s=Service::open(dir.path());(dir,s)}
    #[test]
    fn layered_focus_replaces_only_an_idle_slot_and_background_activity_does_not_move_keys() {
        let dir=tempfile::tempdir().unwrap();let mut service=Service::open_layered(dir.path());
        let mut records=(1..=7).map(meta).collect::<Vec<_>>();
        service.reconcile(records.clone(),&[],true,true,100);
        assert!(service.snapshot().stable_slots);
        assert_eq!(ids(&service)[0].as_deref(),Some("local_7"));
        let before=ids(&service);
        records[0].last_activity_at=101;
        let hooks=[hook(2,"正在处理"),hook(3,"等待批准")];
        service.reconcile(records.clone(),&hooks,true,false,102);
        assert_eq!(ids(&service),before);
        records[0].last_focused_at=103;
        service.reconcile(records.clone(),&hooks,true,true,104);
        let mut expected=before;expected[3]=Some("local_1".into());
        assert_eq!(ids(&service),expected);
        records[3].last_activity_at=105;
        service.reconcile(records.clone(),&[],true,false,106);
        service.reconcile(records,&[],true,true,107);
        assert_eq!(ids(&service),expected);
    }
    #[test]
    fn layered_completion_requires_paired_hook_and_unambiguous_desktop_session() {
        let dir=tempfile::tempdir().unwrap();let mut service=Service::open_layered(dir.path());
        let mut h=hook(1,"本轮已结束");
        service.reconcile(vec![meta(1)],&[h.clone()],true,false,100);
        assert_eq!(service.completed_at(),0);
        h.completed_turn=Some(crate::claude::CompletedTurn{id:"turn".into(),stopped_at:103});
        let mut duplicate=meta(2);duplicate.cli_session_id=Some("engine-1".into());
        service.reconcile(vec![meta(1),duplicate],&[h.clone()],true,false,105);
        assert_eq!(service.completed_at(),0);
        service.reconcile(vec![meta(1)],&[h],true,false,110);
        assert_eq!(service.completed_at(),103);
    }
    #[test] fn hook_activity_survives_restart_without_restoring_stale_lights() {
        let (dir,mut s)=service();let records:Vec<_>=(1..=7).map(meta).collect();
        // Mac 现场：绑定会话 metadata 较旧，但 SessionEnd Hook 比候补更新。
        let mut h=hook(1,"本轮已结束");h.updated=100;
        s.reconcile(records.clone(),&[h],true,false,101);let before=ids(&s);
        assert!(before.contains(&Some("local_1".into())));
        for _ in 0..3 {
            s=Service::open(dir.path());
            for _ in 0..3 {s.reconcile(records.clone(),&[],true,false,102);assert_eq!(ids(&s),before);}
            assert_eq!(s.sessions["local_1"].updated,100);
            assert_eq!(s.sessions["local_1"].code,6,"不恢复旧的忙碌/完成灯状态");
        }
        let mut newer=records;newer[1].last_activity_at=200;
        s.reconcile(newer,&[],true,false,201);
        assert!(ids(&s).contains(&Some("local_2".into())));
        assert_eq!(before.iter().zip(ids(&s)).filter(|(a,b)|*a!=b).count(),1);
    }
    #[test] fn legacy_or_invalid_checkpoint_keeps_bindings_until_genuine_new_activity() {
        for mode in ["missing","corrupt","mismatched"] {
            let (dir,mut s)=service();s.reconcile((1..=6).map(meta).collect(),&[],true,false,100);
            let before=ids(&s);let checkpoint=dir.path().join("claude-session-activity.json");
            match mode {
                "missing"=>fs::remove_file(&checkpoint).unwrap(),
                "corrupt"=>fs::write(&checkpoint,b"{").unwrap(),
                _=>{let mut c=s.activity.clone();c.source=Some("other-account".into());crate::workbuddy::write_json(&checkpoint,&c).unwrap();}
            }
            let mut records:Vec<_>=(1..=7).map(meta).collect();
            for _ in 0..3 {s=Service::open(dir.path());s.reconcile(records.clone(),&[],true,false,101);assert_eq!(ids(&s),before, "{mode}");}
            records[6].last_focused_at=200;s.reconcile(records,&[],true,false,201);
            assert!(ids(&s).contains(&Some("local_7".into())));
            assert_eq!(before.iter().zip(ids(&s)).filter(|(a,b)|*a!=b).count(),1);
        }
    }
    #[test] fn restart_does_not_admit_old_pending_candidate_when_live_protection_disappears() {
        let (dir,mut s)=service();let hooks:Vec<_>=(1..=6).map(|i|hook(i,"正在处理")).collect();
        s.reconcile((1..=6).map(meta).collect(),&hooks,true,false,100);let before=ids(&s);
        let mut records:Vec<_>=(1..=7).map(meta).collect();s.reconcile(records.clone(),&hooks,true,false,101);
        assert_eq!(s.prefs.pending,vec!["local_7"]);
        let mut restored=Service::open(dir.path());
        for _ in 0..3 {restored.reconcile(records.clone(),&[],true,false,102);assert_eq!(ids(&restored),before);}
        records[6].last_focused_at=200;restored.reconcile(records,&[],true,false,201);
        assert!(ids(&restored).contains(&Some("local_7".into())));
    }
    #[test] fn checkpoint_is_bounded_and_legacy_preferences_format_is_unchanged() {
        let (dir,mut s)=service();s.reconcile((1..=7).map(meta).collect(),&[],true,false,100);
        s.reconcile((1..=6).map(meta).collect(),&[],true,false,101);
        assert!(!s.activity.activity.contains_key("local_7"));
        let prefs:serde_json::Value=serde_json::from_slice(&fs::read(dir.path().join("claude-session-slots.json")).unwrap()).unwrap();
        assert_eq!(prefs.as_object().unwrap().keys().map(String::as_str).collect::<BTreeSet<_>>(),
            ["enabled","source","sourceManual","sourceVerified","slots","seen","pending"].into_iter().collect());
        let checkpoint=fs::read(dir.path().join("claude-session-activity.json")).unwrap();
        s.reconcile((1..=6).map(meta).collect(),&[],true,false,102);
        assert_eq!(checkpoint,fs::read(dir.path().join("claude-session-activity.json")).unwrap());
    }
    #[test] fn failed_checkpoint_write_migrates_safely_on_restart() {
        let (dir,mut s)=service();fs::create_dir(dir.path().join("claude-session-activity.json")).unwrap();
        s.reconcile((1..=6).map(meta).collect(),&[],true,false,100);let before=ids(&s);
        assert!(s.snapshot().notice.unwrap().contains("未能保存"));
        let mut restored=Service::open(dir.path());restored.reconcile((1..=7).map(meta).collect(),&[],true,false,101);
        assert_eq!(ids(&restored),before);
    }
    #[test] fn focus_log_path_matches_platform_and_preserves_third_party_profile() {
        assert_eq!(focus_log_path(Path::new("/Users/test/Library/Application Support/Claude-3p"),true),PathBuf::from("/Users/test/Library/Logs/Claude-3p/main.log"));
        assert_eq!(focus_log_path(Path::new("C:/Users/test/AppData/Local/Claude-3p"),false),PathBuf::from("C:/Users/test/AppData/Local/Claude-3p/logs/main.log"));
    }
    #[test] fn immediate_cancel_after_switch_uses_new_focus_receipt_without_waiting_for_metadata() {
        use std::io::Write;
        let (dir,mut s)=service();let mut one=meta(1);one.last_focused_at=100;
        s.reconcile(vec![one,meta(2)],&[hook(1,"正在处理"),hook(2,"正在处理")],true,true,101);
        let log=dir.path().join("main.log");fs::write(&log,"").unwrap();s.focus.set_path(Some(log.clone()));s.focus.poll(102);
        s.opening=Some(Opening{id:"local_2".into(),focused_at:0,deadline:1000,focus_sequence:s.focus.sequence()});
        assert!(s.selected_engine_for_interrupt().is_none());
        let append=|id:&str|{writeln!(fs::OpenOptions::new().append(true).open(&log).unwrap(),"2026-11-04 00:00:00 [info] [CCD] LocalSessions.setFocusedSession: sessionId={id}").unwrap();};
        append("local_2");
        assert_eq!(s.selected_engine_for_interrupt().map(|t|t.2).as_deref(),Some("engine-2"));
        assert!(s.opening.is_none());
        append("null");assert!(s.selected_engine_for_interrupt().is_none());
        append("local_other-account");assert!(s.selected_engine_for_interrupt().is_none());
        append("local_1");assert_eq!(s.selected_engine_for_interrupt().map(|t|t.2).as_deref(),Some("engine-1"));
        // 再次打开同一个目标时，之前的同 ID 焦点也不能冒充本次确认。
        s.opening=Some(Opening{id:"local_1".into(),focused_at:100,deadline:1000,focus_sequence:s.focus.sequence()});
        assert!(s.selected_engine_for_interrupt().is_none());
    }
    #[test] fn cancellation_target_is_selected_unique_engine_not_any_running_session() {
        let (_dir,mut s)=service();let mut one=meta(1);one.last_focused_at=100;
        let two=meta(2);let hooks=vec![hook(1,"正在处理"),hook(2,"正在处理")];
        s.reconcile(vec![one.clone(),two.clone()],&hooks,true,true,101);
        assert_eq!(s.selected_engine_for_interrupt().map(|t|t.2).as_deref(),Some("engine-1"));
        s.reconcile(vec![one.clone(),two.clone()],&hooks,true,false,102);
        assert!(s.selected_engine_for_interrupt().is_none());
        let mut duplicate=two.clone();duplicate.cli_session_id=one.cli_session_id.clone();
        s.reconcile(vec![one.clone(),duplicate],&hooks,true,true,103);
        assert!(s.selected_engine_for_interrupt().is_none());
        s.reconcile(vec![one,two],&hooks,true,true,104);
        s.opening=Some(Opening{id:"local_2".into(),focused_at:0,deadline:1000,focus_sequence:0});
        assert!(s.selected_engine_for_interrupt().is_none());
        s.opening=None;s.error=Some("读取失败".into());assert!(s.selected_engine_for_interrupt().is_none());
    }
    #[test] fn seventh_replaces_only_oldest_and_never_bounces_back() {
        let (_d,mut s)=service();s.reconcile((1..=6).map(meta).collect(),&[],true,false,100);
        let before=ids(&s);s.reconcile((1..=7).map(meta).collect(),&[],true,false,101);
        let after=ids(&s);assert_eq!(before.iter().zip(&after).filter(|(a,b)|a!=b).count(),1);
        assert_eq!(after[5].as_deref(),Some("local_7"));assert!(!after.contains(&Some("local_1".into())));
        for _ in 0..20{s.reconcile((1..=7).map(meta).collect(),&[],true,false,102);assert_eq!(ids(&s),after);}
    }
    #[test] fn empty_slot_before_eviction_and_initial_recent_six() {
        let (_d,mut s)=service();s.reconcile(vec![meta(1),meta(2)],&[],true,false,100);
        let before=ids(&s);s.reconcile(vec![meta(1),meta(2),meta(3)],&[],true,false,101);
        assert_eq!(&ids(&s)[..2],&before[..2]);assert_eq!(s.prefs.slots[2].id.as_deref(),Some("local_3"));
        let (_d,mut fresh)=service();fresh.reconcile((1..=12).map(meta).collect(),&[],true,false,100);
        assert_eq!(ids(&fresh), (7..=12).rev().map(|n|Some(format!("local_{n}"))).collect::<Vec<_>>());
    }
    #[test] fn busy_attention_pinned_selected_and_opening_are_protected() {
        let (_d,mut s)=service();let mut records:Vec<_>=(1..=6).map(meta).collect();records[2].last_focused_at=100;
        let hooks=vec![hook(1,"正在处理"),hook(2,"等待批准")];
        s.reconcile(records.clone(),&hooks,true,true,100);
        let pinned=s.prefs.slots.iter().position(|b|b.id.as_deref()==Some("local_4")).unwrap();
        let opening=s.prefs.slots.iter().position(|b|b.id.as_deref()==Some("local_5")).unwrap();
        s.change(s.revision,Some(pinned),Some("local_4".into()),true,None,None).unwrap();
        s.begin_open(opening,"local_5",101).unwrap();records.push(meta(7));
        s.reconcile(records,&hooks,true,true,102);
        assert!(ids(&s).contains(&Some("local_7".into())));assert!(!ids(&s).contains(&Some("local_6".into())));
        for i in 1..=5{assert!(ids(&s).contains(&Some(format!("local_{i}"))));}
    }
    #[test] fn full_busy_queue_admits_after_completion_without_moving_others() {
        let (_d,mut s)=service();let mut hooks:Vec<_>=(1..=6).map(|i|hook(i,"正在处理")).collect();
        s.reconcile((1..=6).map(meta).collect(),&hooks,true,false,100);let before=ids(&s);
        s.reconcile((1..=7).map(meta).collect(),&hooks,true,false,101);assert_eq!(ids(&s),before);assert_eq!(s.prefs.pending,vec!["local_7"]);
        hooks[2]=hook(3,"本轮已结束");s.reconcile((1..=7).map(meta).collect(),&hooks,true,false,102);
        assert!(s.prefs.pending.is_empty());assert_eq!(ids(&s).iter().zip(before).filter(|(a,b)|a!=&b).count(),1);
    }
    #[test] fn pins_persist_and_duplicate_or_stale_binding_is_rejected() {
        let (d,mut s)=service();s.reconcile((1..=3).map(meta).collect(),&[],true,false,100);
        let revision=s.revision;s.change(revision,Some(0),Some("local_3".into()),true,None,None).unwrap();
        assert!(s.change(revision,Some(0),None,false,None,None).is_err());
        assert!(s.change(s.revision,Some(1),Some("local_3".into()),false,None,None).is_err());
        let mut restored=Service::open(d.path());assert_eq!(restored.prefs,s.prefs);
        restored.reconcile((1..=8).map(meta).collect(),&[],true,false,200);assert_eq!(restored.prefs.slots[0].id.as_deref(),Some("local_3"));
    }
    #[test] fn archived_unpinned_clears_but_pinned_placeholder_is_preserved() {
        let (_d,mut s)=service();s.reconcile(vec![meta(1),meta(2)],&[],true,false,100);
        s.change(s.revision,Some(0),Some("local_2".into()),true,None,None).unwrap();
        let mut a=meta(1);a.is_archived=true;let mut b=meta(2);b.is_archived=true;
        s.reconcile(vec![a,b],&[],true,false,101);assert!(s.prefs.slots[1].id.is_none());assert_eq!(s.prefs.slots[0].id.as_deref(),Some("local_2"));
        assert!(s.begin_open(0,"local_2",101).is_err());assert_eq!(s.frame().0,"000000");
    }
    #[test] fn deleted_session_backfills_most_recent_known_session_without_moving_other_keys() {
        let (dir,mut s)=service();s.reconcile((1..=8).map(meta).collect(),&[],true,false,100);
        let before=ids(&s);assert_eq!(before[0].as_deref(),Some("local_8"));
        // 重启后仍要候补此前已见过、未在六键上的会话。
        let mut s=Service::open(dir.path());
        s.reconcile((1..=7).map(meta).collect(),&[],true,false,101);
        assert_eq!(s.prefs.slots[0].id.as_deref(),Some("local_2"));assert_eq!(&ids(&s)[1..],&before[1..]);
        let after=ids(&s);
        for _ in 0..5{s.reconcile((1..=7).map(meta).collect(),&[],true,false,102);assert_eq!(ids(&s),after);}
    }
    #[test] fn backfill_skips_archived_and_pinned_placeholders_and_prefers_new_pending() {
        let (_d,mut s)=service();s.reconcile((1..=9).map(meta).collect(),&[],true,false,100);
        s.change(s.revision,Some(0),Some("local_9".into()),true,None,None).unwrap();
        let mut records:Vec<_>=(1..=10).map(meta).collect();
        for m in &mut records {if ["local_9","local_8","local_7","local_3"].contains(&m.session_id.as_str()){m.is_archived=true;}}
        s.reconcile(records,&[],true,false,101);
        assert_eq!(ids(&s),vec![Some("local_9".into()),Some("local_10".into()),Some("local_2".into()),Some("local_6".into()),Some("local_5".into()),Some("local_4".into())]);
        assert_eq!(s.frame().0,"066666");
    }
    #[test] fn unavailable_backfill_leaves_empty_and_disabled_mode_does_not_assign() {
        let (_d,mut s)=service();s.reconcile((1..=7).map(meta).collect(),&[],true,false,100);
        s.change(s.revision,None,None,false,Some(false),None).unwrap();
        s.reconcile((1..=6).map(meta).collect(),&[],true,false,101);assert!(s.prefs.slots[0].id.is_none());
        s.change(s.revision,None,None,false,Some(true),None).unwrap();
        s.reconcile((2..=6).map(meta).collect(),&[],true,false,102);assert!(s.prefs.slots[0].id.is_none());
        s.reconcile((1..=6).map(meta).collect(),&[],true,false,103);assert_eq!(s.prefs.slots[0].id.as_deref(),Some("local_1"));
    }
    #[test] fn same_project_uses_engine_id_not_title_and_ambiguous_ids_stay_unknown() {
        let (_d,mut s)=service();let hooks=vec![hook(1,"正在处理"),hook(2,"等待批准")];
        s.reconcile(vec![meta(1),meta(2)],&hooks,true,false,100);assert_eq!(s.frame().0,"320000");
        let mut changed=meta(2);changed.cli_session_id=Some("engine-1".into());
        s.reconcile(vec![meta(1),changed],&hooks,true,false,101);assert_eq!(s.frame().0,"000000");assert!(!s.sessions["local_1"].mapped);
    }
    #[test] fn six_state_frame_and_foreground_selection_are_independent() {
        let (_d,mut s)=service();let mut data:Vec<_>=(1..=6).map(meta).collect();data[1].last_focused_at=20;
        let hooks=vec![hook(1,"已连接"),hook(2,"正在处理"),hook(3,"等待批准"),hook(4,"发生错误"),hook(5,"本轮已结束")];
        s.reconcile(data.clone(),&hooks,true,true,100);assert_eq!(s.frame(),("266531".into(),1));
        s.reconcile(data.clone(),&hooks,true,false,101);assert_eq!(s.frame(),("266531".into(),0));
        s.reconcile(data,&hooks,false,false,102);assert_eq!(s.frame(),("000000".into(),0));
    }
    #[test] fn opening_requires_new_focus_evidence_and_times_out_honestly() {
        let (_d,mut s)=service();let mut m=meta(1);m.last_focused_at=5;
        s.reconcile(vec![m.clone()],&[],true,false,100);assert_eq!(s.begin_open(0,"local_1",100).unwrap(),"claude://claude.ai/epitaxy/local_1");
        s.reconcile(vec![m.clone()],&[],true,true,101);assert!(s.opening.is_some());
        m.last_focused_at=102;s.reconcile(vec![m.clone()],&[],true,true,103);assert!(s.opening.is_none());assert_eq!(s.notice.as_deref(),Some("已打开对应会话"));
        s.begin_open(0,"local_1",200).unwrap();s.reconcile(vec![m],&[],true,true,8200);assert!(s.notice.as_ref().unwrap().contains("未确认"));
        assert!(s.begin_open(0,"local_2",8300).is_err());
    }
    #[test] fn restart_keeps_bound_sessions_white_without_fabricating_live_events() {
        let (dir,mut s)=service();let mut m=meta(1);m.last_focused_at=50;
        s.reconcile(vec![m.clone()],&[],true,true,100);
        assert_eq!(s.frame(),("600000".into(),1));
        assert!(s.sessions["local_1"].state.contains("待同步"));
        let mut restarted=Service::open(dir.path());
        restarted.reconcile(vec![m.clone()],&[],true,false,200);
        assert_eq!(restarted.frame(),("600000".into(),0));
        restarted.reconcile(vec![m.clone()],&[],false,false,201);
        assert_eq!(restarted.frame(),("000000".into(),0));
        m.is_archived=true;restarted.reconcile(vec![m],&[],true,true,202);
        assert_eq!(restarted.frame(),("000000".into(),0));
    }
    #[test] fn confirmed_end_is_green_until_viewed_and_live_states_take_priority() {
        let (_dir,mut s)=service();let mut m=meta(1);m.completed_turns=Some(1);
        s.reconcile(vec![m.clone()],&[],true,false,10000);
        m.latest_user_frame_at=10100;
        let mut h=hook(1,"正在处理");h.updated=10100;
        s.reconcile(vec![m.clone()],&[h.clone()],true,false,10200);
        assert_eq!(s.frame().0,"200000");
        h.state="本轮已结束".into();h.updated=10300;
        s.reconcile(vec![m.clone()],&[h.clone()],true,false,10400);
        assert_eq!(s.frame().0,"600000"); // 单独 Stop 不算完成证据。
        m.completed_turns=Some(2);
        s.reconcile(vec![m.clone()],&[h.clone()],true,false,10500);
        assert_eq!(s.frame().0,"400000"); // 元数据延迟落盘后才确认。
        m.last_focused_at=10600;
        s.reconcile(vec![m.clone()],&[h.clone()],true,true,10700);
        assert_eq!(s.frame(),("100000".into(),1));
        s.reconcile(vec![m.clone()],&[h.clone()],true,false,10800);
        assert_eq!(s.frame().0,"100000"); // 切走不重新变绿。
        for (state,code) in [("等待批准","300000"),("发生错误","500000"),("正在处理","200000")] {
            h.state=state.into();h.updated+=100;
            s.reconcile(vec![m.clone()],&[h.clone()],true,true,10900);
            assert_eq!(s.frame().0,code);
        }
        m.latest_user_frame_at=12000;h.state="本轮已结束".into();
        s.reconcile(vec![m.clone()],&[h.clone()],true,false,12100);
        assert_eq!(s.frame().0,"600000"); // 旧 Stop 不能确认新请求。
        let (_other,mut restarted)=service();
        restarted.reconcile(vec![m],&[h],true,false,12200);
        assert_eq!(restarted.frame().0,"600000"); // 重启不重放旧完成绿。
    }
    #[test] fn completion_counter_before_stop_and_engine_change_are_handled() {
        let (_dir,mut s)=service();let mut m=meta(1);m.completed_turns=Some(0);
        s.reconcile(vec![m.clone()],&[],true,false,10000);
        m.completed_turns=Some(1);m.latest_user_frame_at=10100;
        let mut h=hook(1,"正在处理");h.updated=10100;
        s.reconcile(vec![m.clone()],&[h.clone()],true,false,10200);
        assert_eq!(s.frame().0,"200000");
        h.state="本轮已结束".into();h.updated=10300;
        s.reconcile(vec![m.clone()],&[h.clone()],true,false,10400);
        assert_eq!(s.frame().0,"400000");
        m.cli_session_id=Some("new-engine".into());h.id="new-engine".into();
        s.reconcile(vec![m],&[h],true,false,10500);
        assert_eq!(s.frame().0,"600000");
    }
    #[test] fn live_completion_is_green_before_disk_update_and_late_count_keeps_read() {
        let (_dir,mut s)=service();let mut m=meta(1);m.completed_turns=Some(4);m.latest_user_frame_at=10100;
        s.reconcile(vec![m.clone()],&[],true,false,10100);
        let mut h=hook(1,"本轮已结束");h.updated=11000;
        h.completed_turn=Some(crate::claude::CompletedTurn{id:"turn-one".into(),stopped_at:11000});
        s.reconcile(vec![m.clone()],&[h.clone()],true,false,11020);
        assert_eq!(s.frame().0,"400000");assert_eq!(s.turns[&m.session_id].count,Some(4));
        m.last_focused_at=11100;
        s.reconcile(vec![m.clone()],&[h.clone()],true,true,11120);
        assert_eq!(s.frame(),("100000".into(),1));
        m.completed_turns=Some(5);
        s.reconcile(vec![m.clone()],&[h.clone()],true,false,15000);
        assert_eq!(s.frame().0,"100000");
        h.updated=16000; // 重复结束通知不能把已读变回未读。
        s.reconcile(vec![m.clone()],&[h.clone()],true,false,16020);assert_eq!(s.frame().0,"100000");
        m.latest_user_frame_at=17000;
        s.reconcile(vec![m.clone()],&[h.clone()],true,false,17020);assert_eq!(s.frame().0,"600000");
        h.updated=18000;h.completed_turn=Some(crate::claude::CompletedTurn{id:"turn-two".into(),stopped_at:18000});
        s.reconcile(vec![m],&[h],true,false,18020);assert_eq!(s.frame().0,"400000");
    }
    #[test] fn real_hook_pair_reaches_frame_without_completion_metadata() {
        let (_dir,mut s)=service();let m=meta(1);let mut hub=crate::claude::Hub::default();hub.heartbeat();
        let send=|hub:&mut crate::claude::Hub,name:&str|{hub.accept(&crate::claude::Event{event:name.into(),session:"engine-1".into(),id:uuid::Uuid::new_v4().simple().to_string(),label:String::new(),tool:String::new(),notification:String::new(),stop_active:false});};
        send(&mut hub,"UserPromptSubmit");s.reconcile(vec![m.clone()],&hub.snapshot().sessions,true,false,100);
        assert_eq!(s.frame().0,"200000");hub.drain();
        send(&mut hub,"Stop");s.reconcile(vec![m.clone()],&hub.snapshot().sessions,true,false,101);
        assert_eq!(s.frame().0,"400000");assert_eq!(hub.drain(),vec![1]);
        let mut duplicate=meta(2);duplicate.cli_session_id=m.cli_session_id.clone();
        s.reconcile(vec![m.clone(),duplicate],&hub.snapshot().sessions,true,false,102);
        assert_eq!(s.sessions[&m.session_id].code,0);
        send(&mut hub,"UserPromptSubmit");send(&mut hub,"StopFailure");
        s.reconcile(vec![m.clone()],&hub.snapshot().sessions,true,false,103);assert_eq!(s.sessions[&m.session_id].code,5);
        let mut other=m;other.cli_session_id=Some("different-engine".into());
        s.reconcile(vec![other.clone()],&hub.snapshot().sessions,true,false,104);assert_eq!(s.sessions[&other.session_id].code,6);
    }
    #[test] fn completion_delayed_metadata_does_not_expire_while_polling() {
        let (_dir,mut s)=service();let mut m=meta(1);m.completed_turns=Some(1);m.latest_user_frame_at=10100;
        let mut h=hook(1,"正在处理");h.updated=10100;
        s.reconcile(vec![m.clone()],&[h.clone()],true,false,10200);
        h.state="本轮已结束".into();h.updated=11000;
        for now in [11100,12000,14000,16000] {
            s.reconcile(vec![m.clone()],&[h.clone()],true,false,now);
            assert_eq!(s.frame().0,"600000");
        }
        m.completed_turns=Some(2);
        s.reconcile(vec![m.clone()],&[h.clone()],true,false,16200);
        assert_eq!(s.frame().0,"400000");
        s.reconcile(vec![m.clone()],&[h.clone()],true,false,30000);
        assert_eq!(s.frame().0,"400000");
        m.last_focused_at=30100;
        s.reconcile(vec![m],&[h],true,true,30200);
        assert_eq!(s.frame(),("100000".into(),1));
    }
    #[test] fn completion_for_previous_turn_cannot_confirm_a_new_turn() {
        let (_dir,mut s)=service();let mut m=meta(1);m.completed_turns=Some(0);m.latest_user_frame_at=10100;
        s.reconcile(vec![m.clone()],&[],true,false,10100);
        let mut h=hook(1,"本轮已结束");h.updated=10200;m.completed_turns=Some(1);
        s.reconcile(vec![m.clone()],&[h.clone()],true,false,10300);
        assert_eq!(s.frame().0,"400000");
        m.latest_user_frame_at=10400;h.state="正在处理".into();h.updated=10400;
        s.reconcile(vec![m.clone()],&[h.clone()],true,false,10500);
        h.state="本轮已结束".into();h.updated=10600;
        s.reconcile(vec![m.clone()],&[h.clone()],true,false,10700);
        assert_eq!(s.frame().0,"600000");
        m.completed_turns=Some(2);
        s.reconcile(vec![m],&[h],true,false,10800);
        assert_eq!(s.frame().0,"400000");
    }
    #[test] fn session_urls_cannot_inject_options_routes_or_commands() {
        for id in ["", "abc", "local_", "local_1&session=last", "local_../x", "local_1\n", "local_a b", "local_';cmd"] {assert!(session_url(id).is_err(),"{id}");}
        assert!(session_url("local_123-abc").is_ok());
    }
    #[test] fn local_session_links_reject_other_routes_and_encoded_suffixes() {
        let id="local_12345678-1234-1234-1234-123456789abc";
        assert_eq!(session_id_from_url(&session_url(id).unwrap()),Some(id));
        for url in [
            "claude://code/continue?session=local_1",
            "https://claude.ai/epitaxy/local_1",
            "claude://claude.ai/epitaxy/local_1?session=local_2",
            "claude://claude.ai/epitaxy/local_1#fragment",
            "claude://claude.ai/epitaxy/local_1/../local_2",
            "claude://claude.ai/epitaxy/local_%2f",
            "claude://claude.ai/epitaxy/local_1\\other",
            "claude://claude.ai/epitaxy/local_1\n",
        ] {assert!(session_id_from_url(url).is_none(),"{url}");}
    }
    #[test] fn recently_viewed_session_stays_recent_when_claude_is_backgrounded() {
        let (_d,mut s)=service();s.reconcile((1..=6).map(meta).collect(),&[],true,false,100);
        let mut data:Vec<_>=(1..=7).map(meta).collect();data[0].last_focused_at=200;
        s.reconcile(data,&[],true,false,201);
        assert!(ids(&s).contains(&Some("local_1".into())));assert!(!ids(&s).contains(&Some("local_2".into())));
        s.begin_open(0,"local_6",202).unwrap();s.begin_open(1,"local_5",203).unwrap();
        s.open_failed("local_6","旧请求失败".into());assert_eq!(s.opening.as_ref().unwrap().id,"local_5");
        s.open_failed("local_5","系统无法打开".into());assert!(s.opening.is_none());assert_eq!(s.notice.as_deref(),Some("系统无法打开"));
    }
    #[test] fn disabled_mode_keeps_bindings_and_can_restore_without_reset() {
        let (_d,mut s)=service();s.reconcile((1..=6).map(meta).collect(),&[],true,false,100);let before=ids(&s);
        s.change(s.revision,None,None,false,Some(false),None).unwrap();s.reconcile((1..=7).map(meta).collect(),&[],true,false,101);assert_eq!(ids(&s),before);
        assert!(s.begin_open(0,"local_6",102).is_err());s.change(s.revision,None,None,false,Some(true),None).unwrap();
        s.reconcile((1..=7).map(meta).collect(),&[],true,false,103);assert_eq!(s.prefs.slots[5].id.as_deref(),Some("local_7"));
    }
    #[test] fn corrupt_preferences_are_not_silently_overwritten() {
        let d=tempfile::tempdir().unwrap();let file=d.path().join("claude-session-slots.json");fs::write(&file,b"broken").unwrap();let mut s=Service::open(d.path());
        s.reconcile(vec![meta(1)],&[],true,false,100);assert!(s.snapshot().error.is_some());assert_eq!(fs::read(&file).unwrap(),b"broken");assert!(s.change(0,None,None,false,Some(false),None).is_err());
    }
    fn write_record(root:&Path,i:u64) {fs::create_dir_all(root).unwrap();fs::write(root.join(format!("local_{i}.json")),serde_json::to_vec(&json!({"sessionId":format!("local_{i}"),"cliSessionId":format!("engine-{i}"),"cwd":"C:/项目","title":"会话","lastActivityAt":i,"privateField":"must-not-appear"})).unwrap()).unwrap();}
    #[test] fn metadata_reader_is_bounded_and_does_not_read_transcripts() {
        let d=tempfile::tempdir().unwrap();let root=d.path().join("Claude/claude-code-sessions");let leaf=root.join("org/account");write_record(&leaf,1);
        fs::write(leaf.join("transcript.json"),b"not json; never read").unwrap();fs::write(leaf.join("private.jsonl"),b"private").unwrap();
        let c=read_catalog(&[root.clone()]).unwrap();assert_eq!(c.len(),1);assert_eq!(c[0].1[0].session_id,"local_1");
        let (_d,mut s)=service();refresh(&mut s,&[root.clone()],&[],true,false,100);
        assert!(!serde_json::to_string(&s.snapshot()).unwrap().contains("must-not-appear"));let before=ids(&s);
        fs::write(leaf.join("local_1.json"),b"{").unwrap();refresh(&mut s,&[root],&[],true,false,101);assert_eq!(ids(&s),before);assert!(s.snapshot().error.is_some());assert_eq!(s.frame().0,"000000");
    }
    #[test] fn multiple_accounts_choose_latest_automatically_and_do_not_mix() {
        let d=tempfile::tempdir().unwrap();let root=d.path().join("sessions");write_record(&root.join("org/one"),1);write_record(&root.join("org/two"),2);
        let (_d,mut s)=service();refresh(&mut s,&[root.clone()],&[],true,false,100);assert!(s.snapshot().error.is_none());
        assert_eq!(s.prefs.slots[0].id.as_deref(),Some("local_2"));
        let mut h=hook(1,"正在处理");h.updated=101;refresh(&mut s,&[root],&[h],true,false,102);
        assert_eq!(s.prefs.slots[0].id.as_deref(),Some("local_1"));
        assert_eq!(s.sessions.len(),1);assert_eq!(s.prefs.slots.iter().filter(|b|b.id.is_some()).count(),1);
    }
    #[test] fn cached_catalog_observes_focus_changes_removal_and_rejects_corrupt_files() {
        let d=tempfile::tempdir().unwrap();let root=d.path().join("sessions");let leaf=root.join("org/account");write_record(&leaf,1);
        let (_dir,mut s)=service();refresh(&mut s,&[root.clone()],&[],true,true,100);
        assert_eq!(s.catalog_cache.len(),1);assert_eq!(s.frame().1,0);
        let file=leaf.join("local_1.json");
        let mut record:serde_json::Value=serde_json::from_slice(&fs::read(&file).unwrap()).unwrap();
        record["lastFocusedAt"]=json!(123456);
        fs::write(&file,serde_json::to_vec(&record).unwrap()).unwrap();
        refresh(&mut s,&[root.clone()],&[],true,true,200);
        assert_eq!(s.frame().1,1);assert_eq!(s.sessions["local_1"].focused_at,123456);
        fs::write(&file,b"{").unwrap();refresh(&mut s,&[root.clone()],&[],true,true,300);
        assert!(s.catalog_cache.is_empty());assert_eq!(s.frame(),("000000".into(),0));
        fs::write(&file,serde_json::to_vec(&record).unwrap()).unwrap();refresh(&mut s,&[root.clone()],&[],true,true,400);
        assert_eq!(s.frame().1,1);
        fs::remove_file(file).unwrap();refresh(&mut s,&[root],&[],true,true,500);
        assert!(s.catalog_cache.is_empty());assert_eq!(s.frame().0,"000000");
    }
    #[test] fn opening_wakes_refresh_worker_but_does_not_pretend_selection() {
        let (_dir,mut s)=service();s.reconcile(vec![meta(1)],&[],true,false,100);
        let (ready,worker)=std::sync::mpsc::channel();let (done,received)=std::sync::mpsc::channel();
        let task=std::thread::spawn(move||{ready.send(std::thread::current()).unwrap();std::thread::park_timeout(Duration::from_secs(2));let _=done.send(());});
        s.wakeup=Some(worker.recv().unwrap());s.begin_open(0,"local_1",101).unwrap();
        let woke=received.recv_timeout(Duration::from_millis(500)).is_ok();task.thread().unpark();task.join().unwrap();
        assert!(woke);assert_eq!(s.frame().1,0);assert!(s.opening.is_some());
    }
    #[test] fn live_focus_confirms_without_delayed_metadata_and_rejects_old_or_other_source_ids() {
        use std::io::Write;
        let (dir,mut s)=service();let path=dir.path().join("main.log");fs::write(&path,"").unwrap();
        let append=|id:&str| {writeln!(fs::OpenOptions::new().append(true).open(&path).unwrap(),"2026-10-27 08:00:00 [info] [CCD] LocalSessions.setFocusedSession: sessionId={id}").unwrap();};
        let mut a=meta(1);a.last_focused_at=100;let b=meta(2);let records=vec![a,b];
        s.reconcile(records.clone(),&[],true,true,1000);
        s.focus.set_path(Some(path.clone()));s.focus.poll(1000);
        append("local_2");
        s.begin_open(1,"local_2",1001).unwrap(); // 消费请求前的记录，不当作新收据。
        s.reconcile(records.clone(),&[],true,true,1002);assert!(s.opening.is_some());
        append("null");append("local_2");s.focus.poll(1003);
        s.reconcile(records.clone(),&[],true,true,1004);
        assert_eq!(s.frame().1,2);assert!(s.opening.is_none());assert_eq!(s.open_confirmed_after_ms,Some(3));
        assert_eq!(s.sessions["local_2"].focused_at,0); // 元数据尚未落盘也能确认。
        s.reconcile(records.clone(),&[],true,false,1005);assert_eq!(s.frame().1,0);
        append("local_other-account");s.focus.poll(1006);
        s.reconcile(records.clone(),&[],true,true,1007);assert_eq!(s.frame().1,0);
        append("null");s.focus.poll(1008);
        s.reconcile(records.clone(),&[],true,true,1009);assert_eq!(s.frame().1,0);
        fs::remove_file(path).unwrap();s.focus.poll(1010);
        s.reconcile(records,&[],true,true,1011);assert_eq!(s.frame().1,1); // 不支持日志时回退元数据。
    }
    #[test] fn windows_local_third_party_sessions_are_discovered_alongside_old_msix_cache() {
        let d=tempfile::tempdir().unwrap();let roaming=d.path().join("Roaming");let local=d.path().join("Local");
        let old=local.join("Packages/Claude_test/LocalCache/Roaming/Claude/claude-code-sessions/org/account");
        let current=local.join("Claude-3p/claude-code-sessions/org/account");write_record(&old,1);write_record(&current,2);
        let roots:Vec<_>=windows_data_dirs(Some(&roaming),Some(&local)).into_iter().map(|p|p.join("claude-code-sessions")).filter(|p|p.is_dir()).collect();
        let catalog=read_catalog(&roots).unwrap();assert_eq!(catalog.len(),2);
        let active=catalog.iter().find(|(s,_)|s.label.starts_with("Claude-3p")).unwrap();assert_eq!(active.1[0].session_id,"local_2");
        let (_d,mut s)=service();refresh(&mut s,&roots,&[hook(2,"正在处理")],true,false,100);
        assert!(s.snapshot().error.is_none());assert_eq!(s.prefs.source.as_deref(),Some(active.0.id.as_str()));
        assert!(!s.prefs.source_manual);assert!(s.prefs.source_verified);assert_eq!(s.frame().0,"200000");
        assert_eq!(s.prefs.slots[0].id.as_deref(),Some("local_2"));
    }
    #[test] fn automatic_source_uses_time_without_hooks_and_migrates_manual_preferences() {
        let d=tempfile::tempdir().unwrap();let root=d.path().join("sessions");write_record(&root.join("old/account"),1);write_record(&root.join("new/account"),2);
        let catalog=read_catalog(&[root.clone()]).unwrap();let old=catalog.iter().find(|(_,m)|m[0].session_id=="local_1").unwrap().0.id.clone();
        let new=catalog.iter().find(|(_,m)|m[0].session_id=="local_2").unwrap().0.id.clone();
        let (dir,mut s)=service();s.prefs.source=Some(old);s.prefs.source_manual=true;s.prefs.source_verified=true;
        refresh(&mut s,&[root.clone()],&[],true,false,100);
        assert_eq!(s.prefs.source.as_ref(),Some(&new));assert!(!s.prefs.source_manual);assert!(s.error.is_none());
        assert_eq!(s.prefs.slots[0].id.as_deref(),Some("local_2"));
        s.change(s.revision,Some(0),Some("local_2".into()),true,None,None).unwrap();let before=s.prefs.slots.clone();
        let mut restored=Service::open(dir.path());refresh(&mut restored,&[root.clone()],&[],true,false,200);
        assert_eq!(restored.prefs.source,Some(new));assert_eq!(restored.prefs.slots,before);assert!(!restored.prefs.source_manual);
        assert!(restored.change(restored.revision,None,None,false,None,Some("manual".into())).is_err());
    }
    #[test] fn automatic_source_orders_activity_ignores_archived_and_keeps_ties_stable() {
        let mut a=meta(1);a.last_focused_at=100;
        let mut b=meta(2);b.last_activity_at=90;
        let mut catalog=vec![(Source{id:"a".into(),label:String::new()},vec![a]),(Source{id:"b".into(),label:String::new()},vec![b])];
        assert_eq!(automatic_source(&catalog,&[],Some("b"),200).as_deref(),Some("a"));
        catalog[1].1[0].latest_user_frame_at=150;
        assert_eq!(automatic_source(&catalog,&[],Some("a"),200).as_deref(),Some("b"));
        catalog[1].1[0].is_archived=true;
        assert_eq!(automatic_source(&catalog,&[],Some("b"),200).as_deref(),Some("a"));
        catalog[1].1=vec![catalog[0].1[0].clone()];
        assert_eq!(automatic_source(&catalog,&[],Some("b"),200).as_deref(),Some("b"));
        assert_eq!(automatic_source(&catalog,&[],None,200).as_deref(),Some("a"));
        catalog.reverse();assert_eq!(automatic_source(&catalog,&[],None,200).as_deref(),Some("a"));
        let mut h=hook(1,"正在处理");h.updated=190;
        assert_eq!(automatic_source(&catalog,&[h],Some("b"),200).as_deref(),Some("b"));
    }
    #[test] fn fresh_hook_switches_source_before_disk_and_stale_hook_does_not() {
        let a=meta(1);let mut b=meta(2);b.last_activity_at=50;
        let catalog=vec![(Source{id:"a".into(),label:String::new()},vec![a]),(Source{id:"b".into(),label:String::new()},vec![b])];
        let mut h=hook(1,"正在处理");h.updated=100;
        assert_eq!(automatic_source(&catalog,&[h.clone()],Some("b"),101).as_deref(),Some("a"));
        assert_eq!(automatic_source(&catalog,&[h],Some("a"),200000).as_deref(),Some("b"));
    }
    #[test] fn initial_slot_order_includes_recent_focus_and_user_message_times() {
        let (_d,mut s)=service();let mut records:Vec<_>=(1..=8).map(meta).collect();
        records[0].last_focused_at=100;records[1].latest_user_frame_at=90;
        s.reconcile(records,&[],true,false,200);
        assert_eq!(ids(&s),[1,2,8,7,6,5].into_iter().map(|i|Some(format!("local_{i}"))).collect::<Vec<_>>());
    }
    #[test]
    #[ignore="只读检查本机 Claude 元数据，不启动 Claude，不读取对话正文"]
    fn local_catalog_readonly() {
        let home=std::env::var_os("USERPROFILE").or_else(||std::env::var_os("HOME")).unwrap();
        let roots=discover_roots(Path::new(&home));let mut cache=BTreeMap::new();
        let catalog=read_catalog_cached(&roots,&mut cache).unwrap();
        assert!(!catalog.is_empty());assert!(catalog.iter().all(|(_,records)|records.iter().all(|r|valid_desktop_id(&r.session_id))));
        eprintln!("只读验证：{} 个来源，{} 个会话元数据；没有执行打开或发送动作",catalog.len(),catalog.iter().map(|(_,r)|r.len()).sum::<usize>());
        let began=std::time::Instant::now();for _ in 0..10 {read_catalog_cached(&roots,&mut cache).unwrap();}
        eprintln!("缓存后元数据刷新平均 {} 微秒",began.elapsed().as_micros()/10);
    }
}

#[cfg(test)]
#[path = "claude_catalog_tests.rs"]
mod catalog_tests;
