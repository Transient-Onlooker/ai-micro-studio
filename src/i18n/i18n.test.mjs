import test from "node:test";
import assert from "node:assert/strict";
import esbuild from "esbuild";
import { pathToFileURL } from "node:url";
import fs from "node:fs";
import path from "node:path";

async function loadI18n() {
  const outFile = path.join(
    process.cwd(),
    `node_modules/.ai-micro-i18n-${process.pid}-${Date.now()}.mjs`,
  );
  await esbuild.build({
    entryPoints: ["src/i18n/index.ts"],
    bundle: true,
    format: "esm",
    platform: "node",
    packages: "external",
    outfile: outFile,
  });
  try {
    return await import(pathToFileURL(outFile).href);
  } finally {
    fs.rmSync(outFile, { force: true });
  }
}

test("i18n translates core UI labels, backend errors, dynamic patterns, and compound strings", async () => {
  const { getLocale, setLocale, toggleLocale, translateText } = await loadI18n();

  setLocale("zh-CN");
  assert.equal(getLocale(), "zh-CN");
  assert.equal(translateText("设置"), "设置");
  assert.equal(translateText("保存到键盘"), "保存到键盘");

  assert.equal(toggleLocale(), "en");
  assert.equal(getLocale(), "en");

  // Exact frontend dictionary hits
  assert.equal(translateText("设置"), "Settings");
  assert.equal(translateText("保存到键盘"), "Save to Keyboard");
  assert.equal(translateText("设备已连接"), "Device Connected");
  assert.equal(translateText("灯光与声音"), "Lighting & Sound");

  // Backend & plugin runtime strings
  assert.equal(translateText("USB 连接中断，请重新连接设备"), "USB connection interrupted; please reconnect the device");
  assert.equal(translateText("固件签名校验失败"), "Firmware signature verification failed");
  assert.equal(translateText("Claude 尚未接入"), "Claude is not integrated yet");
  assert.equal(translateText("AI Micro · 六会话"), "AI Micro · 6 Sessions");

  // Backend dynamic patterns
  assert.equal(translateText("更新服务暂不可用（503）"), "Update service temporarily unavailable (503)");
  assert.equal(translateText("读取配置失败：permission denied"), "Failed to read configuration: permission denied");
  assert.equal(translateText("请先安装 Cursor"), "Please install Cursor first");

  // Preserves leading/trailing whitespace
  assert.equal(translateText("  取消  "), "  Cancel  ");

  // Frontend dynamic patterns
  assert.equal(translateText("第 2 层"), "Layer 2");
  assert.equal(translateText("电量 85%"), "Battery 85%");
  assert.equal(translateText("12 / 2048 字符"), "12 / 2048 chars");
  assert.equal(translateText("3 分钟前"), "3 min ago");
  assert.equal(translateText("2 项更新"), "2 updates");
  assert.equal(translateText("启用 Claude Code"), "Enable Claude Code");
  assert.equal(translateText("配置 Cursor"), "Configure Cursor");
  assert.equal(translateText("通道 #2"), "Channel #2");

  // Compound strings joined by separators
  assert.equal(translateText("第 1 层 · 已停用 · 开机默认"), "Layer 1 · Disabled · Boot Default");
  assert.equal(translateText("当前层 · Codex"), "Current Layer · Codex");

  // Non-Chinese strings pass through untouched
  assert.equal(translateText("Ctrl + Shift + S"), "Ctrl + Shift + S");
  assert.equal(translateText("AI Micro Studio"), "AI Micro Studio");

  // Switch back to zh-CN
  setLocale("zh-CN");
  assert.equal(translateText("设置"), "设置");
});
