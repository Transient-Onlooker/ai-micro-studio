import "./auto-sleep.css";

const presets=[1,5,10,15,30,60,120,0];
export function sleepLabel(n:number){
  return n===0?"从不":n+" 分钟";
}
export function validSleep(n:unknown):n is number{
  return typeof n==="number"&&Number.isInteger(n)&&n>=0&&n<=120;
}

// 旧固件和 CLI 可能已写入列表之外的值，读取时也应原样显示。
export function AutoSleep({minutes,disabled,change,translate=(text:string)=>text}:{
  minutes?:number;translate?:(text:string)=>string;disabled:boolean;change:(n:number)=>void;
}){
  const known=validSleep(minutes);
  const choices=known&&!presets.includes(minutes)?[minutes,...presets]:presets;
  return <div className="am-sleep">
    <div>
      <label htmlFor="device-auto-sleep">{translate("自动休眠时间")}</label>
      <small id="sleep-detail">{translate(minutes===0?"关闭休眠会增加耗电":"仅在电池供电时生效")}</small>
    </div>
    <select id="device-auto-sleep" aria-describedby="sleep-detail" value={known?minutes:""}
      disabled={disabled||!known} onChange={e=>change(Number(e.target.value))}>
      {!known&&<option value="">—</option>}
      {choices.map(n=><option key={n} value={n}>{translate(n===15?"15 分钟（默认）":sleepLabel(n))}</option>)}
    </select>
  </div>;
}
