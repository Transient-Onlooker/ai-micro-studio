//! Windows 独立读句柄持续排空 Report 7，业务线程仍通过原有 Writer 写入。
use crate::protocol::Decoder;
use std::{
    sync::{
        atomic::{AtomicBool, Ordering},
        mpsc::{self, Receiver, RecvTimeoutError},
        Arc,
    },
    thread::{self, JoinHandle},
    time::{Duration, Instant},
};

const CAPACITY: usize = 64;
type Message = (Instant, String);

pub(super) struct Inbox {
    rx: Receiver<Message>,
    stop: Arc<AtomicBool>,
    worker: Option<JoinHandle<Result<(), String>>>,
}

impl Inbox {
    pub(super) fn open(device: hidapi::HidDevice) -> Result<Self, String> {
        Self::start(move |p| device.read_timeout(p, 20).map_err(|e| e.to_string()))
    }

    fn start(
        mut read: impl FnMut(&mut [u8]) -> Result<usize, String> + Send + 'static,
    ) -> Result<Self, String> {
        let (tx, rx) = mpsc::sync_channel(CAPACITY);
        let stop = Arc::new(AtomicBool::new(false));
        let done = stop.clone();
        let worker = thread::Builder::new()
            .name("studio-hid-in".into())
            .spawn(move || {
                let mut decoder = Decoder::default();
                let mut p = [0; 64];
                let mut received = Instant::now();
                while !done.load(Ordering::Acquire) {
                    let n = read(&mut p)?;
                    if n == 0 || p[0] != 7 {
                        continue;
                    }
                    if n >= 3 && p[2] & 1 != 0 {
                        received = Instant::now();
                    }
                    if let Some(line) = decoder.feed(&p[..n])? {
                        // 保留首片时间，业务线程繁忙时不能让过期按键重新生效。
                        tx.try_send((received, line))
                            .map_err(|_| "设备接收队列已满，需要重新连接")?;
                    }
                }
                Ok(())
            })
            .map_err(|e| e.to_string())?;
        Ok(Self {
            rx,
            stop,
            worker: Some(worker),
        })
    }

    fn finish(&mut self) -> Result<(), String> {
        self.stop.store(true, Ordering::Release);
        if let Some(worker) = self.worker.take() {
            worker.join().map_err(|_| "设备读取线程异常")??;
        }
        Ok(())
    }

    pub(super) fn read(&mut self) -> Result<Option<Message>, String> {
        // 断开或溢出后丢弃旧连接的待处理动作，交给原会话恢复流程。
        if self.worker.as_ref().is_some_and(|w| w.is_finished()) {
            self.finish()?;
            return Err("设备读取已停止".into());
        }
        match self.rx.recv_timeout(Duration::from_millis(10)) {
            Ok(message) => Ok(Some(message)),
            Err(RecvTimeoutError::Timeout) => Ok(None),
            Err(RecvTimeoutError::Disconnected) => {
                self.finish()?;
                Err("设备已断开".into())
            }
        }
    }
}

impl Drop for Inbox {
    fn drop(&mut self) {
        let _ = self.finish();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    #[ignore = "仅在指定序列号的 USB 实板上只读查询，不建立编辑会话"]
    fn usb_status_while_consumer_is_busy() -> Result<(), String> {
        let serial = std::env::var("AI_MICRO_TEST_SERIAL").map_err(|_| "缺少实板序列号")?;
        let api = hidapi::HidApi::new().map_err(|e| e.to_string())?;
        let matches: Vec<_> = api
            .device_list()
            .filter(|d| {
                d.vendor_id() == 0x303a
                    && d.product_id() == 0x8360
                    && matches!(d.bus_type(), hidapi::BusType::Usb)
                    && d.usage_page() == 0xff31
                    && d.usage() == 1
                    && d.serial_number() == Some(serial.as_str())
            })
            .collect();
        if matches.len() != 1 {
            return Err("未找到唯一指定的实板".into());
        }
        let info = matches[0];
        let mut inbox = Inbox::open(info.open_device(&api).map_err(|e| e.to_string())?)?;
        let writer = crate::windows_hid::Writer::open(info.path(), false)?;
        let request = crate::protocol::packets("AMSTATUS")?[0];
        let mut initial = None;
        for _ in 0..5 {
            // 模拟业务线程连续 600 ms 不取消息，后台读线程应持续收齐四份长回复。
            for _ in 0..4 {
                writer.write(&request, Duration::from_millis(500))?;
                thread::sleep(Duration::from_millis(150));
            }
            for _ in 0..4 {
                let deadline = Instant::now() + Duration::from_secs(2);
                let line = loop {
                    if Instant::now() >= deadline {
                        return Err("实板只读查询超时".into());
                    }
                    if let Some((_, line)) = inbox.read()? {
                        break line;
                    }
                };
                let json = line.strip_prefix("AMSTATUS\t").ok_or("应答类型不符")?;
                let state: serde_json::Value =
                    serde_json::from_str(json).map_err(|e| e.to_string())?;
                if state["online"] != false || state["transport"] != "usb" {
                    return Err("请保持设备空闲且使用 USB".into());
                }
                let identity = serde_json::json!([
                    state["firmwareVersion"],
                    state["channel"],
                    state["layer"],
                    state["generation"],
                    state["configCrc"]
                ]);
                assert_eq!(&identity, initial.get_or_insert_with(|| identity.clone()));
            }
        }
        println!("20 USB status replies {initial:?}");
        Ok(())
    }

    #[test]
    fn delayed_consumer_keeps_long_replies_ordered_and_timestamped() {
        let (tx, rx) = mpsc::channel();
        let mut packets = vec![[6; 20]];
        let mut messages = Vec::new();
        for i in 0..4 {
            let message = format!("AMSTATUS\t{i}{}", "x".repeat(850));
            let count = message.len().div_ceil(15);
            for (idx, bytes) in message.as_bytes().chunks(15).enumerate() {
                let mut p = [0; 20];
                p[..5].copy_from_slice(&[
                    7,
                    0xa1,
                    u8::from(idx == 0) | (u8::from(idx + 1 == count) << 1),
                    idx as u8,
                    bytes.len() as u8,
                ]);
                p[5..5 + bytes.len()].copy_from_slice(bytes);
                packets.push(p);
            }
            messages.push(message);
        }
        let mut packets = packets.into_iter();
        let mut signalled = false;
        let mut inbox = Inbox::start(move |p| {
            if let Some(frame) = packets.next() {
                p[..20].copy_from_slice(&frame);
                return Ok(20);
            }
            if !signalled {
                tx.send(Instant::now()).unwrap();
                signalled = true;
            }
            thread::sleep(Duration::from_millis(1));
            Ok(0)
        })
        .unwrap();
        let end = rx.recv_timeout(Duration::from_secs(3)).unwrap();
        for expected in messages {
            let (at, line) = inbox.read().unwrap().unwrap();
            assert_eq!(line, expected);
            assert!(at <= end);
        }
        assert!(inbox.read().unwrap().is_none());
    }

    #[test]
    fn overload_and_bad_fragment_stop_the_reader() {
        for (flags, reason) in [(3, "队列已满"), (2, "缺首片")] {
            let mut inbox = Inbox::start(move |p| {
                p[..6].copy_from_slice(&[7, 161, flags, 0, 1, b'A']);
                Ok(20)
            })
            .unwrap();
            let until = Instant::now() + Duration::from_secs(3);
            while !inbox.worker.as_ref().unwrap().is_finished() && Instant::now() < until {
                thread::sleep(Duration::from_millis(1));
            }
            assert!(inbox.read().unwrap_err().contains(reason));
        }
    }
}
