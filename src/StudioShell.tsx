import {useEffect,useState} from "react";
import LayersApp from "./LayersApp";
import {porcelain} from "../design/Porcelain";
import {AgentKeyboard} from "../design/StudioTools";
import {SuggestedAgent} from "../design/AddLayer";
import {PreviewTheme} from "../design/SettingsCenter";
import {useSessionFeed} from "./studioLive";
import type {LayerAgent} from "./layers";
import "../design/studio.css";

export default function StudioShell(){
  const [dark,theme]=useState(()=>localStorage.getItem("ai-micro.theme")==="dark");
  const [agent,suggest]=useState<LayerAgent>("");
  useSessionFeed();
  useEffect(()=>{
    document.body.classList.toggle("dark",dark);
    localStorage.setItem("ai-micro.theme",dark?"dark":"light");
  },[dark]);
  return <PreviewTheme.Provider value={{dark,setDark:theme}}>
    <SuggestedAgent.Provider value={{agent,suggest}}>
      <LayersApp presentation={porcelain} keyboard={AgentKeyboard}/>
    </SuggestedAgent.Provider>
  </PreviewTheme.Provider>;
}
