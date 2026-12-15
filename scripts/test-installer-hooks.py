"""使用真实 NSIS 安装器和 COM 快捷方式的隔离回归。

仅使用 --work-dir 内的占位文件和快捷方式；注册表使用唯一测试产品名，finally 清理。
不启动 AI Micro，不安装真实产品，不改真实用户入口。测试产物保留供验收。
"""
import argparse
import json
import os
from pathlib import Path
import subprocess
import uuid
import winreg

parser = argparse.ArgumentParser(description="Windows NSIS 更新目录与入口隔离回归，请先完成一次 Tauri NSIS 构建")
parser.add_argument('--work-dir', required=True, help='测试产物父目录，每次自动创建唯一子目录')
options = parser.parse_args()
src = Path(__file__).resolve().parents[1] / 'src-tauri'
target = Path(os.environ.get('CARGO_TARGET_DIR') or src / 'target').resolve()
utils = target / 'release/nsis/x64/utils.nsh'
if not utils.is_file():
    parser.error(f'缺少 NSIS 工具脚本 {utils}，请先在同一个 CARGO_TARGET_DIR 构建安装包')
nsis = Path(os.environ['LOCALAPPDATA']) / 'tauri/NSIS/makensis.exe'
nonce = uuid.uuid4().hex[:12]
root = Path(options.work_dir).resolve() / ('nsis-hooks-' + nonce)
root.mkdir(parents=True, exist_ok=False)
product = 'AI Micro Studio Test ' + nonce
old_product = 'AI Micro Test ' + nonce
manufacturer = 'AI Micro Test Vendor ' + nonce
binary = 'ai-micro-companion.exe'
legacy = root / '历史 Programs' / 'AI Micro'
default = root / 'Default AI Micro Studio'
custom = root / '自定义 目录' / 'AI Micro'
for directory in [legacy, default, custom]:
    directory.mkdir(parents=True, exist_ok=True)
    (directory / binary).write_bytes(b'test placeholder')
other = root / 'other.exe'
other.write_bytes(b'unrelated placeholder')
desktop, menu = root / 'desktop.lnk', root / 'start-menu.lnk'
old_desktop, old_menu = root / 'old-desktop.lnk', root / 'old-start-menu.lnk'
uninstall = r'Software\Microsoft\Windows\CurrentVersion\Uninstall'
vendor = 'Software\\' + manufacturer
run_key = r'Software\Microsoft\Windows\CurrentVersion\Run'
result, shortcuts = root / 'result.txt', root / 'shortcuts.txt'
installer = root / 'test-installer.exe'
script = rf'''Unicode true
RequestExecutionLevel user
!include MUI2.nsh
!include FileFunc.nsh
!include LogicLib.nsh
!include "Win\COM.nsh"
!include "Win\Propkey.nsh"
!include "{utils}"
!define PRODUCTNAME "{product}"
!define MANUFACTURER "{manufacturer}"
!define UNINSTKEY "{uninstall}\{product}"
!define MANUPRODUCTKEY "{vendor}\{product}"
!define MAINBINARYNAME "ai-micro-companion"
!define BUNDLEID "test.ai-micro-update-hook.{nonce}"
!define AI_MICRO_OLD_NAME "{old_product}"
!define AI_MICRO_LEGACY_DIR "{legacy}"
!define AI_MICRO_DEFAULT_DIR "{default}"
!define AI_MICRO_DESKTOP_LINK "{desktop}"
!define AI_MICRO_STARTMENU_LINK "{menu}"
!define AI_MICRO_OLD_DESKTOP_LINK "{old_desktop}"
!define AI_MICRO_OLD_STARTMENU_LINK "{old_menu}"
!include "{src/'installer-hooks.nsh'}"
Name "{product}"
OutFile "{installer}"
InstallDir "{default}"
Var UpdateMode
Function .onInit
 SetRegView 64
 SetShellVarContext current
 StrCpy $UpdateMode 0
 ${{GetParameters}} $0
 ${{GetOptions}} $0 "/UPDATE" $1
 ${{IfNot}} ${{Errors}}
  StrCpy $UpdateMode 1
 ${{EndIf}}
 ClearErrors
 ${{GetOptions}} $0 "/OLDENTRY" $1
 ${{IfNot}} ${{Errors}}
  CreateShortCut "{old_desktop}" "{custom / binary}"
  CreateShortCut "{old_menu}" "{custom / binary}"
  Return
 ${{EndIf}}
 ClearErrors
 ${{GetOptions}} $0 "/UNRELATED" $1
 ${{IfNot}} ${{Errors}}
  CreateShortCut "{old_desktop}" "{other}"
  CreateShortCut "{old_menu}" "{other}"
  Return
 ${{EndIf}}
 ClearErrors
 ${{GetOptions}} $0 "/NOENTRY" $1
 ${{If}} ${{Errors}}
  CreateShortCut "{desktop}" "{default / binary}"
  CreateShortCut "{menu}" "{default / binary}"
 ${{EndIf}}
FunctionEnd
Section
 SetOutPath $INSTDIR
 !insertmacro NSIS_HOOK_PREINSTALL
 FileOpen $0 "{result}" w
 FileWriteUTF16LE $0 "$INSTDIR"
 FileClose $0
 ; 与 Tauri 安装器的顺序一致，先登记新版本，再执行安装后迁移。
 WriteRegStr HKCU "${{UNINSTKEY}}" "MainBinaryName" "{binary}"
 WriteRegStr HKCU "${{UNINSTKEY}}" "InstallLocation" '"$INSTDIR"'
 !insertmacro NSIS_HOOK_POSTINSTALL
 !insertmacro IsShortcutTarget "{desktop}" "$INSTDIR\{binary}"
 Pop $R2
 !insertmacro IsShortcutTarget "{menu}" "$INSTDIR\{binary}"
 Pop $R3
 !insertmacro IsShortcutTarget "{old_desktop}" "{other}"
 Pop $R4
 !insertmacro IsShortcutTarget "{old_menu}" "{other}"
 Pop $R5
 FileOpen $0 "{shortcuts}" w
 FileWrite $0 "$R2,$R3,$R4,$R5"
 FileClose $0
SectionEnd
'''
source = root / 'test-installer.nsi'
source.write_text(script, encoding='utf-8-sig')
subprocess.run([str(nsis), '/V2', str(source)], check=True, timeout=60)

