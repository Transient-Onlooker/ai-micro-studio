use super::manifest::Plugin;
use std::sync::OnceLock;
include!(concat!(env!("OUT_DIR"), "/studio_plugins.rs"));

pub(crate) fn catalog() -> &'static [Plugin] {
    static PLUGINS: OnceLock<Vec<Plugin>> = OnceLock::new();
    PLUGINS.get_or_init(|| serde_json::from_str(CATALOG).expect("构建时已校验插件目录"))
}

pub(super) fn find(id: &str) -> Option<&'static Plugin> {
    let entries = catalog();
    entries
        .binary_search_by(|plugin| plugin.manifest.id.as_str().cmp(id))
        .ok()
        .map(|i| &entries[i])
}

pub(super) fn adapter(id: &str) -> Option<super::sdk::Run> {
    entrypoint(id)
}
