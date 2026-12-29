//! 与 Studio 层管理共用布局校验、写入和回读。层号均针对修改前的布局。
use super::*;

pub(super) fn index(value: &Value, len: usize) -> Result<usize> {
    value
        .as_u64()
        .filter(|n| (1..=len as u64).contains(n))
        .map(|n| n as usize - 1)
        .ok_or_else(|| "Target layer does not exist; run `aimicro get` first".into())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn three() -> Layout {
        let a = edit(
            &Layout::default(),
            &json!({"op":"add","preset":"workbuddy"}),
        )
        .unwrap();
        edit(&a, &json!({"op":"add","preset":"claude"})).unwrap()
    }

    #[test]
    fn six_independent_agents() {
        let mut layout = three();
        for preset in ["openclaw", "deepseek", "community-agent-2"] {
            layout = edit(&layout, &json!({"op":"add","preset":preset})).unwrap();
        }
        assert_eq!(layout.layers[3].agent, "community-openclaw");
        assert_eq!(layout.layers[5].agent, "community-agent-2");
        assert!(layout.layers.iter().all(|layer| layer.sessions));
        assert!(edit(&layout, &json!({"op":"add","preset":"community-x"})).is_err());
        layout.layers.pop();
        assert!(edit(&layout, &json!({"op":"add","preset":"community-openclaw"})).is_err());
    }

    #[test]
    fn delete_each_position_reports_only_removed_layer() {
        let a = three();
        for n in 1..=3 {
            let b = edit(&a, &json!({"op":"delete","layer":n})).unwrap();
            let changes = edits(&a, &b);
            assert_eq!(changes.len(), 1);
            assert_eq!(changes[0]["layer"], n);
            assert_eq!(changes[0]["before"], json!([a.layers[n - 1]]));
            assert_eq!(changes[0]["after"], json!([]));
            let mut expected = a.layers.clone();
            expected.remove(n - 1);
            assert_eq!(b.layers, expected);
        }
    }

    #[test]
    fn first_layer_and_capacity_guards() {
        let mut a = three();
        a.layers[1].enabled = false;
        for op in ["delete", "disable"] {
            let b = edit(&a, &json!({"op":op,"layer":1})).unwrap();
            assert_eq!(b.layers[0].name, "Claude Code");
            assert!(b.layers[0].enabled);
            assert!(edit(&Layout::default(), &json!({"op":op,"layer":1})).is_err());
        }
        assert!(edit(&a, &json!({"op":"default","layer":2})).is_err());
        assert!(edit(&a, &json!({"op":"move","layer":1,"to":2})).is_err());
        assert!(edit(&a, &json!({"op":"delete","layer":4})).is_err());
        assert!(edit(&a, &json!({"op":"add","preset":"codex"})).is_err());
        for _ in 0..3 {
            a = edit(&a, &json!({"op":"add","preset":"office"})).unwrap();
        }
        assert_eq!(a.layers[3].keys.len(), 20);
        assert!(edit(&a, &json!({"op":"add","preset":"office"})).is_err());
    }

    #[test]
    fn copy_reset_and_order() {
        let a = three();
        let mut b = edit(&a, &json!({"op":"copy","layer":2,"name":"副本"})).unwrap();
        assert!(!b.layers[3].enabled && b.layers[3].agent.is_empty() && !b.layers[3].sessions);
        b.layers[2].name = "写作".into();
        b.layers[2].keys.insert("K09".into(), vec![json!("mute")]);
        b.layers[2].sessions = false;
        let c = edit(&b, &json!({"op":"reset","layer":3})).unwrap();
        assert_eq!(c.layers[2].name, "写作");
        assert!(c.layers[2].sessions && c.layers[2].keys.is_empty());
        let d = edit(&c, &json!({"op":"default","layer":3})).unwrap();
        assert_eq!(d.layers[0].name, "写作");
        assert_eq!(edits(&c, &d)[0]["after"][0]["name"], "写作");
    }

    #[test]
    fn file_roundtrip_rejects_new_host_reference() {
        let a = three();
        let mut b = Layout::default();
        b.brightness = 11;
        let mut req = json!({"file":{"device":"AI Micro","kind":"backup","version":1,"platform":"windows","content":a}});
        let restored = import(&b, &req).unwrap();
        assert_eq!(restored, a);
        assert!(edits(&b, &restored)
            .iter()
            .any(|e| e["field"] == "brightness"));
        req["file"]["kind"] = json!("layer");
        req["file"]["content"] = json!(a.layers[1]);
        assert_eq!(import(&b, &req).unwrap().layers[1], a.layers[1]);
        req["layer"] = json!(1);
        assert_eq!(import(&b, &req).unwrap().layers[0], a.layers[1]);
        req["file"]["content"]["keys"]["K07"] =
            json!(["host:12345678-1234-1234-1234-123456789abc"]);
        assert!(import(&b, &req).is_err());
    }

    #[test]
    fn local_bindings_are_typed_and_not_embedded_in_layout() {
        for action in [
            "url:https://example.org",
            "text:你好\n第二行",
            "command:echo hello",
        ] {
            let mut actions = BTreeMap::new();
            let l = patch::apply(
                &Layout::default(),
                json!({"layers":[{"layer":1,"keys":{"K07":action}}]}),
                &mut actions,
            )
            .unwrap();
            let marker = l.layers[0].keys["K07"][0].as_str().unwrap();
            assert!(marker.starts_with("host:"));
            assert!(!json!(l).to_string().contains(action));
            assert!(!actions[marker].preview.contains(action));
        }
        for bad in [
            "url:file:///test",
            "url:https://user:pw@example.org",
            "text:",
            "command:",
            "command:a\nb",
        ] {
            assert!(patch::apply(
                &Layout::default(),
                json!({"layers":[{"layer":1,"keys":{"K07":bad}}]}),
                &mut BTreeMap::new()
            )
            .is_err());
        }
    }
}

