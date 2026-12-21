// 桌面版只在启动和连接稳定后检查，串行等待本轮结束再计时。
export type UpdateTarget="app"|"firmware";
export function watchRelease(read:()=>Promise<string|null>,publish:(version:string|null)=>void,delay:number){
  let active=true;
  let timer=setTimeout(check,delay);
  async function check(){
    let next=6*60*60*1000;
    try{
      const version=await read();
      if(active)publish(version);
    }catch{
      // 官网暂不可用时保留已有提示，手动检查仍可显示具体错误。
      next=15*60*1000;
    }
    if(active)timer=setTimeout(check,next);
  }
  return ()=>{active=false;clearTimeout(timer);};
}
