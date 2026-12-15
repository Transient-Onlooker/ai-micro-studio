use super::*;
use serde_json::json;
const MIB: usize=1024*1024;
fn record(root:&Path,i:u64,size:usize,archived:bool) {
    fs::create_dir_all(root).unwrap();
    let mut data=serde_json::to_vec(&json!({"sessionId":format!("local_{i}"),"cliSessionId":format!("engine-{i}"),"title":"合成测试会话","createdAt":i,"lastActivityAt":i,"isArchived":archived})).unwrap();
    if size>data.len(){data.resize(size,b' ');}
    fs::write(root.join(format!("local_{i}.json")),data).unwrap();
}
fn bindings(s:&Service)->Vec<String>{s.prefs.slots.iter().filter_map(|s|s.id.clone()).collect()}

#[test]
fn metadata_volume_no_longer_blocks_valid_sessions() {
 let d=tempfile::tempdir().unwrap();let root=d.path().join("sessions");for i in 1..=20{record(&root,i,2*MIB,false);}
 let mut cache=CatalogCache::new();
 for _ in 0..3{assert_eq!(read_catalog_cached(&[root.clone()],&mut cache).unwrap()[0].1.len(),20);}
 assert_eq!(cache.len(),20);
}
#[test]
fn archived_other_accounts_do_not_block_and_first_start_binds_recent_six() {
 let d=tempfile::tempdir().unwrap();let root=d.path().join("sessions");
 for i in 1..=12{record(&root.join("org/active"),i,0,false);}
 for i in 20..=40{record(&root.join("org/old-account"),i,2*MIB,true);}
 let mut s=Service::open(d.path());refresh(&mut s,&[root],&[],true,false,100);
 assert!(s.snapshot().error.is_none());assert_ne!(s.frame().0,"000000");
 assert_eq!(bindings(&s),(7..=12).rev().map(|i|format!("local_{i}")).collect::<Vec<_>>());
}
#[test]
fn individual_bad_files_are_isolated_and_recover_after_change() {
 let d=tempfile::tempdir().unwrap();let root=d.path().join("sessions");for i in 1..=6{record(&root,i,0,false);}
 record(&root,7,2*MIB+1,false);fs::write(root.join("local_8.json"),b"{").unwrap();
 let mut s=Service::open(d.path());let roots=[root.clone()];refresh(&mut s,&roots,&[],true,false,100);
 assert!(s.snapshot().error.is_none());assert_eq!(bindings(&s).len(),6);assert_ne!(s.frame().0,"000000");
 assert!(s.snapshot().notice.unwrap().contains("2"));
 record(&root,7,0,false);record(&root,8,0,false);refresh(&mut s,&roots,&[],true,false,101);
 assert!(s.snapshot().error.is_none());assert!(s.snapshot().notice.is_none());
 assert!(bindings(&s).contains(&"local_8".into()));
}
#[test]
fn many_records_and_unrelated_entries_do_not_abort_and_pins_survive_window() {
 let d=tempfile::tempdir().unwrap();let root=d.path().join("sessions");for i in 1..=6{record(&root,i,0,false);}
 let mut s=Service::open(d.path());let roots=[root.clone()];refresh(&mut s,&roots,&[],true,false,100);
 let index=s.prefs.slots.iter().position(|b|b.id.as_deref()==Some("local_1")).unwrap();
 s.change(s.revision,Some(index),Some("local_1".into()),true,None,None).unwrap();
 for i in 7..=1100{record(&root,i,0,false);}
 for i in 1..=5001{fs::write(root.join(format!("ignored-{i}.txt")),b"").unwrap();}
 refresh(&mut s,&roots,&[],true,false,2000);
 assert!(s.snapshot().error.is_none());assert!(s.sessions.len()<=RECENT_CATALOG_LIMIT+COUNT);
 assert_eq!(s.prefs.slots[index].id.as_deref(),Some("local_1"));assert!(s.prefs.slots[index].pinned);
 assert!(bindings(&s).contains(&"local_1100".into()));
 let restarted=Service::open(d.path());assert!(!restarted.load_error);assert_eq!(restarted.prefs,s.prefs);
}
#[test]
fn reactivated_old_session_returns_without_reordering_other_keys_or_bouncing() {
 let d=tempfile::tempdir().unwrap();let root=d.path().join("sessions");for i in 1..=12{record(&root,i,0,false);}
 let mut s=Service::open(d.path());let roots=[root.clone()];refresh(&mut s,&roots,&[],true,false,100);
 let before=bindings(&s);assert_eq!(before,(7..=12).rev().map(|i|format!("local_{i}")).collect::<Vec<_>>());
 let path=root.join("local_1.json");let mut m:serde_json::Value=serde_json::from_slice(&fs::read(&path).unwrap()).unwrap();
 m["lastActivityAt"]=json!(999999);fs::write(path,serde_json::to_vec(&m).unwrap()).unwrap();
 refresh(&mut s,&roots,&[],true,false,1000000);
 let after=bindings(&s);assert_eq!(after[..5],before[..5]);assert_eq!(after[5],"local_1");
 for _ in 0..10{refresh(&mut s,&roots,&[],true,false,1000001);assert_eq!(bindings(&s),after);}
}

