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
  assert.equal(translateText("连接键盘"), "Connect Keyboard");
  assert.equal(translateText("重新连接"), "Reconnect");
  assert.equal(translateText("正在重连…"), "Reconnecting…");

  // Connection badge, tooltips, discovery toasts & status
  assert.equal(translateText("蓝牙 #1"), "Bluetooth #1");
  assert.equal(translateText("有线 #2"), "Wired #2");
  assert.equal(translateText("已连接 #3"), "Connected #3");
  assert.equal(translateText("蓝牙 #1 · 点击断开连接"), "Bluetooth #1 · Click to disconnect");
  assert.equal(translateText("蓝牙 #1，电量 92%"), "Bluetooth #1, Battery 92%");
  assert.equal(translateText("蓝牙 #1 已重连"), "Bluetooth #1 reconnected");
  assert.equal(translateText("正在查找键盘…"), "Searching for keyboard…");
  assert.equal(translateText("正在查找键盘..."), "Searching for keyboard...");
  assert.equal(translateText("正在查找使用分层固件的键盘…"), "Searching for a keyboard running layered firmware…");
  assert.equal(translateText("模拟蓝牙"), "Simulate Bluetooth");

  // Split JSX / dynamic session & layer patterns
  assert.equal(translateText("第 3 个会话"), "Session #3");
  assert.equal(
    translateText("打开 Codex 的第 3 个会话。要单独改键，请选「功能」。"),
    "Opens session #3 in Codex. Switch to 'Function' to customize keys individually.",
  );
  assert.equal(translateText("编辑第 2 步"), "Edit Step 2");
  assert.equal(translateText("第 2 层名称不能为空，最多 48 字节"), "Layer 2 name cannot be empty (max 48 bytes)");
  assert.equal(translateText("回到 Codex 编辑，键盘保持不变"), "Return to editing Codex (keyboard stays unchanged)");
  assert.equal(translateText("Codex 已保存，键盘正在使用 Cursor"), "Codex saved; keyboard using Cursor");
  assert.equal(translateText("等待 250 ms"), "Wait 250 ms");
  assert.equal(translateText("全部图层 · 4 层"), "All Layers · 4 layers");
  assert.equal(translateText("通道 #1 · 4 层"), "Channel #1 · 4 layers");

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
  assert.equal(translateText("第 1 层 · 已停用 · 开机默认"), "Layer 1 · Disabled · Startup Default");
  assert.equal(translateText("当前层 · Codex"), "Current Layer · Codex");

  // Non-Chinese strings pass through untouched
  assert.equal(translateText("Ctrl + Shift + S"), "Ctrl + Shift + S");
  assert.equal(translateText("AI Micro Studio"), "AI Micro Studio");

  // Switch back to zh-CN
  setLocale("zh-CN");
  assert.equal(translateText("设置"), "设置");

  // P0/P1 audit regressions: zero residual CJK or full-width punctuation
  const auditCases = [
    "K01，My Chat，running",
    "第 1 层 · 办公快捷键 · 开机默认 · 单击编辑，双击切层",
    "旋钮 ↻ 音量加",
    "旋钮 ↺ 音量减",
    "旋钮 按 静音",
    "摇杆 ↑ 光标上移",
    "向上选择文字",
    "向下选择文字",
    "向左选择文字",
    "向右选择文字",
    "当前版本 官方版 0.3.2",
    "当前版本 实验室版 0.1.36",
    "自定义键位将备份到下载文件夹，升级后可通过「导入或替换层」恢复兼容键位。确认升级到 0.3.2？更新期间设备控制会暂停，请勿拔线。",
    "自定义键位将备份到下载文件夹，升级后可通过「导入或替换层」恢复兼容键位。更新时请勿断开 USB。",
    "已读取 3 个会话。使用 K11 录音时，请先让 WorkBuddy 位于前台。",
    "第 1 步 输入 Hello",
    "编辑 · 输入 Hello",
    "预演 1/3 · 输入 Hello",
    "打开 记事本",
    "键盘正在使用 办公快捷键",
    "确认键 需要 1–16 个动作。",
    "自动休眠时间 从不 → 5 分钟",
    "允许批准",
    "已有配置：复制",
    "执行功能：复制",
    "方向键 上",
    "小键盘 回车",
    "最近操作　复制",
    "已确认：允许",
    "已选中：其他补充；按 K13 进入输入",
    "已选中：允许；按 K13 确认",
    "模拟键盘已切到第 2 层 · 办公快捷键",
    "先按下 Ctrl + C",
    "然后等待 100 ms",
    "最后输入 Hello",
    "my-project · 3 个会话",
    "有 2 个会话文件暂不可读，其余会话可正常使用。",
    "等待 DeepSeek Harness 本地桥连接，请查看接入说明",
    "DeepSeek Harness 接入端口 27941 已占用",
    "蓝牙 hid 打开失败：device removed",
    "K01：已请求打开对应会话",
    "K08：未执行，目标应用不在前台或无法识别",
    "K13：已发送",
    "设备身份或协议不匹配",
    "无法打开 Claude 会话",
    "WorkBuddy 适配器未完成操作",
    "发现新版本0.3.1",
    "发现新版本官方版 0.3.2",
    "WorkBuddy 专属功能",
    "Claude Code 专属功能",
    "已替换「办公快捷键」",
    "先按下",
    "然后等待",
    "最后打开",
    "最后输入",
    "左 Ctrl",
    "右 Option",
    "左 Ctrl + 右 Shift + A",
    "左 Option + 右 Option + 右 Command",
    "移除 左 Ctrl",
    "官方版",
    "实验室版",
    "正在连接键盘...",
    "原生快捷键",
    "界面已变化或读取权限不可用，请重新检查（AXChildren, AX -25200）",
    "选项 1；按 K13 确认",
  ];
  const badRe = /[\u4e00-\u9fff，。；：、]/;
  for (const input of auditCases) {
    const out = translateText(input, "en");
    assert.equal(badRe.test(out), false, `Residual CJK/punctuation in: ${input} => ${out}`);
  }
});
