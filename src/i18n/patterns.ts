// Dynamic pattern translation rules for parameterized zh-CN strings -> English.
export type PatternRule = [RegExp, (...args: string[]) => string];

export const enPatterns: PatternRule[] = [
  // Multi-part dynamic sentences (from template literals & JSX)
  [
    /^确认更新到\s+(.+?)？将先备份配置，安装后自动重新打开。$/,
    (_m, ver) =>
      `Confirm update to ${ver}? Your config will be backed up first and Studio will reopen automatically.`,
  ],
  [
    /^(.*?)确认升级到\s+(.+?)？更新期间设备控制会暂停，请勿拔线。$/,
    (_m, prefix, ver) =>
      `${prefix ? prefix + " " : ""}Confirm upgrade to ${ver}? Device controls will pause during the update—do not unplug USB.`,
  ],
  [
    /^AI Micro Studio\s+(.+?)\s+已可更新$/,
    (_m, ver) => `AI Micro Studio ${ver} is available`,
  ],
  [
    /^另有\s*(\d+)\s*个会话未分配到六键，可在上方选择并固定。$/,
    (_m, n) => `${n} more session(s) aren't assigned to the 6 keys—pick and pin above.`,
  ],
  [
    /^有\s*(\d+)\s*个新会话等待位置，可在上方选择替换。$/,
    (_m, n) => `${n} new session(s) waiting for a slot—pick one above to replace.`,
  ],
  [
    /^可用的\s+(.+?)\s+会话会自动分配到空位$/,
    (_m, agent) => `Available ${agent} sessions auto-assign to empty slots`,
  ],
  [
    /^按\s+(.+?)\s+会话最后更新时间从新到旧排列，最新会话在 K01；继续工作产生更新后自动前移，单纯查看不会前移。手动固定的按键保留原位，其余位置按时间排序。选择其他会话会同时将其固定；取消固定后恢复自动排序。$/,
    (_m, agent) =>
      `Sorted by ${agent} last-updated time (newest on K01). Active updates move forward automatically; viewing alone won't reorder. Pinned keys stay fixed while others sort by time. Selecting another session pins it; unpinning restores auto-sort.`,
  ],
  [
    /^已有配置：(.+)$/,
    (_m, name) => `Existing config: ${name === "未命名功能" ? "Untitled Action" : name}`,
  ],
  [
    /^执行功能：(.+)$/,
    (_m, label) => `Run function: ${label}`,
  ],
  [
    /^第\s*(\d+)\s*层\s*·\s*(.+)$/,
    (_m, n, rest) => `Layer ${n} · ${rest}`,
  ],
  [
    /^第\s*(\d+)\s*层$/,
    (_m, n) => `Layer ${n}`,
  ],
  [
    /^启用第\s*(\d+)\s*层$/,
    (_m, n) => `Enable Layer ${n}`,
  ],
  [
    /^编辑第\s*(\d+)\s*层$/,
    (_m, n) => `Edit Layer ${n}`,
  ],
  [
    /^选择第\s*(\d+)\s*层$/,
    (_m, n) => `Select Layer ${n}`,
  ],
  [
    /^试闪第\s*(\d+)\s*层$/,
    (_m, n) => `Test flash Layer ${n}`,
  ],
  [
    /^已复制到第\s*(\d+)\s*层$/,
    (_m, n) => `Copied to Layer ${n}`,
  ],
  [
    /^在第\s*(\d+)\s*层$/,
    (_m, n) => `On Layer ${n}`,
  ],
  [
    /^电量\s*(\d+)%$/,
    (_m, pct) => `Battery ${pct}%`,
  ],
  [
    /^会话\s*(\d+)$/,
    (_m, n) => `Session ${n}`,
  ],
  [
    /^组合按键\s*(\d+)$/,
    (_m, n) => `Combo Key ${n}`,
  ],
  [
    /^未知按键\s*(.+)$/,
    (_m, k) => `Unknown key ${k}`,
  ],
  [
    /^启用\s+(.+)$/,
    (_m, name) => `Enable ${name}`,
  ],
  [
    /^配置\s+(.+)$/,
    (_m, name) => `Configure ${name}`,
  ],
  [
    /^(.+?)\s+接入$/,
    (_m, name) => `${name} Integration`,
  ],
  [
    /^允许(.+)$/,
    (_m, action) => `Allow ${action}`,
  ],
  [
    /^([左右])侧修饰键$/,
    (_m, side) => `${side === "左" ? "Left" : "Right"} modifier`,
  ],
  [
    /^(\d+)\s*\/\s*2048\s*字符$/,
    (_m, n) => `${n} / 2048 chars`,
  ],
  [
    /^(\d+)\s*\/\s*2048\s*字节$/,
    (_m, n) => `${n} / 2048 bytes`,
  ],
  [
    /^(\d+)\s*\/\s*6\s*层$/,
    (_m, n) => `${n} / 6 layers`,
  ],
  [
    /^(\d+)\s*项更新$/,
    (_m, n) => `${n} update${n === "1" ? "" : "s"}`,
  ],
  [
    /^(\d+)\s*项检查$/,
    (_m, n) => `${n} check${n === "1" ? "" : "s"}`,
  ],
  [
    /^(\d+)\s*个对话$/,
    (_m, n) => `${n} chat${n === "1" ? "" : "s"}`,
  ],
  [
    /^(\d+)\s*步宏$/,
    (_m, n) => `${n}-step macro`,
  ],
  [
    /^(\d+)\s*步$/,
    (_m, n) => `${n} step${n === "1" ? "" : "s"}`,
  ],
  [
    /^(\d+)\s*分钟前$/,
    (_m, n) => `${n} min ago`,
  ],
  [
    /^(\d+)\s*小时前$/,
    (_m, n) => `${n} hr ago`,
  ],
  [
    /^(\d+)\s*天前$/,
    (_m, n) => `${n}d ago`,
  ],
  [
    /^(\d+)\s*分钟$/,
    (_m, n) => `${n} min`,
  ],
  [
    /^(\d+)\s*毫秒$/,
    (_m, n) => `${n} ms`,
  ],
  [
    /^通道\s*#?(\d+)$/,
    (_m, n) => `Channel #${n}`,
  ],
  [
    /^已删除「(.+?)」$/,
    (_m, name) => `Deleted '${name}'`,
  ],
  [
    /^已在预览中打开「(.+?)」$/,
    (_m, name) => `Opened '${name}' in preview`,
  ],
  [
    /^已请求导出「(.+?)」$/,
    (_m, name) => `Export requested for '${name}'`,
  ],
  [
    /^模拟打开「(.+?)」$/,
    (_m, name) => `Simulated open '${name}'`,
  ],
  [
    /^最近操作[　\s]+(.+)$/,
    (_m, action) => `Last action: ${action}`,
  ],
  [
    /^还可添加\s*(\d+)\s*层$/,
    (_m, n) => `Can add ${n} more layer${n === "1" ? "" : "s"}`,
  ],
  [
    /^共\s*(\d+)\s*步$/,
    (_m, n) => `${n} steps total`,
  ],
  [
    /^第\s*(\d+)\s*步，共\s*(\d+)\s*步$/,
    (_m, i, total) => `Step ${i} of ${total}`,
  ],
];
