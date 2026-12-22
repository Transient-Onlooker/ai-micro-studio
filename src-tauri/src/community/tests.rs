use super::*;
use serde_json::{json, Value};
use std::{
    net::TcpStream,
    process::{Command, Stdio},
    thread,
    time::{Duration, Instant},
};

// 即使没有随附本机插件，默认 CI 也编译并运行开发模板，防止 SDK 漂移。
#[path = "../../../docs/plugin-template/adapter.rs"]
mod template;

#[test]
fn template_can_publish_and_stop_without_a_device() {
    let plugin = Plugin {
        manifest: sample(),
        studio: serde_json::from_str(include_str!("../../../docs/plugin-template/studio.json"))
            .unwrap(),
    };
    plugin.validate().unwrap();
    let mut p = Profile::preset(&plugin);
    p.initialize().unwrap();
    let runtime = Runtime::native(p, template::run).unwrap();
    let mut ctrl = Controller::new(runtime.hub.clone());
    assert_eq!(ctrl.frame().unwrap(), ("000000".into(), 0));
    runtime.activate();
    let limit = Instant::now() + Duration::from_secs(3);
    while ctrl.frame().unwrap() != ("110000".into(), 1) {
        assert!(Instant::now() < limit);
        thread::sleep(Duration::from_millis(10));
    }
    drop(runtime);
    assert_eq!(ctrl.frame().unwrap(), ("000000".into(), 0));
}

fn sample() -> Manifest {
    serde_json::from_value(json!({
        "id":"openclaw","name":"OpenClaw","author":"Community","version":"0.2.0","sdkVersion":"0.2",
        "capabilities":{"sessions":true,"sessionStatus":true,"openSession":true,"newSession":true,
            "approve":true,"deny":true,"cancel":true,"send":true,"keyEvents":true,"encoder":true,
            "joystick":true,"activate":true,"notify":true}
    }))
    .unwrap()
}
fn channel() -> (tempfile::TempDir, Registry) {
    let dir = tempfile::tempdir().unwrap();
    let mut r = Registry::open(dir.path());
    r.register(sample()).unwrap();
    r.switch(Some("community-openclaw"), || Ok(())).unwrap();
    (dir, r)
}
fn view(seq: u64) -> Value {
    json!({"instance":"ui1","sequence":seq,"selected":"a","focused":true,"sessions":[
        {"id":"a","title":"开发","project":"","code":2,"updated":3},
        {"id":"b","title":"测试","project":"","code":4,"updated":1}
    ]})
}
fn update(r: &Registry, v: Value) -> Result<Value> {
    let mut h = r.runtime.as_ref().unwrap().hub.lock().unwrap();
    Ok(serde_json::to_value(h.update(serde_json::from_value(v).unwrap())?).unwrap())
}
fn bindings(rows: &[(&str, &str)]) -> Bindings {
    rows.iter()
        .map(|(k, v)| (k.to_string(), v.to_string()))
        .collect()
}
fn grants(keys: &[&str]) -> Grants {
    keys.iter().map(|s| s.to_string()).collect()
}

#[test]
#[ignore = "先按 docs/plugins.md 创建 studio-demo 开发目录"]
fn generated_folder_template() {
    let tmp = tempfile::tempdir().unwrap();
    let mut r = Registry::open(tmp.path()).with_plugins();
    let id = "studio-demo";
    assert!(r
        .list()
        .unwrap()
        .iter()
        .any(|e| e.manifest.id == id && e.revision == 0 && e.studio.is_some()));
    assert!(!r.path.exists());
    assert!(r
        .switch(Some("community-studio-demo"), || Err::<(), _>(
            "取消".into()
        ))
        .is_err());
    assert!(r.runtime.is_none() && !r.path.exists());
    r.switch(Some("community-studio-demo"), || Ok(())).unwrap();
    assert!(r.pair(id).is_err());
    let mut c = r.controller(id).unwrap();
    let wait = |c: &mut Controller, frame: &str, slot: usize| {
        let end = Instant::now() + Duration::from_secs(3);
        while c.frame().unwrap() != (frame.to_string(), slot) {
            assert!(Instant::now() < end, "未收到 {frame} / {slot}");
            thread::sleep(Duration::from_millis(10));
        }
    };
    wait(&mut c, "110000", 1);
    assert!(c.input("K02", true, Duration::ZERO).unwrap());
    wait(&mut c, "110000", 2);
    assert!(r
        .configure_with_options(
            id,
            1,
            Bindings::new(),
            Grants::new(),
            Some(bindings(&[("display", "无效值")]))
        )
        .is_err());
    r.configure_with_options(
        id,
        1,
        Bindings::new(),
        Grants::new(),
        Some(bindings(&[("display", "运行中")])),
    )
    .unwrap();
    wait(&mut c, "220000", 2);
    r.switch(None, || Ok(())).unwrap();
    assert_eq!(c.frame().unwrap(), ("000000".into(), 0));
    assert!(c.input("K02", true, Duration::ZERO).is_err());
    let r = Registry::open(tmp.path()).with_plugins();
    assert_eq!(r.profile(id).unwrap().options["display"], "运行中");
}

