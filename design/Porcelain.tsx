import { useEffect } from "react";
import { StudioHeader, integratedTitlebar } from "./StudioBrand";
import type { SceneProps, Presentation } from "../src/LayersPage";
import {ConnectionBanner,ConnectionDemo,useConnectionPreview} from "./ConnectionPreview";
import { StudioTools } from "./StudioTools";
import { AddLayer } from "./AddLayer";
import { ManageLayers } from "./ManageLayers";
import { SessionBindings, sessionAgent, useSessionMode } from "./SessionBindings";
import { RecentSessions } from "./RecentSessions";
import { compareBindings } from "./simulator";
import { Inspector } from "./Inspector";
import { unresolved } from "./actions";
import { ReviewChanges } from "./Review";
import { useEditorMode } from "./EditorModes";
import { useLayerBar } from "./LayerBar";
import { KeyPeek, usePeek } from "./KeyPeek";
import { useGestureChoices } from "./GestureChoices";
import { useTextPreview } from "./TextLab";
import { useMacroChoices } from "./MacroLab";
import { useAgentChoices } from "./AgentPicker";
import { useAppChoices } from "./AppPicker";
import { useDirectionChoices } from "./DirectionChoices";
import { layerSummary, useLayerStatus } from "./LayerStatus";
import "./porcelain.css";
import "./editors.css";
import { X } from "./icons";

function Scene(scene: SceneProps) {
  const link=useConnectionPreview(scene);
  const s=link.scene;
  const {control,pos,layout,dirty,busy,connected}=s;
  const indicator=useLayerStatus();
  const incomplete=unresolved(layout,s.hosts);
  const status=layerSummary(s,indicator);
  const {mode,selector}=useEditorMode();
  const compare=new URLSearchParams(window.parent.location.search).has("compare");
  const bar=useLayerBar(compare);
  const peek=usePeek();
  const gestures=useGestureChoices();
  const directions=useDirectionChoices(s);
  const apps=useAppChoices(s);
  const agentUI=useAgentChoices(s);
  const macros=useMacroChoices(s);
  const startText=useTextPreview(s);
  const sessions=useSessionMode(s);
  const bindingAgent=sessionAgent(s);
  const side=bindingAgent?["B","C"].includes(sessions.mode):["side","orbit","combo"].includes(mode);
  useEffect(()=>{
    const undo=(e:KeyboardEvent)=>{
      if(!(bindingAgent && compareBindings) && !e.defaultPrevented && (e.ctrlKey || e.metaKey) && !e.shiftKey && e.key.toLowerCase()==="z" &&
        !document.querySelector("dialog[open], [hidden] .with-scene") && !(e.target as Element)?.closest("input,textarea,select,[contenteditable]")) {
        e.preventDefault();s.undo();
      }
    };
    document.addEventListener("keydown",undo);
    return ()=>document.removeEventListener("keydown",undo);
  },[s.undo,bindingAgent]);
  const activeLayer=(!link.mode||(connected&&link.mode!=="B"))&&status.header;
  return <>
    <StudioHeader connection={link.mode} center={activeLayer}>
      {compare&&selector}
      <ConnectionDemo m={link}/>
      <div className="l-tools l-status">
        {dirty && <div className="l-tools l-draft ps-draft">
          {(incomplete || s.conflict) && <small role="status" className="ed-invalid">
            {incomplete || "键盘布局已变化"}
          </small>}
          <button className={connected?"l-icon ps-discard":"cp-discard"} aria-label="放弃草稿" title="放弃草稿" disabled={busy} onClick={s.discard}>{connected?<X/>:"放弃草稿"}</button>
          {connected && <button className="btn primary ps-save" disabled={busy || !!incomplete}
            title={incomplete || undefined} onClick={s.save}>{s.needsReview?"核对差异":"保存到键盘"}</button>}
        </div>}
        {!integratedTitlebar&&activeLayer}
        <StudioTools link={link} s={s} bar={bar} peek={peek} indicator={indicator} liveHere={status.actual===pos}/>
      </div>
    </StudioHeader>
    <ConnectionBanner m={link}/>
    {indicator.banner || peek.banner}
    {status.message}
    <fieldset className="l-workspace" data-bar={bar.style} data-indicator={indicator.style} disabled={busy}>
      <section className="l-stage" data-style={mode} data-editing={!!control && side} aria-label="编辑布局"
        onClick={e=>{if(control && e.target===e.currentTarget)s.closeKey();}}>
        {s.board}
        {!control && !busy && <KeyPeek key={pos} s={s} mode={peek.mode}/>}
        {bindingAgent ? (compareBindings
          ? <SessionBindings key={bindingAgent} s={s} agent={bindingAgent} variant={sessions}/>
          : <RecentSessions s={s} agent={bindingAgent}/>)
          : control && <Inspector agentUI={agentUI} startText={startText} macros={macros} apps={apps} s={s} mode={mode} gesturesUI={gestures} directions={directions} key={pos+control+layout.layers[pos].agent}/>}
      </section>
      {status.navigation}
    </fieldset>
  </>;
}
const viewParams=new URLSearchParams(window.parent.location.search);
// 旧版切层对比仍保留原有的即时设置流程。
const previousSettings=!viewParams.has("manage") && (viewParams.has("compare") || viewParams.has("indicator"));
export const porcelain: Presentation={ Scene, Changes:ReviewChanges, AddLayer, recentSessionsOnly:!compareBindings, ManageLayers:previousSettings?undefined:ManageLayers };
