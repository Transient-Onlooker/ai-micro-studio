const lowBatteryPercent=20;

export function BatteryLevel({percent}:{percent:number}){
  const low=percent<=lowBatteryPercent;
  const color=low?"var(--danger)":"var(--green)";
  // 低电时轮廓也标红，接近 0% 时仍能看清警示。
  const outline=low?color:"currentColor";
  return <>
    <svg viewBox="0 0 22 12" aria-hidden="true" className="battery-level">
      <rect x=".5" y=".5" width="18" height="11" rx="2.5" fill="none" stroke={outline} strokeWidth="1"/>
      <rect x="20" y="4" width="1.5" height="4" rx=".75" fill={outline} stroke="none"/>
      <rect x="2" y="2" width={15*percent/100} height="8" rx="1" fill={color} stroke="none"/>
    </svg>
    {percent}%
  </>;
}
