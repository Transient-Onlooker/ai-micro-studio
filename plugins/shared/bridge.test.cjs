const {test}=require('node:test');const assert=require('node:assert/strict');
const {validCommand}=require('./bridge.cjs');const {adapter}=require('../cursor/adapter.cjs');
test('命令绑定实例、会话、过期时间，拒绝重放和未知动作',()=>{
  const c={id:'cmd',instance:'one',action:'open',session:'a',expiresAt:2000};const rows=[{id:'a'}];
  assert(validCommand(c,'one',rows,new Set(),1000));
  for(const patch of [{instance:'two'},{action:'approve'},{session:'other'},{expiresAt:1000},{expiresAt:4000},{expiresAt:undefined}])assert(!validCommand({...c,...patch},'one',rows,new Set(),1000));
  assert(!validCommand(c,'one',rows,new Set(['cmd']),1000));
});
test('Cursor 只绑定当前本地工作区，按 ID 打开同名对话，多窗格不猜选中',async()=>{
  let selected=['a'],calls=[];
  const vscode={workspace:{workspaceFolders:[{uri:{scheme:'file',fsPath:'E:\\project'}}]},window:{state:{focused:true}},commands:{async executeCommand(command,...args){calls.push([command,...args]);if(command==='composer.openComposer')selected=[args[0]];return selected;}}};
  const api=adapter(vscode,['composer.openComposer','composer.getOrderedSelectedComposerIds']);const rows=[{id:'a',title:'同名',project:'E:\\project'},{id:'b',title:'同名',project:'E:\\project'},{id:'other',project:'E:\\other'}];
  assert.equal((await api.snapshot(rows)).sessions.length,2);
  assert(await api.open('b',rows,Date.now()+2000));assert.equal(calls.find(c=>c[0]==='composer.openComposer')[1],'b');
  selected=['a','b'];assert.equal((await api.snapshot(rows)).selected,null);
  assert.equal(await api.open('other',rows,Date.now()+2000),false);
  vscode.window.state.focused=false;assert.equal(await api.open('a',rows,Date.now()+2000),false);
});

test('macOS 凭据使用 Application Support，不能回退到 Windows 目录',()=>{
 const {configRoot}=require('./bridge.cjs');
 assert.equal(configRoot('darwin',{APPDATA:'/wrong'},'/Users/test'),'/Users/test/Library/Application Support/cn.diyshare.ai-micro.companion');
 assert.throws(()=>configRoot('win32',{},'/wrong'));
 assert.throws(()=>configRoot('linux',{},'/home/test'));
});

test('macOS 工作区不能因大小写被错误路由到其他目录',async()=>{
 const vscode={workspace:{workspaceFolders:[{uri:{scheme:'file',fsPath:'/Users/test/Project'}}]},window:{state:{focused:true}},commands:{async executeCommand(){return ['safe'];}}};
 const api=adapter(vscode,['composer.openComposer','composer.getOrderedSelectedComposerIds']);
 const view=await api.snapshot([{id:'safe',project:'/Users/test/Project'},{id:'other',project:'/Users/test/project'}]);
 assert.deepEqual(view.sessions.map(r=>r.id),['safe']);
});
