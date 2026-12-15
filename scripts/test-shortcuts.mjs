import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import ts from "typescript";
const source = readFileSync(new URL("../src/shortcuts.ts", import.meta.url), "utf8");
const catalog = JSON.parse(readFileSync(new URL("../src/keyboard-keys.json", import.meta.url), "utf8"));
const compiled = ts.transpileModule(source.replace('import catalog from "./keyboard-keys.json";', `const catalog = ${JSON.stringify(catalog)};`), { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext } }).outputText;
const { fromBinding, toBinding, shortcutLabel, ShortcutCapture } = await import(`data:text/javascript;base64,${Buffer.from(compiled).toString("base64")}`);
const volumeSource = ts.transpileModule(readFileSync(new URL("../src/volume.ts", import.meta.url), "utf8"), { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext } }).outputText;
const volumeUrl = `data:text/javascript;base64,${Buffer.from(volumeSource).toString("base64")}`;
const { volumeAction, volumeBinding } = await import(volumeUrl);
const defaults = JSON.parse(readFileSync(new URL("../src/default-bindings.json", import.meta.url), "utf8"));
const presetSource = ts.transpileModule(readFileSync(new URL("../src/presets.ts", import.meta.url), "utf8")
  .replace('import defaults from "./default-bindings.json";', `const defaults = ${JSON.stringify(defaults)};`)
  .replace('"./volume"', JSON.stringify(volumeUrl)),
  { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext } }).outputText;
const { functionPresets, editorGroups, editorPresets, presetForBinding } = await import(`data:text/javascript;base64,${Buffer.from(presetSource).toString("base64")}`);

test("Mac/Windows 音量独立录入或直选，配置可序列化且不混入普通按键", () => {
  for (const [code, action] of [["AudioVolumeUp", "volume-up"], ["AudioVolumeDown", "volume-down"], ["AudioVolumeMute", "volume-mute"]]) {
    assert.equal(volumeAction({ code }), action);
    assert.equal(volumeAction({ code: "Unidentified", key: code }), action);
    const binding = volumeBinding(action);
    assert.deepEqual(JSON.parse(JSON.stringify(binding)), binding);
    assert.equal(binding.foregroundOnly, false); assert.equal(binding.key, ""); assert.deepEqual(binding.modifiers, []);
    for (const gesture of ["cw", "ccw", "press"]) {
      assert.deepEqual(functionPresets("workbuddy", "windows", gesture).find(p => p.id === action)?.binding, binding);
      assert(functionPresets("workbuddy", "macos", gesture).some(p => p.id === action));
    }
  }
  assert.equal(volumeAction({code:"KeyA",key:"a"}), undefined);
});
test("旧预设无损转换，左右和小键盘独立", () => {
  const presets = JSON.parse(readFileSync(new URL("../src/default-bindings.json", import.meta.url), "utf8"));
  for (const platform of Object.values(presets)) for (const b of Object.values(platform)) {
    if (b.action !== "shortcut") continue;
    const result = toBinding(fromBinding(b));
    assert.equal(result.key, b.key); assert.deepEqual(result.modifiers.sort(), [...b.modifiers].sort()); assert.deepEqual(result.extraKeys, []);
  }
  const b = { modifiers: ["Alt", "RightAlt", "RightMeta"], key: "NumpadEnter", extraKeys: [";", "\\", "'"] };
  assert.deepEqual(toBinding(fromBinding(b)), b);
  assert.match(shortcutLabel(fromBinding(b), "macos"), /左 Option \+ 右 Option \+ 右 Command/);
  assert.equal(new Set(catalog.map(k => k.usage)).size, 98);
  assert.equal(new Set(catalog.map(k => k.key)).size, 98);
});
test("录入左右修饰键和小键盘，松开全部按键后完成", () => {
  const c = new ShortcutCapture(); c.down("ControlRight"); c.down("AltLeft"); c.down("NumpadEnter"); c.down("NumpadEnter");
  assert.equal(c.up("NumpadEnter"), null); assert.equal(c.up("AltLeft"), null);
  assert.deepEqual(c.up("ControlRight"), { modifiers: 20, keys: [88] });
  assert.equal(c.up("ControlRight"), null);
  const only = new ShortcutCapture(); only.down("AltRight"); assert.deepEqual(only.up("AltRight"), { modifiers:64, keys:[] });
});
test("拒绝未知键、超过六键和连续宏，不误录成其他组合", () => {
  const c = new ShortcutCapture(); assert.throws(() => c.down("AudioVolumeUp"));
  for (const key of "ABCDEF") c.down(`Key${key}`);
  assert.throws(() => c.down("KeyG")); assert.equal(c.chord.keys.length, 6);
  const sequence = new ShortcutCapture(); sequence.down("ControlLeft"); sequence.down("KeyA"); sequence.up("KeyA");
  assert.throws(() => sequence.down("KeyB"));
});


