import {$,digits,fmt,icon,signed,time,tokens} from './visual.js'
import {position,move,exitPrice,atMove,stopLevel,evaluate,availability,entryCue} from './position.js'

const periods={'10s':10,'15s':15,'30s':30,'1m':60}
export const guideFrames=Object.keys(periods)
const key='pulse.guide.v1',watchKey='pulse.watch.v1'
const clock=t=>time(t,'seconds')
const duration=n=>'0'+Math.floor(n/60)+':'+String(n%60).padStart(2,'0')
const validLevel=n=>Number.isFinite(n)&&n>=.01&&n<=10
const sources=['perp','crypto','binance']
const defaults={source:'perp',frame:'10s',phase:0,mode:'trend',tp:.1,sl:.05,trail:.05}
const exitReasons={stop:'แตะจุดตัดขาดทุน',target:'แตะราคาเป้าหมาย',trail:'ราคาย้อนถึงจุดหยุดตามราคา',
  model:'AI และแรงราคากลับทิศ',trend:'EMA และ RSI กลับทิศ'}

function preferences(data){
  const {source,frame,phase,mode,tp,sl,trail}=data||{}
  if(!sources.includes(source))return
  if(guideFrames.includes(frame)&&Number.isInteger(phase)&&phase>=0&&phase<periods[frame]&&
     ['trend','quick'].includes(mode)&&[tp,sl,trail].every(validLevel))return {source,frame,phase,mode,tp,sl,trail}
}
function restore(){
  try{
    const {p,prefs}=JSON.parse(sessionStorage.getItem(watchKey)||'{}')
    // Keep the price basis of a watch already open in a pre-IQ tab.
    if(p&&prefs&&!p.source&&!prefs.source)p.source=prefs.source='binance'
    if(p&&p.source===prefs?.source&&Object.hasOwn(tokens,p.pair)&&['up','down'].includes(p.side)&&preferences(prefs)&&
       [p.anchor,p.entry,p.base,p.opened,p.processed].every(x=>Number.isFinite(x)&&x>0)&&
       Number.isFinite(p.best)&&(!p.exit||Object.hasOwn(exitReasons,p.exit)))return {p,prefs:preferences(prefs)}
  }catch{}
  try{
    const saved=JSON.parse(localStorage.getItem(key))
    if(saved&&!saved.source)Object.assign(saved,{source:'perp',phase:0})
    return {prefs:preferences(saved)||defaults}
  }catch{return {prefs:defaults}}
}

