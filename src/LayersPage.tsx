import {useCliDraft} from "./cliDraft";
import {invoke} from "@tauri-apps/api/core";
import { useEffect, useRef, useState, type ChangeEvent, type CSSProperties } from "react";
import { Icon, Modal } from "./components";
import { LayerSymbol, StudioMark } from "./LayerSymbols";
import { controlNames, defaultConfig, type AgentId, type CommunityId, type Config, type RuntimeStatus } from "./model";
import { desktop } from "./bridge";
import {
  activateLayer, connectLayers, disconnectLayers, getLayers, listHostActions, saveLayers, saveLayersFile, type LayerSnapshot,
} from "./layerBridge";
import {
  agentLabel, bytes, changeAvailability, checkedDraft, checkedLayout, exportFile, importFile, initialLayout, layerPresets,
  placeLayer, removeLayer, reorder, sameLayout, targetFor, type FileKind, type Layer, type Layout,
} from "./layers";
import { KeyDetails, LayerKeyboard, LayerKeys, type HostAction } from "./LayersKeys";
import {sleepLabel} from "./AutoSleep";
import {DeviceVolumeControl,validVolumeEdit,writeVolume,type VolumeEdit} from "./DeviceVolumeControl";
import { LayerConnectionHelp, connectionCopy, inputBlocked } from "./LayerConnectionHelp";
import "./layers.css";

type Draft = { volume?:VolumeEdit|null; layout: Layout; base: Layout | null; review?: boolean };
type Review = { kind: "backup"; layout: Layout; platform: string }
  | { kind: "save"; layout: Layout; generation: number; compared: Layout };
type Candidate = { layer: Layer; platform: string; target: number; imported: boolean };
export type LayerTools = (props: {
  layout: Layout; index: number; changeBrightness: (value: number) => void;
}) => React.ReactNode;
// 浏览器原型与桌面界面共用一套配置读写和草稿逻辑，呈现方式从入口注入。
type SaveReceipt = { pos: number; onlyLayer: boolean; kept: boolean };
type PlaceReceipt = { placement: string; previous: number };
export type SceneProps = {
  layout: Layout; pos: number; control: string; config: Config; hosts: HostAction[]; platform: string;
  channel?:number; deviceBrightness?:number|null; savedBrightness:number;
  connected: boolean; current: Layer | null; dirty: boolean; conflict: boolean; busy: boolean;
  board: React.ReactNode; message: React.ReactNode;
  livePos: number; editLayer: (index: number) => void; editControl: (id:string) => void;
  navigation: (active: number, tabAction: React.ReactNode, barAction: React.ReactNode, onLayerDoubleClick?: () => void) => React.ReactNode;
  saved?: SaveReceipt; dismissNotice: () => void; openAdd: () => void;
  setKeyEditing?: (editing:boolean) => void;
  closeKey: () => void; changeLayer: (next: Layer) => void; addHost: (host: HostAction) => void;
  onConnect: () => void; onDisconnect: () => void; activate?: () => void; onAgent?: () => void; onBack: () => void;
  changeBrightness: (level: number) => void; options: () => void; save: () => void; discard: () => void;
  volume: VolumeEdit|null;
  changePreferences: (next: Pick<Layout,"brightness"|"follow"|"remind">,volume?:VolumeEdit|null) => void;
  importLayout: (kind:FileKind) => void; exportLayout: (kind:FileKind) => void;
  configureAgent: (agent:"workbuddy"|"claude-desktop"|"deepseek") => void;
  onFactoryReset: () => void; canUndo: boolean; undo: () => void;
  needsReview: boolean;
};
export type AddLayerProps = {
  layers: Layer[]; platform: string; config: Config;
  close: () => void; importLayer: () => void;
  place: (layer:Layer,index:number) => void;
};
export type ManageLayersProps = {
  layers: Layer[]; pos: number; editing: number; config: Config; platform: string;
  remove: (index:number) => void;
  close: (replace:boolean) => void; apply: (layers:Layer[],editing:number,settings:number) => void;
  download: (kind:FileKind,json:string) => void;
};
export type Presentation = {
  recentSessionsOnly?: boolean;
  ManageLayers?: React.ComponentType<ManageLayersProps>;
  AddLayer?: React.ComponentType<AddLayerProps>;
  Scene: React.ComponentType<SceneProps>;
  Changes: React.ComponentType<{
    before: Layout; after: Layout; base: Layout | null; hosts: HostAction[]; platform: string; source: Review["kind"];
  }>;
};
type Props = { agentSettingsOpen?:boolean; presentation?: Presentation; status: RuntimeStatus; onBack: () => void; onAgent: (id: AgentId | CommunityId) => void; config?:Config; tools?: LayerTools };
const fallbackConfig = defaultConfig();
const draftStorage = "ai-micro.unified.v1.draft";
const system = (platform: string) => platform === "macos" ? "macOS" : platform === "browser" ? "网页" : "Windows";
const errorText = (e: unknown) => e instanceof Error ? e.message : String(e);
function draftKey(channel:number){
  return channel===1?draftStorage:draftStorage+".channel"+channel;
}
function restoreDraft(channel=1): Draft | null {
  try {
    const parsed = JSON.parse(localStorage.getItem(draftKey(channel)) || "null");
    if (parsed) return { volume:validVolumeEdit(parsed.volume)?parsed.volume:null, layout: checkedDraft(parsed.layout), base: parsed.base && checkedLayout(parsed.base), review: parsed.review === true };
  } catch { /* 旧格式或无效的草稿不能替代设备配置。 */ }
  return null;
}
function download(kind: FileKind, json: string) {
  const url = URL.createObjectURL(new Blob([json], { type: "application/json;charset=utf-8" }));
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = "AI-Micro-" + kind + "-" + new Date().toISOString().slice(0,19).replaceAll(":", "-") + ".json";
  document.body.appendChild(anchor);
  try { anchor.click(); } finally { anchor.remove(); setTimeout(() => URL.revokeObjectURL(url), 30000); }
}