#[test]
fn bundled_discovery_preserves_manual_profiles_and_lazy_pairing() {
    let dir = tempfile::tempdir().unwrap();
    let mut r = Registry::open(dir.path()).with_plugins();
    let item = r
        .list()
        .unwrap()
        .into_iter()
        .find(|e| e.manifest.id == "openclaw")
        .unwrap();
    assert!(item.studio.is_some() && item.revision == 0 && item.grants.is_empty());
    assert!(!r.path.exists() && r.runtime.is_none());
    assert!(r.pair("openclaw").is_err());
    r.switch(Some("community-openclaw"), || Ok(())).unwrap();
    let key = r.pair("openclaw").unwrap().token;
    let profiles: Vec<Profile> = serde_json::from_slice(&fs::read(&r.path).unwrap()).unwrap();
    assert_eq!(profiles.len(), 1);
    r.switch(None, || Ok(())).unwrap();
    let mut r = Registry::open(dir.path()).with_plugins();
    r.switch(Some("community-openclaw"), || Ok(())).unwrap();
    assert_eq!(r.pair("openclaw").unwrap().token, key);
    r.switch(None, || Ok(())).unwrap();
    r.remove("openclaw").unwrap();
    assert_eq!(r.profile("openclaw").unwrap().revision, 0);
    r.switch(Some("community-openclaw"), || Ok(())).unwrap();
    assert_ne!(r.pair("openclaw").unwrap().token, key);
    let (_dir, old) = channel();
    let old_token = old.pair("openclaw").unwrap().token;
    let r = old.with_plugins();
    assert_eq!(r.pair("openclaw").unwrap().token, old_token);
    assert_eq!(
        r.list()
            .unwrap()
            .iter()
            .filter(|e| e.manifest.id == "openclaw")
            .count(),
        1
    );
    assert!(r.profile("openclaw").unwrap().source.is_none());
}

#[test]
fn descriptors_reject_implicit_grants_and_keep_only_supported_bindings() {
    let mut plugin = Plugin {
        manifest: sample(),
        studio: Studio::default(),
    };
    plugin.studio.bindings = bindings(&[("K08", "approve")]);
    assert!(plugin.validate().is_err());
    plugin.studio.bindings = bindings(&[("K01", "activate")]);
    assert!(plugin.validate().is_err());
    plugin.studio.bindings = bindings(&[("K12", "newSession")]);
    plugin.validate().unwrap();
    let mut p = Profile::preset(&plugin);
    p.grants = grants(&["approve"]);
    plugin.manifest.capabilities.remove("approve");
    plugin.manifest.capabilities.remove("newSession");
    p.reconcile(&plugin);
    assert!(p.bindings.is_empty() && p.grants.is_empty());
    plugin.studio.color = Some("invalid".into());
    assert!(plugin.validate().is_err());
}

