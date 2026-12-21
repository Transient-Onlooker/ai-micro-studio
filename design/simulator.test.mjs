import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { buildSync } from "esbuild";
import { JSDOM } from "jsdom";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

const code = buildSync({
  stdin: {
    contents: 'export * from "./simulator"; export {agentActions} from "./agent-actions"; export { ReviewChanges } from "./Review";',
    resolveDir: fileURLToPath(new URL("./", import.meta.url)),
  },
  jsx: "automatic", loader: { ".css": "empty" },
  platform: "browser", bundle: true, write: false, format: "iife", globalName: "simulator",
}).outputFiles[0].text;

// 每个用例在独立的浏览器环境运行，不加载 Tauri、真实配置或设备。
function preview(t) {
  const { window } = new JSDOM("", { url: "https://studio.invalid/", runScripts: "outside-only" });
  t.after(() => window.close());
  Object.assign(window, { structuredClone, TextEncoder, TextDecoder });
  const start = () => window.eval(code + "\nsimulator");
  const app = start();
  function compare(props) {
    window.document.body.innerHTML = renderToStaticMarkup(createElement(app.ReviewChanges,
      { platform: "windows", hosts: [], ...props }));
    return window.document.body;
  }
  return { ...app, compare, reload: start, storage: window.localStorage };
}

test("最近六个对话按更新时间降序排列，只查看不前移，旧对话有新内容时进入首位",t=>{
  const {recentSix}=preview(t);
  const sessions=Array.from({length:8},(_,id)=>({id,updated:id,archived:id===7,focusedAt:0}));
  const keys=()=>Array.from(recentSix(sessions),s=>s.id);
  assert.deepEqual(keys(),[6,5,4,3,2,1]);
  sessions[0].focusedAt=99;
  assert.deepEqual(keys(),[6,5,4,3,2,1]);
  sessions[0].updated=10;
  assert.deepEqual(keys(),[0,6,5,4,3,2]);
  assert.equal(recentSix([]).length,0);
});

test("断开后拒绝写入和切层，重连仍是断开前的已保存布局", async t => {
  const { invoke, setConnection } = preview(t);
  setConnection("offline");
  const { layout, generation, epoch, connected, layer } = await invoke("get_layers");
  assert.equal(connected, false);
  await assert.rejects(invoke("write_layers", { layout: { ...layout, brightness: 15 }, generation }));
  await assert.rejects(invoke("select_layer", { layer: 2, epoch }));
  const live = await invoke("connect_layers");
  assert.equal(live.connected, true);
  assert.equal(live.layer, layer);
  assert.deepEqual(live.layout, layout);
});

test("单击无动作，双击跳过已停用的层，三击回首层，过期的切层请求不会覆盖新选择", async t => {
  const { invoke, simulateTouch, getState } = preview(t);
  const { layout, generation } = await invoke("get_layers");
  layout.layers[1].enabled = false;
  const { epoch } = await invoke("write_layers", { layout, generation });
  simulateTouch(2);
  assert.equal(getState().snapshot.layer, 3);
  await assert.rejects(invoke("select_layer", { layer: 4, epoch }));
  assert.equal(getState().snapshot.layer, 3);
  const selected = await invoke("select_layer", { layer: 4, epoch: getState().snapshot.epoch });
  assert.equal(selected.layer, 4);
  const beforeTap = getState().snapshot;
  simulateTouch(1);
  assert.equal(getState().snapshot, beforeTap);
  assert.equal(getState().snapshot.layer, 4);
  simulateTouch(3);
  assert.equal(getState().snapshot.layer, 1);
});

test("编辑副本不会修改设备，保存后拒绝旧版本覆盖，刷新仍读取最后成功写入的布局", async t => {
  const { invoke, reload } = preview(t);
  const { layout, generation } = await invoke("get_layers");
  layout.brightness = 37;
  assert.equal((await invoke("get_layers")).layout.brightness, 86);
  const saved = await invoke("write_layers", { layout, generation });
  assert.notEqual(saved.generation, generation);
  layout.brightness = 12;
  await assert.rejects(invoke("write_layers", { layout, generation }));
  assert.equal((await invoke("get_layers")).layout.brightness, 37);
  assert.equal((await reload().invoke("get_layers")).layout.brightness, 37);
});

test("未知指令被拒绝，模拟本机动作正文不写入浏览器存储", async t => {
  const { invoke, reload, storage } = preview(t);
  await assert.rejects(invoke("unsupported_preview_command"));
  const value = "studio-test-private-command";
  const id = await invoke("save_host_action", { kind: "command", value });
  assert.equal((await invoke("list_host_actions")).find(action => action.id === id)?.value, value);
  assert.ok(!JSON.stringify(storage).includes(value));
  assert.ok(!(await reload().invoke("list_host_actions")).some(action => action.value === value));
});

