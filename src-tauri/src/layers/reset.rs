//! 只有 USB 串口能执行出厂恢复。重启后同时核对串口身份、配对记录和新 HID 布局。
use super::{Layout, Result, Service, Snapshot};
use crate::{
    native_keymap::ACCESS,
    update_transport::{normalize_mac, Connection},
};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::{
    sync::atomic::Ordering,
    time::{Duration, Instant},
};
use tauri::Manager;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ResetTarget {
    id: String,
    firmware: String,
    partition: String,
    generation: u64,
}

fn identity(info: &Value, state: &Value, serial: &str, generation: u64) -> Result<ResetTarget> {
    let firmware = info["firmwareVersion"].as_str().unwrap_or("");
    let partition = info["runningPartition"].as_str().unwrap_or("");
    if !crate::release_version::layered_firmware(firmware) || info["hardwareRevision"] != "AI Micro"
        || info["partitionScheme"] != "ai-micro-ab-v2"
        || info["factoryResetSupported"] != true
        || info["storageLayoutOk"] != true
        || !(partition == "factory"
            || (matches!(partition, "ota_0" | "ota_1") && info["rollbackState"] == "valid"))
        || state["firmware"] != firmware
        || state["base_mac_valid"] != true
    {
        return Err("当前设备或固件状态不支持恢复出厂设置。".into());
    }
    let mac = normalize_mac(state["base_mac"].as_str().unwrap_or(""))?;
    if !format!("AMK3-{}", mac.replace(':', "")).eq_ignore_ascii_case(serial) {
        return Err("USB 序列号与设备身份不匹配。".into());
    }
    Ok(ResetTarget {
        id: serial.into(),
        firmware: firmware.into(),
        partition: partition.into(),
        generation,
    })
}
fn inspect(c: &mut Connection, generation: u64) -> Result<(ResetTarget, Value)> {
    let info = c.query("UPDATE_INFO", &["CMUPDATE_INFO\t"])?;
    let state = c.query("STATUS", &["CMSTATE\t", "CMSTATE "])?;
    Ok((identity(&info, &state, &c.serial, generation)?, state))
}
fn ready(service: &Service) -> Result<Snapshot> {
    let current = service.get()?;
    if !current.connected || service.paused() || crate::updates::is_busy() {
        return Err("请确认 USB 已连接且设备未在更新。".into());
    }
    Ok(current)
}
fn verified(before: &ResetTarget, after: &ResetTarget, state: &Value, view: &Snapshot) -> bool {
    before == after
        && state["ble_bond_count"] == 0
        && view.factory_empty
        && view.connected
        && view.generation != before.generation
        && view.layer == 1
        && view.layout == Layout::default()
}
#[tauri::command]
pub async fn prepare_factory_reset(app: tauri::AppHandle) -> Result<ResetTarget> {
    tauri::async_runtime::spawn_blocking(move || {
        let service = app.state::<Service>();
        let _access = ACCESS.try_lock().map_err(|_| "设备正忙，请稍后重试。")?;
        let current = ready(&service)?;
        let mut c = Connection::open(None)?;
        Ok(inspect(&mut c, current.generation)?.0)
    })
    .await
    .map_err(|_| "读取设备失败")?
}

// 串口可能在键盘重启时先断开。只有明确拒绝才提前结束，超时或断开继续等新连接。
fn send_once_and_verify(
    send: impl FnOnce() -> Result<Value>,
    check: impl FnOnce() -> Result<bool>,
) -> Result<bool> {
    if let Ok(reply) = send() {
        if reply["accepted"] != true {
            return Err("键盘未接受恢复请求，设置未更改。".into());
        }
    }
    check()
}

fn wait_for_defaults(
    app: &tauri::AppHandle,
    service: &Service,
    target: &ResetTarget,
    seconds: u64,
) -> Result<bool> {
    let deadline = Instant::now() + Duration::from_secs(seconds);
    while Instant::now() < deadline {
        let view = service.get()?;
        if view.connected && view.generation != target.generation && view.factory_empty {
            if let Ok(mut port) = Connection::open(Some(&target.id)) {
                if let Ok((after, state)) = inspect(&mut port, target.generation) {
                    if verified(target, &after, &state, &view)
                        && crate::device_volume::read_locked(&mut port)
                            .is_ok_and(|prefs| prefs.revision == 0)
                        && service.live(view.epoch, view.generation)
                    {
                        service.for_editor(app)?;
                        return Ok(true);
                    }
                }
            }
        }
        std::thread::sleep(Duration::from_millis(400));
    }
    Ok(false)
}

