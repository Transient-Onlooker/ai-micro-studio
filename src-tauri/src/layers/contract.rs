//! 纯内存校验，以及可选的 Rust ↔ 固件 C++ 实际报告编解码联调。测试不枚举物理键盘。
use super::*;
use crate::protocol;
use serde_json::json;
use std::{
    io::{BufRead, BufReader, Write},
    process::{Child, ChildStdout, Command, Stdio},
};

#[test]
fn compact_check_needs_an_advertised_capability_on_both_transports() {
    let caps = [json!("layer-check-v1")];
    assert_eq!(LayerProbe::negotiate(false, &[]), LayerProbe::LegacyUsb);
    assert_eq!(LayerProbe::negotiate(false, &caps), LayerProbe::Compact);
    assert_eq!(LayerProbe::negotiate(true, &[]), LayerProbe::LegacyBle);
    assert_eq!(LayerProbe::negotiate(true, &caps), LayerProbe::Compact);
    assert_eq!(LayerProbe::Compact.interval(), Duration::from_millis(200));
    assert_eq!(LayerProbe::LegacyBle.interval(), Duration::from_millis(600));
    assert_eq!(parse_layer_epoch("AMCHK\tFFFFFFFF").unwrap(), u32::MAX);
    for bad in ["AMCHK\t01","AMCHK\t0000Z001","AMCHK\t+0000001","AMCHK\t000000000","AMSTATUS\t00000001"] {
        assert!(parse_layer_epoch(bad).is_err());
    }
    for msg in ["AMCHK","AMCHK\tFFFFFFFF"] {
        assert_eq!(protocol::packets(msg).unwrap().len(), 1);
    }
}
#[test]
fn channel_identifies_even_an_empty_layout() {
    let parse = |value: &serde_json::Value| Device::parse(&format!("AMSTATUS\t{value}"));
    let mut status = json!({"layer":1,"generation":0,"epoch":1,"configSize":0,"configCrc":0,"synced":false});
    let legacy = parse(&status).unwrap();
    status["channel"] = json!(1);
    assert!(parse(&status).is_err());
    status["savedBrightness"] = json!(35);
    let one = parse(&status).unwrap();
    assert!(!legacy.same_layout(&one));
    for channel in [2, 3] {
        status["channel"] = json!(channel);
        assert!(!one.same_layout(&parse(&status).unwrap()));
    }
    for channel in [0, 4] {
        status["channel"] = json!(channel);
        assert!(parse(&status).is_err());
    }
    status["channel"] = json!(1);
    status["savedBrightness"] = json!(101);
    assert!(parse(&status).is_err());
}

#[test]
fn backup_export_checks_envelope_and_device_fields() {
    let mut doc = json!({"device":"AI Micro","platform":std::env::consts::OS,"version":1,"kind":"backup","content":example()});
    assert!(export_bytes(&doc.to_string()).is_ok());
    doc["content"]["credential"] = json!("forbidden");
    assert!(export_bytes(&doc.to_string()).is_err());
    doc["kind"] = json!("layer");
    doc["content"] = json!(example().layers[0]);
    doc["content"]["enabled"] = json!(false);
    assert!(export_bytes(&doc.to_string()).is_ok());
    doc["path"] = json!("not-allowed");
    assert!(export_bytes(&doc.to_string()).is_err());
}
#[test]
fn system_actions_wire_roundtrip() {
    for (index, id) in compact::SYSTEM.iter().enumerate() {
        let mut layout = example();
        layout.layers.truncate(1);
        layout.layers[0].keys.clear();
        layout.layers[0].keys.insert("K07".into(), vec![json!(id)]);
        let mut bytes = compact::pack(&layout, &Hints::new()).unwrap();
        assert_eq!(*bytes.last().unwrap(), 32 + index as u8);
        assert_eq!(compact::unpack(&bytes).unwrap().0, layout);
        *bytes.last_mut().unwrap() = 46;
        assert!(compact::unpack(&bytes).is_err());
    }
}

#[test]
fn manual_release_waits_for_worker_and_keeps_layout() {
    let service = Service::default();
    service.snapshot.lock().unwrap().connected = true;
    let previous = service.get().unwrap();
    service.busy.store(true, Ordering::Release);
    assert!(service.pause("web").is_err());
    assert!(!service.paused());
    service.busy.store(false, Ordering::Release);
    let done = service.pause("manual").unwrap();
    assert!(service.paused() && service.resume().is_err());
    assert!(done.try_recv().is_err());
    service.finish_pause();
    done.try_recv().unwrap();
    let view = service.get().unwrap();
    assert!(!view.connected && service.paused());
    assert_eq!(view.layout, previous.layout);
    assert_eq!(view.message, "manual");
    service.resume().unwrap();
    assert!(!service.paused());
}

