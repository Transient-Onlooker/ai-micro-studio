//! 沿用官网资格检查、签名镜像和 CDC A/B 升级；不执行 ROM 擦写或跨家族切换。
use crate::{update_transport::Connection, updates};
use base64::{engine::general_purpose::STANDARD, Engine};
use p256::{
    ecdsa::{signature::Verifier, Signature, VerifyingKey},
    pkcs8::DecodePublicKey,
};
use reqwest::blocking::Client;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    io::{Read, Write},
    path::Path,
    time::{Duration, Instant},
};
use tauri::Manager;
const ORIGIN: &str = "https://micro.diyshare.cn";
const KEY_ID: &str = "8e183c18a829ff9f";
const PUBLIC_KEY: &str = "MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAExlAJOZAsXFsyoKzuahU1ucXdsOu/h1Lg6j8QIRwO3dAGuTk3JLOPV+BwytYqj4V/oUjIrY1qVUot548wsMHZXg==";
#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Image {
    pub url: String,
    pub size: u64,
    pub sha256: String,
    pub signature: String,
    pub key_id: String,
}
#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Release {
    pub version: String,
    pub firmware_version: String,
    pub firmware_family: String,
    pub hardware_revision: String,
    pub partition_scheme: String,
    pub update_protocol: String,
    pub published: bool,
    pub available: bool,
    pub channel: String,
    pub notes: String,
    pub image: Image,
}
#[derive(Clone)]
pub struct Candidate {
    pub serial: String,
    pub mac: String,
    pub current: String,
    pub release: Release,
    pub checked: Instant,
}
#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Receipt {
    id: String,
    report_token: String,
    mac: String,
    serial: String,
    target_version: String,
    from_version: String,
    started: u64,
}
fn now() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs()
}
fn running_valid(info: &Value) -> bool {
    info["storageLayoutOk"] == true
        && (info["runningPartition"] == "factory"
            || (info["runningPartition"]
                .as_str()
                .is_some_and(|p| p.starts_with("ota_"))
                && info["rollbackState"] == "valid"))
}
fn client() -> Result<Client, String> {
    Client::builder()
        .connect_timeout(Duration::from_secs(10))
        .timeout(Duration::from_secs(60))
        .redirect(reqwest::redirect::Policy::none())
        .user_agent(concat!("AI-Micro-Companion/", env!("CARGO_PKG_VERSION")))
        .build()
        .map_err(|_| "无法初始化更新连接".into())
}
fn limited(response: reqwest::blocking::Response, max: u64) -> Result<Vec<u8>, String> {
    if !response.status().is_success() {
        let status = response.status();
        let mut bytes = Vec::new();
        let _ = response.take(16384).read_to_end(&mut bytes);
        let value: Value = serde_json::from_slice(&bytes).unwrap_or_default();
        return Err(value["error"]["message"]
            .as_str()
            .map(str::to_owned)
            .unwrap_or_else(|| format!("更新服务暂不可用（{status}）")));
    }
    if response.content_length().is_some_and(|n| n > max) {
        return Err("更新文件超过允许大小".into());
    }
    let mut bytes = Vec::new();
    response
        .take(max + 1)
        .read_to_end(&mut bytes)
        .map_err(|_| "下载中断，请重试")?;
    if bytes.len() as u64 > max {
        return Err("更新文件超过允许大小".into());
    }
    Ok(bytes)
}
fn post(client: &Client, path: &str, body: &Value) -> Result<Value, String> {
    let response = client
        .post(format!("{ORIGIN}/api/factory/updates{path}"))
        .json(body)
        .send()
        .map_err(|_| "无法连接固件更新服务，请检查网络")?;
    serde_json::from_slice(&limited(response, 262144)?).map_err(|_| "更新服务响应无效".into())
}
fn event(client: &Client, receipt: &Receipt, status: &str, extra: Value) -> Result<(), String> {
    let mut body = extra;
    body["reportToken"] = receipt.report_token.clone().into();
    body["status"] = status.into();
    post(client, &format!("/{}/events", receipt.id), &body)?;
    Ok(())
}
fn latest(client: &Client) -> Result<Release, String> {
    let response = client
        .get(format!("{ORIGIN}/firmware/agent/releases.json"))
        .header("Cache-Control", "no-cache")
        .send()
        .map_err(|_| "无法获取固件版本，请检查网络")?;
    let manifest: Value =
        serde_json::from_slice(&limited(response, 1048576)?).map_err(|_| "固件清单无效")?;
    select_release(&manifest)
}
fn select_release(manifest: &Value) -> Result<Release, String> {
    if manifest["schemaVersion"] != 1 {
        return Err("固件清单版本不支持".into());
    }
    let mut candidates = Vec::new();
    for value in manifest["releases"].as_array().ok_or("固件清单缺少版本")? {
        if value["published"] != true
            || value["available"] != true
            || value["channel"] != "stable"
            || value["firmwareFamily"] != "agent"
        {
            continue;
        }
        let r: Release = serde_json::from_value(value.clone()).map_err(|_| "正式固件清单不完整")?;
        let v = semver::Version::parse(&r.version).map_err(|_| "固件版本格式无效")?;
        if !v.pre.is_empty()
            || r.firmware_version != format!("{}-ai-micro-agent", r.version)
            || r.hardware_revision != "AI Micro"
            || r.partition_scheme != "ai-micro-ab-v2"
            || r.update_protocol != "cdc-ab-v1"
        {
            return Err("正式固件清单不兼容".into());
        }
        if !r.image.url.starts_with("/firmware/agent/artifacts/")
            || r.image.url.contains("..")
            || r.image.url.contains(['?', '#', '\\'])
            || r.image.size == 0
            || r.image.size > 4 * 1024 * 1024
            || r.image.key_id != KEY_ID
        {
            return Err("固件资源或签名密钥无效".into());
        }
        candidates.push((v, r));
    }
    candidates.sort_by(|a, b| a.0.cmp(&b.0));
    candidates
        .pop()
        .map(|v| v.1)
        .ok_or("尚无可用的正式通用 Agent 固件".into())
}
fn compatible(info: &Value, release: &Release) -> Result<String, String> {
    let current = info["firmwareVersion"]
        .as_str()
        .ok_or("设备未报告固件版本")?;
    let number = current
        .strip_suffix("-ai-micro-agent")
        .ok_or("当前不是通用 Agent 固件，请先在官网完整安装")?;
    let current_version=semver::Version::parse(number).map_err(|_| "设备固件版本无效")?;
    // 早期宏协议 Agent 也使用 -ai-micro-agent 后缀，不能仅凭名称在线切换到原生融合固件。
    if current_version < semver::Version::new(0,2,0) {
        return Err("旧版通用 Agent 需先通过官网完整安装，再使用上位机在线升级".into());
    }
    if !matches!(
        info["hardwareRevision"].as_str(),
        Some("AI Micro" | "Board3")
    ) || !matches!(
        info["partitionScheme"].as_str(),
        Some("ai-micro-ab-v2" | "board3-ab-v2")
    ) || info["updateProtocol"] != "cdc-ab-v1"
        || info["storageLayoutOk"] != true
        || info["keyId"] != release.image.key_id
        || info["maxImageSize"].as_u64().unwrap_or(0) < release.image.size
        || info["firmwareFamily"] == "macro-keyboard"
    {
        return Err("当前设备不支持保留配置的在线升级，请先使用官网完整安装".into());
    }
    Ok(current.into())
}
fn newer(target: &str, current: &str) -> bool {
    match (
        semver::Version::parse(target),
        semver::Version::parse(current.trim_end_matches("-ai-micro-agent")),
    ) {
        (Ok(a), Ok(b)) => a > b,
        _ => false,
    }
}
fn verify_image(bytes: &[u8], release: &Release) -> Result<(), String> {
    if bytes.len() as u64 != release.image.size
        || format!("{:x}", Sha256::digest(bytes)) != release.image.sha256.to_lowercase()
    {
        return Err("固件大小或 SHA-256 校验失败".into());
    }
    if release.image.key_id != KEY_ID {
        return Err("固件签名密钥不受信任".into());
    }
    let key = VerifyingKey::from_public_key_der(
        &STANDARD.decode(PUBLIC_KEY).map_err(|_| "签名公钥无效")?,
    )
    .map_err(|_| "签名公钥无效")?;
    verify_signature_and_version(bytes, release, &key)
}
fn verify_signature_and_version(
    bytes: &[u8],
    release: &Release,
    key: &VerifyingKey,
) -> Result<(), String> {
    let signature = Signature::from_der(
        &STANDARD
            .decode(&release.image.signature)
            .map_err(|_| "签名格式无效")?,
    )
    .map_err(|_| "签名格式无效")?;
    key.verify(bytes, &signature)
        .map_err(|_| "固件签名校验失败")?;
    // ESP app_desc 中的版本必须与清单一致，不能将别的已签名镜像错配到本次升级。
    if bytes.first() != Some(&0xe9) || bytes.len() < 80 {
        return Err("固件应用头无效".into());
    }
    let version = std::str::from_utf8(&bytes[48..80])
        .map_err(|_| "固件版本无效")?
        .trim_end_matches('\0');
    if version != release.firmware_version {
        return Err("镜像内版本与发布清单不一致".into());
    }
    Ok(())
}
fn receipt_path(app: &tauri::AppHandle) -> Result<std::path::PathBuf, String> {
    Ok(app
        .path()
        .app_config_dir()
        .map_err(|_| "配置目录不可用")?
        .join("firmware-update-pending.json"))
}
fn save_receipt(path: &Path, receipt: &Receipt) -> Result<(), String> {
    let parent = path.parent().ok_or("更新记录目录无效")?;
    std::fs::create_dir_all(parent).map_err(|_| "无法创建更新记录目录")?;
    let mut file = tempfile::NamedTempFile::new_in(parent).map_err(|_| "无法保存更新记录")?;
    file.write_all(&serde_json::to_vec(receipt).map_err(|_| "更新记录无效")?)
        .map_err(|_| "无法保存更新记录")?;
    file.as_file()
        .sync_all()
        .map_err(|_| "无法持久保存更新记录")?;
    file.persist(path).map_err(|_| "无法替换更新记录")?;
    Ok(())
}
fn confirm(
    client: &Client,
    path: &Path,
    serial: &str,
    info: &Value,
    mac: &str,
) -> Result<bool, String> {
    if !path.exists() {
        return Ok(false);
    }
    let receipt: Receipt =
        serde_json::from_slice(&std::fs::read(path).map_err(|_| "无法读取待确认更新")?)
            .map_err(|_| "待确认更新记录损坏，原记录保留")?;
    if receipt.serial != serial || receipt.mac != mac {
        return Ok(false);
    }
    if info["firmwareVersion"] != receipt.target_version
        || !running_valid(info)
        || info["runningPartition"] == "factory"
    {
        return Ok(false);
    }
    let reported = event(client, &receipt, "written", json!({})).and_then(|_| {
        event(
            client,
            &receipt,
            "confirmed",
            json!({"observedMac":mac,"observedVersion":receipt.target_version}),
        )
    });
    if reported.is_ok() {
        std::fs::remove_file(path).map_err(|_| "更新已确认，但本地回执清理失败")?;
    } else if now().saturating_sub(receipt.started) > 86400 {
        // 服务端令牌过期后保留本地确认依据，不能伪造服务器成功回执。
        std::fs::rename(
            path,
            path.with_file_name(format!(
                "firmware-update-{}-confirmed-locally.json",
                receipt.id
            )),
        )
        .map_err(|_| "无法归档本地确认记录")?;
    }
    Ok(true)
}
pub fn check(app: &tauri::AppHandle) -> Result<(), String> {
    let _access = crate::native_keymap::ACCESS
        .try_lock()
        .map_err(|_| "设备配置或更新操作正在进行")?;
    let client = client()?;
    let release = latest(&client)?;
    let mut connection = Connection::open(None)?;
    let (info, mac) = connection.inspect()?;
    let current = compatible(&info, &release)?;
    let receipt = receipt_path(app)?;
    if receipt.exists() {
        if !confirm(&client, &receipt, &connection.serial, &info, &mac)? {
            let previous: Receipt =
                serde_json::from_slice(&std::fs::read(&receipt).map_err(|_| "无法读取更新记录")?)
                    .map_err(|_| "更新记录损坏，原记录保留")?;
            if previous.serial == connection.serial
                && previous.mac == mac
                && current == previous.from_version
                && running_valid(&info)
                && now().saturating_sub(previous.started) > 90
            {
                let _ = event(
                    &client,
                    &previous,
                    "failed",
                    json!({"message":"重连仍运行原版本，本次升级未生效"}),
                );
                // 归档失败记录而非直接丢弃；再次安装仍需用户重新确认。
                let archive = receipt
                    .with_file_name(format!("firmware-update-{}-not-applied.json", previous.id));
                std::fs::rename(&receipt, archive).map_err(|_| "无法归档未生效更新")?;
            } else {
                return Err("上次固件写入尚未通过重启确认，请连接原设备检查运行版本；不会重复写入。若仍运行原版本，请等待 90 秒后重新检查".into());
            }
        }
    }
    let available = newer(&release.version, &current);
    updates::set_firmware(
        app,
        if available { "available" } else { "latest" },
        &current,
        &release.firmware_version,
        &release.notes,
        0,
    );
    *app.state::<updates::Service>()
        .firmware
        .lock()
        .map_err(|_| "更新服务不可用")? = if available {
        Some(Candidate {
            serial: connection.serial,
            mac,
            current,
            release,
            checked: Instant::now(),
        })
    } else {
        None
    };
    Ok(())
}
pub fn install(app: &tauri::AppHandle) -> Result<(), String> {
    let _access = crate::native_keymap::ACCESS
        .try_lock()
        .map_err(|_| "设备配置操作正在进行")?;
    let candidate = app
        .state::<updates::Service>()
        .firmware
        .lock()
        .map_err(|_| "更新服务不可用")?
        .take()
        .ok_or("请先检查固件更新")?;
    if candidate.checked.elapsed() > Duration::from_secs(600) {
        return Err("固件检查已过期，请重新检查后确认".into());
    }
    let client = client()?;
    let release = &candidate.release;
    let mut connection = Connection::open(Some(&candidate.serial))?;
    let (info, mac) = connection.inspect()?;
    if compatible(&info, release)? != candidate.current
        || mac != candidate.mac
        || !newer(&release.version, &candidate.current)
    {
        return Err("设备或版本已变化，请重新检查".into());
    }
    let path = receipt_path(app)?;
    if path.exists() {
        return Err("上次更新仍待确认，请先重新检查设备".into());
    }
    let token = format!(
        "{}{}",
        uuid::Uuid::new_v4().simple(),
        uuid::Uuid::new_v4().simple()
    );
    let request = json!({"mac":mac,"fromVersion":candidate.current,"targetVersion":release.firmware_version,"imageSha256":release.image.sha256,"method":"cdc","requestId":uuid::Uuid::new_v4().to_string(),"reportToken":token});
    let started = post(&client, "/start", &request)?;
    if started["eligibility"]["allowed"] != true {
        return Err(started["eligibility"]["message"]
            .as_str()
            .unwrap_or("此设备暂不允许更新")
            .into());
    }
    let id = started["id"].as_str().ok_or("更新服务未返回有效记录")?;
    uuid::Uuid::parse_str(id).map_err(|_| "更新记录编号无效")?;
    let receipt = Receipt {
        id: id.to_owned(),
        report_token: token,
        mac: mac.clone(),
        serial: candidate.serial.clone(),
        target_version: release.firmware_version.clone(),
        from_version: candidate.current.clone(),
        started: now(),
    };
    let result = (|| -> Result<(), String> {
        updates::firmware_progress(app, "downloading", 0);
        let response = client
            .get(format!("{ORIGIN}/api/factory/updates/download"))
            .query(&[
                ("id", receipt.id.to_string()),
                ("token", receipt.report_token.clone()),
                ("path", release.image.url.clone()),
            ])
            .send()
            .map_err(|_| "固件下载失败，请检查网络")?;
        let bytes = limited(response, release.image.size)?;
        updates::firmware_progress(app, "verifying", 0);
        verify_image(&bytes, release)?;
        event(&client, &receipt, "writing", json!({}))?;
        // 写入开始前落盘；即使电脑中断，也必须先重连确认，不能自动重复刷写。
        save_receipt(&path, &receipt)?;
        updates::firmware_progress(app, "writing", 0);
        connection.write_image(
            release,
            info["hardwareRevision"].as_str().unwrap_or("AI Micro"),
            &bytes,
            |n| updates::firmware_progress(app, "writing", (n * 100 / release.image.size) as u8),
        )?;
        Ok(())
    })();
    if let Err(error) = result {
        if !path.exists() {
            let _ = event(&client, &receipt, "failed", json!({"message":error}));
        }
        // 连接中断时保留回执，供重启回读；下载或校验失败发生在落盘之前。
        return Err(error);
    }
    drop(connection);
    let _ = event(&client, &receipt, "written", json!({}));
    updates::firmware_progress(app, "reconnecting", 100);
    let until = Instant::now() + Duration::from_secs(60);
    while Instant::now() < until {
        std::thread::sleep(Duration::from_secs(2));
        if let Ok(mut next) = Connection::open(Some(&candidate.serial)) {
            if let Ok((info, mac)) = next.inspect() {
                if mac != candidate.mac {
                    return Err("重连的设备身份不同，更新未确认".into());
                }
                if confirm(&client, &path, &next.serial, &info, &mac)? {
                    updates::set_firmware(
                        app,
                        "installed",
                        &release.firmware_version,
                        &release.firmware_version,
                        if path.exists() {
                            "设备重启与运行版本已确认；联网后再次检查可补传更新记录"
                        } else {
                            "设备重启与运行版本已确认"
                        },
                        100,
                    );
                    return Ok(());
                }
            }
        }
    }
    updates::firmware_progress(app, "pending", 100);
    Err("固件已写入，重启确认尚未完成。请保持 USB 连接，稍后点击检查固件更新；不会重复刷写".into())
}
#[cfg(test)]
mod tests {
    use super::*;
    use p256::{
        ecdsa::{signature::Signer, SigningKey},
        elliptic_curve::rand_core::OsRng,
    };

