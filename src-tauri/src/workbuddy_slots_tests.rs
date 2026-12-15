//! 使用隔离目录和合成元数据验证动态分配，不修改真实聊天数据库。
use super::*;
fn item(id:&str,t:u64,code:u8)->Session {Session {id:id.into(),title:id.into(),project:String::new(),state:String::new(),code,updated:t,focused_at:0,archived:false,mapped:true}}
fn initial()->Vec<Session> {(0..6).map(|i|item(&format!("s{i}"),100-i,1)).collect()}
fn ids(s:&Service)->Vec<String> {s.prefs.slots.iter().map(|b|b.id.clone().unwrap_or_default()).collect()}
#[test] fn latest_work_moves_to_first_and_equal_times_are_deterministic() {
 let d=tempfile::tempdir().unwrap();let mut s=Service::open(d.path());let mut rows=initial();s.refresh(Ok(rows.clone()),true);
 rows.push(item("new",200,1));s.refresh(Ok(rows.clone()),true);assert_eq!(ids(&s),["new","s0","s1","s2","s3","s4"]);
 rows[5].updated=300;s.refresh(Ok(rows.clone()),true);assert_eq!(ids(&s),["s5","new","s0","s1","s2","s3"]);
 let before=ids(&s);rows.reverse();s.refresh(Ok(rows),true);assert_eq!(ids(&s),before);
 let mut equal=initial();for row in &mut equal {row.updated=400;}s.refresh(Ok(equal.into_iter().rev().collect()),true);assert_eq!(ids(&s),["s0","s1","s2","s3","s4","s5"]);
}
#[test] fn explicit_pins_stay_but_running_selected_and_pending_do_not_distort_recency() {
 let d=tempfile::tempdir().unwrap();let mut s=Service::open(d.path());let mut rows=initial();s.refresh(Ok(rows.clone()),true);
 s.change(s.revision,Some(2),Some("s2".into()),true,None).unwrap();
 rows[1].code=2;rows[2].code=3;s.selected=Some("s3".into());s.begin_open(4,"s4",Instant::now()).unwrap();
 rows.push(item("new",200,1));s.refresh(Ok(rows),true);assert_eq!(ids(&s),["new","s0","s2","s1","s3","s4"]);
 assert_eq!(s.feedback_slot(Instant::now()),Some(6),"灯光跟随会话的新位置");assert_eq!(s.confirmed_slot(),5);
 assert!(s.open_url(4,"s4").is_err(),"旧位置不能打开另一个会话");assert!(s.open_url(5,"s4").is_ok());
 s.change(s.revision,Some(2),Some("s2".into()),false,None).unwrap();s.reconcile_slots();assert_eq!(ids(&s),["new","s0","s1","s2","s3","s4"]);
}
#[test] fn restart_immediately_uses_latest_database_even_after_offline_updates() {
 let d=tempfile::tempdir().unwrap();let mut s=Service::open(d.path());let mut rows=initial();s.refresh(Ok(rows.clone()),true);drop(s);
 rows.push(item("offline",200,1));let mut s=Service::open(d.path());s.refresh(Ok(rows),true);assert_eq!(s.bound(0).as_deref(),Some("offline"));
}
#[test] fn legacy_view_timestamp_cannot_promote_a_september_chat() {
 let d=tempfile::tempdir().unwrap();let mut s=Service::open(d.path());let mut rows=initial();s.refresh(Ok(rows.clone()),true);
 rows.push(item("september",1,1));s.change(s.revision,Some(0),None,false,None).unwrap();
 s.prefs.slots[0]=Binding{id:Some("september".into()),pinned:false};s.persist(s.prefs.clone()).unwrap();
 s.activity.activity.insert("september".into(),999999);s.persist_activity();drop(s);
 let mut s=Service::open(d.path());s.refresh(Ok(rows),true);assert_eq!(ids(&s),["s0","s1","s2","s3","s4","s5"]);
 assert_eq!(s.sessions.iter().find(|s|s.id=="september").unwrap().updated,1);
}
#[test] fn missing_or_corrupt_old_activity_file_does_not_freeze_order() {
 for corrupt in [false,true] {
  let d=tempfile::tempdir().unwrap();let mut s=Service::open(d.path());let mut rows=initial();s.refresh(Ok(rows.clone()),true);drop(s);
  let checkpoint=d.path().join("workbuddy-session-activity.json");if corrupt {fs::write(&checkpoint,"bad").unwrap();}else{fs::remove_file(&checkpoint).unwrap();}
  rows.push(item("new",500,1));let mut s=Service::open(d.path());s.refresh(Ok(rows),true);assert_eq!(s.bound(0).as_deref(),Some("new"));
 }
}
#[test] fn disabled_and_read_failure_preserve_slots_deleted_unpinned_backfills() {
 let d=tempfile::tempdir().unwrap();let mut s=Service::open(d.path());let mut rows=initial();s.refresh(Ok(rows.clone()),true);
 s.change(s.revision,Some(0),Some("s0".into()),true,None).unwrap();let before=ids(&s);
 s.change(s.revision,None,None,false,Some(false)).unwrap();rows.push(item("new",300,1));s.refresh(Ok(rows.clone()),true);assert_eq!(ids(&s),before);
 s.change(s.revision,None,None,false,Some(true)).unwrap();s.refresh(Err("locked".into()),true);assert_eq!(ids(&s),before);
 rows.retain(|r|r.id!="s0" && r.id!="s3");s.refresh(Ok(rows),true);assert_eq!(ids(&s),["s0","new","s1","s2","s4","s5"]);
}
#[test] fn viewing_old_chat_only_changes_selection_not_activity_or_order() {
 use std::io::Write;
 let d=tempfile::tempdir().unwrap();let log=d.path().join("renderer.log");fs::write(&log,"").unwrap();
 let mut s=Service::open(d.path());let mut rows=initial();rows.push(item("old",1,1));s.refresh(Ok(rows),true);s.poll_focus(log.clone(),true,1000);
 let before=ids(&s);let line=serde_json::json!({"scope":"renderer","level":"info","message":["[expert-adoption-preview] mounted {\"conversationId\":\"old\",\"currentConversationId\":\"old\"}"]});
 writeln!(fs::OpenOptions::new().append(true).open(&log).unwrap(),"{line}").unwrap();s.poll_focus(log.clone(),true,1001);s.reconcile_slots();assert_eq!(ids(&s),before);
 assert_eq!(s.selected.as_deref(),Some("old"));assert_eq!(s.activity.activity["old"],1);assert_eq!(s.confirmed_slot(),0);
 s.poll_focus(log,true,1002);s.reconcile_slots();assert_eq!(ids(&s),before);
}
#[test] fn catalog_keeps_old_bound_rows_outside_recent_window_and_uses_activity() {
 let d=tempfile::tempdir().unwrap();let p=d.path().join("workbuddy.db");let mut db=Connection::open(&p).unwrap();
 db.execute_batch("CREATE TABLE sessions(id TEXT,title TEXT,custom_title TEXT,status TEXT,updated_at INTEGER,last_activity_at INTEGER,deleted_at INTEGER);").unwrap();
 let tx=db.transaction().unwrap();for i in 0..2010 {tx.execute("INSERT INTO sessions VALUES(?1,?1,'','idle',?2,0,0)",rusqlite::params![format!("s{i}"),i]).unwrap();}tx.execute("UPDATE sessions SET last_activity_at=9000 WHERE id='s1'",[]).unwrap();tx.commit().unwrap();drop(db);
 let rows=read_catalog_for(&p,&["s0".into()]).unwrap();assert_eq!(rows.len(),2000);assert!(rows.iter().any(|s|s.id=="s0"));assert_eq!(rows.iter().find(|s|s.id=="s1").unwrap().updated,9000);
}