fn promote(layers: &mut Vec<Layer>) -> Result<()> {
    let first = layers
        .iter()
        .position(|l| l.enabled)
        .ok_or("At least one layer must remain enabled")?;
    if first != 0 {
        let layer = layers.remove(first);
        layers.insert(0, layer);
    }
    Ok(())
}

fn preset(id: &str) -> Result<Layer> {
    let mut layer = Layout::default().layers.remove(0);
    let (name, agent, color) = match id {
        "codex" | "codex-desktop" => return Ok(layer),
        "workbuddy" => ("WorkBuddy", "workbuddy", "#4294FF"),
        "claude" | "claude-desktop" => ("Claude Code", "claude-desktop", "#EF8854"),
        "office" => ("Office Shortcuts", "", "#22BF95"),
        "deepseek" => ("DeepSeek Harness", "deepseek", "#397AFF"),
        other => {
            let full = if other == "openclaw" {
                "community-openclaw"
            } else {
                other
            };
            let id = crate::community::external(Some(full))
                .ok_or("Choose a built-in preset or community-<plugin-id>")?;
            if let Some(plugin) = crate::community::catalog()
                .iter()
                .find(|p| p.manifest.id == id)
            {
                let name = &plugin.manifest.name;
                (
                    if name.len() <= 48 { name.as_str() } else { id },
                    full,
                    plugin.studio.color.as_deref().unwrap_or("#22BF95"),
                )
            } else {
                (id, full, "#A88DF7")
            }
        }
    };
    layer.name = name.into();
    layer.agent = agent.into();
    layer.color = color.into();
    layer.sessions = !agent.is_empty();
    if id == "office" {
        let mac = cfg!(target_os = "macos");
        let modifier = if mac { 8 } else { 1 };
        for (i, key) in [6, 25, 29, 28, 4, 9, 27, 22, 41, 42, 43, 17, 40]
            .into_iter()
            .enumerate()
        {
            let (m, k) = if i == 3 && mac {
                (10, 29)
            } else if i < 8 || i == 11 {
                (modifier, key)
            } else {
                (0, key)
            };
            layer.keys.insert(
                format!("K{:02}", i + 1),
                vec![json!(format!("{m:02X}{k:02X}0000000000"))],
            );
        }
        for (id, key) in [
            ("JOY_UP", 82),
            ("JOY_DOWN", 81),
            ("JOY_LEFT", 80),
            ("JOY_RIGHT", 79),
        ] {
            layer
                .keys
                .insert(id.into(), vec![json!(format!("00{key:02X}0000000000"))]);
        }
        for (id, key) in [
            ("ENC_CCW", "vol-"),
            ("ENC_CW", "vol+"),
            ("ENC_PRESS", "mute"),
        ] {
            layer.keys.insert(id.into(), vec![json!(key)]);
        }
    }
    Ok(layer)
}

