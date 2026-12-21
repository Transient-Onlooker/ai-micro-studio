// 预览仅模拟主窗口，不调用系统窗口管理器。
export const getCurrentWindow = () => ({
  label: "main",
  async hide() {},
});
