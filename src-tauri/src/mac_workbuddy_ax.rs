//! Small ownership-checked AX wrapper. No AppleScript, browser injection or text matching.
use std::{
    collections::VecDeque,
    ffi::{c_void, CString},
    ptr,
    sync::atomic::{AtomicBool, Ordering},
    time::{Duration, Instant},
};
#[link(name = "objc")]
extern "C" {
    fn objc_autoreleasePoolPush() -> *mut c_void;
    fn objc_autoreleasePoolPop(pool: *mut c_void);
}
/// std::thread workers have no AppKit event-loop autorelease pool.
pub struct AutoreleasePool(*mut c_void);
impl AutoreleasePool {
    pub fn new() -> Self {
        Self(unsafe { objc_autoreleasePoolPush() })
    }
}
impl Drop for AutoreleasePool {
    fn drop(&mut self) {
        unsafe { objc_autoreleasePoolPop(self.0) }
    }
}
type Ptr = *const c_void;
#[repr(C)]
#[derive(Clone, Copy, Default, Debug)]
pub struct Point {
    pub x: f64,
    pub y: f64,
}
#[repr(C)]
#[derive(Clone, Copy, Default, Debug)]
pub struct Size {
    pub width: f64,
    pub height: f64,
}
#[repr(C)]
#[derive(Clone, Copy, Default, Debug)]
pub struct Rect {
    pub origin: Point,
    pub size: Size,
}
impl Rect {
    pub fn valid(self) -> bool {
        [
            self.origin.x,
            self.origin.y,
            self.size.width,
            self.size.height,
        ]
        .iter()
        .all(|n| n.is_finite())
            && self.size.width > 2.0
            && self.size.height > 2.0
    }
    pub fn intersection(self, b: Self) -> Option<Self> {
        let x = self.origin.x.max(b.origin.x);
        let y = self.origin.y.max(b.origin.y);
        let r = Self {
            origin: Point { x, y },
            size: Size {
                width: (self.origin.x + self.size.width).min(b.origin.x + b.size.width) - x,
                height: (self.origin.y + self.size.height).min(b.origin.y + b.size.height) - y,
            },
        };
        r.valid().then_some(r)
    }
    pub fn center(self) -> Point {
        Point {
            x: self.origin.x + self.size.width / 2.0,
            y: self.origin.y + self.size.height / 2.0,
        }
    }
}
#[link(name = "ApplicationServices", kind = "framework")]
extern "C" {
    fn AXUIElementCreateApplication(pid: i32) -> Ptr;
    fn AXUIElementCopyElementAtPosition(e: Ptr, x: f32, y: f32, result: *mut Ptr) -> i32;
    fn AXUIElementCreateSystemWide() -> Ptr;
    fn AXUIElementSetMessagingTimeout(e: Ptr, timeout: f32) -> i32;
    fn AXUIElementCopyAttributeValue(e: Ptr, a: Ptr, v: *mut Ptr) -> i32;
    fn AXUIElementSetAttributeValue(e: Ptr, a: Ptr, v: Ptr) -> i32;
    fn AXUIElementCopyAttributeValues(e: Ptr, a: Ptr, start: isize, max: isize, v: *mut Ptr)
        -> i32;
    fn AXUIElementGetAttributeValueCount(e: Ptr, a: Ptr, count: *mut isize) -> i32;
    fn AXUIElementPerformAction(e: Ptr, action: Ptr) -> i32;
    fn AXUIElementGetTypeID() -> usize;
    fn AXValueGetValue(value: Ptr, kind: u32, out: *mut c_void) -> bool;
    fn AXValueGetTypeID() -> usize;
    fn CGEventCreateScrollWheelEvent2(
        source: Ptr,
        units: u32,
        count: u32,
        vertical: i32,
        horizontal: i32,
        depth: i32,
    ) -> Ptr;
    fn CGEventSourceCreate(state: i32) -> Ptr;
    fn CGEventCreate(source: Ptr) -> Ptr;
    fn CGEventGetLocation(event: Ptr) -> Point;
    fn CGEventSetFlags(event: Ptr, flags: u64);
    fn CGEventSetLocation(event: Ptr, point: Point);
    fn CGEventPost(tap: u32, event: Ptr);
    fn CGEventSetIntegerValueField(event: Ptr, field: u32, value: i64);
    fn CGWindowListCopyWindowInfo(options: u32, relative: u32) -> Ptr;
    fn CGRectMakeWithDictionaryRepresentation(dict: Ptr, rect: *mut Rect) -> bool;
    static kCGWindowOwnerPID: Ptr;
    static kCGWindowNumber: Ptr;
    static kCGWindowLayer: Ptr;
    static kCGWindowBounds: Ptr;
    fn CGEventSourceFlagsState(state: i32) -> u64;
    fn CGEventSourceButtonState(state: i32, button: u32) -> bool;
}
#[link(name = "CoreFoundation", kind = "framework")]
extern "C" {
    fn CFRetain(v: Ptr) -> Ptr;
    fn CFRelease(v: Ptr);
    fn CFEqual(a: Ptr, b: Ptr) -> bool;
    fn CFHash(v: Ptr) -> usize;
    fn CFGetTypeID(v: Ptr) -> usize;
    fn CFStringCreateWithCString(a: Ptr, s: *const i8, encoding: u32) -> Ptr;
    fn CFStringGetCString(s: Ptr, out: *mut i8, size: isize, encoding: u32) -> bool;
    fn CFStringGetTypeID() -> usize;
    fn CFStringGetLength(s: Ptr) -> isize;
    fn CFArrayGetCount(a: Ptr) -> isize;
    fn CFArrayGetValueAtIndex(a: Ptr, i: isize) -> Ptr;
    fn CFArrayGetTypeID() -> usize;
    fn CFDictionaryGetValue(dict: Ptr, key: Ptr) -> Ptr;
    fn CFDictionaryGetTypeID() -> usize;
    fn CFNumberGetTypeID() -> usize;
    fn CFNumberGetValue(number: Ptr, kind: isize, value: *mut c_void) -> bool;
    fn CFBooleanGetValue(v: Ptr) -> bool;
    fn CFBooleanGetTypeID() -> usize;
    static kCFBooleanTrue: Ptr;
}
pub struct Obj(Ptr);
impl Drop for Obj {
    fn drop(&mut self) {
        unsafe {
            if !self.0.is_null() {
                CFRelease(self.0)
            }
        }
    }
}
impl Clone for Obj {
    fn clone(&self) -> Self {
        Self(unsafe { CFRetain(self.0) })
    }
}
impl PartialEq for Obj {
    fn eq(&self, b: &Self) -> bool {
        unsafe { CFEqual(self.0, b.0) }
    }
}
impl Eq for Obj {}
impl Obj {
    unsafe fn own(v: Ptr) -> Option<Self> {
        if v.is_null() {
            None
        } else {
            Some(Self(v))
        }
    }
    fn string(s: &str) -> Self {
        let s = CString::new(s).unwrap();
        unsafe {
            Self::own(CFStringCreateWithCString(
                ptr::null(),
                s.as_ptr(),
                0x08000100,
            ))
        }
        .expect("CFString allocation failed")
    }
    fn text(&self) -> Result<String, String> {
        unsafe {
            if CFGetTypeID(self.0) != CFStringGetTypeID() {
                return Ok(String::new());
            }
            let len = CFStringGetLength(self.0);
            if !(0..=32768).contains(&len) {
                return Err("面板文本过长，已停止操作".into());
            }
            let mut b = vec![0i8; len as usize * 4 + 1];
            if !CFStringGetCString(self.0, b.as_mut_ptr(), b.len() as isize, 0x08000100) {
                return Err("无法完整读取面板文本，已停止操作".into());
            }
            Ok(std::ffi::CStr::from_ptr(b.as_ptr())
                .to_string_lossy()
                .into_owned())
        }
    }
    fn array(&self) -> Vec<Self> {
        unsafe {
            if CFGetTypeID(self.0) != CFArrayGetTypeID() {
                return vec![];
            }
            (0..CFArrayGetCount(self.0).min(512))
                .filter_map(|i| {
                    let v = CFArrayGetValueAtIndex(self.0, i);
                    if v.is_null() {
                        None
                    } else {
                        Self::own(CFRetain(v))
                    }
                })
                .collect()
        }
    }
    fn is_element(&self) -> bool {
        unsafe { CFGetTypeID(self.0) == AXUIElementGetTypeID() }
    }
    pub fn id(&self) -> usize {
        unsafe { CFHash(self.0) }
    }
    pub fn attr(&self, name: &str, b: &Budget) -> Result<Option<Self>, String> {
        b.check()?;
        let a = Self::string(name);
        let mut v = ptr::null();
        let err = unsafe { AXUIElementCopyAttributeValue(self.0, a.0, &mut v) };
        unsafe { copy_result(err, v) }.map_err(|reason| format!("{reason}（{name}, AX {err}）"))
    }
    pub fn text_attr(&self, name: &str, b: &Budget) -> Result<String, String> {
        Ok(self
            .attr(name, b)?
            .map(|v| v.text())
            .transpose()?
            .unwrap_or_default())
    }
    pub fn bool_attr(&self, name: &str, b: &Budget) -> Result<Option<bool>, String> {
        Ok(self.attr(name, b)?.and_then(|v| unsafe {
            (CFGetTypeID(v.0) == CFBooleanGetTypeID()).then(|| CFBooleanGetValue(v.0))
        }))
    }
    pub fn classes(&self, b: &Budget) -> Result<Vec<String>, String> {
        Ok(self
            .attr("AXDOMClassList", b)?
            .map(|v| {
                v.array()
                    .iter()
                    .map(Obj::text)
                    .collect::<Result<Vec<_>, _>>()
            })
            .transpose()?
            .unwrap_or_default())
    }
    pub fn children(&self, b: &Budget) -> Result<Vec<Self>, String> {
        b.check()?;
        let name = Self::string("AXChildren");
        // Query the count first: an empty array has no valid starting index.
        // Some AX providers reject index 0 even when requesting a bounded page.
        let mut count = 0;
        let err = unsafe { AXUIElementGetAttributeValueCount(self.0, name.0, &mut count) };
        unsafe { copy_result(err, ptr::null()) }
            .map_err(|reason| format!("{reason}（AXChildren count, AX {err}）"))?;
        if count <= 0 {
            return Ok(vec![]);
        }
        if count >= 512 {
            return Err("界面节点过多，请收起展开内容后重试".into());
        }
        let mut v = ptr::null();
        let err = unsafe { AXUIElementCopyAttributeValues(self.0, name.0, 0, count, &mut v) };
        let children = unsafe { copy_result(err, v) }
            .map_err(|reason| format!("{reason}（AXChildren, AX {err}）"))?
            .map(|v| v.array())
            .unwrap_or_default();
        if children.len() >= 512 {
            return Err("界面节点过多，请收起展开内容后重试".into());
        }
        Ok(children.into_iter().filter(Self::is_element).collect())
    }
    pub fn bounds(&self, b: &Budget) -> Result<Option<Rect>, String> {
        let mut r = Rect::default();
        for (name, kind, out) in [
            ("AXPosition", 1, &mut r.origin as *mut _ as *mut c_void),
            ("AXSize", 2, &mut r.size as *mut _ as *mut c_void),
        ] {
            let Some(v) = self.attr(name, b)? else {
                return Ok(None);
            };
            unsafe {
                if CFGetTypeID(v.0) != AXValueGetTypeID() || !AXValueGetValue(v.0, kind, out) {
                    return Ok(None);
                }
            }
        }
        Ok(r.valid().then_some(r))
    }
    pub fn set_true(&self, name: &str, b: &Budget) -> Result<(), String> {
        b.check()?;
        let name = Self::string(name);
        if unsafe { AXUIElementSetAttributeValue(self.0, name.0, kCFBooleanTrue) } != 0 {
            return Err("此控件暂不支持辅助功能聚焦".into());
        }
        Ok(())
    }
    pub fn actions(&self, b: &Budget) -> Result<Vec<String>, String> {
        b.check()?;
        extern "C" {
            fn AXUIElementCopyActionNames(e: Ptr, result: *mut Ptr) -> i32;
        }
        let mut value = ptr::null();
        let error = unsafe { AXUIElementCopyActionNames(self.0, &mut value) };
        let result = unsafe { copy_result(error, value) }?;
        result
            .map(|v| v.array().iter().map(Obj::text).collect())
            .unwrap_or_else(|| Ok(vec![]))
    }
    pub fn reveal(&self, b: &Budget) -> Result<(), String> {
        if !self.actions(b)?.iter().any(|a| a == "AXScrollToVisible") {
            return Err("正文元素不支持原生滚动".into());
        }
        b.check()?;
        let name = Self::string("AXScrollToVisible");
        let error = unsafe { AXUIElementPerformAction(self.0, name.0) };
        if error != 0 {
            return Err(format!("原生滚动失败（AX {error}）"));
        }
        Ok(())
    }
    pub fn press(&self, b: &Budget) -> Result<(), String> {
        b.check()?;
        let name = Self::string("AXPress");
        if unsafe { AXUIElementPerformAction(self.0, name.0) } != 0 {
            return Err("控件未接受确认，请直接在 WorkBuddy 中操作".into());
        }
        Ok(())
    }
}
unsafe fn copy_result(code: i32, value: Ptr) -> Result<Option<Obj>, String> {
    let value = Obj::own(value);
    if code == -25204 {
        return Err("WorkBuddy 界面读取超时".into());
    }
    if matches!(code, -25205 | -25212) {
        return Ok(None);
    }
    if code != 0 {
        return Err("界面已变化或读取权限不可用，请重新检查".into());
    }
    Ok(value)
}
pub struct Budget<'a> {
    pub at: Instant,
    pub stop: &'a AtomicBool,
    pub pid: isize,
    pub nodes: usize,
}
impl<'a> Budget<'a> {
    pub fn new(at: Instant, stop: &'a AtomicBool, pid: isize) -> Self {
        Self {
            at,
            stop,
            pid,
            nodes: 0,
        }
    }
    pub fn check(&self) -> Result<(), String> {
        if self.pid <= 0
            || self.stop.load(Ordering::SeqCst)
            || self.at.elapsed() > Duration::from_millis(350)
        {
            return Err("本次操作已过期，请重新按键".into());
        }
        if super::foreground_window() != self.pid {
            return Err("WorkBuddy 已离开前台".into());
        }
        Ok(())
    }
    pub fn visit(&mut self) -> Result<(), String> {
        self.check()?;
        self.nodes += 1;
        if self.nodes > 1400 {
            return Err("界面节点超出读取上限，请稍后重试".into());
        }
        Ok(())
    }
}
pub fn window(b: &Budget) -> Result<Obj, String> {
    b.check()?;
    if !crate::accessibility::permissions().is_some_and(|p| p.ax_trusted) {
        return Err("读取界面的权限未生效，请检查辅助功能权限".into());
    }
    let app = unsafe { Obj::own(AXUIElementCreateApplication(b.pid as i32)) }
        .ok_or("无法读取 WorkBuddy")?;
    unsafe {
        AXUIElementSetMessagingTimeout(app.0, 0.04);
    }
    let _ = app.set_true("AXManualAccessibility", b);
    app.attr("AXFocusedWindow", b)?
        .filter(Obj::is_element)
        .ok_or("WorkBuddy 窗口尚未就绪".into())
}
pub fn walk(
    root: &Obj,
    b: &mut Budget,
    mut visitor: impl FnMut(&Obj, &[String], &str, &mut Budget) -> Result<bool, String>,
) -> Result<(), String> {
    let mut q = VecDeque::from([root.clone()]);
    while let Some(e) = q.pop_front() {
        b.visit()?;
        let classes = e.classes(b)?;
        let role = e.text_attr("AXRole", b)?;
        if !visitor(&e, &classes, &role, b)? {
            continue;
        }
        if ["AXStaticText", "AXImage"].contains(&role.as_str()) {
            continue;
        }
        q.extend(e.children(b)?);
    }
    Ok(())
}
pub fn input_clear() -> bool {
    unsafe {
        CGEventSourceFlagsState(0) & 0x1e0000 == 0
            && !CGEventSourceButtonState(0, 0)
            && !CGEventSourceButtonState(0, 1)
    }
}
fn pointer_position() -> Result<Point, String> {
    let event = unsafe { Obj::own(CGEventCreate(ptr::null())) }.ok_or("无法读取鼠标位置")?;
    let point = unsafe { CGEventGetLocation(event.0) };
    if !point.x.is_finite() || !point.y.is_finite() {
        return Err("鼠标位置无效".into());
    }
    Ok(point)
}
#[derive(Clone, Copy)]
struct WindowTarget {
    pid: i64,
    number: i64,
    layer: i64,
    bounds: Rect,
}
fn select_window_target(windows: &[WindowTarget], pid: i64, bounds: Rect) -> Option<i64> {
    let mut matching = windows.iter().filter(|w| {
        w.pid == pid
            && w.number > 0
            && w.layer == 0
            && w.bounds.valid()
            && (w.bounds.origin.x - bounds.origin.x).abs() <= 2.0
            && (w.bounds.origin.y - bounds.origin.y).abs() <= 2.0
            && (w.bounds.size.width - bounds.size.width).abs() <= 2.0
            && (w.bounds.size.height - bounds.size.height).abs() <= 2.0
    });
    let target = matching.next()?.number;
    matching.next().is_none().then_some(target)
}
fn window_number(win: &Obj, b: &Budget) -> Result<i64, String> {
    let bounds = win.bounds(b)?.ok_or("当前窗口区域不可用")?;
    b.check()?;
    // Read only public window metadata (no pixels or titles). Match the exact
    // foreground AX window, never a different window owned by the same process.
    let list =
        unsafe { Obj::own(CGWindowListCopyWindowInfo(1 | 16, 0)) }.ok_or("无法读取当前窗口编号")?;
    let mut windows = vec![];
    for entry in list.array() {
        b.check()?;
        unsafe {
            if CFGetTypeID(entry.0) != CFDictionaryGetTypeID() {
                continue;
            }
            let number = |key| {
                let value = CFDictionaryGetValue(entry.0, key);
                let mut n: i64 = 0;
                if !value.is_null()
                    && CFGetTypeID(value) == CFNumberGetTypeID()
                    && CFNumberGetValue(value, 4, &mut n as *mut _ as *mut c_void)
                {
                    Some(n)
                } else {
                    None
                }
            };
            let (Some(pid), Some(id), Some(layer)) = (
                number(kCGWindowOwnerPID),
                number(kCGWindowNumber),
                number(kCGWindowLayer),
            ) else {
                continue;
            };
            if pid != b.pid as i64 || layer != 0 {
                continue;
            }
            let value = CFDictionaryGetValue(entry.0, kCGWindowBounds);
            if value.is_null() || CFGetTypeID(value) != CFDictionaryGetTypeID() {
                continue;
            }
            let mut rect = Rect::default();
            if CGRectMakeWithDictionaryRepresentation(value, &mut rect) {
                windows.push(WindowTarget {
                    pid,
                    number: id,
                    layer,
                    bounds: rect,
                });
            }
        }
    }
    select_window_target(&windows, b.pid as i64, bounds)
        .ok_or("当前正文窗口无法唯一定位，请重新选择会话")
        .map_err(Into::into)
}
// AppKit carries a separate local coordinate in addition to the public screen
// point. Resolve the optional macOS compatibility symbol at runtime and fail
// explicitly if absent, rather than silently scrolling at the physical pointer.
type SetWindowLocation = unsafe extern "C" fn(Ptr, Point);
fn local_point(point: Point, bounds: Rect) -> Point {
    Point {
        x: point.x - bounds.origin.x,
        y: point.y - bounds.origin.y,
    }
}
fn window_location_setter() -> Result<SetWindowLocation, String> {
    extern "C" {
        fn dlsym(handle: *mut c_void, symbol: *const i8) -> *mut c_void;
    }
    static SETTER: std::sync::OnceLock<Option<SetWindowLocation>> = std::sync::OnceLock::new();
    SETTER
        .get_or_init(|| unsafe {
            let symbol = dlsym(-2isize as *mut c_void, c"CGEventSetWindowLocation".as_ptr());
            if symbol.is_null() {
                None
            } else {
                Some(std::mem::transmute::<*mut c_void, SetWindowLocation>(
                    symbol,
                ))
            }
        })
        .ok_or_else(|| "当前 macOS 暂不支持定向滚动，请使用触控板浏览".into())
}
fn wheel_event(delta: i32, phase: i64, point: Point) -> Result<Obj, String> {
    let source = unsafe { Obj::own(CGEventSourceCreate(-1)) }.ok_or("无法创建独立滚动事件源")?;
    let event = unsafe { Obj::own(CGEventCreateScrollWheelEvent2(source.0, 0, 2, delta, 0, 0)) }
        .ok_or("无法创建滚轮事件")?;
    unsafe {
        CGEventSetLocation(event.0, point);
        CGEventSetFlags(event.0, 0);
        CGEventSetIntegerValueField(event.0, 99, phase);
    }
    Ok(event)
}

