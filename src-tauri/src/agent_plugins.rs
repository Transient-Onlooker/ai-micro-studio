//! 插件随上位机交付；启用 DeepSeek 时按需准备，也保留手动修复，不关闭第三方软件。
use std::sync::atomic::{AtomicBool,Ordering};
static INSTALLING:AtomicBool=AtomicBool::new(false);
struct Busy;
impl Drop for Busy {fn drop(&mut self){INSTALLING.store(false,Ordering::SeqCst);}}
fn lock_installation()->Result<Busy,String>{
    if INSTALLING.swap(true,Ordering::SeqCst){return Err("已有插件正在安装，请等待完成后重试".into());}
    Ok(Busy)
}

#[derive(serde::Serialize)]
pub struct Preparation { installed:bool, message:String }

// 比较实际资源、接入凭据与官方 profile 链接；不能仅凭版本号跳过损坏的安装。
fn deepseek_current(config:&std::path::Path,home:&std::path::Path)->bool{
    let check=||->Option<()> {
        let token=std::fs::read_to_string(config.join("deepseek-bridge-token")).ok()?;
        let token=token.trim();uuid::Uuid::parse_str(token).ok()?;
        let plugin=config.join("plugins/deepseek");
        let profile=home.join(".dsh/profiles/desktop");
        for (name,bytes) in assets("deepseek").ok()? {
            if let Some(name)=name.strip_prefix("plugins/deepseek/") {
                let expected=if name=="client.bundle.js" {
                    std::str::from_utf8(bytes).ok()?.replace("__AI_MICRO_DEEPSEEK_TOKEN__",token).into_bytes()
                }else{bytes.to_vec()};
                if std::fs::read(plugin.join(name)).ok()?!=expected {return None;}
                if std::fs::read(profile.join("node_modules/ai-micro-deepseek").join(name)).ok()?!=expected {return None;}
            }
        }
        if !deepseek_registered(&std::fs::read_to_string(profile.join("cordis.patch.yml")).ok()?) {return None;}
        let package:serde_json::Value=serde_json::from_slice(&std::fs::read(profile.join("package.json")).ok()?).ok()?;
        let target=package["dependencies"]["ai-micro-deepseek"].as_str()?.strip_prefix("link:")?;
        let expected=std::fs::canonicalize(&plugin).ok()?;
        if std::fs::canonicalize(profile.join(target)).ok()?!=expected {return None;}
        Some(())
    };check().is_some()
}

fn ensure_deepseek_with(config:&std::path::Path,home:&std::path::Path,install:impl FnOnce()->Result<String,String>)->Result<Preparation,String>{
    if deepseek_current(config,home){return Ok(Preparation{installed:false,message:String::new()});}
    let message=install()?;
    if !deepseek_current(config,home){return Err("DeepSeek 接入安装未完整完成，请重试启用；也可在接入设置中修复".into());}
    Ok(Preparation{installed:true,message})
}

pub fn ensure_deepseek(config:&std::path::Path,home:&std::path::Path)->Result<Preparation,String>{
    let _busy=lock_installation()?;
    ensure_deepseek_with(config,home,||install_inner("deepseek"))
}

