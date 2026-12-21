//! Claude Code 接入路径与 Hook 安装状态，独立于键位配置保存。
use crate::claude::{self, HookServer};
use serde::{Deserialize, Serialize};
use std::{fs, io::Write, path::PathBuf};

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct IntegrationStatus {
    pub directory: String,
    pub custom_path: bool,
    pub configured: bool,
    pub error: Option<String>,
    pub notice: Option<String>,
}
#[derive(Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Preferences { directory: Option<PathBuf> }
pub struct Integration {
    home: PathBuf,
    config_dir: PathBuf,
    pub server: Option<HookServer>,
    pub status: IntegrationStatus,
}
impl Integration {
    // 离线启动检查不注册应用回调，也不修改外部配置。
    pub fn offline_check(home: PathBuf, config_dir: PathBuf) -> Self {
        let directory = home.join(".claude").to_string_lossy().into_owned();
        Self { home, config_dir, server: None, status: IntegrationStatus {
            directory, custom_path: false, configured: false, error: None, notice: None,
        }}
    }
    pub fn open(home: PathBuf, config_dir: PathBuf) -> Self {
        let prefs = match fs::read(config_dir.join("claude-integration.json")) {
            Ok(bytes) => serde_json::from_slice::<Preferences>(&bytes).map_err(|_| "接入路径记录无法解析，请重新选择目录".to_string()),
            Err(e) if e.kind()==std::io::ErrorKind::NotFound => Ok(Preferences::default()),
            Err(_) => Err("无法读取接入路径记录，请检查文件权限".into()),
        };
        let directory=prefs.as_ref().ok().and_then(|p|p.directory.clone()).unwrap_or_else(||home.join(".claude"));
        let mut this=Self {home,config_dir,server:None,status:IntegrationStatus {
            directory:directory.to_string_lossy().into_owned(),custom_path:prefs.as_ref().ok().is_some_and(|p|p.directory.is_some()),configured:false,error:None,notice:None,
        }};
        match prefs {
            // 启动时只接入已有配置；创建默认配置必须来自用户的明确启用操作。
            Ok(_) => { let _=this.apply(PathBuf::from(&this.status.directory),this.status.custom_path); }
            Err(error) => this.status.error=Some(error),
        }
        this
    }
    pub fn retry(&mut self, reset_default: bool) -> Result<IntegrationStatus,String> {
        let directory=if reset_default {self.home.join(".claude")} else {PathBuf::from(&self.status.directory)};
        let custom=!reset_default && self.status.custom_path;
        let initialized=!custom && directory==self.home.join(".claude") && self.initialize_default()?;
        let mut status=self.apply(directory,custom)?;
        if initialized {
            status.notice=Some("已启用状态与提醒。请在 Claude 桌面版新建本地 Code 会话，等待真实任务事件。".into());
            self.status=status.clone();
        }
        Ok(status)
    }
    fn initialize_default(&self) -> Result<bool,String> {
        if !self.home.is_absolute() || !self.home.is_dir() {return Err("用户目录不可用，未创建 Claude 配置".into());}
        let directory=self.home.join(".claude");
        let target=directory.join("settings.json");
        // 已有文件（含损坏内容）交给原检测逻辑，不重置、不补写空配置。
        match fs::symlink_metadata(&target) {
            Ok(_)=>return Ok(false),
            Err(e) if e.kind()==std::io::ErrorKind::NotFound=>{},
            Err(_)=>return Err("无法检查 Claude 配置，原文件未修改".into()),
        }
        match fs::symlink_metadata(&directory) {
            Ok(m) if m.file_type().is_symlink() || !m.is_dir()=>return Err("默认配置目录不是普通目录，请选择已有 Claude 配置目录".into()),
            Ok(_)=>{},
            Err(e) if e.kind()==std::io::ErrorKind::NotFound=>fs::create_dir(&directory).map_err(|_|"无法创建 Claude 默认配置目录".to_string())?,
            Err(_)=>return Err("无法访问 Claude 默认配置目录".into()),
        }
        // 原子创建且不覆盖并发写入的配置；后续安装仅增加自有 Hook。
        let mut file=tempfile::NamedTempFile::new_in(&directory).map_err(|_|"无法准备 Claude 配置".to_string())?;
        file.write_all(b"{}\n").map_err(|_|"无法写入 Claude 配置".to_string())?;
        file.as_file().sync_all().map_err(|_|"无法保存 Claude 配置".to_string())?;
        match file.persist_noclobber(target) {
            Ok(_)=>Ok(true),
            Err(e) if e.error.kind()==std::io::ErrorKind::AlreadyExists=>Ok(false),
            Err(_)=>Err("无法创建 Claude 配置，已有文件未覆盖".into()),
        }
    }
    pub fn select(&mut self, directory: PathBuf) -> Result<IntegrationStatus,String> {
        self.apply(directory,true)
    }
    fn apply(&mut self,directory:PathBuf,custom:bool) -> Result<IntegrationStatus,String> {
        // 对错误选择不写配置、不创建 settings.json，也不替换当前有效路径。
        let target=directory.join("settings.json");
        let original=fs::read(&target).map_err(|_|"未找到 Claude Code 配置。请先打开 Claude Code，或选择包含 settings.json 的配置目录。".to_string());
        let result=(|| -> Result<(),String> {
            let original=original.as_ref().map_err(Clone::clone)?;
            if !directory.is_absolute() || !directory.is_dir() {return Err("请选择有效的配置目录".into());}
            let value:serde_json::Value=serde_json::from_slice(original.strip_prefix(&[239,187,191]).unwrap_or(original)).map_err(|_|"settings.json 格式无效，原文件未修改")?;
            claude::prepare_settings(value,"validation ai-micro-companion-claude-hook")?;
            if self.server.is_none() { self.server=Some(HookServer::start(self.config_dir.clone())?); }
            claude::install_at(&directory,&self.config_dir,self.server.as_ref().unwrap())?;
            let installed=fs::read(&target).map_err(|_|"接入后无法读取配置")?;
            let pref_path=self.config_dir.join("claude-integration.json");
            let prefs=Preferences {directory:custom.then(||directory.clone())};
            let same=fs::read(&pref_path).ok().and_then(|b|serde_json::from_slice::<Preferences>(&b).ok()).is_some_and(|p|p.directory==prefs.directory);
            if !same {
                if let Err(error)=claude::write_json(&pref_path,&prefs) {
                    // 保存路径失败时，仅在目标未被其他进程修改的情况下撤销本次 Hook 修改。
                    if fs::read(&target).ok().as_ref()==Some(&installed) {
                        if let Ok(value)=serde_json::from_slice::<serde_json::Value>(original.strip_prefix(&[239,187,191]).unwrap_or(original)) {let _=claude::write_json(&target,&value);}
                    }
                    return Err(format!("无法保存接入路径：{error}"));
                }
            }
            Ok(())
        })();
        match result {
            Ok(()) => {
                let previous=PathBuf::from(&self.status.directory);
                let notice=if previous!=directory && self.status.configured {
                    claude::remove_at(&previous,&self.config_dir).err().map(|_|"新目录已接入，原目录中的 AI Micro Studio Hook 未能清理。".to_string())
                } else {None};
                self.status=IntegrationStatus {directory:directory.to_string_lossy().into_owned(),custom_path:custom,configured:true,error:None,notice};
                Ok(self.status.clone())
            }
            Err(error) => {
                // 当前路径重试失败时更新全局状态；选错其他目录时保留原有可用接入。
                if directory==PathBuf::from(&self.status.directory) || !self.status.configured {
                    self.status.configured=false;
                    self.status.error=Some(error.clone());
                }
                Err(error)
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::{json,Value};
    #[test]
    fn startup_does_not_create_settings_but_explicit_default_enable_does() {
        let temp=tempfile::tempdir().unwrap();
        let home=temp.path().join("home");fs::create_dir(&home).unwrap();
        let mut integration=Integration::open(home.clone(),temp.path().join("companion"));
        assert!(!integration.status.configured);assert!(!home.join(".claude").exists());
        let status=integration.retry(false).unwrap();
        assert!(status.configured);assert!(status.notice.is_some());
        let target=home.join(".claude/settings.json");
        let first=fs::read(&target).unwrap();let value:Value=serde_json::from_slice(&first).unwrap();
        assert_eq!(value.as_object().unwrap().len(),1);assert!(value["hooks"]["UserPromptSubmit"].is_array());
        integration.retry(false).unwrap();assert_eq!(fs::read(target).unwrap(),first);
    }
    #[test]
    fn enable_preserves_existing_settings_and_rejects_damaged_or_disabled_settings() {
        for value in [b"{broken".as_slice(),b"{\"disableAllHooks\":true}".as_slice()] {
            let temp=tempfile::tempdir().unwrap();let home=temp.path().join("home");
            fs::create_dir_all(home.join(".claude")).unwrap();let target=home.join(".claude/settings.json");fs::write(&target,value).unwrap();
            let mut integration=Integration::open(home,temp.path().join("companion"));
            assert!(integration.retry(false).is_err());assert_eq!(fs::read(target).unwrap(),value);
        }
        let temp=tempfile::tempdir().unwrap();let home=temp.path().join("home");
        fs::create_dir_all(home.join(".claude")).unwrap();let target=home.join(".claude/settings.json");
        let original=json!({"model":"keep","env":{"TOKEN":"keep"},"permissions":{"allow":["Read"]},"hooks":{"Stop":[{"hooks":[{"type":"command","command":"third-party-hook"}]}]}});
        fs::write(&target,serde_json::to_vec(&original).unwrap()).unwrap();
        let mut integration=Integration::open(home,temp.path().join("companion"));integration.retry(false).unwrap();
        let actual:Value=serde_json::from_slice(&fs::read(target).unwrap()).unwrap();
        for key in ["model","env","permissions"] {assert_eq!(actual[key],original[key]);}
        assert_eq!(actual["hooks"]["Stop"][0],original["hooks"]["Stop"][0]);
    }
    #[test]
    fn invalid_custom_directory_does_not_create_settings_or_change_active_integration() {
        let temp=tempfile::tempdir().unwrap();let home=temp.path().join("home");fs::create_dir(&home).unwrap();
        let mut integration=Integration::open(home.clone(),temp.path().join("companion"));
        integration.retry(false).unwrap();let previous=fs::read(home.join(".claude/settings.json")).unwrap();
        let wrong=temp.path().join("not-claude");fs::create_dir(&wrong).unwrap();
        assert!(integration.select(wrong.clone()).is_err());assert!(!wrong.join("settings.json").exists());
        assert!(integration.status.configured);assert!(!integration.status.custom_path);
        assert_eq!(fs::read(home.join(".claude/settings.json")).unwrap(),previous);
    }
}
