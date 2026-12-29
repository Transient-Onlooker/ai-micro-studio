//! 只把一次性请求编号通知主窗口。React 持有尚未提交的编辑内容，设备仍由原有保存流程写入。
use super::*;
use std::sync::mpsc;
use std::time::Duration;
use tauri::Emitter;

pub(super) struct Pending {
    id: String,
    payload: Option<Value>,
    reply: mpsc::Sender<Result<Value>>,
}

pub(super) fn request(app: &AppHandle, r: Value) -> Result<Value> {
    let c = app.state::<Control>();
    let id = Uuid::new_v4().to_string();
    let (reply, rx) = mpsc::channel();
    let pending = || c.pending.lock().map_err(|_| "Editor unavailable".to_string());
    *pending()? = Some(Pending {
        id: id.clone(),
        payload: Some(r),
        reply,
    });
    let result = (|| {
        app.emit_to("main", "studio-editor", &id)
            .map_err(|_| "Unable to notify editor")?;
        match rx.recv_timeout(Duration::from_secs(5)) {
            Ok(v) => v,
            Err(_) => {
                let mut slot = pending()?;
                if slot.as_ref().is_some_and(|p| p.payload.is_some()) {
                    *slot = None;
                    return Err("Editor did not respond; open the main Studio window and retry".into());
                }
                drop(slot);
                rx.recv_timeout(Duration::from_secs(86))
                    .map_err(|_| "Result unconfirmed; re-read draft and keyboard state before retrying")?
            }
        }
    })();
    *pending()? = None;
    result
}

#[tauri::command]
pub fn cli_take(app: AppHandle, id: String) -> Option<Value> {
    let c = app.state::<Control>();
    let mut slot = c.pending.lock().ok()?;
    slot.as_mut().filter(|p| p.id == id)?.payload.take()
}
#[tauri::command]
pub fn cli_reply(app: AppHandle, id: String, data: Option<Value>, error: Option<String>) {
    let c = app.state::<Control>();
    if let Ok(slot) = c.pending.lock() {
        if let Some(p) = slot.as_ref().filter(|p| p.id == id && p.payload.is_none()) {
            let _ = p.reply.send(match error {
                Some(e) => Err(e),
                None => data.ok_or_else(|| "Missing editor acknowledgment".to_string()),
            });
        }
    };
}

pub(super) fn resolve(
    app: &AppHandle,
    next: &mut Layout,
    apps: &BTreeMap<String, patch::PendingAction>,
) -> Result<()> {
    for l in &mut next.layers {
        for keys in l.keys.values_mut() {
            if let Some(action) = keys
                .first()
                .and_then(Value::as_str)
                .and_then(|k| apps.get(k))
            {
                let uuid = crate::layer_actions::save_host_action(
                    app.clone(),
                    action.kind.clone(),
                    action.value.clone(),
                )?;
                keys[0] = json!(format!("host:{uuid}"));
            }
        }
    }
    Ok(())
}

// 与直接写入共用校验。这里不接触 HID，不触发按键或运行程序。
#[tauri::command]
pub fn cli_stage(
    app: AppHandle,
    before: Layout,
    patch: Value,
    structure: Option<Value>,
    dry: bool,
) -> Result<Layout> {
    let mut actions = BTreeMap::new();
    let mut next = if let Some(operation) = structure {
        structure::edit(&before, &operation)?
    } else {
        patch::apply(&before, patch, &mut actions)?
    };
    if !dry {
        resolve(&app, &mut next, &actions)?;
    }
    Ok(next)
}
