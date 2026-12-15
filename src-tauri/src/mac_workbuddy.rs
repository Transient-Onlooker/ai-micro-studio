//! Native Mac WorkBuddy adapter. Only explicit hardware events can commit an action.
//! WorkBuddy 5.9.x/5.11.3 scoped DOM classes come from their shipped controls.
//! Unknown/ambiguous structures fail closed; option labels are never selectors.
#[path = "mac_workbuddy_ax.rs"]
mod ax;
#[path = "mac_workbuddy_overlay.rs"]
mod overlay;
pub(crate) use ax::{trace_scroll, AutoreleasePool};
use ax::{Budget, Obj};
pub use overlay::initialize;
use std::{
    collections::hash_map::DefaultHasher,
    hash::{Hash, Hasher},
    sync::{
        atomic::{AtomicBool, AtomicUsize, Ordering},
        mpsc::{self, Receiver, SyncSender},
        Arc,
    },
    time::{Duration, Instant},
};
pub fn foreground_window() -> isize {
    let _pool = AutoreleasePool::new();
    objc2_app_kit::NSWorkspace::sharedWorkspace()
        .frontmostApplication()
        .filter(|a| {
            a.bundleURL()
                .and_then(|u| u.path())
                .is_some_and(|p| crate::platform::matches("workbuddy", &p.to_string()))
        })
        .map(|a| a.processIdentifier() as isize)
        .unwrap_or(0)
}
fn family(classes: &[String], prefix: &str) -> bool {
    classes.iter().any(|c| c.starts_with(prefix))
}
fn exact(classes: &[String], name: &str) -> bool {
    classes.iter().any(|c| c == name)
}
// Keep module scopes explicit: a generic "container" or historical message
// must never be treated as the current unanswered question.
fn question_family(classes: &[String], name: &str) -> bool {
    ["ggdxn", "1eldq"]
        .iter()
        .any(|scope| family(classes, &format!("_{name}_{scope}_")))
}
fn panel_class(classes: &[String]) -> bool {
    question_family(classes, "questionFloating")
        || family(classes, "_container_uq4jg_")
        || exact(classes, "tool-approval-menu")
}
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
enum Kind {
    Option,
    Input,
    Advance,
}
struct Choice<T = Obj> {
    element: T,
    outline: T,
    kind: Kind,
    enabled: bool,
}
// The outer option and its nested hit area are one choice. Prefer the actionable child.
fn insert_choice<T: PartialEq>(choices: &mut Vec<Choice<T>>, choice: Choice<T>) {
    if let Some(i) = choices.iter().position(|old| old.outline == choice.outline) {
        if choice.element != choice.outline {
            choices[i] = choice;
        }
    } else {
        choices.push(choice);
    }
}
fn prune_branch(classes: &[String], body: bool) -> bool {
    exact(classes, "conversation-sidebar") || (!body && exact(classes, "conversation-timeline"))
}
fn identity_content(classes: &[String], role: &str) -> bool {
    !question_family(classes, "selectedCount")
        && (role == "AXStaticText"
            || question_family(classes, "title")
            || question_family(classes, "pageInfo")
            || family(classes, "_title_uq4jg_"))
}
struct Panel {
    root: Obj,
    identity: u64,
    choices: Vec<Choice>,
    advance: Option<Obj>,
    multi: bool,
}
fn cycle(index: Option<usize>, count: usize, previous: bool) -> Option<usize> {
    if count == 0 {
        return None;
    }
    Some(match index.filter(|i| *i < count) {
        Some(i) if previous => (i + count - 1) % count,
        Some(i) => (i + 1) % count,
        None if previous => count - 1,
        None => 0,
    })
}
fn find_root(win: &Obj, b: &mut Budget, body: bool) -> Result<Option<Obj>, String> {
    let mut found = vec![];
    let mut flattened_roots = vec![];
    let bounds = win.bounds(b)?.ok_or("当前窗口区域不可用")?;
    ax::walk(win, b, |e, c, role, b| {
        if !body
            && role == "AXGroup"
            && exact(c, "conversation-shell__main")
            && e.bool_attr("AXHidden", b)? != Some(true)
            && e.bounds(b)?
                .is_some_and(|r| r.intersection(bounds).is_some())
        {
            flattened_roots.push(e.clone());
        }
        if (body && exact(c, "conversation-timeline")) || (!body && panel_class(c)) {
            if e.bool_attr("AXHidden", b)? != Some(true)
                && e.bounds(b)?
                    .is_some_and(|r| r.intersection(bounds).is_some())
            {
                found.push(e.clone());
            }
            return Ok(false);
        }
        // Completed messages, preview panes and task lists cannot be pending questions.
        if prune_branch(c, body) {
            return Ok(false);
        }
        Ok(true)
    })?;
    if !body && found.is_empty() && flattened_roots.len() == 1 {
        return Ok(flattened_roots.pop());
    }
    if found.len() > 1 {
        return Err("发现多个候选面板，请先关闭多余面板".into());
    }
    Ok(found.pop())
}
// Chromium can omit the question wrapper from the native AX tree. Only a
// complete set of scoped live-question controls may identify that flat layout.
fn flat_question_signature<'a>(nodes: impl Iterator<Item = (&'a [String], &'a str)>) -> bool {
    let nodes: Vec<_> = nodes.collect();
    ["ggdxn", "1eldq"].iter().any(|scope| {
        let has = |name: &str, role: &str| {
            nodes
                .iter()
                .filter(|(c, r)| *r == role && family(c, &format!("_{name}_{scope}_")))
                .count()
        };
        has("optionItem", "AXButton") >= 1
            && has("skipAllBtn", "AXButton") == 1
            && has("customInput", "AXTextField") == 1
    })
}
fn read_panel(win: &Obj, b: &mut Budget) -> Result<Option<Panel>, String> {
    let Some(root) = find_root(win, b, false)? else {
        return Ok(None);
    };
    let flattened = exact(&root.classes(b)?, "conversation-shell__main");
    let mut nodes = vec![];
    ax::walk(&root, b, |e, c, role, b| {
        if flattened && prune_branch(c, false) {
            return Ok(false);
        }
        if nodes.len() > 240 {
            return Err("选项面板结构过大，已停止操作".into());
        }
        nodes.push((
            e.clone(),
            c.to_vec(),
            role.to_owned(),
            e.bool_attr("AXEnabled", b)? != Some(false),
        ));
        Ok(role != "AXTextField" && !question_family(c, "selectedCount"))
    })?;
    if flattened
        && !flat_question_signature(nodes.iter().map(|(_, c, r, _)| (c.as_slice(), r.as_str())))
    {
        return Ok(None);
    }
    let mut choices = vec![];
    let mut advance = None;
    let mut multi = false;
    let mut identity = DefaultHasher::new();
    root.id().hash(&mut identity);
    win.id().hash(&mut identity);
    for (e, c, role, enabled) in &nodes {
        if identity_content(c, role) {
            e.text_attr("AXValue", b)?.hash(&mut identity);
            e.text_attr("AXTitle", b)?.hash(&mut identity);
        }
        if question_family(c, "checkbox") {
            multi = true;
        }
        let kind = if question_family(c, "customInput") && role == "AXTextField" {
            Some(Kind::Input)
        } else if (question_family(c, "optionItem") || family(c, "_optionItem_uq4jg_"))
            && role == "AXButton"
            || family(c, "_optionHitArea_uq4jg_")
            || exact(c, "approval-menu-item")
        {
            Some(Kind::Option)
        } else {
            None
        };
        if question_family(c, "iconBtn") && role == "AXButton" && *enabled {
            if advance.is_some() {
                return Err("提交按钮不唯一，已停止操作".into());
            }
            advance = Some(e.clone());
        }
        if let Some(kind) = kind {
            e.id().hash(&mut identity);
            (kind as u8).hash(&mut identity);
            if kind != Kind::Input {
                e.text_attr("AXTitle", b)?.hash(&mut identity);
                e.text_attr("AXDescription", b)?.hash(&mut identity);
            }
            let outline = if family(c, "_optionHitArea_uq4jg_") {
                e.attr("AXParent", b)?.unwrap_or_else(|| e.clone())
            } else {
                e.clone()
            };
            insert_choice(
                &mut choices,
                Choice {
                    element: e.clone(),
                    outline,
                    kind,
                    enabled: *enabled,
                },
            );
        }
    }
    // Multi-select needs an explicit final submission item as well as toggles.
    if multi {
        if let Some(e) = &advance {
            choices.push(Choice {
                element: e.clone(),
                outline: e.clone(),
                kind: Kind::Advance,
                enabled: true,
            });
        }
    }
    if choices.is_empty() || choices.len() > 40 {
        return Err("当前 WorkBuddy 选项结构暂不支持，请直接操作面板".into());
    }
    Ok(Some(Panel {
        root,
        identity: identity.finish(),
        choices,
        advance,
        multi,
    }))
}
#[derive(Debug, PartialEq, Eq)]
enum ConfirmAction {
    FocusInput,
    SubmitInput,
    Toggle,
    Commit,
}
#[derive(Clone, Copy)]
struct ConfirmContext {
    identity: u64,
    kind: Kind,
    enabled: bool,
    multi: bool,
    focused: bool,
    text_present: bool,
    submit_available: bool,
}
#[derive(Default)]
struct Selection {
    identity: Option<u64>,
    index: Option<usize>,
    editing: bool,
    submitted: Option<u64>,
}
impl Selection {
    fn clear(&mut self) {
        *self = Self::default();
    }
    fn reconcile(&mut self, panel: Option<u64>) -> bool {
        if self.identity != panel {
            self.clear();
            false
        } else {
            true
        }
    }
    fn reconcile_len(&mut self, identity: Option<u64>, count: usize) -> bool {
        if !self.reconcile(identity) {
            return false;
        }
        if self.index.is_some_and(|i| i >= count) {
            self.clear();
            return false;
        }
        true
    }
    fn active(&self) -> bool {
        self.index.is_some() || self.submitted.is_some()
    }
    fn confirm(&self, c: ConfirmContext) -> Result<ConfirmAction, &'static str> {
        if self.identity != Some(c.identity) || self.index.is_none() {
            return Err("面板已变化，请重新上下选择");
        }
        if self.submitted == Some(c.identity) {
            return Err("已提交，请等待面板更新");
        }
        if !c.enabled {
            return Err("当前选项不可用，请检查补充输入或等待面板更新");
        }
        if c.kind == Kind::Input {
            if !self.editing {
                return Ok(ConfirmAction::FocusInput);
            }
            if !c.focused {
                return Err("输入焦点已变化，请重新选择其他补充");
            }
            if !c.text_present {
                return Err("请先填写其他补充");
            }
            if !c.submit_available {
                return Err("提交按钮尚不可用，请先完成输入");
            }
            return Ok(ConfirmAction::SubmitInput);
        }
        Ok(if c.multi && c.kind == Kind::Option {
            ConfirmAction::Toggle
        } else {
            ConfirmAction::Commit
        })
    }
}
struct Adapter {
    selection: Selection,
    outline: Arc<overlay::Outline>,
}
impl Adapter {
    fn clear(&mut self) {
        self.selection.clear();
        self.outline.show(None);
    }
    fn handle(
        &mut self,
        command: &str,
        expected_window: usize,
        b: &mut Budget,
    ) -> Result<(bool, String), String> {
        let win = ax::window(b)?;
        // A fresh scroll resolves the currently focused window/body itself.
        // Choice/confirm still require the pre-captured exact window identity.
        if !request_window_matches(command, expected_window, win.id()) {
            return Err("窗口已变化或正在初始化，请重新按键".into());
        }
        if command.starts_with("scroll-") {
            let body = find_root(&win, b, true)?.ok_or("尚未找到当前对话正文，请打开会话后重试")?;
            ax::scroll(&body, &win, command == "scroll-up", b)?;
            return Ok((false, "已请求浏览当前对话正文".into()));
        }
        let panel = read_panel(&win, b)?;
        let was_active = self.selection.active();
        let same = self.selection.reconcile_len(
            panel.as_ref().map(|p| p.identity),
            panel.as_ref().map_or(0, |p| p.choices.len()),
        );
        let Some(panel) = panel else {
            self.outline.show(None);
            return Ok((
                no_panel_passthrough(command, was_active),
                "当前没有待处理选项".into(),
            ));
        };
        if !same {
            self.outline.show(None);
        }
        if self.selection.submitted == Some(panel.identity) {
            return Ok((false, "已提交，请等待面板更新".into()));
        }
        if command == "next" || command == "previous" {
            let i = cycle(
                self.selection.index,
                panel.choices.len(),
                command == "previous",
            )
            .ok_or("没有可选项")?;
            let choice = &panel.choices[i];
            let rect = choice
                .outline
                .bounds(b)?
                .and_then(|r| win.bounds(b).ok().flatten().and_then(|w| r.intersection(w)))
                .ok_or("所选项不在可见区域，请先展开面板")?;
            b.check()?;
            self.selection.identity = Some(panel.identity);
            self.selection.index = Some(i);
            self.selection.editing = false;
            self.outline.show(Some(rect));
            return Ok((
                false,
                format!(
                    "已选中：{}/{}{}",
                    i + 1,
                    panel.choices.len(),
                    if choice.kind == Kind::Input {
                        "（其他补充，按确认进入输入）"
                    } else if !choice.enabled {
                        "（当前不可用）"
                    } else {
                        ""
                    }
                ),
            ));
        }
        if command != "confirm" {
            return Err("不支持的界面操作".into());
        }
        let Some(i) = self.selection.index.filter(|_| same) else {
            return Ok((false, "面板已变化，请重新上下选择".into()));
        };
        let choice = panel.choices.get(i).ok_or("选项已变化，请重新选择")?;
        let input = choice.kind == Kind::Input && self.selection.editing;
        let decision = self.selection.confirm(ConfirmContext {
            identity: panel.identity,
            kind: choice.kind,
            enabled: choice.enabled,
            multi: panel.multi,
            focused: input && choice.element.bool_attr("AXFocused", b)? == Some(true),
            text_present: input && !choice.element.text_attr("AXValue", b)?.trim().is_empty(),
            submit_available: panel.advance.is_some(),
        });
        let decision = match decision {
            Ok(d) => d,
            Err(message) => return Ok((false, message.into())),
        };
        if !ax::input_clear() {
            return Err("请先松开修饰键和鼠标按键".into());
        }
        b.check()?;
        if ax::window(b)? != win
            || {
                let c = panel.root.classes(b)?;
                !panel_class(&c) && !exact(&c, "conversation-shell__main")
            }
            || panel.root.bool_attr("AXHidden", b)? == Some(true)
        {
            return Err("窗口或面板已变化，请重新选择".into());
        }
        match decision {
            ConfirmAction::FocusInput => {
                choice.element.set_true("AXFocused", b)?;
                if choice.element.bool_attr("AXFocused", b)? != Some(true) {
                    return Err("补充输入框未获得焦点，请直接点击输入框".into());
                }
                self.selection.editing = true;
                return Ok((false, "已进入其他补充，输入后再按确认".into()));
            }
            ConfirmAction::SubmitInput => {
                self.selection.submitted = Some(panel.identity);
                self.outline.show(None);
                panel.advance.as_ref().ok_or("提交按钮已变化")?.press(b)?;
            }
            ConfirmAction::Commit => {
                self.selection.submitted = Some(panel.identity);
                self.outline.show(None);
                choice.element.press(b)?;
            }
            ConfirmAction::Toggle => {
                choice.element.press(b)?;
            }
        }
        Ok((false, "已确认当前选项".into()))
    }
    fn refresh(&mut self, b: &mut Budget) -> Result<bool, String> {
        if !self.selection.active() {
            return Ok(false);
        }
        let win = ax::window(b)?;
        let panel = read_panel(&win, b)?;
        let same = self.selection.reconcile_len(
            panel.as_ref().map(|p| p.identity),
            panel.as_ref().map_or(0, |p| p.choices.len()),
        );
        if !same {
            self.outline.show(None);
        } else if let (Some(panel), Some(index)) = (panel, self.selection.index) {
            if self.selection.submitted.is_none() {
                let choice = panel.choices.get(index).ok_or("所选项已消失，请重新选择")?;
                self.outline.show(choice.outline.bounds(b)?);
            }
        }
        Ok(self.selection.active())
    }
}
fn request_window_matches(command: &str, expected: usize, current: usize) -> bool {
    (expected != 0 && expected == current)
        || (matches!(command, "scroll-up" | "scroll-down") && expected == 0)
}
fn no_panel_passthrough(command: &str, had_selection: bool) -> bool {
    !had_selection && matches!(command, "next" | "previous" | "confirm")
}
struct Request {
    command: String,
    window: isize,
    window_id: usize,
    report: Option<String>,
    at: Instant,
}
pub struct Reply {
    pub window: isize,
    pub report: Option<String>,
    pub message: String,
    pub failed: bool,
    selected: bool,
    tracked: bool,
    at: Instant,
}
impl Reply {
    pub fn fresh(&self) -> bool {
        self.at.elapsed() < Duration::from_millis(350)
    }
}
pub struct Service {
    tx: SyncSender<Request>,
    rx: Receiver<Reply>,
    stop: Arc<AtomicBool>,
    outline: Arc<overlay::Outline>,
    window_id: Arc<AtomicUsize>,
    pending: usize,
    selected: bool,
    disconnected: bool,
    last_window: isize,
}
impl Service {
    pub fn new() -> Self {
        let (tx, input) = mpsc::sync_channel::<Request>(12);
        let (output, rx) = mpsc::channel();
        let stop = Arc::new(AtomicBool::new(false));
        let cancelled = stop.clone();
        let outline = Arc::new(overlay::Outline::new());
        let worker_outline = outline.clone();
        let window_id = Arc::new(AtomicUsize::new(0));
        let worker_window = window_id.clone();
        std::thread::spawn(move || {
            let mut adapter = Adapter {
                selection: Selection::default(),
                outline: worker_outline,
            };
            let mut last = Instant::now();
            while !cancelled.load(Ordering::SeqCst) {
                let context_budget = Budget::new(Instant::now(), &cancelled, foreground_window());
                worker_window.store(
                    ax::window(&context_budget).map(|w| w.id()).unwrap_or(0),
                    Ordering::SeqCst,
                );
                match input.recv_timeout(Duration::from_millis(100)) {
                    Ok(r) => {
                        let mut budget = Budget::new(r.at, &cancelled, r.window);
                        let result = if r.window == 0 || r.at.elapsed() > Duration::from_millis(200)
                        {
                            Err("本次按键已过期，请重新按键".into())
                        } else {
                            adapter.handle(&r.command, r.window_id, &mut budget)
                        };
                        if r.command.starts_with("scroll-") {
                            trace_scroll(
                                "worker",
                                serde_json::json!({"up":r.command=="scroll-up","ageMs":r.at.elapsed().as_millis(),"error":result.as_ref().err()}),
                            );
                        }
                        let (pass, message) = match result {
                            Ok(v) => v,
                            Err(e) => {
                                if adapter.selection.submitted.is_none() {
                                    adapter.clear();
                                } else {
                                    adapter.outline.show(None);
                                }
                                (false, e)
                            }
                        };
                        if cancelled.load(Ordering::SeqCst) {
                            break;
                        }
                        let _ = output.send(Reply {
                            window: r.window,
                            report: if pass { r.report } else { None },
                            message,
                            failed: false,
                            selected: adapter.selection.active(),
                            tracked: matches!(r.command.as_str(), "next" | "previous" | "confirm"),
                            at: if pass { r.at } else { Instant::now() },
                        });
                        last = Instant::now();
                    }
                    Err(mpsc::RecvTimeoutError::Disconnected) => break,
                    Err(mpsc::RecvTimeoutError::Timeout) => {
                        if adapter.selection.active() && last.elapsed() > Duration::from_millis(200)
                        {
                            let at = Instant::now();
                            let mut b = Budget::new(at, &cancelled, foreground_window());
                            let active = adapter.refresh(&mut b).unwrap_or_else(|_| {
                                adapter.clear();
                                false
                            });
                            if !active {
                                let _ = output.send(Reply {
                                    window: foreground_window(),
                                    report: None,
                                    message: "选项面板已变化，旧选择已取消".into(),
                                    failed: false,
                                    selected: false,
                                    tracked: false,
                                    at,
                                });
                            }
                            last = Instant::now();
                        }
                    }
                }
            }
            adapter.clear();
        });
        Self {
            tx,
            rx,
            stop,
            outline,
            window_id,
            pending: 0,
            selected: false,
            disconnected: false,
            last_window: foreground_window(),
        }
    }
    pub fn intercepts_confirm(&self) -> bool {
        self.pending > 0 || self.selected
    }
    pub fn send(&mut self, command: &str, report: Option<String>) -> Result<(), String> {
        let window = foreground_window();
        self.tx
            .try_send(Request {
                command: command.into(),
                window,
                window_id: self.window_id.load(Ordering::SeqCst),
                report,
                at: Instant::now(),
            })
            .map_err(|_| "操作较快，请稍后重试")?;
        self.last_window = window;
        if matches!(command, "next" | "previous" | "confirm") {
            self.pending += 1;
        }
        Ok(())
    }
    pub fn poll(&mut self) -> Option<Reply> {
        if self.disconnected {
            return None;
        }
        let r = match self.rx.try_recv() {
            Ok(r) => r,
            Err(mpsc::TryRecvError::Empty) => return None,
            Err(mpsc::TryRecvError::Disconnected) => {
                self.disconnected = true;
                self.pending = 0;
                self.selected = false;
                self.outline.show(None);
                return Some(Reply {
                    window: self.last_window,
                    report: None,
                    message: "界面适配线程已退出，本次操作已取消，请重新按键".into(),
                    failed: true,
                    selected: false,
                    tracked: false,
                    at: Instant::now(),
                });
            }
        };
        if r.tracked {
            self.pending = self.pending.saturating_sub(1);
        }
        self.selected = r.selected;
        Some(r)
    }
}
impl Drop for Service {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::SeqCst);
        self.outline.show(None);
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn cold_start_scroll_resolves_current_window_but_choices_fail_closed() {
        assert!(request_window_matches("scroll-up", 0, 42));
        assert!(request_window_matches("scroll-down", 42, 42));
        assert!(!request_window_matches("scroll-up", 41, 42));
        for command in ["next", "previous", "confirm"] {
            assert!(!request_window_matches(command, 0, 42));
            assert!(!request_window_matches(command, 41, 42));
            assert!(request_window_matches(command, 42, 42));
        }
    }

    #[test]
    fn wraps_both_ends_including_other_and_multi_submit() {
        for n in [1, 3, 5] {
            assert_eq!(cycle(None, n, false), Some(0));
            assert_eq!(cycle(None, n, true), Some(n - 1));
            assert_eq!(cycle(Some(n - 1), n, false), Some(0));
            assert_eq!(cycle(Some(0), n, true), Some(n - 1));
        }
        assert_eq!(cycle(None, 0, false), None);
    }
    #[test]
    fn replaced_or_removed_panel_clears_edit_and_submit_latches() {
        for id in [None, Some(3)] {
            let mut s = Selection {
                identity: Some(2),
                index: Some(1),
                editing: true,
                submitted: Some(2),
            };
            assert!(!s.reconcile(id));
            assert!(!s.active());
            assert!(!s.editing);
            assert_eq!(s.submitted, None);
        }
    }
    #[test]
    fn same_panel_preserves_duplicate_submit_guard() {
        let mut s = Selection {
            identity: Some(2),
            submitted: Some(2),
            ..Default::default()
        };
        assert!(s.reconcile(Some(2)));
        assert!(s.active());
        assert_eq!(s.submitted, Some(2));
    }
    #[test]
    fn completed_question_and_generic_container_are_not_live_panels() {
        for name in [
            "ask-user-question",
            "_container_other_42",
            "conversation-timeline",
        ] {
            assert!(!panel_class(&[name.into()]));
        }
        assert!(panel_class(&["_questionFloating_ggdxn_13".into()]));
        assert!(panel_class(&["_questionFloating_1eldq_13".into()]));
        assert!(!panel_class(&["_questionFloatingSlideUp_1eldq_1".into()]));
        assert!(!panel_class(&["_questionFloating_unknown_13".into()]));
    }
    #[test]
    fn current_question_controls_are_scoped_and_identity_excludes_live_counters() {
        for (name, class) in [
            ("optionItem", "_optionItem_1eldq_204"),
            ("customInput", "_customInput_1eldq_356"),
            ("checkbox", "_checkbox_1eldq_245"),
            ("iconBtn", "_iconBtn_1eldq_466"),
        ] {
            assert!(question_family(&[class.into()], name));
        }
        assert!(!question_family(
            &["_customInputRow_1eldq_356".into()],
            "customInput"
        ));
        assert!(!question_family(
            &["_iconBtnDisabled_1eldq_484".into()],
            "iconBtn"
        ));
        assert!(!identity_content(
            &["_selectedCount_1eldq_434".into()],
            "AXStaticText"
        ));
        assert!(identity_content(&["_pageInfo_1eldq_150".into()], "AXGroup"));
    }
    #[test]
    fn flattened_question_requires_complete_controls_in_the_same_scope() {
        let mut nodes = vec![
            (vec!["_optionItem_1eldq_204".into()], "AXButton"),
            (vec!["_skipAllBtn_1eldq_159".into()], "AXButton"),
            (vec!["_customInput_1eldq_356".into()], "AXTextField"),
        ];
        assert!(flat_question_signature(
            nodes.iter().map(|(c, r)| (c.as_slice(), *r))
        ));
        assert!(!flat_question_signature(
            nodes[..2].iter().map(|(c, r)| (c.as_slice(), *r))
        ));
        nodes[2].0 = vec!["_customInput_ggdxn_356".into()];
        assert!(!flat_question_signature(
            nodes.iter().map(|(c, r)| (c.as_slice(), *r))
        ));
        assert!(!flat_question_signature(std::iter::empty()));
    }
    #[test]
    fn viewport_intersection_handles_negative_displays_and_occlusion() {
        let a = ax::Rect {
            origin: ax::Point { x: -100.0, y: 10.0 },
            size: ax::Size {
                width: 80.0,
                height: 40.0,
            },
        };
        assert!(a.intersection(a).is_some());
        assert!(a
            .intersection(ax::Rect {
                origin: ax::Point { x: 0.0, y: 0.0 },
                size: a.size
            })
            .is_none());
    }
    #[test]
    fn cancellation_rejects_before_any_ax_call() {
        let stop = AtomicBool::new(true);
        assert!(Budget::new(Instant::now(), &stop, 1).check().is_err());
        let stop = AtomicBool::new(false);
        assert!(
            Budget::new(Instant::now() - Duration::from_secs(1), &stop, 1)
                .check()
                .is_err()
        );
    }
}

