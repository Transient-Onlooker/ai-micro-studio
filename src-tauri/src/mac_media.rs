//! macOS system-defined media events. A click always releases in the same call.
use objc2_app_kit::{NSEvent, NSEventModifierFlags, NSEventType};
fn key(action: &str) -> Option<isize> {
    Some(match action {
        "volume-up" => 0,
        "volume-down" => 1,
        "volume-mute" => 7,
        "media-play-pause" => 16,
        "media-next" => 17,
        "media-previous" => 18,
        _ => return None,
    })
}
pub fn send(action: &str) -> Result<(), String> {
    let _pool = crate::mac_workbuddy::AutoreleasePool::new();
    let key = key(action).ok_or("不支持的媒体动作")?;
    if !crate::accessibility::permissions().is_some_and(|p| p.cg_post_event) {
        return Err("发送事件的权限未生效，请检查辅助功能权限".into());
    }
    #[link(name = "ApplicationServices", kind = "framework")]
    extern "C" {
        fn CGEventPost(tap: u32, event: *const std::ffi::c_void);
    }
    // Construct both before posting, so allocation failure cannot leave a key held.
    let event = |up: bool| {
        NSEvent::otherEventWithType_location_modifierFlags_timestamp_windowNumber_context_subtype_data1_data2(
        NSEventType::SystemDefined,Default::default(),NSEventModifierFlags::from_bits_retain(if up {0xb00}else{0xa00}),
        0.0,0,None,8,(key<<16)|if up {0xb00}else{0xa00},-1).and_then(|e| e.CGEvent())
    };
    let down = event(false).ok_or("无法创建媒体按下事件")?;
    let up = event(true).ok_or("无法创建媒体释放事件")?;
    unsafe {
        CGEventPost(0, &*down as *const _ as *const _);
        CGEventPost(0, &*up as *const _ as *const _);
    }
    Ok(())
}
#[cfg(test)]
mod tests {
    #[test]
    fn media_mapping_is_only_the_six_supported_keys() {
        for (a, k) in [
            ("volume-up", 0),
            ("volume-down", 1),
            ("volume-mute", 7),
            ("media-play-pause", 16),
            ("media-next", 17),
            ("media-previous", 18),
        ] {
            assert_eq!(super::key(a), Some(k));
        }
        assert_eq!(super::key("power"), None);
        assert_eq!(super::key("shortcut"), None);
    }
}