#[test]
fn registry_protects_builtins_and_secrets_and_reopens() {
    let (dir, mut r) = channel();
    let key = r.pair("openclaw").unwrap();
    let list = serde_json::to_string(&r.list().unwrap()).unwrap();
    assert!(!list.contains(&key.token) && !list.contains("token"));
    assert!(r.remove("openclaw").is_err());
    assert!(r.register(sample()).is_err());
    for id in [
        "codex",
        "zcode",
        "claude-desktop",
        "community-agent",
        "../escape",
        "A",
        "",
    ] {
        let mut m = sample();
        m.id = id.into();
        assert!(r.register(m).is_err());
    }
    let mut m = serde_json::to_value(sample()).unwrap();
    m["script"] = json!("bad.js");
    assert!(serde_json::from_value::<Manifest>(m).is_err());
    let mut m = sample();
    m.capabilities.insert("shell".into(), true);
    assert!(r.register(m).is_err());
    r.switch(None, || Ok(())).unwrap();
    assert!(r.pair("openclaw").is_err());
    assert!(TcpStream::connect(("127.0.0.1", key.port)).is_err());
    drop(r);
    let mut r = Registry::open(dir.path());
    r.switch(Some("community-openclaw"), || Ok(())).unwrap();
    assert!(key.token == r.pair("openclaw").unwrap().token);
    r.switch(None, || Ok(())).unwrap();
    r.remove("openclaw").unwrap();
    r.register(sample()).unwrap();
    r.switch(Some("community-openclaw"), || Ok(())).unwrap();
    assert!(r.pair("openclaw").unwrap().token != key.token);
}
#[test]
fn corrupt_registry_never_blocks_builtin_or_overwrites_file() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("community-agents.json");
    fs::write(&path, b"bad").unwrap();
    let mut registry = Registry::open(dir.path());
    registry.switch(Some("workbuddy"), || Ok(())).unwrap();
    assert!(registry.list().is_err() && registry.register(sample()).is_err());
    assert_eq!(fs::read(path).unwrap(), b"bad");
}
#[test]
fn failed_save_or_port_conflict_preserves_active_agent() {
    let (_dir, mut r) = channel();
    let mut other = sample();
    other.id = "agent-2".into();
    r.register(other).unwrap();
    assert!(r.switch(Some("community-unknown"), || Ok(())).is_err());
    assert!(r
        .switch(Some("community-agent-2"), || Err::<(), _>(
            "写入失败".into()
        ))
        .is_err());
    let listener = TcpListener::bind(("127.0.0.1", r.profile("agent-2").unwrap().port)).unwrap();
    assert!(r.switch(Some("community-agent-2"), || Ok(())).is_err());
    assert!(r.pair("openclaw").is_ok());
    drop(listener);
    r.switch(Some("community-agent-2"), || Ok(())).unwrap();
    assert!(r.pair("openclaw").is_err());
}
#[test]
fn stale_revision_forbidden_actions_and_revocation() {
    let (_dir, mut r) = channel();
    for (k, v) in [
        ("K01", "send"),
        ("K07", "approve"),
        ("K07", "encoder"),
        ("JOY_UP", "keyEvents"),
        ("ENC_PRESS", "joystick"),
        ("K12", "shell"),
    ] {
        assert!(r
            .configure("openclaw", 1, bindings(&[(k, v)]), Grants::new())
            .is_err());
    }
    let bindings = bindings(&[("K07", "send")]);
    r.configure("openclaw", 1, bindings.clone(), grants(&["send"]))
        .unwrap();
    assert!(r
        .configure("openclaw", 1, bindings, grants(&["send"]))
        .is_err());
    let mut c = r.controller("openclaw").unwrap();
    update(&r, view(1)).unwrap();
    c.frame().unwrap();
    c.input("K07", true, Duration::ZERO).unwrap();
    r.configure("openclaw", 2, Bindings::new(), Grants::new())
        .unwrap();
    assert!(update(&r, view(2)).unwrap().is_null());
    assert!(c.input("K07", true, Duration::ZERO).is_err());
}
#[test]
fn switching_layers_drops_frames_held_keys_and_pending_actions() {
    let (_dir, mut r) = channel();
    let mut other = sample();
    other.id = "agent-2".into();
    r.register(other).unwrap();
    let mut first = r.controller("openclaw").unwrap();
    update(&r, view(1)).unwrap();
    assert_eq!(first.frame().unwrap(), ("240000".into(), 1));
    assert!(first.input("K02", true, Duration::ZERO).unwrap());

    r.switch(Some("community-agent-2"), || Ok(())).unwrap();
    assert!(r.controller("openclaw").is_none());
    assert!(first.input("K02", false, Duration::ZERO).is_err());
    assert_eq!(first.frame().unwrap(), ("000000".into(), 0));
    let mut second = r.controller("agent-2").unwrap();
    assert_eq!(second.frame().unwrap(), ("000000".into(), 0));
    let mut rows = view(1);
    rows["sessions"][0]["code"] = json!(5);
    assert!(update(&r, rows).unwrap().is_null());
    assert_eq!(second.frame().unwrap(), ("540000".into(), 1));

    r.switch(Some("community-openclaw"), || Ok(())).unwrap();
    assert_eq!(second.frame().unwrap(), ("000000".into(), 0));
    assert!(update(&r, view(1)).unwrap().is_null());
    assert_eq!(
        r.controller("openclaw").unwrap().frame().unwrap(),
        ("240000".into(), 1)
    );
}

