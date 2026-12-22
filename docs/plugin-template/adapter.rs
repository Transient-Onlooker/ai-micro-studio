//! 开发模板，只在内存中模拟两个会话。提交前应换成目标客户端的真实读写。
use crate::plugin_sdk::{Ack, Context, Session, Snapshot};
use std::time::Duration;

pub fn run(ctx: &mut Context) -> Result<(), String> {
    let mut selected = String::from("alpha");
    let mut ack = None;
    let mut last = String::new();
    while ctx.active() {
        let code = if ctx.option("display").as_deref() == Some("运行中") {
            2
        } else {
            1
        };
        let sessions = [("alpha", "示例一", 2), ("beta", "示例二", 1)]
            .into_iter()
            .map(|(id, title, updated)| Session {
                id: id.into(),
                title: title.into(),
                updated,
                code,
                project: String::new(),
                request: None,
            })
            .collect();
        let snapshot = Snapshot {
            sessions,
            selected: Some(selected.clone()),
            focused: true,
            ack: ack.take(),
            ..Snapshot::default()
        };
        if let Some(cmd) = ctx.sync(snapshot)? {
            if cmd.id != last && ctx.current(&cmd) {
                // 正式适配器须在执行前复核前台窗口，执行后重新读取实际选中会话。
                let ok = cmd.action == "open"
                    && matches!(cmd.session.as_deref(), Some("alpha" | "beta"));
                if ok {
                    selected = cmd.session.unwrap();
                }
                last = cmd.id.clone();
                ack = Some(Ack { id: cmd.id, ok });
            }
        }
        if !ctx.wait(Duration::from_millis(60)) {
            break;
        }
    }
    Ok(())
}
