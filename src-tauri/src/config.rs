use serde::{Deserialize, Serialize};
use std::{collections::BTreeMap, fs, io::Write, path::PathBuf};

pub const AGENTS: [&str; 9] = [
    "workbuddy",
    "claude-desktop",
    "claude-cli",
    "codex-cli",
    "zcode", // 仅读取旧设置中的键位，保存时沿用停用项的只读校验。
    "codex-desktop",
    "deepseek",
    "antigravity",
    "cursor",
];
#[cfg(target_os = "windows")]
pub const ENABLED_AGENTS: [&str; 5] = ["workbuddy", "claude-desktop", "codex-desktop", "deepseek", "antigravity"];
#[cfg(target_os = "macos")]
pub const ENABLED_AGENTS: [&str; 4] = ["workbuddy", "claude-desktop", "codex-desktop", "deepseek"];
#[cfg(not(any(target_os="windows", target_os="macos")))]
pub const ENABLED_AGENTS: [&str; 3] = ["workbuddy", "claude-desktop", "codex-desktop"];
#[cfg(target_os = "macos")]
pub const PAUSED_AGENTS: [&str; 2] = ["antigravity", "cursor"];
#[cfg(target_os = "windows")]
pub const PAUSED_AGENTS: [&str; 1] = ["cursor"];
#[cfg(not(any(target_os="windows", target_os="macos")))]
pub const PAUSED_AGENTS: [&str; 3] = ["deepseek", "antigravity", "cursor"];
pub fn require_enabled(agent: &str) -> Result<(), String> {
    if ENABLED_AGENTS.contains(&agent) { Ok(()) } else { Err("该 Agent 暂未开放".into()) }
}
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Binding {
    pub name: String,
    pub action: String,
    pub modifiers: Vec<String>,
    pub key: String,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub extra_keys: Vec<String>,
    #[serde(default = "default_foreground_only")]
    pub foreground_only: bool,
}
fn default_foreground_only() -> bool { true }
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Cues {
    pub brightness: u8,
    pub sound: bool,
    pub completion: bool,
    pub attention: bool,
    pub failure: bool,
    pub visual: bool,
}
impl Default for Cues {
    fn default() -> Self {
        Self {
            brightness: 70,
            sound: true,
            completion: true,
            attention: true,
            failure: false,
            visual: true,
        }
    }
}
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Config {
    pub schema_version: u32,
    pub revision: u64,
    #[serde(default)]
    pub workbuddy_layout_version: u32,
    pub active_agent_id: Option<String>,
    pub bindings: BTreeMap<String, Binding>,
    pub cues: Cues,
    pub theme: String,
}
impl Default for Config {
    fn default() -> Self {
        Self {
            schema_version: 1,
            revision: 0,
            workbuddy_layout_version: 1,
            active_agent_id: None,
            bindings: default_bindings(std::env::consts::OS),
            cues: Cues::default(),
            theme: "light".into(),
        }
    }
}
pub fn default_bindings(platform: &str) -> BTreeMap<String, Binding> {
    let presets: BTreeMap<String, BTreeMap<String, Binding>> =
        serde_json::from_str(include_str!("../../src/default-bindings.json")).expect("内置默认配置格式错误");
    presets.get(if platform == "macos" { "macos" } else { "windows" }).unwrap().clone()
}

// 仅迁移历史发布默认值，名称/修饰键/前台限制等任一自定义均保留。
// 记录完成版本，用户之后主动改回旧快捷键时不再覆盖。
fn migrate_workbuddy_layout(config: &mut Config, platform: &str) -> bool {
    if config.workbuddy_layout_version != 0 { return false; }
    let legacy: Vec<BTreeMap<String, BTreeMap<String, Binding>>> =
        serde_json::from_str(include_str!("../../src/workbuddy-layout-legacy.json"))
            .expect("历史 WorkBuddy 布局格式错误");
    let platform = if platform == "macos" { "macos" } else { "windows" };
    let defaults = default_bindings(platform);
    for snapshot in legacy {
        for (slot, old) in &snapshot[platform] {
            if config.bindings.get(slot) == Some(old) {
                config.bindings.insert(slot.clone(), defaults[slot].clone());
            }
        }
    }
    config.workbuddy_layout_version = 1;
    true
}
pub fn valid_slot(s: &str) -> bool {
    let p: Vec<_> = s.split(':').collect();
    if p.len() != 3 || !AGENTS.contains(&p[0]) {
        return false;
    }
    match p[1] {
        "ENC" => ["cw", "ccw", "press"].contains(&p[2]),
        "JOY" => ["up", "down", "left", "right"].contains(&p[2]),
        "TOUCH" => p[2] == "tap",
        key => (1..=13).any(|i| key == format!("K{i:02}")) && p[2] == "press",
    }
}