#[test]
fn stale_frames_held_input_and_detach_do_not_trigger_old_sessions() {
    let (_dir, r) = channel();
    let mut c = r.controller("openclaw").unwrap();
    update(&r, view(1)).unwrap();
    assert_eq!(c.frame().unwrap(), ("240000".into(), 1));
    assert!(update(&r, view(1)).is_err());
    let mut other = view(2);
    other["instance"] = json!("ui2");
    assert!(update(&r, other).is_err());
    let mut reorder = view(2);
    reorder["sessions"][1]["updated"] = json!(9);
    update(&r, reorder).unwrap();
    assert!(c.input("K02", true, Duration::ZERO).is_err());
    assert!(!c.input("K02", false, Duration::ZERO).unwrap());
    c.frame().unwrap();
    assert!(!c.input("K03", true, Duration::from_secs(1)).unwrap());
    assert!(c.input("K01", true, Duration::ZERO).unwrap());
    assert!(!c.input("K01", true, Duration::ZERO).unwrap());
    assert_eq!(update(&r, view(3)).unwrap()["session"], "b");
    drop(c);
    assert!(update(&r, view(4)).unwrap().is_null());
}
#[test]
fn approval_binds_exact_request_and_never_moves_to_next_prompt() {
    let (_dir, mut r) = channel();
    r.configure(
        "openclaw",
        1,
        bindings(&[("K08", "approve")]),
        grants(&["approve"]),
    )
    .unwrap();
    let mut c = r.controller("openclaw").unwrap();
    let snapshot = |seq, req, focused| {
        let mut v = view(seq);
        v["sessions"][0]["code"] = json!(3);
        v["sessions"][0]["request"] = json!(req);
        v["focused"] = json!(focused);
        v
    };
    update(&r, snapshot(1, "req1", false)).unwrap();
    c.frame().unwrap();
    assert!(c.input("K08", true, Duration::ZERO).is_err());
    c.input("K08", false, Duration::ZERO).unwrap();
    update(&r, snapshot(2, "req1", true)).unwrap();
    assert!(c.input("K08", true, Duration::ZERO).unwrap());
    let cmd = update(&r, snapshot(3, "req1", true)).unwrap();
    assert_eq!(cmd["request"], "req1");
    assert_eq!(cmd["action"], "approve");
    assert!(update(&r, snapshot(4, "req2", true)).unwrap().is_null());
    assert!(!c.input("K08", true, Duration::ZERO).unwrap());
}
#[test]
fn cues_do_not_replay_history_and_require_grants_for_explicit_notify() {
    let (_dir, mut r) = channel();
    let mut c = r.controller("openclaw").unwrap();
    let mut first = view(1);
    first["notify"] = json!({"id":"n1","kind":"error"});
    update(&r, first).unwrap();
    c.frame().unwrap();
    assert!(c.cues().unwrap().1.is_empty());
    r.configure("openclaw", 1, Bindings::new(), grants(&["notify"]))
        .unwrap();
    let mut next = view(2);
    next["notify"] = json!({"id":"n2","kind":"error"});
    next["sessions"][0]["code"] = json!(4);
    update(&r, next).unwrap();
    assert_eq!(c.cues().unwrap().1, vec![1, 3]);
}