pub(super) fn edit(before: &Layout, req: &Value) -> Result<Layout> {
    let mut next = before.clone();
    let layers = &mut next.layers;
    let op = req["op"].as_str().ok_or("Missing layer operation")?;
    if op == "add" {
        layers.push(preset(req["preset"].as_str().ok_or("Missing preset")?)?);
    } else {
        let i = index(&req["layer"], layers.len())?;
        match op {
            "delete" => {
                layers.remove(i);
                promote(layers)?;
            }
            "move" | "default" => {
                let to = if op == "default" {
                    0
                } else {
                    index(&req["to"], layers.len())?
                };
                let item = layers.remove(i);
                layers.insert(to, item);
                if !layers[0].enabled {
                    return Err("Enable the new startup layer first".into());
                }
            }
            "enable" | "disable" => {
                layers[i].enabled = op == "enable";
                promote(layers)?;
            }
            "reset" => {
                let original = preset(&layers[i].agent).map_err(|_| "General layers have no Agent preset to reset to")?;
                layers[i].sessions = original.sessions;
                layers[i].keys = original.keys;
            }
            "copy" => {
                let mut copy = layers[i].clone();
                copy.agent.clear();
                copy.sessions = false;
                copy.name = req["name"]
                    .as_str()
                    .ok_or("Specify a new name when copying a layer")?
                    .trim()
                    .into();
                // 原生会话不属于通用层。空副本需配置键位后再启用。
                if !copy
                    .keys
                    .values()
                    .any(|s| s.first().is_some_and(|v| v != "off"))
                {
                    copy.enabled = false;
                }
                layers.push(copy);
            }
            _ => return Err("Unknown layer operation".into()),
        }
    }
    next.encode()?;
    Ok(next)
}

pub(super) fn import(before: &Layout, req: &Value) -> Result<Layout> {
    let doc = &req["file"];
    if doc["device"] != "AI Micro"
        || doc["version"] != 1
        || !doc.as_object().is_some_and(|v| v.len() == 5)
        || !matches!(
            doc["platform"].as_str(),
            Some("windows" | "macos" | "linux" | "browser")
        )
    {
        return Err("Unrecognized Studio export file".into());
    }
    let next: Layout = match doc["kind"].as_str() {
        Some("backup") if req["layer"].is_null() => {
            serde_json::from_value(doc["content"].clone()).map_err(|_| "Invalid layout backup format")?
        }
        Some("layer") => {
            let mut layer: Layer =
                serde_json::from_value(doc["content"].clone()).map_err(|_| "Invalid single-layer config format")?;
            let mut next = before.clone();
            if req["layer"].is_null() {
                next.layers.push(layer);
            } else {
                let pos = index(&req["layer"], next.layers.len())?;
                if pos == 0 {
                    layer.enabled = true;
                }
                next.layers[pos] = layer;
            }
            next
        }
        _ => return Err("Import a Studio layer or backup file; full backups cannot specify a layer number".into()),
    };
    next.encode()?;
    // 文件只能保留原位已有的本机引用，不能引入或重绑任意主机动作。
    for (i, l) in next.layers.iter().enumerate() {
        for (k, v) in &l.keys {
            if v[0].as_str().is_some_and(|s| s.starts_with("host:"))
                && !before
                    .layers
                    .get(i)
                    .is_some_and(|old| old.agent == l.agent && old.keys.get(k) == Some(v))
            {
                return Err("Import introduces new local host action references; review and import in Studio".into());
            }
        }
    }
    Ok(next)
}

// 只记录发生变化的连续区间，避免把中间删层误报成后续所有键位被修改。
pub(super) fn edits(a: &Layout, b: &Layout) -> Vec<Value> {
    let mut changes = patch::diff(a, b);
    changes.retain(|e| e["layer"].is_null());
    if a.layers == b.layers {
        return changes;
    }
    let start = a
        .layers
        .iter()
        .zip(&b.layers)
        .take_while(|(l, r)| l == r)
        .count();
    let end = a.layers[start..]
        .iter()
        .rev()
        .zip(b.layers[start..].iter().rev())
        .take_while(|(l, r)| l == r)
        .count();
    changes.push(json!({"field":"layers","layer":start+1,
        "before":&a.layers[start..a.layers.len()-end],"after":&b.layers[start..b.layers.len()-end]}));
    changes
}