function Compare({ before, after, platform, hosts }: {
  before: Layout; after: Layout; platform: string; hosts: HostAction[];
}) {
  const changed = before.brightness !== after.brightness || before.follow !== after.follow || before.remind !== after.remind;
  return <div className="l-compare">
    {changed && <div className="l-compare-global">
      {before.brightness !== after.brightness && <span>亮度 {before.brightness}% → {after.brightness}%</span>}
      {before.follow !== after.follow && <span>前台跟随{after.follow ? "开启" : "关闭"}</span>}
      {before.remind !== after.remind && <span>跨层提醒{after.remind ? "开启" : "关闭"}</span>}
    </div>}
    {Array.from({ length: Math.max(before.layers.length, after.layers.length) }, (_, i) => {
      const old = before.layers[i], next = after.layers[i];
      if (old && next && sameLayout({ ...before, layers:[old] }, { ...before, layers:[next] })) return null;
      return <details key={i} open>
        <summary>第 {i + 1} 层 · {old?.name || "空位"} → {next?.name || "移除"}
          {next && <span className="l-chip"><i style={{ background:next.color }}/>{next.enabled ? agentLabel(next.agent) : "已停用"}</span>}
        </summary>
        {next && <KeyDetails layer={next} platform={platform} hosts={hosts}/>}
      </details>;
    })}
    {sameLayout(before, after) && <p>两份布局一致。</p>}
  </div>;
}