// 用仓库内的 Node 测试客户端经过真实本机 TCP 和按键路由，不写入正式设置、不接触实体 HID。
#[test]
fn openclaw_fixture_via_real_loopback() {
    let scripts = Path::new(env!("CARGO_MANIFEST_DIR")).join("../scripts");
    let manifest: Value = serde_json::from_slice(
        &fs::read(scripts.join("fixtures/community/openclaw.json")).unwrap(),
    )
    .unwrap();
    let dir = tempfile::tempdir().unwrap();
    let mut r = Registry::open(dir.path());
    r.register(serde_json::from_value(manifest.clone()).unwrap())
        .unwrap();
    r.switch(Some("community-openclaw"), || Ok(())).unwrap();
    let mut c = r.controller("openclaw").unwrap();
    let mut child = Command::new("node")
        .current_dir(&scripts)
        .args(["verify-community-client.mjs", "--openclaw"])
        .stdin(Stdio::piped())
        .stdout(Stdio::null())
        .spawn()
        .unwrap();
    let mut init = serde_json::to_value(r.pair("openclaw").unwrap()).unwrap();
    init["manifest"] = manifest;
    writeln!(child.stdin.take().unwrap(), "{init}").unwrap();
    let wait = |c: &mut Controller, target: (&str, usize)| {
        let end = Instant::now() + Duration::from_secs(5);
        while Instant::now() < end {
            if c.frame().unwrap() == (target.0.to_string(), target.1) {
                return true;
            }
            thread::sleep(Duration::from_millis(12));
        }
        false
    };
    let first = wait(&mut c, ("245000", 1));
    let pressed = c.input("K02", true, Duration::ZERO);
    let after = wait(&mut c, ("215000", 2));
    let _ = child.kill();
    let _ = child.wait();
    assert!(first && pressed.unwrap() && after);
    assert_eq!(
        r.list().unwrap()[0].notice.as_deref(),
        Some("已收到执行回执")
    );
}