fn assets(agent:&str)->Result<Vec<(&'static str,&'static [u8])>,String>{
    match agent {
        "deepseek"=>Ok(vec![
            ("tools/install.ps1",include_bytes!("../../scripts/install-deepseek-plugin.ps1")),
            ("plugins/deepseek/package.json",include_bytes!("../../plugins/deepseek/package.json")),
            ("plugins/deepseek/index.js",include_bytes!("../../plugins/deepseek/index.js")),
            ("plugins/deepseek/client.js",include_bytes!("../../plugins/deepseek/client.js")),
            ("plugins/deepseek/conversation-scroll.js",include_bytes!("../../plugins/deepseek/conversation-scroll.js")),
            ("plugins/deepseek/question-navigation.js",include_bytes!("../../plugins/deepseek/question-navigation.js")),
            ("plugins/deepseek/client.bundle.js",include_bytes!("../../plugins/deepseek/client.bundle.js")),
        ]),
        "cursor"=>Ok(vec![
            ("tools/install.ps1",include_bytes!("../../scripts/install-cursor-plugin.ps1")),
            ("ai-micro-cursor-0.1.2.vsix",include_bytes!("../../plugins/cursor/ai-micro-cursor.vsix")),
        ]),
        _=>Err("此 Agent 不需要安装配套插件".into()),
    }
}
fn stage(dir:&std::path::Path,agent:&str)->Result<(),String>{
    for (name,bytes) in assets(agent)? {
        let file=dir.join(name);
        std::fs::create_dir_all(file.parent().ok_or("插件包路径无效")?).map_err(|_|"无法准备插件目录")?;
        // Windows PowerShell 5.1 需要 BOM 才能可靠读取脚本中的中文。
        let bytes=if name.ends_with(".ps1") && !bytes.starts_with(&[0xef,0xbb,0xbf]) {
            [vec![0xef,0xbb,0xbf],bytes.to_vec()].concat()
        }else{bytes.to_vec()};
        std::fs::write(file,bytes).map_err(|_|"无法准备插件文件")?;
    }
    Ok(())
}
pub fn install(agent:&str)->Result<String,String>{
    let _=assets(agent)?;
    let _busy=lock_installation()?;
    install_inner(agent)
}
fn install_inner(agent:&str)->Result<String,String>{
    #[cfg(target_os="windows")]
    {
        use std::{os::windows::process::CommandExt,process::{Command,Stdio},time::{Duration,Instant}};
        let dir=tempfile::Builder::new().prefix("ai-micro-plugin-").tempdir().map_err(|_|"无法创建插件安装目录")?;
        stage(dir.path(),agent)?;
        let powershell=std::path::PathBuf::from(std::env::var_os("SystemRoot").ok_or("找不到 Windows 目录")?).join("System32/WindowsPowerShell/v1.0/powershell.exe");
        // 固定脚本与独立参数，安装日志不回显本机连接凭据。
        let mut child=Command::new(powershell).args(["-NoProfile","-NonInteractive","-ExecutionPolicy","Bypass","-File"])
            .arg(dir.path().join("tools/install.ps1")).creation_flags(0x08000000)
            .stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null()).spawn().map_err(|_|"无法启动插件安装")?;
        let began=Instant::now();
        loop {
            match child.try_wait().map_err(|_|"无法读取插件安装结果")? {
                Some(status) if status.success()=>break,
                Some(_)=>return Err("插件安装未完成，请确认对应软件已安装、网络可用，再重试启用或修复接入".into()),
                None if began.elapsed()>Duration::from_secs(120)=>{let _=child.kill();let _=child.wait();return Err("插件安装超时，请稍后重试".into());},
                None=>std::thread::sleep(Duration::from_millis(100)),
            }
        }
        Ok(format!("{} 插件已安装。请保存工作后正常退出并重新打开该软件，再查看会话列表。",if agent=="cursor"{"Cursor"}else{"DeepSeek Harness"}))
    }
    #[cfg(target_os="macos")]
    { macos::install(agent) }
    #[cfg(not(any(target_os="windows",target_os="macos")))]
    { Err("配套插件自动安装当前支持 Windows 和 macOS".into()) }
}

fn deepseek_registered(config:&str)->bool{
    config.lines().any(|line|line.trim().trim_start_matches("- ").strip_prefix("id:").is_some_and(|v|v.trim()=="ai-micro-deepseek"))
}