export function createGuide({show,toast,refresh,now,text,html}){
  const state=restore(),prefs=state.prefs
  let p=state.p,server,pair,offline,alerted,cooldown=0,audio,sound=false
  const direct=()=>prefs.source!=='binance'
  const instrument=()=>pair+(direct()?'/USD · IQ '+(prefs.source==='perp'?'PerpFuture':'Crypto'):'/USDT · Binance')
  const blocked=()=>availability(server?.guide,now(),server?.maxDelay,offline||server?.unavailable)
  const price=v=>fmt(v,digits(pair)+(direct()?1:0))
  const locked=()=>{
    if(!p)return false
    toast('กำลังติดตาม '+p.pair+' · เลิกติดตามก่อนเปลี่ยนกราฟหรือการตั้งค่า')
    return true
  }
  function remember(next){
    p=next
    try{
      if(p)sessionStorage.setItem(watchKey,JSON.stringify({p,prefs}))
      else sessionStorage.removeItem(watchKey)
    }catch{}
  }
  function chartLevels(){
    if(!p)return []
    // Only the Binance proxy needs to translate the entered price onto the chart.
    const spotAt=pct=>atMove(p,pct)*p.anchor/p.base
    return [
      {price:p.anchor,label:'Start',ink:'#88baff'},
      {price:spotAt(prefs.tp),label:prefs.mode==='quick'?'TP':'Trail',ink:'#28d7a0'},
      {price:spotAt(stopLevel(p,prefs)),label:'SL',ink:'#ff788c'}
    ]
  }
  function update(next){
    if(locked())return
    Object.assign(prefs,next)
    try{localStorage.setItem(key,JSON.stringify(prefs))}catch{}
    $('modal').close()
    refresh()
  }
  function chime(notes){
    if(!sound||audio.state!=='running'||document.hidden)return
    notes.forEach((frequency,i)=>{
      const t=audio.currentTime+i*.13
      const tone=audio.createOscillator(),gain=audio.createGain()
      tone.frequency.value=frequency
      gain.gain.setValueAtTime(0,t)
      gain.gain.linearRampToValueAtTime(.12,t+.01)
      gain.gain.exponentialRampToValueAtTime(.001,t+.12)
      tone.connect(gain).connect(audio.destination)
      tone.start(t);tone.stop(t+.13)
    })
  }
  async function toggleSound(){
    try{
      if(!sound){
        audio??=new (window.AudioContext||window.webkitAudioContext)()
        await audio.resume()
      }
      sound=!sound
      $('guideSound').setAttribute('aria-pressed',String(sound))
      textSound()
      if(sound)chime([540,710])
    }catch{toast('เบราว์เซอร์นี้เปิดเสียงไม่ได้')}
  }
  function textSound(){
    const label=sound?'ปิดเสียง':'เปิดเสียง'
    $('guideSound').querySelector('span').textContent=label
    $('guideSound').setAttribute('aria-label',label)
    $('guideSound').title=label
  }
  function align(){
    if(locked())return
    const {frame,phase}=prefs,step=periods[frame]
    show('เทียบเวลาแท่งกับ IQ Option',`
      <div class="notice">${icon('Timer')} แท่ง ${step} วินาที · ${direct()?'เวลาตอบกลับของ IQ':'เวลาเซิร์ฟเวอร์เว็บ'}</div>
      <p>เลือกขนาดแท่งในแอปให้ตรงกับกราฟนี้ แล้วแตะปุ่มด้านล่างทันทีที่เห็นแท่งใหม่ใน IQ Option</p>
      <button class="primary" id="syncNow">${icon('MousePointer2')} แท่งใหม่เริ่มตอนนี้</button>
      <p>${direct()?'เว็บจัดแท่งจากราคากลางตามวินาทีที่ IQ ส่งข้อมูลกลับมา เวลานี้อาจคลาดเคลื่อนจากแท่งในแอป':'เว็บยังใช้ราคาจาก Binance'} การเทียบเวลาจะเลื่อนจุดเริ่มแท่งตามวินาทีที่แตะ</p>
      <div class="row"><span>เวลาเริ่มแท่งที่ปรับไว้</span><strong>+${phase} วินาที</strong></div>
      <button class="subtle" id="resetSync">${icon('RotateCcw')} คืนเวลาเริ่มแท่งมาตรฐาน</button>`)
    $('syncNow').onclick=()=>{
      if(offline||!server||direct()&&!server.guide)return
      update({phase:Math.round(now())%step})
      toast('เทียบเวลาแท่ง '+frame+' แล้ว · โปรดตรวจให้ตรงกับแอป')
    }
    $('resetSync').onclick=()=>update({phase:0})
  }
  function levels(){
    const trend=prefs.mode==='trend'
    const field=(name,title)=>`<label>${title}<div class="input"><input type="number" name="${name}" step=".01" min=".01" max="10" required value="${prefs[name]}" ${p?'disabled':''}><small>%</small></div></label>`
    show('จุดออก · '+(trend?'ตามเทรนด์':'เก็บสั้น'),`<form id="guideConfig">
      <div class="fields">${field('tp',trend?'เริ่มเลื่อนจุดหยุดเมื่อบวก':'ระยะถึงเป้า')}${field('sl','จุดตัดขาดทุน')}</div>
      ${trend?field('trail','ระยะยอมให้ย้อนจากจุดดีที่สุด'):''}
      <p>${trend?'เมื่อราคาขยับถูกทางถึงเกณฑ์ จุดหยุดจะเลื่อนตามจุดดีที่สุดที่เว็บเห็น และเตือนให้พิจารณาปิดเมื่อราคาย้อนถึงเส้นนี้':'เตือนให้พิจารณาปิดเมื่อราคาถึงเป้าหรือจุดตัดขาดทุน'} ทั้งสองโหมดจะเตือนด้วยเมื่อ AI และแรงราคา หรือ EMA และ RSI กลับทิศ</p>
      <p>ระยะทั้งหมดคิดเป็นเปอร์เซ็นต์ของราคาเข้า ไม่ใช่ผลตอบแทนของเงินลงทุน ตรวจสเปรด ค่าธรรมเนียม และเลเวอเรจในแอปเสมอ</p>
      ${p?'<p>เลิกติดตามก่อนแก้ไขจุดออก</p>':'<button type="submit" class="primary">บันทึกจุดออก</button>'}</form>`)
    $('guideConfig').onsubmit=event=>{
      event.preventDefault()
      const data=new FormData(event.target)
      const tp=Number(data.get('tp')),sl=Number(data.get('sl')),trail=trend?Number(data.get('trail')):prefs.trail
      if([tp,sl,trail].every(validLevel))update({tp,sl,trail})
    }
  }
  function begin(side,entry,close){
    if(blocked()||p){
      $('modal').close()
      return toast('ยังเริ่มติดตามไม่ได้ · ตรวจราคาใหม่อีกครั้ง')
    }
    const {bid,ask,current}=server.guide
    remember(position({pair,side,spot:current[4],now:now(),entry,close,source:prefs.source,bid,ask}))
    $('modal').close()
    draw(server,pair,offline)
  }
  function calibrate(){
    if(p||blocked())return
    const field=(name,title)=>`<label>${title}<div class="input"><input type="number" name="${name}" min="0.00000001" max="100000000" step="any" inputmode="decimal" placeholder="ไม่บังคับ"></div></label>`
    show('ติดตามสถานะที่เปิดในแอป',`<form id="guideConfig">
      <div class="notice">${icon('Crosshair')} ${instrument()} · ติดตามเท่านั้น</div>
      <label>ฝั่งที่กดไปแล้ว<select name="side"><option value="up">ซื้อ · ขึ้น</option><option value="down" ${server.guide.side==='down'?'selected':''}>ขาย · ลง</option></select></label>
      ${direct()?`
      <p>ใส่ราคาเปิดจริงจากแอปเพื่อให้ตรงกับจุดเข้า ถ้าเว้นว่าง เว็บจะใช้ราคาสาธารณะตอนเริ่มติดตาม</p>
      ${field('entry','ราคาเปิดจริงใน IQ Option')}
      <p>ฝั่งซื้อเปิดที่ Ask และติดตามราคาปิดที่ Bid ส่วนฝั่งขายเปิดที่ Bid และติดตามราคาปิดที่ Ask ตรวจสอบราคาจริงในแอปก่อนปิด</p>`:`
      <p>เว้นราคาทั้งคู่เพื่อเริ่มจากราคา Binance ตอนกดติดตาม หรือระบุราคาทั้งสองช่องเพื่อประมาณการเคลื่อนไหวจากจุดเข้าจริง</p>
      <div class="fields">${field('entry','ราคาเปิดจริงใน IQ')}${field('close','ราคาที่ปิดได้ตอนนี้')}</div>
      <p>ฝั่งซื้อใช้ราคาขายตอนนี้ ฝั่งขายใช้ราคาซื้อตอนนี้ หลังจากนี้เว็บประมาณราคาปิดจากสัดส่วนที่ Binance ขยับ จึงอาจต่างจาก IQ Option</p>`}
      <button type="submit" class="primary">เริ่มติดตามจุดปิด</button></form>`)
    const form=$('guideConfig')
    if(!direct())form.oninput=()=>{
      const {entry,close}=form.elements
      close.required=!!entry.value
      entry.required=!!close.value
    }
    form.onsubmit=e=>{
      e.preventDefault()
      const {side,entry,close}=form.elements
      if(close&&!!entry.value!==!!close.value)return
      begin(side.value,entry.valueAsNumber||null,close?.valueAsNumber||null)
    }
  }
  function track(){
    if(p){
      show('เลิกติดตามฝั่ง'+(p.side==='up'?'ซื้อ':'ขาย'),`
        <div class="notice">${icon('Bot')} ${instrument()} · เริ่ม ${clock(p.opened)} น.</div>
        <p>เว็บจะหยุดเตือนจุดออกเท่านั้น หากต้องการปิดสถานะจริง ให้กด “ปิด” ในแอป IQ Option ด้วยตนเอง</p>
        <div class="actions"><button class="subtle" data-click="dismiss">ติดตามต่อ</button>
        <button id="endWatch" class="primary">เลิกติดตาม</button></div>`)
      $('endWatch').onclick=()=>{
        cooldown=Math.max(server?.guide?.endAt||0,now())
        remember(null)
        $('modal').close()
        draw(server,pair,offline)
      }
      return
    }
    if(blocked())return
    const g=server.guide
    if(entryCue(g,now(),cooldown,prefs.sl).enter&&$('track').dataset.side===g.side)begin(g.side)
    else calibrate()
  }
  function guideHelp(){
    const g=server?.guide
    const stats=g&&g.ready!==false&&!blocked()?`<div class="notice">${icon('Sparkles')} AI · ${clock(g.asof)} น. · ${g.horizon} แท่ง</div>
      <p>จาก ${g.count} รูปแบบที่คล้ายกัน ขึ้น ${g.up} ครั้ง ลง ${g.down} ครั้ง ทรงตัว ${g.count-g.up-g.down} ครั้ง</p>
      <p>EMA 9 / 21 ที่แท่งปิด ${price(g.fast)} / ${price(g.slow)} · RSI ${fmt(g.rsi)}</p>`:''
    show('AI วิเคราะห์จังหวะอย่างไร',`
      <div class="pane">
        ${stats}
        ${direct()?`<h3>ราคาสาธารณะจาก IQ Option</h3>
        <p>เลือกชื่อสัญญาให้ตรงกับแอป กราฟใช้ค่าเฉลี่ย Bid และ Ask ที่อ่านประมาณวินาทีละครั้ง จัดแท่งจากเวลาตอบกลับโดยประมาณ จึงอาจพลาดราคาที่เปลี่ยนระหว่างครั้งหรือเห็นแท่งต่างจากแอป ใช้ปุ่มเทียบเวลาเมื่อจำเป็น</p>
        <p>เมื่อมีตัวอย่างย้อนหลังจาก IQ จะเริ่มวิเคราะห์หลังเก็บครบ 21 แท่งเต็ม หากไม่มี จะใช้ 55 แท่งที่เก็บเอง ระหว่างรอสามารถใส่ราคาเปิดเพื่อติดตามจุดออกตามราคาได้</p>`:''}
        <h3>เข้าซื้อหรือขาย</h3>
        <p>k-NN เปรียบเทียบ${direct()?'รูปแบบราคาที่ปิดแล้วกับ'+(g?.archived?'ตัวอย่างย้อนหลังจาก IQ ที่หน่วงเวลา':'แท่ง IQ ที่เก็บเอง'):'รูปแบบราคาและปริมาณจากแท่งที่ปิดแล้ว 120 แท่ง'} ดูผลอีก 5 แท่งสำหรับตามเทรนด์ หรือ 1 แท่งสำหรับเก็บสั้น ต้องมีอย่างน้อย 8 จาก 15 ตัวอย่างไปทางเดียวกัน จำนวนนี้ไม่ใช่อัตราชนะ</p>
        <p>ฝั่งซื้อใช้ EMA 9 เหนือ EMA 21 และ RSI มากกว่า 50 ถึง 75 ฝั่งขายกลับกันและใช้ RSI 25 ถึงต่ำกว่า 50 โหมดตามเทรนด์ต้องปิดเขียวเหนือ EMA 9 หรือแดงใต้ EMA 9 โหมดเก็บสั้นต้องปิดทะลุกรอบสูงหรือต่ำของแท่งก่อนตามทิศ</p>
      </div>
      <div class="pane">
        <h3>เปิดแล้วให้เริ่มติดตาม</h3>
        <p>ซื้อคือเปิดขึ้น ขายคือเปิดลง กดในแอปแล้วแตะปุ่มติดตาม หรือใช้ปุ่มเป้าเล็งเพื่อระบุราคาเอง เมื่อถึงจุดออกให้ตรวจยอดจริงและใช้ปุ่ม “ปิด” ในแอป การกดอีกฝั่งอาจเปิดสถานะใหม่</p>
        <p>เลือกขนาดแท่งเดียวกับในแอปและกดเทียบเวลาหากจำเป็น แท่งปิดคือเวลาประเมินใหม่ ไม่มีการหมดอายุอัตโนมัติ กดปุ่มปรับค่าเพื่อดูเงื่อนไขออก</p>
        <p>เปิดหน้านี้ค้างไว้ การสลับแอปหรือเน็ตช้าอาจทำให้พลาดจุดออก ${direct()?'ราคาที่กดได้จริงและสเปรดอาจต่างจากราคาสาธารณะ':'ใช้ราคา Binance Spot ซึ่งอาจต่างจาก IQ Option'} เลเวอเรจเพิ่มความเสี่ยง ลองในบัญชีฝึกหัดก่อน</p>
      </div>`)
  }
  function watchCue(g,t,unavailable){
    const up=p.side==='up',side=up?'ซื้อ':'ขาย'
    if(!unavailable){
      const next=evaluate(p,g,prefs,t)
      if(next!==p){
        if(next.exit&&!p.exit)chime([660,450,660])
        remember(next)
      }
    }
    const stop=stopLevel(p,prefs)
    text('guideOrigin',(p.side==='up'?'ซื้อ':'ขาย')+(p.calibrated?' IQ':' อ้างอิง'))
    text('guideEntry',price(p.entry))
    text('targetLabel',prefs.mode==='quick'?'เป้า':'เริ่มเลื่อน')
    text('guideTarget',price(atMove(p,prefs.tp)))
    text('stopLabel',stop>-prefs.sl?'จุดหยุดตาม':'จุดตัด')
    text('guideStop',price(atMove(p,stop)))
    if(p.exit)return {title:'พิจารณาปิด',glyph:'CircleStop',tone:'exit',
      reason:exitReasons[p.exit]+' · '+clock(p.at)+' น.'}
    if(unavailable)return {title:'เช็กในแอป',glyph:unavailable.glyph,tone:'wait',reason:'ติดตามฝั่ง'+side+' · '+unavailable.title}
    if(g.ready===false)return {title:'ติดตามฝั่ง'+side,glyph:'Activity',tone:'watch',
      reason:'เฝ้าราคาปิด · AI รอแท่ง '+g.collected+'/'+g.required}
    const why=stop>-prefs.sl?'เลื่อนจุดหยุดตามราคาแล้ว':g.model===p.side?'AI ยังไปทางเดียวกัน':'ยังไม่ถึงเงื่อนไขปิด'
    return {title:'ถือฝั่ง'+side,glyph:'Activity',tone:'watch',reason:why}
  }
  function check(id,side,value){
    text(id,side?value:'—')
    $(id).className=side==='wait'?'':side||''
  }
  function draw(data,symbol,disconnected){
    server=data;pair=symbol;offline=disconnected||document.hidden
    const {frame,phase,mode}=prefs
    const step=periods[frame],quick=mode==='quick',t=now()
    const start=Math.floor((t-phase)/step)*step+phase,end=start+step
    const g=server?.guide,unavailable=blocked()
    const view=p?watchCue(g,t,unavailable):unavailable||entryCue(g,t,cooldown,prefs.sl)
    if(view.enter&&alerted!==g.asof&&!$('modal').open){
      alerted=g.asof
      chime(g.side==='up'?[540,860]:[860,540])
    }
    $('cue').dataset.tone=view.tone
    html('instruction',icon(view.glyph)+view.title)
    text('guideReason',view.reason)
    $('moveEstimate').hidden=!p||!!unavailable
    if(p&&!unavailable){
      const close=exitPrice(p,g),change=move(p,close)
      const estimate=direct()?'ปิด '+(p.side==='up'?'Bid ':'Ask ')+price(close)+' · ':p.calibrated?'≈ '+price(g.current[4]/p.anchor*p.base)+' · ':(p.side==='up'?'ฝั่งซื้อ ':'ฝั่งขาย ')
      text('moveEstimate',estimate+signed(change,3)+'%')
      $('moveEstimate').className=change>=0?'up':'down'
    }
    const timed=server&&(!direct()||g&&!offline&&t-g.quoteAt<=server.maxDelay)
    text('guideTime',timed?duration(Math.ceil(end-t)):'—')
    text('guideSymbol',pair+' · '+frame)
    $('timeArc').style.strokeDashoffset=timed?100*(t-start)/step:100
    const current=g&&g.ready!==false&&g.asof===start&&!unavailable
    text('entryRange',current?clock(start)+' – '+clock(g.entryUntil):'—')
    text('endTime',timed?clock(end):'—')
    text('guideRule',quick?'ทะลุกรอบเดิม':'ปิดเทียบ EMA 9')
    text('modelLabel','AI · +'+(quick?1:5)+' แท่ง')
    check('guideModel',current&&g.model,g?'↑ '+g.up+'  ↓ '+g.down:'')
    check('guideTrend',current&&g.trend,g?.trend==='up'?'9 > 21':g?.trend==='down'?'9 < 21':'9 = 21')
    check('guideMomentum',current&&g.momentum,fmt(g?.rsi,1))
    check('guideCandle',current&&g.candle,price(g?.close))
    $('entrySchedule').hidden=!!p
    $('positionPlan').hidden=!p
    $('guideSource').disabled=!!p
    $('align').disabled=!!p||!timed||offline
    $('align').classList.toggle('aligned',phase!==0)
    $('align').title=phase?'เลื่อนเวลาเริ่มแท่ง +'+phase+' วินาที':'เทียบเวลาแท่งกับ IQ Option'
    $('align').setAttribute('aria-label',$('align').title)
    $('guidePanel').dataset.mode=mode
    $('calibrate').hidden=!!p
    $('calibrate').disabled=!!unavailable
    const button=$('track')
    button.disabled=!p&&!!unavailable
    button.dataset.side=view.enter?g.side:''
    button.className=view.enter?'primary '+g.side:'subtle'
    text('track',p?'ปิดในแอปแล้ว · เลิกติดตาม':view.enter?'กด'+(g.side==='up'?'ซื้อ':'ขาย')+'แล้ว · ติดตามจุดปิด':'ติดตามสถานะที่เปิดไว้')
    document.querySelectorAll('.guideModes button').forEach(b=>{
      b.setAttribute('aria-pressed',String(b.dataset.mode===mode))
      b.disabled=!!p&&b.dataset.mode!==mode
    })
  }
  textSound()
  return {prefs,draw,locked,chartLevels,watchPair:()=>p?.pair,clear:()=>remember(null),reset:()=>{alerted=null},
    changeSource:source=>{if(sources.includes(source)&&source!==prefs.source)update({source,phase:0})},
    changeFrame:frame=>update({frame,phase:0}),changeMode:mode=>update({mode}),
    actions:{align,levels,guideHelp,sound:toggleSound,track,calibrate}}
}
