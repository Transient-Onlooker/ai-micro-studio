const norm=p=>{const value=p.replace(/^file:\/\//,'').replace(/\\/g,'/').replace(/\/$/,'');return /^[a-z]:\//i.test(value)?value.toLowerCase():value;};
function adapter(vscode,commands) {
  const openCommand='composer.openComposer',selectedCommand='composer.getOrderedSelectedComposerIds';
  if(!commands.includes(openCommand)||!commands.includes(selectedCommand))throw Error('This Cursor version lacks the required session API');
  function filter(rows){
    const roots=(vscode.workspace.workspaceFolders||[]).filter(f=>f.uri.scheme==='file').map(f=>norm(f.uri.fsPath));
    // 不把另一个工作区的会话路由到当前窗口；空工作区只接收无工作区记录。
    return rows.filter(r=>roots.length?roots.includes(norm(r.project)):!r.project);
  }
  return {
    async snapshot(rows){const sessions=filter(rows);const ids=await vscode.commands.executeCommand(selectedCommand);
      const selected=Array.isArray(ids)&&ids.length===1&&sessions.some(r=>r.id===ids[0])?ids[0]:null;
      return {sessions,selected,focused:vscode.window.state.focused};
    },
    async open(id,rows,expiresAt){
      if(!vscode.window.state.focused || Date.now()>=expiresAt || !filter(rows).some(r=>r.id===id))return false;
      await vscode.commands.executeCommand(openCommand,id,{openInNewTab:true});
      // 精确打开后的回执检查；多窗格时不推测哪个窗格具有输入焦点。
      for(let n=0;n<10 && Date.now()<expiresAt;n++){
        const ids=await vscode.commands.executeCommand(selectedCommand);
        if(vscode.window.state.focused && Date.now()<expiresAt && Array.isArray(ids)&&ids.length===1&&ids[0]===id)return true;
        await new Promise(r=>setTimeout(r,50));
      }return false;
    }
  };
}
module.exports={adapter};
