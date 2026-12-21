//! 复用设备 PREFS 协议，同时保存提示音与休眠时间，保留独立的待机设置。
use serde::{Deserialize,Serialize};
#[cfg(test)] use serde_json::json;
use std::sync::atomic::{AtomicU32,Ordering};
use crate::{native_keymap,update_transport::Connection};
static REQUEST:AtomicU32=AtomicU32::new(1);

#[derive(Clone,Debug,Serialize,Deserialize)]
#[serde(rename_all="camelCase",deny_unknown_fields)]
pub struct Volume {
    pub device_id:String, pub revision:u32, pub volume_percent:u8, pub sleep_minutes:u8,
    pub buzzer_enabled:bool, pub preview_supported:bool,
}

#[derive(Default,Serialize)]
#[serde(rename_all="camelCase")]
struct Request {
    id:u32,
    #[serde(skip_serializing_if="Option::is_none")] version:Option<u8>,
    #[serde(skip_serializing_if="Option::is_none")] revision:Option<u32>,
    #[serde(skip_serializing_if="Option::is_none")] sleep_minutes:Option<u8>,
    #[serde(skip_serializing_if="Option::is_none")] volume_percent:Option<u8>,
    #[serde(skip_serializing_if="Option::is_none")] standby_minutes:Option<u8>,
    #[serde(skip_serializing_if="Option::is_none")] standby_powered:Option<bool>,
    #[serde(skip_serializing_if="Option::is_none")] standby_bluetooth:Option<bool>,
}

