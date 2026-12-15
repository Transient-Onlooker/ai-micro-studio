// Tauri 保留带版本号的构建产物。另生成供用户下载的固定文件名。
import { copyFileSync, readFileSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { fileURLToPath } from 'node:url';

if (process.platform !== 'win32' || process.arch !== 'x64') {
  throw new Error('请在 Windows x64 环境中生成此安装包');
}
const native = fileURLToPath(new URL('../src-tauri/', import.meta.url));
const { productName, version } = JSON.parse(readFileSync(join(native, 'tauri.conf.json'), 'utf8'));
const target = resolve(native, process.env.CARGO_TARGET_DIR || 'target');
const folder = join(target, 'release', 'bundle', 'nsis');
const installer = join(folder, productName + '_' + version + '_x64-setup.exe');
const output = join(folder, 'AI-Micro-Studio-Setup.exe');
copyFileSync(installer, output);
console.log('已生成安装包', output);