    // 只模拟上位机读取的清单字段，不引用外部固件工程或发布物。
    fn release() -> Release {
        select_release(&json!({
            "schemaVersion": 1,
            "releases": [{
                "version": "0.2.7",
                "firmwareVersion": "0.2.7-ai-micro-agent",
                "firmwareFamily": "agent",
                "hardwareRevision": "AI Micro",
                "partitionScheme": "ai-micro-ab-v2",
                "updateProtocol": "cdc-ab-v1",
                "published": true,
                "available": true,
                "channel": "stable",
                "notes": "离线测试",
                "image": {
                    "url": "/firmware/agent/artifacts/test-only.bin",
                    "size": 128,
                    "sha256": "",
                    "signature": "",
                    "keyId": KEY_ID
                }
            }]
        }))
        .unwrap()
    }
    #[test]
    fn rejects_wrong_device_and_cross_family() {
        let r = release();
        let valid = json!({"firmwareVersion":"0.2.6-ai-micro-agent","hardwareRevision":"AI Micro","partitionScheme":"ai-micro-ab-v2","updateProtocol":"cdc-ab-v1","storageLayoutOk":true,"keyId":KEY_ID,"maxImageSize":4194304});
        assert!(compatible(&valid, &r).is_ok());
        for (key, value) in [
            ("firmwareVersion", json!("0.2.6-ai-micro-macro")),
            ("firmwareVersion", json!("0.1.0-ai-micro-agent")),
            ("storageLayoutOk", json!(false)),
            ("keyId", json!("wrong")),
            ("maxImageSize", json!(1)),
            ("hardwareRevision", json!("other")),
            ("partitionScheme", json!("ai-micro-ab-v1")),
            ("firmwareFamily", json!("macro-keyboard")),
        ] {
            let mut v = valid.clone();
            v[key] = value;
            assert!(compatible(&v, &r).is_err());
        }
        assert!(!newer("0.2.7", "0.2.7-ai-micro-agent"));
        assert!(!newer("0.2.6", "0.2.7-ai-micro-agent"));
        assert!(newer("0.2.8", "0.2.7-ai-micro-agent"));
    }
    #[test]
    fn production_key_matches_published_id() {
        let der = STANDARD.decode(PUBLIC_KEY).unwrap();
        VerifyingKey::from_public_key_der(&der).unwrap();
        assert_eq!(&format!("{:x}", Sha256::digest(&der))[..16], KEY_ID);
    }
    #[test]
    fn synthetic_signed_release_and_tamper() {
        // 仅构造验签所需的头字段和填充字节。测试私钥在内存中随机生成。
        let mut r = release();
        let mut bytes = vec![0; r.image.size as usize];
        bytes[0] = 0xe9;
        bytes[48..48 + r.firmware_version.len()].copy_from_slice(r.firmware_version.as_bytes());
        let signer = SigningKey::random(&mut OsRng);
        let key = signer.verifying_key();
        let signature: Signature = signer.sign(&bytes);
        r.image.signature = STANDARD.encode(signature.to_der().as_bytes());
        r.image.sha256 = format!("{:x}", Sha256::digest(&bytes));
        verify_signature_and_version(&bytes, &r, key).unwrap();
        // 即使声明了官方密钥 ID 且摘要正确，正式验签入口也必须拒绝测试签名。
        assert_eq!(verify_image(&bytes, &r).unwrap_err(), "固件签名校验失败");
        let mut bad = r.clone();
        bad.image.key_id = "untrusted".into();
        assert_eq!(
            verify_image(&bytes, &bad).unwrap_err(),
            "固件签名密钥不受信任"
        );
        let mut changed = bytes.clone();
        changed[100] ^= 1;
        assert_eq!(
            verify_image(&changed, &r).unwrap_err(),
            "固件大小或 SHA-256 校验失败"
        );
        let mut bad = r.clone();
        bad.image.sha256 = format!("{:x}", Sha256::digest(&changed));
        assert_eq!(
            verify_signature_and_version(&changed, &bad, key).unwrap_err(),
            "固件签名校验失败"
        );
        let mut bad = r.clone();
        bad.firmware_version = "0.2.8-ai-micro-agent".into();
        assert_eq!(
            verify_signature_and_version(&bytes, &bad, key).unwrap_err(),
            "镜像内版本与发布清单不一致"
        );
    }
    #[test]
    fn only_valid_boot_counts_as_running() {
        assert!(running_valid(
            &json!({"storageLayoutOk":true,"runningPartition":"ota_1","rollbackState":"valid"})
        ));
        for v in [
            json!({"storageLayoutOk":true,"runningPartition":"ota_1","rollbackState":"pending_verify"}),
            json!({"storageLayoutOk":false,"runningPartition":"ota_1","rollbackState":"valid"}),
            json!({"storageLayoutOk":true}),
        ] {
            assert!(!running_valid(&v));
        }
    }
    #[test]
    #[ignore = "需要独占 USB CDC，仅查询，不写入设备"]
    fn inspect_real_device_read_only() {
        let mut connection = Connection::open(None).unwrap();
        let (info, mac) = connection.inspect().unwrap();
        let r = release();
        compatible(&info, &r).unwrap();
        println!(
            "DEVICE_UPDATE_INSPECTION {}",
            json!({"serial":connection.serial,"mac":mac,"info":info})
        );
    }
}