#[cfg(target_os="macos")]
mod macos {
    use super::*;
    use std::{path::{Path,PathBuf},process::{Command,Stdio},time::{Duration,Instant},os::unix::fs::PermissionsExt};
    fn run(command:&mut Command)->Result<(),String>{
        let mut child=command.stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null()).spawn().map_err(|_|"无法启动官方插件安装命令")?;
        let began=Instant::now();
        loop {
            match child.try_wait().map_err(|_|"无法检查插件安装状态")? {
                Some(status) if status.success()=>return Ok(()),
                Some(_)=>return Err("官方插件安装命令失败，请确认软件已安装并重试".into()),
                None if began.elapsed()>Duration::from_secs(120)=>{let _=child.kill();let _=child.wait();return Err("插件安装超时".into());},
                None=>std::thread::sleep(Duration::from_millis(100)),
            }
        }
    }
    fn app(home:&Path,name:&str,relative:&str)->Result<PathBuf,String>{
        [PathBuf::from("/Applications"),home.join("Applications")].into_iter()
            .map(|p|p.join(format!("{name}.app")).join(relative)).find(|p|p.is_file()).ok_or_else(||format!("请先安装 {name}"))
    }
    pub(super) fn install(agent:&str)->Result<String,String>{
        let home=PathBuf::from(std::env::var_os("HOME").ok_or("找不到用户目录")?);
        let cli=if agent=="cursor"{app(&home,"Cursor","Contents/Resources/app/bin/cursor")?}
            else{app(&home,"DeepSeek Harness","Contents/Resources/runtime/cli/bin/dsh")?};
        let config=home.join("Library/Application Support/cn.diyshare.ai-micro.companion");
        std::fs::create_dir_all(&config).map_err(|_|"无法创建接入目录")?;
        let token_path=config.join(format!("{agent}-bridge-token"));
        let token=match std::fs::read_to_string(&token_path){
            Ok(t)=>{uuid::Uuid::parse_str(t.trim()).map_err(|_|"接入凭据无效，原文件未覆盖")?;t.trim().to_string()},
            Err(e) if e.kind()==std::io::ErrorKind::NotFound=>{
                use std::io::Write;use std::os::unix::fs::OpenOptionsExt;
                let t=uuid::Uuid::new_v4().to_string();
                let mut f=std::fs::OpenOptions::new().write(true).create_new(true).mode(0o600).open(&token_path).map_err(|_|"无法创建接入凭据")?;
                f.write_all(t.as_bytes()).map_err(|_|"无法保存接入凭据")?;t
            },
            Err(_)=>return Err("无法读取接入凭据".into()),
        };
        std::fs::set_permissions(&token_path,std::fs::Permissions::from_mode(0o600)).map_err(|_|"无法保护接入凭据")?;
        let dir=tempfile::Builder::new().prefix("ai-micro-plugin-").tempdir().map_err(|_|"无法创建插件目录")?;
        stage(dir.path(),agent)?;
        if agent=="cursor" {
            run(Command::new(cli).arg("--install-extension").arg(dir.path().join("ai-micro-cursor-0.1.2.vsix")).arg("--force"))?;
        }else{
            let plugin=config.join("plugins/deepseek");
            std::fs::create_dir_all(&plugin).map_err(|_|"无法创建插件目录")?;
            std::fs::set_permissions(&plugin,std::fs::Permissions::from_mode(0o700)).map_err(|_|"无法保护插件目录")?;
            for name in ["package.json","index.js","client.js","client.bundle.js","question-navigation.js","conversation-scroll.js"] {
                let mut data=std::fs::read_to_string(dir.path().join("plugins/deepseek").join(name)).map_err(|_|"插件资源不可用")?;
                if name=="client.bundle.js" {
                    if !data.contains("__AI_MICRO_DEEPSEEK_TOKEN__"){return Err("插件缺少本地接入模板".into());}
                    data=data.replace("__AI_MICRO_DEEPSEEK_TOKEN__",&token);
                }
                std::fs::write(plugin.join(name),data).map_err(|_|"无法写入插件文件")?;
            }
            std::fs::write(plugin.join("connection.js"),format!("export const endpoint='http://127.0.0.1:27941';\nexport const token={};\n",serde_json::to_string(&token).map_err(|_|"接入凭据无效")?)).map_err(|_|"无法写入插件连接配置")?;
            run(Command::new(cli).args(["plugin","--profile","desktop","add"]).arg(&plugin))?;
            let patch=home.join(".dsh/profiles/desktop/cordis.patch.yml");
            let original=std::fs::read_to_string(&patch).map_err(|_|"无法读取 Harness 插件配置")?;
            let registered=deepseek_registered(&original);
            if !registered {
                let meaningful=original.lines().filter(|l|!l.trim().is_empty()&&!l.trim_start().starts_with('#')).collect::<Vec<_>>().join("\n");
                let entry="- insert:\n    - id: ai-micro-deepseek\n      name: ai-micro-deepseek\n";
                let next=if meaningful.trim()=="[]"{entry.into()}else if meaningful.trim_start().starts_with('-'){format!("{original}\n{entry}")}else{return Err("已保留现有配置，请在 Harness 插件页添加 ai-micro-deepseek".into());};
                if std::fs::read_to_string(&patch).ok().as_deref()!=Some(original.as_str()){return Err("Harness 配置已变化，请重试".into());}
                let mut temp=tempfile::NamedTempFile::new_in(patch.parent().ok_or("插件目录无效")?).map_err(|_|"无法保存插件配置")?;
                use std::io::Write;temp.write_all(next.as_bytes()).map_err(|_|"无法保存插件配置")?;
                temp.persist(patch).map_err(|_|"无法保存插件配置")?;
            }
        }
        Ok(format!("{} 插件已安装。请保存工作后正常退出并重新打开该软件，再查看会话列表。",if agent=="cursor"{"Cursor"}else{"DeepSeek Harness"}))
    }
}
#[cfg(test)]mod tests{
    use super::*;
    fn installed_fixture(config:&std::path::Path,home:&std::path::Path){
        let token = &uuid::Uuid::new_v4().to_string();
        let plugin=config.join("plugins/deepseek");
        let profile=home.join(".dsh/profiles/desktop");
        std::fs::create_dir_all(&plugin).unwrap();
        std::fs::create_dir_all(profile.join("node_modules/ai-micro-deepseek")).unwrap();
        std::fs::write(config.join("deepseek-bridge-token"),token).unwrap();
        for (name,bytes) in assets("deepseek").unwrap(){
            if let Some(name)=name.strip_prefix("plugins/deepseek/"){
                let data=String::from_utf8(bytes.to_vec()).unwrap().replace("__AI_MICRO_DEEPSEEK_TOKEN__",token);
                std::fs::write(plugin.join(name),&data).unwrap();
                std::fs::write(profile.join("node_modules/ai-micro-deepseek").join(name),data).unwrap();
            }
        }
        std::fs::write(profile.join("package.json"),serde_json::to_vec(&serde_json::json!({"dependencies":{"ai-micro-deepseek":format!("link:{}",plugin.display())}})).unwrap()).unwrap();
        std::fs::write(profile.join("cordis.patch.yml"),"- insert:\n    - id: ai-micro-deepseek\n      name: ai-micro-deepseek\n").unwrap();
    }
    #[test]fn activation_installs_missing_plugin_once_and_verifies_result(){
        let dir=tempfile::tempdir().unwrap();let config=dir.path().join("config");let home=dir.path().join("home");
        assert!(!deepseek_current(&config,&home));
        let result=ensure_deepseek_with(&config,&home,||{installed_fixture(&config,&home);Ok("请重新打开 DeepSeek".into())}).unwrap();
        assert!(result.installed);
        assert!(!ensure_deepseek_with(&config,&home,||panic!("完整安装不能再次执行安装器")).unwrap().installed);
    }
    #[test]fn activation_rejects_failed_or_incomplete_install_and_can_retry(){
        let dir=tempfile::tempdir().unwrap();let config=dir.path().join("config");let home=dir.path().join("home");
        assert!(ensure_deepseek_with(&config,&home,||Err("安装失败".into())).is_err());
        assert!(ensure_deepseek_with(&config,&home,||Ok("命令结束但未安装".into())).is_err());
        assert!(ensure_deepseek_with(&config,&home,||{installed_fixture(&config,&home);Ok("已安装".into())}).unwrap().installed);
    }
    #[test]fn activation_detects_stale_files_credentials_and_profile_registration(){
        let dir=tempfile::tempdir().unwrap();let config=dir.path().join("config");let home=dir.path().join("home");
        let profile=home.join(".dsh/profiles/desktop");
        for (path,data) in [
            (config.join("plugins/deepseek/client.bundle.js"),"old bundle"),
            (profile.join("node_modules/ai-micro-deepseek/client.bundle.js"),"old loaded module"),
            (config.join("deepseek-bridge-token"),"3396cb6f-8557-4401-b713-b58f8daf3d56"),
            (profile.join("cordis.patch.yml"),"# id: ai-micro-deepseek"),
            (profile.join("package.json"),"{}"),
        ]{
            installed_fixture(&config,&home);assert!(deepseek_current(&config,&home));
            std::fs::write(path,data).unwrap();assert!(!deepseek_current(&config,&home));
        }
    }
    #[test]fn deepseek_repair_recognizes_yaml_list_id(){
        assert!(deepseek_registered("- insert:\n    - id: ai-micro-deepseek\n      name: ai-micro-deepseek\n"));
        assert!(deepseek_registered("  id: ai-micro-deepseek\n"));
        assert!(!deepseek_registered("- id: ai-micro-deepseek-other\n"));
        assert!(!deepseek_registered("# id: ai-micro-deepseek\n"));
    }
    #[test]fn embedded_packages_include_runtime_assets_without_machine_credentials(){
        for agent in ["deepseek","cursor"]{
            let dir=tempfile::tempdir().unwrap();stage(dir.path(),agent).unwrap();
            assert!(std::fs::read(dir.path().join("tools/install.ps1")).unwrap().starts_with(&[0xef,0xbb,0xbf]));
            if agent=="deepseek"{
                let data=std::fs::read_to_string(dir.path().join("plugins/deepseek/client.bundle.js")).unwrap();
                assert!(data.starts_with("window.__ModuleLoader__.load("));assert!(data.contains("__AI_MICRO_DEEPSEEK_TOKEN__"));
                assert!(!dir.path().join("plugins/deepseek/connection.js").exists());
            }else{assert!(std::fs::read(dir.path().join("ai-micro-cursor-0.1.2.vsix")).unwrap().starts_with(b"PK"));}
        }
        assert!(assets("zcode").is_err());assert!(assets("../unknown").is_err());
    }
}