#[test]
fn loopback_dispatches_controls_only_after_grant_and_stops_on_revoke() {
    use std::io::{BufRead, BufReader};
    let (_dir, mut r) = channel();
    let keys = bindings(&[
        ("K07", "keyEvents"),
        ("K08", "approve"),
        ("K09", "deny"),
        ("K10", "newSession"),
        ("K11", "cancel"),
        ("K12", "activate"),
        ("K13", "send"),
        ("ENC_CW", "encoder"),
        ("ENC_CCW", "encoder"),
        ("ENC_PRESS", "encoder"),
        ("JOY_UP", "joystick"),
        ("JOY_DOWN", "joystick"),
        ("JOY_LEFT", "joystick"),
        ("JOY_RIGHT", "joystick"),
    ]);
    r.configure("openclaw", 1, keys, grants(SENSITIVE)).unwrap();
    let mut c = r.controller("openclaw").unwrap();
    let mut child = Command::new("node")
        .current_dir(env!("CARGO_MANIFEST_DIR"))
        .arg("../scripts/verify-community-client.mjs")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .spawn()
        .unwrap();
    let mut input = child.stdin.take().unwrap();
    let mut output = BufReader::new(child.stdout.take().unwrap());
    let mut tick = |body: Value| {
        writeln!(input, "{body}").unwrap();
        let mut buffer = String::new();
        output.read_line(&mut buffer).unwrap();
        serde_json::from_str::<Value>(&buffer).unwrap()
    };
    let mut init = serde_json::to_value(r.pair("openclaw").unwrap()).unwrap();
    init["manifest"] = serde_json::to_value(sample()).unwrap();
    assert_eq!(tick(init), json!([]));
    assert_eq!(c.frame().unwrap(), ("300000".into(), 1));
    assert_eq!(tick(json!({"notify":"attention"})), json!([]));
    assert_eq!(c.cues().unwrap().1, vec![2]);
    c.input("K07", true, Duration::ZERO).unwrap();
    c.input("K07", false, Duration::ZERO).unwrap();
    assert_eq!(
        tick(json!({})),
        json!([["onKeyDown", "mock", "K07", "down", null]])
    );
    assert_eq!(
        tick(json!({})),
        json!([["onKeyUp", "mock", "K07", "up", null]])
    );
    assert_eq!(tick(json!({})), json!([]));
    for (key, action, identity, control, gesture, request) in [
        ("K08", "approve", Some("mock"), None, None, Some("first")),
        ("K09", "deny", Some("mock"), None, None, Some("second")),
        ("K10", "newSession", None, None, None, None),
        ("K11", "cancel", Some("mock"), None, None, None),
        ("K12", "activate", None, None, None, None),
        ("K13", "send", Some("mock"), None, None, None),
        (
            "ENC_CW",
            "onEncoder",
            Some("mock"),
            Some("ENC"),
            Some("cw"),
            None,
        ),
        (
            "ENC_CCW",
            "onEncoder",
            Some("mock"),
            Some("ENC"),
            Some("ccw"),
            None,
        ),
        (
            "ENC_PRESS",
            "onEncoder",
            Some("mock"),
            Some("ENC"),
            Some("press"),
            None,
        ),
        (
            "JOY_UP",
            "onJoystick",
            Some("mock"),
            Some("JOY"),
            Some("up"),
            None,
        ),
        (
            "JOY_DOWN",
            "onJoystick",
            Some("mock"),
            Some("JOY"),
            Some("down"),
            None,
        ),
        (
            "JOY_LEFT",
            "onJoystick",
            Some("mock"),
            Some("JOY"),
            Some("left"),
            None,
        ),
        (
            "JOY_RIGHT",
            "onJoystick",
            Some("mock"),
            Some("JOY"),
            Some("right"),
            None,
        ),
    ] {
        if key == "K09" {
            assert_eq!(tick(json!({"request":"second"})), json!([]));
        }
        assert!(c.input(key, true, Duration::ZERO).unwrap());
        c.input(key, false, Duration::ZERO).unwrap();
        assert_eq!(
            tick(json!({})),
            json!([[action, identity, control, gesture, request]])
        );
        assert_eq!(tick(json!({})), json!([]));
    }
    c.input("K13", true, Duration::ZERO).unwrap();
    r.configure("openclaw", 2, Bindings::new(), Grants::new())
        .unwrap();
    assert_eq!(tick(json!({})), json!([]));
    drop(input);
    assert!(child.wait().unwrap().success());
}

#[test]
fn rejects_wrong_credentials_and_does_not_replay_alerts_on_attach() {
    use std::io::Read;
    let (_dir, r) = channel();
    let p = r.pair("openclaw").unwrap();
    let mut stream = TcpStream::connect(("127.0.0.1", p.port)).unwrap();
    stream
        .set_read_timeout(Some(Duration::from_secs(2)))
        .unwrap();
    let body = view(1).to_string();
    write!(stream,"POST /snapshot HTTP/1.1\r\nHost: 127.0.0.1\r\nAuthorization: Bearer invalid\r\nContent-Length: {}\r\n\r\n{}",body.len(),body).unwrap();
    let mut reply = String::new();
    stream.read_to_string(&mut reply).unwrap();
    assert!(reply.starts_with("HTTP/1.1 401"));
    assert!(!r.list().unwrap()[0].live);
    update(&r, view(1)).unwrap();
    let mut completed = view(2);
    completed["sessions"][0]["code"] = json!(4);
    update(&r, completed).unwrap();
    let mut c = r.controller("openclaw").unwrap();
    assert_eq!(c.frame().unwrap(), ("440000".to_string(), 1));
    assert!(c.cues().unwrap().1.is_empty());
}

#[test]
fn community_selection_round_trips_without_changing_builtin_keys() {
    use crate::config::ConfigStore;
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("settings.json");
    let mut store = ConfigStore::open(path.clone()).unwrap();
    let mut next = store.config.clone();
    let original = next.bindings.clone();
    next.active_agent_id = Some("community-openclaw".into());
    store.save(next, store.config.revision).unwrap();
    let restored = ConfigStore::open(path).unwrap();
    assert_eq!(
        restored.config.active_agent_id.as_deref(),
        Some("community-openclaw")
    );
    assert_eq!(restored.config.bindings, original);
}
