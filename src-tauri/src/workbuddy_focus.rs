//! 增量读取 WorkBuddy 当前视图元数据，不保存日志正文；没有新证据时不猜测选中会话。
use std::{fs, io::{Read,Seek,SeekFrom}, path::PathBuf, time::SystemTime};

const MAX_APPEND: u64=64*1024;
const MAX_LINE: usize=4096;
const FRESH_MS:u64=15_000;
pub struct Evidence {pub id:Option<String>,pub observed_at:u64}
struct Cursor {offset:u64,created:Option<SystemTime>,partial:Vec<u8>,discard:bool}
#[derive(Default)]
pub struct FocusTail {path:Option<PathBuf>,cursor:Option<Cursor>,current:Option<Evidence>,sequence:u64,mounted:Option<Evidence>}
enum View { Selected(Option<String>), Mounted(String), Unmounted(String) }
fn parse(line:&[u8])->Option<View> {
    let value:serde_json::Value=serde_json::from_slice(line).ok()?;
    if value["scope"]!="renderer" || value["level"]!="info" {return None;}
    let messages=value["message"].as_array()?;
    if messages.len()!=1 {return None;}
    let message=messages[0].as_str()?;
    let (body,kind)=if let Some(body)=message.strip_prefix("[perf] [heartbeat] appState ") {(body,0)}
        else if let Some(body)=message.strip_prefix("[expert-adoption-preview] mounted ") {(body,1)}
        else if let Some(body)=message.strip_prefix("[expert-adoption-preview] unmounted ") {(body,2)}
        else {return None;};
    let state:serde_json::Value=serde_json::from_str(body).ok()?;
    let current=state.get("currentConversationId")?;
    let id=if current.is_null() {None} else {
        let id=current.as_str()?;
        if id.is_empty() {None} else if crate::workbuddy_sessions::valid_id(id) {Some(id.to_string())} else {return None;}
    };
    if kind==0 {
        // 心跳可在程序已打开时补齐当前视图；隐藏窗口不作为当前会话。
        return Some(View::Selected(if state.get("docHidden")?.as_bool()? {None} else {id}));
    }
    let id=id?;
    if state["conversationId"].as_str()!=Some(&id) {return None;}
    Some(if kind==2 {View::Unmounted(id)} else {View::Mounted(id)})
}
impl FocusTail {
    pub fn set_path(&mut self,path:Option<PathBuf>) {
        if self.path!=path {self.path=path;self.reset();}
    }
    pub fn reset(&mut self) {self.cursor=None;self.current=None;self.mounted=None;}
    /// 心跳只能点亮已选灯，不能用于替换第七个会话。允许目录短暂晚于视图事件。
    pub fn take_opened(&mut self,foreground:bool,selected:Option<&str>,now:u64)->Option<String> {
        if !foreground || self.mounted.as_ref().is_some_and(|ev|now.saturating_sub(ev.observed_at)>2500) {
            self.mounted=None;
        }
        let id=selected?;
        if self.mounted.as_ref()?.id.as_deref()!=Some(id) {return None;}
        self.mounted.take()?.id
    }
    pub fn current(&self,now:u64)->Option<&Evidence> {self.current.as_ref().filter(|e|now>=e.observed_at && now-e.observed_at<=FRESH_MS)}
    pub fn poll(&mut self,now:u64) {
        if self.read_append(now).is_err() {self.reset();}
    }
    fn read_append(&mut self,now:u64)->Result<(),()> {
        let Some(path)=&self.path else {return Ok(());};
        let metadata=fs::symlink_metadata(path).map_err(|_|())?;
        if !metadata.is_file() || metadata.file_type().is_symlink() {return Err(());}
        let mut file=fs::File::open(path).map_err(|_|())?;
        let info=file.metadata().map_err(|_|())?;let size=info.len();let created=info.created().ok();
        let reset=self.cursor.as_ref().is_none_or(|c|c.created!=created || size<c.offset || size-c.offset>MAX_APPEND);
        if reset {
            // 首次接入、轮转、截断或大量积压均从末尾订阅，不重放历史焦点。
            self.current=None;self.mounted=None;self.cursor=Some(Cursor {offset:size,created,partial:vec![],discard:false});return Ok(());
        }
        let cursor=self.cursor.as_mut().unwrap();
        file.seek(SeekFrom::Start(cursor.offset)).map_err(|_|())?;
        let mut bytes=Vec::new();file.take(MAX_APPEND).read_to_end(&mut bytes).map_err(|_|())?;
        cursor.offset+=bytes.len() as u64;
        for byte in bytes {
            if byte==b'\n' {
                if !cursor.discard {
                    if let Some(event)=parse(&cursor.partial) {
                        let id=match event {View::Mounted(id)=>{
                            self.mounted=Some(Evidence{id:Some(id.clone()),observed_at:now});Some(id)
                        },View::Selected(id)=>id,View::Unmounted(id)=>{
                            if self.current.as_ref().and_then(|e|e.id.as_ref())!=Some(&id) {cursor.partial.clear();cursor.discard=false;continue;}
                            None
                        }};
                        if self.mounted.as_ref().is_some_and(|ev|ev.id!=id) {self.mounted=None;}
                        self.sequence=self.sequence.saturating_add(1);
                        self.current=Some(Evidence {id,observed_at:now});
                    }
                }
                cursor.partial.clear();cursor.discard=false;
            } else if !cursor.discard {
                if cursor.partial.len()<MAX_LINE {cursor.partial.push(byte);} else {cursor.partial.clear();cursor.discard=true;}
            }
        }
        Ok(())
    }
}