#[cfg(test)]
mod interaction_fixture {
    use super::*;
    fn context(kind: Kind) -> ConfirmContext {
        ConfirmContext {
            identity: 101,
            kind,
            enabled: true,
            multi: false,
            focused: false,
            text_present: false,
            submit_available: false,
        }
    }
    fn selected(index: usize) -> Selection {
        Selection {
            identity: Some(101),
            index: Some(index),
            ..Default::default()
        }
    }
    #[test]
    fn synthetic_question_other_input_requires_two_distinct_confirms_and_cannot_repeat() {
        let mut state = selected(0);
        let choices = [Kind::Option, Kind::Option, Kind::Input];
        let mut commits = 0;
        for expected in [1, 2, 0, 1, 2] {
            state.index = cycle(state.index, choices.len(), false);
            assert_eq!(state.index, Some(expected));
        }
        let mut input = context(Kind::Input);
        assert_eq!(state.confirm(input), Ok(ConfirmAction::FocusInput));
        assert_eq!(commits, 0);
        state.editing = true;
        assert!(state.confirm(input).is_err()); // no focus receipt
        input.focused = true;
        assert!(state.confirm(input).is_err()); // empty input
        input.text_present = true;
        assert!(state.confirm(input).is_err()); // no submit control
        input.submit_available = true;
        assert_eq!(state.confirm(input), Ok(ConfirmAction::SubmitInput));
        state.submitted = Some(101);
        commits += 1;
        for _ in 0..12 {
            assert!(state.confirm(input).is_err());
        }
        assert_eq!(commits, 1);
    }
    #[test]
    fn disabled_options_and_missing_selection_never_commit() {
        let c = context(Kind::Option);
        assert!(Selection::default().confirm(c).is_err());
        assert!(selected(0)
            .confirm(ConfirmContext {
                enabled: false,
                ..c
            })
            .is_err());
    }
    #[test]
    fn changing_panel_between_navigation_and_confirm_never_submits() {
        let mut s = selected(1);
        let c = ConfirmContext {
            identity: 102,
            ..context(Kind::Option)
        };
        assert!(s.confirm(c).is_err());
        s.reconcile(Some(102));
        assert!(s.confirm(c).is_err());
    }
    #[test]
    fn input_focus_loss_and_empty_text_do_not_fall_back_to_chat_enter() {
        let mut s = selected(2);
        s.editing = true;
        let c = ConfirmContext {
            focused: true,
            text_present: true,
            submit_available: true,
            ..context(Kind::Input)
        };
        assert!(s
            .confirm(ConfirmContext {
                focused: false,
                ..c
            })
            .is_err());
        assert!(s
            .confirm(ConfirmContext {
                text_present: false,
                ..c
            })
            .is_err());
        assert!(s.active());
    }
    #[test]
    fn multi_select_toggles_without_submitting_and_has_explicit_finish() {
        let s = selected(0);
        assert_eq!(
            s.confirm(ConfirmContext {
                multi: true,
                ..context(Kind::Option)
            }),
            Ok(ConfirmAction::Toggle)
        );
        assert_eq!(
            s.confirm(ConfirmContext {
                multi: true,
                ..context(Kind::Advance)
            }),
            Ok(ConfirmAction::Commit)
        );
    }
    #[test]
    fn single_approval_commits_only_the_explicitly_selected_choice() {
        let s = selected(1);
        assert_eq!(s.confirm(context(Kind::Option)), Ok(ConfirmAction::Commit));
        let mut done = s;
        done.submitted = Some(101);
        assert!(done.confirm(context(Kind::Option)).is_err());
    }
    #[test]
    fn ordinary_chat_confirm_has_no_selection_after_panel_removal() {
        let mut s = selected(2);
        s.editing = true;
        s.reconcile(None);
        assert!(!s.active());
        assert!(s.confirm(context(Kind::Input)).is_err());
    }
}

