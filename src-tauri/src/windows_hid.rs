//! Windows HID 限时写入。退出旧连接前收回待完成 I/O，避免晚到的按键报告。
use std::{ffi::CStr, fs::{File, OpenOptions}, io, os::windows::{fs::OpenOptionsExt, io::{AsRawHandle, FromRawHandle, OwnedHandle}}, time::Duration};
use windows_sys::Win32::{
    Foundation::{ERROR_IO_PENDING, WAIT_OBJECT_0, WAIT_TIMEOUT},
    Storage::FileSystem::WriteFile,
    System::{IO::{CancelIoEx, DeviceIoControl, GetOverlappedResult, OVERLAPPED}, Threading::{CreateEventW, WaitForSingleObject}},
};

pub struct Writer { file: File, bluetooth: bool }

impl Writer {
    pub fn open(path: &CStr, bluetooth: bool) -> Result<Self, String> {
        let path = path.to_str().map_err(|_| "HID 路径编码无效")?;
        let file = OpenOptions::new().write(true).share_mode(3)
            .custom_flags(0x40000000 /* FILE_FLAG_OVERLAPPED */)
            .open(path).map_err(|e| e.to_string())?;
        Ok(Self { file, bluetooth })
    }

    pub fn write(&self, packet: &[u8], timeout: Duration) -> Result<(), String> {
        let event = unsafe { CreateEventW(std::ptr::null(), 1, 0, std::ptr::null()) };
        if event.is_null() { return Err(io::Error::last_os_error().to_string()); }
        // event、OVERLAPPED 和 packet 必须存活到取消后的完成通知被收回。
        let event = unsafe { OwnedHandle::from_raw_handle(event) };
        let mut operation: OVERLAPPED = unsafe { std::mem::zeroed() };
        operation.hEvent = event.as_raw_handle();
        let handle = self.file.as_raw_handle();
        let mut count = 0;
        let ok = unsafe {
            if self.bluetooth {
                // HID_IN_CTL_CODE(101)，与 HidD_SetOutputReport 相同的操作。
                DeviceIoControl(handle, 0xB0195, packet.as_ptr().cast(), packet.len() as u32,
                    std::ptr::null_mut(), 0, &mut count, &mut operation)
            } else {
                WriteFile(handle, packet.as_ptr(), packet.len() as u32, &mut count, &mut operation)
            }
        };
        if ok == 0 {
            let error = io::Error::last_os_error();
            if error.raw_os_error() != Some(ERROR_IO_PENDING as i32) { return Err(error.to_string()); }
            let wait = unsafe { WaitForSingleObject(event.as_raw_handle(), timeout.as_millis().clamp(1, u32::MAX as u128 - 1) as u32) };
            if wait != WAIT_OBJECT_0 {
                let error = if wait == WAIT_TIMEOUT { "HID 写入超时".to_owned() } else { io::Error::last_os_error().to_string() };
                unsafe {
                    CancelIoEx(handle, &operation);
                    // 取消也可能与正常完成竞争；两种情况都必须等驱动归还缓冲区。
                    GetOverlappedResult(handle, &operation, &mut count, 1);
                }
                return Err(error);
            }
            if unsafe { GetOverlappedResult(handle, &operation, &mut count, 0) } == 0 {
                return Err(io::Error::last_os_error().to_string());
            }
        }
        if !self.bluetooth && count as usize != packet.len() { return Err("HID 短写".into()); }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::Instant;
    use windows_sys::Win32::{Foundation::{ERROR_PIPE_CONNECTED, INVALID_HANDLE_VALUE}, System::Pipes::{ConnectNamedPipe, CreateNamedPipeW}};

    fn blocked_pipe() -> (Writer, File) {
        let name = format!(r"\\.\pipe\ai-micro-write-test-{}", uuid::Uuid::new_v4());
        let wide: Vec<u16> = name.encode_utf16().chain(Some(0)).collect();
        let handle = unsafe { CreateNamedPipeW(wide.as_ptr(), 2 | 0x40000000, 0, 1, 1024, 1024, 0, std::ptr::null()) };
        assert_ne!(handle, INVALID_HANDLE_VALUE);
        let file = unsafe { File::from_raw_handle(handle) };
        let client = File::open(name).unwrap();
        let ok = unsafe { ConnectNamedPipe(handle, std::ptr::null_mut()) };
        assert!(ok != 0 || io::Error::last_os_error().raw_os_error() == Some(ERROR_PIPE_CONNECTED as i32));
        (Writer { file, bluetooth: false }, client)
    }

    #[test]
    fn stalled_windows_io_is_cancelled_before_returning() {
        let (writer, _client) = blocked_pipe();
        let started = Instant::now();
        // 真正填满内核管道，验证待完成 I/O 的超时、取消与回收，非模拟返回值。
        let error = writer.write(&vec![7; 65536], Duration::from_millis(30)).unwrap_err();
        assert!(error.contains("超时"), "{error}");
        assert!(started.elapsed() < Duration::from_secs(2));
    }

    #[test]
    fn disconnected_windows_io_returns_error() {
        let (writer, client) = blocked_pipe();
        drop(client);
        let started = Instant::now();
        assert!(writer.write(&[7; 20], Duration::from_millis(100)).is_err());
        assert!(started.elapsed() < Duration::from_secs(2));
    }
}