#[cfg(test)]
mod tests {
    use super::*;use std::io::Write;
    pub fn line(kind:&str,id:Option<&str>)->String {
        let body=if kind=="heartbeat" {serde_json::json!({"currentConversationId":id,"docHidden":false})}
            else {serde_json::json!({"currentConversationId":id,"conversationId":id})};
        let prefix=if kind=="heartbeat" {"[perf] [heartbeat] appState".to_string()} else {format!("[expert-adoption-preview] {kind}")};
        format!("{}\n",serde_json::json!({"scope":"renderer","level":"info","message":[format!("{prefix} {body}")]}))
    }
    fn append(path:&std::path::Path,s:&str) {fs::OpenOptions::new().append(true).open(path).unwrap().write_all(s.as_bytes()).unwrap();}
    #[test] fn follows_actual_views_handles_clear_expiry_and_ignores_old_history() {
        let dir=tempfile::tempdir().unwrap();let p=dir.path().join("renderer.log");fs::write(&p,line("mounted",Some("old"))).unwrap();
        let mut tail=FocusTail::default();tail.set_path(Some(p.clone()));tail.poll(100);assert!(tail.current(100).is_none());
        let next=line("mounted",Some("one"));append(&p,next.trim_end());tail.poll(200);assert!(tail.current(200).is_none());
        append(&p,"\n");tail.poll(300);assert_eq!(tail.current(300).unwrap().id.as_deref(),Some("one"));
        append(&p,&line("mounted",Some("two")));append(&p,&line("unmounted",Some("one")));tail.poll(400);
        assert_eq!(tail.current(400).unwrap().id.as_deref(),Some("two"));
        append(&p,&line("unmounted",Some("two")));tail.poll(500);assert!(tail.current(500).unwrap().id.is_none());
        append(&p,&line("heartbeat",Some("two")));tail.poll(600);assert_eq!(tail.current(600).unwrap().id.as_deref(),Some("two"));
        assert!(tail.current(600+FRESH_MS+1).is_none());
        append(&p,&line("heartbeat",None));tail.poll(700);assert!(tail.current(700).unwrap().id.is_none());
        fs::write(&p,line("mounted",Some("stale"))).unwrap();tail.poll(800);assert!(tail.current(800).is_none());
        append(&p,&line("mounted",Some("after")));tail.poll(900);assert_eq!(tail.current(900).unwrap().id.as_deref(),Some("after"));
        fs::remove_file(p).unwrap();tail.poll(1000);assert!(tail.current(1000).is_none());
    }
    #[test] fn only_fresh_foreground_mount_is_consumed_once_even_when_heartbeat_follows() {
        let d=tempfile::tempdir().unwrap();let p=d.path().join("renderer.log");fs::write(&p,"").unwrap();
        let mut tail=FocusTail::default();tail.set_path(Some(p.clone()));tail.poll(1);
        append(&p,&line("heartbeat",Some("a")));tail.poll(2);
        assert!(tail.take_opened(true,Some("a"),2).is_none());
        append(&p,&line("mounted",Some("a")));append(&p,&line("heartbeat",Some("a")));tail.poll(3);
        assert!(tail.take_opened(true,None,3).is_none());
        assert_eq!(tail.take_opened(true,Some("a"),803).as_deref(),Some("a"));
        assert!(tail.take_opened(true,Some("a"),804).is_none());
        append(&p,&line("mounted",Some("b")));tail.poll(805);
        assert!(tail.take_opened(false,None,805).is_none());
        assert!(tail.take_opened(true,Some("b"),806).is_none());
    }
    #[test] fn rejects_unrelated_or_invalid_lines_and_bounds_backlog() {
        assert!(parse(line("skip mount",Some("one")).as_bytes()).is_none());
        assert!(parse(line("mounted",Some("../bad")).as_bytes()).is_none());
        assert!(parse(line("mounted",Some("one")).replace("renderer","main").as_bytes()).is_none());
        assert!(parse(line("mounted",Some("one")).replace("mounted","reply mounted").as_bytes()).is_none());
        let hidden=line("heartbeat",Some("one")).replace("false","true");
        assert!(matches!(parse(hidden.as_bytes()),Some(View::Selected(None))));
        let dir=tempfile::tempdir().unwrap();let p=dir.path().join("renderer.log");fs::write(&p,"").unwrap();
        let mut tail=FocusTail::default();tail.set_path(Some(p.clone()));tail.poll(1);
        append(&p,&format!("{}{}", "x".repeat(MAX_LINE+1),line("mounted",Some("hidden"))));tail.poll(2);assert!(tail.current(2).is_none());
        append(&p,&line("mounted",Some("ok")));tail.poll(3);assert_eq!(tail.current(3).unwrap().id.as_deref(),Some("ok"));
        append(&p,&"x".repeat(MAX_APPEND as usize+1));tail.poll(4);assert!(tail.current(4).is_none());
    }
}
