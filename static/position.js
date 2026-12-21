// One read-only watch in this browser tab. No broker calls, balance or order size.
const sign=p=>p.side==='up'?1:-1
const epsilon=1e-9
export const move=(p,spot)=>sign(p)*100*(spot/p.anchor*p.base/p.entry-1)
export const atMove=(p,pct)=>p.entry*(1+sign(p)*pct/100)

export function position({pair,side,spot,now,entry,close}){
  // When supplied, the broker's *closeable* price already reflects its spread.
  // Project only the relative change in Spot since this observation.
  return {pair,side,anchor:spot,base:close??spot,entry:entry??spot,calibrated:!!entry,
          opened:now,processed:Math.floor(now),best:0,exit:null}
}

export function stopLevel(p,cfg){
  if(cfg.mode==='trend'&&p.best+epsilon>=cfg.tp)return Math.max(-cfg.sl,p.best-cfg.trail)
  return -cfg.sl
}

// First exit is latched until the user confirms closing in their own app.
function sample(p,cfg,worst,best,last,at,stop){
  if(worst<=stop+epsilon)return {...p,exit:stop>-cfg.sl?'trail':'stop',at}
  if(cfg.mode==='quick'&&best+epsilon>=cfg.tp)return {...p,exit:'target',at}
  if(best>p.best)p={...p,best}
  if(last<=stopLevel(p,cfg)+epsilon)return {...p,exit:'trail',at}
  return p
}

export function evaluate(p,g,cfg,now){
  if(p.exit)return p
  // Replay completed seconds between polls. Exclude pre-click highs/lows and
  // check the pre-existing stop first if both levels were crossed in one second.
  for(const [t,h,l,c] of g.recent){
    if(t<=p.processed||t>=g.sample)continue
    const a=move(p,h),b=move(p,l)
    const stop=t===p.forming?p.priorStop:stopLevel(p,cfg)
    p=sample({...p,processed:t},cfg,Math.min(a,b),Math.max(a,b),move(p,c),t,stop)
    if(p.exit)return p
  }
  const current=move(p,g.current[4])
  // On finalizing this second, don't compare its earlier low/high with a stop
  // that was only raised by a later tick within the same second.
  const stop=stopLevel(p,cfg)
  if(p.forming!==g.sample)p={...p,forming:g.sample,priorStop:stop}
  p=sample(p,cfg,current,current,current,now,stop)
  if(p.exit||g.asof<=p.opened)return p
  const opposite=p.side==='up'?'down':'up'
  const reversed=g.trend===opposite&&g.momentum===opposite
  const adverse=g.model===opposite&&(g.momentum===opposite||g.candle===opposite)
  if(reversed||adverse)return {...p,exit:adverse?'model':'trend',at:now}
  return p
}

const waiting=(title,reason,glyph='Clock')=>({title,reason,glyph,tone:'wait'})
export function availability(g,t,maxDelay,offline){
  if(offline)return waiting('ข้อมูลล่าช้า','ตรวจสถานะในแอป · รอเชื่อมต่อใหม่','WifiOff')
  if(!g)return waiting('รอข้อมูล','กำลังรวมราคาจาก Binance เป็นแท่งเทียน','RefreshCw')
  if(t>=g.endAt&&t<g.endAt+maxDelay)return waiting('รอแท่งยืนยัน','กำลังตรวจแท่งที่เพิ่งปิด','RefreshCw')
  if(t<g.asof||t>=g.endAt)return waiting('งดเข้า','แท่งราคาล่าช้า · ตรวจในแอป','WifiOff')
  if(g.quoteAt==null||g.quoteAt<g.asof)return waiting('รอราคาใหม่','ยังไม่มีการซื้อขายในแท่งนี้','ScanLine')
  if(t-g.quoteAt>maxDelay||g.quoteAt>t+1)return waiting('งดเข้า','ราคาล่าช้า · ตรวจในแอป','WifiOff')
}

export function entryCue(g,t,cooldown){
  if(t<cooldown)return waiting('รอแท่งใหม่','เพิ่งเลิกติดตาม · ไม่เข้าเพิ่มในแท่งนี้')
  if(g.side==='wait'){
    const reason=g.model==='wait'?'AI ยังไม่พบเสียงข้างมาก':g.model!==g.trend?'AI กับแนวโน้ม EMA ต่างทิศ':
      g.model!==g.momentum?'RSI ยังไม่ยืนยันทิศทาง':'แท่งปิดยังไม่ยืนยันทิศทาง'
    return waiting('รอจังหวะ',reason,'ScanLine')
  }
  if(t>=g.entryUntil)return waiting('ข้ามรอบนี้','พ้นช่วงเข้าแล้ว · รอแท่งใหม่')
  const up=g.side==='up'
  return {title:up?'ซื้อ · ขึ้น':'ขาย · ลง',glyph:up?'ArrowUpRight':'ArrowDownRight',
    reason:'ช่วงเข้าเหลือ '+Math.ceil(g.entryUntil-t)+' วินาที · กดเองในแอป',tone:g.side,enter:true}
}