#[cfg(test)]
mod structure_fixture {
    use super::*;
    #[test]
    fn parent_option_and_child_hit_area_are_one_entry_in_either_order() {
        for reversed in [false, true] {
            let mut c = vec![];
            let row = Choice {
                element: 10,
                outline: 10,
                kind: Kind::Option,
                enabled: true,
            };
            let hit = Choice {
                element: 11,
                outline: 10,
                kind: Kind::Option,
                enabled: true,
            };
            if reversed {
                insert_choice(&mut c, hit);
                insert_choice(&mut c, row);
            } else {
                insert_choice(&mut c, row);
                insert_choice(&mut c, hit);
            }
            insert_choice(
                &mut c,
                Choice {
                    element: 20,
                    outline: 20,
                    kind: Kind::Input,
                    enabled: true,
                },
            );
            assert_eq!(c.len(), 2);
            assert_eq!(c[0].element, 11);
            assert_eq!(c[1].kind, Kind::Input);
        }
    }
    #[test]
    fn reused_root_and_options_cannot_hide_a_changed_question_or_page() {
        let hash = |question: &str, page: &str| {
            let mut h = DefaultHasher::new();
            101usize.hash(&mut h);
            [1usize, 2, 3].hash(&mut h);
            for (c, v) in [("_title_ggdxn_60", question), ("_pageInfo_ggdxn_150", page)] {
                if identity_content(&[c.into()], "AXStaticText") {
                    v.hash(&mut h);
                }
            }
            h.finish()
        };
        assert_ne!(hash("question A", "1/2"), hash("question B", "1/2"));
        assert_ne!(hash("question A", "1/2"), hash("question A", "2/2"));
        assert!(!identity_content(
            &["_customInput_ggdxn_346".into()],
            "AXTextField"
        ));
        assert!(!identity_content(
            &["_selectedCount_ggdxn_420".into()],
            "AXStaticText"
        ));
    }
    #[test]
    fn body_search_never_walks_the_task_sidebar() {
        assert!(prune_branch(&["conversation-sidebar".into()], true));
        assert!(prune_branch(&["conversation-sidebar".into()], false));
        assert!(!prune_branch(&["conversation-timeline".into()], true));
    }
}

