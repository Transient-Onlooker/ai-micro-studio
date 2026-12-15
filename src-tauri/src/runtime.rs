//! 与系统 API 隔离的路由和通知规则；只有已接入的设备/适配器才可执行输出。
use crate::config::{Binding, Cues};
use std::collections::{HashSet, VecDeque};
/// 会话、窗口等命令只触发一次，避免按住摇杆时重复新建或反复开关面板。
pub fn momentary_shortcut(slot: &str, binding: &Binding) -> bool {
    if slot.starts_with("antigravity:") && binding.foreground_only && binding.action == "shortcut" && binding.extra_keys.is_empty() {
        // 会话导航、新建和发送都应每次按下仅触发一次；语音和编辑键仍支持长按。
        return match binding.modifiers.as_slice() {
            [m] if m == "Alt" => matches!(binding.key.as_str(), "ArrowUp" | "ArrowDown"),
            [m] if m == "Ctrl" => matches!(binding.key.as_str(), "N" | "K" | "L" | "F" | "P"),
            [] => matches!(binding.key.as_str(), "Enter" | "Escape"),
            _ => false,
        };
    }
    if !slot.starts_with("workbuddy:")
        || binding.action != "shortcut" || !binding.extra_keys.is_empty() {
        return false;
    }
    let mut modifiers=binding.modifiers.clone();modifiers.sort();
    if binding.key=="W" && modifiers==["Alt","Shift"] {return true;}
    if !binding.foreground_only {return false;}
    let command=binding.modifiers.iter().filter(|m|matches!(m.as_str(),"Ctrl"|"Meta")).count()==1;
    let plain=command && binding.modifiers.len()==1;
    let shifted=command && binding.modifiers.len()==2 && binding.modifiers.iter().any(|m|m=="Shift");
    match binding.key.as_str() {
        "B" | "N" => plain || shifted,
        "K" | "F" | "[" | "]" | "," | "T" | "W" => plain || (binding.key=="F" && modifiers==["Ctrl","Meta"]),
        "E" => shifted,
        "Tab" => modifiers==["Ctrl"] || modifiers==["Ctrl","Shift"],
        "F11" => modifiers.is_empty(),
        _ => false,
    }
}
#[derive(Default)]
pub struct Router {
    pub generation: u64,
    pub active: Option<String>,
    held: HashSet<String>,
}
impl Router {
    /// 系统执行器须在调用前释放全部输入；旧代次事件一律丢弃。
    pub fn switch(&mut self, agent: Option<String>) {
        self.generation += 1;
        self.active = agent;
        self.held.clear();
    }
    pub fn press(
        &mut self,
        slot: &str,
        down: bool,
        generation: u64,
        connected: bool,
        foreground_matches: bool,
        binding: &Binding,
    ) -> Option<Binding> {
        if generation != self.generation {
            return None;
        }
        if !down {
            self.held.remove(slot);
            return None;
        }
        if !self.held.insert(slot.to_owned()) {
            return None;
        }
        let agent = slot.split(':').next()?;
        if !connected
            || (binding.foreground_only && !foreground_matches)
            || self.active.as_deref() != Some(agent)
            || !["shortcut", "ime-voice", "workbuddy-voice", "scroll-up", "scroll-down", "claude-activate", "claude-approve", "claude-deny", "volume-up", "volume-down", "volume-mute", "media-play-pause", "media-previous", "media-next", "deepseek-approve", "deepseek-deny", "deepseek-cancel"].contains(&binding.action.as_str())
        {
            return None;
        }
        Some(binding.clone())
    }
    pub fn disconnect(&mut self) {
        self.generation += 1;
        self.held.clear();
    }
}
/// 独立记录正在输出的语音修饰键；路由锁存仍保持到物理松开，取消后不自动重录。
#[derive(Default)]
pub struct VoiceHold {
    active: Option<(String, String, std::time::Instant)>,
}
/// 按物理位置合并仍按住的组合键；释放一个位置不会释放其他位置共享的修饰键。
#[derive(Default)]
pub struct KeyboardHold {
    active: std::collections::BTreeMap<String, (String, Option<String>, std::time::Instant)>,
}
impl KeyboardHold {
    pub fn start(&mut self, slot: &str, report: String, target: Option<String>, now: std::time::Instant, tap: bool) -> Option<String> {
        if tap {self.with_report(&report)} else {self.press(slot,report,target,now)}
    }
    pub fn report(&self) -> String {
        Self::combine(self.active.values().map(|(report, _, _)| report.as_str())).expect("已验证的按键组合")
    }
    fn combine<'a>(reports: impl Iterator<Item = &'a str>) -> Option<String> {
        let mut modifiers = 0u8;
        let mut keys = std::collections::BTreeSet::new();
        for report in reports {
            if report.len() != 14 || !report.is_ascii() { return None; }
            modifiers |= u8::from_str_radix(&report[..2], 16).ok()?;
            for i in (2..14).step_by(2) {
                let key = u8::from_str_radix(&report[i..i+2], 16).ok()?;
                if key != 0 { keys.insert(key); }
            }
        }
        if keys.len() > 6 { return None; }
        let mut keys: Vec<_> = keys.into_iter().collect(); keys.resize(6, 0);
        Some(format!("{modifiers:02X}{}", keys.iter().map(|k| format!("{k:02X}")).collect::<String>()))
    }
    pub fn press(&mut self, slot: &str, report: String, target: Option<String>, now: std::time::Instant) -> Option<String> {
        let merged = self.with_report(&report)?;
        self.active.insert(slot.into(), (report, target, now));
        Some(merged)
    }
    pub fn with_report(&self, report: &str) -> Option<String> {
        Self::combine(self.active.values().map(|(r, _, _)| r.as_str()).chain(std::iter::once(report)))
    }
    pub fn release(&mut self, slot: &str) -> Option<String> {
        self.active.remove(slot).map(|_| self.report())
    }
    pub fn is_active(&self) -> bool { !self.active.is_empty() }
    pub fn clear(&mut self) { self.active.clear(); }
    pub fn release_if_invalid(&mut self, target: Option<&str>, now: std::time::Instant) -> Option<String> {
        let count = self.active.len();
        self.active.retain(|_, (_, expected, started)|
            (expected.is_none() || expected.as_deref() == target) && now.duration_since(*started).as_secs() < 300);
        (count != self.active.len()).then(|| self.report())
    }
}
impl VoiceHold {
    pub fn start(&mut self, slot: &str, target: String, now: std::time::Instant) {
        self.active = Some((slot.into(), target, now));
    }
    pub fn release_for_event(&mut self, slot: &str, down: bool) -> bool {
        if self.active.as_ref().is_some_and(|(s, _, _)|
            (s == slot && !down) || (s != slot && down)) {
            self.active = None;
            return true;
        }
        false
    }
    pub fn release_if_invalid(&mut self, target: Option<&str>, now: std::time::Instant) -> bool {
        if self.active.as_ref().is_some_and(|(_, p, started)|
            target != Some(p.as_str()) || now.duration_since(*started).as_secs() >= 300) {
            self.active = None;
            return true;
        }
        false
    }
    pub fn is_active(&self) -> bool { self.active.is_some() }
}
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Outcome {
    Completed,
    Waiting,
    Failed,
    Cancelled,
    Unknown,
}
#[derive(Debug, PartialEq)]
pub struct Cue {
    pub tone: Option<&'static str>,
    pub color: Option<&'static str>,
}
#[derive(Default)]
pub struct Notifications {
    seen: VecDeque<(u64, String, Outcome)>,
}
impl Notifications {
    /// id 必须是会话+轮次（等待为请求 ID）的稳定键，不是每次投递的新事件 ID。
    pub fn receive(
        &mut self,
        epoch: u64,
        current_epoch: u64,
        id: &str,
        outcome: Outcome,
        fresh: bool,
        prefs: &Cues,
    ) -> Option<Cue> {
        if !fresh
            || epoch != current_epoch
            || id.is_empty()
            || [Outcome::Cancelled, Outcome::Unknown].contains(&outcome)
        {
            return None;
        }
        let key = (epoch, id.to_owned(), outcome);
        if self.seen.contains(&key) {
            return None;
        }
        self.seen.push_back(key);
        if self.seen.len() > 2048 {
            self.seen.pop_front();
        }
        let (enabled, tone, color) = match outcome {
            Outcome::Completed => (prefs.completion, "short", "green"),
            Outcome::Waiting => (prefs.attention, "double", "orange"),
            Outcome::Failed => (prefs.failure, "low", "red"),
            _ => return None,
        };
        Some(Cue {
            tone: (prefs.sound && enabled).then_some(tone),
            color: prefs.visual.then_some(color),
        })
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn antigravity_routes_once_only_to_its_foreground_window() {
        let defaults = crate::config::default_bindings("windows");
        let mut router = Router::default();
        router.switch(Some("antigravity".into()));
        let expected = crate::platform::matches("antigravity", r"C:\Apps\Antigravity\Antigravity.exe");
        assert!(expected);
        assert!(!crate::platform::matches("antigravity", r"C:\Apps\Antigravity\uninstall Antigravity.exe"));
        for slot in ["antigravity:K01:press", "antigravity:K02:press", "antigravity:K12:press", "antigravity:K13:press"] {
            let binding = &defaults[slot];
            assert!(router.press(slot, true, router.generation, true, false, binding).is_none());
            router.press(slot, false, router.generation, true, false, binding);
            let action = router.press(slot, true, router.generation, true, expected, binding).unwrap();
            assert!(momentary_shortcut(slot, &action));
            assert!(crate::protocol::report(&action).is_some());
            assert!(router.press(slot, true, router.generation, true, expected, binding).is_none());
        }
    }
    #[test]
    fn joystick_commands_release_output_without_waiting_for_physical_center() {
        for platform in ["windows","macos"] {
            let defaults=crate::config::default_bindings(platform);
            for slot in ["workbuddy:JOY:left","workbuddy:JOY:right"] {
                let binding=&defaults[slot];let mut router=Router::default();router.switch(Some("workbuddy".into()));
                let mut keyboard=KeyboardHold::default();let now=std::time::Instant::now();
                let action=router.press(slot,true,router.generation,true,true,binding).unwrap();
                let tap=momentary_shortcut(slot,&action);assert!(tap);
                let report=crate::protocol::report(&action).unwrap();
                assert_eq!(keyboard.start(slot,report.clone(),Some("workbuddy".into()),now,tap),Some(report));
                // 发完按下立即恢复空报告；即便未收到物理松开，系统也不会持续重复。
                assert_eq!(keyboard.report(),"00000000000000");assert!(!keyboard.is_active());
                for _ in 0..10 {assert!(router.press(slot,true,router.generation,true,true,binding).is_none());}
                router.press(slot,false,router.generation,true,true,binding);
                assert!(router.press(slot,true,router.generation,true,true,binding).is_some());
                let mut custom=binding.clone();custom.key="ArrowLeft".into();assert!(!momentary_shortcut(slot,&custom));
                assert!(momentary_shortcut("workbuddy:K10:press",binding));
                assert!(!momentary_shortcut("deepseek:K10:press",binding));
            }
        }
    }
    #[test]
    fn volume_routes_globally_once_per_press_and_rejects_stale_or_offline_events() {
        let mut b = crate::config::Config::default().bindings["workbuddy:ENC:cw"].clone();
        b.action="volume-up".into(); b.key.clear(); b.modifiers.clear(); b.foreground_only=false;
        let mut r=Router::default(); r.switch(Some("workbuddy".into()));
        let slot="workbuddy:ENC:cw";
        for _ in 0..3 {
            assert!(r.press(slot,true,r.generation,true,false,&b).is_some());
            assert!(r.press(slot,true,r.generation,true,false,&b).is_none());
            r.press(slot,false,r.generation,true,false,&b);
        }
        assert!(r.press(slot,true,r.generation-1,true,true,&b).is_none());
        assert!(r.press(slot,true,r.generation,false,true,&b).is_none());
        r.press(slot,false,r.generation,true,true,&b);
        b.foreground_only=true;
        assert!(r.press(slot,true,r.generation,true,false,&b).is_none());
        r.press(slot,false,r.generation,true,true,&b);
        assert!(r.press(slot,true,r.generation,true,true,&b).is_some());
        r.switch(Some("claude-desktop".into()));
        assert!(r.press(slot,true,r.generation,true,true,&b).is_none());
    }
    #[test]
    fn keyboard_hold_merges_shared_modifiers_and_releases_only_its_slot() {
        let now = std::time::Instant::now();
        let mut held = KeyboardHold::default();
        assert_eq!(held.press("a", "01040000000000".into(), None, now).as_deref(), Some("01040000000000"));
        assert_eq!(held.press("b", "01050000000000".into(), None, now).as_deref(), Some("01040500000000"));
        assert_eq!(held.release("a").as_deref(), Some("01050000000000"));
        assert_eq!(held.release("b").as_deref(), Some("00000000000000"));
        assert!(held.release("b").is_none());
    }
    #[test]
    fn keyboard_hold_focus_timeout_and_rotary_pulse_preserve_global_keys() {
        let now = std::time::Instant::now();
        let mut held = KeyboardHold::default();
        held.press("global", "40000000000000".into(), None, now);
        held.press("local", "01040000000000".into(), Some("workbuddy.exe".into()), now);
        assert!(held.release_if_invalid(Some("workbuddy.exe"), now).is_none());
        assert_eq!(held.with_report("00050000000000").as_deref(), Some("41040500000000"));
        // 脉冲完成后恢复原报告，不取消其他物理按住的键。
        assert_eq!(held.report(), "41040000000000");
        assert_eq!(held.release_if_invalid(Some("other.exe"), now).as_deref(), Some("40000000000000"));
        assert!(held.release_if_invalid(None, now).is_none());
        assert_eq!(held.release_if_invalid(None, now + std::time::Duration::from_secs(300)).as_deref(), Some("00000000000000"));
        assert!(!held.is_active());
    }
    #[test]
    fn keyboard_hold_overflow_does_not_drop_existing_keys_and_clear_releases_all() {
        let now = std::time::Instant::now();
        let mut held = KeyboardHold::default();
        held.press("six", "00040506070809".into(), None, now).unwrap();
        assert!(held.press("seven", "000A0000000000".into(), None, now).is_none());
        assert_eq!(held.report(), "00040506070809");
        assert!(held.release("seven").is_none());
        held.clear(); assert_eq!(held.report(), "00000000000000");
    }
    #[test]
    fn claude_native_voice_default_routes_only_in_foreground_and_releases_chord() {
        let slot="claude-desktop:K11:press";let now=std::time::Instant::now();
        for (platform,expected) in [("windows","01070000000000"),("macos","08070000000000")] {
            let binding=&crate::config::default_bindings(platform)[slot];
            let mut router=Router::default();router.switch(Some("claude-desktop".into()));
            assert!(router.press(slot,true,1,true,false,binding).is_none());router.press(slot,false,1,true,false,binding);
            let action=router.press(slot,true,1,true,true,binding).unwrap();let report=crate::protocol::report(&action).unwrap();assert_eq!(report,expected);
            assert!(router.press(slot,true,1,true,true,binding).is_none());
            let mut held=KeyboardHold::default();held.press(slot,report,Some("claude.exe".into()),now);
            assert_eq!(held.release(slot).as_deref(),Some("00000000000000"));
            held.press(slot,expected.into(),Some("claude.exe".into()),now);
            assert_eq!(held.release_if_invalid(Some("other.exe"),now).as_deref(),Some("00000000000000"));
        }
    }
    #[test]
    fn claude_ime_voice_holds_right_alt_until_release_and_requires_focus() {
        let slot = "claude-desktop:K11:press";
        let binding = &Binding{name:"输入法语音".into(),action:"ime-voice".into(),modifiers:vec![],key:String::new(),extra_keys:vec![],foreground_only:true};
        let mut router = Router::default();
        router.switch(Some("claude-desktop".into()));
        assert!(router.press(slot, true, 1, true, false, binding).is_none());
        router.press(slot, false, 1, true, false, binding);
        let action = router.press(slot, true, 1, true, true, binding).unwrap();
        assert_eq!(crate::protocol::report(&action).as_deref(), Some("40000000000000"));
        let now = std::time::Instant::now();
        let mut voice = VoiceHold::default();
        voice.start(slot, "claude.exe".into(), now);
        assert!(!voice.release_if_invalid(Some("claude.exe"), now + std::time::Duration::from_secs(2)));
        assert!(voice.release_for_event(slot, false));
        assert!(!voice.is_active());
        voice.start(slot, "claude.exe".into(), now);
        assert!(voice.release_if_invalid(Some("other.exe"), now));
        assert!(router.press(slot, true, 1, true, true, binding).is_none());
    }
    #[test]
    fn voice_hold_release_and_focus_cancellation_do_not_restart_held_key() {
        let slot = "workbuddy:K11:press";
        let b = &crate::config::default_bindings("windows")[slot];
        let mut router = Router::default();
        router.switch(Some("workbuddy".into()));
        let mut voice = VoiceHold::default();
        let now = std::time::Instant::now();
        let action = router.press(slot, true, 1, true, true, b).unwrap();
        assert_eq!(crate::protocol::report(&action).as_deref(), Some("04000000000000"));
        voice.start(slot, "workbuddy.exe".into(), now);
        assert!(!voice.release_for_event(slot, true));
        assert!(router.press(slot, true, 1, true, true, b).is_none());
        assert!(!voice.release_if_invalid(Some("workbuddy.exe"), now + std::time::Duration::from_secs(5)));
        assert!(voice.release_if_invalid(Some("other.exe"), now));
        assert!(!voice.is_active());
        // 切回应用也不能重新录音，必须先物理松开。
        assert!(router.press(slot, true, 1, true, true, b).is_none());
        router.press(slot, false, 1, true, false, b);
        assert!(router.press(slot, true, 1, true, true, b).is_some());
        voice.start(slot, "workbuddy.exe".into(), now);
        assert!(voice.release_for_event(slot, false));
        assert!(!voice.release_for_event(slot, false));
        router.disconnect();
        assert!(router.press(slot, true, 1, true, true, b).is_none());
        assert!(router.press(slot, true, 2, false, true, b).is_none());
    }
    #[test]
    fn voice_other_actions_and_timeout_release_alt() {
        let now = std::time::Instant::now();
        let slot = "workbuddy:K11:press";
        let mut voice = VoiceHold::default();
        voice.start(slot, "workbuddy.exe".into(), now);
        assert!(!voice.release_for_event("workbuddy:K13:press", false));
        assert!(voice.release_for_event("workbuddy:K13:press", true));
        voice.start(slot, "workbuddy.exe".into(), now);
        assert!(voice.release_if_invalid(None, now));
        voice.start(slot, "workbuddy.exe".into(), now);
        assert!(voice.release_if_invalid(Some("workbuddy.exe"), now + std::time::Duration::from_secs(300)));
    }
    #[test]
    fn scroll_is_local_once_per_pulse_and_never_a_keyboard_report() {
        let bindings = crate::config::default_bindings("windows");
        let slot = "workbuddy:ENC:cw";
        let binding = &bindings[slot];
        assert_eq!(binding.action, "scroll-up");
        assert!(crate::protocol::report(binding).is_none());
        let mut router = Router::default();
        router.switch(Some("workbuddy".into()));
        assert!(router.press(slot, true, 1, true, false, binding).is_none());
        router.press(slot, false, 1, true, false, binding);
        assert!(router.press(slot, true, 1, true, true, binding).is_some());
        assert!(router.press(slot, true, 1, true, true, binding).is_none());
        router.press(slot, false, 1, true, true, binding);
        assert!(router.press(slot, true, 1, false, true, binding).is_none());
        router.disconnect();
        assert!(router.press(slot, true, 1, true, true, binding).is_none());
    }
    #[test]
    fn global_wake_obeys_connection_profile_and_press_latch() {
        let presets = crate::config::default_bindings("windows");
        let slot = "workbuddy:ENC:press";
        let b = &presets[slot];
        assert!(!b.foreground_only);
        assert_eq!(crate::protocol::report(b).as_deref(), Some("061A0000000000"));
        let mut r = Router::default();
        r.switch(Some("workbuddy".into()));
        assert!(r.press(slot, true, 1, true, false, b).is_some());
        assert!(r.press(slot, true, 1, true, false, b).is_none());
        r.press(slot, false, 1, true, false, b);
        assert!(r.press(slot, true, 1, true, false, b).is_some());
        r.disconnect();
        assert!(r.press(slot, true, 1, true, false, b).is_none());
        assert!(r.press(slot, true, 2, false, false, b).is_none());
        r.switch(Some("codex-desktop".into()));
        assert!(r.press(slot, true, 3, true, false, b).is_none());
        r.switch(Some("workbuddy".into()));
        let local = &presets["workbuddy:K12:press"];
        assert!(r.press("workbuddy:K12:press", true, 4, true, false, local).is_none());
    }
    #[test]
    fn once_per_press_and_stale_generation() {
        let mut r = Router::default();
        r.switch(Some("workbuddy".into()));
        let b = Binding {
            name: "测试".into(),
            action: "shortcut".into(),
            modifiers: vec![],
            key: "A".into(),
            extra_keys: vec![],
            foreground_only: true,
        };
        assert!(r
            .press("workbuddy:K01:press", true, 1, true, true, &b)
            .is_some());
        assert!(r
            .press("workbuddy:K01:press", true, 1, true, true, &b)
            .is_none());
        r.press("workbuddy:K01:press", false, 1, true, true, &b);
        assert!(r
            .press("workbuddy:K01:press", true, 1, true, false, &b)
            .is_none());
        r.switch(Some("codex-cli".into()));
        assert!(r
            .press("workbuddy:K01:press", true, 1, true, true, &b)
            .is_none());
        assert!(r
            .press("workbuddy:K01:press", true, 2, true, true, &b)
            .is_none());
    }
    #[test]
    fn completion_wait_mute_and_replay() {
        let mut n = Notifications::default();
        let mut p = Cues::default();
        assert_eq!(
            n.receive(1, 1, "turn1", Outcome::Completed, true, &p)
                .unwrap()
                .tone,
            Some("short")
        );
        assert!(n
            .receive(1, 1, "turn1", Outcome::Completed, true, &p)
            .is_none());
        assert!(n
            .receive(0, 1, "turn2", Outcome::Completed, true, &p)
            .is_none());
        assert!(n
            .receive(1, 1, "turn3", Outcome::Completed, false, &p)
            .is_none());
        assert!(n
            .receive(1, 1, "turn4", Outcome::Cancelled, true, &p)
            .is_none());
        assert_eq!(
            n.receive(1, 1, "turn5", Outcome::Failed, true, &p)
                .unwrap()
                .tone,
            None
        );
        assert_eq!(
            n.receive(1, 1, "request1", Outcome::Waiting, true, &p)
                .unwrap()
                .tone,
            Some("double")
        );
        p.sound = false;
        let cue = n
            .receive(1, 1, "turn6", Outcome::Completed, true, &p)
            .unwrap();
        assert_eq!(cue.tone, None);
        assert_eq!(cue.color, Some("green"));
    }
}
