#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]
fn main() {
    if ai_micro_companion_lib::claude::hook_cli() { return; }
    if ai_micro_companion_lib::workbuddy::hook_cli() { return; }
    ai_micro_companion_lib::run()
}
