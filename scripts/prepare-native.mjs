// 从本机 Windows 系统类型库生成 UIA COM 互操作声明。源码仓库无需分发预编译 DLL。
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

if (process.platform === 'win32') {
  const output = fileURLToPath(new URL('../src-tauri/resources', import.meta.url));
  const target = join(output, 'AiMicro.NativeUia.dll');
  if (!existsSync(target)) {
    const script = fileURLToPath(new URL('./generate-workbuddy-uia-interop.ps1', import.meta.url));
    const shell = join(process.env.SystemRoot, 'System32/WindowsPowerShell/v1.0/powershell.exe');
    const result = spawnSync(shell, ['-NoProfile', '-NonInteractive', '-File', script, '-OutputDirectory', output],
      { stdio: 'inherit', windowsHide: true });
    if (result.error) throw result.error;
    if (result.status !== 0 || !existsSync(target)) throw Error('未生成 Windows UIA 接口文件，请检查本机 PowerShell 脚本执行策略。');
  }
}
