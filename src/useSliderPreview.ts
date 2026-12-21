import {useEffect,useRef} from "react";

// 首次立即发送。拖动期间最多一个请求在途，后续只保留最后一个值。
export function useSliderPreview(enabled:boolean,interval:number,send:(value:number)=>Promise<void>,report:(message:string)=>void){
  const next=useRef<number|null>(null),timer=useRef<ReturnType<typeof setTimeout>|undefined>(undefined);
  const active=useRef(false),due=useRef(0),generation=useRef(0);
  const callbacks=useRef({send,report});
  callbacks.current={send,report};
  function cancel(){
    generation.current++;
    next.current=null;
    clearTimeout(timer.current);
    timer.current=undefined;
    due.current=0;
  }
  useEffect(()=>cancel,[enabled]);
  function pump(){
    timer.current=undefined;
    if(active.current||next.current===null)return;
    const delay=due.current-Date.now();
    if(delay>0){timer.current=setTimeout(pump,delay);return;}
    const value=next.current,id=generation.current;
    next.current=null;
    active.current=true;
    due.current=Date.now()+interval;
    void callbacks.current.send(value).then(()=>{
      if(generation.current===id)callbacks.current.report("");
    },e=>{
      if(generation.current===id)callbacks.current.report(e instanceof Error?e.message:String(e));
    }).finally(()=>{active.current=false;pump();});
  }
  return (value:number|null)=>{
    if(!enabled||value===null){cancel();return;}
    next.current=value;
    if(timer.current===undefined)pump();
  };
}
