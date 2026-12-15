// 隔离页面模拟 Tauri 命令，验证真实 React 界面；不连接硬件或修改用户配置。
const { chromium } = require(process.env.AI_MICRO_PLAYWRIGHT_MODULE || 'playwright');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const origin = process.env.AI_MICRO_TEST_URL || 'http://127.0.0.1:14322';
const evidence = process.env.AI_MICRO_TEST_OUTPUT;
if (!evidence) throw Error('必须指定 AI_MICRO_TEST_OUTPUT');
fs.mkdirSync(evidence, { recursive: true });
(async () => {
  const browser = await chromium.launch({ headless: true, channel: 'msedge' });
  try {
    const page = await browser.newPage({ viewport: { width: 1120, height: 680 } });
    const errors = [];
    page.on('pageerror', e => { errors.push(String(e)); console.error('PAGE_ERROR', String(e)); });
    page.on('console', msg => { if(msg.type()==='error') console.error('BROWSER_ERROR',msg.text()); });
    await page.route('**/native-check?*', route => route.fulfill({ contentType: 'text/html; charset=utf-8', body: `<!doctype html><html><head><meta charset="utf-8"><link rel="stylesheet" href="/src/styles.css"></head><body><div id="root"></div>
      <script type="module">
      import RefreshRuntime from '/@react-refresh';RefreshRuntime.injectIntoGlobalHook(window);window.$RefreshReg$=()=>{};window.$RefreshSig$=()=>type=>type;window.__vite_plugin_react_preamble_installed__=true;
      window.isTauri=true;
      const version=Number(new URLSearchParams(location.search).get('version'));
      window.board={deviceId:'test-device',version,revision:10,storageReady:true,bindings:Array.from({length:version>=3?20:14},(_,i)=>({mode:i>=14?'disabled':'native',modifiers:0,keys:[]})),...(version>=3?{agentKeysMode:'task'}:{})};
      if(version===4)window.board.bindings[11]={mode:'consumer',modifiers:0,keys:[233]};
      window.calls=[];window.failSave=false;window.backCount=0;
      window.__TAURI_INTERNALS__={invoke:async(cmd,args)=>{
        window.calls.push({cmd,args:structuredClone(args)});
        if(cmd==='read_native_keymap')return structuredClone(window.board);
        if(cmd==='save_native_keymap'){
          if(window.failSave)throw Error('设备配置已变化，请重新读取后再编辑');
          if(args.config.revision!==window.board.revision)throw Error('版本冲突');
          window.board={...structuredClone(args.config),revision:window.board.revision+1};return structuredClone(window.board);
        }
        throw Error(cmd);
      }};
      const React=(await import('/node_modules/.vite/deps/react.js')).default;
      const {createRoot}=(await import('/node_modules/.vite/deps/react-dom_client.js')).default;
      const {NativeEditor}=await import('/src/NativeEditor.tsx');const {defaultConfig}=await import('/src/model.ts');
      createRoot(document.getElementById('root')).render(React.createElement(React.StrictMode,null,React.createElement('div',{className:'app'},React.createElement('header',{className:'app-header'},'AI Micro Studio'),React.createElement('main',null,React.createElement(NativeEditor,{config:{...defaultConfig(),activeAgentId:'codex-desktop'},onBack:()=>window.backCount++,platform:'windows',ready:true})))));
      </script></body></html>` }));
    const key = n => page.getByRole('button', { name: new RegExp('^K0' + n + '，') });
    const mode = page.getByLabel('六个 Agent 键模式');
    const save = page.getByRole('button', { name: '保存到设备', exact: true });
    const record = async chord => {
      await page.getByLabel('执行功能', { exact: true }).selectOption('custom');
      await page.getByRole('button', { name: '录入快捷键', exact: true }).click();
      await page.keyboard.press(chord);
      assert.equal(await page.getByLabel('执行功能').inputValue(), 'custom');
    };
    for (const version of [3, 4]) {
      await page.goto(origin + '/native-check?version=' + version);
      await page.waitForFunction(() => window.calls?.length > 0);
      await page.getByRole('button', { name: '重新读取配置', exact: true }).waitFor();
      const original = await page.evaluate(() => structuredClone(window.board.bindings.slice(0, 14)));
      await key(1).click();
      assert.equal(await mode.inputValue(), 'task');
      assert.equal(await page.getByLabel('执行功能', { exact: true }).count(), 0);
      await mode.selectOption('custom');
      assert.equal(await save.isEnabled(), true);
      const chords = ['Control+c', 'Control+v', 'Control+z', 'Enter', 'ArrowUp', 'Alt'];
      for (let i = 0; i < 6; i++) {
        await key(i + 1).click();
        assert.equal(await mode.inputValue(), 'custom');
        await record(chords[i]);
        assert.equal(await page.getByLabel('执行功能').locator('option[value="native"]').count(), 0);
        assert.equal(await page.getByLabel('执行功能').locator('option[value="copy"], option[value="alt"]').count(), 0);
      }
      await save.click();
      await page.waitForFunction(() => [...document.querySelectorAll('button')].some(b => b.textContent === '重新读取配置') && [...document.querySelectorAll('button')].some(b => b.textContent === '保存到设备' && b.disabled));
      const custom = await page.evaluate(() => structuredClone(window.board));
      assert.equal(custom.agentKeysMode, 'custom');
      assert.deepEqual(custom.bindings.slice(0, 14), original);
      assert.deepEqual(custom.bindings.slice(14).map(b => b.keys), [[6], [25], [29], [40], [82], []]);
      assert.equal(custom.bindings[19].modifiers, 4);
      // 复现原问题：已有 Alt 配置重新选择自定义，必须保持编辑入口和键值。
      await page.getByLabel('执行功能').selectOption('custom');
      assert.equal(await page.getByLabel('执行功能').inputValue(), 'custom');
      assert.equal(await page.getByRole('button', { name: '录入快捷键', exact: true }).isVisible(), true);
      assert.equal(await save.isDisabled(), true);
      await mode.selectOption('task');
      await save.click();
      await page.waitForFunction(() => [...document.querySelectorAll('button')].some(b => b.textContent === '重新读取配置') && [...document.querySelectorAll('button')].some(b => b.textContent === '保存到设备' && b.disabled));
      assert.deepEqual(await page.evaluate(() => window.board.bindings), custom.bindings);
      await page.getByRole('button', { name: '重新读取配置', exact: true }).click();
      assert.equal(await mode.inputValue(), 'task');
      await mode.selectOption('custom');
      await page.getByRole('button', { name: '撤销修改', exact: true }).click();
      assert.equal(await mode.inputValue(), 'task');
      assert.equal(await save.isDisabled(), true);
      await mode.selectOption('custom');
      await page.getByRole('button', { name: '返回首页', exact: true }).click();
      await page.getByRole('dialog', { name: '还有未保存的修改' }).waitFor();
      await page.getByRole('button', { name: '继续编辑', exact: true }).click();
      assert.equal(await page.evaluate(() => window.backCount), 0);
      await page.evaluate(() => window.failSave = true);
      await save.click();
      await page.getByRole('alert').filter({ hasText: '设备配置已变化' }).waitFor();
      assert.equal(await mode.inputValue(), 'custom');
      assert.equal(await save.isEnabled(), true);
      assert.equal(await page.evaluate(() => window.board.agentKeysMode), 'task');
      await page.evaluate(() => window.failSave = false);
      await save.click();
      await page.waitForFunction(() => [...document.querySelectorAll('button')].some(b => b.textContent === '重新读取配置') && [...document.querySelectorAll('button')].some(b => b.textContent === '保存到设备' && b.disabled));
      await key(2).click();
      await page.getByRole('button', { name: '恢复当前默认', exact: true }).click();
      assert.equal(await page.getByLabel('执行功能').inputValue(), 'disabled');
      assert.equal(await mode.inputValue(), 'custom');
      await page.getByRole('button', { name: '撤销修改', exact: true }).click();
      assert.equal(await page.getByLabel('执行功能').inputValue(), 'custom');
      assert.equal(await page.getByLabel('普通按键', { exact: true }).inputValue(), '25');
      if (version === 4) {
        await page.getByLabel('执行功能').selectOption('consumer-233');
        await save.click();
        await page.waitForFunction(() => [...document.querySelectorAll('button')].some(b => b.textContent === '重新读取配置') && [...document.querySelectorAll('button')].some(b => b.textContent === '保存到设备' && b.disabled));
        assert.deepEqual(await page.evaluate(() => window.board.bindings[15]), { mode: 'consumer', modifiers: 0, keys: [233] });
        await page.screenshot({ path: path.join(evidence, 'agent-custom-mode.png'), fullPage: true });
        await mode.selectOption('task');
        await page.screenshot({ path: path.join(evidence, 'agent-task-mode.png'), fullPage: true });
        await page.setViewportSize({ width: 800, height: 560 });
        await mode.selectOption('custom');
        await record('Control+c');
        await page.locator('.editor').evaluate(el => el.scrollTop = el.scrollHeight);
        const box = await save.boundingBox();
        assert.ok(box && box.y + box.height <= 560, '小窗口保存按钮可达');
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 800);
        await page.screenshot({ path: path.join(evidence, 'agent-custom-small.png'), fullPage: true });
      }
    }
    await page.goto(origin + '/native-check?version=2');
    await key(1).click();
    await page.getByText(/当前通用 Agent 固件尚不支持六键模式切换/).waitFor();
    assert.equal(await mode.isDisabled(), true);
    await page.getByRole('button', { name: /^K07，/ }).click();
    await record('Control+c');
    await save.click();
    await page.waitForFunction(() => [...document.querySelectorAll('button')].some(b => b.textContent === '重新读取配置') && [...document.querySelectorAll('button')].some(b => b.textContent === '保存到设备' && b.disabled));
    const legacy = await page.evaluate(() => window.calls.find(c => c.cmd === 'save_native_keymap').args.config);
    assert.equal(legacy.bindings.length, 14);
    assert.equal('agentKeysMode' in legacy, false);
    assert.deepEqual(errors, []);
    fs.writeFileSync(path.join(evidence, 'ui-tests.json'), JSON.stringify({ passed: true, scope: '模拟 Tauri，无真实硬件操作', checks: ['v3/v4 六键切换与独立改键', '模式与配置一起保存', '保留原有14项配置', '任务模式保留自定义键位', '撤销与离开保护', '失败保留草稿', '单键默认不切换整组模式', 'v4媒体动作', '旧v2读取与保存', '1120×680与800×560布局'], errors }, null, 2));
    console.log('NATIVE_KEYMAP_UI_PASSED');
  } finally { await browser.close(); }
})().catch(e => { console.error(e); process.exit(1); });
