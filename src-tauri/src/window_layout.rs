use tauri::{LogicalSize, PhysicalPosition, WebviewWindow};

// 启动时适配屏幕工作区；切换页面不再改变窗口尺寸和位置。
pub fn fit_work_area(window: &WebviewWindow) -> tauri::Result<()> {
    let Some(monitor) = window.current_monitor()? else { return Ok(()); };
    let scale = window.scale_factor()?;
    let inner = window.inner_size()?;
    let outer = window.outer_size()?;
    let area = monitor.work_area();
    let frame_width = outer.width.saturating_sub(inner.width);
    let frame_height = outer.height.saturating_sub(inner.height);
    let width = inner.width.min(area.size.width.saturating_sub(frame_width));
    let height = inner.height.min(area.size.height.saturating_sub(frame_height));
    if width != inner.width || height != inner.height {
        window.set_size(LogicalSize::new(width as f64 / scale, height as f64 / scale))?;
    }
    let position = window.outer_position()?;
    let x = position.x.min(area.position.x + area.size.width.saturating_sub(width + frame_width) as i32).max(area.position.x);
    let y = position.y.min(area.position.y + area.size.height.saturating_sub(height + frame_height) as i32).max(area.position.y);
    if x != position.x || y != position.y {
        window.set_position(PhysicalPosition::new(x, y))?;
    }
    Ok(())
}
