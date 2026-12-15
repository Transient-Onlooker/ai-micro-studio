import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {test} from 'node:test';
import {JSDOM} from 'jsdom';
import React, {act} from 'react';
import {createRoot} from 'react-dom/client';
import ts from 'typescript';
const require=createRequire(import.meta.url);
let opened=0, checked=0, openError=null, latest;
const bridge={openInputMonitoringSettings:async()=>{opened++;if(openError)throw Error(openError)},runtimeStatus:async()=>{checked++;return latest}};
const source=readFileSync(new URL('../src/DeviceConnectionHelp.tsx',import.meta.url),'utf8');
const module={};
new Function('require','exports',ts.transpileModule(source,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS,jsx:ts.JsxEmit.ReactJSX}}).outputText)(p=>p==='./bridge'?bridge:require(p),module);
const {DeviceConnectionHelp,needsDeviceConnectionHelp}=module;
const denied={platform:'macos',deviceConnected:false,controlReady:false,connectionIssue:'hid-access-blocked',connectionDetails:'hid_open_path: 0xE00002E2 not permitted',reason:'blocked'};
test('only macOS device access denial shows permission guidance',()=>{
 assert.equal(needsDeviceConnectionHelp(denied),true);
 for(const patch of [{platform:'windows'},{platform:'browser'},{deviceConnected:true},{connectionIssue:null},{connectionIssue:undefined}]) assert.equal(needsDeviceConnectionHelp({...denied,...patch}),false);
});
test('compact guidance has one action, no copy panel and disappears on recovery',async()=>{
 const dom=new JSDOM('<div id="root"></div>');globalThis.window=dom.window;globalThis.document=dom.window.document;globalThis.IS_REACT_ACT_ENVIRONMENT=true;
 const root=createRoot(document.getElementById('root'));
 const render=status=>act(()=>root.render(React.createElement(DeviceConnectionHelp,{status})));
 const click=label=>act(async()=>{[...document.querySelectorAll('button')].find(b=>b.textContent===label).click();});
 try {
  await render(denied);assert.equal(opened,0);assert.equal(checked,0);
  assert.match(document.body.textContent,/输入监控/);
  assert.match(document.body.textContent,/允许 AI Micro Studio/);
  assert.doesNotMatch(document.body.textContent,/hid_open_path|0xE00002E2|not permitted/);
  assert.equal(document.querySelectorAll('button').length,1);
  assert.equal(document.querySelector('textarea, details'),null);
  await click('去设置');assert.equal(opened,1);
  openError='backend error';await click('去设置');assert.match(document.querySelector('[role=status]').textContent,/请手动打开/);
  assert.doesNotMatch(document.body.textContent,/backend error/);
  await render({...denied,deviceConnected:true,connectionIssue:null});assert.equal(document.querySelector('aside'),null);
 } finally {await act(()=>root.unmount());dom.window.close();delete globalThis.window;delete globalThis.document;delete globalThis.IS_REACT_ACT_ENVIRONMENT;}
});
