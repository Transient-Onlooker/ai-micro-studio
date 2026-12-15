// 独立无头页面与模拟 Tauri 命令；不连接真实 Claude、不发送设备输入。
const {chromium}=require(process.env.AI_MICRO_PLAYWRIGHT_MODULE || 'playwright');
const assert=require('node:assert/strict');const fs=require('node:fs');const path=require('node:path');
const origin=process.env.AI_MICRO_TEST_URL || 'http://127.0.0.1:14320';
const evidence=process.env.AI_MICRO_TEST_OUTPUT;
if(!evidence)throw Error('必须指定 AI_MICRO_TEST_OUTPUT');
fs.mkdirSync(evidence,{recursive:true});
(async()=>{const browser=await chromium.launch({headless:true,channel:'msedge'});try{
 const page=await browser.newPage({viewport:{width:1120,height:680}});const errors=[];
 page.on('pageerror',e=>{errors.push(String(e));console.error('PAGE_ERROR',String(e));});
 await page.route('**/slot-check',route=>route.fulfill({contentType:'text/html; charset=utf-8',body:`<!doctype html><html><head><meta charset="utf-8"><link rel="stylesheet" href="/src/styles.css"></head><body><div id="root"></div>
 <script type="module">
 import RefreshRuntime from '/@react-refresh';RefreshRuntime.injectIntoGlobalHook(window);window.$RefreshReg$=()=>{};window.$RefreshSig$=()=>type=>type;window.__vite_plugin_react_preamble_installed__=true;
 window.isTauri=true;
 const sessions=Array.from({length:7},(_,i)=>({id:'local_'+(i+1),title:['优化登录页面','排查接口超时','编写测试用例','整理项目文档','修复安装流程','等待下一步','新建的第七个会话'][i],project:'同一个项目',state:['正在处理','等待批准','本轮已结束','已连接','发生错误','等待会话状态','正在处理'][i],code:[2,3,6,1,5,0,2][i],updated:i,focusedAt:0,archived:false,mapped:true}));
 window.board={enabled:true,revision:1,source:'one',sourceManual:false,sources:[{id:'one',label:'Claude · 7 个会话'},{id:'two',label:'Claude-3p · 7 个会话'}],slots:sessions.slice(0,6).map((session,index)=>({index,id:session.id,pinned:false,session})),sessions,waiting:1,selected:null,opening:null,notice:null,error:null,running:true};window.calls=[];
 window.__TAURI_INTERNALS__={invoke:async(cmd,args)=>{
   window.calls.push({cmd,args});
   if(cmd==='claude_session_slots')return structuredClone(window.board);
   if(cmd==='configure_claude_slots'){
     if(args.expectedRevision!==window.board.revision)throw Error('会话位置已变化，请重新选择');
     if(args.enabled!==null)window.board.enabled=args.enabled;
     if(args.source!=null && args.source!=='auto')throw Error('会话来源已改为自动识别');
     if(args.slot!==null)window.board.slots[args.slot]={index:args.slot,id:args.id,pinned:args.pinned,session:sessions.find(s=>s.id===args.id)||null};
     window.board.revision++;return structuredClone(window.board);
   }
   if(cmd==='open_claude_slot')return;
   throw Error(cmd);
 }};
 const React=(await import('/node_modules/.vite/deps/react.js')).default;const {createRoot}=(await import('/node_modules/.vite/deps/react-dom_client.js')).default;
 const {Editor}=await import('/src/Editor.tsx');const {defaultConfig}=await import('/src/model.ts');window.config={...defaultConfig(),activeAgentId:'claude-desktop'};
 window.originalBindings=JSON.stringify(window.config.bindings);
 createRoot(document.getElementById('root')).render(React.createElement(React.StrictMode,null,React.createElement('div',{className:'app'},React.createElement('header',{className:'app-header'},'AI Micro Studio · 隔离验收'),React.createElement('main',null,React.createElement(Editor,{config:window.config,agent:'claude-desktop',onBack:()=>{},onIntegration:()=>{},onSave:async()=>true,platform:'windows',busy:false,ready:false})))));
 </script></body></html>`}));
 await page.goto(origin+'/slot-check');
 // 多来源由桌面服务自动识别。使用返回的会话，保存绑定时不能写回旧的手选来源。
 await page.getByRole('button',{name:/K01，优化登录页面/}).click();
 const mode=page.getByLabel('六个 Agent 键模式');
 assert.equal(await mode.inputValue(),'sessions');
 await page.getByRole('button',{name:'会话设置',exact:true}).click();
 assert.equal(await page.getByLabel('Claude 会话来源').count(),0);
 await page.getByRole('button',{name:'打开这个会话',exact:true}).click();
 assert.deepEqual(await page.evaluate(()=>window.calls.find(c=>c.cmd==='open_claude_slot').args),{index:0,id:'local_1'});
 await page.getByLabel('固定在这个按键，不自动替换').check();
 await page.getByRole('button',{name:/K02，排查接口超时/}).click();
 await page.getByRole('dialog',{name:'还有未保存的修改'}).waitFor();
 await page.getByRole('button',{name:'保存并继续'}).click();
 assert.equal(await page.evaluate(()=>window.board.slots[0].pinned),true);
 await page.getByRole('button',{name:/K04，整理项目文档/}).click();
 await page.getByRole('button',{name:'会话设置',exact:true}).click();
 await page.getByLabel('绑定会话',{exact:true}).selectOption('local_7');
 await page.getByRole('button',{name:'保存',exact:true}).click();
 assert.equal(await page.evaluate(()=>window.board.slots[3].id),'local_7');
 assert.equal(await page.evaluate(()=>JSON.stringify(window.config.bindings)===window.originalBindings),true);
 // 自动替换后的未编辑面板应跟随刷新，不能错误地标记为用户未保存修改。
 await page.evaluate(()=>{window.board.slots[3]={index:3,id:'local_4',pinned:false,session:window.board.sessions[3]};window.board.revision++;});
 await page.waitForFunction(()=>document.querySelector('select[aria-label="绑定会话"]')?.value==='local_4');
 assert.equal(await page.getByRole('button',{name:'保存',exact:true}).isDisabled(),true);
 // 用户编辑期间其他位置发生变化：服务端必须拒绝旧版本写入。
 await page.getByLabel('绑定会话',{exact:true}).selectOption('local_7');
 await page.evaluate(()=>window.board.revision++);
 await page.getByRole('button',{name:'保存',exact:true}).click();
 await page.getByText('会话位置已变化，请重新选择',{exact:false}).waitFor();
 await page.getByRole('button',{name:'撤销修改',exact:true}).click();
 await page.getByRole('button',{name:'保存',exact:true}).isDisabled().then(disabled=>assert.equal(disabled,true));
 await mode.selectOption('shortcuts');
 await page.locator('.function-picker-trigger').waitFor();
 assert.equal(await page.evaluate(()=>JSON.stringify(window.config.bindings)===window.originalBindings),true);
 await mode.selectOption('sessions');
 await page.getByRole('button',{name:'打开这个会话',exact:true}).waitFor();
 // 保存会话绑定后再切模式，必须使用新版本号，不能被旧闭包中的版本拒绝。
 await page.getByLabel('固定在这个按键，不自动替换').check();
 await mode.selectOption('shortcuts');
 await page.getByRole('dialog',{name:'还有未保存的修改'}).waitFor();
 await page.getByRole('button',{name:'保存并继续'}).click();
 await page.locator('.function-picker-trigger').waitFor();
 assert.equal(await page.evaluate(()=>window.board.slots[3].pinned),true);
 await mode.selectOption('sessions');
 await page.getByRole('button',{name:'打开这个会话',exact:true}).waitFor();
 await page.locator('.editor').evaluate(el=>el.scrollTop=0);
 const size=await page.evaluate(()=>({width:innerWidth,height:innerHeight,scrollWidth:document.documentElement.scrollWidth,scrollHeight:document.documentElement.scrollHeight}));
 assert.equal(size.width,size.scrollWidth);assert.equal(size.height,size.scrollHeight);
 const save=await page.getByRole('button',{name:'保存',exact:true}).boundingBox();assert.ok(save && save.y+save.height<=680);
 await page.screenshot({path:path.join(evidence,'claude-six-sessions.png'),fullPage:true});
 await page.setViewportSize({width:800,height:560});
 await page.locator('.editor').evaluate(el=>el.scrollTop=el.scrollHeight);
 const narrow=await page.evaluate(()=>({width:innerWidth,scrollWidth:document.documentElement.scrollWidth}));assert.equal(narrow.width,narrow.scrollWidth);
 await page.screenshot({path:path.join(evidence,'claude-six-sessions-small.png'),fullPage:true});
 const narrowSave=await page.getByRole('button',{name:'保存',exact:true}).boundingBox();
 const workspace=await page.locator('.config-workspace').boundingBox();
 assert.ok(narrowSave && workspace && narrowSave.y+narrowSave.height<=workspace.y+workspace.height && narrowSave.y+narrowSave.height<=560,'小窗口的保存按钮必须完整可见');
 assert.equal(await page.evaluate(()=>window.calls.some(c=>c.cmd==='configure_claude_slots' && c.args.source!=null)),false);
 await page.evaluate(()=>window.board.error='Claude 会话来源暂时不可用，请检查桌面应用是否已启动并等待服务重新识别。');
 await page.getByRole('alert').filter({hasText:/Claude 会话来源暂时不可用/}).waitFor();
 await page.locator('.editor').evaluate(el=>el.scrollTop=el.scrollHeight);
 const errorSave=await page.getByRole('button',{name:'保存',exact:true}).boundingBox();
 const keyboard=await page.locator('.keyboard').boundingBox();const panel=await page.locator('.config-workspace').boundingBox();
 assert.ok(errorSave && panel && errorSave.y+errorSave.height<=panel.y+panel.height);
 assert.ok(keyboard && panel && keyboard.y+keyboard.height<=panel.y+panel.height,'来源提示不能挤出键盘');
 assert.deepEqual(errors,[]);fs.writeFileSync(path.join(evidence,'ui-tests.json'),JSON.stringify({passed:true,scope:'headless mock Tauri; no real desktop or device interaction',size,narrow,errors,checks:['定向打开载荷','未保存会话绑定保护','保存并继续','手动替换','自动更新面板','过期写入拒绝','快捷键配置保留','两种窗口尺寸']},null,2));
 console.log('CLAUDE_SLOTS_UI_PASSED');
}finally{await browser.close();}})().catch(e=>{console.error(e);process.exit(1)});