test("WorkBuddy 四类中的预设完整显示且现有快捷键能正确归类", () => {
  const presets=editorPresets("workbuddy","windows","press");
  assert.deepEqual([...new Set(presets.map(p=>p.group))],["WorkBuddy 功能","系统与多媒体"]);
  assert.equal(new Set(presets.map(p=>p.id)).size,presets.length);
  for(const id of ["new","quick-new","send","stop","voice","previous","next","locate","sidebar","search","find","settings","newline","voice-toggle","media-play-pause","media-previous","media-next"])
    assert(presets.some(p=>p.id===id),id);
  for(const preset of presets) {
    assert.equal(presetForBinding({...preset.binding,name:"用户自己的名称"},presets),preset.id);
    if(preset.binding.action==="shortcut") assert.doesNotThrow(()=>fromBinding(preset.binding));
    if(preset.id.startsWith("media-")) {assert.equal(preset.binding.foregroundOnly,false);assert.equal(preset.binding.key,"");}
  }
  for(const id of ["select-all","copy","paste","cut","undo","redo","backspace","delete","ArrowUp","ArrowDown","ArrowLeft","ArrowRight","scroll-up","scroll-down","home","end","page-up","page-down","tab","back-tab"]) {
    assert(!presets.some(p=>p.id===id),id);
    const original=functionPresets("workbuddy","windows","press").find(p=>p.id===id).binding;
    assert.equal(presetForBinding(original,presets),"custom");
  }
  assert.equal(presets.find(p=>p.id==="newline").binding.name,"输入时换行");
  const locate=presets.find(p=>p.id==="locate").binding;
  assert.equal(presetForBinding({...locate,foregroundOnly:false},presets),"custom");
  assert.equal(presetForBinding({...locate,extraKeys:["A"]},presets),"custom");
  assert(!editorPresets("workbuddy","windows","cw").some(p=>p.id==="voice"));
  assert(editorPresets("workbuddy","macos","press").some(p=>p.id.startsWith("media-")));
});

test("DeepSeek 软件功能优先，微信输入法绑定在自定义快捷键中回显", () => {
  for (const platform of ["windows", "macos"]) {
    const presets = editorPresets("deepseek", platform, "press");
    const groups = ["DeepSeek Harness 功能", "系统与多媒体"];
    assert.deepEqual(editorGroups("deepseek"), groups);
    assert.deepEqual([...new Set(presets.map(p => p.group))], groups);
    assert.deepEqual(presets.filter(p => p.group === groups[0]).map(p => p.id).sort(),
      ["deepseek-approve", "deepseek-cancel", "deepseek-deny", "new", "search", "send", "slash"]);
    assert.deepEqual(presets.filter(p => p.group === groups[1]).map(p => p.id).sort(),
      ["media-next", "media-play-pause", "media-previous", "scroll-down", "scroll-up", "volume-down", "volume-mute", "volume-up"]);
    for (const p of presets) assert.equal(presetForBinding(p.binding, presets), p.id);
    for (const [control, id] of Object.entries({K07:"search", K08:"deepseek-cancel", K09:"deepseek-approve", K10:"deepseek-deny", K11:"custom", K12:"new", K13:"send"})) {
      assert.equal(presetForBinding(defaults[platform][`deepseek:${control}:press`], presets), id);
    }
    const rotation = editorPresets("deepseek", platform, "cw");
    assert(!rotation.some(p => p.id === "wechat-voice" || p.id.startsWith("deepseek-")));
    assert.equal(presetForBinding(defaults[platform]["deepseek:ENC:cw"], rotation), "scroll-down");
  }
});

test("Claude Code 四类保留原生快捷键，通用和旧适配绑定不被重写", () => {
  for (const platform of ["windows", "macos"]) {
    const presets = editorPresets("claude-desktop", platform, "press");
    assert.deepEqual([...new Set(presets.map(p => p.group))], ["Claude Code 功能", "系统与多媒体"]);
    assert.equal(new Set(presets.map(p => p.id)).size, presets.length);
    for (const id of ["new", "send", "stop", "voice", "previous", "next", "sidebar", "model", "effort", "permission-mode", "diff", "browser", "terminal", "shortcuts"])
      assert(presets.some(p => p.id === id), id);
    for (const preset of presets) {
      assert.equal(presetForBinding({...preset.binding, name:"保留用户名称"}, presets), preset.id);
      if (preset.group === "Claude Code 功能") assert.equal(preset.binding.action, "shortcut");
      if (preset.binding.action === "shortcut") assert.doesNotThrow(() => fromBinding(preset.binding));
    }
    const voice = presets.find(p => p.id === "voice").binding;
    assert.equal(voice.key, "D");
    assert.deepEqual(voice.modifiers, [platform === "macos" ? "Meta" : "Ctrl"]);
    assert.equal(presets.find(p => p.id === "ime-voice").group, "系统与多媒体");
    assert.equal(presets.some(p => p.id === "media-play-pause"), ["windows", "macos"].includes(platform));
    for (const id of ["copy", "paste", "select-all", "backspace", "ArrowUp", "scroll-up", "activate", "approve", "deny"]) {
      assert(!presets.some(p => p.id === id), id);
      const original = functionPresets("claude-desktop", platform, "press").find(p => p.id === id).binding;
      const saved = JSON.stringify(original);
      assert.equal(presetForBinding(original, presets), "custom");
      assert.equal(JSON.stringify(original), saved);
    }
    assert(!editorPresets("claude-desktop", platform, "cw").some(p => ["voice", "ime-voice"].includes(p.id)));
  }
});
