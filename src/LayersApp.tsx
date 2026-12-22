import { useEffect, useState } from "react";
import { StudioHeader, integratedTitlebar } from "../design/StudioBrand";
import {syncDevice} from "./studioLive";
import { Layers, type LayerTools, type Presentation } from "./LayersPage";
import { Editor } from "./Editor";
import { Icon, type Keyboard } from "./components";
import { IntegrationPanel } from "./IntegrationPanel";
import { ensureDeepSeekPlugin, readConfig, runtimeStatus, saveConfig } from "./bridge";
import { getLayers, type LayerSnapshot } from "./layerBridge";
import { agents, type Config, type RuntimeStatus, type AgentId, type CommunityId } from "./model";
import { bytes, type Layer } from "./layers";
import { CommunityLayers } from "../design/AddLayer";
import { communityId, useCommunity } from "./community";
import { AddAgent, CommunityAgents } from "./CommunityAgents";

type AppId = "workbuddy" | "claude-desktop" | "deepseek";
export default function LayersApp({ tools, keyboard, presentation }: { tools?: LayerTools; keyboard?: typeof Keyboard; presentation?: Presentation }) {
  const [status, setStatus] = useState<RuntimeStatus>();
  const [snapshot, setSnapshot] = useState<LayerSnapshot>();
  const [config, setConfig] = useState<Config>();
  const [settings, setSettings] = useState(false);
  const [agent, setAgent] = useState<AppId>();
  const [integrating, setIntegrating] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let closed=false, running=false;
    readConfig().then(c => {if (!closed) setConfig(c);}).catch(e=>setError(String(e)));
    async function refresh() {
      if(running) return;
      running=true;
      try {
        const [s,live]=await Promise.all([runtimeStatus(),getLayers()]);
        if (!closed) { setStatus(s); setSnapshot(live); }
      } catch(e) { if (!closed) setError(String(e)); }
      finally {running=false;}
    }
    void refresh();
    const id=setInterval(refresh,1000);
    return ()=>{closed=true;clearInterval(id);};
  }, []);
  useEffect(()=>{if(status&&snapshot&&config)syncDevice(status,snapshot,config);},[status,snapshot,config]);
  const active=snapshot?.connected?snapshot.layout.layers[snapshot.layer-1]?.agent||null:null;
  const community=useCommunity(active);
  const [panel,setPanel]=useState<string|null>(null);
  const [selectPlugin,register]=useState<(id:Layer["agent"])=>void>();
  const presets:Layer[]=community.entries.map(({manifest:{id,name},studio})=>({
    agent:communityId(id),name:bytes(name)<=48?name:id,color:studio?.color??"#22BF95",enabled:true,sessions:true,keys:{},
  }));
  const enter = (id?:AgentId|CommunityId) => {
    setPanel(id?.startsWith("community-") ? community.entries.some(e=>communityId(e.manifest.id)===id)
      ? "community:config:"+id.slice(10) : "community:add" : null);
    setError("");
    setAgent(id==="workbuddy"||id==="claude-desktop"||id==="deepseek"?id:undefined);
    setSettings(true);
  };
  const [pluginNotice,showNotice]=useState("");
  async function prepareDeepSeek() {
    if(busy)return;
    setBusy(true);setError("");showNotice("正在检查 DeepSeek 插件…");
    try { showNotice((await ensureDeepSeekPlugin()).message); }
    catch(e) {showNotice("");setError(String(e));}
    finally {setBusy(false);}
  }
  async function save(next: Config) {
    setBusy(true);setError("");
    try {
      setConfig(await saveConfig({...next,activeAgentId:null}));
      return true;
    } catch(e) {setError(String(e));return false;}
    finally {setBusy(false);}
  }
  if (!config || !status) return <>
    {integratedTitlebar && <StudioHeader/>}
    <main className="page" role="status">{error || "正在读取配置…"}</main>
  </>;
  const current=snapshot?.connected?snapshot.layout.layers[snapshot.layer-1]:undefined;
  return <>
    <div hidden={settings} style={{height:"100%"}}>
      <CommunityLayers.Provider value={{presets,entries:community.entries,register:done=>register(()=>done)}}>
      <Layers agentSettingsOpen={settings || !!selectPlugin} config={config} status={status} onBack={()=>enter()} onAgent={enter} tools={tools} presentation={presentation}/>
      </CommunityLayers.Provider>
      {selectPlugin && <AddAgent community={community} selecting onClose={()=>register(undefined)}
        onAdded={id=>{selectPlugin(communityId(id));register(undefined);}}/>}
    </div>
    {settings && <div className="app">
      <StudioHeader className="app-header">
        {!integratedTitlebar && <span className="spacer" />}
        <span style={{fontSize:13}}>{current ? snapshot?.message : "仅编辑本机设置"}</span>
        {!agent && <button className="btn" onClick={()=>setSettings(false)}><Icon name="back"/>返回键盘层</button>}
      </StudioHeader>
      {agent==="deepseek" && pluginNotice && <div role="status" className="panel-note">{pluginNotice}</div>}
      {error && <div role="alert" className="error-banner">{error}<button className="btn" onClick={()=>setError("")}>关闭</button></div>}
      <main>
        {agent ? <Editor key={agent} agent={agent} keyboard={keyboard} config={{...config,activeAgentId:current?.agent || null}}
          onSave={save} onBack={()=>{setAgent(undefined);setSettings(false);}} onIntegration={agent==="deepseek"?prepareDeepSeek:()=>setIntegrating(true)}
          platform={status.platform} busy={busy} ready={!!current && current.agent===agent && status.controlReady}
          recentSessionsOnly={presentation?.recentSessionsOnly}
          layeredSessions={snapshot?.layout.layers.find(l=>l.agent===agent)?.sessions ?? true} /> :
          <section className="page" id="home" aria-label="应用设置">
            <div className="section-label"><h1>应用设置</h1></div>
            <p className="panel-note">{presentation?.recentSessionsOnly?"会话键按最近更新自动排列。":"在这里设置本机的会话绑定、默认按键和状态接入。"}键盘层中的自定义动作优先生效。</p>
            <div className="agents">
              {agents.filter(a=>a.id==="workbuddy" || a.id==="claude-desktop" || a.id==="deepseek").map(a=>
                <div className="agent-row" key={a.id}>
                  <div className={"agent-avatar "+a.cls}>{a.short}</div>
                  <div><div className="agent-name">{a.name}</div><div className="agent-caption">{current?.agent===a.id?status.reason:"本机动作与会话"}</div></div>
                  <span/><button className="configure" onClick={()=>enter(a.id)}>配置<Icon name="arrow"/></button>
                </div>)}
              <CommunityAgents community={community} active={active} busy={busy} layered
                panel={panel} setPanel={setPanel} saveError={error}/>
            </div>
            <button className="btn" onClick={()=>setPanel("community:add")}>添加社区 Agent</button>
            <p className="panel-note">Codex 使用原生连接。可从系统托盘打开「键位速查」。退出 Studio 后，已保存的快捷键和宏继续由键盘执行。</p>
            {status.lastAction && <p className="panel-note" role="status">最近操作　{status.lastAction}</p>}
          </section>}
      </main>
      {integrating && agent && agent!=="deepseek" && <IntegrationPanel agent={agent} onClose={()=>setIntegrating(false)}/>}
    </div>}
  </>;
}