impl Config {
    pub fn validate(&self) -> Result<(), String> {
        if self.schema_version != 1 || self.workbuddy_layout_version > 1 {
            return Err("不支持的配置版本，原文件未覆盖".into());
        }
        if self
            .active_agent_id
            .as_ref()
            .is_some_and(|s| !ENABLED_AGENTS.contains(&s.as_str()) && crate::community::external(Some(s)).is_none())
        {
            return Err("该 Agent 暂未开放".into());
        }
        if self.cues.brightness > 100 || !["light", "dark"].contains(&self.theme.as_str()) {
            return Err("设置值无效".into());
        }
        if self.bindings.len() > AGENTS.len()*21 {
            return Err("键位数量超出限制".into());
        }
        for (slot, b) in &self.bindings {
            if slot.split(':').nth(1) == Some("TOUCH") && b.action != "none" {
                return Err("触摸区固定用于蓝牙配置，不能分配快捷键".into());
            }
            if !valid_slot(slot)
                || b.name.chars().count() > 24
                || !["none", "shortcut", "ime-voice", "workbuddy-voice", "scroll-up", "scroll-down", "claude-activate", "claude-approve", "claude-deny", "volume-up", "volume-down", "volume-mute", "media-play-pause", "media-previous", "media-next", "deepseek-approve", "deepseek-deny", "deepseek-cancel"].contains(&b.action.as_str())
            {
                return Err("键位配置无效".into());
            }
            if b.modifiers.len() > 8
                || b.modifiers.iter().enumerate().any(|(i, m)| {
                    crate::protocol::modifier_bit(m).is_none()
                        || b.modifiers[..i].contains(m)
                })
            {
                return Err("修饰键无效".into());
            }
            if b.action == "shortcut" && crate::protocol::report(b).is_none() {
                return Err("请选择修饰键或有效按键；普通按键最多 6 个且不能重复".into());
            }
            if b.action != "shortcut" && !b.extra_keys.is_empty() {
                return Err("此功能不能携带额外按键".into());
            }
            if (b.action.starts_with("volume-") || b.action.starts_with("media-")) && (!b.modifiers.is_empty() || !b.key.is_empty()) {
                return Err("系统媒体控制是独立动作，不能携带普通按键或修饰键".into());
            }
            if b.action.starts_with("scroll-") && (!b.foreground_only || !b.modifiers.is_empty() || !b.key.is_empty()) {
                return Err("滚动仅在目标应用前台生效，不能携带快捷键".into());
            }
            if b.action.starts_with("claude-") && (!slot.starts_with("claude-desktop:") || !b.key.is_empty() || !b.modifiers.is_empty()
                || (b.action!="claude-activate" && (!slot.ends_with(":press") || !b.foreground_only))) {
                return Err("Claude 请求操作只支持前台按键，不能绑定旋转或摇杆".into());
            }
            if b.action.starts_with("deepseek-") && (!slot.starts_with("deepseek:") || !slot.ends_with(":press") || !b.foreground_only || !b.key.is_empty() || !b.modifiers.is_empty()) {return Err("DeepSeek 会话操作只允许前台按键".into());}
            if b.action == "ime-voice" && (!slot.starts_with("claude-desktop:")
                || !slot.ends_with(":press") || !b.foreground_only
                || !b.modifiers.is_empty() || !b.key.is_empty()) {
                return Err("输入法语音只支持 Claude 前台的按键或旋钮按下，使用右 Alt".into());
            }
            if b.action == "workbuddy-voice"
                && (!slot.starts_with("workbuddy:")
                    || !slot.ends_with(":press")
                    || !b.foreground_only
                    || b.modifiers != ["Alt"] || !b.key.is_empty())
            {
                return Err("按住说话仅支持 WorkBuddy 前台的按键或旋钮按下，使用 Alt".into());
            }
        }
        Ok(())
    }
}
pub struct ConfigStore {
    pub config: Config,
    pub path: PathBuf,
}
impl ConfigStore {
    pub fn open(path: PathBuf) -> Result<Self, String> {
        let mut config = match fs::read(&path) {
            Ok(bytes) => serde_json::from_slice::<Config>(&bytes)
                .map_err(|_| "配置无法解析，已保留原文件".to_owned())?,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Config::default(),
            Err(e) => return Err(format!("读取配置失败：{e}")),
        };
        for agent in ["deepseek","antigravity","cursor"] {
            let prefix=format!("{agent}:");
            if !config.bindings.keys().any(|slot|slot.starts_with(&prefix)) {for (slot,binding) in default_bindings(std::env::consts::OS) {if slot.starts_with(&prefix) {config.bindings.insert(slot,binding);}}}
        }
        // 仅更新 Windows 旧默认摇杆的名称；用户修改过名称或快捷键时保留配置。
        if cfg!(target_os = "windows") {
            let defaults = default_bindings("windows");
            for (slot, old_name) in [("workbuddy:JOY:up", "光标上移"), ("workbuddy:JOY:down", "光标下移")] {
                if let Some(binding) = config.bindings.get_mut(slot) {
                    let mut old_default = defaults[slot].clone();
                    old_default.name = old_name.into();
                    if *binding == old_default { binding.name = defaults[slot].name.clone(); }
                }
            }
        }
        // 升级时仅关闭暂停开放的 Agent；绑定、会话槽及其他设置保持原样。
        let paused_active = config.active_agent_id.as_deref().is_some_and(|id| id == "zcode" || PAUSED_AGENTS.contains(&id));
        if paused_active { config.active_agent_id = None; }
        let migrated_layout = migrate_workbuddy_layout(&mut config, std::env::consts::OS);
        config.validate()?;
        let mut store = Self { config, path };
        // 独立记录一次性迁移，保持 settings.json 可由上一版读取。
        #[cfg(target_os = "windows")]
        let marker = store.path.with_extension("deepseek-k11-v2");
        #[cfg(target_os = "macos")]
        let marker = store.path.with_extension("deepseek-k11-mac-v1");
        #[cfg(target_os = "windows")]
        let update_k11 = !marker.try_exists().map_err(|e| e.to_string())?
            && store.upgrade_windows_k11()?;
        #[cfg(target_os = "macos")]
        let update_k11 = !marker.try_exists().map_err(|e| e.to_string())?
            && store.upgrade_macos_k11();
        #[cfg(not(any(target_os = "windows", target_os = "macos")))]
        let update_k11 = false;
        if paused_active || migrated_layout || update_k11 {
            store.save(store.config.clone(), store.config.revision)?;
        }
        #[cfg(any(target_os = "windows", target_os = "macos"))]
        if !marker.exists() {
            if let Some(parent) = marker.parent() { fs::create_dir_all(parent).map_err(|e| e.to_string())?; }
            fs::write(marker, b"1").map_err(|e| e.to_string())?;
        }
        Ok(store)
    }
    #[cfg(any(target_os = "macos", test))]
    fn upgrade_macos_k11(&mut self) -> bool {
        let slot = "deepseek:K11:press";
        let Some(binding) = self.config.bindings.get_mut(slot) else { return false; };
        let defaults = default_bindings("macos");
        let default = &defaults[slot];
        let old_default = Binding { name: "微信输入法语音".into(), ..default.clone() };
        if *binding != old_default { return false; }
        binding.name = default.name.clone();
        true
    }
    #[cfg(target_os = "windows")]
    fn upgrade_windows_k11(&mut self) -> Result<bool, String> {
        let slot = "deepseek:K11:press";
        let Some(binding) = self.config.bindings.get_mut(slot) else { return Ok(false); };
        let legacy_default = match binding.modifiers.as_slice() {
            [key] if key == "Meta" => binding.name == "系统听写" && binding.key == "H",
            [key] if key == "RightAlt" => binding.name == "微信输入法语音" && binding.key.is_empty(),
            _ => false,
        };
        // 旧迁移运行后，用户可能主动恢复了右 Alt 或系统听写。
        let old_default = (binding.name == "微信输入法语音" && binding.modifiers == ["Ctrl", "Meta"] && binding.key.is_empty())
            || (legacy_default && !self.path.with_extension("deepseek-k11-v1").try_exists().map_err(|e| e.to_string())?);
        if old_default && binding.action == "shortcut" && binding.foreground_only && binding.extra_keys.is_empty() {
            *binding = default_bindings("windows")[slot].clone();
            return Ok(true);
        }
        Ok(false)
    }
    // 先校验修订号、再原子替换；写盘失败不发布内存中的新状态。
    pub fn save(&mut self, mut next: Config, expected: u64) -> Result<Config, String> {
        // 兼容缺少新增字段的旧调用方，不允许已完成的迁移标记回退。
        next.workbuddy_layout_version = next.workbuddy_layout_version.max(self.config.workbuddy_layout_version);
        next.validate()?;
        for (slot, binding) in &next.bindings {
            if !ENABLED_AGENTS.contains(&slot.split(':').next().unwrap_or(""))
                && self.config.bindings.get(slot) != Some(binding)
            {
                return Err("该 Agent 配置暂未开放".into());
            }
        }
        for slot in self.config.bindings.keys() {
            if !ENABLED_AGENTS.contains(&slot.split(':').next().unwrap_or(""))
                && !next.bindings.contains_key(slot)
            {
                return Err("停用 Agent 的配置需保留".into());
            }
        }

        if expected != self.config.revision {
            return Err("配置已变化，请重新加载后保存".into());
        }
        next.revision = self.config.revision.checked_add(1).ok_or("修订号溢出")?;
        let parent = self.path.parent().ok_or("配置目录无效")?;
        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
        let mut tmp = tempfile::NamedTempFile::new_in(parent).map_err(|e| e.to_string())?;
        tmp.write_all(&serde_json::to_vec_pretty(&next).map_err(|e| e.to_string())?)
            .map_err(|e| e.to_string())?;
        tmp.as_file().sync_all().map_err(|e| e.to_string())?;
        tmp.persist(&self.path).map_err(|e| e.to_string())?;
        self.config = next.clone();
        Ok(next)
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    fn legacy_layouts() -> Vec<BTreeMap<String, BTreeMap<String, Binding>>> {
        serde_json::from_str(include_str!("../../src/workbuddy-layout-legacy.json")).unwrap()
    }
    #[test]
    fn workbuddy_layout_upgrade_aligns_both_platforms_and_preserves_custom_bindings() {
        for platform in ["windows", "macos"] {
            for snapshot in legacy_layouts() {
                let mut config = Config { bindings: default_bindings(platform), workbuddy_layout_version: 0, ..Config::default() };
                config.bindings.extend(snapshot[platform].clone());
                let other_agent = config.bindings["claude-desktop:K07:press"].clone();
                let mut renamed = config.bindings["workbuddy:K08:press"].clone();
                renamed.name = "我的按键".into();
                config.bindings.insert("workbuddy:K08:press".into(), renamed.clone());
                let mut custom = config.bindings["workbuddy:JOY:left"].clone();
                custom.key = "X".into(); custom.foreground_only = false;
                config.bindings.insert("workbuddy:JOY:left".into(), custom.clone());
                assert!(migrate_workbuddy_layout(&mut config, platform));
                let defaults = default_bindings(platform);
                for slot in snapshot[platform].keys().filter(|s| !["workbuddy:K08:press", "workbuddy:JOY:left"].contains(&s.as_str())) {
                    assert_eq!(config.bindings[slot], defaults[slot], "{platform} {slot}");
                }
                assert_eq!(config.bindings["workbuddy:K08:press"], renamed);
                assert_eq!(config.bindings["workbuddy:JOY:left"], custom);
                assert_eq!(config.bindings["claude-desktop:K07:press"], other_agent);
                config.bindings.insert("workbuddy:K07:press".into(), snapshot[platform]["workbuddy:K07:press"].clone());
                let after = config.clone();
                assert!(!migrate_workbuddy_layout(&mut config, platform));
                assert_eq!(config, after);
            }
        }
    }
    #[test]
    fn old_config_layout_migration_is_saved_once_and_legacy_clients_cannot_reset_it() {
        let dir = tempfile::tempdir().unwrap(); let path = dir.path().join("settings.json");
        let mut old = serde_json::to_value(Config::default()).unwrap();
        old.as_object_mut().unwrap().remove("workbuddyLayoutVersion");
        old["revision"] = 9.into();
        let platform = std::env::consts::OS;
        for (slot, binding) in &legacy_layouts()[0][platform] { old["bindings"][slot] = serde_json::to_value(binding).unwrap(); }
        fs::write(&path, serde_json::to_vec(&old).unwrap()).unwrap();
        let mut store = ConfigStore::open(path.clone()).unwrap();
        assert_eq!(store.config.revision, 10);
        assert_eq!(store.config.workbuddy_layout_version, 1);
        assert_eq!(store.config.bindings["workbuddy:K07:press"], default_bindings(platform)["workbuddy:K07:press"]);
        let bytes = fs::read(&path).unwrap();
        assert_eq!(ConfigStore::open(path.clone()).unwrap().config, store.config);
        assert_eq!(fs::read(&path).unwrap(), bytes);
        let mut next = store.config.clone(); next.workbuddy_layout_version = 0;
        store.save(next, 10).unwrap();
        assert_eq!(store.config.workbuddy_layout_version, 1);
    }
    #[test]
    fn multimedia_presets_round_trip_and_reject_mixed_keyboard_data() {
        let dir=tempfile::tempdir().unwrap();let path=dir.path().join("settings.json");
        let mut store=ConfigStore::open(path.clone()).unwrap();
        for action in ["media-play-pause","media-previous","media-next"] {
            let mut next=store.config.clone();let revision=next.revision;
            let b=next.bindings.get_mut("workbuddy:K10:press").unwrap();
            b.action=action.into();b.key.clear();b.modifiers.clear();b.extra_keys.clear();b.foreground_only=false;
            store.save(next,revision).unwrap();
            assert_eq!(ConfigStore::open(path.clone()).unwrap().config.bindings["workbuddy:K10:press"].action,action);
            let mut invalid=store.config.clone();invalid.bindings.get_mut("workbuddy:K10:press").unwrap().key="A".into();
            assert!(invalid.validate().is_err());
        }
    }
    #[test]
    fn volume_config_persists_without_changing_other_bindings() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("settings.json");
        let mut store = ConfigStore::open(path.clone()).unwrap();
        let original = store.config.clone();
        let mut next = original.clone();
        for (gesture, action) in [("cw", "volume-up"), ("ccw", "volume-down"), ("press", "volume-mute")] {
            let b = next.bindings.get_mut(&format!("workbuddy:ENC:{gesture}")).unwrap();
            b.action = action.into(); b.key.clear(); b.modifiers.clear(); b.extra_keys.clear(); b.foreground_only = false;
        }
        let saved = store.save(next, original.revision).unwrap();
        let loaded = ConfigStore::open(path).unwrap().config;
        assert_eq!(serde_json::to_value(&saved).unwrap(), serde_json::to_value(&loaded).unwrap());
        for (slot, b) in &original.bindings {
            if !slot.starts_with("workbuddy:ENC:") { assert_eq!(&loaded.bindings[slot], b); }
        }
        for field in ["key", "modifier", "extra"] {
            let mut bad = loaded.clone(); let b = bad.bindings.get_mut("workbuddy:ENC:cw").unwrap();
            match field { "key" => b.key="A".into(), "modifier" => b.modifiers.push("Ctrl".into()), _ => b.extra_keys.push("A".into()) }
            assert!(bad.validate().is_err());
        }
    }
    #[test]
    fn custom_shortcuts_accept_sides_modifier_only_and_six_keys_without_changing_old_config() {
        let mut c=Config::default();
        let before=serde_json::to_value(&c).unwrap();
        assert!(!before["bindings"]["workbuddy:ENC:press"].as_object().unwrap().contains_key("extraKeys"));
        assert_eq!(serde_json::to_value(serde_json::from_value::<Config>(before.clone()).unwrap()).unwrap(), before);
        let b=c.bindings.get_mut("workbuddy:K11:press").unwrap();
        b.action="shortcut".into(); b.modifiers=vec!["RightAlt".into()]; b.key.clear();
        c.validate().unwrap();
        c.bindings.get_mut("workbuddy:K11:press").unwrap().modifiers.clear(); assert!(c.validate().is_err());
        let b=c.bindings.get_mut("workbuddy:K11:press").unwrap();
        b.key="Numpad0".into(); b.extra_keys=vec!["A","B","C",";","'"].into_iter().map(String::from).collect();
        c.validate().unwrap();
        c.bindings.get_mut("workbuddy:K11:press").unwrap().extra_keys.push("D".into()); assert!(c.validate().is_err());
        let b=c.bindings.get_mut("workbuddy:K11:press").unwrap(); b.extra_keys=vec!["Numpad0".into()]; assert!(c.validate().is_err());
        let b=c.bindings.get_mut("workbuddy:K11:press").unwrap(); b.extra_keys.clear(); b.modifiers=vec!["RightAlt".into(),"RightAlt".into()]; assert!(c.validate().is_err());
    }
    #[test]
    fn voice_requires_workbuddy_press_and_foreground_and_roundtrips() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("settings.json");
        let mut store = ConfigStore::open(path.clone()).unwrap();
        let original = store.config.clone();
        let voice = original.bindings["workbuddy:K11:press"].clone();
        assert_eq!(voice.action, "workbuddy-voice");
        for slot in ["codex-desktop:K11:press", "workbuddy:ENC:cw", "workbuddy:TOUCH:tap", "workbuddy:JOY:up"] {
            let mut bad = original.clone();
            bad.bindings.insert(slot.into(), voice.clone());
            assert!(bad.validate().is_err());
        }
        let mut bad = original.clone();
        bad.bindings.get_mut("workbuddy:K11:press").unwrap().foreground_only = false;
        assert!(bad.validate().is_err());
        store.save(original, 0).unwrap();
        assert_eq!(ConfigStore::open(path).unwrap().config.bindings["workbuddy:K11:press"], voice);
        assert_eq!(default_bindings("macos")["workbuddy:K11:press"], voice);
    }
    #[test]
    fn ime_voice_rejects_wrong_agent_pulses_and_global_scope() {
        let mut original = Config { bindings: default_bindings("windows"), ..Config::default() };
        // 旧输入法语音仍作为可选功能和已保存配置兼容，不再是 K11 默认。
        let voice = Binding{name:"输入法语音".into(),action:"ime-voice".into(),modifiers:vec![],key:String::new(),extra_keys:vec![],foreground_only:true};
        original.bindings.insert("claude-desktop:K11:press".into(),voice.clone());
        original.validate().unwrap();
        let dir=tempfile::tempdir().unwrap();let path=dir.path().join("settings.json");
        fs::write(&path,serde_json::to_vec(&original).unwrap()).unwrap();
        assert_eq!(ConfigStore::open(path).unwrap().config,original);
        for slot in ["workbuddy:K11:press", "codex-desktop:K11:press", "claude-desktop:ENC:cw", "claude-desktop:JOY:up"] {
            let mut bad=original.clone();bad.bindings.insert(slot.into(),voice.clone());
            assert!(bad.validate().is_err());
        }
        let mut bad=original.clone();
        bad.bindings.get_mut("claude-desktop:K11:press").unwrap().foreground_only=false;
        assert!(bad.validate().is_err());
    }
    #[test]
    fn presets_are_valid_and_cleared_keys_stay_cleared() {
        for platform in ["windows", "macos"] {
            let c = Config { bindings: default_bindings(platform), ..Config::default() };
            c.validate().unwrap();
            let voice=&c.bindings["claude-desktop:K11:press"];
            assert_eq!(voice.action,"shortcut");assert_eq!(voice.key,"D");assert!(voice.foreground_only);
            assert_eq!(voice.modifiers,vec![if platform=="macos" {"Meta"} else {"Ctrl"}]);
            assert_eq!(c.bindings.len(), (ENABLED_AGENTS.len()+PAUSED_AGENTS.len())*21);
            for (slot,b) in &c.bindings {
                assert!(AGENTS.contains(&slot.split(':').next().unwrap()));
                if b.action == "shortcut" { assert!(crate::protocol::report(b).is_some()); }
            }
            assert_eq!(c.bindings["workbuddy:K12:press"].modifiers, vec![if platform=="macos" {"Meta"} else {"Ctrl"}]);
            assert_eq!(c.bindings["workbuddy:K09:press"].key,"Escape");
            assert_eq!(c.bindings["workbuddy:K05:press"].key,"[");
            assert_eq!(c.bindings["workbuddy:K06:press"].key,"]");
            assert_eq!(c.bindings["workbuddy:K07:press"].key,"[");
            assert_eq!(c.bindings["workbuddy:K08:press"].key,"]");
            assert_eq!(c.bindings["workbuddy:K07:press"].modifiers,vec![if platform=="macos" {"Meta"} else {"Ctrl"}]);
            assert_eq!(c.bindings["workbuddy:K08:press"].modifiers,c.bindings["workbuddy:K07:press"].modifiers);
            assert_eq!(c.bindings["workbuddy:K10:press"].key,"Backspace");
            assert!(c.bindings["workbuddy:K09:press"].modifiers.is_empty());
            assert!(c.bindings["workbuddy:K10:press"].modifiers.is_empty());
        }
        let dir=tempfile::tempdir().unwrap();
        let path=dir.path().join("settings.json");
        let mut store=ConfigStore::open(path.clone()).unwrap();
        let mut c=store.config.clone();
        c.bindings.get_mut("workbuddy:K01:press").unwrap().action="none".into();
        store.save(c,0).unwrap();
        assert_eq!(ConfigStore::open(path).unwrap().config.bindings["workbuddy:K01:press"].action,"none");
    }
    #[test]
    fn persistence_conflict_and_corruption() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("config.json");
        let mut s = ConfigStore::open(path.clone()).unwrap();
        let mut c = s.config.clone();
        c.active_agent_id = Some("workbuddy".into());
        s.save(c.clone(), 0).unwrap();
        assert!(s.save(c, 0).is_err());
        assert_eq!(ConfigStore::open(path.clone()).unwrap().config, s.config);
        fs::write(&path, "broken").unwrap();
        assert!(ConfigStore::open(path.clone()).is_err());
        assert_eq!(fs::read_to_string(path).unwrap(), "broken");
    }
    #[test]
    fn rejects_invalid_mapping() {
        let mut c = Config::default();
        c.bindings.get_mut("workbuddy:ENC:cw").unwrap().foreground_only = false;
        assert!(c.validate().is_err());
        c.bindings.get_mut("workbuddy:ENC:cw").unwrap().foreground_only = true;
        c.bindings.get_mut("workbuddy:TOUCH:tap").unwrap().action = "shortcut".into();
        assert!(c.validate().is_err());
        c.bindings.get_mut("workbuddy:TOUCH:tap").unwrap().action = "none".into();
        c.bindings.insert(
            "workbuddy:POWER:press".into(),
            Binding {
                name: "".into(),
                action: "shortcut".into(),
                modifiers: vec![],
                key: "A".into(),
                extra_keys: vec![],
                foreground_only: true,
            },
        );
        assert!(c.validate().is_err());
        assert!(valid_slot("claude-cli:JOY:left"));
        assert!(crate::protocol::key_usage("powershell.exe").is_none());
    }
    #[test]
    fn platform_agents_only_and_profiles_are_isolated() {
        let dir = tempfile::tempdir().unwrap();
        let mut store = ConfigStore::open(dir.path().join("settings.json")).unwrap();
        for agent in ENABLED_AGENTS {
            let mut next = store.config.clone();
            next.active_agent_id = Some(agent.into());
            next.bindings.insert(
                format!("{agent}:K01:press"),
                Binding {
                    name: agent.into(),
                    action: "shortcut".into(),
                    modifiers: vec![],
                    key: "Enter".into(),
                    extra_keys: vec![],
                    foreground_only: true,
                },
            );
            store.save(next, store.config.revision).unwrap();
        }
        assert_eq!(store.config.bindings.len(), (ENABLED_AGENTS.len()+PAUSED_AGENTS.len())*21);
        for agent in ["claude-cli", "codex-cli"].into_iter().chain(PAUSED_AGENTS) {
            let before = store.config.clone();
            let mut next = before.clone();
            next.active_agent_id = Some(agent.into());
            assert!(store.save(next, before.revision).is_err());
            let mut next = before.clone();
            next.bindings.insert(
                format!("{agent}:K01:press"),
                before.bindings.values().next().unwrap().clone(),
            );
            assert!(store.save(next, before.revision).is_err());
            assert_eq!(store.config, before);
        }
    }
    #[test]
    fn retired_zcode_profiles_open_without_reactivating_or_overwriting_bindings() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("settings.json");
        let mut old = Config::default();
        assert!(!old.bindings.keys().any(|slot| slot.starts_with("zcode:")));
        old.active_agent_id = Some("zcode".into());
        let slot = "zcode:K01:press";
        old.bindings.insert(slot.into(), old.bindings["cursor:K01:press"].clone());
        fs::write(&path, serde_json::to_vec(&old).unwrap()).unwrap();
        let mut store = ConfigStore::open(path.clone()).unwrap();
        assert_eq!(store.config.active_agent_id, None);
        assert_eq!(store.config.bindings, old.bindings);
        assert_eq!(ConfigStore::open(path).unwrap().config, store.config);
        let mut edited = store.config.clone();
        edited.bindings.get_mut(slot).unwrap().name = "改名".into();
        assert!(store.save(edited, store.config.revision).is_err());
        assert!(!crate::deepseek::supported("zcode"));
    }
    #[test]
    fn paused_agent_upgrade_preserves_bindings_and_only_deactivates_once() {
        for agent in PAUSED_AGENTS {
            let dir = tempfile::tempdir().unwrap();
            let path = dir.path().join("settings.json");
            let mut before = Config::default();
            before.active_agent_id = Some(agent.into());
            before.revision = 12;
            before.bindings.get_mut(&format!("{agent}:K10:press")).unwrap().name = "我的配置".into();
            fs::write(&path, serde_json::to_vec(&before).unwrap()).unwrap();
            let migrated = ConfigStore::open(path.clone()).unwrap().config;
            assert_eq!(migrated.active_agent_id, None);
            assert_eq!(migrated.bindings, before.bindings);
            assert_eq!(migrated.cues, before.cues);
            assert_eq!(migrated.revision, 13);
            assert_eq!(ConfigStore::open(path).unwrap().config, migrated);
        }
    }
    #[cfg(any(target_os="windows", target_os="macos"))]
    #[test]
    fn deepseek_desktop_restart_keeps_custom_profile_and_active_agent() {
        let dir=tempfile::tempdir().unwrap();
        let path=dir.path().join("settings.json");
        let mut store=ConfigStore::open(path.clone()).unwrap();
        let mut next=store.config.clone();
        next.active_agent_id=Some("deepseek".into());
        next.bindings.get_mut("deepseek:K12:press").unwrap().name="我的新建键".into();
        let saved=store.save(next,store.config.revision).unwrap();
        assert_eq!(ConfigStore::open(path).unwrap().config,saved);
        assert!(require_enabled("deepseek").is_ok());
        for paused in ["cursor","zcode"] {assert!(require_enabled(paused).is_err());}
    }
    #[test]
    fn macos_k11_only_renames_the_old_default() {
        let slot = "deepseek:K11:press";
        let default = default_bindings("macos")[slot].clone();
        let old = Binding { name: "微信输入法语音".into(), ..default.clone() };
        let mut store = ConfigStore { config: Config::default(), path: PathBuf::new() };
        for custom in [
            Binding { name: "我的语音".into(), ..old.clone() },
            Binding { key: "X".into(), ..old.clone() },
            Binding { foreground_only: false, ..old.clone() },
        ] {
            store.config.bindings.insert(slot.into(), custom.clone());
            assert!(!store.upgrade_macos_k11());
            assert_eq!(store.config.bindings[slot], custom);
        }
        store.config.bindings.insert(slot.into(), old);
        assert!(store.upgrade_macos_k11());
        assert_eq!(store.config.bindings[slot], default);
        assert!(!store.upgrade_macos_k11());
    }
    #[cfg(target_os = "windows")]
    #[test]
    fn windows_k11_defaults_migrate_once_and_custom_shortcuts_survive() {
        let slot = "deepseek:K11:press";
        for (name, modifiers, key, migrated_v1, migrate) in [
            ("系统听写", &["Meta"][..], "H", false, true), ("微信输入法语音", &["RightAlt"], "", false, true),
            ("我的听写", &["Meta"], "H", false, false), ("微信输入法语音", &["Ctrl"], "V", false, false),
            ("微信输入法语音", &["RightAlt"], "", true, false), ("微信输入法语音", &["Ctrl", "Meta"], "", true, true),
        ] {
            let dir = tempfile::tempdir().unwrap();
            let path = dir.path().join("settings.json");
            let mut old = Config::default();
            let b = old.bindings.get_mut(slot).unwrap();
            b.name = name.into(); b.modifiers = modifiers.iter().map(|&m| m.to_owned()).collect(); b.key = key.into();
            b.foreground_only = true;
            if migrated_v1 { fs::write(path.with_extension("deepseek-k11-v1"), b"1").unwrap(); }
            fs::write(&path, serde_json::to_vec(&old).unwrap()).unwrap();
            let mut store = ConfigStore::open(path.clone()).unwrap();
            let mut expected = old.clone();
            if migrate {
                expected.bindings.insert(slot.into(), default_bindings("windows")[slot].clone());
                expected.revision += 1;
            }
            assert_eq!(store.config, expected);
            let saved = store.save(old.clone(), store.config.revision).unwrap();
            assert_eq!(ConfigStore::open(path).unwrap().config, saved);
        }
    }
    #[test]
    fn failed_write_keeps_previous_memory() {
        let dir = tempfile::tempdir().unwrap();
        let blocker = dir.path().join("file");
        fs::write(&blocker, "keep").unwrap();
        let mut store = ConfigStore {
            config: Config::default(),
            path: blocker.join("settings.json"),
        };
        let before = store.config.clone();
        let mut next = before.clone();
        next.theme = "dark".into();
        assert!(store.save(next, 0).is_err());
        assert_eq!(store.config, before);
        assert_eq!(fs::read_to_string(blocker).unwrap(), "keep");
    }
}
