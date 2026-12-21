//! 统一布局的前台变化、后台任务完成信号及六键分配。这里只观察，不发按键也不操作窗口。
use crate::claude_sessions::{Binding, COUNT};
use std::{
    collections::BTreeMap,
    path::{Path, PathBuf},
};

const AGENTS: [&str; 4] = ["workbuddy", "claude-desktop", "deepseek", "codex-desktop"];

#[derive(Default)]
pub(crate) struct Events {
    pub follow: Option<&'static str>,
    pub completed: Vec<&'static str>,
}

/// 与物理连接寿命一致。每次唤醒、重新连接均重新建立基线，手动切层不重建。
#[derive(Default)]
pub(crate) struct Awareness {
    observed: bool,
    foreground: Option<&'static str>,
    last_poll: Option<u64>,
    completed: [u64; 3],
}

impl Awareness {
    /// 手动切层优先。下一次前台采样只作基线，不改变已消费的完成事件。
    pub(crate) fn reset_foreground(&mut self) {
        self.observed = false;
        self.foreground = None;
    }

    pub(crate) fn poll(&mut self, state: &crate::State, follow: bool) -> Events {
        let now = crate::workbuddy::now_ms();
        let path = follow.then(crate::platform::foreground).flatten();
        // 后台适配器可能正在读写目录。只取时间戳，避开磁盘、长锁和完整会话数据。
        let wb = state
            .workbuddy_sessions
            .try_lock()
            .ok()
            .map(|s| s.completed_at());
        let claude = state
            .claude_sessions
            .try_lock()
            .ok()
            .map(|s| s.completed_at());
        let deepseek = state.deepseek.hub.try_lock().ok().map(|s| s.completed_at());
        self.observe(now, follow, path.as_deref(), [wb, claude, deepseek])
    }

    fn observe(
        &mut self,
        now: u64,
        follow: bool,
        path: Option<&str>,
        stamps: [Option<u64>; 3],
    ) -> Events {
        let mut out = Events::default();
        // 系统睡眠、调试暂停或时钟跳变时不补播上一轮事件。
        let resume = self
            .last_poll
            .is_none_or(|last| now < last || now - last > 5000);
        self.last_poll = Some(now);
        if resume {
            self.completed = [now; 3];
            self.reset_foreground();
        }
        if !follow {
            self.observed = false;
        } else if let Some(path) = path {
            // 未关联应用是一种已知的前台状态。系统短暂读不到窗口则忽略这次采样。
            let next = AGENTS
                .into_iter()
                .find(|agent| crate::platform::matches(agent, path));
            if self.observed && self.foreground != next {
                out.follow = next;
            }
            self.foreground = next;
            self.observed = true;
        }
        for (i, stamp) in stamps.into_iter().enumerate() {
            let Some(time) = stamp else { continue };
            if time > self.completed[i] && time <= now {
                self.completed[i] = time;
                if now - time <= 5000 {
                    out.completed.push(AGENTS[i]);
                }
            }
        }
        out
    }
}

/// 旧绑定文件继续按已有规则读取。新布局另用文件，回退旧程序不会改写实验版键位。
pub(crate) fn slot_file(dir: &Path, agent: &str, layered: bool) -> (PathBuf, bool) {
    let old = dir.join(format!("{agent}-slots.json"));
    if layered && matches!(old.try_exists(), Ok(false)) {
        (dir.join(format!("{agent}-layer-slots.json")), true)
    } else {
        (old, false)
    }
}

pub(crate) struct Candidate<'a> {
    pub id: &'a str,
    pub updated: u64,
    pub protected: bool,
}

/// 访问记录仅保留当前键位，后台更新可改变会话状态，不能直接触发替换。
#[derive(Default)]
pub(crate) struct StableSlots {
    visits: BTreeMap<String, u64>,
    viewed: Option<String>,
}

impl StableSlots {
    pub(crate) fn visit(&mut self, id: &str, when: u64) {
        self.visits.insert(id.to_string(), when);
        self.viewed = Some(id.to_string());
    }