fn reset(app: &tauri::AppHandle, service: &Service, target: ResetTarget) -> Result<bool> {
    let _access = ACCESS.try_lock().map_err(|_| "设备正忙，请稍后重试。")?;
    let mut c = Connection::open(Some(&target.id))?;
    let (before, _) = inspect(&mut c, ready(service)?.generation)?;
    if before != target || ready(service)?.generation != target.generation {
        return Err("设备或布局已变化，请重新确认。".into());
    }
    send_once_and_verify(
        move || {
            c.query(
                "FACTORY_RESET\tERASE_ALL_SETTINGS",
                &["CMFACTORY_RESET_READY\t", "CMFACTORY_RESET_ERROR\t"],
            )
        },
        || wait_for_defaults(app, service, &target, 20),
    )
}

// 超时后的“重新检查”没有写入路径。
#[tauri::command]
pub async fn check_factory_reset(app: tauri::AppHandle, target: ResetTarget) -> Result<bool> {
    tauri::async_runtime::spawn_blocking(move || {
        let service = app.state::<Service>();
        let _access = ACCESS.try_lock().map_err(|_| "设备正忙，请稍后重试。")?;
        wait_for_defaults(&app, &service, &target, 5)
    })
    .await
    .map_err(|_| "暂时无法读取键盘设置。")?
}
#[tauri::command]
pub async fn confirm_factory_reset(app: tauri::AppHandle, target: ResetTarget) -> Result<bool> {
    tauri::async_runtime::spawn_blocking(move || {
        let service = app.state::<Service>();
        if service.busy.swap(true, Ordering::AcqRel) {
            return Err("设备正忙，请稍后重试。".into());
        }
        let result = reset(&app, &service, target);
        service.busy.store(false, Ordering::Release);
        result
    })
    .await
    .map_err(|_| "操作中断，请重新连接核对键盘状态。")?
}
#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    #[test]
    fn lost_reply_still_checks_defaults_once() {
        let mut sends = 0;
        assert!(send_once_and_verify(
            || {
                sends += 1;
                Err("USB 连接中断".into())
            },
            || Ok(true)
        )
        .unwrap());
        assert_eq!(sends, 1);
        assert!(!send_once_and_verify(|| Ok(json!({"accepted":true})), || Ok(false)).unwrap());
        assert!(send_once_and_verify(
            || Ok(json!({"message":"Confirmation required"})),
            || panic!("已拒绝")
        )
        .is_err());
    }
    #[test]
    fn requires_same_keyboard_fresh_layout_and_no_bonds() {
        let mut info = json!({"hardwareRevision":"AI Micro","firmwareVersion":"0.3.0-unified-dev.6","runningPartition":"ota_1","rollbackState":"valid","partitionScheme":"ai-micro-ab-v2","storageLayoutOk":true,"factoryResetSupported":true});
        let state = json!({"base_mac_valid":true,"base_mac":"10:11:22:33:44:55","firmware":"0.3.0-unified-dev.6","ble_bond_count":0});
        let serial = "AMK3-101122334455";
        let target = identity(&info, &state, serial, 8).unwrap();
        assert!(identity(&info, &state, "AMK3-101122334456", 8).is_err());
        let mut view = Snapshot {
            factory_empty: true,
            connected: true,
            generation: 9,
            ..Snapshot::default()
        };
        assert!(verified(&target, &target, &state, &view));
        assert!(!verified(
            &target,
            &target,
            &json!({"ble_bond_count":1}),
            &view
        ));
        view.factory_empty = false;
        assert!(!verified(&target, &target, &state, &view));
        view.factory_empty = true;
        view.generation = 8;
        assert!(!verified(&target, &target, &state, &view));
        view.generation = 9;
        view.layout.layers[0].name = "其他".into();
        assert!(!verified(&target, &target, &state, &view));
        info["factoryResetSupported"] = json!(false);
        assert!(identity(&info, &state, serial, 8).is_err());
    }
}
