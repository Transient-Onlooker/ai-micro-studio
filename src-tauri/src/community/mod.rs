//! 合并随 Studio 编译的插件与手动配对的社区 Agent。描述文件本身没有执行权限。
mod bundled;
mod manifest;
pub mod sdk;
pub(crate) use bundled::catalog;
use manifest::*;
pub(crate) use manifest::{valid_id, Manifest};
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

pub(crate) fn external(active: Option<&str>) -> Option<&str> {
    active?.strip_prefix("community-").filter(|id| valid_id(id))
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Profile {
    manifest: Manifest,
    // 缺省值是用户手工登记的外部插件，绝不能因同 ID 的 PR 而切换到本机代码。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    source: Option<Kind>,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    options: Bindings,
    port: u16,
    token: String,
    bindings: Bindings,
    grants: Grants,
    revision: u64,
}
impl Profile {
    fn preset(plugin: &Plugin) -> Self {
        Self {
            manifest: plugin.manifest.clone(),
            source: Some(plugin.studio.runtime),
            revision: 0,
            port: 0,
            token: String::new(),
            grants: Grants::new(),
            bindings: plugin.studio.bindings.clone(),
            options: plugin
                .studio
                .options
                .iter()
                .map(|(k, c)| (k.clone(), c.values[0].clone()))
                .collect(),
        }
    }
    fn initialize(&mut self) -> Result<()> {
        if self.source != Some(Kind::Native) {
            self.port = TcpListener::bind(("127.0.0.1", 0))
                .and_then(|s| s.local_addr())
                .map_err(|_| "无法分配本机端口")?
                .port();
            self.token = uuid::Uuid::new_v4().to_string();
        }
        self.revision = 1;
        self.validate()
    }
    fn plugin(&self) -> Option<&'static Plugin> {
        let kind = self.source?;
        bundled::find(&self.manifest.id).filter(|p| p.studio.runtime == kind)
    }
    fn reconcile(&mut self, plugin: &Plugin) {
        self.manifest = plugin.manifest.clone();
        self.grants.retain(|key| self.manifest.has(key));
        self.bindings.retain(|_, a| self.manifest.has(a));
        self.options = plugin
            .studio
            .options
            .iter()
            .map(|(k, c)| {
                let value = self
                    .options
                    .get(k)
                    .filter(|v| c.values.contains(v))
                    .unwrap_or(&c.values[0]);
                (k.clone(), value.clone())
            })
            .collect();
    }
    fn allows(&self, action: &str) -> bool {
        self.manifest.has(action) && (!SENSITIVE.contains(&action) || self.grants.contains(action))
    }
    fn validate(&self) -> Result<()> {
        self.manifest.validate()?;
        let pairing_ok = if self.source == Some(Kind::Native) {
            self.port == 0 && self.token.is_empty()
        } else {
            self.port >= 1024 && uuid::Uuid::parse_str(&self.token).is_ok()
        };
        if !pairing_ok || self.revision == 0 {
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
    #[serde(skip_serializing_if = "Option::is_none")]
    studio: Option<&'static Studio>,
    options: Bindings,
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
            studio: p.plugin().map(|plugin| &plugin.studio),
            options: p.options.clone(),
            revision: p.revision,
            bindings: p.bindings.clone(),
            grants: p.grants.clone(),
            live: online.is_some(),
            selected: online.and_then(|h| h.selected.clone()),
            slots: std::array::from_fn(|i| online.and_then(|h| h.summary(i))),
            notice: hub
                .filter(|h| p.source == Some(Kind::Native) || h.live())
                .and_then(|h| h.notice.clone()),
        }
    }
}