#[test] fn unread_completed_is_green_and_read_returns_white_with_priority_preserved() {
 let d=tempfile::tempdir().unwrap();let p=d.path().join("workbuddy.db");let db=Connection::open(&p).unwrap();
 db.execute_batch("CREATE TABLE sessions(id TEXT,title TEXT,custom_title TEXT,status TEXT,updated_at INTEGER,deleted_at INTEGER,unread INTEGER);").unwrap();
 let now=crate::workbuddy::now_ms() as i64;
 for (id,status,unread) in [("done","completed",Some(1)),("read","completed",Some(0)),("null","completed",None),("busy","running",Some(1)),("wait","waiting",Some(1)),("error","failed",Some(1)),("cancel","cancelled",Some(1)),("unknown","other",Some(1))] {
  db.execute("INSERT INTO sessions VALUES(?1,?1,'',?2,?3,0,?4)",rusqlite::params![id,status,now,unread]).unwrap();
 }
 let rows=read_catalog(&p).unwrap();
 for (id,code) in [("done",4),("read",6),("null",6),("busy",2),("wait",3),("error",5),("cancel",1),("unknown",6)] {assert_eq!(rows.iter().find(|s|s.id==id).unwrap().code,code,"{id}");}
 let mut service=Service::open(d.path());service.refresh(Ok(rows.into_iter().filter(|s|s.id=="done").collect()),true);assert_eq!(service.frame().0,"400000");
 db.execute("UPDATE sessions SET unread=0 WHERE id='done'",[]).unwrap();
 service.refresh(Ok(read_catalog(&p).unwrap().into_iter().filter(|s|s.id=="done").collect()),true);assert_eq!(service.frame().0,"600000");assert_eq!(service.bound(0).as_deref(),Some("done"));
}
