//! 只读第三方会话索引：SQL 只投影标题、身份、工作区与状态字段，不返回消息正文。
use crate::deepseek::Row;
use rusqlite::{Connection, OpenFlags};
use std::{collections::BTreeMap, path::{Path,PathBuf}, time::Duration};

fn db(path:&Path)->Result<Connection,String>{
    let db=Connection::open_with_flags(path,OpenFlags::SQLITE_OPEN_READ_ONLY|OpenFlags::SQLITE_OPEN_NO_MUTEX).map_err(|_|"会话索引尚不可用")?;
    db.busy_timeout(Duration::from_millis(150)).map_err(|e|e.to_string())?;
    Ok(db)
}
fn valid_id(id:&str)->bool {!id.is_empty() && id.len()<=160 && id.bytes().all(|c|c.is_ascii_alphanumeric() || b"_.:-".contains(&c))}
fn table(db:&Connection,name:&str)->bool {db.query_row("SELECT count(*) FROM sqlite_master WHERE type='table' AND name=?",[name],|r|r.get::<_,i64>(0)).unwrap_or(0)>0}
fn cursor_root()->Result<PathBuf,String>{
    #[cfg(target_os="windows")] {Ok(PathBuf::from(std::env::var_os("APPDATA").ok_or("找不到用户目录")?).join("Cursor/User"))}
    #[cfg(target_os="macos")] {Ok(PathBuf::from(std::env::var_os("HOME").ok_or("找不到用户目录")?).join("Library/Application Support/Cursor/User"))}
    #[cfg(not(any(target_os="windows",target_os="macos")))] {Err("当前系统尚不支持 Cursor 索引".into())}
}
pub fn read(agent:&str)->Result<Vec<Row>,String>{
    match agent {
        "cursor"=>cursor(&cursor_root()?),
        _=>Err("此 Agent 由插件直接提供会话".into()),
    }
}
fn cursor(path:&Path)->Result<Vec<Row>,String>{
    let global=path.join("globalStorage/state.vscdb");
    let db=db(&global)?;
    // 当前 Cursor 使用独立头表；迁移后不再合并旧表，避免复活已删除会话。
    if table(&db,"composerHeaders") {return cursor_rows(&db,"SELECT value FROM composerHeaders WHERE isArchived=0 AND isSubagent=0 ORDER BY recency DESC LIMIT 512");}
    let mut merged=BTreeMap::<String,Row>::new();
    let mut databases=vec![global];
    if let Ok(entries)=std::fs::read_dir(path.join("workspaceStorage")) {for entry in entries.flatten().take(256){let p=entry.path().join("state.vscdb");if p.is_file(){databases.push(p);}}}
    for path in databases {let Ok(db)=db_read(&path) else {continue;};
        for name in ["ItemTable","cursorDiskKV"] {if !table(&db,name){continue;}
            let sql=format!("SELECT j.value FROM {name} t,json_each(t.value,'$.allComposers') j WHERE t.key IN ('composer.composerData','composer.composerHeaders') AND json_valid(t.value) LIMIT 512");
            for row in cursor_rows(&db,&sql)? {if merged.get(&row.id).is_none_or(|old|old.updated<row.updated){merged.insert(row.id.clone(),row);}}
        }
    }
    let mut rows:Vec<_>=merged.into_values().collect();rows.sort_by_key(|r|std::cmp::Reverse(r.updated));rows.truncate(512);Ok(rows)
}
fn db_read(path:&Path)->Result<Connection,String>{db(path)}
fn cursor_rows(db:&Connection,source:&str)->Result<Vec<Row>,String>{
    // 投影发生在 SQLite 内部，Rust 不读取正文、计划内容、工具参数。
    let sql=format!("SELECT json_extract(value,'$.composerId'),coalesce(json_extract(value,'$.name'),'Cursor 会话'),coalesce(json_extract(value,'$.lastUpdatedAt'),json_extract(value,'$.createdAt'),0),coalesce(json_extract(value,'$.workspaceIdentifier.folderUri'),'') ,coalesce(json_extract(value,'$.hasBlockingPendingActions'),0),coalesce(json_extract(value,'$.hasPendingPlan'),0),coalesce(json_extract(value,'$.unfinishedRunAt'),0),coalesce(json_extract(value,'$.hasUnreadMessages'),0) FROM ({source}) WHERE json_valid(value) AND coalesce(json_extract(value,'$.isArchived'),0)=0 AND coalesce(json_extract(value,'$.isDraft'),0)=0 AND coalesce(json_extract(value,'$.isBestOfNSubcomposer'),0)=0 AND json_extract(value,'$.subagentInfo.parentComposerId') IS NULL AND json_extract(value,'$.createdFromBackgroundAgent') IS NULL");
    let mut stmt=db.prepare(&sql).map_err(|_|"Cursor 索引格式暂不兼容")?;
    let rows=stmt.query_map([],|r|{
        let project:String=r.get(3)?;
        let project=reqwest::Url::parse(&project).ok().and_then(|u|u.to_file_path().ok()).map(|p|p.to_string_lossy().to_string()).unwrap_or(project);
        let pending=r.get::<_,i64>(4)?!=0;let plan=r.get::<_,i64>(5)?!=0;let running=r.get::<_,i64>(6)?.max(0) as u64;
        let code=if pending{3}else if plan{6}else if running>0 && crate::workbuddy::now_ms().saturating_sub(running)<1_800_000{2}else if r.get::<_,i64>(7)?!=0{4}else{1};
        Ok(Row{id:r.get(0)?,title:r.get::<_,String>(1)?.chars().take(160).collect(),project,updated:r.get::<_,i64>(2)?.max(0) as u64,code,request:None})
    }).map_err(|_|"Cursor 索引读取失败")?;
    rows.filter_map(|r|match r {Ok(r) if valid_id(&r.id) && !r.id.starts_with("task-")=>Some(Ok(r)),Ok(_)=>None,Err(_)=>Some(Err("Cursor 索引字段不兼容".into()))}).collect()
}
#[cfg(test)] mod tests {
    use super::*;
    #[test] fn cursor_filters_subagents_archives_and_projects_only_metadata(){
        let db=Connection::open_in_memory().unwrap();db.execute_batch("CREATE TABLE heads(value TEXT)").unwrap();
        for row in [serde_json::json!({"composerId":"main-1","name":"同名","hasBlockingPendingActions":true,"conversation":[{"text":"secret"}]}),serde_json::json!({"composerId":"child","subagentInfo":{"parentComposerId":"main-1"}}),serde_json::json!({"composerId":"archive","isArchived":true})] {db.execute("INSERT INTO heads VALUES (?)",[row.to_string()]).unwrap();}
        let rows=cursor_rows(&db,"SELECT value FROM heads").unwrap();assert_eq!(rows.len(),1);assert_eq!(rows[0].id,"main-1");assert_eq!(rows[0].code,3);assert!(!serde_json::to_string(&rows).unwrap().contains("secret"));
    }
}