fn example() -> Layout {
    let mut draft = Layout::default();
    for (name, agent) in [
        ("工作", "workbuddy"),
        ("代码", "claude-desktop"),
        ("快捷键", ""),
        ("剪辑", ""),
        ("建模", ""),
    ] {
        let mut layer = draft.layers[0].clone();
        layer.name = name.into();
        layer.agent = agent.into();
        layer.sessions = !agent.is_empty();
        layer
            .keys
            .insert("K07".into(), vec![json!("01060000000000")]);
        layer.keys.insert(
            "K07:double".into(),
            vec![json!("01060000000000"), json!(120), json!("01190000000000")],
        );
        layer.keys.insert("K08:hold".into(), vec![json!("off")]);
        layer.keys.insert("ENC_CW".into(), vec![json!("vol+")]);
        layer.keys.insert(
            "K12".into(),
            vec![json!("host:02020202-0202-4202-8202-020202020202")],
        );
        draft.layers.push(layer);
    }
    draft
}
#[test]
fn agent_layers_keep_distinct_ids_after_rename_and_reorder() {
    let mut layout = Layout::default();
    for agent in ["community-openclaw", "deepseek", "community-agent-2", "workbuddy", "claude-desktop"] {
        let mut layer = layout.layers[0].clone();
        layer.name = "同名".into();
        layer.agent = agent.into();
        layout.layers.push(layer);
    }
    layout.layers.swap(1,3);
    let bytes = compact::pack(&layout,&Hints::new()).unwrap();
    assert_eq!(compact::unpack(&bytes).unwrap().0,layout);
    let id = bytes.windows(17).position(|s| s == b"community-agent-2").unwrap();
    for n in [0,1,59,255] {
        let mut broken = bytes.clone();
        broken[id-1] = n;
        assert!(compact::unpack(&broken).is_err());
    }
    for invalid in ["community-openclaw","community-codex","community-","community-A","community-a/b","community-claude-desktop"] {
        layout.layers[1].agent = invalid.into();
        assert!(layout.encode().is_err());
    }
}
#[test]
fn only_supported_layouts_pass() {
    let draft = example();
    assert!(draft.encode().is_ok());
    let mut duplicate = draft.clone();
    duplicate.layers[2].agent = "workbuddy".into();
    assert!(duplicate.encode().is_err());
    let mut bad = draft.clone();
    bad.layers[0].enabled = false;
    assert!(bad.encode().is_err());
    let mut bad = draft.clone();
    bad.layers.last_mut().unwrap().sessions = true;
    assert!(bad.encode().is_ok()); // 匿名会话层允许独立 HID 客户端控制六键。
    let mut bad = draft;
    bad.layers[0]
        .keys
        .insert("K01".into(), vec![json!("cmd.exe")]);
    assert!(bad.encode().is_err());
    assert!(!key_id("K01:press"));
    assert!(!key_id("TOUCH"));
    assert!(!key_id("K14"));
    for steps in [
        json!([999]),
        json!(["00000000000000"]),
        json!(["01060600000000"]),
        json!(["vol+", 20]),
        json!(["host:invalid"]),
    ] {
        assert!(!valid_steps(steps.as_array().unwrap()))
    }
}
#[test]
fn avoid_claiming_legacy_devices_and_reject_mixed_chunks() {
    assert!(Device::parse("AMSTATUS\t{\"mode\":\"codex\",\"online\":false}").is_err());
    assert!(decode_chunk("AMDATA\t7\t2\tFE", 7, 1).is_err());
    assert!(decode_chunk("AMDATA\t6\t1\tFE", 7, 1).is_err());
    assert!(decode_chunk("AMDATA\t7\t1\t0X", 7, 1).is_err());
    assert_eq!(
        decode_chunk("AMDATA\t7\t1\tA0fF", 7, 1).unwrap(),
        vec![160, 255]
    );
}
#[test]
fn stale_ui_and_late_input_are_rejected() {
    let service = Service::default();
    assert!(service.submit(Change::Select(1), None, Some(0)).is_err());
    {
        let mut snapshot = service.snapshot.lock().unwrap();
        snapshot.connected = true;
        snapshot.generation = 5;
        snapshot.epoch = 9;
    }
    assert!(service
        .submit(Change::Write(Layout::default(), Hints::new()), Some(4), None)
        .is_err());
    assert!(service.submit(Change::Select(2), None, Some(8)).is_err());
    assert!(service.pending.lock().unwrap().is_none());
    let d = Device {
        channel: None, saved_brightness: None,
        layer: 2,
        epoch: 55,
        generation: 4,
        synced: true,
        layout_codec: 0,
        system_actions: 0, agent_layers: 0,
        config_size: 0,
        config_crc: 0,
    };
    assert!(d.accepts(&json!({"layer":2,"epoch":55,"generation":4})));
    for v in [
        json!({"layer":1,"epoch":55,"generation":4}),
        json!({"layer":2,"epoch":54,"generation":4}),
        json!({"layer":2,"epoch":55,"generation":3}),
    ] {
        assert!(!d.accepts(&v))
    }
}
struct Bridge {
    child: Child,
    out: BufReader<ChildStdout>,
    sequence: u32,
}
const TOKEN: &str = "12345678123456781234567812345678";
impl Drop for Bridge {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}
impl Bridge {
    fn new(kind: &str) -> Self {
        let mut child = Command::new(
            std::env::var_os("AI_MICRO_LAYER_BRIDGE").expect("请设置主机协议测试替身路径"),
        )
        .arg(kind)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .spawn()
        .unwrap();
        let out = BufReader::new(child.stdout.take().unwrap());
        Self {
            child,
            out,
            sequence: 0,
        }
    }
    fn receive(&mut self) -> Result<String> {
        let mut line = String::new();
        self.out.read_line(&mut line).map_err(|e| e.to_string())?;
        let hex = line.trim();
        if hex.is_empty() || hex.len() % 40 != 0 {
            return Err("固件未返回完整 Report 7".into());
        }
        let mut decoder = protocol::Decoder::default();
        let mut result = None;
        for packet in hex.as_bytes().chunks_exact(40) {
            let mut bytes = [0; 20];
            for i in 0..20 {
                bytes[i] =
                    u8::from_str_radix(std::str::from_utf8(&packet[2 * i..2 * i + 2]).unwrap(), 16)
                        .unwrap();
            }
            result = decoder.feed(&bytes)?;
        }
        result.ok_or("缺少末片".into())
    }
    fn exchange(&mut self, line: &str) -> Result<String> {
        use std::fmt::Write as _;
        let mut wire = String::new();
        for packet in protocol::packets(line)? {
            for b in packet {
                write!(&mut wire, "{b:02X}").unwrap();
            }
        }
        writeln!(self.child.stdin.as_mut().unwrap(), "{wire}").unwrap();
        self.receive()
    }
    fn request(&mut self, verb: &str, body: &str) -> Result<String> {
        self.sequence += 1;
        let mut line = format!("{verb}\t{TOKEN}\t{}", self.sequence);
        if !body.is_empty() {
            line.push('\t');
            line.push_str(body);
        }
        self.exchange(&line)
    }
}
impl Port for Bridge {
    fn layer_epoch(&mut self) -> Result<u32> {
        parse_layer_epoch(&self.exchange("AMCHK")?)
    }
    fn status(&mut self) -> Result<Device> {
        Device::parse(&self.exchange("AMSTATUS")?)
    }
    fn read_part(&mut self, offset: usize) -> Result<Vec<u8>> {
        decode_chunk(
            &self.request("AMREAD", &offset.to_string())?,
            self.sequence,
            offset,
        )
    }
    fn send(&mut self, verb: &str, body: &str) -> Result<()> {
        let reply = self.request(verb, body)?;
        if reply != format!("AMACK\t{}", self.sequence) {
            return Err(format!("{verb} 被拒绝 {reply}"));
        }
        Ok(())
    }
}
#[test]
#[ignore = "需要本机编译的固件主机替身，不访问真实设备"]
fn firmware_report7_roundtrip() {
    for kind in ["USB", "BLE"] {
        let mut bridge = Bridge::new(kind);
        let service = Service::default();
        assert_eq!(bridge.status().unwrap().config_size, 0);
        let hello = bridge.exchange(&format!("AMHELLO\t{TOKEN}")).unwrap();
        assert!(hello.contains("unified-layers-v1"));
        assert!(hello.contains("session-lights-v1") && hello.contains("layer-check-v1"));
        assert_eq!(bridge.layer_epoch().unwrap(), 0);
        let mut conn = Connection::open(&mut bridge, &service).unwrap();
        assert_eq!(conn.active().agent, "codex-desktop");
        let probe = LayerProbe::negotiate(kind == "BLE", &[json!("layer-check-v1")]);
        assert!(probe.matches(&mut bridge, &conn.device).unwrap());
        let layout = example();
        let first = conn
            .update(&mut bridge, &service, Change::Write(layout.clone(), Hints::new()))
            .unwrap();
        assert_eq!(first.layout, layout);
        let mut stale = conn.device.clone();
        assert!(bridge.send("AMBEGIN", "0:100:1").is_err());
        conn.activate(&mut bridge, &service, 2).unwrap();
        assert_eq!(service.current().as_deref(), Some("workbuddy"));
        bridge.send("AMFRAME", "111111").unwrap();
        bridge.send("AMFLASH", "FF9900").unwrap();
        writeln!(bridge.child.stdin.as_mut().unwrap(), "CLICK").unwrap();
        let mut sequence = 0;
        for down in [true, false] {
            let msg = bridge.receive().unwrap();
            let value = crate::input_events::accept(TOKEN, &mut sequence, &msg)
                .unwrap()
                .unwrap();
            assert_eq!(value["pressed"], down);
            assert_eq!(value["id"], "K02");
            assert!(conn.device.accepts(&value));
            assert!(!stale.accepts(&value));
        }
        stale = conn.device.clone();
        // 在两次轮询之间从固件侧切换。过期命令被拒绝，保持原来的 token 和连续序号。
        bridge
            .send("AMLAYER", &format!("3:{}", stale.epoch))
            .unwrap();
        assert!(!probe.matches(&mut bridge, &stale).unwrap());
        let late = bridge.request("AMFRAME", "111111").unwrap();
        assert_eq!(protocol::device_error(&late), Some(protocol::LAYER_CHANGED));
        conn.resync(&mut bridge, &service).unwrap();
        assert!(probe.matches(&mut bridge, &conn.device).unwrap());
        assert!(!probe.matches(&mut bridge, &stale).unwrap());
        bridge.send("AMFRAME", "000000").unwrap();
        assert_eq!(service.current().as_deref(), Some("claude-desktop"));
        assert!(bridge
            .send("AMSYNC", &format!("2:{}", stale.epoch))
            .is_err());
        conn.activate(&mut bridge, &service, 4).unwrap();
        assert!(service.current().is_none());
        bridge.send("AMHEARTBEAT", "").unwrap();
        conn.activate(&mut bridge, &service, 5).unwrap();
        conn.activate(&mut bridge, &service, 6).unwrap();
        assert_eq!(conn.active().name, "建模");
        let mut revised = layout.clone();
        revised.layers[4].enabled = false;
        revised.layers.swap(0, 2);
        let second = conn
            .update(&mut bridge, &service, Change::Write(revised, Hints::new()))
            .unwrap();
        assert!(second.generation > first.generation);
        assert!(conn.activate(&mut bridge, &service, 5).is_err());
        assert_eq!(second.layer, 6);
        assert_eq!(conn.active().name, "建模");
        let mut invalid = layout.clone();
        invalid.layers[0].enabled = false;
        assert!(conn
            .update(&mut bridge, &service, Change::Write(invalid, Hints::new()))
            .is_err());
        assert_eq!(
            read_config(&mut bridge, &conn.device).unwrap().0,
            second.layout
        );
        conn.activate(&mut bridge, &service, 3).unwrap();
        assert_eq!(service.current().as_deref(), Some("codex-desktop"));
        conn.activate(&mut bridge, &service, 1).unwrap();
        assert_eq!(service.current().as_deref(), Some("claude-desktop"));
        assert_eq!(conn.device.layout_codec, 2);
        let full = full_layout();
        let mut legacy = conn.device.clone();
        legacy.layout_codec = 0;
        assert!(transfer(&mut bridge, &legacy, &full, &Hints::new()).unwrap_err().contains("12 KiB"));
        conn.update(&mut bridge, &service, Change::Write(full.clone(), Hints::new())).unwrap();
        assert_eq!(conn.layout, full);
        assert_eq!(conn.device.config_size, 32768);
        bridge.send("AMBYE", "").unwrap();
        println!("{kind} Report 7 · {} bytes · config readback, actions, stale guards and six layers plus reordered, disabled and invalid layouts passed",layout.encode().unwrap().len());
    }
}

