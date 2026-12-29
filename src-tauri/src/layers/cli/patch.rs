use super::*;
use serde_json::json;

#[derive(Deserialize, Default)]
#[serde(deny_unknown_fields)]
struct Patch {
    brightness: Option<u8>,
    follow: Option<bool>,
    remind: Option<bool>,
    #[serde(default)]
    layers: Vec<Row>,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Row {
    layer: Option<u8>,
    new: Option<String>,
    name: Option<String>,
    agent: Option<String>,
    enabled: Option<bool>,
    sessions: Option<bool>,
    color: Option<String>,
    #[serde(default)]
    keys: BTreeMap<String, Value>,
}
pub(super) fn catalog() -> Value {
    let plugins=crate::community::catalog().iter().map(|p|json!({
        "agent":format!("community-{}",p.manifest.id),"name":p.manifest.name,
        "runtime":p.studio.runtime,"capabilities":p.manifest.capabilities
    })).collect::<Vec<_>>();
    json!({"plugins":plugins,"keys":(0..46).map(compact::slot).collect::<Vec<_>>(),
        "system":compact::SYSTEM,"media":["vol+","vol-","mute","off"],
        "apps":crate::layer_actions::list_layer_apps().into_iter().map(|(n,_)|n).collect::<Vec<_>>(),
        "keyboard":keyboard().keys().collect::<Vec<_>>(),
        "modifiers":["Ctrl","Shift","Alt","Win","Cmd","RCtrl","RShift","RAlt","RWin"],
        "agents":["codex-desktop","claude-desktop","workbuddy","deepseek"],"communityAgent":"community-<id>","maxLayers":6,
        "presets":["codex","workbuddy","claude","office","deepseek","openclaw","community-<id>"],"localBindings":["app:","text:","url:","command:"],
        "layerOperations":["add","delete","reset","copy","move","default","switch","rename","color","mode","enable","disable"]})
}
fn keyboard() -> &'static BTreeMap<String, u8> {
    static KEYS: std::sync::OnceLock<BTreeMap<String, u8>> = std::sync::OnceLock::new();
    KEYS.get_or_init(|| {
        let rows: Vec<Value> =
            serde_json::from_str(include_str!("../../../../src/keyboard-keys.json")).unwrap();
        rows.iter()
            .map(|v| {
                (
                    v["key"].as_str().unwrap().to_lowercase(),
                    v["usage"].as_u64().unwrap() as u8,
                )
            })
            .collect()
    })
}
fn shortcut(s: &str) -> Result<Value> {
    let mut data = [0u8; 7];
    let mut pos = 1;
    for word in s.split('+') {
        let lower = word.trim().to_ascii_lowercase();
        let bit = match lower.as_str() {
            "ctrl" | "control" => 1,
            "shift" => 2,
            "alt" | "option" => 4,
            "win" | "cmd" | "meta" => 8,
            "rctrl" => 16,
            "rshift" => 32,
            "ralt" => 64,
            "rwin" | "rcmd" => 128,
            _ => 0,
        };
        if bit != 0 {
            if data[0] & bit != 0 {
                return Err("Duplicate modifier key".into());
            }
            data[0] |= bit;
        } else {
            if pos >= 7 {
                return Err("Shortcuts support at most 6 regular keys".into());
            }
            data[pos] = *keyboard()
                .get(&lower)
                .ok_or_else(|| format!("Unknown key {word}; see `aimicro catalog`"))?;
            pos += 1;
        }
    }
    let code = data.iter().map(|n| format!("{n:02X}")).collect::<String>();
    if !chord(&code) {
        return Err("Invalid or duplicate shortcut".into());
    }
    Ok(json!(code))
}
pub(super) struct PendingAction {
    pub kind: String,
    pub value: String,
    pub preview: String,
}
fn application(name: &str) -> Result<String> {
    if std::path::Path::new(name).is_absolute() {
        if name.starts_with(r"\\") {
            return Err("Only local application paths are supported".into());
        }
        crate::layer_actions::validate_cli_action("app", name)?;
        return Ok(name.to_owned());
    }
    crate::layer_actions::list_layer_apps()
        .into_iter()
        .find(|(n, _)| n.eq_ignore_ascii_case(name))
        .map(|(_, path)| path)
        .ok_or_else(|| "Use an app name from `aimicro catalog` or an absolute local .exe path".into())
}
fn local(
    kind: &str,
    value: String,
    apps: &mut BTreeMap<String, PendingAction>,
) -> Result<Vec<Value>> {
    crate::layer_actions::validate_cli_action(kind, &value)?;
    let marker = format!("host:{}", uuid::Uuid::new_v4());
    apps.insert(
        marker.clone(),
        PendingAction {
            kind: kind.into(),
            value,
            preview: format!("{kind}:<local content>"),
        },
    );
    Ok(vec![json!(marker)])
}
fn binding(value: Value, apps: &mut BTreeMap<String, PendingAction>) -> Result<Vec<Value>> {
    match value {
        Value::String(s)
            if matches!(s.as_str(), "vol+" | "vol-" | "mute" | "off")
                || compact::SYSTEM.contains(&s.as_str()) =>
        {
            Ok(vec![json!(s)])
        }
        Value::String(s) if s.starts_with("app:") => local("app", application(&s[4..])?, apps),
        Value::String(s)
            if ["text:", "url:", "command:"]
                .iter()
                .any(|p| s.starts_with(p)) =>
        {
            let (kind, content) = s.split_once(':').ok_or("Missing action content")?;
            local(kind, content.into(), apps)
        }
        Value::String(s) => Ok(vec![shortcut(&s)?]),
        Value::Array(values) if (1..=16).contains(&values.len()) => {
            let mut steps = vec![];
            for v in values {
                steps.push(match v {
                    Value::String(s) => shortcut(&s)?,
                    Value::Object(ref o) if o.len() == 1 && v["text"].is_string() => v,
                    Value::Object(ref o) if o.len() == 1 && v["app"].is_string() => {
                        json!({"app":application(v["app"].as_str().unwrap())?})
                    }
                    _ if v.as_u64().is_some_and(|n| (1..=5000).contains(&n)) => v,
                    _ => return Err("Macros support shortcuts, 1–5000 ms delays, text, and apps".into()),
                });
            }
            if steps.iter().any(Value::is_object) {
                local("macro-preview", json!(steps).to_string(), apps)
            } else {
                Ok(steps)
            }
        }
        _ => Err("Invalid action or macro".into()),
    }
}
pub(super) fn apply(
    before: &Layout,
    value: Value,
    apps: &mut BTreeMap<String, PendingAction>,
) -> Result<Layout> {
    let patch: Patch = serde_json::from_value(value).map_err(|e| e.to_string())?;
    let mut next = before.clone();
    if let Some(n) = patch.brightness {
        next.brightness = n;
    }
    if let Some(v) = patch.follow {
        next.follow = v;
    }
    if let Some(v) = patch.remind {
        next.remind = v;
    }
    let mut used = HashSet::new();
    for row in patch.layers {
        let layer = match (row.layer, row.new) {
            (Some(n), None)
                if n > 0
                    && n as usize <= before.layers.len()
                    && row.agent.is_none()
                    && used.insert(n) =>
            {
                &mut next.layers[n as usize - 1]
            }
            (None, Some(name)) if row.name.is_none() && next.layers.len() < 6 => {
                let agent = row.agent.unwrap_or_default();
                next.layers.push(Layer {
                    name,
                    sessions: !agent.is_empty(),
                    agent,
                    enabled: true,
                    color: "#AC9AFF".into(),
                    keys: BTreeMap::new(),
                });
                next.layers.last_mut().unwrap()
            }
            _ => return Err("Specify a valid unique layer number, or add a layer with `new` (max 6 layers)".into()),
        };
        if let Some(n) = row.name {
            layer.name = n;
        }
        if let Some(c) = row.color {
            layer.color = c.to_ascii_uppercase();
        }
        if let Some(v) = row.sessions {
            layer.sessions = v;
        }
        if let Some(v) = row.enabled {
            layer.enabled = v;
        }
        for (id, v) in row.keys {
            if !key_id(&id) {
                return Err(format!("Invalid key {id}"));
            }
            if layer.sessions
                && matches!(
                    id.split(':').next(),
                    Some("K01" | "K02" | "K03" | "K04" | "K05" | "K06")
                )
            {
                return Err("Top 6 keys are in session mode; switch to function mode to remap them".into());
            }
            if v.is_null() {
                layer.keys.remove(&id);
            } else {
                layer.keys.insert(id, binding(v, apps)?);
            }
        }
    }
    next.encode()?;
    Ok(next)
}

