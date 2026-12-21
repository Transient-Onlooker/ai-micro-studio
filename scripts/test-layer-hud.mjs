import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { buildSync } from "esbuild";
import { JSDOM } from "jsdom";
import React, { act } from "react";
import { createRoot } from "react-dom/client";

const require = createRequire(import.meta.url);
const built = buildSync({
  entryPoints: [fileURLToPath(new URL("../src/LayerHud.tsx", import.meta.url))],
  bundle: true, write: false, format: "cjs", packages: "external", jsx: "automatic",
  loader: { ".css": "empty" },
});

test("键位速查只读设备布局，跟随切层，保护会话和本机动作隐私并可隐藏", async () => {
  const dom = new JSDOM('<div id="root"></div>', { pretendToBeVisual: true });
  globalThis.window = dom.window;
  globalThis.document = dom.window.document;
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  let refresh, hidden = 0;
  window.setInterval = fn => { refresh = fn; return 1; };
  const secret = "不可显示的会话或命令";
  const hostId = "a8733e1d-b24b-42c6-8bce-b604a970519a";
  const wb = { name: "工作", agent: "workbuddy", sessions: true, enabled: true, color: "#444444",
    keys: { K01: ["host:" + hostId], K08: ["host:" + hostId],
      "K09:double": ["vol+"], "K10:hold": ["00040000000000", 40, "00050000000000"] } };
  const office = { name: "办公", agent: "", sessions: false, enabled: true, color: "#F0D000",
    keys: { K01: ["01060000000000"], ENC_PRESS: ["mute"], JOY_RIGHT: ["vol-"] } };
  const config = { revision: 7, theme: "dark", bindings: {
    "workbuddy:K11:press": { action: "workbuddy-voice", name: secret },
    "workbuddy:K12:press": { action: "shortcut", name: secret, key: "N", modifiers: ["Ctrl"] },
  }};
  const snapshot = { connected: true, layer: 1, generation: 1, epoch: 9, message: secret,
    layout: { layers: [wb, office] } };
  const commands = [];
  const fakeRequire = name => {
    if (name === "@tauri-apps/api/window") return { getCurrentWindow: () => ({ hide: async () => hidden++ }) };
    if (name === "@tauri-apps/api/core") return {
      isTauri: () => true,
      invoke: async command => {
        commands.push(command);
        if (command === "get_layers") return structuredClone(snapshot);
        if (command === "read_config") return structuredClone(config);
        throw Error(command);
      },
    };
    return require(name);
  };
  const module = { exports: {} };
  const root = createRoot(document.getElementById("root"));
  try {
    new Function("require", "module", "exports", built.outputFiles[0].text)(fakeRequire, module, module.exports);
    await act(async () => root.render(React.createElement(module.exports.default)));
    assert.equal(document.querySelectorAll(".hud-key").length, 16);
    assert.equal(document.querySelectorAll('[data-session="true"]').length, 6);
    assert.match(document.body.textContent, /会话 1/);
    assert.match(document.body.textContent, /按住说话/);
    assert.match(document.body.textContent, /双击 · 增加音量/);
    assert.match(document.body.textContent, /长按 · 3 步宏/);
    assert.match(document.body.textContent, /本机动作/);
    assert.ok(!document.body.innerHTML.includes(secret));
    assert.ok(!document.body.innerHTML.includes(hostId));
    assert.ok(document.body.classList.contains("dark"));
    snapshot.layer = 2; snapshot.epoch++;
    await act(async () => refresh());
    assert.match(document.body.textContent, /办公/);
    assert.match(document.body.textContent, /Ctrl\+C/);
    assert.match(document.body.textContent, /静音切换/);
    assert.match(document.body.textContent, /降低音量/);
    assert.doesNotMatch(document.body.textContent, /按住说话|会话 1/);
    snapshot.connected = false;
    await act(async () => refresh());
    assert.match(document.body.textContent, /等待键盘连接/);
    assert.equal(document.querySelectorAll(".hud-key").length, 0);
    await act(async () => document.querySelector('[aria-label="关闭速查窗"]').click());
    assert.equal(hidden, 1);
    await act(async () => document.dispatchEvent(new window.KeyboardEvent("keydown", {key: "Escape"})));
    assert.equal(hidden, 2);
    assert.deepEqual([...new Set(commands)].sort(), ["get_layers", "read_config"]);
  } finally {
    await act(() => root.unmount());
    dom.window.close();
    delete globalThis.window;
    delete globalThis.document;
    delete globalThis.IS_REACT_ACT_ENVIRONMENT;
  }
});