hkcu = winreg.HKEY_CURRENT_USER
view = winreg.KEY_WOW64_64KEY
old_uninstall = uninstall + '\\' + old_product
old_vendor = vendor + '\\' + old_product
results = []


def write_value(key, name, value):
    with winreg.CreateKeyEx(hkcu, key, 0, winreg.KEY_SET_VALUE | view) as handle:
        winreg.SetValueEx(handle, name, 0, winreg.REG_SZ, value)


def read_value(key, name):
    try:
        with winreg.OpenKey(hkcu, key, 0, winreg.KEY_QUERY_VALUE | view) as handle:
            return winreg.QueryValueEx(handle, name)[0]
    except FileNotFoundError:
        return None


def cleanup_registry():
    # 只删本次随机生成的测试项，不删除系统 Run 键或共享的 Uninstall 键。
    for name in [old_product, product]:
        try:
            with winreg.OpenKey(hkcu, run_key, 0, winreg.KEY_SET_VALUE | view) as handle:
                winreg.DeleteValue(handle, name)
        except FileNotFoundError:
            pass
    for key in [old_uninstall, old_vendor, uninstall + '\\' + product, vendor + '\\' + product, vendor]:
        try:
            winreg.DeleteKeyEx(hkcu, key, view)
        except FileNotFoundError:
            pass


def check(mode, path, arguments, *, registered=False, entries='new', enabled=True):
    for entry in [desktop, menu, old_desktop, old_menu, result, shortcuts]:
        entry.unlink(missing_ok=True)
    if registered:
        write_value(old_vendor, '', str(custom))
        write_value(old_uninstall, 'MainBinaryName', binary)
        write_value(old_uninstall, 'Publisher', manufacturer)
        write_value(old_uninstall, 'InstallLocation', f'"{custom}"')
        write_value(old_uninstall, 'UninstallString', f'"{custom / "uninstall.exe"}"')
    command = f'"{path / binary}"'
    if enabled:
        write_value(run_key, old_product, command)
    # /D 必须位于命令行末尾，NSIS 自行解析含空格路径，不使用 subprocess 的自动引号。
    subprocess.run(f'"{installer}" {arguments}', check=True, timeout=30)
    actual = result.read_text(encoding='utf-16-le').lstrip('\ufeff')
    assert actual == str(path), (mode, actual, path)
    value = read_value(run_key, old_product)
    expected = command + (' --background' if '/UPDATE' in arguments else '') if enabled else None
    assert value == expected, (mode, value, expected)
    assert read_value(run_key, product) is None, (mode, '重复创建自启动项')
    if registered:
        try:
            with winreg.OpenKey(hkcu, old_uninstall, 0, winreg.KEY_READ | view):
                raise AssertionError((mode, '旧卸载条目仍存在'))
        except FileNotFoundError:
            pass
    targets = shortcuts.read_text()
    if entries == 'unrelated':
        assert targets == '0,0,1,1', (mode, targets)
        assert old_desktop.exists() and old_menu.exists()
        assert not desktop.exists() and not menu.exists()
    elif entries == 'missing':
        assert not any(p.exists() for p in [desktop, menu, old_desktop, old_menu]), mode
    else:
        assert targets == '1,1,0,0', (mode, targets)
        assert not old_desktop.exists() and not old_menu.exists(), mode
    results.append({'case': mode, 'directory': actual, 'autostart': value, 'shortcutTargetsMatch': True})
    cleanup_registry()


try:
    check('legacy', legacy, '/S /UPDATE')
    check('explicit', custom, f'/S /UPDATE /D={custom}')
    check('explicit-default', default, f'/S /UPDATE /D={default}')
    check('normal-install', default, '/S')
    check('no-entries', legacy, '/S /UPDATE /NOENTRY', entries='missing', enabled=False)
    check('rename-upgrade', custom, '/S /UPDATE /OLDENTRY', registered=True)
    check('keep-unrelated', custom, f'/S /UPDATE /UNRELATED /D={custom}',
          registered=True, entries='unrelated', enabled=False)
    output = root / 'nsis-hook-tests.json'
    output.write_text(json.dumps({
        'passed': True, 'cases': results, 'disabledAutostartPreserved': True,
        'deletedShortcutsPreserved': True, 'unrelatedShortcutsPreserved': True,
    }, ensure_ascii=False, indent=2), encoding='utf-8')
    print('NSIS_HOOK_TESTS_PASSED', len(results), str(output))
finally:
    cleanup_registry()
