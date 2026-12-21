import {icon,fmt,signed,digits,time,label} from './visual.js'

const price=(p,pair)=>fmt(p,digits(pair))
const escape=s=>String(s).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;')
const test=(ok,name,value)=>`<div class="rule ${ok?'passed':''}">${icon(ok?'CircleCheck':'CircleDot')}<span>${name}</span><b>${value}</b></div>`
function duration(seconds){
  const h=Math.floor(seconds/3600),m=Math.floor(seconds%3600/60),s=seconds%60
  return [h||null,m,s].filter(x=>x!==null).map(x=>String(x).padStart(2,'0')).join(':')
}

// The watched market can differ from the graph selected in the browser.
export function describe(server,pair,frame,now,offline){
  const a=server.account, b=a.bot, p=a.pos, data=a.activity
  const symbol=data.pair||pair, interval=data.frame||frame, q=server.quotes[symbol]
  const bound=!!(b||p)
  let mode=data.phase
  if(offline)mode='offline'
  else if(bound&&(!q||now-q.time>server.maxAge))mode='stale'
  else if(data.nextAt&&now>=data.nextAt&&mode!=='stale')mode='checking'
  let forecast=bound?data.signal:server.signal
  if(['offline','stale','checking'].includes(mode))forecast=null
  const tests=forecast?.checks
  const pass=tests?Object.values(tests).filter(Boolean).length:0
  const end=mode==='holding'?p.expires:['waiting','cooldown'].includes(mode)?data.nextAt:null
  const start=p?.opened??(end?end-data.period:0)
  const left=end?Math.max(0,Math.ceil(end-now)):0
  const progress=end?Math.max(0,Math.min(1,(now-start)/(end-start))):0
  const view={symbol,interval,mode,progress,bound,forecast,checkedAt:data.checkedAt,
    pass,quoteTime:q?.time,counter:end?duration(left):'',end,icon:'Activity',
    badge:b?'ทำงานอยู่':'ปิดอยู่',style:b?'live':'',title:'บอทปิดอยู่',reason:'ยังไม่ส่งคำสั่งซื้ออัตโนมัติ'}
  switch(mode){
    case 'offline':
      return {...view,icon:'WifiOff',badge:'ออฟไลน์',style:'neutral',title:'ติดต่อเซิร์ฟเวอร์ไม่ได้',reason:'ยังยืนยันสถานะล่าสุดไม่ได้'}
    case 'stale':
      return {...view,icon:'WifiOff',badge:'รอราคา',style:'neutral',title:'หยุดส่งคำสั่งชั่วคราว',reason:'ราคาล่าช้า กำลังรอข้อมูลใหม่'}
    case 'paused':
      return {...view,icon:'ShieldAlert',badge:'พักอยู่',style:'neutral',title:'บอทหยุดซื้ออัตโนมัติ',reason:data.reason}
    case 'cooldown':
      return {...view,icon:'Timer',title:'รอแท่งถัดไป',reason:'เพิ่งปิดสถานะ จึงไม่ซื้อซ้ำในแท่งนี้'}
    case 'checking':
      return {...view,icon:'RefreshCw',title:'รอข้อมูลแท่งปิด',reason:'จะตรวจเงื่อนไขเมื่อได้รับราคาใหม่'}
    case 'holding':
      return {...view,icon:'ShieldCheck',title:b?'กำลังดูแลสถานะ':p.source==='manual'?'ดูแลสถานะที่ซื้อเอง':'ดูแลสถานะเดิม',reason:
        (p.source==='manual'?'ซื้อเอง · เฝ้า TP / SL':'เฝ้า TP / SL')+' · สุทธิ '+signed(a.unrealized,3)+' USDT'}
    case 'waiting': {
      const reason=!tests?'ยังไม่พบสัญญาณซื้อ':!tests.score?'คะแนน '+forecast.score+' ต่ำกว่า '+server.buy:
        !tests.trend?'EMA 9 ยังไม่สูงกว่า EMA 21':'RSI อยู่นอกช่วง 50–75'
      return {...view,icon:'ScanLine',title:'รอสัญญาณซื้อ',reason:reason+' · ผ่าน '+pass+'/3 ข้อ'}
    }
    default:
      return {...view,icon:'SlidersHorizontal',title:'เงื่อนไขการซื้อ',counter:tests?pass+'/3 ข้อ':'',
        reason:tests?'เปิดบอทเพื่อเริ่มตรวจสัญญาณอัตโนมัติ':'กำลังรอข้อมูลแท่งปิดล่าสุด'}
  }
}

export function monitorDetail(view,server){
  const a=server.account, p=a.pos, s=view.forecast, checks=s?.checks, pair=view.symbol
  const row=(k,v,cls='')=>`<div class="row"><span>${k}</span><strong class="${cls}">${v}</strong></div>`
  const end=view.end?row(p?'ครบเวลาถือใน':'ตรวจแท่งถัดไปใน','<span id="detailCountdown"></span>','cyan'):''
  let body=`<div class="watchOverview"><div class="watchSummary">${icon(view.icon)}<div><h3>${view.title}</h3><p>${escape(view.reason)}</p></div></div>`
  body+=row('คู่เทรด',pair+'/USDT · '+label(view.interval))
  if(view.quoteTime)body+=row('ข้อมูลราคาล่าสุด',time(view.quoteTime,'seconds')+' น.')
  if(view.checkedAt&&view.mode==='waiting')body+=row('ตรวจเงื่อนไขล่าสุด',time(view.checkedAt,'seconds')+' น.')
  body+=end+'</div><div class="watchRules">'
  if(p){
    body+=row('ราคาเข้า',price(p.entry,pair))+row('ทำกำไร / ตัดขาดทุน',price(p.tp,pair)+' / '+price(p.sl,pair))
    if(view.mode==='holding'){
      body+=row('ราคาเสนอซื้อ',price(a.activity.bid,pair))
      if(p.source==='bot')body+=row('คะแนนขาย ≤ '+server.sell,s?s.score+' / 100':'รอข้อมูล')
      body+='<p>'+(p.source==='bot'?'ปิดสถานะเมื่อถึง TP / SL มีสัญญาณขาย ครบเวลาถือ หรือถึงเพดานขาดทุนต่อวัน':'สถานะที่ซื้อเองจะปิดเมื่อถึง TP / SL ถึงเพดานขาดทุนต่อวัน หรือเมื่อคุณปิดเอง')+'</p>'
    }
  }else if(checks){
    body+=`<h3>${a.bot?'ผลตรวจแท่งปิด':'ตัวอย่างจากแท่งปิด'} · ${view.pass}/3 ข้อ</h3>`
    body+=test(checks.score,'คะแนน ≥ '+server.buy,s.score+' / 100')
    body+=test(checks.trend,'EMA 9 > EMA 21',price(s.fast,pair)+' / '+price(s.slow,pair))
    body+=test(checks.rsi,'RSI 50–75',fmt(s.rsi))
    body+='<p>บอทจะซื้อเมื่อเปิดใช้งานและผ่านครบ 3 ข้อ โดยต้องมีเงินเพียงพอและไม่เกินขีดจำกัดความเสี่ยง</p>'
  }
  body+=row('เงินต่อออเดอร์',fmt(a.config.amount)+' USDT')+row('ขาดทุนสูงสุดต่อวัน',fmt(a.config.limit)+' USDT')
  body+='</div>'
  if(a.logs.length)body+=`<div class="latestEvent"><small>บันทึกล่าสุด · ${time(a.logs[0].time,'full')}</small><p>${escape(a.logs[0].text)}</p></div>`
  return body
}
