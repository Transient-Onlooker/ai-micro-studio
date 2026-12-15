//! A nonactivating, click-through native focus outline. All AppKit work stays on the main thread.
use super::ax::{Point, Rect, Size};
use std::{
    ffi::{c_char, c_void},
    sync::{
        atomic::{AtomicU64, AtomicUsize, Ordering},
        Arc, OnceLock,
    },
};
static APP: OnceLock<tauri::AppHandle> = OnceLock::new();
static PANEL: AtomicUsize = AtomicUsize::new(0);
static OWNER: AtomicU64 = AtomicU64::new(0);
pub fn initialize(app: tauri::AppHandle) {
    let _ = APP.set(app);
}
type Id = *mut c_void;
#[link(name = "objc")]
extern "C" {
    fn objc_getClass(n: *const c_char) -> Id;
    fn sel_registerName(n: *const c_char) -> Id;
    fn objc_msgSend();
}
unsafe fn class(n: &std::ffi::CStr) -> Id {
    objc_getClass(n.as_ptr())
}
unsafe fn sel(n: &std::ffi::CStr) -> Id {
    sel_registerName(n.as_ptr())
}
unsafe fn get(o: Id, s: &std::ffi::CStr) -> Id {
    let f: unsafe extern "C" fn(Id, Id) -> Id = std::mem::transmute(objc_msgSend as *const ());
    f(o, sel(s))
}
unsafe fn set(o: Id, s: &std::ffi::CStr, v: Id) {
    let f: unsafe extern "C" fn(Id, Id, Id) = std::mem::transmute(objc_msgSend as *const ());
    f(o, sel(s), v)
}
unsafe fn boolean(o: Id, s: &std::ffi::CStr, v: bool) {
    let f: unsafe extern "C" fn(Id, Id, bool) = std::mem::transmute(objc_msgSend as *const ());
    f(o, sel(s), v)
}
unsafe fn number(o: Id, s: &std::ffi::CStr, v: f64) {
    let f: unsafe extern "C" fn(Id, Id, f64) = std::mem::transmute(objc_msgSend as *const ());
    f(o, sel(s), v)
}
unsafe fn integer(o: Id, s: &std::ffi::CStr, v: isize) {
    let f: unsafe extern "C" fn(Id, Id, isize) = std::mem::transmute(objc_msgSend as *const ());
    f(o, sel(s), v)
}
unsafe fn frame(o: Id) -> Rect {
    #[cfg(target_arch = "aarch64")]
    {
        let f: unsafe extern "C" fn(Id, Id) -> Rect =
            std::mem::transmute(objc_msgSend as *const ());
        f(o, sel(c"frame"))
    }
    #[cfg(not(target_arch = "aarch64"))]
    {
        extern "C" {
            fn objc_msgSend_stret();
        }
        let mut r = Rect::default();
        let f: unsafe extern "C" fn(*mut Rect, Id, Id) =
            std::mem::transmute(objc_msgSend_stret as *const ());
        f(&mut r, o, sel(c"frame"));
        r
    }
}
unsafe fn draw(rect: Option<Rect>) {
    let mut panel = PANEL.load(Ordering::SeqCst) as Id;
    if rect.is_none() {
        if !panel.is_null() {
            set(panel, c"orderOut:", std::ptr::null_mut());
        }
        return;
    }
    let pool = get(class(c"NSAutoreleasePool"), c"new");
    if panel.is_null() {
        let alloc = get(class(c"NSPanel"), c"alloc");
        let init: unsafe extern "C" fn(Id, Id, Rect, usize, usize, bool) -> Id =
            std::mem::transmute(objc_msgSend as *const ());
        // Borderless | NonactivatingPanel. It never takes keyboard or mouse focus.
        panel = init(
            alloc,
            sel(c"initWithContentRect:styleMask:backing:defer:"),
            Rect {
                origin: Point::default(),
                size: Size {
                    width: 10.0,
                    height: 10.0,
                },
            },
            1 << 7,
            2,
            false,
        );
        if panel.is_null() {
            get(pool, c"drain");
            return;
        }
        boolean(panel, c"setOpaque:", false);
        boolean(panel, c"setIgnoresMouseEvents:", true);
        boolean(panel, c"setHidesOnDeactivate:", false);
        set(
            panel,
            c"setBackgroundColor:",
            get(class(c"NSColor"), c"clearColor"),
        );
        integer(panel, c"setLevel:", 3);
        integer(panel, c"setCollectionBehavior:", (1 << 0) | (1 << 8));
        let view = get(panel, c"contentView");
        boolean(view, c"setWantsLayer:", true);
        let layer = get(view, c"layer");
        number(layer, c"setBorderWidth:", 3.0);
        number(layer, c"setCornerRadius:", 6.0);
        set(
            layer,
            c"setBorderColor:",
            get(get(class(c"NSColor"), c"systemBlueColor"), c"CGColor"),
        );
        PANEL.store(panel as usize, Ordering::SeqCst);
    }
    let screens = get(class(c"NSScreen"), c"screens");
    let screen = get(screens, c"firstObject");
    if !screen.is_null() {
        let primary = frame(screen);
        let r = rect.unwrap();
        let r = Rect {
            origin: Point {
                x: r.origin.x - 2.0,
                y: primary.origin.y + primary.size.height - r.origin.y - r.size.height - 2.0,
            },
            size: Size {
                width: r.size.width + 4.0,
                height: r.size.height + 4.0,
            },
        };
        let f: unsafe extern "C" fn(Id, Id, Rect, bool) =
            std::mem::transmute(objc_msgSend as *const ());
        f(panel, sel(c"setFrame:display:"), r, true);
        get(panel, c"orderFrontRegardless");
    }
    get(pool, c"drain");
}
pub struct Outline {
    owner: u64,
    epoch: Arc<AtomicU64>,
}
impl Outline {
    pub fn new() -> Self {
        let s = Self {
            owner: OWNER.fetch_add(1, Ordering::SeqCst) + 1,
            epoch: Arc::new(AtomicU64::new(0)),
        };
        s.show(None);
        s
    }
    pub fn show(&self, rect: Option<Rect>) {
        let epoch = self.epoch.clone();
        let ticket = epoch.fetch_add(1, Ordering::SeqCst) + 1;
        let owner = self.owner;
        if let Some(app) = APP.get() {
            let _ = app.run_on_main_thread(move || {
                if OWNER.load(Ordering::SeqCst) == owner && epoch.load(Ordering::SeqCst) == ticket {
                    unsafe { draw(rect) }
                }
            });
        }
    }
}
impl Drop for Outline {
    fn drop(&mut self) {
        self.show(None);
    }
}
