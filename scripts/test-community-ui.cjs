// 独立浏览器内的 Tauri 模拟。无真实安装、配对、凭据或设备访问。
const { chromium } = require(process.env.AI_MICRO_PLAYWRIGHT_MODULE || 'playwright');
const { mkdirSync } = require('node:fs');
const { join, resolve } = require('node:path');
const assert = require('node:assert/strict');
const output = process.env.AI_MICRO_TEST_OUTPUT;
if (!output) throw Error('请设置 AI_MICRO_TEST_OUTPUT 作为截图目录');
mkdirSync(output, { recursive: true });
const testManifest = {
  id: 'demo', name: 'Demo Agent', version: '1.2.0', sdkVersion: '0.2', author: '示例作者',
  capabilities: {
    sessions: true, sessionStatus: true, openSession: true, newSession: true,
    activate: true, send: true, approve: true, deny: true, cancel: true,
    keyEvents: true, encoder: true, joystick: true, notify: true,
  }
};

function mockDesktop() {
  window.isTauri = true;
  const config = {
    activeAgentId: 'codex-desktop', theme: 'dark', revision: 5, schemaVersion: 1,
    bindings: { 'workbuddy:K11:press': { name: '保留原配置' } }, cues: {},
  };
  const plugins = new Map();
  window.actions = [];
  window.__TAURI_INTERNALS__ = { invoke: async (name, args) => {
    window.actions.push(name);
    switch (name) {
      case 'read_config': return structuredClone(config);
      case 'save_config':
        if (config.revision !== args.expectedRevision) throw Error('配置冲突');
        if (args.config.bindings['workbuddy:K11:press']?.name !== '保留原配置') throw Error('修改了原绑定');
        Object.assign(config, args.config, { revision: config.revision + 1 });
        return structuredClone(config);
      case 'runtime_status': return { platform: 'windows', battery: null, controlReady: false, deviceConnected: false, reason: '模拟环境' };
      case 'update_status': return { app: { phase: 'idle' }, firmware: { phase: 'idle' }, prompt: 0 };
      case 'community_register': {
        const { manifest } = args;
        const entry = { manifest, live: false, notice: null, selected: null, slots: [],
          bindings: {}, grants: [], revision: 1 };
        plugins.set(manifest.id, entry);
        return structuredClone(entry);
      }
      case 'community_list': return structuredClone([...plugins.values()].map(entry => ({
        ...entry, live: config.activeAgentId === 'community-' + entry.manifest.id,
        selected: 'session-2', slots: [2, 4, 3, 1, 5, 6].map((code, i) =>
          ({ code, id: 'session-' + i, title: '测试会话 ' + (i + 1), project: '本机模拟' }))
      })));
      case 'community_pair':
        if (config.activeAgentId !== 'community-' + args.id) throw Error('请先启用');
        return { agentId: args.id, port: 12345, token: 'test-only' };
      case 'community_configure': {
        const entry = plugins.get(args.id);
        if (entry.revision !== args.expectedRevision) throw Error('配置已变化');
        Object.assign(entry, { bindings: args.bindings, grants: args.grants, revision: entry.revision + 1 });
        return structuredClone(entry);
      }
      case 'community_remove':
        if (config.activeAgentId === 'community-' + args.id) throw Error('不可移除已启用项');
        plugins.delete(args.id);
        return;
      default: throw Error('未模拟的调用 ' + name);
    }
  }};
}