export function Layers({ agentSettingsOpen=false, status, onAgent, onBack, config = fallbackConfig, tools: Tools, presentation }: Props) {
  const [snapshot, receive] = useState<LayerSnapshot | null>(null);
  const [draft, setDraft] = useState<Draft | null>(()=>restoreDraft());
  const [scope,setScope]=useState(1);
  const history = useRef<{before:Draft|null;editing?:number}[]>([]);
  const Scene = presentation?.Scene, Changes = presentation?.Changes, AddLayer = presentation?.AddLayer;
  const ManageLayers = presentation?.ManageLayers;
  const hadDraft = useRef(!!draft);
  const [index, select] = useState(0);
  const [control, chooseKey] = useState("");
  const [hosts, updateHosts] = useState<HostAction[]>([]);
  const [panel, open] = useState<{settings:number;previous:number;before:Draft|null;start:Layout}|"add"|"options"|"discard"|null>(null);
  const settingsPos=panel && typeof panel==="object"?panel.settings:-1;
  const [candidate, offer] = useState<Candidate | null>(null);
  const [review, compare] = useState<Review | null>(null);
  const [error, fail] = useState("");
  const [notice, notify] = useState<string | SaveReceipt | PlaceReceipt>("");
  const [busy, working] = useState(false);
  const [fileKind, loadKind] = useState<FileKind>("layer");
  const [attempted, setAttempted] = useState(false);
  const board = useRef<HTMLDivElement>(null);
  const file = useRef<HTMLInputElement>(null);
  const revision = useRef(0);
  const activeRequest = useRef(false);
  const dragging = useRef(-1);
  const platform = status.platform || "windows";
  const connected = !!snapshot?.connected;
  // 切换通道时同步切换草稿和编辑上下文。短暂离线继续编辑原通道，不复用其撤销栈。
  const incoming=connected?(snapshot?.channel??1):scope;
  if(incoming!==scope){
    setScope(incoming);
    setDraft(restoreDraft(incoming));
    select(0);chooseKey("");open(null);offer(null);compare(null);notify("");fail("");
  }
  const live = snapshot?.layout ?? initialLayout();
  const layout = draft?.layout ?? live;
  const layersFull = layout.layers.length >= 6;
  const pos = Math.min(index, layout.layers.length - 1);
  const layer = layout.layers[pos];
  const volume=draft?.volume??null;
  const dirty = !!draft && (!!volume || !connected || !sameLayout(draft.layout, live));
  // 选中键位、查看圆环和切换按法都没有本地输入，允许 CLI 修改并由设备快照刷新。
  const [keyEditing,setKeyEditing]=useState(false);
  useEffect(()=>{
    history.current=[];setKeyEditing(false);
  },[scope]);
  const cliBlocked=dirty||busy||agentSettingsOpen||!!(panel||candidate||review)||
    (Scene?keyEditing:!!control);
  useEffect(()=>{
    if(desktop)void invoke("cli_editor_state",{dirty:cliBlocked}).catch(e=>fail(errorText(e)));
  },[cliBlocked]);
  useEffect(()=>{
    if(!desktop||!snapshot?.connected)return;
    let closed=false;
    void listHostActions().then(items=>{if(!closed)updateHosts(items);}).catch(e=>{if(!closed)fail(errorText(e));});
    return ()=>{closed=true;};
  },[snapshot?.generation,snapshot?.connected]);
  const conflict = dirty && connected && (!draft?.base || !sameLayout(draft.base, live));
  const current = connected ? live.layers[snapshot!.layer - 1] : null;
  const available = layout.layers.filter(l => l.enabled).length;
  const canDisable = !layer.enabled || available > 1;

  // 只轮询已建立的连接。用户点「连接键盘」之前不会探测或占用其他设备。
  useEffect(() => {
    let closed = false, polling = false;
    const refresh = async () => {
      if (activeRequest.current || polling) return;
      const request = revision.current;
      polling = true;
      try {
        const s = await getLayers();
        if (!closed && revision.current === request) receive(s);
      } catch (e) {
        if (!closed && revision.current === request) {
          receive(prev => prev && { ...prev, connected: false, message: errorText(e) });
          fail(errorText(e));
        }
      } finally { polling = false; }
    };
    void refresh();
    void listHostActions().then(items => { if (!closed) updateHosts(items); })
      .catch(e => { if (!closed) fail(errorText(e)); });
    const interval = window.setInterval(refresh, 1000);
    return () => { closed = true; clearInterval(interval); };
  }, []);
  useEffect(() => {
    if (draft && connected && !dirty) setDraft(null);
  }, [draft, connected, dirty]);
  useEffect(() => {
    try {
      if (draft) localStorage.setItem(draftKey(scope), JSON.stringify({ volume:volume??undefined, layout: checkedDraft(draft.layout), base: draft.base, review:draft.review || undefined }));
      // 初次载入没能识别草稿时，保留原文件。仅清理本次已识别并已保存或放弃的草稿。
      else if (hadDraft.current) localStorage.removeItem(draftKey(scope));
      hadDraft.current = !!draft;
    } catch { fail("无法暂存草稿，请导出到文件。"); }
  }, [draft,scope]);
  useEffect(() => {
    if (!notice) return;
    const t = window.setTimeout(() => notify(""), 5000);
    return () => clearTimeout(t);
  }, [notice]);

  const wasConnected = useRef(false);
  useEffect(() => {
    if (wasConnected.current && !connected && snapshot?.message.startsWith("已让网页接手")) {
      setAttempted(false);
      notify(dirty?"网页已接手，草稿已保留":snapshot.message);
    }
    wasConnected.current = connected;
  }, [connected, snapshot, dirty]);

  function remember(before:Draft|null,editing?:number) {
    history.current.push({before,editing});
    if(history.current.length>48)history.current.shift();
  }
  function change(next: Layout, review=false, nextVolume=volume, record=true) {
    if (activeRequest.current) return;
    fail(""); notify("");
    if(Scene&&record)remember(draft);
    setDraft({ volume:nextVolume, layout: next, base: draft ? draft.base : connected || (Scene && snapshot) ? live : null, review: draft?.review || review });
  }
  function undo() {
    if (activeRequest.current || !history.current.length) return;
    const {before:prior,editing} = history.current.pop()!;
    setDraft(prior);
    fail(""); notify("");
    if(editing!==undefined)go(editing);
    else if (index >= (prior?.layout ?? live).layers.length) go(0);
  }
  function changeLayer(next: Layer) {
    change({ ...layout, layers: layout.layers.map((l,i) => i === pos ? next : l) });
  }
  function go(i: number) {
    if (typeof notice !== "string") notify("");
    select(i); chooseKey("");
  }
  function shift(from: number, to: number) {
    try { change({ ...layout, layers: reorder(layout.layers, from, to) }); go(to); }
    catch (e) { fail(errorText(e)); }
  }
  function toggleLayer() {
    try {
      const layers = changeAvailability(layout.layers, pos);
      change({ ...layout, layers }); go(pos); open(null);
    } catch (e) { fail(errorText(e)); }
  }
  function deleteLayer(i:number) {
    if(activeRequest.current)return;
    try {
      const removed=removeLayer(layout.layers,i,pos);
      // 撤销删除只回到点击删除前，保留本轮改名、调色和排序。
      if(panel && typeof panel==="object" && !sameLayout(layout,panel.start))
        remember(panel.before,panel.previous);
      remember(draft,pos);
      change({...layout,layers:removed.layers},false,volume,false);
      open(null);
      if(i===pos || removed.pos!==pos)go(removed.pos);
      notify({placement:"已删除「"+removed.name+"」",previous:pos});
    } catch (e) { fail(errorText(e)); }
  }
  async function run(request: () => Promise<LayerSnapshot>, action: "connect" | "disconnect" | "select" | "save", report=false) {
    if (activeRequest.current) return;
    activeRequest.current = true;
    revision.current++;
    working(true); fail(""); notify("");
    try {
      const result = await request();
      receive(result);
      if (result.connected || action==="disconnect") setAttempted(false);
      if (action==="disconnect") notify(dirty?"已断开连接，草稿已保留":"已断开连接，可离线编辑");
      if (action === "save") {
        if (!result.connected || !sameLayout(result.layout, layout)) throw Error("键盘回读不一致，已保留草稿。");
        history.current = []; setDraft(null);
        // 只在单独保存当前编辑层时点名，避免把整机修改归给最后选中的层。
        const others = (l: Layout) => ({ ...l, layers:l.layers.filter((_,i)=>i!==pos) });
        const now = result.layout.layers[result.layer - 1];
        notify({pos, onlyLayer:!volume && sameLayout(others(layout),others(live)),
          kept:!!current && !!now && current.agent===now.agent && current.name===now.name});
      }
      if (action === "select" && (!result.connected || result.layer !== pos + 1)) throw Error("未确认切层，请检查键盘连接。");
    } catch (e) {
      const text = errorText(e);
      fail(action === "connect" && !inputBlocked(text, status) ? connectionCopy(text) : text);
      if (report) throw e;
    }
    finally { working(false); activeRequest.current = false; }
  }
  async function writeDraft(next:Layout,device:LayerSnapshot) {
    // 设备偏好与布局分属两个协议。只修改设备偏好时不写布局，混合保存失败时保留未写入的修改。
    if(volume){
      if(!device.connected)throw Error("请连接键盘后保存设备设置。");
      await writeVolume(volume);
      history.current=[];
      setDraft(old=>old?{...old,volume:null}:null);
      if(sameLayout(next,device.layout))return device;
      try{return await saveLayers(next,device.generation,device.channel);}
      catch(error){throw Error("设备设置已保存，布局保存失败，已保留布局草稿。"+errorText(error));}
    }
    return saveLayers(next,device.generation,device.channel);
  }
  useCliDraft({
    enabled:!!Scene,layout,live,volume,pos,control,dirty,conflict,snapshot,hosts,
    busy:busy||agentSettingsOpen||!!candidate||!!review||typeof panel==="string"||!snapshot,
    review:!!draft?.review,editing:keyEditing,canUndo:!!history.current.length,
    change:(next,v)=>change(next,false,v),refresh:updateHosts,
    focus:(i,key)=>{select(i);chooseKey(key);},undo,
    discard:()=>{history.current=[];setDraft(null);go(0);fail("");notify("");},
    save:async()=>{
      if(!snapshot?.connected||activeRequest.current)throw Error("键盘忙或已断开");
      const next=checkedLayout(layout);
      await run(()=>writeDraft(next,snapshot),"save",true);
    },
  });
  function requestSave() {
    if (!snapshot?.connected || !dirty || activeRequest.current || panel || candidate || review) return;
    try {
      const next = checkedLayout(layout);
      // 交互预览的普通修改由右上角一次确认。正式客户端沿用原来的写入核对。
      if (Scene && !conflict && !draft?.review) {
        void run(() => writeDraft(next, snapshot), "save");
      } else {
        compare({ kind:"save", layout:next, compared:live, generation:snapshot.generation });
      }
    } catch (e) { fail(errorText(e)); }
  }
  function confirmReview(r: Review) {
    compare(null);
    if (r.kind === "backup") { change(r.layout,true); go(0); return; }
    if (!connected || snapshot?.generation !== r.generation || !sameLayout(r.compared, live)) {
      fail("键盘配置已变化，请重新核对差异。"); return;
    }
    void run(() => writeDraft(r.layout, snapshot), "save");
  }
  function add(next: Layer, source = platform, imported = false) {
    open(null); fail("");
    offer({ layer: next, target: targetFor(layout.layers, next), platform: source, imported });
  }
  function confirmPlace(c: Candidate) {
    try {
      const layers = placeLayer(layout.layers, c.layer, c.target);
      change({ ...layout, layers },c.imported || c.target<layout.layers.length); go(c.target); offer(null);
      if (AddLayer) notify({placement: (c.target < layout.layers.length ? "已替换" : "已添加") +
        "第 " + (c.target + 1) + " 层 · " + c.layer.name, previous: pos});
    } catch (e) { offer(null); fail(errorText(e)); }
  }
  function loadFile(kind: FileKind) {
    loadKind(kind);
    file.current?.click();
  }
  async function readFile(event: ChangeEvent<HTMLInputElement>) {
    const chosen = event.currentTarget.files?.[0];
    event.currentTarget.value = "";
    if (!chosen) return;
    open(null);
    try {
      if (chosen.size > 256 * 1024) throw Error("请选择不超过 256 KiB 的配置文件。");
      const parsed = importFile(fileKind, await chosen.text());
      if (parsed.kind === "layer") add(parsed.content, parsed.platform, true);
      else compare({ kind:"backup", layout:parsed.content, platform:parsed.platform });
    } catch (e) { fail(errorText(e)); }
  }
  async function sendFile(kind: FileKind) {
    open(null);
    try {
      const json=exportFile(kind,kind === "layer" ? layer : layout,platform);
      fail("");
      if (desktop) {
        if (await saveLayersFile(json)) notify(kind==="layer" ? "单层布局已导出。" : "当前通道的图层已备份。");
      } else download(kind,json);
    }
    catch (e) { fail(errorText(e)); }
  }
  const duplicate = candidate?.layer.agent ? layout.layers.findIndex(l => l.agent === candidate.layer.agent) : -1;
  const appLink = layer.agent && layer.agent !== "codex-desktop" ? () => onAgent(layer.agent as AgentId | CommunityId) : undefined;
  const old = candidate && layout.layers[candidate.target];
  useEffect(() => {
    if (connected) {
      setAttempted(false);
      if (inputBlocked(error, status)) fail("");
    }
  }, [connected]);
  const canActivate = connected && !dirty && layer.enabled && snapshot?.layer !== pos + 1;
  const nameInvalid = !layer.name.trim() || bytes(layer.name) > 48;
  const editing = !!control;
  const upperKeys = /^K0[1-6]$/.test(control);
  const receipt = typeof notice !== "string" && !error ? notice : undefined;
  const saved = receipt && "kept" in receipt ? receipt : undefined;
  const placed = receipt && "placement" in receipt ? receipt : undefined;
  const dismissMessage = () => { fail(""); notify(""); setAttempted(false); };
  const connectionText = attempted && !connected ? snapshot?.message : undefined;
  const feedback = placed?.placement || (typeof notice === "string" ? notice : "已保存到键盘，回读一致。");
  const permissionHelp = !connected && (error ? inputBlocked(error, status)
    : !feedback && attempted && (inputBlocked(connectionText || "", status)
      || (platform === "macos" && !status.deviceConnected && status.connectionIssue === "hid-access-blocked")));
  const showStatus = (error && !(connected && inputBlocked(error,status)) && connectionCopy(error, false)) || feedback ||
    (connectionText && connectionCopy(connectionText));
  function closeKey() {
    chooseKey("");
    board.current?.querySelector<HTMLButtonElement>(".key-hit.selected")?.focus({ preventScroll: true });
  }
  function moveLayer(to: number) {
    open(null);
    shift(pos, to);
  }
  const navigation = (active=-1, tabAction: React.ReactNode=null, barAction: React.ReactNode=null, onLayerDoubleClick?: () => void) =>
    <nav className="l-list" aria-label="键盘层">
        {layout.layers.map((item,i) => {
          const name = item.name || "未命名";
          const label = "第 " + (i + 1) + " 层 · " + name + (!item.enabled ? " · 已停用" : i === 0 ? " · 开机默认" : "");
          return <div className="l-tab" key={i} data-selected={i === pos} data-settings-open={settingsPos===i}
            draggable onDragStart={e => { dragging.current = i; e.dataTransfer.setData("text/plain",String(i)); }}
            onDragOver={e => { if (dragging.current >= 0) e.preventDefault(); }}
            onDrop={e => { e.preventDefault(); if (dragging.current >= 0 && dragging.current !== i) shift(dragging.current,i); dragging.current = -1; }}
            onDragEnd={() => { dragging.current = -1; }}>
            <button className="l-layer" aria-pressed={pos === i} title={onLayerDoubleClick ? label+" · 单击编辑，双击切层" : label} aria-label={label}
              aria-current={active === i ? "true" : undefined}
              aria-description={Scene ? [active===i && "键盘使用中", pos===i && "正在编辑"].filter(Boolean).join("，") || undefined : undefined}
              onDoubleClick={pos === i ? onLayerDoubleClick : undefined}
              onClick={() => { if (pos !== i) go(i); else if (Scene && !onLayerDoubleClick) open({settings:i,previous:pos,before:draft,start:layout}); }}>
              <span className="l-number" style={{"--layer-color":item.color} as CSSProperties}>{i+1}</span>
              <span className="l-name">{name}</span>
              {!item.enabled && <span className="l-off">停用</span>}
            </button>
            {(i === pos || (ManageLayers && onLayerDoubleClick)) &&
              <button className="l-more l-icon" title="层设置" aria-label={i===pos?"层设置":name+" 第 "+(i+1)+" 层设置"} aria-haspopup="dialog"
                onClick={() => open({settings:i,previous:pos,before:draft,start:layout})}><LayerSymbol name="more"/></button>}
            {i===pos && tabAction}
          </div>;
        })}
        {!layersFull && <button className="l-empty l-icon" aria-label="添加层" title="添加层"
          onClick={() => open("add")}><Icon name="plus"/></button>}
        {barAction}
      </nav>;
  const keyboard = <div className="l-board" ref={board}>
          <LayerKeyboard layer={layer} config={config} control={control} onControl={id => {
            if (id === control) closeKey(); else chooseKey(id);
          }} hosts={hosts}/>
        </div>;
  const message = permissionHelp ? <LayerConnectionHelp dismiss={dismissMessage}/> : showStatus && <div className={"l-message" + (error ? " l-error" : placed ? " al-receipt" : "")} role={error ? "alert" : "status"}>
      <span>{showStatus}</span>
      {placed && <button className="l-quiet" disabled={busy} onClick={()=>{undo();go(placed.previous);}}>撤销</button>}
      <button className="l-icon" aria-label="关闭提示" onClick={dismissMessage}>
        <LayerSymbol name="close"/>
      </button>
    </div>;
  return <main className={Scene ? "layers with-scene" : "layers"} onKeyDown={e => {
    if (e.key !== "Escape" || e.defaultPrevented || e.nativeEvent.isComposing ||
        e.currentTarget.querySelector("dialog[open]")) return;
    if (editing) { e.preventDefault(); closeKey(); }
  }}>
    {Scene ? <Scene key={scope} channel={snapshot?.channel} layout={layout} pos={pos} control={control} config={config} hosts={hosts} platform={platform}
      deviceBrightness={status.deviceBrightness} savedBrightness={live.brightness}
      connected={connected} current={current} dirty={dirty} conflict={conflict} busy={busy}
      livePos={current && snapshot ? snapshot.layer-1 : -1} editLayer={go} editControl={chooseKey}
      onFactoryReset={()=>{history.current=[];setDraft(null);go(0);fail("");notify("已恢复出厂设置，当前仅有 Codex 层。");}}
      saved={saved} dismissNotice={()=>notify("")} openAdd={()=>open("add")}
      setKeyEditing={setKeyEditing} board={keyboard} navigation={navigation} message={message} closeKey={closeKey} changeLayer={changeLayer}
      addHost={host => updateHosts(prev => [...prev.filter(h => h.id !== host.id),host])}
      onDisconnect={() => void run(disconnectLayers,"disconnect")}
      onConnect={() => { setAttempted(true); void run(connectLayers,"connect"); }}
      activate={canActivate ? () => void run(() => activateLayer(pos + 1, snapshot!.epoch,snapshot!.channel), "select") : undefined}
      onAgent={appLink} onBack={onBack} changeBrightness={brightness => change({ ...layout, brightness })}
      volume={volume} changePreferences={(prefs,edit)=>change({...layout,...prefs},false,edit)} configureAgent={onAgent}
      importLayout={loadFile} exportLayout={sendFile}
      save={requestSave} discard={() => open("discard")} options={() => open("options")}
      needsReview={conflict || !!draft?.review} canUndo={!!history.current.length} undo={undo}/> : <>
    <header className="l-header">
      <div className="l-brand" title="AI Micro Studio">
        <StudioMark/><h1>AI Micro <span>Studio</span></h1>
      </div>
      <div className="l-tools l-status">
        {dirty && <div className="l-tools l-draft">
          <button className="l-quiet" disabled={busy} onClick={() => open("discard")}>放弃草稿</button>
          {connected ? <button className="btn primary" disabled={busy} onClick={requestSave}>
            {conflict ? "核对差异" : "保存到键盘"}
          </button> : <span className="l-unwritten" title="连接键盘后可核对并写入">离线草稿</span>}
        </div>}
        <div className="l-connection" role="status" title={snapshot?.message && !permissionHelp ? connectionCopy(snapshot.message) : undefined}>
          {busy ? <span>正在同步…</span> : current
            ? <><span><i className="l-live"/>键盘正在使用 <b>{current.name}</b></span><button className="l-disconnect" onClick={()=>void run(disconnectLayers,"disconnect")}>断开连接</button></>
            : desktop ? <button className="l-connect" onClick={() => {
              setAttempted(true); void run(connectLayers,"connect");
            }}><LayerSymbol name="plug"/>连接键盘</button> : <span>离线预览</span>}
        </div>
        {canActivate && <button className="btn l-activate" disabled={busy}
          onClick={() => void run(() => activateLayer(pos + 1, snapshot!.epoch,snapshot!.channel),"select")}>切到此层</button>}
        <div className="l-tools l-settings">
          {Tools && <Tools layout={layout} index={pos} changeBrightness={brightness => change({ ...layout, brightness })}/>}
          <button className="l-icon" aria-label="设备与备份" title="设备与备份" disabled={busy}
            onClick={() => open("options")}><Icon name="settings"/></button>
          <button className="l-icon" aria-label="应用设置" title="应用设置" disabled={busy}
            onClick={onBack}><LayerSymbol name="gear"/></button>
        </div>
      </div>
    </header>
    {message}
    <fieldset className="l-workspace" disabled={busy}>
      <section className="l-stage" data-editing={editing} aria-label="编辑布局"
        onClick={event => { if (editing && event.target === event.currentTarget) closeKey(); }}>
        {keyboard}
        {editing && <section className="l-side" aria-label="按键设置" key={pos + control + layer.agent}>
          <div className="l-side-head">
            <h2>{controlNames[control] ?? control}</h2>
            <button className="l-icon" aria-label="关闭按键设置" title="关闭按键设置 (Esc)" onClick={closeKey}>
              <LayerSymbol name="close"/>
            </button>
          </div>
          {upperKeys && !!layer.agent && <div className="l-line l-mode">
            <span>上排六键</span>
            <div className="l-toggle" role="group" aria-label="上排六键模式">
              {[true,false].map(sessions => <button key={String(sessions)} aria-pressed={sessions === layer.sessions}
                onClick={() => { if (sessions !== layer.sessions) changeLayer({ ...layer, sessions }); }}>
                {sessions ? "会话" : "功能"}
              </button>)}
            </div>
          </div>}
          <LayerKeys layer={layer} control={control} platform={platform} hosts={hosts} config={config}
            change={changeLayer} onAgent={appLink}
            addHost={host => updateHosts(prev => prev.some(h => h.id === host.id) ? prev : [...prev, host])}/>
        </section>}
      </section>
      {navigation()}
    </fieldset>
    </>}
    {panel && typeof panel==="object" && layout.layers[settingsPos] && ManageLayers && <ManageLayers layers={layout.layers} pos={settingsPos} editing={pos} config={config} platform={platform}
      download={download} remove={deleteLayer} apply={(layers,next,settings)=>{
        const updated={...panel.start,layers};
        if(sameLayout(updated,panel.start))setDraft(panel.before);
        else change(updated,false,volume,false);
        if(pos!==next)go(next);
        if(settings!==settingsPos)open({...panel,settings});
      }} close={replace=>{
        // 本轮修改只占主界面的一次撤销，不让每个输入字符占用撤销历史。
        if(!sameLayout(layout,panel.start)){
          remember(panel.before);
          if(!replace)notify({placement:"层管理修改已加入草稿",previous:panel.previous});
        }
        open(replace?"add":null);
      }}/>}
    {settingsPos>=0 && !ManageLayers && <Modal title={"第 " + (pos + 1) + " 层设置"} className="l-dialog l-properties" onClose={() => open(null)}>
      <div className="l-line l-layer-name">
        <label className="field"><span>层名称</span>
          <input type="text" aria-label="层名称" className="l-title" value={layer.name} maxLength={48} aria-invalid={nameInvalid}
            onChange={e => changeLayer({ ...layer,name:e.target.value })}/>
        </label>
        <label className="field"><span>识别色</span>
          <input type="color" aria-label="层识别色" value={layer.color}
            onChange={e => changeLayer({ ...layer,color:e.target.value.toUpperCase() })}/>
        </label>
      </div>
      {nameInvalid && <p className="l-error" role="alert">层名称不能为空，最多 48 字节（约 16 个汉字）。</p>}
      <p className="l-note">{agentLabel(layer.agent)}{pos === 0 && " · 开机默认层"}
        {layer.agent === "codex-desktop" && " · 底圈灯光随任务状态变化"}</p>
      <div className="dialog-row"><span>启用此层</span>
        <button className="switch" role="switch" aria-label="启用此层" aria-checked={layer.enabled}
          title={canDisable ? "启用或停用" : "至少保留一层启用"} disabled={!canDisable} onClick={() => toggleLayer()}/>
      </div>
      {layout.layers.length > 1 && <div className="dialog-row">
        <span>调整顺序</span>
        <div className="l-tools">
          <button className="btn" disabled={!pos || (pos === 1 && !layer.enabled)} onClick={() => moveLayer(pos-1)}>前移</button>
          <button className="btn" disabled={pos === layout.layers.length-1 || (pos === 0 && !layout.layers[1]?.enabled)}
            onClick={() => moveLayer(pos+1)}>后移</button>
        </div>
      </div>}
      <div className="l-line l-layer-actions">
        {layersFull && <button className="l-quiet" onClick={() => open("add")}>导入或替换层</button>}
        <button className="l-quiet" onClick={() => sendFile("layer")}><LayerSymbol name="export"/>导出这一层</button>
        {canDisable && <button className="l-quiet l-danger" onClick={() => deleteLayer(pos)}><LayerSymbol name="trash"/>删除这一层</button>}
      </div>
    </Modal>}
    <input type="file" hidden ref={file} accept=".json,application/json" onChange={e => void readFile(e)}/>
    {panel === "add" && AddLayer && <AddLayer layers={layout.layers} platform={platform} config={config}
      close={()=>open(null)} importLayer={()=>loadFile("layer")}
      place={(layer,target)=>{open(null);confirmPlace({layer,target,platform,imported:false});}}/>}
    {panel === "add" && !AddLayer && <Modal title={layersFull ? "导入或替换层" : "添加层"} className="l-dialog" onClose={() => open(null)}>
      <div className="l-line"><strong>官方预设</strong><span>{system(platform)}</span></div>
      <div className="l-presets">
        {layerPresets(platform).map((item,i) => {
          const linked = item.agent && layout.layers.findIndex(l => l.agent === item.agent);
          const exists = linked !== "" && linked >= 0;
          return <button key={item.name} onClick={() => {
            if (exists) { open(null); go(linked); } else add(item);
          }}>
            <i className="l-swatch" style={{ background:item.color }}/><span>{item.name}</span>
            <small>{exists ? "编辑第 " + (linked + 1) + " 层" : i === 4 ? "从空白开始" : item.agent ? "上排会话" : "复制、粘贴与音量"}</small>
            <Icon name="arrow"/>
          </button>;
        })}
      </div>
      <button className="btn" onClick={() => loadFile("layer")}>从本地文件导入单层</button>
    </Modal>}
    {panel === "options" && <Modal title="设备与备份" className="l-dialog" onClose={() => open(null)} actions={
      <button className="btn primary" onClick={() => open(null)}>完成</button>}>
      <div className="dialog-row"><label>全局亮度 · {layout.brightness}%</label>
        <input type="range" aria-label="全局亮度" min="0" max="100" value={layout.brightness}
          onChange={e => change({ ...layout,brightness:Number(e.target.value) })}/>
      </div>
      {!Scene&&<DeviceVolumeControl transport={connected?status.transport:null} edit={volume}
        change={next=>change(layout,false,next)}/>}
      {(["follow","remind"] as const).map(field => <div key={field} className="dialog-row">
        <span>{field === "follow" ? "跟随前台应用切层" : "跨层任务完成提醒"}</span>
        <button role="switch" className="switch" aria-label={field === "follow" ? "跟随前台应用" : "跨层提醒"} aria-checked={layout[field]}
          onClick={() => change({ ...layout,[field]: !layout[field] })}/>
      </div>)}
      <p>以上修改保留在草稿中，保存到键盘后生效。</p>
      <div className="l-tools">
        <button className="btn" onClick={() => sendFile("backup")}>备份全部配置</button>
        <button className="btn" onClick={() => loadFile("backup")}>恢复全部配置</button>
      </div>
      <p className="l-tiny">备份包含布局和灯光设置，不含提示音音量、休眠时间、会话、权限及本机动作正文。</p>
    </Modal>}
    {panel === "discard" && <Modal title="放弃未保存的修改？"
      className="l-dialog" onClose={() => open(null)} actions={<>
        <button className="btn" onClick={() => open(null)}>取消</button>
        <button className="btn primary" onClick={() => {
          history.current = []; setDraft(null); go(0); fail(""); notify(""); open(null);
        }}>放弃草稿</button>
      </>}>
      <p>{connected ? "编辑区将重新显示当前键盘布局。" : "编辑区将恢复到初始布局。"} 此操作不会直接写入设备。</p>
    </Modal>}
    {candidate && <Modal title={(candidate.imported ? "导入" : layersFull ? "使用预设" : "添加") + "「" + candidate.layer.name + "」"}
      className="l-dialog" onClose={() => offer(null)} actions={<>
        <button className="btn" onClick={() => offer(null)}>取消</button>
        <button className="btn primary" disabled={candidate.target < 0} onClick={() => confirmPlace(candidate)}>
          {old ? "替换草稿中的这一层" : "添加到草稿"}</button>
      </>}>
      <p>{system(candidate.platform)} · {agentLabel(candidate.layer.agent)}{candidate.platform !== platform && " · 请核对系统快捷键"}</p>
      <label className="field"><span>目标位置</span>
        <select value={candidate.target} disabled={duplicate !== -1}
          onChange={e => offer({ ...candidate,target:Number(e.target.value) })}>
          {layersFull && <option value={-1} disabled>已满六层，请选择替换位置</option>}
          {layout.layers.map((l,i) => <option key={i} value={i}>第 {i + 1} 层 · {l.name}</option>)}
          {!layersFull && <option value={layout.layers.length}>第 {layout.layers.length + 1} 层 · 空位</option>}
        </select>
      </label>
      {old && <p className="l-warning">{duplicate !== -1 && "此 Agent 已绑定。"}将替换「{old.name}」的配置，其他层不变。
        {candidate.target === 0 && "此层将设为开机默认并启用。"}
      </p>}
      <KeyDetails layer={candidate.layer} platform={platform} hosts={hosts}/>
    </Modal>}
    {review && <Modal title={review.kind === "save" ? "保存前核对键盘变化" : "预览整机恢复内容"}
      className="l-dialog l-review" onClose={() => compare(null)} actions={<>
        <button className="btn" onClick={() => compare(null)}>取消</button>
        <button className="btn primary" onClick={() => confirmReview(review)}>
          {review.kind === "save" ? "确认写入键盘" : "替换全部草稿"}
        </button>
      </>}>
      <p>{review.kind === "save" ? "只写入下方布局和设备偏好。请检查按键、宏和本机动作引用。" :
        system(review.platform) + " · 此操作替换草稿中的全部布局和全局设置，确认保存后才写入键盘。"}</p>
      {volume?.sleepMinutes!==undefined&&volume.originalMinutes!==undefined&&review.kind==="save"&&<p>自动休眠时间 {sleepLabel(volume.originalMinutes)} → {sleepLabel(volume.sleepMinutes)}</p>}
      {volume&&volume.original!==volume.value&&review.kind==="save"&&<p>提示音音量 {volume.original}% → {volume.value}%</p>}
      {Changes ? <Changes before={review.kind === "save" ? review.compared : layout} after={review.layout}
        base={draft?.base ?? null} source={review.kind} hosts={hosts} platform={platform}/> :
        <Compare before={review.kind === "save" ? review.compared : layout} after={review.layout} hosts={hosts} platform={platform}/>}
    </Modal>}
  </main>;
}
