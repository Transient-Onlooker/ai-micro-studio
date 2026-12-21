//! 上次布局只供断开时显示，不恢复控制权、设备代次、草稿或本机动作正文。
use super::{Layout, Snapshot, FILE_LIMIT};
use std::io::Write;
use std::path::Path;

#[derive(Default)]
pub(super) struct Preview {
    last: Option<Layout>,
    loaded: bool,
}

impl Preview {
    pub(super) fn display(&mut self, mut view: Snapshot, dir: &Path) -> Snapshot {
        let path = dir.join("last-layer-layout.json");
        if !self.loaded {
            self.loaded = true;
            self.last = std::fs::metadata(&path)
                .ok()
                .filter(|m| m.is_file() && m.len() <= FILE_LIMIT as u64)
                .and_then(|_| std::fs::read(&path).ok())
                .and_then(|data| serde_json::from_slice::<Layout>(&data).ok())
                .filter(|layout| layout.encode().is_ok());
        }
        if view.connected {
            if self.last.as_ref() != Some(&view.layout) {
                if let Ok(bytes) = view.layout.encode() {
                    self.last = Some(view.layout.clone());
                    // 读取设备成功后再更新。缓存不可写时，本次连接和编辑仍正常工作。
                    if let Ok(mut tmp) = tempfile::NamedTempFile::new_in(dir) {
                        if tmp.write_all(&bytes).is_ok() {
                            let _ = tmp.persist(path);
                        }
                    }
                }
            }
        } else if view.epoch == 0 && view.generation == 0 {
            if let Some(last) = &self.last {
                view.layout = last.clone();
                if view.message == Snapshot::default().message {
                    view.message = "离线显示上次连接的布局，连接后将重新读取键盘".into();
                }
            }
        }
        view
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn fresh_install_has_only_codex() {
        let dir = tempfile::tempdir().unwrap();
        let view = Preview::default().display(Snapshot::default(), dir.path());
        assert_eq!(view.layout.layers.len(), 1);
        let first = &view.layout.layers[0];
        assert_eq!(first.name, "Codex");
        assert_eq!(first.agent, "codex-desktop");
        assert!(first.enabled && first.sessions && first.keys.is_empty());
    }

    #[test]
    fn offline_preview_never_restores_device_state() {
        let dir = tempfile::tempdir().unwrap();
        let mut cache = Preview::default();
        let mut live = Snapshot::default();
        live.connected = true;
        live.layout.layers[0].name = "实测层".into();
        live.epoch = 33;
        live.generation = 38;
        cache.display(live.clone(), dir.path());
        let mut restarted = Preview::default();
        let offline = restarted.display(Snapshot::default(), dir.path());
        assert_eq!(offline.layout, live.layout);
        assert!(!offline.connected);
        assert_eq!(
            (offline.layer, offline.epoch, offline.generation),
            (1, 0, 0)
        );
        live.layout.layers[0].name = "另一台键盘".into();
        let next = restarted.display(live.clone(), dir.path());
        assert_eq!(next.layout, live.layout);
        let again = Preview::default().display(Snapshot::default(), dir.path());
        assert_eq!(again.layout, live.layout);
    }

    #[test]
    fn invalid_or_missing_preview_keeps_factory_layout() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("last-layer-layout.json");
        let mut invalid = Layout::default();
        invalid.layers[0].enabled = false;
        for data in [
            vec![0; FILE_LIMIT + 1],
            b"{".to_vec(),
            serde_json::to_vec(&invalid).unwrap(),
        ] {
            std::fs::write(&path, data).unwrap();
            let result = Preview::default().display(Snapshot::default(), dir.path());
            assert!(!result.connected);
            assert_eq!(result.layout, Layout::default());
        }
        let mut unavailable = Preview::default();
        let offline = unavailable.display(Snapshot::default(), &dir.path().join("missing"));
        assert_eq!(offline.layout, Layout::default());
    }
}
