// Cursor Agents 专用：只读取界面身份属性，不访问私有 React 状态、消息正文或工具参数。
function cursorAgentsDom(action,id,rows,expiresAt){
  if(document.body?.getAttribute('data-cursor-glass-mode')!=='true')throw Error('Please open the standalone Agents window');
  const visible=e=>e.getClientRects().length>0 && !e.closest('[aria-hidden="true"],[hidden]');
  const known=new Set(rows.map(r=>r.id));
  const paneIds=[...new Set(Array.from(document.querySelectorAll('[data-glass-agent-id]')).filter(visible).map(e=>e.getAttribute('data-glass-agent-id')))];
  const active=document.activeElement?.closest('[data-glass-agent-id]');
  const activeId=active && visible(active)?active.getAttribute('data-glass-agent-id'):null;
  // 未知窗格也参与唯一性检查，不能把焦点在未知会话时误报为另一个已绑定会话。
  const selected=activeId!==null?(known.has(activeId)?activeId:null):paneIds.length===1&&known.has(paneIds[0])?paneIds[0]:null;
  if(action==='snapshot')return {selected,focused:document.hasFocus(),sessions:rows};
  return false;
}
module.exports={cursorAgentsDom};