// 直接解码固定协议字段，避免在发布构建的保存/回读路径中搬移大型动态 JSON 树。
#[derive(Clone,Debug,Deserialize)]
#[serde(rename_all="camelCase")]
struct Preferences {
    id:Option<u32>, ok:bool, #[serde(default)] error:String,
    version:Option<u8>, revision:Option<u32>, volume_percent:Option<u8>, sleep_minutes:Option<u8>,
    buzzer_enabled:Option<bool>, preview_supported:Option<bool>, storage_ready:Option<bool>,
    standby_minutes:Option<u8>, standby_powered:Option<bool>, standby_bluetooth:Option<bool>,
}
fn checked(v:&Preferences)->Result<(),String>{
    if !v.ok {return Err(match v.error.as_str(){
        "revision_conflict"=>"设备设置已变化，请重新读取后调节",
        "updating"=>"固件更新期间不能修改设备设置",
        "storage_failed"=>"设备保存失败，请重新读取检查",
        _=>"设备未接受设置，请更新固件后重试",
    }.into());}
    if v.version!=Some(1) || v.revision.is_none() || v.volume_percent.is_none_or(|n|n>100) ||
        v.sleep_minutes.is_none_or(|n|n>120) || v.buzzer_enabled.is_none() ||
        v.preview_supported.is_none() || v.storage_ready!=Some(true) {
        return Err("设备设置响应无效或存储尚未就绪".into());
    }
    if (v.standby_minutes.is_some() || v.standby_powered.is_some() || v.standby_bluetooth.is_some()) &&
        (v.standby_minutes.is_none_or(|n|!(1..=120).contains(&n)) || v.standby_powered.is_none() || v.standby_bluetooth.is_none()) {
        return Err("设备待机配置不完整，未修改设置".into());
    }
    Ok(())
}
fn snapshot(id:&str,v:&Preferences)->Result<Volume,String>{
    checked(v)?;Ok(Volume{device_id:id.into(),revision:v.revision.unwrap(),
        volume_percent:v.volume_percent.unwrap(),sleep_minutes:v.sleep_minutes.unwrap(),buzzer_enabled:v.buzzer_enabled==Some(true),preview_supported:v.preview_supported==Some(true)})
}
fn request(c:&mut Connection,verb:&str,mut payload:Request)->Result<Preferences,String>{
    let id=REQUEST.fetch_add(1,Ordering::Relaxed);payload.id=id;
    let payload=serde_json::to_string(&payload).map_err(|e|e.to_string())?;
    let v:Preferences=c.query_typed(&format!("{verb}\t{payload}"),&["CMPREFS\t"])?;
    if v.id!=Some(id){return Err("设备设置响应不匹配，请重新读取".into());}
    checked(&v)?;Ok(v)
}
#[cfg(test)]
pub fn read()->Result<Volume,String>{
    let _guard=native_keymap::ACCESS.try_lock().map_err(|_|"正在操作设备，请稍后重试")?;
    let mut c=Connection::open(None)?;read_locked(&mut c)
}
pub fn read_for(id:&str)->Result<Volume,String>{
    let _guard=native_keymap::ACCESS.try_lock().map_err(|_|"正在操作设备，请稍后重试")?;
    let mut c=Connection::open(Some(id))?;read_locked(&mut c)
}
pub(crate) fn read_locked(c:&mut Connection)->Result<Volume,String>{
    let v=request(c,"PREFS_GET",Request::default())?;snapshot(&c.serial,&v)
}
fn save_with(mut query:impl FnMut(&str,Request)->Result<Preferences,String>,revision:u32,volume:u8,sleep:Option<u8>)->Result<Preferences,String>{
    if volume>100{return Err("音量必须在 0–100% 之间".into());}
    if sleep.is_some_and(|n|n>120){return Err("自动休眠时间应为 0–120 分钟，0 表示从不".into());}
    let before=query("PREFS_GET",Request::default())?;checked(&before)?;
    if before.revision!=Some(revision){return Err("设备设置已变化，请重新读取后调节".into());}
    let sleep_minutes=sleep.or(before.sleep_minutes);
    if before.volume_percent==Some(volume) && sleep_minutes==before.sleep_minutes {return Ok(before);}
    let next=revision.checked_add(1).ok_or("设备设置版本已满")?;
    let payload=Request{version:Some(1),revision:Some(revision),sleep_minutes,volume_percent:Some(volume),
        standby_minutes:before.standby_minutes,standby_powered:before.standby_powered,standby_bluetooth:before.standby_bluetooth,..Request::default()};
    let saved=query("PREFS_SET",payload)?;checked(&saved)?;
    let actual=query("PREFS_GET",Request::default())?;checked(&actual)?;
    for reply in [&saved,&actual] {
        if reply.revision!=Some(next) || reply.volume_percent!=Some(volume) || reply.sleep_minutes!=sleep_minutes ||
            reply.standby_minutes!=before.standby_minutes || reply.standby_powered!=before.standby_powered || reply.standby_bluetooth!=before.standby_bluetooth {
            return Err("设备设置保存回读不一致，请重新读取检查".into());
        }
    }
    Ok(actual)
}
pub fn save(device_id:String,revision:u32,volume:u8,sleep:Option<u8>)->Result<Volume,String>{
    let _guard=native_keymap::ACCESS.try_lock().map_err(|_|"正在操作设备，请稍后重试")?;
    let mut c=Connection::open(Some(&device_id))?;
    let v=save_with(|verb,payload|request(&mut c,verb,payload),revision,volume,sleep)?;snapshot(&c.serial,&v)
}
#[cfg(test)]
pub fn preview(device_id:String,volume:u8)->Result<(),String>{preview_for(device_id,volume).map(|_|())}
pub fn preview_for(device_id:String,volume:u8)->Result<Volume,String>{
    if volume>100{return Err("音量必须在 0–100% 之间".into());}
    let _guard=native_keymap::ACCESS.try_lock().map_err(|_|"正在操作设备，请稍后重试")?;
    let mut c=Connection::open(Some(&device_id))?;
    let before=request(&mut c,"PREFS_GET",Request::default())?;
    if before.preview_supported!=Some(true){return Err("固件不支持音量试听，请更新固件".into());}
    request(&mut c,"PREFS_PREVIEW",Request{volume_percent:Some(volume),..Request::default()})?;
    snapshot(&c.serial,&before)
}
#[cfg(test)] mod tests {
    use super::*;
    fn prefs()->Preferences{serde_json::from_value(json!({"id":1,"ok":true,"error":"","version":1,"revision":7,"volumePercent":50,"sleepMinutes":23,"standbyMinutes":8,"standbyPowered":true,"standbyBluetooth":false,"storageReady":true,"buzzerEnabled":false,"previewSupported":true})).unwrap()}
    #[test] fn volume_save_preserves_sleep_and_standby_and_reads_back(){
        for volume in [0,17,100] {let mut state=prefs();let mut verbs=vec![];
            let result=save_with(|verb,payload|{verbs.push(verb.to_owned());if verb=="PREFS_SET" {
                assert_eq!(payload.sleep_minutes,Some(23));assert_eq!(payload.standby_minutes,Some(8));assert_eq!(payload.standby_powered,Some(true));assert_eq!(payload.standby_bluetooth,Some(false));
                state.volume_percent=payload.volume_percent;state.revision=Some(8);
            }Ok(state.clone())},7,volume,None).unwrap();
            assert_eq!(result.volume_percent,Some(volume));assert_eq!(verbs,["PREFS_GET","PREFS_SET","PREFS_GET"]);
        }
    }
    #[test] fn sleep_and_volume_share_one_write_and_protect_standby(){
        for (minutes,volume) in [(0,50),(120,100),(1,0),(15,50)] {
            let mut state=prefs();let mut writes=0;
            let result=save_with(|verb,payload|{
                if verb=="PREFS_SET" {
                    writes+=1;
                    assert_eq!(payload.standby_minutes,Some(8));
                    state.volume_percent=payload.volume_percent;
                    state.sleep_minutes=payload.sleep_minutes;
                    state.revision=Some(8);
                }
                Ok(state.clone())
            },7,volume,Some(minutes)).unwrap();
            assert_eq!((writes,result.sleep_minutes,result.volume_percent),(1,Some(minutes),Some(volume)));
        }
        assert!(save_with(|_,_|panic!("不得发送"),7,50,Some(121)).is_err());
        assert!(save_with(|_,_|Ok(prefs()),7,50,Some(15)).is_err());
        assert!(save_with(|_,_|Ok(prefs()),6,50,Some(0)).is_err());
    }
    #[test] fn conflicts_invalid_volume_and_readback_failure_are_rejected(){
        assert!(save_with(|_,_|Ok(prefs()),6,10,None).is_err());
        assert!(save_with(|_,_|panic!("不得发送"),7,101,None).is_err());
        assert!(save_with(|_,_|Ok(prefs()),7,10,None).is_err());
        let mut v=prefs();v.standby_powered=None;assert!(checked(&v).is_err());
        let mut calls=0;save_with(|verb,_|{calls+=1;assert_eq!(verb,"PREFS_GET");Ok(prefs())},7,50,None).unwrap();assert_eq!(calls,1);
    }
    #[test] fn volume_save_parses_complete_wire_responses(){
        let before=r#"{"id":777,"ok":true,"error":"","version":1,"revision":7,"sleepMinutes":15,"volumePercent":53,"buzzerEnabled":true,"storageReady":true,"previewSupported":true,"standbyMinutes":5,"standbyPowered":true,"standbyBluetooth":false}"#;
        let after=before.replace("\"revision\":7","\"revision\":8").replace("\"volumePercent\":53","\"volumePercent\":54");
        for _ in 0..1000 {
            let mut count=0;
            let result=save_with(|_,_|{count+=1;serde_json::from_str(if count==1 {before}else{&after}).map_err(|e|e.to_string())},7,54,None).unwrap();
            assert_eq!(result.volume_percent,Some(54));
        }
    }
    #[test] #[ignore="只读实体 USB 音量，需要显式指定序列号"]
    fn usb_read_volume(){let expected=std::env::var("AI_MICRO_TEST_SERIAL").unwrap();let actual=read().unwrap();assert_eq!(actual.device_id,expected);println!("DEVICE_VOLUME {}",serde_json::to_string(&actual).unwrap());}
    #[test] #[ignore="实体 USB 音量读写回归：静音试听，保存原音量；需显式指定序列号"]
    fn usb_preview_save_stress(){
        let expected=std::env::var("AI_MICRO_TEST_SERIAL").unwrap();
        let original=read().unwrap();assert_eq!(original.device_id,expected);
        for i in 0..30 {
            eprintln!("VOLUME_STRESS {i} preview");
            preview(expected.clone(),0).unwrap();
            eprintln!("VOLUME_STRESS {i} save");
            let saved=save(expected.clone(),original.revision,original.volume_percent,None).unwrap();
            assert_eq!(saved.volume_percent,original.volume_percent);assert_eq!(saved.revision,original.revision);
            #[cfg(target_os="windows")]
            unsafe {
                #[link(name="kernel32")] extern "system" {fn GetProcessHeap()->*mut std::ffi::c_void;fn HeapValidate(heap:*mut std::ffi::c_void,flags:u32,block:*const std::ffi::c_void)->i32;}
                assert_ne!(HeapValidate(GetProcessHeap(),0,std::ptr::null()),0,"进程堆损坏，轮次 {i}");
            }
        }
        println!("VOLUME_STRESS_OK volume={} revision={}",original.volume_percent,original.revision);
    }
    #[cfg(target_os="windows")]
    #[test] #[ignore="实体 USB HID 待完成读取释放与音量并行回归；需指定序列号"]
    fn usb_hid_lifecycle_stress(){
        let expected=std::env::var("AI_MICRO_TEST_SERIAL").unwrap();
        let api=hidapi::HidApi::new().unwrap();
        let info=api.device_list().find(|d|d.vendor_id()==0x303a && d.product_id()==0x8360 &&
            d.usage_page()==0xff31 && d.usage()==1 && d.serial_number()==Some(expected.as_str())).unwrap();
        let original=read().unwrap();assert_eq!(original.device_id,expected);
        for i in 0..100 {
            let device=info.open_device(&api).unwrap();
            let mut packet=[0;64];device.read_timeout(&mut packet,1).unwrap();
            drop(device);
            preview(expected.clone(),0).unwrap();
            let saved=save(expected.clone(),original.revision,original.volume_percent,None).unwrap();
            assert_eq!(saved.volume_percent,original.volume_percent);
            unsafe {
                #[link(name="kernel32")] extern "system" {fn GetProcessHeap()->*mut std::ffi::c_void;fn HeapValidate(heap:*mut std::ffi::c_void,flags:u32,block:*const std::ffi::c_void)->i32;}
                assert_ne!(HeapValidate(GetProcessHeap(),0,std::ptr::null()),0,"HID 释放后堆损坏，轮次 {i}");
            }
        }
        println!("HID_VOLUME_STRESS_OK rounds=100");
    }
    #[test] #[ignore="实体 USB 音量实际保存回归：改变一次后恢复原值；需指定序列号"]
    fn usb_volume_change_restore(){
        let expected=std::env::var("AI_MICRO_TEST_SERIAL").unwrap();
        let original=read().unwrap();assert_eq!(original.device_id,expected);
        let mut current=original.clone();
        for _ in 0..10 {
            preview(expected.clone(),0).unwrap();
            let changed=save(expected.clone(),current.revision,if original.volume_percent==100 {99}else{original.volume_percent+1},None).unwrap();
            current=save(expected.clone(),changed.revision,original.volume_percent,None).unwrap();
            assert_eq!(current.volume_percent,original.volume_percent);
        }
        println!("VOLUME_RESTORED rounds=10 {}",serde_json::to_string(&current).unwrap());
    }
}
