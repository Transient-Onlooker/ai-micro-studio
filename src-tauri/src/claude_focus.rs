//! 只增量提取 Claude 自身输出的焦点会话 ID；不保存其他日志内容。
use std::{fs, io::{Read,Seek,SeekFrom}, path::PathBuf, time::SystemTime};

const MAX_APPEND: u64=64*1024;
const MAX_LINE: usize=4096;
const MARKER: &str=" [info] [CCD] LocalSessions.setFocusedSession: sessionId=";
pub struct Evidence {pub id:Option<String>,pub sequence:u64,pub observed_at:u64}
struct Cursor {offset:u64,created:Option<SystemTime>,partial:Vec<u8>,discard:bool}
#[derive(Default)]
pub struct FocusTail {path:Option<PathBuf>,cursor:Option<Cursor>,current:Option<Evidence>,sequence:u64}
fn parse(line:&[u8])->Option<Option<String>> {
    let line=std::str::from_utf8(line).ok()?.trim_end_matches('\r');
    let date=line.as_bytes().get(..19)?;
    for (i,b) in date.iter().enumerate() {
        let valid=match i {4|7=>*b==b'-',10=>*b==b' ',13|16=>*b==b':',_=>b.is_ascii_digit()};
        if !valid {return None;}
    }
    let id=line.get(19..)?.strip_prefix(MARKER)?;
    if id=="null" {Some(None)} else if crate::claude_sessions::valid_desktop_id(id) {Some(Some(id.into()))} else {None}
}
impl FocusTail {
    pub fn set_path(&mut self,path:Option<PathBuf>) {
        if self.path!=path {self.path=path;self.reset();}
    }
    pub fn reset(&mut self) {self.cursor=None;self.current=None;}
    pub fn current(&self)->Option<&Evidence> {self.current.as_ref()}
    pub fn sequence(&self)->u64 {self.sequence}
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
            self.current=None;self.cursor=Some(Cursor {offset:size,created,partial:vec![],discard:false});return Ok(());
        }
        let cursor=self.cursor.as_mut().unwrap();
        file.seek(SeekFrom::Start(cursor.offset)).map_err(|_|())?;
        let mut bytes=Vec::new();file.take(MAX_APPEND).read_to_end(&mut bytes).map_err(|_|())?;
        cursor.offset+=bytes.len() as u64;
        for byte in bytes {
            if byte==b'\n' {
                if !cursor.discard {
                    if let Some(id)=parse(&cursor.partial) {
                        self.sequence=self.sequence.saturating_add(1);
                        self.current=Some(Evidence {id,sequence:self.sequence,observed_at:now});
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
    fn line(id:&str)->String {format!("2026-10-27 08:00:00{MARKER}{id}\n")}
    fn append(path:&std::path::Path,data:&str) {fs::OpenOptions::new().append(true).open(path).unwrap().write_all(data.as_bytes()).unwrap();}
    #[test] fn follows_new_complete_focus_lines_and_clear_without_replaying_history() {
        let d=tempfile::tempdir().unwrap();let p=d.path().join("main.log");fs::write(&p,line("local_old")).unwrap();
        let mut tail=FocusTail::default();tail.set_path(Some(p.clone()));tail.poll(1);assert!(tail.current().is_none());
        let next=line("local_new");append(&p,&next[..next.len()-1]);tail.poll(2);assert!(tail.current().is_none());
        append(&p,"\n");tail.poll(3);assert_eq!(tail.current().unwrap().id.as_deref(),Some("local_new"));let seq=tail.sequence();
        tail.poll(4);assert_eq!(tail.sequence(),seq);
        append(&p,&line("null"));tail.poll(5);assert!(tail.current().unwrap().id.is_none());assert!(tail.sequence()>seq);
        fs::write(&p,line("local_stale")).unwrap();tail.poll(6);assert!(tail.current().is_none());
        append(&p,&line("local_after"));tail.poll(7);assert_eq!(tail.current().unwrap().id.as_deref(),Some("local_after"));
    }
    #[test] fn rejects_non_focus_lines_injections_and_large_backlog() {
        assert!(parse(format!("unrelated {}",line("local_1")).as_bytes()).is_none());
        assert!(parse(line("local_1?other=2").trim_end().as_bytes()).is_none());
        let d=tempfile::tempdir().unwrap();let p=d.path().join("main.log");fs::write(&p,"").unwrap();
        let mut tail=FocusTail::default();tail.set_path(Some(p.clone()));tail.poll(1);
        append(&p,&format!("{}{}", "x".repeat(MAX_LINE+1),line("local_hidden")));tail.poll(2);assert!(tail.current().is_none());
        append(&p,&line("local_ok"));tail.poll(3);assert_eq!(tail.current().unwrap().id.as_deref(),Some("local_ok"));
        append(&p,&"x".repeat(MAX_APPEND as usize+1));tail.poll(4);assert!(tail.current().is_none());
        fs::remove_file(&p).unwrap();tail.poll(5);assert!(tail.current().is_none());
    }
}
