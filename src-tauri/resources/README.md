# WorkBuddy 原生辅助功能依赖

`AiMicro.NativeUia.dll` 是从 Windows 自带 `UIAutomationCore.dll` 类型库生成的 COM 接口元数据，不包含或复制 Windows 系统库实现。上位机将此接口程序集和适配源码一起内嵌到可执行文件中，客户无需安装 SDK 或联网下载依赖。

- 生成脚本：`../../scripts/generate-workbuddy-uia-interop.ps1`，用 Windows PowerShell 5.1 执行，`-OutputDirectory` 指向独立临时目录。
- 本次来源系统库文件版本：`7.2.26100.9949 (WinBuild.160101.0800)`。
- 接口程序集 SHA256：`0FAD8A209BD39CC3909DF064A8173D730B1C3D814163AE9A1C2E72C5797C86F1`。
- 实际仅使用基础 `IUIAutomation`、元素、缓存、焦点、Invoke 和 Scroll 接口；不依赖新版本扩展接口。
- 本地包装层：`../src/workbuddy-uia-native.cs`。不能重新引入旧 `System.Windows.Automation` 的逐节点代理作为主扫描路径。

官方参考：[UI Automation 缓存](https://learn.microsoft.com/en-us/windows/win32/winauto/uiauto-cachingforclients)、[线程模型](https://learn.microsoft.com/en-us/windows/win32/winauto/uiauto-threading)。
