#[path = "src/agent_ids.rs"]
mod agent_ids;
#[path = "src/community/manifest.rs"]
mod manifest;
#[path = "build_support/plugins.rs"]
mod plugins;

fn main() {
    plugins::build();
    // 含 Tauri MockRuntime 的 Windows 测试也会链接菜单/对话框 API，需与正式程序一样激活公共控件 v6。
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("windows") {
        println!("cargo:rustc-link-arg-tests=/MANIFEST:EMBED");
        println!("cargo:rustc-link-arg-tests=/MANIFESTDEPENDENCY:type='win32' name='Microsoft.Windows.Common-Controls' version='6.0.0.0' processorArchitecture='*' publicKeyToken='6595b64144ccf1df' language='*'");
    }
    tauri_build::build()
}
