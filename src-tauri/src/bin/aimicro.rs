//! Studio 的本地命令行入口。只通过用户目录内的当前会话通信，不接管 HID。
use serde_json::{json, Value};
use std::{
    env, fs,
    io::{Read, Write},
    path::PathBuf,
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};
type Result<T> = std::result::Result<T, String>;
const GUIDE: &str = include_str!("../../../docs/agent/SKILL.md");
const HELP: &str = "AI Micro Studio CLI
aimicro status | connect | get | catalog | volume | sleep
aimicro diagnose | app check
aimicro editor | draft | diff   (editor revision EDIT)
aimicro edit focus N KEY | edit ACTION | edit append TEXT | edit commit
aimicro edit bind N KEY ACTION | edit patch FILE|- | edit macro FILE|-
aimicro edit insert N STEP | edit remove N | edit move FROM TO
aimicro edit brightness|volume|sleep N | edit layer OP ...
aimicro save | discard | undo
All draft writes require --revision EDIT. Actions include Ctrl+S, mute, app:NAME, url:URL, text:TEXT, command:COMMAND, default, off.
aimicro disconnect --revision REV [--dry-run]
aimicro volume preview 0..100 --revision REV [--dry-run]
aimicro layer add codex|workbuddy|claude|office|deepseek|openclaw|community-ID --revision REV [--dry-run]
aimicro layer delete N --revision REV (--dry-run | --confirm-device DEVICE)
aimicro layer switch|default|reset|enable|disable N --revision REV [--dry-run]
aimicro layer move FROM TO --revision REV [--dry-run]
aimicro layer copy|rename|color|mode N VALUE --revision REV [--dry-run]
aimicro export FILE [N]
aimicro import FILE [N] --revision REV (--dry-run | --confirm-device DEVICE)
aimicro bind LAYER KEY ACTION --revision REV [--dry-run]
aimicro brightness 0..100 --revision REV [--dry-run]
aimicro volume 0..100 --revision REV --prefs-revision N [--dry-run]
aimicro sleep 0..120 --revision REV --prefs-revision N [--dry-run] (minutes, 0 = never)
aimicro apply PATCH.json|- --revision REV [--dry-run]
aimicro reset --revision REV (--dry-run | --confirm-device DEVICE)
aimicro firmware check
aimicro firmware install VERSION --revision REV (--dry-run | --confirm-device DEVICE)
aimicro guide | skill install codex|claude
Run get before editing. Output is JSON. See aimicro guide for examples.";
fn home() -> Result<PathBuf> {
    env::var_os(if cfg!(windows) { "USERPROFILE" } else { "HOME" })
        .map(PathBuf::from)
        .ok_or("User home directory not found".into())
}
fn config() -> Result<PathBuf> {
    #[cfg(windows)]
    let base = PathBuf::from(env::var_os("APPDATA").ok_or("APPDATA is not set")?);
    #[cfg(target_os = "macos")]
    let base = home()?.join("Library/Application Support");
    #[cfg(not(any(windows, target_os = "macos")))]
    let base = env::var_os("XDG_CONFIG_HOME")
        .map(PathBuf::from)
        .unwrap_or(home()?.join(".config"));
    Ok(base.join("cn.diyshare.ai-micro.companion"))
}
fn install(target: &str) -> Result<Value> {
    let dir = match target {
        "codex" => env::var_os("CODEX_HOME")
            .map(PathBuf::from)
            .unwrap_or(home()?.join(".codex")),
        "claude" => home()?.join(".claude"),
        _ => return Err("Only codex or claude is supported".into()),
    }
    .join("skills/ai-micro");
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let file = dir.join("SKILL.md");
    fs::File::create_new(&file)
        .and_then(|mut f| f.write_all(GUIDE.as_bytes()))
        .map_err(|e| format!("Did not overwrite existing Skill: {e}"))?;
    Ok(json!({"ok":true,"file":file}))
}
fn step_index(n: &str) -> Result<u8> {
    n.parse::<u8>()
        .ok()
        .filter(|v| (1..=16).contains(v))
        .ok_or_else(|| "Step index must be 1–16".into())
}
fn number(n: &str) -> Result<u8> {
    n.parse::<u8>()
        .ok()
        .filter(|n| (1..=6).contains(n))
        .ok_or("Layer number must be 1–6".into())
}
fn document(file: &str) -> Result<Value> {
    let mut data = Vec::new();
    let reader: Box<dyn Read> = if file == "-" {
        Box::new(std::io::stdin())
    } else {
        Box::new(fs::File::open(file).map_err(|e| e.to_string())?)
    };
    reader
        .take(262145)
        .read_to_end(&mut data)
        .map_err(|e| e.to_string())?;
    if data.len() > 262144 {
        return Err("Config file cannot exceed 256 KiB".into());
    }
    serde_json::from_slice(data.strip_prefix(&[239, 187, 191]).unwrap_or(&data))
        .map_err(|e| e.to_string())
}
fn parse(args: Vec<String>) -> Result<Value> {
    let mut args = args.into_iter();
    let mut confirm = None;
    let (mut words, mut rev, mut prefs, mut dry) = (vec![], None, None, false);
    while let Some(s) = args.next() {
        match s.as_str() {
            "--confirm-device" if confirm.is_none() => {
                confirm = Some(args.next().ok_or("Missing device identifier")?)
            }
            "--revision" if rev.is_none() => rev = Some(args.next().ok_or("Missing --revision")?),
            "--prefs-revision" if prefs.is_none() => {
                prefs = Some(
                    args.next()
                        .ok_or("Missing --prefs-revision")?
                        .parse::<u32>()
                        .map_err(|_| "Invalid --prefs-revision")?,
                )
            }
            "--dry-run" if !dry => dry = true,
            "--json" => (),
            flag if flag.starts_with("--") => return Err(format!("Unknown or duplicate flag {flag}")),
            _ => words.push(s),
        }
    }
    let words: Vec<&str> = words.iter().map(String::as_str).collect();
    if matches!(words.as_slice(), ["editor" | "draft" | "diff"]) {
        if dry || rev.is_some() || prefs.is_some() || confirm.is_some() {
            return Err("Read-only commands do not take extra flags".into());
        }
        return Ok(json!({"cmd":"editor","op":words[0]}));
    }
    if matches!(
        words.as_slice(),
        ["edit", ..] | ["save" | "discard" | "undo"]
    ) {
        if prefs.is_some() || confirm.is_some() {
            return Err("Draft commands only accept --revision".into());
        }
        let revision = rev
            .filter(|v| v.starts_with("edit:"))
            .ok_or("Run `aimicro editor` first to obtain an edit revision (--revision edit:...)")?;
        let mut req = match words.as_slice() {
            [op @ ("save" | "discard" | "undo")] => json!({"op":op}),
            ["edit", "focus", n, key] => json!({"op":"focus","layer":number(n)?,"key":key}),
            ["edit", "commit"] => json!({"op":"commit"}),
            ["edit", "append", value] => json!({"op":"append","value":value}),
            ["edit", op @ ("volume" | "sleep" | "brightness"), v] => {
                json!({"op":op,"value":v.parse::<u8>().map_err(|_|"Enter a non-negative integer")?})
            }
            ["edit", op @ ("macro" | "patch"), file] => json!({"op":op,"value":document(file)?}),
            ["edit", "insert", i, step] => {
                json!({"op":"insert","index":step_index(i)?,"value":step})
            }
            ["edit", "remove", i] => json!({"op":"remove","index":step_index(i)?}),
            ["edit", "move", i, j] => {
                json!({"op":"move","index":step_index(i)?,"to":step_index(j)?})
            }
            ["edit", "layer", "switch", ..] => {
                return Err("Use `edit focus` to select a key, or `layer switch` to switch the active device layer".into())
            }
            ["edit", kind @ ("bind" | "layer"), args @ ..] => {
                let mut nested = vec![kind.to_string()];
                nested.extend(args.iter().map(|s| s.to_string()));
                nested.extend(["--revision".into(), "preview".into(), "--dry-run".into()]);
                let value = parse(nested)?;
                if value["cmd"] == "apply" {
                    json!({"op":"patch","value":value["patch"]})
                } else {
                    json!({"op":"layer","value":value})
                }
            }
            ["edit", action] => json!({"op":"action","value":action}),
            _ => return Err(HELP.into()),
        };
        if dry
            && !matches!(
                req["op"].as_str(),
                Some(
                    "action"
                        | "patch"
                        | "layer"
                        | "macro"
                        | "brightness"
                        | "append"
                        | "insert"
                        | "move"
                        | "remove"
                        | "volume"
                        | "sleep"
                )
            )
        {
            return Err("Dry run is not supported for this operation".into());
        }
        req["cmd"] = json!("editor");
        req["revision"] = json!(revision);
        req["dryRun"] = json!(dry);
        return Ok(req);
    }
    let maintenance = matches!(
        words.as_slice(),
        ["reset"] | ["firmware", "install", _] | ["layer", "delete", _] | ["import", _, ..]
    );
    if maintenance && (dry == confirm.is_some()) {
        return Err("Specify either --dry-run or --confirm-device DEVICE".into());
    }
    if !maintenance && confirm.is_some() {
        return Err("Unexpected --confirm-device".into());
    }
    let cmd = match words.as_slice() {
        ["app", "check"] if rev.is_none() && prefs.is_none() && !dry => {
            return Ok(json!({"cmd":"app-check"}))
        }
        ["disconnect"] => json!({"cmd":"disconnect"}),
        ["volume", "preview", n] => {
            json!({"cmd":"volume-preview","value":n.parse::<u8>().map_err(|_|"Invalid volume")?})
        }
        ["layer", "add", id] => json!({"cmd":"layer","op":"add","preset":id}),
        ["layer", "switch", n] => json!({"cmd":"switch","layer":number(n)?}),
        ["layer", op, n]
            if matches!(*op, "delete" | "default" | "reset" | "enable" | "disable") =>
        {
            json!({"cmd":"layer","op":op,"layer":number(n)?})
        }
        ["layer", "move", n, to] => {
            json!({"cmd":"layer","op":"move","layer":number(n)?,"to":number(to)?})
        }
        ["layer", "copy", n, name] => {
            json!({"cmd":"layer","op":"copy","layer":number(n)?,"name":name})
        }
        ["layer", op, n, v] if matches!(*op, "rename" | "color" | "mode") => {
            let (field, value) = match *op {
                "rename" => ("name", json!(v.trim())),
                "color" => ("color", json!(v)),
                _ => (
                    "sessions",
                    json!(match *v {
                        "sessions" => true,
                        "functions" => false,
                        _ => return Err("Mode must be sessions or functions".into()),
                    }),
                ),
            };
            json!({"cmd":"apply","patch":{"layers":[{"layer":number(n)?,(field):value}]}})
        }
        ["import", file] => json!({"cmd":"import","file":document(file)?}),
        ["import", file, n] => json!({"cmd":"import","file":document(file)?,"layer":number(n)?}),
        ["reset"] => json!({"cmd":"reset","confirm":confirm}),
        ["firmware", "check"] if rev.is_none() && prefs.is_none() && !dry => {
            return Ok(json!({"cmd":"firmware-check"}))
        }
        ["firmware", "install", v] => {
            json!({"cmd":"firmware-install","target":v,"confirm":confirm})
        }
        [verb]
            if matches!(
                *verb,
                "status"
                    | "diagnose"
                    | "connect"
                    | "get"
                    | "catalog"
                    | "volume"
                    | "sleep"
            ) && !dry
                && rev.is_none()
                && prefs.is_none() =>
        {
            return Ok(json!({"cmd":verb}))
        }
        ["sleep", n] => {
            let minutes = n
                .parse::<u8>()
                .ok()
                .filter(|v| *v <= 120)
                .ok_or("Auto-sleep time must be 0–120 minutes (0 = never)")?;
            json!({"cmd":"sleep-set","value":minutes,"prefs":prefs.ok_or("Run `aimicro sleep` first to obtain --prefs-revision")?})
        }
        ["volume", n] => {
            json!({"cmd":"volume-set","value":n.parse::<u8>().map_err(|_|"Invalid volume")?,"prefs":prefs.ok_or("Run `aimicro volume` first to obtain --prefs-revision")?})
        }
        ["brightness", n] => {
            json!({"cmd":"apply","patch":{"brightness":n.parse::<u8>().map_err(|_|"Invalid brightness")?}})
        }
        ["bind", layer, key, action] => {
            let value = if *action == "default" {
                Value::Null
            } else {
                Value::String(action.to_string())
            };
            json!({"cmd":"apply","patch":{"layers":[{"layer":layer.parse::<u8>().map_err(|_|"Invalid layer number")?,"keys":{(*key):value}}]}})
        }
        ["apply", file] => json!({"cmd":"apply","patch":document(file)?}),
        _ => return Err(HELP.into()),
    };
    let mut req = cmd;
    if maintenance {
        req["confirm"] = json!(confirm);
    }
    if prefs.is_some() && req["cmd"] != "volume-set" && req["cmd"] != "sleep-set" {
        return Err("Unexpected --prefs-revision".into());
    }
    req["revision"] = json!(rev.ok_or("Run `aimicro get` first to obtain --revision")?);
    req["dryRun"] = json!(dry);
    Ok(req)
}
fn send(mut req: Value) -> Result<Value> {
    let base = config()?;
    let offline = "Start AI Micro Studio first and make sure Studio and aimicro versions match";
    let session = fs::read_to_string(base.join("cli-session")).map_err(|_| offline)?;
    let session = uuid::Uuid::parse_str(&session).map_err(|_| offline)?;
    let dir = base.join(format!("cli-{session}"));
    let id = uuid::Uuid::new_v4();
    let path = dir.join(format!("{id}.req"));
    let answer = dir.join(format!("{id}.res"));
    req["time"] = json!(SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_err(|_| "System clock error")?
        .as_secs());
    let mut f = tempfile::NamedTempFile::new_in(&dir).map_err(|_| offline)?;
    f.write_all(req.to_string().as_bytes())
        .map_err(|e| e.to_string())?;
    f.persist(&path).map_err(|_| offline)?;
    let timeout = if req["cmd"] == "firmware-install" {
        600
    } else {
        105
    };
    let start = Instant::now();
    loop {
        if let Ok(data) = fs::read(&answer) {
            let _ = fs::remove_file(answer);
            return serde_json::from_slice(&data).map_err(|_| "Invalid response from Studio".into());
        }
        if !dir.exists()
            || (start.elapsed() > Duration::from_secs(5) && fs::remove_file(&path).is_ok())
        {
            return Err(offline.into());
        }
        if start.elapsed() > Duration::from_secs(timeout) {
            return Err("Operation timed out; re-read device state before retrying".into());
        }
        std::thread::sleep(Duration::from_millis(45));
    }
}
// 只由 CLI 处理本地路径，不将文件路径交给常驻进程；不覆盖已有文件。
fn export(args: &[String]) -> Result<Value> {
    if !(2..=3).contains(&args.len()) || args[1].starts_with('-') {
        return Err(HELP.into());
    }
    let layer = args.get(2).map(|n| number(n)).transpose()?;
    let response = send(json!({"cmd":"export","layer":layer}))?;
    if response["ok"] != true {
        return Ok(response);
    }
    let destination = PathBuf::from(&args[1]);
    let bytes = serde_json::to_vec_pretty(&response["file"]).map_err(|e| e.to_string())?;
    let parent = destination
        .parent()
        .filter(|p| !p.as_os_str().is_empty())
        .unwrap_or(std::path::Path::new("."));
    let mut f = tempfile::NamedTempFile::new_in(parent).map_err(|e| e.to_string())?;
    f.write_all(&bytes)
        .and_then(|_| f.as_file().sync_all())
        .map_err(|e| e.to_string())?;
    f.persist_noclobber(&destination)
        .map_err(|e| format!("Unable to create export file (existing files are not overwritten): {e}"))?;
    Ok(
        json!({"ok":true,"kind":response["file"]["kind"],"revision":response["revision"],"path":destination}),
    )
}
fn run() -> Result<Value> {
    let args: Vec<String> = env::args().skip(1).collect();
    match args.first().map(String::as_str) {
        None | Some("help" | "--help" | "-h") => {
            println!("{HELP}");
            std::process::exit(0)
        }
        Some("export") => export(&args),
        Some("--version") => Ok(json!({"ok":true,"version":env!("CARGO_PKG_VERSION")})),
        Some("guide" | "skill") if args.len() == 1 => {
            println!("{GUIDE}");
            std::process::exit(0)
        }
        Some("skill") if args.len() == 3 && args[1] == "install" => install(&args[2]),
        _ => send(parse(args)?),
    }
}
fn main() {
    let result = run().unwrap_or_else(|message| json!({"ok":false,"error":message}));
    println!("{result}");
    if result["ok"] != true {
        std::process::exit(1);
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    fn args(s: &str) -> Result<Value> {
        parse(s.split_whitespace().map(String::from).collect())
    }
    #[test]
    fn editor_commands() {
        assert!(args("save").is_err());
        assert!(args("discard --revision device").is_err());
        assert!(args("undo --revision edit:1 --dry-run").is_err());
        assert_eq!(
            args("edit bind 1 K10:hold command:calc --revision edit:2").unwrap()["value"]["layers"]
                [0]["keys"]["K10:hold"],
            "command:calc"
        );
        assert_eq!(
            args("edit layer move 2 1 --revision edit:2").unwrap()["value"]["op"],
            "move"
        );
        assert_eq!(
            args("edit focus 1 K10 --revision edit:2").unwrap()["key"],
            "K10"
        );
        assert!(args("undo id --revision rev").is_err());
        assert!(args("history").is_err());
        assert_eq!(args("undo --revision edit:1").unwrap()["op"], "undo");
    }
    #[test]
    fn layer_commands() {
        assert!(args("layer delete 3 --revision v").is_err());
        assert_eq!(args("diagnose").unwrap()["cmd"], "diagnose");
        for cmd in [
            "layer delete 3",
            "layer reset 1",
            "layer default 2",
            "layer copy 1 copy",
            "layer move 3 1",
            "layer switch 3",
            "layer enable 2",
            "layer disable 2",
            "layer add office",
            "layer rename 1 Main",
            "layer color 1 #ABCDEF",
            "layer mode 2 functions",
            "disconnect",
            "volume preview 60",
        ] {
            assert!(args(cmd).is_err());
            let r = args(&format!("{cmd} --revision v --dry-run")).unwrap();
            assert_eq!(r["dryRun"], true);
            assert_eq!(r["revision"], "v");
        }
        assert_eq!(
            args("layer delete 3 --revision v --confirm-device id").unwrap()["op"],
            "delete"
        );
        for cmd in [
            "layer delete 0",
            "layer move 1 7",
            "layer mode 2 typo",
            "layer delete 2 3",
        ] {
            assert!(args(&format!("{cmd} --revision v")).is_err());
        }
    }
    #[test]
    fn require_version() {
        assert!(args("bind 1 K07 mute").is_err());
        assert_eq!(args("sleep").unwrap()["cmd"], "sleep");
        assert_eq!(
            args("sleep 0 --revision v --prefs-revision 1").unwrap()["value"],
            0
        );
        assert!(args("sleep 121 --revision v --prefs-revision 1").is_err());
        assert!(args("sleep 15 --revision v").is_err());
        assert!(args("volume 10 --revision v").is_err());
        assert!(args("connect --dry-run").is_err());
    }
    #[test]
    fn maintenance_requires_explicit_target() {
        for cmd in [
            "reset --revision a",
            "firmware install 1 --revision a",
            "reset --revision a --dry-run --confirm-device id",
            "firmware install 1 --revision a --confirm-device",
        ] {
            assert!(args(cmd).is_err(), "{cmd}");
        }
        assert_eq!(
            args("reset --revision a --dry-run").unwrap()["dryRun"],
            true
        );
        assert_eq!(
            args("firmware install 1 --revision a --confirm-device id").unwrap()["target"],
            "1"
        );
    }
    #[test]
    fn binding() {
        let x = args("bind 2 K09:hold Ctrl+C --revision v --dry-run").unwrap();
        assert_eq!(x["patch"]["layers"][0]["keys"]["K09:hold"], "Ctrl+C");
        assert_eq!(x["dryRun"], true);
    }
}
