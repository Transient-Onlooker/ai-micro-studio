import {useEffect, useLayoutEffect, useRef, useState, type RefObject, type PointerEvent} from "react";
import { MagnifyingGlass } from "./icons";

const modes = [
  ["side","右侧面板","M15 4v16 M18 8h1 M18 11h1"],
  ["window","浮动窗口","M6 8h12v9H6z M6 11h12"],
  ["near","键旁菜单","M5 8h4v4H5z M12 9h7 M12 12h7 M12 15h5"],
  ["search","动作搜索",""],
  ["orbit","环形指令盘","M12 3a9 9 0 1 0 .01 0 M12 9a3 3 0 1 0 .01 0 M12 3v4 M12 17v4 M3 12h4 M17 12h4"],
  ["combo","组合编辑","M14 4v16 M5 12a3 3 0 1 0 6 0a3 3 0 1 0 -6 0 M17 9h2 M17 12h2 M17 15h2"],
] as const;
export type Mode = typeof modes[number][0];

export function useEditorMode(){
  const [mode,select]=useState<Mode>(()=>{
    const params=new URLSearchParams(window.parent.location.search);
    return modes.find(([id])=>id===params.get("editor"))?.[0] ?? "combo";
  });
  useEffect(()=>{
    const switchMode=(e:KeyboardEvent)=>{
      if(!e.altKey || e.ctrlKey || e.metaKey || e.isComposing || e.defaultPrevented ||
        document.querySelector("dialog[open], [hidden] .with-scene")) return;
      const next=modes[Number(e.key)-1];
      if(next){e.preventDefault();select(next[0]);}
    };
    document.addEventListener("keydown",switchMode);
    return ()=>document.removeEventListener("keydown",switchMode);
  },[]);
  return {mode,selector:<div className="ed-modes" role="group" aria-label="比较按键编辑方式">
    {modes.map(([id,label,path],i)=><button key={id} type="button" aria-label={label} aria-pressed={mode===id}
      title={label+" (Alt+"+(i+1)+")"} onClick={()=>select(id)}>
      {path?<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinejoin="round" strokeLinecap="round">
        {id!=="orbit" && <rect x="2" y="4" width="20" height="16" rx="3"/>}<path d={path}/></svg>:<MagnifyingGlass/>}
      <span>{label}</span>
    </button>)}
  </div>};
}

// 相对键盘画布定位。紧凑窗口优先让菜单避开目标键。
export function usePlacement(ref:RefObject<HTMLElement|null>, mode:Mode){
  const drag=useRef<{x:number;y:number}|null>(null);
  useLayoutEffect(()=>{
    const pane=ref.current!;
    const stage=pane.parentElement!;
    const key=stage.querySelector<HTMLElement>(".key-hit.selected");
    const board=stage.querySelector<HTMLElement>(".l-board");
    const place=()=>{
      if(mode!=="near" || !key || matchMedia("(max-width:760px)").matches) return;
      const rect=stage.getBoundingClientRect(), k=key.getBoundingClientRect();
      const fitsLeft=k.left>=pane.offsetWidth+22;
      const fitsRight=innerWidth-k.right>=pane.offsetWidth+22;
      const right=fitsLeft===fitsRight ? k.left+k.width/2>=rect.left+rect.width/2 : fitsRight;
      const x=right?k.right-rect.left+14:k.left-rect.left-pane.offsetWidth-14;
      const center=k.top-rect.top+k.height/2;
      const top=Math.max(1,Math.min(center-pane.offsetHeight/2,rect.height-pane.offsetHeight-1));
      pane.style.left=Math.max(-rect.left+8,Math.min(innerWidth-rect.left-pane.offsetWidth-8,x))+"px";
      pane.style.top=top+"px";
      pane.dataset.edge=right?"left":"right";
      pane.style.setProperty("--arrow",Math.max(20,Math.min(pane.offsetHeight-20,center-top))+"px");
    };
    const reset=()=>{
      pane.style.removeProperty("left");pane.style.removeProperty("top");drag.current=null;
      place();
    };
    reset();
    const observer=new ResizeObserver(place);
    observer.observe(pane);observer.observe(stage);
    board?.addEventListener("transitionend",place);
    window.addEventListener("resize",reset);
    return ()=>{observer.disconnect();board?.removeEventListener("transitionend",place);window.removeEventListener("resize",reset);};
  },[ref,mode]);
  return {
    onPointerDown(e:PointerEvent<HTMLElement>){
      if(mode!=="window" || e.button!==0 || (e.target as Element).closest("button") || innerWidth<=760)return;
      const rect=ref.current!.getBoundingClientRect();
      drag.current={x:e.clientX-rect.left,y:e.clientY-rect.top};
      e.currentTarget.setPointerCapture(e.pointerId);
    },
    onPointerMove(e:PointerEvent<HTMLElement>){
      if(!drag.current || !e.currentTarget.hasPointerCapture(e.pointerId))return;
      const pane=ref.current!, rect=pane.parentElement!.getBoundingClientRect();
      pane.style.left=Math.max(-rect.left+8,Math.min(innerWidth-rect.left-pane.offsetWidth-8,e.clientX-rect.left-drag.current.x))+"px";
      pane.style.top=Math.max(0,Math.min(rect.height-pane.offsetHeight,e.clientY-rect.top-drag.current.y))+"px";
    },
    onLostPointerCapture(){drag.current=null;}
  };
}