#[test]
fn temporarily_unreadable_bound_file_keeps_its_key_without_stale_light() {
 let d=tempfile::tempdir().unwrap();let root=d.path().join("sessions");for i in 1..=8{record(&root,i,0,false);}
 let mut s=Service::open(d.path());let roots=[root.clone()];refresh(&mut s,&roots,&[],true,false,100);
 let before=bindings(&s);fs::write(root.join("local_8.json"),b"{").unwrap();
 refresh(&mut s,&roots,&[],true,false,101);
 assert!(s.snapshot().error.is_none());assert_eq!(bindings(&s),before);
 assert_eq!(s.frame().0,"066666");
 record(&root,8,0,false);refresh(&mut s,&roots,&[],true,false,102);
 assert_eq!(bindings(&s),before);assert_eq!(s.frame().0,"666666");
}

#[test]
fn current_source_temporarily_all_unreadable_keeps_account_and_bindings() {
    let d=tempfile::tempdir().unwrap();let root=d.path().join("sessions");
    let current=root.join("org").join("current");let other=root.join("org").join("other");
    for i in 101..=106 {record(&current,i,0,false);}
    for i in 1..=2 {record(&other,i,0,false);}
    let roots=[root];let mut s=Service::open(d.path());
    refresh(&mut s,&roots,&[],true,false,200);
    assert_eq!(s.prefs.source.as_deref(),Some(source_id(&current).as_str()));
    let before=s.prefs.clone();
    for i in 101..=106 {fs::write(current.join(format!("local_{i}.json")),b"{").unwrap();}
    refresh(&mut s,&roots,&[],true,false,201);
    assert_eq!(s.prefs,before,"temporary read failures must not persist a switch to another account");
    assert_eq!(s.frame().0,"000000");
    for i in 101..=106 {record(&current,i,0,false);}
    refresh(&mut s,&roots,&[],true,false,202);
    assert!(s.snapshot().error.is_none());assert_eq!(s.prefs,before);
}

#[test]
fn unreadable_recent_file_does_not_switch_to_an_older_account() {
    let d=tempfile::tempdir().unwrap();let root=d.path().join("sessions");
    let current=root.join("org").join("current");let other=root.join("org").join("other");
    for i in 1..=6 {record(&current,i,0,false);}
    record(&current,100,0,false);record(&other,50,0,false);
    let roots=[root];let mut s=Service::open(d.path());refresh(&mut s,&roots,&[],true,false,200);
    let before=s.prefs.clone();assert_eq!(s.prefs.source.as_deref(),Some(source_id(&current).as_str()));
    fs::write(current.join("local_100.json"),b"{").unwrap();
    for now in 201..=210 {
        refresh(&mut s,&roots,&[],true,false,now);
        assert_eq!(s.prefs.source,before.source);assert_eq!(s.prefs.slots,before.slots);
    }
    assert!(!bindings(&s).contains(&"local_50".into()));assert_eq!(s.frame().0,"066666");
    record(&current,100,0,false);refresh(&mut s,&roots,&[],true,false,202);
    assert_eq!(s.prefs,before);assert_eq!(s.frame().0,"666666");
}

