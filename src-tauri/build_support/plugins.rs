//! 不执行插件脚本。按稳定顺序生成当前目标平台的清单与受审 Rust 入口。
use crate::manifest::{Kind, Plugin, Studio};
use std::{env, fs, path::Path};

fn read<T: serde::de::DeserializeOwned>(path: &Path) -> T {
    let meta = path
        .symlink_metadata()
        .unwrap_or_else(|e| panic!("{}: {e}", path.display()));
    assert!(
        meta.is_file() && meta.len() <= 16384,
        "{} 应为不超过 16 KiB 的普通文件",
        path.display()
    );
    let data = fs::read_to_string(path).unwrap();
    serde_json::from_str(data.trim_start_matches('\u{feff}'))
        .unwrap_or_else(|e| panic!("{}: {e}", path.display()))
}

pub fn build() {
    let root = Path::new("../plugins");
    println!("cargo:rerun-if-changed={}", root.display());
    println!("cargo:rerun-if-changed=src/community/manifest.rs");
    println!("cargo:rerun-if-changed=src/agent_ids.rs");
    let platform = env::var("CARGO_CFG_TARGET_OS").unwrap();
    let mut dirs: Vec<_> = fs::read_dir(root)
        .unwrap()
        .map(|d| d.unwrap().path())
        .collect();
    dirs.sort();
    let mut modules = String::new();
    let mut arms = String::new();
    let mut catalog = vec![];
    for dir in dirs {
        let path = dir.join("manifest.json");
        let meta = dir.join("studio.json");
        let adapter = dir.join("adapter.rs");
        if !dir.is_dir() {
            continue;
        }
        assert!(
            !dir.is_symlink(),
            "插件目录不允许符号链接 {}",
            dir.display()
        );
        if !path.try_exists().unwrap() {
            assert!(
                !meta.exists() && !adapter.exists(),
                "{} 缺少 manifest.json",
                dir.display()
            );
            continue;
        }
        let plugin = Plugin {
            manifest: read(&path),
            studio: if meta.try_exists().unwrap() {
                read(&meta)
            } else {
                Studio::default()
            },
        };
        plugin
            .validate()
            .unwrap_or_else(|e| panic!("{}: {e}", dir.display()));
        let id = &plugin.manifest.id;
        assert_eq!(
            dir.file_name().unwrap().to_str(),
            Some(id.as_str()),
            "{} 的目录名与插件 ID 必须一致",
            dir.display()
        );
        let native = plugin.studio.runtime == Kind::Native;
        assert!(
            native == adapter.try_exists().unwrap()
                && (!native || (adapter.is_file() && !adapter.is_symlink())),
            "{} 的 runtime=native 必须与 adapter.rs 同时存在",
            dir.display()
        );
        let platforms = &plugin.studio.platforms;
        if !platforms.is_empty() && !platforms.contains(&platform) {
            continue;
        }
        if native {
            let n = catalog.len();
            let file = env::current_dir().unwrap().join(adapter);
            modules.push_str(&format!("#[path={file:?}] mod adapter_{n};\n"));
            arms.push_str(&format!("{id:?} => Some(adapter_{n}::run),\n"));
        }
        catalog.push(plugin);
    }
    catalog.sort_by(|a, b| a.manifest.id.cmp(&b.manifest.id));
    let json = serde_json::to_string(&catalog).unwrap();
    let output=format!("{modules}\nconst CATALOG: &str = {json:?};\nfn entrypoint(id:&str)->Option<super::sdk::Run>{{match id{{{arms}_=>None}}}}\n");
    fs::write(
        Path::new(&env::var_os("OUT_DIR").unwrap()).join("studio_plugins.rs"),
        output,
    )
    .unwrap();
}