/// Targeted 80-point wheel. Never move/hide the pointer or wait for rendering.
pub fn scroll(body: &Obj, win: &Obj, up: bool, b: &mut Budget) -> Result<(), String> {
    b.check()?;
    if !input_clear() {
        return Err("请先松开修饰键和鼠标按键".into());
    }
    let viewport = body
        .bounds(b)?
        .and_then(|r| win.bounds(b).ok().flatten().and_then(|w| r.intersection(w)))
        .ok_or("正文区域不可见")?;
    let original = pointer_position()?;
    let point = viewport.center();
    let system = unsafe { Obj::own(AXUIElementCreateSystemWide()) }.ok_or("无法检查正文遮挡")?;
    unsafe {
        AXUIElementSetMessagingTimeout(system.0, 0.04);
    }
    let mut hit = ptr::null();
    if unsafe {
        AXUIElementCopyElementAtPosition(system.0, point.x as f32, point.y as f32, &mut hit)
    } != 0
    {
        return Err("无法确认正文区域".into());
    }
    let mut hit = unsafe { Obj::own(hit) };
    let mut inside = false;
    for _ in 0..40 {
        let Some(e) = hit else { break };
        if e == *body {
            inside = true;
            break;
        }
        hit = e.attr("AXParent", b)?;
    }
    if !inside {
        return Err("正文被其他面板遮挡，请关闭遮挡后重试".into());
    }
    if !crate::accessibility::permissions().is_some_and(|p| p.cg_post_event) {
        return Err("发送事件的权限未生效".into());
    }
    // Each detent is a complete gesture. Phase-less events let Chromium latch
    // onto an old scroll node until its idle timeout, even after navigation.
    // Begin forces a fresh hit test; a zero-delta End closes this detent.
    let begin = wheel_event(if up { 80 } else { -80 }, 1, point)?;
    let end = wheel_event(0, 4, point)?;
    let target_window = window_number(win, b)?;
    let bounds = win.bounds(b)?.ok_or("当前窗口区域不可用")?;
    let set_local = window_location_setter()?;
    #[repr(C)]
    struct ProcessSerialNumber {
        high: u32,
        low: u32,
    }
    #[link(name = "ApplicationServices", kind = "framework")]
    extern "C" {
        fn GetProcessForPID(pid: i32, psn: *mut ProcessSerialNumber) -> i32;
    }
    let mut psn = ProcessSerialNumber { high: 0, low: 0 };
    if unsafe { GetProcessForPID(b.pid as i32, &mut psn) } != 0 {
        return Err("无法定位目标进程".into());
    }
    for event in [&begin, &end] {
        unsafe {
            CGEventSetIntegerValueField(
                event.0,
                39,
                (((psn.high as u64) << 32) | psn.low as u64) as i64,
            );
            CGEventSetIntegerValueField(event.0, 91, target_window);
            CGEventSetIntegerValueField(event.0, 92, target_window);
            CGEventSetIntegerValueField(event.0, 51, target_window);
            set_local(event.0, local_point(point, bounds));
            CGEventSetIntegerValueField(event.0, 40, b.pid as i64);
        }
    }

    b.check()?;
    if !input_clear() || window(b)? != *win {
        return Err("当前窗口或按键状态已变化".into());
    }
    unsafe {
        CGEventPost(2, begin.0);
        CGEventPost(2, end.0);
    }
    let after = pointer_position()?;
    trace_scroll(
        "posted",
        serde_json::json!({"up":up,"ageMs":b.at.elapsed().as_millis(),"step":80,"phases":[1,4],"targetWindow":target_window,"targetPoint":[point.x,point.y],"pointerBefore":[original.x,original.y],"pointerAfter":[after.x,after.y]}),
    );
    // Posting confirms delivery was requested, not that a boundary moved.
    // Rendering and AX snapshots are asynchronous; waiting here stalls detents.
    Ok(())
}
/// Bounded opt-in diagnostic; no conversation content or external listener.
pub fn trace_scroll(stage: &str, details: serde_json::Value) {
    if option_env!("AI_MICRO_KEYBOARD_SIMULATOR") != Some("1") {
        return;
    }
    use std::io::Write;
    // Device and AX workers can append concurrently; serialize complete lines.
    static WRITE_LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());
    let Ok(_guard) = WRITE_LOCK.lock() else {
        return;
    };
    let Some(home) = std::env::var_os("HOME") else {
        return;
    };
    let path = std::path::PathBuf::from(home).join("Library/Application Support/cn.diyshare.ai-micro.companion/scroll-pipeline-diagnostic.jsonl");
    if let Ok(mut f) = std::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(&path)
    {
        if f.metadata().is_ok_and(|m| m.len() > 262144) {
            let _ = f.set_len(0);
        }
        let now = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap_or_default()
            .as_millis();
        let _ = writeln!(
            f,
            "{}",
            serde_json::json!({"atMs":now,"stage":stage,"details":details})
        );
    }
}