async function run(browser, files, desktop) {
  const page = await browser.newPage({ viewport: desktop ? { width: 800, height: 560 } : { width: 1120, height: 620 } });
  const errors = [];
  page.setDefaultTimeout(6000);
  page.on('pageerror', e => errors.push(String(e)));
  page.on('console', msg => { if (msg.type() === 'error') errors.push(msg.text()); });
  if (desktop) await page.addInitScript(mockDesktop);
  await page.route('**/*', route => {
    const name = new URL(route.request().url()).pathname;
    if (name === '/') return route.fulfill({contentType:'text/html; charset=utf-8', body:
      '<!doctype html><html lang="zh-CN"><head><meta charset="UTF-8"><link rel="stylesheet" href="/main.css"></head><body><div id="root"></div><script src="/main.js"></script></body></html>'});
    if (name === '/assets/ai-micro.png') return route.fulfill({path:resolve(__dirname, '../public/assets/ai-micro.png')});
    if (files[name]) return route.fulfill({body:files[name], contentType:name.endsWith('.css')?'text/css':'text/javascript; charset=utf-8'});
    return route.abort();
  });
  await page.goto('http://127.0.0.1/');
  const get = (name, root = page) => root.getByRole('button', { name, exact: true });
  const dialog = page.getByRole('dialog');
  const click = name => get(name, dialog).click();
  const shot = async key => {
    await page.evaluate(() => Promise.all(document.getAnimations().filter(item => item.effect?.getTiming().iterations !== Infinity)
      .map(item => item.finished.catch(() => {}))));
    const visible = await dialog.isVisible();
    if (visible) {
      assert.ok(await dialog.evaluate(node => node.scrollWidth <= node.clientWidth &&
        node.querySelector('.dialog-actions').getBoundingClientRect().bottom <= window.innerHeight));
      assert.ok(await dialog.locator('.community-content').evaluate(node => node.scrollWidth <= node.clientWidth + 1));
    }
    await page.screenshot({ path: join(output, key + '.png') });
  };
  try {
    await get('添加 Agent').waitFor();
    assert.equal(await page.locator('.brand strong').innerText(), 'AI Micro Studio');
    assert.ok(await page.locator('.app-header').evaluate(node => {
      const label = document.createRange();
      label.selectNodeContents(node.querySelector('.brand strong'));
      return label.getClientRects().length === 1 && node.scrollWidth <= node.clientWidth;
    }), '软件名称应单行显示，标题栏不应产生水平滚动');
    assert.deepEqual(await page.locator('.agent-name').allTextContents(),
      ['Codex', 'Claude Code', 'WorkBuddy', 'DeepSeek Harness', 'Antigravity', 'Cursor']);
    if (!desktop) await shot('home');
    await get('添加 Agent').click();
    if (!desktop) {
      await shot('add');
      await click('确认添加');
      await dialog.getByText(/仅预览界面/).waitFor();
      await dialog.getByRole('switch').click();
      assert.equal(await get('显示配对信息', dialog).count(), 0);
      await click('完成');
      await page.locator('.community-row').scrollIntoViewIfNeeded();
      await shot('preview');
      await page.reload();
      await get('添加 Agent').waitFor();
      assert.equal(await page.locator('.community-row').count(), 0);
      return;
    }
    await click('导入描述文件');
    const json = dialog.getByRole('textbox');
    for (const invalid of ['{', '{"id":1}', JSON.stringify({ ...testManifest, id:'deepseek' }),
      JSON.stringify({ ...testManifest, id:'codex' }), JSON.stringify({ ...testManifest, id:'community' }),
      JSON.stringify({ ...testManifest, script:'不可执行' }), JSON.stringify({ ...testManifest, sdkVersion:'1' })]) {
      await json.fill(invalid);
      assert.equal(await get('确认添加', dialog).isDisabled(), true);
    }
    await dialog.locator('input[type=file]').setInputFiles({
      name: 'manifest.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(testManifest))
    });
    await dialog.locator('.community-preview').waitFor();
    await shot('import');
    await click('确认添加');
    await dialog.getByRole('switch').click();
    await dialog.getByText('测试会话 3').waitFor();
    assert.equal((await page.evaluate(() => window.actions)).includes('community_pair'), false);
    assert.equal(await get('移除 Agent', dialog).isDisabled(), true);
    await shot('sessions');
    await click('显示配对信息');
    const pair = dialog.getByLabel('配对信息 JSON');
    assert.deepEqual(JSON.parse(await pair.inputValue()), { agentId:'demo', port:12345, token:'test-only' });
    await dialog.getByRole('switch').click();
    assert.equal(await pair.count(), 0);
    await dialog.getByRole('switch').click();
    assert.equal(await pair.count(), 0);
    await click('显示配对信息');
    await click('按键动作');
    assert.equal(await pair.count(), 0);
    const binding = control => dialog.locator('.community-bindings label').filter({ hasText: control }).locator('select');
    assert.equal(await dialog.getByRole('combobox').count(), 14);
    assert.equal(await binding('K07').locator('option[value=approve]').evaluate(item => item.disabled), true);
    assert.equal(await binding('K07').locator('option[value=encoder]').count(), 0);
    await click('权限');
    assert.equal(await dialog.locator('input:checked').count(), 0);
    for (const name of ['批准请求','旋钮事件','摇杆事件']) await dialog.getByLabel('允许' + name).check();
    await shot('grants');
    await click('按键动作');
    await binding('K07').selectOption('approve');
    await binding('旋钮顺时针').selectOption('encoder');
    await binding('摇杆向上').selectOption('joystick');
    await shot('bindings');
    await click('保存');
    await get('配置 Demo Agent').click();
    assert.equal(await page.locator('.agent-row.active').count(), 1);
    assert.equal(await page.locator('.agent-row.active .agent-name').textContent(), testManifest.name);
    await click('按键动作');
    assert.equal(await binding('K07').inputValue(), 'approve');
    assert.equal(await binding('旋钮顺时针').inputValue(), 'encoder');
    assert.equal(await binding('摇杆向上').inputValue(), 'joystick');
    await click('权限');
    await dialog.getByLabel('允许批准请求').uncheck();
    await click('按键动作');
    assert.equal(await binding('K07').inputValue(), '');
    await page.keyboard.press('Escape');
    await click('放弃修改');
    await page.getByRole('switch', { name: '启用 Codex', exact: true }).click();
    await get('配置 Demo Agent').click();
    await click('按键动作');
    assert.equal(await binding('K07').inputValue(), 'approve');
    await click('接入与会话');
    await click('移除 Agent');
    await click('确认移除');
    await page.locator('.community-row').waitFor({ state: 'detached' });
    assert.equal(await page.locator('.agent-row.active .agent-name').textContent(), 'Codex');
  } finally {
    console.log('页面错误', errors);
    await page.close();
    assert.deepEqual(errors, []);
  }
}

(async () => {
  const { build } = require('esbuild');
  const result = await build({
    entryPoints:[resolve(__dirname,'../src/main.tsx')], platform:'browser', format:'iife', bundle:true,
    write:false, jsx:'automatic', outdir:output, define:{'process.env.NODE_ENV':'"production"'}
  });
  const files = Object.fromEntries(result.outputFiles.map(f => ['/' + require('node:path').basename(f.path), f.text]));
  const browser = await chromium.launch({ headless: true, channel: 'msedge', timeout: 15000 });
  try {
    for (const desktop of [false, true]) await run(browser, files, desktop);
  } finally { await browser.close(); }
  console.log('浏览器预览和 Tauri 模拟交互通过');
})().catch(error => { console.error(error); process.exitCode = 1; });