#[cfg(test)]
mod final_boundaries {
    use super::*;
    #[test]
    fn selected_submit_disappearing_with_same_identity_clears_gate() {
        let mut s = Selection {
            identity: Some(7),
            index: Some(3),
            editing: false,
            submitted: None,
        };
        assert!(s.reconcile_len(Some(7), 4));
        assert!(!s.reconcile_len(Some(7), 3));
        assert!(!s.active());
        assert_eq!(s.index, None);
    }
    #[test]
    fn same_identity_zero_choices_and_invalid_cached_index_are_safe() {
        for (index, count) in [(0, 0), (3, 1), (40, 2)] {
            let mut s = Selection {
                identity: Some(7),
                index: Some(index),
                editing: true,
                submitted: Some(7),
            };
            assert!(!s.reconcile_len(Some(7), count));
            assert!(!s.active());
        }
    }
    #[test]
    fn quick_direction_then_enter_in_ordinary_chat_keeps_normal_send() {
        for command in ["next", "previous", "confirm"] {
            assert!(no_panel_passthrough(command, false));
            assert!(!no_panel_passthrough(command, true));
        }
        assert!(!no_panel_passthrough("unknown", false));
    }
    #[test]
    fn worker_disconnect_clears_pending_confirmation_once() {
        let (tx, _input) = mpsc::sync_channel(1);
        let (output, rx) = mpsc::channel();
        drop(output);
        let mut s = Service {
            tx,
            rx,
            stop: Arc::new(AtomicBool::new(false)),
            outline: Arc::new(overlay::Outline::new()),
            window_id: Arc::new(AtomicUsize::new(0)),
            pending: 2,
            selected: true,
            disconnected: false,
            last_window: 123,
        };
        assert!(s.intercepts_confirm());
        let reply = s.poll().unwrap();
        assert!(reply.failed);
        assert!(reply.report.is_none());
        assert!(!s.intercepts_confirm());
        assert!(s.poll().is_none());
    }
    #[test]
    fn same_approval_buttons_with_changed_command_change_identity() {
        let digest = |command: &str| {
            let mut h = DefaultHasher::new();
            [1, 2, 3].hash(&mut h);
            "same title".hash(&mut h);
            "same buttons".hash(&mut h);
            assert!(identity_content(
                &["_commandInline_uq4jg_170".into()],
                "AXStaticText"
            ));
            command.hash(&mut h);
            h.finish()
        };
        assert_ne!(digest("command A"), digest("command B"));
    }
}
