import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {createRequire} from "node:module";
import {test} from "node:test";
import {JSDOM} from "jsdom";
import React, {act} from "react";
import {createRoot} from "react-dom/client";
import ts from "typescript";

const require = createRequire(import.meta.url);
const compiled = ts.transpileModule(readFileSync(new URL("../src/useVolumePreviewGesture.ts", import.meta.url), "utf8"), {
  compilerOptions: {target:ts.ScriptTarget.ES2022, module:ts.ModuleKind.CommonJS},
}).outputText;
const exports = {};
new Function("require", "exports", compiled)(require, exports);
const {useVolumePreviewGesture} = exports;

test("音量调整结束试听最终值一次，取消、禁用和重新启用不补播", async () => {
  const dom = new JSDOM("<div id='root'></div>");
  globalThis.window = dom.window;
  globalThis.document = dom.window.document;
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  const root = createRoot(document.getElementById("root"));
  let handlers, finish;
  const changes = [], previews = [];
  const preview = value => {previews.push(value);return new Promise(resolve => {finish = resolve;});};
  function Harness({enabled}) {
    handlers = useVolumePreviewGesture(enabled, value => changes.push(value), preview);
    return React.createElement("input", {type:"range", ...handlers});
  }
  const render = enabled => act(() => root.render(React.createElement(Harness, {enabled})));
  const change = value => handlers.onChange({target:{value:String(value)}});
  try {
    await render(true);
    change(20);change(42);change(73);
    assert.deepEqual(changes, [20,42,73]);
    assert.deepEqual(previews, []);
    handlers.onPointerUp();handlers.onBlur();
    assert.deepEqual(previews, [73]);
    await act(async () => finish());
    change(0);handlers.onKeyUp({key:"Home"});handlers.onBlur();
    assert.deepEqual(previews, [73,0]);
    await act(async () => finish());
    change(32);handlers.onPointerUp();
    change(45);handlers.onPointerUp();
    change(58);handlers.onPointerUp();
    assert.deepEqual(previews, [73,0,32]);
    await act(async () => finish());
    assert.deepEqual(previews, [73,0,32,58]);
    await act(async () => finish());
    change(45);handlers.onPointerCancel();handlers.onPointerUp();
    assert.deepEqual(previews, [73,0,32,58]);
    change(64);await render(false);handlers.onBlur();
    await render(true);handlers.onPointerUp();
    assert.deepEqual(previews, [73,0,32,58]);

    let captureCalls=0;
    handlers.onPointerDown({pointerId:1,currentTarget:{setPointerCapture(){captureCalls++;}}});
    change(36);
    window.dispatchEvent(new window.Event("pointerup"));
    assert.equal(captureCalls,0,"native slider must own pointer capture");
    assert.equal(previews.at(-1),36);
    const previewCount=previews.length, changeCount=changes.length;
    window.dispatchEvent(new window.Event("pointermove"));
    window.dispatchEvent(new window.Event("pointerup"));
    handlers.onBlur();
    assert.equal(previews.length,previewCount);
    assert.equal(changes.length,changeCount);
    await act(async()=>finish());
    handlers.onPointerDown();change(47);
    window.dispatchEvent(new window.Event("blur"));
    window.dispatchEvent(new window.Event("pointerup"));
    assert.equal(previews.length,previewCount);
    await render(false);change(81);handlers.onPointerUp();
    assert.equal(changes.at(-1),81);
    assert.deepEqual(previews, [73,0,32,58,36]);
  } finally {
    await act(() => root.unmount());
    dom.window.close();
    delete globalThis.window;delete globalThis.document;delete globalThis.IS_REACT_ACT_ENVIRONMENT;
  }
});

test("后台试听不禁用面板，紧接着保存会等待试听完成", async () => {
  const dom = new JSDOM("<div id='root'></div>");
  globalThis.window = dom.window;globalThis.document = dom.window.document;globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  const initial = {deviceId:"fixture",revision:1,volumePercent:53,buzzerEnabled:true,previewSupported:true};
  const calls = [];let completePreview, api;
  globalThis.__volumeInvoke = (command, args) => {
    calls.push({command,args});
    if(command === "read_device_volume") return Promise.resolve(initial);
    if(command === "preview_device_volume") return new Promise(resolve => {completePreview=resolve;});
    if(command === "save_device_volume") return Promise.resolve({...initial,revision:2,volumePercent:args.volume});
    assert.fail(command);
  };
  const source = readFileSync(new URL("../src/useDeviceVolume.ts", import.meta.url), "utf8")
    .replace('import {invoke} from "@tauri-apps/api/core";', 'const invoke=globalThis.__volumeInvoke;')
    .replace('import {desktop} from "./bridge";', 'const desktop=true;');
  const module = {};
  new Function("require","exports",ts.transpileModule(source,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}}).outputText)(require,module);
  function Harness() {api=module.useDeviceVolume(true,{deviceConnected:true,transport:"USB HID"});return null;}
  const root=createRoot(document.getElementById("root"));
  try {
    await act(()=>root.render(React.createElement(Harness)));
    await act(()=>api.setValue(36));
    let previewTask,saveTask;
    await act(()=>{previewTask=api.preview(36);});
    assert.equal(api.busy,false,"试听不能让其他蓝色控件变为禁用状态");
    await act(()=>{saveTask=api.persist();});
    await act(()=>api.preview(49));
    assert.deepEqual(calls.map(c=>c.command),["read_device_volume","preview_device_volume"]);
    await act(async()=>{completePreview();await previewTask;await saveTask;});
    assert.equal(calls.at(-1).command,"save_device_volume");
    assert.equal(calls.at(-1).args.volume,36);
    assert.equal(api.saved.volumePercent,36);
    assert.equal(api.busy,false);
  } finally {
    await act(()=>root.unmount());dom.window.close();
    delete globalThis.window;delete globalThis.document;delete globalThis.IS_REACT_ACT_ENVIRONMENT;delete globalThis.__volumeInvoke;
  }
});