#[test]
fn persistent_bad_file_allows_genuine_new_activity_in_other_account() {
    for corrupt_latest in [false,true] {
        for evidence in ["metadata","hook"] {
            let d=tempfile::tempdir().unwrap();let root=d.path().join("sessions");
            let current=root.join("org").join("current");let other=root.join("org").join("other");
            for i in 1..=6 {record(&current,i,0,false);}
            record(&current,100,0,false);record(&other,50,0,false);
            let roots=[root];let mut s=Service::open(d.path());refresh(&mut s,&roots,&[],true,false,200);
            let original=s.prefs.source.clone();
            fs::write(current.join(if corrupt_latest {"local_100.json"} else {"local_999.json"}),b"{").unwrap();
            for now in 201..=205 {refresh(&mut s,&roots,&[],true,false,now);assert_eq!(s.prefs.source,original);}
            let mut hooks=vec![];
            if evidence=="metadata" {
                let path=other.join("local_50.json");let mut m:serde_json::Value=serde_json::from_slice(&fs::read(&path).unwrap()).unwrap();
                m["lastActivityAt"]=json!(500);fs::write(path,serde_json::to_vec(&m).unwrap()).unwrap();
            } else {
                hooks.push(crate::claude::Session{id:"engine-50".into(),label:String::new(),state:"\u{6b63}\u{5728}\u{5904}\u{7406}".into(),running:true,updated:500,active_turn:None,completed_turn:None});
            }
            refresh(&mut s,&roots,&hooks,true,false,501);
            assert_eq!(s.prefs.source.as_deref(),Some(source_id(&other).as_str()));
            assert_eq!(bindings(&s),vec!["local_50".to_owned()]);
            assert!(s.snapshot().error.is_none());
        }
    }
}

#[test]
fn restart_retains_hook_selected_account_until_other_account_has_new_activity() {
    let d=tempfile::tempdir().unwrap();let root=d.path().join("sessions");
    let current=root.join("org").join("current");let other=root.join("org").join("other");
    for i in 1..=6 {record(&current,i,0,false);}
    record(&other,50,0,false);let roots=[root];let mut s=Service::open(d.path());
    let hook=crate::claude::Session{id:"engine-1".into(),label:String::new(),state:"本轮已结束".into(),running:false,updated:100,active_turn:None,completed_turn:None};
    refresh(&mut s,&roots,&[hook],true,false,101);let before=s.prefs.clone();
    assert_eq!(before.source.as_deref(),Some(source_id(&current).as_str()));
    s=Service::open(d.path());refresh(&mut s,&roots,&[],true,false,102);
    assert_eq!(s.prefs,before);
    record(&other,200,0,false);refresh(&mut s,&roots,&[],true,false,201);
    assert_eq!(s.prefs.source.as_deref(),Some(source_id(&other).as_str()));
    assert!(!s.activity.activity.contains_key("local_1"));
}

#[test]
fn legacy_upgrade_keeps_original_account_and_bindings_across_polls_and_restarts() {
    let d=tempfile::tempdir().unwrap();let root=d.path().join("sessions");
    let current=root.join("org").join("current");let other=root.join("org").join("other");
    for i in 1..=6 {record(&current,i,0,false);}
    let roots=[root];let mut s=Service::open(d.path());refresh(&mut s,&roots,&[],true,false,100);
    let before=s.prefs.clone();fs::remove_file(d.path().join("claude-session-activity.json")).unwrap();
    record(&other,50,0,false);record(&current,7,0,false);
    for _ in 0..3 {
        s=Service::open(d.path());
        for _ in 0..3 {refresh(&mut s,&roots,&[],true,false,101);assert_eq!(s.prefs.slots,before.slots);assert_eq!(s.prefs.source,before.source);}
    }
    record(&other,200,0,false);refresh(&mut s,&roots,&[],true,false,201);
    assert_eq!(s.prefs.source.as_deref(),Some(source_id(&other).as_str()));
}