pub(crate) struct Registry {
    path: PathBuf,
    profiles: Vec<Profile>,
    runtime: Option<Runtime>,
    broken: bool,
    bundled: bool,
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
            bundled: false,
            path,
            profiles: loaded.unwrap_or_default(),
            runtime: None,
        }
    }
    pub(crate) fn with_plugins(mut self) -> Self {
        self.bundled = true;
        // 目录预设使用修订号 0。浏览、添加草稿不创建端口、配对凭据或配置文件。
        for plugin in catalog() {
            if let Some(p) = self
                .profiles
                .iter_mut()
                .find(|p| p.manifest.id == plugin.manifest.id)
            {
                if p.source == Some(plugin.studio.runtime) {
                    p.reconcile(plugin);
                }
            } else {
                self.profiles.push(Profile::preset(plugin));
            }
        }
        self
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
            let saved: Vec<_> = next.iter().filter(|p| p.revision != 0).collect();
            file.write_all(&serde_json::to_vec_pretty(&saved)?)?;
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
        Ok(self
            .profiles
            .iter()
            .filter(|p| p.source.is_none() || p.plugin().is_some())
            .map(|p| self.entry(p))
            .collect())
    }
    pub(crate) fn register(&mut self, manifest: Manifest) -> Result<Entry> {
        manifest.validate()?;
        if self.profiles.iter().filter(|p| p.source.is_none()).count() >= 64 {
            return Err("手动导入的社区 Agent 已达 64 个，请移除不用的项目".into());
        }
        if self.profiles.iter().any(|p| p.manifest.id == manifest.id) {
            return Err("该 Agent 已添加。如需更换，请先停用并移除原项".into());
        }
        let mut p = Profile {
            manifest,
            source: None,
            options: Bindings::new(),
            port: 0,
            token: String::new(),
            bindings: Bindings::new(),
            grants: Grants::new(),
            revision: 0,
        };
        p.initialize()?;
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
        if let Some(plugin) = bundled::find(id).filter(|_| self.bundled) {
            next.push(Profile::preset(plugin));
        }
        self.save(next)
    }
    pub(crate) fn pair(&self, id: &str) -> Result<Pairing> {
        if self.active(id).is_none() {
            return Err("请先切换到这个 Agent 所在层".into());
        }
        let p = self.profile(id)?;
        if p.source == Some(Kind::Native) {
            return Err("随附适配器无需外部配对".into());
        }
        Ok(Pairing {
            agent_id: id.into(),
            port: p.port,
            token: p.token.clone(),
        })
    }
    #[cfg(test)]
    fn configure(
        &mut self,
        id: &str,
        revision: u64,
        bindings: Bindings,
        grants: Grants,
    ) -> Result<Entry> {
        self.configure_with_options(id, revision, bindings, grants, None)
    }
    pub(crate) fn configure_with_options(
        &mut self,
        id: &str,
        revision: u64,
        bindings: Bindings,
        grants: Grants,
        options: Option<Bindings>,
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
        if let Some(values) = options {
            if values.len() != p.options.len()
                || values.iter().any(|(key, v)| {
                    !p.plugin()
                        .and_then(|plugin| plugin.studio.options.get(key))
                        .is_some_and(|c| c.values.contains(v))
                })
            {
                return Err("插件设置选项无效".into());
            }
            p.options = values;
        }
        if revision == 0 {
            p.initialize()?;
        } else {
            p.revision = revision.checked_add(1).ok_or("修订号溢出")?;
        }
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
        let mut initialized = None;
        let next = if let Some(id) = id {
            let mut p = self.profile(id)?.clone();
            if p.source.is_some() && p.plugin().is_none() {
                return Err("插件已移除或不支持当前平台".into());
            }
            if p.revision == 0 {
                p.initialize()?;
                let mut profiles = self.profiles.clone();
                *profiles
                    .iter_mut()
                    .find(|item| item.manifest.id == id)
                    .ok_or("未找到插件")? = p.clone();
                initialized = Some(profiles);
            }
            Some(Runtime::start(p)?)
        } else {
            None
        };
        let saved = commit()?;
        if let Some(profiles) = initialized {
            self.save(profiles)?;
        }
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