// 返回本次预演或写入涉及的字段和按法。
pub(super) fn diff(a: &Layout, b: &Layout) -> Vec<Value> {
    let mut changes = Vec::new();
    let (left, right) = (json!(a), json!(b));
    for k in ["brightness", "follow", "remind"] {
        if left[k] != right[k] {
            changes.push(json!({"field":k,"before":left[k],"after":right[k]}));
        }
    }
    for i in 0..a.layers.len().max(b.layers.len()) {
        let (x, y) = (&left["layers"][i], &right["layers"][i]);
        if x.is_null() || y.is_null() {
            changes.push(json!({"layer":i+1,"field":"layer","before":x,"after":y}));
            continue;
        }
        for k in ["name", "enabled", "sessions", "color"] {
            if x[k] != y[k] {
                changes.push(json!({"layer":i+1,"name":y["name"],"agent":y["agent"],"field":k,"before":x[k],"after":y[k]}));
            }
        }
        for k in (0..46).map(compact::slot) {
            if x["keys"][&k] != y["keys"][&k] {
                changes.push(json!({"layer":i+1,"name":y["name"],"agent":y["agent"],"field":"keys","key":k,"before":x["keys"][&k],"after":y["keys"][&k]}));
            }
        }
    }
    changes
}

#[cfg(test)]
mod tests {
    use super::*;
    fn edit(v: Value) -> Result<Layout> {
        apply(&Layout::default(), v, &mut BTreeMap::new())
    }
    #[test]
    fn only_selected_fields() {
        let a = Layout::default();
        let b=edit(json!({"layers":[{"layer":1,"name":"Main","keys":{"K07:double":"Ctrl+C","ENC_CW":"vol+","JOY_UP":["Ctrl+C",100,"Ctrl+V"]}},{"new":"Office","keys":{"K01":"mute"}}]})).unwrap();
        assert_eq!(
            b.layers[0].keys["K07:double"],
            vec![json!("01060000000000")]
        );
        let changes = diff(&a, &b);
        assert!(changes.iter().any(|e| e["key"] == "K07:double" && e["before"].is_null()));
        assert!(changes.iter().any(|e| e["field"] == "layer" && e["layer"] == 2));
        assert!(changes.iter().all(|e| e["field"] != "brightness"));
    }
    #[test]
    fn six_categories_and_mixed_steps() {
        let mut actions = BTreeMap::new();
        let next=apply(&Layout::default(),json!({"layers":[{"layer":1,"keys":{
            "K07":"Ctrl+Shift+S","K08":"play-pause","K09":"command:echo test","K10":"text:示例",
            "K10:hold":"url:https://example.org","K11":["Ctrl+C",200,"Ctrl+V"],"K12":[{"text":"示例"},100,"A"]
        }}]}),&mut actions).unwrap();
        assert_eq!(actions.len(), 4);
        assert_eq!(next.layers[0].keys["K07"][0], "03160000000000");
        assert!(!json!(next).to_string().contains("echo test"));
        assert!(actions.values().any(|a| a.kind == "macro-preview"));
        assert!(actions.values().all(|a| !a.preview.contains("示例")));
        #[cfg(windows)]
        {
            let path = std::env::current_exe().unwrap().display().to_string();
            let value = json!(format!("app:{path}"));
            assert!(binding(value, &mut actions).is_ok());
        }
    }
    #[test]
    fn reject_unsupported() {
        for action in [
            json!("host:12345678-1234-1234-1234-123456789abc"),
            json!("app:nonexistent.exe"),
            json!("Ctrl+Ctrl"),
            json!(["A", 5001]),
            json!([2]),
            json!("cmd.exe"),
            json!([{"command":"echo test"}]),
            json!("command:echo a\necho b"),
            json!("app:relative.exe"),
        ] {
            assert!(edit(json!({"layers":[{"layer":1,"keys":{"K07":action}}]})).is_err());
        }
        for p in [
            json!({"layers":[{"layer":1,"keys":{"K01":"mute"}}]}),
            json!({"brightness":101}),
            json!({"layers":[{"new":"oops"}]}),
            json!({"layers":[{"layer":1,"enabled":false}]}),
            json!({"reset":true}),
        ] {
            assert!(edit(p).is_err());
        }
    }
}
