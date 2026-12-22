//! 构建和运行时使用相同的清单、命名与权限规则。
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

pub(crate) const SENSITIVE: &[&str] = &[
    "approve",
    "deny",
    "cancel",
    "send",
    "keyEvents",
    "encoder",
    "joystick",
    "notify",
];
pub(crate) const CAPABILITIES: &[&str] = &[
    "sessions",
    "sessionStatus",
    "openSession",
    "newSession",
    "activate",
];
pub(crate) const BUTTONS: &[&str] = &["K07", "K08", "K09", "K10", "K11", "K12", "K13"];
pub(crate) const ENCODER: &[&str] = &["ENC_CW", "ENC_CCW", "ENC_PRESS"];
pub(crate) const JOYSTICK: &[&str] = &["JOY_UP", "JOY_DOWN", "JOY_LEFT", "JOY_RIGHT"];

pub(crate) fn valid_id(id: &str) -> bool {
    id.len() <= 48
        && id.as_bytes().first().is_some_and(u8::is_ascii_lowercase)
        && id
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
        && !id.starts_with("community-")
        && !crate::agent_ids::AGENTS.contains(&id)
        && !["codex", "claude", "community"].contains(&id)
}
#[derive(Clone, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Manifest {
    pub(crate) id: String,
    pub(crate) name: String,
    pub(crate) version: String,
    pub(crate) author: String,
    pub(crate) sdk_version: String,
    pub(crate) capabilities: BTreeMap<String, bool>,
}
impl Manifest {
    pub(crate) fn has(&self, key: &str) -> bool {
        self.capabilities.get(key) == Some(&true)
    }
    pub(crate) fn validate(&self) -> Result<(), String> {
        if !valid_id(&self.id) {
            return Err("Agent ID 无效或与内置名称冲突".into());
        }
        for value in [&self.name, &self.author] {
            if value.is_empty()
                || value.trim() != value
                || value.chars().count() > 64
                || value.chars().any(|c| {
                    c.is_control() || matches!(c,'\u{202a}'..='\u{202e}'|'\u{2066}'..='\u{2069}')
                })
            {
                return Err("名称和作者需为 1 到 64 个字符，不能含控制字符或首尾空格".into());
            }
        }
        if self.sdk_version != "0.2"
            || self.version.len() > 64
            || semver::Version::parse(&self.version).is_err()
        {
            return Err("请使用 SDK 0.2 描述文件和有效版本号".into());
        }
        if !self.has("sessions")
            || self
                .capabilities
                .keys()
                .any(|k| !SENSITIVE.contains(&k.as_str()) && !CAPABILITIES.contains(&k.as_str()))
        {
            return Err("缺少会话能力或声明了未知能力".into());
        }
        Ok(())
    }
}

#[derive(Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub(crate) enum Kind {
    #[default]
    External,
    Native,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Choice {
    pub label: String,
    pub values: Vec<String>,
}

#[derive(Clone, Default, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Studio {
    pub runtime: Kind,
    pub platforms: Vec<String>,
    pub color: Option<String>,
    pub symbol: Option<String>,
    pub setup: Option<String>,
    pub bindings: BTreeMap<String, String>,
    pub options: BTreeMap<String, Choice>,
}

#[derive(Clone, Serialize, Deserialize)]
pub(crate) struct Plugin {
    pub manifest: Manifest,
    pub studio: Studio,
}

impl Plugin {
    #[allow(dead_code)] // 构建脚本和测试共用，发布程序只消费预检后的清单。
    pub(crate) fn validate(&self) -> Result<(), String> {
        self.manifest.validate()?;
        let s = &self.studio;
        if s.platforms
            .iter()
            .any(|p| !matches!(p.as_str(), "windows" | "macos" | "linux"))
        {
            return Err("platforms 仅支持 windows、macos、linux".into());
        }
        if s.color.as_ref().is_some_and(|c| {
            c.len() != 7 || !c.starts_with('#') || !c[1..].bytes().all(|b| b.is_ascii_hexdigit())
        }) {
            return Err("color 需要 #RRGGBB".into());
        }
        let text = |v: &str, n| {
            !v.trim().is_empty() && v.chars().count() <= n && !v.chars().any(char::is_control)
        };
        if s.symbol.as_ref().is_some_and(|v| !text(v, 3))
            || s.setup.as_ref().is_some_and(|v| !text(v, 400))
        {
            return Err("symbol 最多 3 个字符，setup 最多 400 个字符".into());
        }
        for (key, action) in &s.bindings {
            if ![BUTTONS, ENCODER, JOYSTICK]
                .iter()
                .any(|group| group.contains(&key.as_str()))
                || !matches!(action.as_str(), "newSession" | "activate")
                || !self.manifest.has(action)
            {
                return Err(format!(
                    "默认键位 {key} 只能绑定已声明的 newSession 或 activate"
                ));
            }
        }
        if !s.options.is_empty() && s.runtime != Kind::Native {
            return Err("自定义选项只适用于 native 适配器".into());
        }
        if s.options.len() > 16
            || s.options.iter().any(|(key, c)| {
                !valid_id(key)
                    || !text(&c.label, 48)
                    || !(1..=32).contains(&c.values.len())
                    || c.values.iter().any(|v| !text(v, 64))
                    || c.values
                        .iter()
                        .collect::<std::collections::BTreeSet<_>>()
                        .len()
                        != c.values.len()
            })
        {
            return Err("选项名称或取值不合法，请核对 options".into());
        }
        Ok(())
    }
}
