use std::time::Duration;
use tauri_plugin_updater::UpdaterExt;
#[test]
#[ignore = "需要本地已签名安装包；只下载到内存，不执行安装"]
fn signed_updater_download_and_tamper_rejection() {
    use std::io::{Read, Write};
    let file = std::env::var("AI_MICRO_UPDATER_TEST_INSTALLER").expect("必须指定签名安装包");
    let bytes = std::fs::read(&file).unwrap();
    let signature = std::fs::read_to_string(format!("{file}.sig")).unwrap();
    let config: serde_json::Value =
        serde_json::from_str(include_str!("../tauri.conf.json")).unwrap();
    for (tamper, version) in [
        (false, env!("CARGO_PKG_VERSION")),
        (true, env!("CARGO_PKG_VERSION")),
        (false, "0.1.0"),
        (false, "99.0.0"),
    ] {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        listener.set_nonblocking(true).unwrap();
        let origin = format!("http://{}", listener.local_addr().unwrap());
        let manifest = serde_json::json!({"version":version,"notes":"仅本地更新器测试","platforms":{"windows-x86_64":{"url":format!("{origin}/setup.exe"),"signature":signature.trim()}}});
        let mut payload = bytes.clone();
        if tamper {
            payload[100] ^= 1;
        }
        let worker = std::thread::spawn(move || {
            let until = std::time::Instant::now() + Duration::from_secs(20);
            let count = if version == "0.1.0" { 1 } else { 2 };
            let mut handled = 0;
            while handled < count && std::time::Instant::now() < until {
                let Ok((mut socket, _)) = listener.accept() else {
                    std::thread::sleep(Duration::from_millis(10));
                    continue;
                };
                socket
                    .set_read_timeout(Some(Duration::from_secs(5)))
                    .unwrap();
                let mut request = Vec::new();
                let mut b = [0; 1024];
                while !request.windows(4).any(|v| v == b"\r\n\r\n") {
                    let n = socket.read(&mut b).unwrap();
                    if n == 0 {
                        break;
                    }
                    request.extend_from_slice(&b[..n]);
                }
                let content = if String::from_utf8_lossy(&request).starts_with("GET /latest.json ")
                {
                    serde_json::to_vec(&manifest).unwrap()
                } else {
                    payload.clone()
                };
                write!(socket,"HTTP/1.1 200 OK\r\nContent-Length: {}\r\nContent-Type: application/json\r\nConnection: close\r\n\r\n",content.len()).unwrap();
                socket.write_all(&content).unwrap();
                handled += 1;
            }
            assert_eq!(handled, count);
        });
        let mut context = tauri::test::mock_context(tauri::test::noop_assets());
        context
            .config_mut()
            .plugins
            .0
            .insert("updater".into(), config["plugins"]["updater"].clone());
        let app = tauri::test::mock_builder()
            .plugin(tauri_plugin_updater::Builder::new().build())
            .build(context)
            .unwrap();
        let updater = app
            .updater_builder()
            .pubkey(config["plugins"]["updater"]["pubkey"].as_str().unwrap())
            .endpoints(vec![format!("{origin}/latest.json").parse().unwrap()])
            .unwrap()
            .timeout(Duration::from_secs(10))
            .no_proxy()
            .build()
            .unwrap();
        tauri::async_runtime::block_on(async {
            let update = updater.check().await.unwrap();
            if version == "0.1.0" {
                assert!(update.is_none());
                return;
            }
            let result = update.unwrap().download(|_, _| {}, || {}).await;
            if tamper || version == "99.0.0" {
                assert!(result.is_err());
            } else {
                assert_eq!(result.unwrap(), bytes);
            }
        });
        worker.join().unwrap();
    }
}
