//! 随客户端编译的本机适配器接口。插件只需同步应用状态并处理当前层的命令。
pub use super::hub::{Ack, Command, Notification, Row as Session};
use super::hub::{Hub, Update};
use std::sync::{
    atomic::{AtomicBool, Ordering},
    Arc, Mutex,
};
use std::time::Duration;

pub(crate) type Run = fn(&mut Context) -> Result<(), String>;

#[derive(Default)]
pub struct Snapshot {
    pub sessions: Vec<Session>,
    pub selected: Option<String>,
    pub focused: bool,
    pub ack: Option<Ack>,
    pub notify: Option<Notification>,
}

pub struct Context {
    hub: Arc<Mutex<Hub>>,
    active: Arc<AtomicBool>,
    instance: String,
    sequence: u64,
}

impl Context {
    pub(super) fn new(hub: Arc<Mutex<Hub>>, active: Arc<AtomicBool>) -> Self {
        Self {
            hub,
            active,
            instance: uuid::Uuid::new_v4().to_string(),
            sequence: 0,
        }
    }

    pub fn active(&self) -> bool {
        self.active.load(Ordering::Acquire)
    }

    /// 线程在切层时被唤醒，返回 false 时应立即结束。
    pub fn wait(&self, duration: Duration) -> bool {
        if self.active() {
            std::thread::park_timeout(duration);
        }
        self.active()
    }

    /// 读取本机设置。选项变化后，下一轮即可读到新值。
    pub fn option(&self, key: &str) -> Option<String> {
        self.hub.lock().ok()?.profile.options.get(key).cloned()
    }

    /// 命令可能重复返回直到收到回执，按 id 去重，执行前再次检查目标窗口和会话。
    pub fn sync(&mut self, snapshot: Snapshot) -> Result<Option<Command>, String> {
        let mut h = self.hub.lock().map_err(|_| "会话服务不可用")?;
        if !self.active() {
            return Ok(None);
        }
        self.sequence += 1;
        h.update(Update {
            instance: self.instance.clone(),
            sequence: self.sequence,
            selected: snapshot.selected,
            focused: snapshot.focused,
            sessions: snapshot.sessions,
            ack: snapshot.ack,
            notify: snapshot.notify,
        })
    }

    pub fn current(&self, cmd: &Command) -> bool {
        self.hub.lock().is_ok_and(|h| {
            self.active()
                && h.pending
                    .front()
                    .is_some_and(|c| c.id == cmd.id && c.applicable(&h))
        })
    }
}