#[test]
#[ignore = "需要本机编译的固件主机替身，不访问真实设备"]
fn firmware_report7_roundtrip_extensions() {
    for kind in ["USB", "BLE"] {
        let mut bridge = Bridge::new(kind);
        let service = Service::default();
        let hello = bridge.exchange(&format!("AMHELLO\t{TOKEN}")).unwrap();
        assert!(hello.contains("agent-layers-v1"));
        let mut conn = Connection::open(&mut bridge, &service).unwrap();
        assert_eq!(conn.device.agent_layers, 1);
        let mut layout = Layout::default();
        for agent in ["community-openclaw", "deepseek", "community-agent-2", "", "workbuddy"] {
            let mut layer = layout.layers[0].clone();
            layer.name = "同名".into();
            layer.agent = agent.into();
            // 会话模式下本地快捷键必须被暂存，不能拦截会话键。
            layer.keys.insert("K02".into(), vec![json!("01060000000000")]);
            layout.layers.push(layer);
        }
        let mut legacy = conn.device.clone();
        legacy.agent_layers = 0;
        assert!(transfer(&mut bridge, &legacy, &layout, &Hints::new()).unwrap_err().contains("固件"));
        conn.update(&mut bridge, &service, Change::Write(layout.clone(), Hints::new())).unwrap();
        assert_eq!(read_config(&mut bridge, &conn.device).unwrap().0, layout);
        let mut sequence = 0;
        for index in [2, 3, 4, 5, 2] {
            let stale = conn.device.clone();
            conn.activate(&mut bridge, &service, index).unwrap();
            assert_eq!(conn.active(), &layout.layers[index as usize - 1]);
            bridge.send("AMFRAME", "123451").unwrap();
            bridge.send("AMSELECT", "2").unwrap();
            writeln!(bridge.child.stdin.as_mut().unwrap(), "CLICK").unwrap();
            for down in [true, false] {
                let msg = bridge.receive().unwrap();
                let value = crate::input_events::accept(TOKEN, &mut sequence, &msg).unwrap().unwrap();
                assert_eq!(value["pressed"], down);
                assert_eq!(value["id"], "K02");
                assert!(conn.device.accepts(&value) && !stale.accepts(&value));
            }
        }
        layout.layers.swap(1, 3);
        layout.layers[3].name = "重命名".into();
        conn.update(&mut bridge, &service, Change::Write(layout, Hints::new())).unwrap();
        assert_eq!(conn.device.layer, 4);
        assert_eq!(service.current().as_deref(), Some("community-openclaw"));
        bridge.send("AMBYE", "").unwrap();
    }
}