test("离线改旋钮，另一台电脑改办公层 K08，重连才看见新版本且旧请求无法覆盖", async t => {
  const { invoke, setConnection, simulateOtherEdit, compare, storage, reload } = preview(t);
  const { layout: base, generation } = await invoke("get_layers");
  setConnection("offline");
  const after = structuredClone(base);
  after.layers[3].keys.ENC_PRESS = ["vol+"];
  const draft = JSON.stringify({ layout: after, base });
  storage.setItem("ai-micro.unified.v1.draft", draft);
  simulateOtherEdit();
  const offline = await invoke("get_layers");
  assert.equal(offline.connected, false);
  assert.deepEqual(offline.layout, base);
  const { layout: before, generation: latest } = await invoke("connect_layers");
  assert.equal(latest, generation + 1);
  assert.deepEqual(before.layers[3].keys.K08, ["mute"]);
  assert.deepEqual(before.layers[3].keys.ENC_PRESS, ["mute"]);
  const view = compare({ before, after, base });
  assert.match(view.querySelector('[role="alert"]').textContent, /覆盖键盘上的 1 项/);
  assert.equal(view.querySelectorAll('th[scope="row"]').length, 2);
  assert.match(view.textContent, /K08 单击键盘已更改/);
  assert.match(view.textContent, /旋钮按下静音切换增加音量/);
  await assert.rejects(invoke("write_layers", { layout: after, generation }), /已变化/);
  assert.deepEqual((await invoke("get_layers")).layout, before);
  assert.equal(storage.getItem("ai-micro.unified.v1.draft"), draft);
  assert.deepEqual((await reload().invoke("get_layers")).layout, before);
});

test("同键双改标明冲突，整机恢复另行标注，所有对照都隐藏本机内容", async t => {
  const { invoke, simulateOtherEdit, compare } = preview(t);
  const { layout: base } = await invoke("get_layers");
  simulateOtherEdit();
  const { layout: before } = await invoke("get_layers");
  const after = structuredClone(base);
  after.layers[3].keys.K08 = ["vol-"];
  const hosts = ["prompt", "command", "app", "url", "text"].map((kind, i) =>
    ({ id: String(i), kind, value: "private-" + kind }));
  hosts.forEach(({ id }, i) => { after.layers[0].keys["K" + String(7+i).padStart(2, "0") + ":double"] = ["host:" + id]; });
  const view = compare({ before, after, base, hosts });
  assert.match(view.textContent, /K08 单击两边都改过/);
  assert.match(view.textContent, /K07 双击未分配文本输入 · 当前光标位置/);
  assert.match(view.textContent, /K11 双击未分配文本输入 · 当前光标位置/);
  assert.doesNotMatch(view.innerHTML, /private-/);
  const backup = compare({ before, after, base, hosts, source: "backup" });
  assert.match(backup.textContent, /当前草稿备份内容/);
  assert.doesNotMatch(backup.innerHTML, /private-|两边都改过|键盘已更改/);
});

test("重置恢复默认四层、USB 和空闲状态，保留无关的本地数据", async t => {
  const { setScenario, setConnection, reset, getState, storage } = preview(t);
  storage.setItem("unrelated", "ok");
  storage.setItem("ai-micro.unified.v1.draft", "temporary");
  setScenario("approval");
  assert.equal(getState().scenario, "approval");
  setConnection("bluetooth");
  assert.equal(getState().connection, "bluetooth");
  reset();
  const { connection, scenario, snapshot } = getState();
  assert.equal(connection, "usb");
  assert.equal(scenario, "idle");
  assert.equal(snapshot.layer, 1);
  assert.equal(snapshot.layout.layers.length, 4);
  assert.equal(snapshot.layout.layers[0].agent, "codex-desktop");
  assert.equal(storage.getItem("ai-micro.unified.v1.draft"), null);
  assert.equal(storage.getItem("unrelated"), "ok");
});

test("Agent 动作按应用、平台和按法过滤",t=>{
  const {agentActions}=preview(t);
  const actions=(agent,key="K11",platform="windows")=>agentActions(agent,platform,key);
  const has=(agent,key,code)=>actions(agent,key).some(action=>action.code===code);
  assert.equal(actions("").length,0);
  for(const key of ["K07","K11","ENC_PRESS","JOY_UP","K10:double","K12:hold"]){
    assert.equal(actions("codex-desktop",key).length,0);
  }
  assert.equal(actions("claude-desktop").find(a=>a.code==="voice").detail,"Ctrl+D");
  assert.equal(actions("claude-desktop","K11","macos").find(a=>a.code==="voice").detail,"⌘+D");
  assert(has("workbuddy","ENC_PRESS","voice"));
  assert(has("workbuddy","K11:double","voice-toggle"));
  for(const agent of ["claude-desktop","workbuddy"]){
    for(const key of ["K11:double","K11:hold","JOY_UP","ENC_CCW"]){
      assert(!has(agent,key,"voice"));
      assert(!has(agent,key,"approve"));
      assert(!has(agent,key,"deny"));
    }
    assert(!has(agent,"ENC_CW","send"));
    const all=actions(agent);
    assert.equal(new Set(all.map(a=>a.id)).size,all.length);
    assert(all.every(a=>a.description&&a.hint&&a.label));
  }
});
