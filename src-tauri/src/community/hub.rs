use super::{Profile, Result, BUTTONS, ENCODER, JOYSTICK};
use serde::{Deserialize, Serialize};
use std::{
    collections::{BTreeMap, BTreeSet, VecDeque},
    sync::{Arc, Mutex},
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};

const DEADLINE: u64 = 2000;
fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}
fn identifier(id: &str) -> bool {
    !id.is_empty() && id.len() <= 256 && !id.chars().any(char::is_control)
}

#[derive(Clone, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Row {
    pub id: String,
    pub title: String,
    pub project: String,
    pub updated: u64,
    pub code: u8,
    pub request: Option<String>,
}
#[derive(Serialize)]
pub(super) struct Summary {
    id: String,
    title: String,
    project: String,
    code: u8,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Ack {
    pub id: String,
    pub ok: bool,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Notification {
    pub id: String,
    pub kind: String,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Update {
    pub(super) instance: String,
    pub(super) sequence: u64,
    pub(super) selected: Option<String>,
    pub(super) focused: bool,
    pub(super) sessions: Vec<Row>,
    pub(super) ack: Option<Ack>,
    pub(super) notify: Option<Notification>,
}
#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Command {
    pub id: String,
    pub instance: String,
    pub action: String,
    pub session: Option<String>,
    pub expires_at: u64,
    pub request: Option<String>,
    pub control: Option<String>,
    pub gesture: Option<String>,
}
impl Command {
    pub(super) fn applicable(&self, h: &Hub) -> bool {
        if self.instance != h.instance || self.expires_at <= now_ms() || !h.live() {
            return false;
        }
        match self.action.as_str() {
            "activate" => true,
            "open" => h.focused && h.rows.iter().any(|r| Some(&r.id) == self.session.as_ref()),
            "newSession" => h.focused,
            _ => {
                h.focused
                    && self.session.is_some()
                    && h.selected == self.session
                    && self.request.as_ref().is_none_or(|req| {
                        h.rows.iter().any(|r| {
                            Some(&r.id) == self.session.as_ref()
                                && r.code == 3
                                && r.request.as_ref() == Some(req)
                        })
                    })
            }
        }
    }
}
pub(super) struct Hub {
    pub(super) profile: Profile,
    last: Option<Instant>,
    instance: String,
    sequence: u64,
    rows: Vec<Row>,
    pub(super) selected: Option<String>,
    focused: bool,
    pub(super) notice: Option<String>,
    pub(super) pending: VecDeque<Command>,
    cues: BTreeSet<u8>,
    previous_notifications: VecDeque<String>,
    decided: BTreeSet<(String, String)>,
    last_cue: Option<Instant>,
    epoch: u64,
}
impl Hub {
    pub(super) fn new(profile: Profile) -> Self {
        Self {
            profile,
            last: None,
            instance: String::new(),
            sequence: 0,
            rows: vec![],
            selected: None,
            focused: false,
            notice: None,
            pending: VecDeque::new(),
            cues: BTreeSet::new(),
            previous_notifications: VecDeque::new(),
            decided: BTreeSet::new(),
            last_cue: None,
            epoch: 0,
        }
    }
    pub(super) fn live(&self) -> bool {
        self.last
            .is_some_and(|t| t.elapsed() < Duration::from_secs(3))
    }
    pub(super) fn disconnect(&mut self) {
        self.last = None;
        self.pending.clear();
        self.cues.clear();
        self.epoch = self.epoch.wrapping_add(1);
    }
    pub(super) fn reconfigure(&mut self, p: Profile) {
        self.profile = p;
        self.epoch = self.epoch.wrapping_add(1);
        self.pending.clear();
        self.cues.clear();
        self.notice = None;
    }
    pub(super) fn summary(&self, index: usize) -> Option<Summary> {
        self.rows.get(index).map(|r| Summary {
            id: r.id.clone(),
            title: r.title.clone(),
            project: r.project.clone(),
            code: r.code,
        })
    }
    pub(super) fn update(&mut self, mut u: Update) -> Result<Option<Command>> {
        let same = self.instance == u.instance;
        let live = self.live();
        if !identifier(&u.instance)
            || u.sequence == 0
            || (same && u.sequence <= self.sequence)
            || (!same && live)
        {
            return Err("会话实例冲突或过期".into());
        }
        let mut ids = BTreeSet::new();
        if u.sessions.len() > 512
            || u.sessions.iter().any(|r| {
                !identifier(&r.id)
                    || !ids.insert(r.id.as_str())
                    || r.title.len() > 2048
                    || r.project.len() > 2048
                    || !(1..=6).contains(&r.code)
                    || r.request
                        .as_ref()
                        .is_some_and(|v| !identifier(v) || r.code != 3)
            })
            || u.selected
                .as_ref()
                .is_some_and(|s| !ids.contains(s.as_str()))
            || u.ack.as_ref().is_some_and(|a| !identifier(&a.id))
            || u.notify.as_ref().is_some_and(|n| {
                !identifier(&n.id)
                    || !matches!(n.kind.as_str(), "completed" | "attention" | "error")
            })
        {
            return Err("会话列表、回执或提醒无效".into());
        }
        if !self.profile.manifest.has("sessionStatus") {
            for r in &mut u.sessions {
                r.code = 1;
                r.request = None;
            }
        }
        if !live {
            self.pending.clear();
            self.cues.clear();
            self.previous_notifications.clear();
            self.notice = None;
            self.epoch = self.epoch.wrapping_add(1);
        } else {
            // 只响应在线期间的状态跃迁，不在新连接时补播历史状态。
            let old: BTreeMap<_, _> = self.rows.iter().map(|r| (&r.id, r.code)).collect();
            for row in &u.sessions {
                if old.get(&row.id).is_some_and(|c| *c != row.code) {
                    match row.code {
                        4 => {
                            self.cues.insert(1);
                        }
                        3 | 6 => {
                            self.cues.insert(2);
                        }
                        5 => {
                            self.cues.insert(3);
                        }
                        _ => {}
                    }
                }
            }
        }
        if let Some(n) = u.notify.filter(|_| self.profile.allows("notify")) {
            if !self.previous_notifications.contains(&n.id) {
                self.previous_notifications.push_back(n.id);
                if self.previous_notifications.len() > 64 {
                    self.previous_notifications.pop_front();
                }
                self.cues.insert(match n.kind.as_str() {
                    "completed" => 1,
                    "attention" => 2,
                    _ => 3,
                });
            }
        }
        if let Some(ack) = u.ack {
            if self
                .pending
                .front()
                .is_some_and(|c| c.id == ack.id && c.expires_at > now_ms())
            {
                let sent = self.pending.pop_front().unwrap();
                let ok =
                    ack.ok && (sent.action != "open" || (u.focused && u.selected == sent.session));
                self.notice = Some(
                    if ok {
                        "已收到执行回执"
                    } else {
                        "操作未完成，请检查目标会话和前台窗口"
                    }
                    .into(),
                );
                if !ok {
                    self.pending.clear();
                }
            }
        }
        self.instance = u.instance;
        self.sequence = u.sequence;
        self.selected = u.selected;
        self.focused = u.focused;
        self.last = Some(Instant::now());
        u.sessions.sort_by(|a, b| b.updated.cmp(&a.updated));
        self.rows = u.sessions;
        self.decided.retain(|(id, request)| {
            self.rows
                .iter()
                .any(|r| r.id == *id && r.code == 3 && r.request.as_ref() == Some(request))
        });
        if self.pending.front().is_some_and(|c| !c.applicable(self)) {
            self.pending.clear();
            self.notice = Some("指令过期或目标已变化，未继续执行".into());
        }
        Ok(self.pending.front().cloned())
    }
    fn enqueue(
        &mut self,
        action: &str,
        target: Option<String>,
        raw: Option<(&str, &str)>,
    ) -> Result<()> {
        if !self.live() {
            return Err("请先连接本地插件".into());
        }
        if action != "activate" && !self.focused {
            return Err("请将插件对应窗口切到前台".into());
        }
        let required = match action {
            "open" => "openSession",
            "keyDown" | "keyUp" => "keyEvents",
            other => other,
        };
        if !self.profile.allows(required) {
            return Err("该操作未声明或未授权".into());
        }
        if self.pending.len() >= 32
            || (!self.pending.is_empty()
                && (raw.is_none() || self.pending.iter().any(|v| v.control.is_none())))
        {
            return Err("上一次操作仍在等待回执".into());
        }
        let session = match action {
            "activate" | "newSession" => None,
            "open" => Some(target.ok_or("此键没有对应会话")?),
            _ => Some(self.selected.clone().ok_or("未选中会话")?),
        };
        let request = if matches!(action, "approve" | "deny") {
            let row = self
                .rows
                .iter()
                .find(|r| Some(&r.id) == session.as_ref() && r.code == 3)
                .ok_or("当前会话没有待批准请求")?;
            let req = row.request.clone().ok_or("缺少明确的审批请求标识")?;
            if !self.decided.insert((row.id.clone(), req.clone())) {
                return Err("该审批请求已处理或已发出".into());
            }
            Some(req)
        } else {
            None
        };
        let cmd = Command {
            id: uuid::Uuid::new_v4().to_string(),
            instance: self.instance.clone(),
            action: action.into(),
            session,
            expires_at: now_ms() + DEADLINE,
            request,
            control: raw.map(|v| v.0.into()),
            gesture: raw.map(|v| v.1.into()),
        };
        self.pending.push_back(cmd);
        self.notice = Some("等待插件回执".into());
        Ok(())
    }
}

// 在同一锁下获取 LED 帧与槽位 ID。列表重排后拒绝使用旧帧发出的操作。
pub(crate) struct Controller {
    hub: Arc<Mutex<Hub>>,
    shown: [Option<String>; 6],
    held: BTreeSet<String>,
    raw_down: BTreeMap<String, String>,
    epoch: u64,
    revision: u64,
}
impl Controller {
    pub(super) fn new(hub: Arc<Mutex<Hub>>) -> Self {
        // 接上键盘时只同步当前状态，不补播设备离线期间积攒的提醒。
        let revision = hub
            .lock()
            .map(|mut h| {
                h.cues.clear();
                h.profile.revision
            })
            .unwrap_or(0);
        Self {
            hub,
            shown: Default::default(),
            held: BTreeSet::new(),
            raw_down: BTreeMap::new(),
            epoch: 0,
            revision,
        }
    }
    pub(crate) fn frame(&mut self) -> Result<(String, usize)> {
        let h = self.hub.lock().map_err(|_| "社区服务不可用")?;
        let online = h.live();
        if self.epoch != h.epoch || !online {
            self.held.clear();
            self.raw_down.clear();
            self.epoch = h.epoch;
        }
        self.shown =
            std::array::from_fn(|i| h.rows.get(i).filter(|_| online).map(|r| r.id.clone()));
        let selected = if h.focused && h.selected.is_some() {
            self.shown
                .iter()
                .position(|id| id == &h.selected)
                .map_or(0, |i| i + 1)
        } else {
            0
        };
        let frame = (0..6)
            .map(|i| char::from(b'0' + h.rows.get(i).filter(|_| online).map_or(0, |r| r.code)))
            .collect();
        Ok((frame, selected))
    }
    pub(crate) fn cues(&self) -> Result<(bool, Vec<u8>)> {
        let mut h = self.hub.lock().map_err(|_| "社区服务不可用")?;
        if !h.live() {
            h.cues.clear();
            return Ok((false, vec![]));
        }
        if h.cues.is_empty()
            || h.last_cue
                .is_some_and(|t| t.elapsed() < Duration::from_millis(500))
        {
            return Ok((true, vec![]));
        }
        h.last_cue = Some(Instant::now());
        Ok((true, std::mem::take(&mut h.cues).into_iter().collect()))
    }
    pub(crate) fn input(&mut self, id: &str, down: bool, age: Duration) -> Result<bool> {
        let mut h = self.hub.lock().map_err(|_| "社区服务不可用")?;
        if h.profile.revision != self.revision || h.epoch != self.epoch || !h.live() {
            return Err("插件未连接或配置已更新".into());
        }
        let pulse = matches!(id, "ENC_CW" | "ENC_CCW");
        if !down {
            self.held.remove(id);
            let Some(target) = self.raw_down.remove(id) else {
                return Ok(false);
            };
            if Some(&target) != h.selected.as_ref() {
                return Ok(false);
            }
            h.enqueue("keyUp", None, Some((id, "up")))?;
            return Ok(true);
        }
        if age >= Duration::from_millis(200) || (!pulse && !self.held.insert(id.to_owned())) {
            return Ok(false);
        }
        if let Some(i) = (0..6).find(|i| id == format!("K{:02}", i + 1)) {
            let target = self.shown[i].clone().ok_or("此键没有对应会话")?;
            if h.rows.get(i).is_none_or(|r| r.id != target) {
                return Err("会话位置已更新，请重新按键".into());
            }
            h.enqueue("open", Some(target), None)?;
        } else {
            let Some(action) = h.profile.bindings.get(id).cloned() else {
                return Ok(false);
            };
            match action.as_str() {
                "keyEvents" if BUTTONS.contains(&id) => {
                    h.enqueue("keyDown", None, Some((id, "down")))?;
                    if let Some(s) = &h.selected {
                        self.raw_down.insert(id.into(), s.clone());
                    }
                }
                "encoder" if ENCODER.contains(&id) => h.enqueue(
                    "encoder",
                    None,
                    Some(("ENC", &id[4..].to_ascii_lowercase())),
                )?,
                "joystick" if JOYSTICK.contains(&id) => h.enqueue(
                    "joystick",
                    None,
                    Some(("JOY", &id[4..].to_ascii_lowercase())),
                )?,
                _ => h.enqueue(&action, None, None)?,
            }
        }
        Ok(true)
    }
}
impl Drop for Controller {
    fn drop(&mut self) {
        if let Ok(mut h) = self.hub.lock() {
            h.pending.clear();
            h.cues.clear();
        }
    }
}
