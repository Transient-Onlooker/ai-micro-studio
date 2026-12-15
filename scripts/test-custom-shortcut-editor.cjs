// 隔离验证已有快捷键直接编辑、取消预设列表及录入保存，不连接设备或真实 Agent。
const { chromium } = require(process.env.AI_MICRO_PLAYWRIGHT_MODULE || 'playwright');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const origin = process.env.AI_MICRO_TEST_URL || 'http://127.0.0.1:14322';
const evidence = process.env.AI_MICRO_TEST_OUTPUT;
if (!evidence) throw Error('必须指定 AI_MICRO_TEST_OUTPUT');
(async () => {
  const browser = await chromium.launch({ headless: true, channel: 'msedge' });
  try {
    const page = await browser.newPage({ viewport: { width: 1120, height: 680 } });
    const errors = [];
    page.on('pageerror', e => { errors.push(String(e)); console.error('PAGE_ERROR',String(e)); });
    await page.route('**/custom-check?*', route => route.fulfill({contentType:'text/html; charset=utf-8',body:`<!doctype html><html><head><meta charset="utf-8"><link rel="stylesheet" href="/src/styles.css"></head><body><div id="root"></div><script type="module">
      import RefreshRuntime from '/@react-refresh';RefreshRuntime.injectIntoGlobalHook(window);window.$RefreshReg$=()=>{};window.$RefreshSig$=()=>type=>type;window.__vite_plugin_react_preamble_installed__=true;
      window.isTauri=true;window.__TAURI_INTERNALS__={invoke:async()=>({enabled:false,revision:1,slots:[],sessions:[],sources:[]})};
      const React=(await import('/node_modules/.vite/deps/react.js')).default;
      const {createRoot}=(await import('/node_modules/.vite/deps/react-dom_client.js')).default;
      const {Editor}=await import('/src/Editor.tsx');const {defaultConfig}=await import('/src/model.ts');
      const agent=new URLSearchParams(location.search).get('agent');
      const initial=defaultConfig();initial.activeAgentId=agent;initial.bindings[agent+':K07:press']={name:'我的复制',action:'shortcut',key:'C',modifiers:['Ctrl'],foregroundOnly:true};
      window.original=structuredClone(initial);window.saved=null;
      function App(){const [config,setConfig]=React.useState(initial);return React.createElement('div',{className:'app'},React.createElement('header',{className:'app-header'},'AI Micro Studio'),React.createElement('main',null,React.createElement(Editor,{config,agent,platform:'windows',busy:false,ready:true,onBack:()=>{},onIntegration:()=>{},onSave:async c=>{window.saved=structuredClone(c);setConfig(c);return true;}})));}
      createRoot(document.getElementById('root')).render(React.createElement(App));
    </script></body></html>`}));
    for (const agent of ['claude-desktop','workbuddy']) {
      await page.goto(origin+'/custom-check?agent='+agent);
      await page.getByRole('button',{name:/^K07/}).click();
      await page.getByRole('button',{name:'执行功能：自定义快捷键',exact:true}).waitFor();
      assert.equal(await page.getByLabel('普通按键',{exact:true}).inputValue(),'6');
      const save=page.getByRole('button',{name:'保存',exact:true});
      assert.equal(await save.isDisabled(),true);
      await page.locator('.function-picker-trigger').click();
      assert.equal(await page.getByRole('button',{name:'复制',exact:true}).count(),0);
      await page.getByRole('button',{name:'自定义快捷键',exact:true}).click();
      assert.equal(await save.isDisabled(),true);
      await page.getByRole('button',{name:'录入快捷键',exact:true}).click();
      await page.keyboard.press('Control+Shift+k');
      await save.click();
      await page.waitForFunction(()=>window.saved!==null);
      const saved=await page.evaluate(()=>window.saved);
      assert.deepEqual(saved.bindings[agent+':K07:press'].modifiers,['Ctrl','Shift']);
      assert.equal(saved.bindings[agent+':K07:press'].key,'K');
      assert.equal(saved.bindings[agent+':K07:press'].name,'我的复制');
      const original=await page.evaluate(()=>window.original.bindings);
      for(const [slot,value] of Object.entries(original)) if(slot!==agent+':K07:press') assert.deepEqual(saved.bindings[slot],value);
      assert.equal(await save.isDisabled(),true);
      await page.screenshot({path:path.join(evidence,agent+'-custom.png'),fullPage:true});
    }
    assert.deepEqual(errors,[]);
    console.log('CUSTOM_SHORTCUT_EDITOR_PASSED');
  } finally { await browser.close(); }
})().catch(e=>{console.error(e);process.exit(1);});