    /// 输入已经排除归档会话。临时读不到的会话和用户固定位置必须保留。
    pub(crate) fn assign<'a>(
        &mut self,
        slots: &mut [Binding; COUNT],
        rows: impl Iterator<Item = Candidate<'a>>,
        unavailable: impl Fn(&str) -> bool,
        opening: Option<&str>,
    ) {
        let entries: BTreeMap<_, _> = rows.map(|row| (row.id, row)).collect();
        let viewed = self.viewed.take();
        for slot in slots.iter_mut().filter(|slot| !slot.pinned) {
            if slot.id.as_deref().is_some_and(|id| {
                !entries.contains_key(id) && !unavailable(id) && opening != Some(id)
            }) {
                *slot = Binding::default();
            }
        }
        let mut candidates = entries
            .values()
            .filter(|row| !slots.iter().any(|b| b.id.as_deref() == Some(row.id)))
            .collect::<Vec<_>>();
        candidates.sort_by(|a, b| b.updated.cmp(&a.updated).then(a.id.cmp(b.id)));
        // 新打开的会话优先补空位。已满时只消费一次明确打开事件，不在保护解除后重放。
        if let Some(id) = viewed.as_deref() {
            if let Some(index) = candidates.iter().position(|row| row.id == id) {
                candidates.remove(index);
                let replace = slots
                    .iter()
                    .position(|b| !b.pinned && b.id.is_none())
                    .or_else(|| {
                        slots
                            .iter()
                            .enumerate()
                            .filter(|(_, b)| !b.pinned)
                            .filter_map(|(i, b)| {
                                let row = entries.get(b.id.as_deref()?)?;
                                if row.protected || opening == Some(row.id) {
                                    return None;
                                }
                                Some((
                                    self.visits.get(row.id).copied().unwrap_or(row.updated),
                                    std::cmp::Reverse(i),
                                ))
                            })
                            .min()
                            .map(|(_, idx)| idx.0)
                    });
                if let Some(index) = replace {
                    slots[index].id = Some(id.to_owned());
                }
            }
        }
        for (slot, row) in slots
            .iter_mut()
            .filter(|b| !b.pinned && b.id.is_none())
            .zip(candidates)
        {
            slot.id = Some(row.id.to_owned());
        }
        self.visits
            .retain(|id, _| slots.iter().any(|b| b.id.as_ref() == Some(id)));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn follow_only_on_real_app_changes_and_never_on_reconnect() {
        let mut a = Awareness::default();
        let mut sample = |now, on, path| a.observe(now, on, path, [None; 3]).follow;
        assert_eq!(sample(100, true, Some("Codex.exe")), None);
        assert_eq!(sample(200, true, Some("workbuddy.exe")), Some("workbuddy"));
        // 即使此处发生手动三击，同一前台应用也不能立即切回来。
        assert_eq!(sample(300, true, Some("WorkBuddy.exe")), None);
        assert_eq!(sample(350, true, None), None);
        assert_eq!(sample(400, true, Some("WorkBuddy.exe")), None);
        assert_eq!(sample(500, true, Some("browser.exe")), None);
        assert_eq!(
            sample(600, true, Some("Claude.exe")),
            Some("claude-desktop")
        );
        assert_eq!(sample(700, false, Some("Codex.exe")), None);
        assert_eq!(sample(800, true, Some("Codex.exe")), None);
        assert_eq!(
            sample(900, true, Some("Claude.exe")),
            Some("claude-desktop")
        );
        assert_eq!(sample(10000, true, Some("Codex.exe")), None);
    }

    #[test]
    fn manual_layer_change_resets_only_the_app_baseline() {
        let mut a = Awareness::default();
        a.observe(100, true, Some("Codex.exe"), [None; 3]);
        a.reset_foreground();
        let after = a.observe(200, true, Some("WorkBuddy.exe"), [None, Some(180), None]);
        assert_eq!(after.follow, None);
        assert_eq!(after.completed, ["claude-desktop"]);
        let next = a.observe(300, true, Some("Codex.exe"), [None, Some(180), None]);
        assert_eq!(next.follow, Some("codex-desktop"));
        assert!(next.completed.is_empty());
    }

    #[test]
    fn completions_coalesce_without_replaying_old_tasks_or_resume_history() {
        let mut a = Awareness::default();
        let mut sample = |now, t| a.observe(now, false, None, t).completed;
        assert!(sample(100, [Some(99), None, None]).is_empty());
        assert!(sample(200, [Some(99), Some(80), None]).is_empty());
        assert_eq!(
            sample(300, [Some(290), Some(250), None]),
            ["workbuddy", "claude-desktop"]
        );
        assert!(sample(400, [None, Some(250), None]).is_empty());
        assert!(sample(500, [Some(290), None, None]).is_empty());
        assert!(sample(6500, [Some(6000), Some(6400), Some(6350)]).is_empty());
        assert_eq!(sample(6600, [None, None, Some(6580)]), ["deepseek"]);
    }

    #[test]
    fn protected_slots_and_empty_backfill() {
        let mut slots: [Binding; COUNT] = Default::default();
        let mut alloc = StableSlots::default();
        let mut assign =
            |slots: &mut [Binding; COUNT], viewed: Option<&str>, omit: Option<&str>, busy: bool| {
                if let Some(id) = viewed {
                    alloc.visit(id, 100);
                }
                alloc.assign(
                    slots,
                    ["a", "b", "c", "d", "e", "f", "g", "h"]
                        .into_iter()
                        .enumerate()
                        .filter(|(_, id)| Some(*id) != omit)
                        .map(|(i, id)| Candidate {
                            id,
                            updated: 10 - i as u64,
                            protected: busy || id == "e",
                        }),
                    |id| id == "c",
                    Some("d"),
                );
            };
        assign(&mut slots, None, None, false);
        slots[5].pinned = true;
        let before = slots.clone();
        assign(&mut slots, Some("g"), None, true);
        assign(&mut slots, None, None, false);
        assert_eq!(slots, before);
        assign(&mut slots, Some("g"), Some("c"), false);
        assert_eq!(slots[1].id.as_deref(), Some("g"));
        assert_eq!(slots[2..], before[2..]);
        assign(&mut slots, Some("h"), Some("a"), false);
        assert_eq!(slots[0].id.as_deref(), Some("h"));
        assert_eq!(slots[1].id.as_deref(), Some("g"));
    }
}
