import { test } from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createRequire } from 'node:module';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
const root = dirname(dirname(fileURLToPath(import.meta.url)));
const temporaryRoot = resolve(root, '.local/tmp/companion-accessibility');
mkdirSync(temporaryRoot, { recursive:true });
const dir = mkdtempSync(join(temporaryRoot, 'render-'));
const require = createRequire(import.meta.url);
try {
  const outfile = join(dir, 'permission.cjs');
  await build({ entryPoints:[join(root,'src/AccessibilityPermission.tsx')], outfile, bundle:true, platform:'node', format:'cjs', jsx:'automatic', plugins:[{
    name:'read-only-render-test', setup(b) {
      b.onResolve({filter:/^react(?:\/jsx-runtime)?$/}, args => ({path:require.resolve(args.path),external:true}));
      b.onResolve({filter:/^\.\/bridge$/}, () => ({path:'bridge',namespace:'fixture'}));
      b.onLoad({filter:/.*/,namespace:'fixture'}, () => ({contents:'export async function openAccessibilitySettings(){throw Error("render must not open settings")} export async function runtimeStatus(){throw Error("render must not request permissions")}',loader:'js'}));
    }
  }] });
  const { AccessibilityPermission, needsAccessibilityNotice } = createRequire(import.meta.url)(outfile);
  const status = { platform:'macos', accessibilityGranted:false, accessibilityPermissions:{axTrusted:false,cgPostEvent:false,applicationPath:'/Applications/AI Micro Studio.app'}, deviceConnected:true, controlReady:true, battery:100, reason:'ready' };
  test('connected HID does not hide denied scroll permission; native Codex remains independent', () => {
    assert.equal(needsAccessibilityNotice(status,'claude-desktop',null),true);
    assert.equal(needsAccessibilityNotice(status,'workbuddy',null),true);
    assert.equal(needsAccessibilityNotice(status,'codex-desktop',null),false);
    assert.equal(needsAccessibilityNotice(status,null,'claude-desktop'),true);
    const html = renderToStaticMarkup(createElement(AccessibilityPermission,{status,banner:true}));
    assert.match(html,/读取界面的权限未生效/); assert.match(html,/去设置/); assert.match(html,/修复说明/);
    assert.match(html,/允许 AI Micro Studio/);
  });
  test('AX reading and event posting failures have distinct diagnostics', () => {
    const mixed={...status,accessibilityPermissions:{...status.accessibilityPermissions,axTrusted:true}};
    const banner=renderToStaticMarkup(createElement(AccessibilityPermission,{status:mixed,banner:true}));
    assert.match(banner,/发送事件的权限未生效/); assert.doesNotMatch(banner,/读取界面的权限未生效/);
    const html=renderToStaticMarkup(createElement(AccessibilityPermission,{status:mixed}));
    assert.match(html,/重新检查/);
    assert.doesNotMatch(html,/textarea|可复制|当前应用：/);

  });
  test('granted and unknown permissions are not presented as denied', () => {
    for (const granted of [true,null,undefined]) assert.equal(needsAccessibilityNotice({...status,accessibilityGranted:granted},'claude-desktop',null),false);
    const html = renderToStaticMarkup(createElement(AccessibilityPermission,{status:{...status,accessibilityGranted:true,accessibilityPermissions:{...status.accessibilityPermissions,axTrusted:true,cgPostEvent:true}}}));
    assert.match(html,/已授权/); assert.doesNotMatch(html,/移除旧/);
  });
  test('repair guidance covers stale enabled entries without claiming to grant permission', () => {
    const html = renderToStaticMarkup(createElement(AccessibilityPermission,{status}));
    for(const text of ['未授权或授权已失效','旧条目','应用程序','AI Micro Studio','重新打开','本人完成']) assert.ok(html.includes(text),text);
  });
  test('Windows and browser never display macOS permission controls', () => {
    for(const platform of ['windows','browser']) {
      const other={...status,platform}; assert.equal(needsAccessibilityNotice(other,'claude-desktop',null),false);
      assert.equal(renderToStaticMarkup(createElement(AccessibilityPermission,{status:other})), '');
    }
  });
} finally { rmSync(dir,{recursive:true,force:true}); }
