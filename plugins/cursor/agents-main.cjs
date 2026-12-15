// 只导航已核验的本地主会话；使用 Cursor 自带的 openComposer 消息，不创建会话或调用工具。
async function openCursorAgents(expected,id,rows,expires){
  const valid=()=>typeof id==='string' && /^[A-Za-z0-9_.:-]{1,160}$/.test(id) && rows.filter(r=>r.id===id).length===1 && Date.now()<expires;
  if(!valid())return false;
  const require=process.getBuiltinModule('module').createRequire(process.execPath);
  const {BrowserWindow}=require('electron');
  const {fileURLToPath}=require('node:url');
  const norm=p=>process.platform==='win32'?p.replace(/\\/g,'/').toLowerCase():p;
  const matches=w=>{
    if(w.isDestroyed()||w.webContents.isDestroyed()||w.getParentWindow()||!w.getTitle().includes('Cursor Agents'))return false;
    try{const u=new URL(w.webContents.getURL());return u.protocol==='vscode-file:'&&u.hostname==='vscode-app'&&norm(fileURLToPath('file://'+u.pathname))===norm(expected);}catch{return false;}
  };
  const windows=BrowserWindow.getAllWindows().filter(matches);
  if(windows.length!==1||!valid())return false;
  const w=windows[0];if(w.webContents.isLoadingMainFrame())return false;
  if(w.isMinimized())w.restore();w.show();w.focus();
  const view=await w.webContents.executeJavaScript(`(()=>{
    const visible=e=>e.getClientRects().length>0&&!e.closest('[aria-hidden="true"],[hidden]');
    const ids=[...new Set(Array.from(document.querySelectorAll('[data-glass-agent-id]')).filter(visible).map(e=>e.getAttribute('data-glass-agent-id')))];
    const active=document.activeElement?.closest('[data-glass-agent-id]');
    return {glass:document.body?.getAttribute('data-cursor-glass-mode')==='true',focused:document.hasFocus(),blocked:Array.from(document.querySelectorAll('[role="dialog"],[aria-modal="true"],[role="menu"]')).some(visible),selected:active&&visible(active)?active.getAttribute('data-glass-agent-id'):ids.length===1?ids[0]:null};
  })()`,false);
  if(!view||view.glass!==true||view.focused!==true||view.blocked!==false||!valid()||!matches(w)||!w.isFocused())return false;
  const current=BrowserWindow.getAllWindows().filter(matches);if(current.length!==1||current[0]!==w)return false;
  if(view.selected!==id)w.webContents.send('vscode:openComposer',{composerId:id});
  return true; // 仅表示导航已提交；Rust 必须再取得 renderer 精确会话及焦点回执。
}
module.exports={openCursorAgents};
