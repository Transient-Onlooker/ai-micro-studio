"""使用真实 NSIS 安装器和 COM 快捷方式的隔离回归。

仅使用 --work-dir 内的占位文件和快捷方式；注册表使用唯一测试产品名，finally 清理。
不启动 AI Micro，不安装真实产品，不改真实用户入口。测试产物保留供验收。
"""
from pathlib import Path
import os,subprocess,json,uuid,winreg,argparse
parser=argparse.ArgumentParser(description="Windows NSIS 更新目录与入口隔离回归；先完成一次 Tauri NSIS 构建")
parser.add_argument('--work-dir',required=True,help='测试产物父目录；自动创建唯一子目录，不触碰真实桌面')
args=parser.parse_args()
project=Path(__file__).resolve().parents[1]
root=Path(args.work_dir).resolve()/('nsis-hooks-'+uuid.uuid4().hex[:8])
root.mkdir(parents=True,exist_ok=False)
nsis=Path(os.environ['LOCALAPPDATA'])/'tauri/NSIS/makensis.exe'
product='AI Micro Hook Test '+uuid.uuid4().hex[:8]
legacy=root/'历史 Programs'/'AI Micro';default=root/'Default AI Micro';custom=root/'自定义 目录'/'AI Micro'
for d in [legacy,default,custom]:d.mkdir(parents=True,exist_ok=True);(d/'ai-micro-companion.exe').write_bytes(b'test placeholder')
src=project/'src-tauri'
script=f'''Unicode true
RequestExecutionLevel user
!include MUI2.nsh
!include FileFunc.nsh
!include LogicLib.nsh
!include "Win\\COM.nsh"
!include "Win\\Propkey.nsh"
!include "{src/'target/release/nsis/x64/utils.nsh'}"
!define PRODUCTNAME "{product}"
!define MAINBINARYNAME "ai-micro-companion"
!define BUNDLEID "test.ai-micro-update-hook"
!define AI_MICRO_LEGACY_DIR "{legacy}"
!define AI_MICRO_DEFAULT_DIR "{default}"
!define AI_MICRO_DESKTOP_LINK "{root/'desktop.lnk'}"
!define AI_MICRO_STARTMENU_LINK "{root/'start-menu.lnk'}"
!include "{src/'installer-hooks.nsh'}"
Name "{product}"
OutFile "{root/'test-installer.exe'}"
InstallDir "{default}"
Var UpdateMode
Function .onInit
 SetRegView 64
 StrCpy $UpdateMode 0
 ${{GetParameters}} $0
 ${{GetOptions}} $0 "/UPDATE" $1
 ${{IfNot}} ${{Errors}}
  StrCpy $UpdateMode 1
 ${{EndIf}}
 ClearErrors
 ${{GetOptions}} $0 "/NOENTRY" $1
 ${{If}} ${{Errors}}
  CreateShortCut "{root/'desktop.lnk'}" "{default/'ai-micro-companion.exe'}"
  CreateShortCut "{root/'start-menu.lnk'}" "{default/'ai-micro-companion.exe'}"
 ${{EndIf}}
FunctionEnd
Section
 SetOutPath $INSTDIR
 !insertmacro NSIS_HOOK_PREINSTALL
 FileOpen $0 "{root/'result.txt'}" w
 FileWriteUTF16LE $0 "$INSTDIR"
 FileClose $0
 !insertmacro NSIS_HOOK_POSTINSTALL
 !insertmacro IsShortcutTarget "{root/'desktop.lnk'}" "$INSTDIR\\ai-micro-companion.exe"
 Pop $R2
 !insertmacro IsShortcutTarget "{root/'start-menu.lnk'}" "$INSTDIR\\ai-micro-companion.exe"
 Pop $R3
 FileOpen $0 "{root/'shortcuts.txt'}" w
 FileWrite $0 "$R2,$R3"
 FileClose $0
SectionEnd
'''
(root/'test-installer.nsi').write_text(script,encoding='utf-8-sig')
r=subprocess.run([str(nsis),'/V2',str(root/'test-installer.nsi')],capture_output=True);assert r.returncode==0,r.stdout.decode(errors='replace')+r.stderr.decode(errors='replace')
run_key=r'Software\Microsoft\Windows\CurrentVersion\Run'
results=[]
try:
 for mode,path,args in [('legacy',legacy,'/S /UPDATE'),('explicit',custom,f'/S /UPDATE /D={custom}'),('explicit-default',default,f'/S /UPDATE /D={default}'),('normal-install',default,'/S')]:
  with winreg.CreateKeyEx(winreg.HKEY_CURRENT_USER,run_key,0,winreg.KEY_SET_VALUE|winreg.KEY_WOW64_64KEY) as k:winreg.SetValueEx(k,product,0,winreg.REG_SZ,'old-entry --background')
  # 用原始 NSIS 参数规则传入含空格路径，不能使用 subprocess 自动加引号。
  r=subprocess.run(f'"{root/"test-installer.exe"}" {args}',timeout=30);assert r.returncode==0
  actual=(root/'result.txt').read_text(encoding='utf-16-le').lstrip('\ufeff');assert actual==str(path),(mode,actual,path)
  with winreg.OpenKey(winreg.HKEY_CURRENT_USER,run_key,0,winreg.KEY_READ|winreg.KEY_WOW64_64KEY) as k:value=winreg.QueryValueEx(k,product)[0]
  expected='old-entry --background' if mode=='normal-install' else f'"{path/"ai-micro-companion.exe"}" --background'
  assert value==expected,value
  assert (root/'shortcuts.txt').read_text()=='1,1',(mode,'shortcut targets incorrect')
  results.append({'case':mode,'directory':actual,'autostart':value,'shortcutTargetsMatch':True})
 # 用户原本关闭开机启动时，不应重新开启。
 with winreg.OpenKey(winreg.HKEY_CURRENT_USER,run_key,0,winreg.KEY_SET_VALUE|winreg.KEY_WOW64_64KEY) as k:winreg.DeleteValue(k,product)
 (root/'desktop.lnk').unlink();(root/'start-menu.lnk').unlink()
 subprocess.run(f'"{root/"test-installer.exe"}" /S /UPDATE /NOENTRY',check=True,timeout=30)
 assert not (root/'desktop.lnk').exists() and not (root/'start-menu.lnk').exists()
 with winreg.OpenKey(winreg.HKEY_CURRENT_USER,run_key,0,winreg.KEY_READ|winreg.KEY_WOW64_64KEY) as k:
  try:winreg.QueryValueEx(k,product);raise AssertionError('意外启用开机启动')
  except FileNotFoundError:pass
 out=root/'nsis-hook-tests.json';out.write_text(json.dumps({'passed':True,'cases':results,'disabledAutostartPreserved':True,'deletedShortcutsPreserved':True},ensure_ascii=False,indent=2),encoding='utf-8')
 print('NSIS_HOOK_TESTS_PASSED',len(results),str(out))
finally:
 with winreg.OpenKey(winreg.HKEY_CURRENT_USER,run_key,0,winreg.KEY_SET_VALUE|winreg.KEY_WOW64_64KEY) as k:
  try:winreg.DeleteValue(k,product)
  except FileNotFoundError:pass
