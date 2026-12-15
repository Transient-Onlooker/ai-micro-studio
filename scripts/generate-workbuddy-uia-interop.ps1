param([Parameter(Mandatory=$true)][string]$OutputDirectory)
$ErrorActionPreference='Stop'
New-Item -ItemType Directory -Force -Path $OutputDirectory | Out-Null
Push-Location ([IO.Path]::GetFullPath($OutputDirectory))
try {
Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
using System.Reflection;
using System.Reflection.Emit;
public class ImportUia : ITypeLibImporterNotifySink {
 [DllImport("oleaut32.dll",CharSet=CharSet.Unicode,PreserveSig=false)]
 static extern void LoadTypeLibEx(string path,int kind,out System.Runtime.InteropServices.ComTypes.ITypeLib lib);
 public static void Run(string output) {
  System.Runtime.InteropServices.ComTypes.ITypeLib lib;
  LoadTypeLibEx(Environment.GetFolderPath(Environment.SpecialFolder.System)+"\\UIAutomationCore.dll",2,out lib);
  var asm=new TypeLibConverter().ConvertTypeLibToAssembly(lib,output,TypeLibImporterFlags.SafeArrayAsSystemArray,new ImportUia(),null,null,"AiMicro.NativeUia",null);
  asm.Save(System.IO.Path.GetFileName(output));
 }
 public void ReportEvent(ImporterEventKind kind,int code,string message) {}
 public Assembly ResolveRef(object lib) { throw new NotSupportedException(); }
}
"@
[ImportUia]::Run((Join-Path (Get-Location) 'AiMicro.NativeUia.dll'))
$assembly=[Reflection.Assembly]::LoadFrom((Join-Path (Get-Location) 'AiMicro.NativeUia.dll'))
$assembly.GetTypes() | Where-Object { $_.Name -match '^(CUIAutomation|IUIAutomation(Element|CacheRequest|ElementArray)?|tagPOINT|tagRECT)$' } | Select-Object FullName

} finally { Pop-Location }