#[cfg(test)]
mod tests {
    #[test]
    fn missing_or_unsupported_ax_attribute_returns_none() {
        for error in [-25205, -25212, 0] {
            assert!(unsafe { super::copy_result(error, std::ptr::null()) }
                .unwrap()
                .is_none());
        }
        assert!(unsafe { super::copy_result(-25204, std::ptr::null()) }.is_err());
    }
    #[test]
    fn absent_cf_value_is_not_released() {
        assert!(unsafe { super::Obj::own(std::ptr::null()) }.is_none());
    }
}

#[cfg(test)]
mod text_boundaries {
    #[test]
    fn long_context_is_complete_or_rejected_never_silently_empty() {
        let value = "context".repeat(1000);
        assert_eq!(super::Obj::string(&value).text().unwrap(), value);
        assert!(super::Obj::string(&"x".repeat(32769)).text().is_err());
    }
}

#[cfg(test)]
mod ax_error_boundaries {
    #[test]
    fn invalid_elements_and_revoked_access_are_errors_not_empty_panels() {
        for error in [-25200, -25201, -25202, -25211] {
            assert!(unsafe { super::copy_result(error, std::ptr::null()) }.is_err());
        }
        let value = super::Obj::string("owned copy");
        assert!(unsafe { super::copy_result(-25202, super::CFRetain(value.0)) }.is_err());
        assert_eq!(value.text().unwrap(), "owned copy");
    }
}

