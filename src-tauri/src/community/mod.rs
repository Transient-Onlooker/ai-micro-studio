//! 社区 Agent 的登记、逐项授权和本机配对。只读取描述信息，不加载或执行插件代码。
mod hub;
#[cfg(test)]
mod tests;
mod transport;

pub(crate) use hub::Controller;
use hub::Hub;
use serde::{Deserialize, Serialize};
use std::{
    collections::{BTreeMap, BTreeSet},
    fs,
    io::Write,
    net::TcpListener,
    path::{Path, PathBuf},
    sync::Arc,
};
use transport::Runtime;

type Result<T> = std::result::Result<T, String>;
type Bindings = BTreeMap<String, String>;
type Grants = BTreeSet<String>;

const SENSITIVE: &[&str] = &[
    "approve",
    "deny",
    "cancel",
    "send",
    "keyEvents",
    "encoder",
    "joystick",
    "notify",
];
const CAPABILITIES: &[&str] = &[
    "sessions",
    "sessionStatus",
    "openSession",
    "newSession",
    "activate",
];
const BUTTONS: &[&str] = &["K07", "K08", "K09", "K10", "K11", "K12", "K13"];
const ENCODER: &[&str] = &["ENC_CW", "ENC_CCW", "ENC_PRESS"];
const JOYSTICK: &[&str] = &["JOY_UP", "JOY_DOWN", "JOY_LEFT", "JOY_RIGHT"];

