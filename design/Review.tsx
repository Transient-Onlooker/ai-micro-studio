import { actionLabel } from "../src/layerLabels";
import { agentNames, controlLabel, stepLabel, type Layer, type Layout, type Steps } from "../src/layers";
import type { HostAction } from "../src/LayersKeys";
import { getState } from "./simulator";
import "./review.css";

export type ReviewProps = {
  before: Layout;
  after: Layout;
  base: Layout | null;
  platform: string;
  hosts: HostAction[];
  source?: "save" | "backup";
};

const hostTypes: Record<string, string> = {
  "macro-preview": "动作宏 · 需 Studio",
  command: "执行命令", prompt: "文本输入 · 当前光标位置", app: "启动应用", text: "文本输入 · 当前光标位置", url: "打开网址",
};
const same = (left: unknown, right: unknown) => JSON.stringify(left) === JSON.stringify(right);
const toggle = (value: boolean | undefined) => value == null ? "—" : value ? "开启" : "关闭";

function describe(layer: Layer | undefined, id: string, platform: string, hosts: HostAction[]) {
  if (!layer) return "—";
  const steps = layer.keys[id];
  if (!steps) {
    if (!layer.agent || id.includes(":") || /^K0[1-6]$/.test(id)) return "未分配";
    return actionLabel(layer, id, getState().config);
  }
  const text = steps.map(step => {
    if (typeof step !== "string" || !step.startsWith("host:")) return stepLabel(step, platform);
    const host = hosts.find(action => action.id === step.slice(5));
    if (!host) return "本机待绑定";
    // preview 仅表示内置动作名。所有用户填写的动作一律只展示类型。
    return host.kind === "preview" ? host.value : (hostTypes[host.kind] ?? "本机动作");
  }).join(" → ");
  return layer.sessions && /^K0[1-6]/.test(id) ? text + "（暂存）" : text;
}

type Field = string | boolean | number | Steps | undefined;
type Row = { label: string; current: string; next: string; risk?: string };
type Group = { title: string; rows: Row[] };

function compare({ before, after, base, hosts, platform, source }: ReviewProps) {
  const groups: Group[] = [];
  let rows: Row[] = [];
  function add(label: string, current: Field, next: Field, previous: Field,
               currentText = String(current ?? "—"), nextText = String(next ?? "—")) {
    if (same(current, next)) return;
    const deviceChanged = source !== "backup" && base && !same(current, previous);
    const risk = deviceChanged ? (same(next, previous) ? "键盘已更改" : "两边都改过") : undefined;
    rows.push({ label, current: currentText, next: currentText === nextText ? nextText + "（已更换）" : nextText, risk });
  }

  add("亮度", before.brightness, after.brightness, base?.brightness, before.brightness + "%", after.brightness + "%");
  add("前台跟随", before.follow, after.follow, base?.follow, toggle(before.follow), toggle(after.follow));
  add("跨层提醒", before.remind, after.remind, base?.remind, toggle(before.remind), toggle(after.remind));
  if (rows.length) groups.push({ title: "全局设置", rows });

  // v1 布局按槽位写入。换位与删除时比较同一层号，不能用可能重复的层名推测身份。
  for (let i = 0; i < Math.max(before.layers.length, after.layers.length); i++) {
    rows = [];
    const a = before.layers[i], b = after.layers[i], prev = base?.layers[i];
    add("层名称", a?.name, b?.name, prev?.name);
    add("关联应用", a?.agent, b?.agent, prev?.agent,
      a ? agentNames[a.agent] : "—", b ? agentNames[b.agent] : "—");
    add("启用此层", a?.enabled, b?.enabled, prev?.enabled, toggle(a?.enabled), toggle(b?.enabled));
    add("上排六键", a?.sessions, b?.sessions, prev?.sessions,
      !a ? "—" : a.sessions ? "会话" : "功能", !b ? "—" : b.sessions ? "会话" : "功能");
    add("识别色", a?.color, b?.color, prev?.color);
    const ids = new Set([...Object.keys(a?.keys ?? {}), ...Object.keys(b?.keys ?? {})]);
    for (const id of [...ids].sort()) {
      const current = a?.keys[id], next = b?.keys[id];
      if (same(current, next)) continue;
      const label = controlLabel(id) + (/^K\d\d$/.test(id) ? " 单击" : "");
      add(label, current, next, prev?.keys[id], describe(a, id, platform, hosts), describe(b, id, platform, hosts));
    }
    if (rows.length) groups.push({ title: "第 " + (i + 1) + " 层 · " + (b ?? a).name +
      (!a ? "（新增）" : !b ? "（移除）" : ""), rows });
  }
  return groups;
}

export function ReviewChanges(props: ReviewProps) {
  const groups = compare(props);
  if (!groups.length) return <p>两份布局一致。</p>;
  const backup = props.source === "backup";
  const risks = groups.flatMap(group => group.rows).filter(row => row.risk).length;
  return <div className="review-changes">
    {risks > 0 && <div className="rc-alert" role="alert">
      继续写入会覆盖键盘上的 {risks} 项新改动。取消可保留草稿和键盘当前设置。
    </div>}
    {!backup && !props.base && <div className="rc-alert">
      缺少上次同步记录，请逐项检查后再写入。
    </div>}
    <div className="rc-scroll">
      <table aria-label={backup ? "恢复内容对照" : "保存内容对照"}>
        <thead><tr><th scope="col">设置</th>
          <th scope="col">{backup ? "当前草稿" : "键盘当前"}</th>
          <th scope="col">{backup ? "备份内容" : "本机草稿"}</th>
        </tr></thead>
        {groups.map(({title, rows}) => <tbody key={title}>
          <tr><th scope="rowgroup" colSpan={3}>{title}</th></tr>
          {rows.map(({ label, current, next, risk }) => <tr key={label}>
            <th scope="row">{label}{risk && <small>{risk}</small>}</th>
            <td>{current}</td>
            <td>{next}</td>
          </tr>)}
        </tbody>)}
      </table>
    </div>
  </div>;
}