#[cfg(test)]
mod targeted_scroll_tests {
    use super::*;
    #[test]
    fn detent_has_explicit_begin_and_zero_delta_end() {
        extern "C" {
            fn CGEventGetIntegerValueField(event: Ptr, field: u32) -> i64;
        }
        let point = Point { x: 400.0, y: 300.0 };
        for delta in [80, -80] {
            let begin = wheel_event(delta, 1, point).unwrap();
            let end = wheel_event(0, 4, point).unwrap();
            unsafe {
                assert_eq!(CGEventGetIntegerValueField(begin.0, 99), 1);
                assert_eq!(CGEventGetIntegerValueField(begin.0, 96), delta as i64);
                assert_eq!(CGEventGetIntegerValueField(end.0, 99), 4);
                for field in [11, 12, 93, 94, 96, 97] {
                    assert_eq!(CGEventGetIntegerValueField(end.0, field), 0);
                }
            }
        }
    }
    #[test]
    fn refuses_ambiguous_or_wrong_window() {
        let bounds = Rect {
            origin: Point { x: -100.0, y: 20.0 },
            size: Size {
                width: 800.0,
                height: 600.0,
            },
        };
        let w = WindowTarget {
            pid: 42,
            number: 7,
            layer: 0,
            bounds,
        };
        assert_eq!(select_window_target(&[w], 42, bounds), Some(7));
        assert_eq!(select_window_target(&[w, w], 42, bounds), None);
        assert_eq!(select_window_target(&[w], 43, bounds), None);
        assert_eq!(
            select_window_target(&[WindowTarget { layer: 1, ..w }], 42, bounds),
            None
        );
        let moved = Rect {
            origin: Point { x: 0.0, y: 20.0 },
            ..bounds
        };
        assert_eq!(select_window_target(&[w], 42, moved), None);
    }
    #[test]
    fn translates_body_point_for_offset_window() {
        let bounds = Rect {
            origin: Point {
                x: -600.0,
                y: 100.0,
            },
            size: Size {
                width: 800.0,
                height: 600.0,
            },
        };
        let local = local_point(
            Point {
                x: -200.0,
                y: 400.0,
            },
            bounds,
        );
        assert_eq!((local.x, local.y), (400.0, 300.0));
    }
}
