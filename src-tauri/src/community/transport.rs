//! 本机专用、无浏览器跨域入口。每次启用只为选中的 Agent 监听一个端口。
use super::{
    hub::{Hub, Update},
    Profile, Result,
};
use std::{
    io::{Read, Write},
    net::{TcpListener, TcpStream},
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex,
    },
    thread,
    time::{Duration, Instant},
};

pub(super) struct Runtime {
    pub id: String,
    pub hub: Arc<Mutex<Hub>>,
    active: Arc<AtomicBool>,
    stop: Arc<AtomicBool>,
    worker: Option<thread::JoinHandle<()>>,
    native: bool,
}
impl Runtime {
    pub(super) fn native(p: Profile, run: super::sdk::Run) -> Result<Self> {
        let id = p.manifest.id.clone();
        let hub = Arc::new(Mutex::new(Hub::new(p)));
        let active = Arc::new(AtomicBool::new(false));
        let stop = Arc::new(AtomicBool::new(false));
        let (state, enabled, exit) = (hub.clone(), active.clone(), stop.clone());
        let worker = thread::Builder::new()
            .name(format!("agent-{id}"))
            .spawn(move || {
                // switch 提交前不执行任何插件代码。读写第三方应用时不持有设备锁。
                while !enabled.load(Ordering::Acquire) {
                    if exit.load(Ordering::Acquire) {
                        return;
                    }
                    thread::park();
                }
                let mut ctx = super::sdk::Context::new(state.clone(), enabled.clone());
                let _ = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| run(&mut ctx)));
                if let Ok(mut h) = state.lock() {
                    h.disconnect();
                    if enabled.load(Ordering::Acquire) {
                        h.notice = Some("适配器已停止，请检查接入说明后重新切换到本层".into());
                    }
                }
            })
            .map_err(|_| "无法启动本机适配器")?;
        Ok(Self {
            id,
            hub,
            active,
            stop,
            worker: Some(worker),
            native: true,
        })
    }
    pub fn start(p: Profile) -> Result<Self> {
        if p.source == Some(super::Kind::Native) {
            let run = super::bundled::adapter(&p.manifest.id).ok_or("当前版本没有该本机适配器")?;
            return Self::native(p, run);
        }
        let listener = TcpListener::bind(("127.0.0.1", p.port))
            .map_err(|_| "配对端口已占用，请关闭占用程序后重试，或移除后重新添加")?;
        listener
            .set_nonblocking(true)
            .map_err(|_| "无法启动本机服务")?;
        let token = p.token.clone();
        let id = p.manifest.id.clone();
        let hub = Arc::new(Mutex::new(Hub::new(p)));
        let active = Arc::new(AtomicBool::new(false));
        let stop = Arc::new(AtomicBool::new(false));
        let (state, enabled, exit) = (hub.clone(), active.clone(), stop.clone());
        let worker = thread::Builder::new()
            .name("community-agent".into())
            .spawn(move || {
                while !exit.load(Ordering::Acquire) {
                    if enabled.load(Ordering::Acquire) {
                        if let Ok((stream, peer)) = listener.accept() {
                            if peer.ip().is_loopback() {
                                let _ = serve(stream, &token, &state, &enabled);
                            }
                            continue;
                        }
                    }
                    thread::park_timeout(Duration::from_millis(12));
                }
            })
            .map_err(|_| "无法创建本机服务")?;
        Ok(Self {
            id,
            hub,
            active,
            stop,
            worker: Some(worker),
            native: false,
        })
    }
    pub fn activate(&self) {
        self.active.store(true, Ordering::Release);
        if let Some(worker) = &self.worker {
            worker.thread().unpark();
        }
    }
}
impl Drop for Runtime {
    fn drop(&mut self) {
        self.active.store(false, Ordering::Release);
        self.stop.store(true, Ordering::Release);
        if let Some(worker) = self.worker.take() {
            worker.thread().unpark();
            // 外部监听需释放端口。原生适配器可能在等第三方 I/O，失效后不阻塞设备线程。
            if !self.native {
                let _ = worker.join();
            }
        }
        if let Ok(mut h) = self.hub.lock() {
            h.disconnect();
        }
    }
}

fn serve(
    mut stream: TcpStream,
    token: &str,
    hub: &Mutex<Hub>,
    enabled: &AtomicBool,
) -> std::io::Result<()> {
    // Windows 的 accept 可能继承监听套接字的非阻塞属性。读包前设置有界阻塞。
    stream.set_nonblocking(false)?;
    stream.set_write_timeout(Some(Duration::from_millis(250)))?;
    let deadline = Instant::now() + Duration::from_millis(700);
    let mut read = |chunk: &mut [u8]| {
        let remain = deadline
            .checked_duration_since(Instant::now())
            .filter(|d| !d.is_zero())
            .ok_or(std::io::ErrorKind::TimedOut)?;
        stream.set_read_timeout(Some(remain))?;
        stream.read(chunk)
    };
    let mut data = Vec::new();
    let end = loop {
        let mut buf = [0u8; 2048];
        let n = read(&mut buf)?;
        if n == 0 {
            return Ok(());
        }
        data.extend_from_slice(&buf[..n]);
        if let Some(pos) = data.windows(4).position(|w| w == b"\r\n\r\n") {
            if pos > 8192 {
                return Ok(());
            }
            break pos + 4;
        }
        if data.len() > 8192 {
            return Ok(());
        }
    };
    let Ok(header) = std::str::from_utf8(&data[..end]) else {
        return Ok(());
    };
    let mut lines = header.lines();
    let route = lines.next() == Some("POST /snapshot HTTP/1.1");
    let mut length = None;
    let mut auth = None;
    let mut invalid = false;
    for line in lines.filter(|l| !l.is_empty()) {
        let Some((key, value)) = line.split_once(':') else {
            return Ok(());
        };
        match key.trim().to_ascii_lowercase().as_str() {
            "content-length" if length.is_none() => {
                length = Some(value.trim().parse::<usize>().unwrap_or(0))
            }
            "authorization" if auth.is_none() => auth = Some(value.trim()),
            "content-length" | "authorization" | "transfer-encoding" | "origin" => invalid = true,
            _ => {}
        }
    }
    let authorized = auth == Some(format!("Bearer {token}").as_str());
    let len = length.unwrap_or_default();
    let (status, body) = if !route || invalid || !(1..=1024 * 1024).contains(&len) {
        ("400 Bad Request", "{}".into())
    } else {
        while data.len() < end + len {
            let mut buf = [0u8; 8192];
            let size = buf.len().min(end + len - data.len());
            let n = read(&mut buf[..size])?;
            if n == 0 {
                return Ok(());
            }
            data.extend_from_slice(&buf[..n]);
        }
        if !authorized || !enabled.load(Ordering::Acquire) {
            ("401 Unauthorized", "{}".into())
        } else {
            let result = serde_json::from_slice::<Update>(&data[end..end + len])
                .ok()
                .and_then(|u| hub.lock().ok()?.update(u).ok());
            match result {
                Some(command) if enabled.load(Ordering::Acquire) => {
                    ("200 OK", serde_json::json!({"command":command}).to_string())
                }
                _ => ("409 Conflict", "{}".into()),
            }
        }
    };
    write!(stream,"HTTP/1.1 {status}\r\nContent-Type: application/json\r\nCache-Control: no-store\r\nConnection: close\r\nContent-Length: {}\r\n\r\n{}",body.len(),body)
}