fn full_layout() -> Layout {
    let mut layout = Layout::default();
    let mut i = 0;
    layout.layers = ('A'..='F').map(|letter| {
        let keys = (0..46).map(|idx| {
            let steps = (0..16).map(|_| {
                i += 1;
                json!(if i <= 1249 { "00040506070809" } else { "00040506070800" })
            }).collect();
            (compact::slot(idx), steps)
        }).collect();
        Layer { name: letter.to_string(), agent: String::new(), enabled: true, sessions: false,
            color: "#FFFFFF".into(), keys }
    }).collect();
    layout
}

#[test]
fn compact_boundary_and_host_hints() {
    let mut full = full_layout();
    let bytes = compact::pack(&full, &Hints::new()).unwrap();
    assert_eq!(bytes.len(), LIMIT);
    assert_eq!(compact::unpack(&bytes).unwrap().0, full);
    assert!(compact::unpack(&bytes[0..LIMIT-1]).is_err());
    full.layers[5].keys.get_mut("K01").unwrap()[0] = json!("00040506070809");
    assert!(full.encode().is_err());
    let mut layout = Layout::default();
    let id = "64420fe0-83de-49af-a161-42e667f94776";
    let hints = Hints::from([(id.to_owned(), 5)]);
    layout.layers[0].keys.insert("K07".into(), vec![json!(format!("host:{id}"))]);
    let bytes = compact::pack(&layout, &hints).unwrap();
    assert_eq!(&bytes[19..21], &[6,5]);
    assert_eq!(compact::unpack(&bytes).unwrap(), (layout,hints));
}
