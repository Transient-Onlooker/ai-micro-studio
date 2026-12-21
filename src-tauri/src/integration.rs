//! WorkBuddy 接入路径与 Hook 安装状态，独立于键位配置保存。
use crate::workbuddy::{self, HookServer};
use serde::{Deserialize, Serialize};
use std::{fs, path::PathBuf};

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
        let directory = home.join(".workbuddy").to_string_lossy().into_owned();
        Self { home, config_dir, server: None, status: IntegrationStatus {
            directory, custom_path: false, configured: false, error: None, notice: None,
        }}
    }
    pub fn open(home: PathBuf, config_dir: PathBuf) -> Self {
        let prefs = match fs::read(config_dir.join("workbuddy-integration.json")) {
            Ok(bytes) => serde_json::from_slice::<Preferences>(&bytes).map_err(|_| "接入路径记录无法解析，请重新选择目录".to_string()),
            Err(e) if e.kind()==std::io::ErrorKind::NotFound => Ok(Preferences::default()),
            Err(_) => Err("无法读取接入路径记录，请检查文件权限".into()),
        };
        let directory=prefs.as_ref().ok().and_then(|p|p.directory.clone()).unwrap_or_else(||home.join(".workbuddy"));
        let mut this=Self {home,config_dir,server:None,status:IntegrationStatus {
            directory:directory.to_string_lossy().into_owned(),custom_path:prefs.as_ref().ok().is_some_and(|p|p.directory.is_some()),configured:false,error:None,notice:None,
        }};
        match prefs {
            Ok(_) => { let _=this.retry(false); }
            Err(error) => this.status.error=Some(error),
        }
        this
    }
    pub fn retry(&mut self, reset_default: bool) -> Result<IntegrationStatus,String> {
        let directory=if reset_default {self.home.join(".workbuddy")} else {PathBuf::from(&self.status.directory)};
        self.apply(directory,!reset_default && self.status.custom_path)
    }
    pub fn select(&mut self, directory: PathBuf) -> Result<IntegrationStatus,String> {
        self.apply(directory,true)
    }
    fn apply(&mut self,directory:PathBuf,custom:bool) -> Result<IntegrationStatus,String> {
        // 对错误选择不写配置、不创建 settings.json，也不替换当前有效路径。
        let target=directory.join("settings.json");
        let original=fs::read(&target).map_err(|_|"未找到 WorkBuddy 配置。请先打开 WorkBuddy，或选择包含 settings.json 的配置目录。".to_string());
        let result=(|| -> Result<(),String> {
            let original=original.as_ref().map_err(Clone::clone)?;
            if !directory.is_absolute() || !directory.is_dir() {return Err("请选择有效的配置目录".into());}
            let value:serde_json::Value=serde_json::from_slice(original.strip_prefix(&[239,187,191]).unwrap_or(original)).map_err(|_|"settings.json 格式无效，原文件未修改")?;
            workbuddy::prepare_settings(value,"validation ai-micro-companion-workbuddy-hook")?;
            if self.server.is_none() { self.server=Some(HookServer::start(self.config_dir.clone())?); }
            workbuddy::install_at(&directory,&self.config_dir,self.server.as_ref().unwrap())?;
            let installed=fs::read(&target).map_err(|_|"接入后无法读取配置")?;
            let pref_path=self.config_dir.join("workbuddy-integration.json");
            let prefs=Preferences {directory:custom.then(||directory.clone())};
            let same=fs::read(&pref_path).ok().and_then(|b|serde_json::from_slice::<Preferences>(&b).ok()).is_some_and(|p|p.directory==prefs.directory);
            if !same {
                if let Err(error)=workbuddy::write_json(&pref_path,&prefs) {
                    // 保存路径失败时，仅在目标未被其他进程修改的情况下撤销本次 Hook 修改。
                    if fs::read(&target).ok().as_ref()==Some(&installed) {
                        if let Ok(value)=serde_json::from_slice::<serde_json::Value>(original.strip_prefix(&[239,187,191]).unwrap_or(original)) {let _=workbuddy::write_json(&target,&value);}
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
                    workbuddy::remove_at(&previous,&self.config_dir).err().map(|_|"新目录已接入，原目录中的 AI Micro Studio Hook 未能清理。".to_string())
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
    #[test] fn missing_default_select_retry_and_restart() {
        let tmp=tempfile::tempdir().unwrap();let home=tmp.path().join("home");let config=tmp.path().join("companion");fs::create_dir_all(&home).unwrap();
        let mut i=Integration::open(home.clone(),config.clone());assert!(!i.status.configured);
        let selected=home.join("自定义配置");fs::create_dir_all(&selected).unwrap();
        assert!(i.select(selected.clone()).is_err());assert!(!selected.join("settings.json").exists());
        fs::write(selected.join("settings.json"),br#"{"custom":"keep","hooks":{"Stop":[{"hooks":[{"command":"third-party"}]}]}}"#).unwrap();
        assert!(i.select(selected.clone()).unwrap().configured);
        let value:serde_json::Value=serde_json::from_slice(&fs::read(selected.join("settings.json")).unwrap()).unwrap();assert_eq!(value["custom"],"keep");assert_eq!(value["hooks"]["Stop"][0]["hooks"][0]["command"],"third-party");
        let before=fs::read(selected.join("settings.json")).unwrap();i.retry(false).unwrap();assert_eq!(before,fs::read(selected.join("settings.json")).unwrap());
        assert!(i.select(home.join("wrong")).is_err());assert!(i.status.configured);assert_eq!(i.status.directory,selected.to_string_lossy());
        drop(i);let i=Integration::open(home,config);assert!(i.status.configured);assert!(i.status.custom_path);assert_eq!(i.status.directory,selected.to_string_lossy());
    }
    #[test] fn invalid_disabled_and_repaired_configuration() {
        let tmp=tempfile::tempdir().unwrap();let dir=tmp.path().join(".workbuddy");fs::create_dir(&dir).unwrap();let file=dir.join("settings.json");
        fs::write(&file,b"invalid").unwrap();let mut i=Integration::open(tmp.path().into(),tmp.path().join("companion"));assert!(!i.status.configured);assert_eq!(fs::read(&file).unwrap(),b"invalid");
        fs::write(&file,br#"{"disableAllHooks":true}"#).unwrap();assert!(i.retry(false).is_err());assert!(i.status.error.as_ref().unwrap().contains("禁用"));
        fs::write(&file,b"{}").unwrap();assert!(i.retry(false).unwrap().configured);assert!(!i.status.custom_path);
    }
    #[test] fn change_path_removes_only_own_hooks_and_returns_to_default() {
        let tmp=tempfile::tempdir().unwrap();let default=tmp.path().join(".workbuddy");let custom=tmp.path().join("custom");
        for p in [&default,&custom] {fs::create_dir(p).unwrap();fs::write(p.join("settings.json"),br#"{"hooks":{"FinalStop":[{"hooks":[{"command":"third-party"}]}]}}"#).unwrap();}
        let mut i=Integration::open(tmp.path().into(),tmp.path().join("companion"));assert!(i.status.configured);
        i.select(custom.clone()).unwrap();assert!(i.status.notice.is_none());
        let old=fs::read_to_string(default.join("settings.json")).unwrap();assert!(old.contains("third-party"));assert!(!old.contains("ai-micro-companion-workbuddy-hook"));
        i.retry(true).unwrap();assert!(!i.status.custom_path);assert!(!fs::read_to_string(custom.join("settings.json")).unwrap().contains("ai-micro-companion-workbuddy-hook"));
    }
    #[test] fn preferences_write_failure_restores_target_and_preserves_active_path() {
        let tmp=tempfile::tempdir().unwrap();let config=tmp.path().join("companion");fs::create_dir_all(config.join("workbuddy-integration.json")).unwrap();
        let dir=tmp.path().join("custom");fs::create_dir(&dir).unwrap();fs::write(dir.join("settings.json"),b"{}").unwrap();
        let mut i=Integration::open(tmp.path().into(),config);assert!(i.select(dir.clone()).is_err());assert!(!i.status.configured);
        assert_eq!(serde_json::from_slice::<serde_json::Value>(&fs::read(dir.join("settings.json")).unwrap()).unwrap(),serde_json::json!({}));
    }
}
