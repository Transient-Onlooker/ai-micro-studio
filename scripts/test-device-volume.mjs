import test from 'node:test';
import assert from 'node:assert/strict';
import {build} from 'esbuild';
import {createRequire} from 'node:module';
import {JSDOM} from 'jsdom';
import React,{act} from 'react';
import {createRoot} from 'react-dom/client';

test('音量读取、草稿取消、试听与保存分离；断线拒绝旧读取结果',async()=>{
  const dom=new JSDOM('<div id="root"></div>',{pretendToBeVisual:true});
  globalThis.window=dom.window;globalThis.document=dom.window.document;globalThis.IS_REACT_ACT_ENVIRONMENT=true;
  const result=await build({entryPoints:[new URL('../src/useDeviceVolume.ts',import.meta.url).pathname.replace(/^\/([A-Za-z]:)/,'$1')],bundle:true,write:false,format:'cjs',platform:'node',external:['react'],plugins:[{name:'mock-device-api',setup(b){
    b.onResolve({filter:/^\.\/bridge$/},()=>({path:'bridge',namespace:'mock'}));
    b.onResolve({filter:/^@tauri-apps\/api\/core$/},()=>({path:'core',namespace:'mock'}));
    b.onLoad({filter:/.*/,namespace:'mock'},({path})=>({contents:path==='bridge'?'export const desktop=true;':'export const invoke=(...args)=>globalThis.volumeInvoke(...args);'}));
  }}]});
  const module={exports:{}};new Function('require','module','exports',result.outputFiles[0].text)(createRequire(import.meta.url),module,module.exports);
  const {useDeviceVolume}=module.exports;let hook,active=true,connected=true;
  const calls=[],saved={deviceId:'device-a',revision:7,volumePercent:50,buzzerEnabled:true,previewSupported:true};
  globalThis.volumeInvoke=async(name,args)=>{calls.push([name,args]);return name==='save_device_volume'?{...saved,revision:8,volumePercent:args.volume}:saved;};
  function Harness(){hook=useDeviceVolume(active,{deviceConnected:connected,transport:'USB HID'});return null;}
  const root=createRoot(document.querySelector('#root'));
  try {
    await act(async()=>root.render(React.createElement(Harness)));assert.equal(hook.value,50);
    await act(async()=>hook.setValue(20));assert.equal(calls.length,1);
    active=false;await act(async()=>root.render(React.createElement(Harness)));assert.equal(calls.length,1);
    active=true;await act(async()=>root.render(React.createElement(Harness)));assert.equal(hook.value,50);
    await act(async()=>hook.setValue(30));await act(async()=>hook.preview());
    assert.deepEqual(calls.at(-1),['preview_device_volume',{deviceId:'device-a',volume:30}]);assert.equal(hook.saved.volumePercent,50);
    await act(async()=>hook.persist());assert.deepEqual(calls.at(-1),['save_device_volume',{deviceId:'device-a',revision:7,volume:30}]);assert.equal(hook.saved.volumePercent,30);
    const count=calls.length;await act(async()=>hook.persist());assert.equal(calls.length,count);
    let finish;globalThis.volumeInvoke=()=>new Promise(resolve=>{finish=resolve;});
    let pending;await act(async()=>{pending=hook.load();});connected=false;await act(async()=>root.render(React.createElement(Harness)));
    await act(async()=>{finish(saved);await pending;});assert.equal(hook.saved,null);assert.equal(hook.busy,false);
  } finally {await act(async()=>root.unmount());dom.window.close();delete globalThis.volumeInvoke;}
});
