//! UI-only local test sender. No socket, file-based command listener or permission bypass.
//! Uses its own wire session; downstream device input handling is unchanged.
use serde_json::{json, Value};
use std::{
    collections::VecDeque,
    sync::{Mutex, OnceLock},
    time::{Duration, Instant},
};
use tauri::{
    menu::{Menu, MenuItem, Submenu},
    Manager,
};

struct Scheduled {
    due: Instant,
    id: String,
    pressed: bool,
}
struct Job {
    started: Instant,
    finished: Option<Instant>,
    revision: u64,
    session: String,
    sent: u64,
    received: u64,
    decoder: crate::protocol::Decoder,
    queue: VecDeque<Scheduled>,
    events: Vec<Value>,
    outcomes: Vec<String>,
    plan: String,
    error: Option<String>,
}
static JOB: OnceLock<Mutex<Option<Job>>> = OnceLock::new();
fn enabled() -> bool {
    option_env!("AI_MICRO_KEYBOARD_SIMULATOR") == Some("1")
}
fn job() -> &'static Mutex<Option<Job>> {
    JOB.get_or_init(|| Mutex::new(None))
}

fn plan(name: &str) -> Result<Vec<(u64, String, bool)>, String> {
    if let Some(key) = name.strip_prefix("key-") {
        if (1..=6).any(|i| key == format!("K{i:02}")) {
            return Ok(vec![(100, key.into(), true), (180, key.into(), false)]);
        }
    }
    match name {
        "cw" => Ok(vec![(100, "ENC_CW".into(), true)]),
        "ccw" => Ok(vec![(100, "ENC_CCW".into(), true)]),
        "fast-cw" => Ok((0..8)
            .map(|i| (100 + i * 60, "ENC_CW".into(), true))
            .collect()),
        "scenario1-immediate" | "scenario6-immediate" => {
            let key = if name == "scenario6-immediate" {
                "K06"
            } else {
                "K01"
            };
            let mut events = vec![(100, key.into(), true), (180, key.into(), false)];
            events.extend((0..8).map(|i| (300 + i * 100, "ENC_CW".into(), true)));
            Ok(events)
        }
        "scenario1-navigation" => {
            let mut events = vec![(100, "K01".into(), true), (180, "K01".into(), false)];
            for (i, id) in [
                "JOY_DOWN", "JOY_DOWN", "JOY_DOWN", "JOY_DOWN", "JOY_UP", "JOY_UP", "JOY_UP",
            ]
            .iter()
            .enumerate()
            {
                let at = 2000 + i as u64 * 500;
                events.push((at, (*id).into(), true));
                events.push((at + 80, (*id).into(), false));
            }
            Ok(events)
        }
        "scenario4" | "scenario1" | "scenario1-fast" => {
            let key = if name == "scenario4" { "K04" } else { "K01" };
            let mut events = vec![(100, key.into(), true), (180, key.into(), false)];
            if name == "scenario1-fast" {
                events.extend((0..8).map(|i| (2000 + i * 60, "ENC_CW".into(), true)));
                return Ok(events);
            }
            events.extend((0..3).map(|i| (2000 + i * 350, "ENC_CW".into(), true)));
            events.extend((0..3).map(|i| (4000 + i * 350, "ENC_CCW".into(), true)));
            Ok(events)
        }
        _ => Err("此模拟器仅支持六会话键、旋钮旋转和摇杆上下".into()),
    }
}
fn roundtrip(j: &mut Job, id: &str, pressed: bool) -> Result<(Value, usize), String> {
    j.sent = j.sent.checked_add(1).ok_or("模拟序号溢出")?;
    let line = format!(
        "AMINPUT\t{}",
        json!({"session":j.session,"seq":j.sent,"id":id,"pressed":pressed})
    );
    let packets = crate::protocol::packets(&line)?;
    let count = packets.len();
    let mut decoded = None;
    for packet in packets {
        if let Some(line) = j.decoder.feed(&packet)? {
            decoded = crate::input_events::accept(&j.session, &mut j.received, &line)?;
        }
    }
    decoded
        .map(|v| (v, count))
        .ok_or_else(|| "模拟报文未完整解码".into())
}
fn save(app: &tauri::AppHandle, j: &Job) {
    let Ok(dir) = app.path().app_config_dir() else {
        return;
    };
    let result = json!({"plan":j.plan,"configRevision":j.revision,"pid":std::process::id(),"elapsedMs":j.started.elapsed().as_millis(),"pending":j.queue.len(),"finished":j.finished.is_some(),"events":j.events,"outcomes":j.outcomes,"error":j.error,"scope":"Protocol-fragment decoder + shared session/sequence validator + real device input queue/router. Physical transport not simulated; connected AI Micro required. No foreground bypass."});
    let _ = (|| -> std::io::Result<()> {
        use std::io::Write;
        let mut file = tempfile::NamedTempFile::new_in(&dir)?;
        file.write_all(serde_json::to_string_pretty(&result)?.as_bytes())?;
        file.persist(dir.join("keyboard-simulator-result.json"))
            .map_err(|e| e.error)?;
        Ok(())
    })();
}
fn start(app: &tauri::AppHandle, name: &str) -> Result<(), String> {
    let events = plan(name)?;
    let state = app.state::<crate::State>();
    let config = state.store.lock().map_err(|_| "配置不可用")?.config.clone();
    if config.active_agent_id.as_deref() != Some("workbuddy") {
        return Err("请先启用 WorkBuddy".into());
    }
    let status = state.status.lock().map_err(|_| "设备状态不可用")?;
    if !status.device_connected || !status.control_ready {
        return Err("模拟输入仍需保持 AI Micro 连接且就绪".into());
    }
    drop(status);
    let mut lock = job().lock().map_err(|_| "模拟器不可用")?;
    if lock.as_ref().is_some_and(|j| j.finished.is_none()) {
        return Err("已有模拟正在运行".into());
    }
    let now = Instant::now();
    let j = Job {
        started: now,
        finished: None,
        revision: config.revision,
        session: uuid::Uuid::new_v4().simple().to_string(),
        sent: 0,
        received: 0,
        decoder: Default::default(),
        queue: events
            .into_iter()
            .map(|(ms, id, pressed)| Scheduled {
                due: now + Duration::from_millis(ms),
                id,
                pressed,
            })
            .collect(),
        events: vec![],
        outcomes: vec![],
        plan: name.into(),
        error: None,
    };
    save(app, &j);
    *lock = Some(j);
    Ok(())
}
pub fn take_due(app: &tauri::AppHandle, revision: u64, agent: &str) -> Vec<Value> {
    if !enabled() {
        return vec![];
    }
    let Ok(mut lock) = job().lock() else {
        return vec![];
    };
    let Some(j) = lock.as_mut() else {
        return vec![];
    };
    if j.finished.is_some() {
        return vec![];
    }
    if j.revision != revision || agent != "workbuddy" {
        j.error = Some("配置或 Agent 已变化，模拟停止".into());
        j.queue.clear();
        j.finished = Some(Instant::now());
        save(app, j);
        return vec![];
    }
    let mut out = vec![];
    while j.queue.front().is_some_and(|e| e.due <= Instant::now()) && out.len() < 4 {
        let e = j.queue.pop_front().unwrap();
        match roundtrip(j, &e.id, e.pressed) {
            Ok((value, packets)) => {
                j.events.push(json!({"atMs":j.started.elapsed().as_millis(),"id":e.id,"pressed":e.pressed,"sequence":j.received,"packets":packets}));
                out.push(value);
            }
            Err(e) => {
                j.error = Some(e);
                j.queue.clear();
                break;
            }
        }
    }
    if j.queue.is_empty()
        && j.events
            .last()
            .and_then(|v| v["atMs"].as_u64())
            .is_some_and(|ms| j.started.elapsed().as_millis() > ms as u128 + 1200)
    {
        j.finished = Some(Instant::now());
    }
    if !out.is_empty() || j.finished.is_some() {
        save(app, j);
    }
    out
}
pub fn observe(app: &tauri::AppHandle, message: Option<&str>) {
    if !enabled() {
        return;
    }
    let Some(message) = message else {
        return;
    };
    let Ok(mut lock) = job().lock() else {
        return;
    };
    let Some(j) = lock.as_mut() else {
        return;
    };
    if j.finished.is_none()
        && j.outcomes.last().is_none_or(|last| last != message)
        && j.outcomes.len() < 64
    {
        j.outcomes.push(message.into());
        save(app, j);
    }
}
pub fn setup(app: &tauri::AppHandle) -> tauri::Result<()> {
    if !enabled() {
        return Ok(());
    }
    let mut items = vec![];
    for i in 1..=6 {
        items.push(MenuItem::with_id(
            app,
            format!("sim-key-K{i:02}"),
            format!("Press & Release Session Key {i}"),
            true,
            None::<&str>,
        )?);
    }
    for (id, label) in [
        ("cw", "Knob Clockwise 1 Step"),
        ("ccw", "Knob Counterclockwise 1 Step"),
        ("fast-cw", "Knob Clockwise 8 Steps"),
        ("scenario4", "Session Key 4 → Up 3 → Down 3"),
        ("scenario1", "Session Key 1 → Up 3 → Down 3"),
        ("scenario1-fast", "Session Key 1 → Fast Up 8"),
        ("scenario1-immediate", "Session Key 1 → Immediate Up 8"),
        ("scenario6-immediate", "Session Key 6 → Immediate Up 8"),
        (
            "scenario1-navigation",
            "Session Key 1 → Joystick Down 4 / Up 3 (No Confirm)",
        ),
    ] {
        items.push(MenuItem::with_id(
            app,
            format!("sim-{id}"),
            label,
            true,
            None::<&str>,
        )?);
    }
    let refs: Vec<&dyn tauri::menu::IsMenuItem<tauri::Wry>> = items
        .iter()
        .map(|i| i as &dyn tauri::menu::IsMenuItem<tauri::Wry>)
        .collect();
    let submenu = Submenu::with_items(app, "Keyboard Simulator", true, &refs)?;
    let menu = match app.menu() {
        Some(m) => m,
        None => Menu::default(app)?,
    };
    menu.append(&submenu)?;
    app.set_menu(menu)?;
    app.on_menu_event(|app, event| {
        if let Some(name) = event.id.as_ref().strip_prefix("sim-") {
            if let Err(e) = start(app, name) {
                if let Ok(mut s) = app.state::<crate::State>().status.lock() {
                    s.last_action = Some(format!("模拟器：{e}"));
                }
            }
        }
    });
    Ok(())
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn scenario_keeps_releases_and_wheel_pulses_in_order() {
        let p = plan("scenario4").unwrap();
        assert_eq!(p.len(), 8);
        assert_eq!((&*p[0].1, p[0].2), ("K04", true));
        assert_eq!((&*p[1].1, p[1].2), ("K04", false));
        assert!(p.windows(2).all(|w| w[0].0 < w[1].0));
        assert!(plan("key-K13").is_err());
    }
    #[test]
    fn navigation_scenario_releases_every_press_and_never_confirms() {
        let p = plan("scenario1-navigation").unwrap();
        assert_eq!(p.len(), 16);
        for pair in p.chunks_exact(2) {
            assert!(pair[0].2);
            assert!(!pair[1].2);
            assert_eq!(pair[0].1, pair[1].1);
            assert!(["K01", "JOY_DOWN", "JOY_UP"].contains(&pair[0].1.as_str()));
        }
    }
    #[test]
    fn simulated_wire_packets_use_same_decoder_and_validator() {
        let mut j = Job {
            started: Instant::now(),
            finished: None,
            revision: 1,
            session: "01234567890123456789012345678901".into(),
            sent: 0,
            received: 0,
            decoder: Default::default(),
            queue: VecDeque::new(),
            events: vec![],
            outcomes: vec![],
            plan: "test".into(),
            error: None,
        };
        for (id, pressed) in [
            ("K04", true),
            ("K04", false),
            ("ENC_CW", true),
            ("ENC_CCW", true),
        ] {
            let (v, fragments) = roundtrip(&mut j, id, pressed).unwrap();
            assert!(fragments > 1);
            assert_eq!(v["id"], id);
            assert_eq!(v["pressed"], pressed);
            assert_eq!(v["seq"], j.received);
            assert!(crate::protocol::input_slot("workbuddy", id).is_some());
        }
        assert_eq!(j.received, 4);
    }
}
