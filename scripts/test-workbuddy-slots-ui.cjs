// 隔离 UI 回归，模拟三个 Agent 的命令，避免打开真实会话。
const {chromium}=require(process.env.AI_MICRO_PLAYWRIGHT_MODULE||'playwright');
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const origin=process.env.AI_MICRO_TEST_URL||'http://127.0.0.1:14320';
const out=process.env.AI_MICRO_TEST_OUTPUT;if(!out)throw Error('需要证据目录');fs.mkdirSync(out,{recursive:true});
(async()=>{const browser=await chromium.launch({headless:true,channel:'msedge'});try{
 for(const agent of ['workbuddy','claude-desktop','deepseek']){
  const prefix=agent==='deepseek'?'agent':agent==='workbuddy'?'workbuddy':'claude';
  const page=await browser.newPage({viewport:{width:1120,height:680}});const errors=[];page.on('pageerror',e=>errors.push(String(e)));
  await page.route('**/session-test',r=>r.fulfill({contentType:'text/html; charset=utf-8',body:`<!doctype html><html><head><meta charset="utf-8"><link rel="stylesheet" href="/src/styles.css"></head><body><div id="root"></div><script type="module">
import RefreshRuntime from '/@react-refresh';RefreshRuntime.injectIntoGlobalHook(window);window.$RefreshReg$=()=>{};window.$RefreshSig$=()=>type=>type;window.__vite_plugin_react_preamble_installed__=true;window.isTauri=true;
const sessions=Array.from({length:7},(_,i)=>({id:'session_'+i,title:'测试对话 '+(i+1),project:'',state:'空闲',code:1,updated:i,focusedAt:0,archived:false,mapped:true}));
window.board={enabled:true,revision:1,source:null,sourceManual:false,sources:[],slots:sessions.slice(0,6).map((session,index)=>({index,id:session.id,pinned:false,session})),sessions,waiting:1,selected:null,opening:null,notice:null,error:null,running:true};window.calls=[];
window.__TAURI_INTERNALS__={invoke:async(cmd,args)=>{window.calls.push({cmd,args});if(cmd==='${prefix}_session_slots')return structuredClone(window.board);if(cmd==='configure_${prefix}_slots'){if(args.expectedRevision!==window.board.revision)throw Error('会话位置已变化，请重新选择');if(args.enabled!==null)window.board.enabled=args.enabled;if(args.slot!==null)window.board.slots[args.slot]={index:args.slot,id:args.id,pinned:args.pinned,session:sessions.find(s=>s.id===args.id)||null};window.board.revision++;return structuredClone(window.board);}if(cmd==='open_${prefix}_slot')return;throw Error(cmd);}};
const React=(await import('/node_modules/.vite/deps/react.js')).default;const {createRoot}=(await import('/node_modules/.vite/deps/react-dom_client.js')).default;const {Editor}=await import('/src/Editor.tsx');const {defaultConfig}=await import('/src/model.ts');window.config={...defaultConfig(),activeAgentId:'${agent}'};window.bindingsBefore=JSON.stringify(window.config.bindings);
createRoot(document.getElementById('root')).render(React.createElement(React.StrictMode,null,React.createElement('div',{className:'app'},React.createElement('header',{className:'app-header'},'AI Micro Studio'),React.createElement('main',null,React.createElement(Editor,{config:window.config,agent:'${agent}',onBack:()=>{},onIntegration:()=>{},onSave:async()=>true,platform:'windows',busy:false,ready:false})))));
</script></body></html>`}));
  await page.goto(origin+'/session-test');await page.getByRole('button',{name:/K01，测试对话 1/}).click();
  assert.equal(await page.getByLabel('六个 Agent 键模式').inputValue(),'sessions');assert.equal(await page.locator('[data-key-mode="session"]').count(),6);
  const heading=await page.locator('.key-editor-heading').boundingBox(),mode=await page.getByLabel('六个 Agent 键模式').boundingBox();assert.ok(mode.x>heading.x+heading.width/2);
  await page.screenshot({path:path.join(out,`${prefix}-session-default.png`)});
  await page.getByRole('button',{name:'会话设置',exact:true}).click();await page.getByRole('button',{name:'打开这个会话',exact:true}).click();
  assert.deepEqual(await page.evaluate(()=>window.calls.find(c=>c.cmd.startsWith('open_')).args),{...(agent==='deepseek'?{agent}:{}),index:0,id:'session_0'});
  if(agent==='claude-desktop')await page.getByRole('checkbox',{name:'固定在这个按键，不自动替换'}).check();
  if(agent==='deepseek')await page.getByText(/按 DeepSeek Harness 会话最后更新时间从新到旧排列/).waitFor();
  await page.getByLabel('绑定会话',{exact:true}).selectOption('session_6');
  assert.equal(await page.getByRole('checkbox',{name:'固定在这个按键，不自动替换'}).isChecked(),true);
  await page.getByRole('button',{name:'保存',exact:true}).click();
  assert.equal(await page.evaluate(()=>window.board.slots[0].id),'session_6');
  assert.equal(await page.evaluate(()=>window.board.slots[0].pinned),true);
  await page.getByLabel('六个 Agent 键模式').selectOption('shortcuts');await page.getByPlaceholder('为这个动作命名').waitFor();
  assert.equal(await page.locator('[data-key-mode="session"]').count(),0);
  assert.equal(await page.evaluate(()=>JSON.stringify(window.config.bindings)===window.bindingsBefore),true);
  await page.getByLabel('六个 Agent 键模式').selectOption('sessions');await page.getByLabel('绑定会话',{exact:true}).waitFor();
  assert.equal(await page.getByLabel('绑定会话',{exact:true}).inputValue(),'session_6');
  assert.equal((await page.evaluate(()=>window.calls)).some(c=>c.cmd.includes(prefix==='workbuddy'?'claude':'workbuddy')),false);
  assert.deepEqual(errors,[]);await page.close();console.log(`${prefix}: default sessions, six keycaps, right mode selector, open/bind, mode roundtrip and Agent isolation PASS`);
 }
}finally{await browser.close();}})().catch(e=>{console.error(e);process.exitCode=1;});