pub(crate) fn valid_id(id: &str) -> bool {
    id.len() <= 48
        && id.as_bytes().first().is_some_and(u8::is_ascii_lowercase)
        && id
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
        && !id.starts_with("community-")
        && !crate::config::AGENTS.contains(&id)
        && !["codex", "claude", "community"].contains(&id)
}
pub(crate) fn external(active: Option<&str>) -> Option<&str> {
    active?.strip_prefix("community-").filter(|id| valid_id(id))
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Manifest {
    id: String,
    name: String,
    version: String,
    author: String,
    sdk_version: String,
    capabilities: BTreeMap<String, bool>,
}
impl Manifest {
    fn has(&self, key: &str) -> bool {
        self.capabilities.get(key) == Some(&true)
    }
    fn validate(&self) -> Result<()> {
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
#[derive(Clone, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Profile {
    manifest: Manifest,
    port: u16,
    token: String,
    bindings: Bindings,
    grants: Grants,
    revision: u64,
}
impl Profile {
    fn allows(&self, action: &str) -> bool {
        self.manifest.has(action) && (!SENSITIVE.contains(&action) || self.grants.contains(action))
    }
    fn validate(&self) -> Result<()> {
        self.manifest.validate()?;
        if self.port < 1024 || uuid::Uuid::parse_str(&self.token).is_err() || self.revision == 0 {
            return Err("配对资料损坏，未覆盖原文件".into());
        }
        if self
            .grants
            .iter()
            .any(|k| !SENSITIVE.contains(&k.as_str()) || !self.manifest.has(k))
        {
            return Err("存在未声明的权限".into());
        }
        for (key, action) in &self.bindings {
            let k = key.as_str();
            let raw = if BUTTONS.contains(&k) {
                "keyEvents"
            } else if ENCODER.contains(&k) {
                "encoder"
            } else if JOYSTICK.contains(&k) {
                "joystick"
            } else {
                return Err("不支持该控件".into());
            };
            if (![
                "newSession",
                "activate",
                "approve",
                "deny",
                "cancel",
                "send",
            ]
            .contains(&action.as_str())
                && action != raw)
                || !self.allows(action)
            {
                return Err("请检查动作类型、能力声明和用户授权".into());
            }
        }
        Ok(())
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Pairing {
    agent_id: String,
    port: u16,
    token: String,
}

#[derive(Serialize)]
pub(crate) struct Entry {
    manifest: Manifest,
    revision: u64,
    bindings: Bindings,
    grants: Grants,
    live: bool,
    selected: Option<String>,
    slots: [Option<hub::Summary>; 6],
    notice: Option<String>,
}
impl Entry {
    fn from(p: &Profile, hub: Option<&Hub>) -> Self {
        let online = hub.filter(|h| h.live());
        Self {
            manifest: p.manifest.clone(),
            revision: p.revision,
            bindings: p.bindings.clone(),
            grants: p.grants.clone(),
            live: online.is_some(),
            selected: online.and_then(|h| h.selected.clone()),
            slots: std::array::from_fn(|i| online.and_then(|h| h.summary(i))),
            notice: online.and_then(|h| h.notice.clone()),
        }
    }
}

pub(crate) struct Registry {
    path: PathBuf,
    profiles: Vec<Profile>,
    runtime: Option<Runtime>,
    broken: bool,
}
impl Registry {
    pub(crate) fn open(dir: &Path) -> Self {
        let path = dir.join("community-agents.json");
        let load = || -> Result<Vec<Profile>> {
            if !path.try_exists().map_err(|_| "无法访问注册表")? {
                return Ok(Vec::new());
            }
            let bytes = fs::read(&path).map_err(|_| "无法读取社区 Agent")?;
            let profiles: Vec<Profile> =
                serde_json::from_slice(&bytes).map_err(|_| "无法解析社区 Agent")?;
            let mut ids = BTreeSet::new();
            for profile in &profiles {
                profile.validate()?;
                if !ids.insert(&profile.manifest.id) {
                    return Err("重复的社区 Agent".into());
                }
            }
            Ok(profiles)
        };
        let loaded = load();
        Self {
            broken: loaded.is_err(),
            path,
            profiles: loaded.unwrap_or_default(),
            runtime: None,
        }
    }
    fn writable(&self) -> Result<()> {
        if self.broken {
            return Err("社区 Agent 配置损坏或不可读，原文件已保留，内置 Agent 仍可使用".into());
        }
        Ok(())
    }
    fn profile(&self, id: &str) -> Result<&Profile> {
        self.writable()?;
        self.profiles
            .iter()
            .find(|p| p.manifest.id == id)
            .ok_or_else(|| "请先添加该社区 Agent".into())
    }
    fn save(&mut self, next: Vec<Profile>) -> Result<()> {
        self.writable()?;
        let dir = self.path.parent().ok_or("无效的本地配置目录")?;
        let write = || -> std::io::Result<()> {
            fs::create_dir_all(dir)?;
            let mut file = tempfile::NamedTempFile::new_in(dir)?;
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;
                file.as_file()
                    .set_permissions(fs::Permissions::from_mode(0o600))?;
            }
            file.write_all(&serde_json::to_vec_pretty(&next)?)?;
            file.as_file().sync_all()?;
            file.persist(&self.path).map_err(|e| e.error)?;
            Ok(())
        };
        write().map_err(|_| "无法保存社区 Agent 配置，请检查配置目录权限")?;
        self.profiles = next;
        Ok(())
    }
    fn active(&self, id: &str) -> Option<&Runtime> {
        self.runtime.as_ref().filter(|r| r.id == id)
    }
    fn entry(&self, p: &Profile) -> Entry {
        let h = self.active(&p.manifest.id).and_then(|r| r.hub.lock().ok());
        Entry::from(p, h.as_deref())
    }
    pub(crate) fn list(&self) -> Result<Vec<Entry>> {
        self.writable()?;
        Ok(self.profiles.iter().map(|p| self.entry(p)).collect())
    }
    pub(crate) fn register(&mut self, manifest: Manifest) -> Result<Entry> {
        manifest.validate()?;
        if self.profiles.len() >= 64 {
            return Err("社区 Agent 已达 64 个，请移除不用的项目".into());
        }
        if self.profiles.iter().any(|p| p.manifest.id == manifest.id) {
            return Err("该 Agent 已添加。如需更换，请先停用并移除原项".into());
        }
        let port = TcpListener::bind(("127.0.0.1", 0))
            .and_then(|s| s.local_addr())
            .map_err(|_| "无法分配本机端口")?
            .port();
        let p = Profile {
            manifest,
            port,
            token: uuid::Uuid::new_v4().to_string(),
            bindings: Bindings::new(),
            grants: Grants::new(),
            revision: 1,
        };
        p.validate()?;
        let entry = Entry::from(&p, None);
        let mut next = self.profiles.clone();
        next.push(p);
        self.save(next)?;
        Ok(entry)
    }
    pub(crate) fn remove(&mut self, id: &str) -> Result<()> {
        self.profile(id)?;
        if self.active(id).is_some() {
            return Err("请先停用这个 Agent".into());
        }
        let mut next = self.profiles.clone();
        next.retain(|p| p.manifest.id != id);
        self.save(next)
    }
    pub(crate) fn pair(&self, id: &str) -> Result<Pairing> {
        if self.active(id).is_none() {
            return Err("请先在首页启用这个 Agent".into());
        }
        let p = self.profile(id)?;
        Ok(Pairing {
            agent_id: id.into(),
            port: p.port,
            token: p.token.clone(),
        })
    }
    pub(crate) fn configure(
        &mut self,
        id: &str,
        revision: u64,
        bindings: Bindings,
        grants: Grants,
    ) -> Result<Entry> {
        let p = self.profile(id)?;
        if p.revision != revision {
            return Err("社区配置已变化，请重新打开后再保存".into());
        }
        let mut next = self.profiles.clone();
        let p = next
            .iter_mut()
            .find(|p| p.manifest.id == id)
            .ok_or("该 Agent 已移除")?;
        p.revision = revision.checked_add(1).ok_or("修订号溢出")?;
        p.bindings = bindings;
        p.grants = grants;
        p.validate()?;
        let p = p.clone();
        let shared = self.active(id).map(|r| r.hub.clone());
        let mut guard = shared
            .as_ref()
            .map(|h| h.lock().map_err(|_| "社区服务繁忙"))
            .transpose()?;
        self.save(next)?;
        if let Some(h) = guard.as_mut() {
            h.reconfigure(p.clone());
        }
        Ok(Entry::from(&p, guard.as_deref()))
    }
    // 先预留端口，再提交主配置。任何一步失败，原 Agent 仍然有效。
    pub(crate) fn switch<T>(
        &mut self,
        active: Option<&str>,
        commit: impl FnOnce() -> Result<T>,
    ) -> Result<T> {
        let id = external(active);
        if active.is_some_and(|s| s.starts_with("community-")) && id.is_none() {
            return Err("社区 Agent 标识无效".into());
        }
        if id == self.runtime.as_ref().map(|r| r.id.as_str()) {
            return commit();
        }
        let next = id
            .map(|id| Runtime::start(self.profile(id)?.clone()))
            .transpose()?;
        let saved = commit()?;
        self.runtime = next;
        if let Some(r) = &self.runtime {
            r.activate();
        }
        Ok(saved)
    }
    pub(crate) fn controller(&self, id: &str) -> Option<Controller> {
        self.active(id).map(|r| Controller::new(Arc::clone(&r.hub)))
    }
}
