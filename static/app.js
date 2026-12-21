import {$,coin,color,dial,digits,fmt,frames,icon,label,signed,spark,time,tokens} from './visual.js'
import {chart,redraw,reset,zoom} from './chart.js'

const pairs=Object.keys(tokens)
let pair='BTC',frame='5m',page='trade',tab='open',rev=0,server=null,offset=0,
    stateTask=0, pollTimer, toastTimer, filter='ทุกข่าว', stories=[], newsDelayed=false, newsTimer,
    confirmData=null,backResult=null, busy=false, offline=false
const modal=$('modal')
const reason={target:'ทำกำไร',stop:'ตัดขาดทุน',manual:'ปิดเอง',limit:'ขาดทุนรายวัน',signal:'สัญญาณขาย',timeout:'ครบ 5 แท่ง',end:'จบการทดสอบ'}
const sides={wait:['รอจังหวะ','neutral'],buy:['สัญญาณซื้อ','up'],sell:['สัญญาณขาย','down']}
const val=(v,p=pair)=>fmt(v,digits(p))
const amount=v=>fmt(v)+' USDT'
const unit=v=>v>=1e9?fmt(v/1e9)+'B':v>=1e6?fmt(v/1e6)+'M':fmt(v)
const now=()=>Date.now()/1000+offset
const contentCache=new WeakMap()
function html(id,content){
  const node=$(id)
  if(contentCache.get(node)===content && id!=='body')return
  node.innerHTML=content
  contentCache.set(node,content)
}
const text=(id,value)=>{const node=$(id);contentCache.delete(node);if(node.textContent!==String(value))node.textContent=value}
const esc=s=>String(s).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;')
const empty=(msg,i='Inbox')=>`<div class="empty">${icon(i)}${msg}</div>`
const row=(k,v,cl='')=>`<div class="row"><span>${k}</span><strong class="${cl}">${v}</strong></div>`
const pct=v=>fmt(v)+'%'
const fresh=p=>!offline && !!server?.quotes[p] && now()-server.quotes[p].time<=server.maxAge
function toast(message){
  text('toast',message);$('toast').hidden=false
  clearTimeout(toastTimer)
  toastTimer=setTimeout(()=>$('toast').hidden=true,3800)
}
async function api(path,body){
  const r=await fetch('/api/'+path,{signal:AbortSignal.timeout(12000),cache:'no-store',...(body?{method:'POST',
    headers:{'Content-Type':'application/json','X-Pulse':'paper'},body:JSON.stringify(body)}:{})})
  if(r.status===401){
    location.replace('/login?expired=1')
    throw Error('กรุณาเข้าสู่ระบบอีกครั้ง')
  }
  const d=await r.json()
  if(!r.ok)throw Error(typeof d.detail==='string'?d.detail:'กรุณาตรวจสอบข้อมูลที่ใส่')
  return d
}
function choose(p,f){
  if(p!==pair||f!==frame){
    pair=p;frame=f;rev=0
    chart.bars=[];chart.pair=p;chart.frame=f;reset()
    if(server){server.signal=null;server.plan=null}
    $('testPair').value=p;$('testFrame').value=f
    backResult=null
    renderTest()
    render()
  }
  closeMenus()
  poll()
}
function navigate(){
  const h=location.hash.slice(1)
  page=['test','news'].includes(h)?h:'trade'
  for(const a of document.querySelectorAll('[data-page]')){
    const active=a.dataset.page===page
    a.classList.toggle('active',active)
    $(a.dataset.page).hidden=!active
  }
  clearInterval(newsTimer)
  if(page==='news'){
    getNews()
    newsTimer=setInterval(()=>getNews(),60000)
  }
  if(page==='test'){renderTest();render()}
  if(page==='trade')redraw()
  window.scrollTo(0,0)
}
function menus(){
  html('chosen',`${coin(pair)}<span><b>${pair}/USDT ${icon('ChevronDown')}</b><small>${tokens[pair]} <em>·</em> Spot</small></span>`)
  html('pairs',pairs.map(p=>`<button data-pair="${p}">${coin(p)}${p}/USDT ${pair===p?icon('Check'):''}</button>`).join(''))
  html('frames',frames.map(f=>`<button data-frame="${f}" class="${frame===f?'active':''}">${label(f)}</button>`).join(''))
  const styles={candles:['ChartCandlestick','แท่งเทียน'],area:['ChartArea','กราฟพื้นที่']}
  html('styleBtn',icon(styles[chart.style][0])+icon('ChevronDown'))
  html('styleMenu',Object.keys(styles).map(s=>`<button data-style="${s}">${icon(styles[s][0])}${styles[s][1]}${s===chart.style?icon('Check'):''}</button>`).join(''))
  html('indMenu',[['fast','EMA 9','#f9b74c'],['slow','EMA 21','#ab8afa'],['vol','Volume','#27d3b9']].map(([k,s,c])=>`<button data-ind="${k}"><b class="dot" style="color:${c}"></b>${s}${chart[k]?icon('Check'):''}</button>`).join(''))
}
function render(){
  menus()
  for(const p of pairs){
    const q=server?.quotes[p],change=q?.change
    const el=$('market'+p)
    el.classList.toggle('active',p===pair)
    el.setAttribute('aria-pressed',p===pair)
    html(el.id,`<span class="coinTop"><span>${coin(p)}${p}<span class="quote">/USDT</span></span>
      <span class="marketPercent ${color(change)}">${q?icon(change<0?'ArrowDownRight':'ArrowUpRight')+signed(change)+'%':'—'}</span></span>
      <span class="coinBase"><strong>${val(q?.price,p)}</strong>${spark(server?.sparks[p],p,change)}</span>`)
  }
  const q=server?.quotes[pair],s=server?.signal,plan=server?.plan
  text('frameLabel',label(frame))
  text('price',val(q?.price))
  text('change',q?signed(q.change)+'% (24 ชม.)':'—')
  $('change').className=color(q?.change)
  text('high',val(q?.high));text('low',val(q?.low));text('volume',q?unit(q.volume):'—')
  if(q && chart.bars.length){
    const bar=chart.bars.at(-1)
    if(q.time>=bar[0] && q.time<bar[0]+(bar[0]-chart.bars.at(-2)[0])){
      bar[4]=q.price;bar[2]=Math.max(bar[2],q.price);bar[3]=Math.min(bar[3],q.price)
    }
  }
  redraw()
  if($('dial').dataset.value!==String(s?.score)){
    html('dial',dial(s?.score));$('dial').dataset.value=String(s?.score)
  }
  text('score',s?.score??'—')
  text('verdict',s?sides[s.side][0]:'รอข้อมูล')
  $('verdict').className='verdict '+(s?sides[s.side][1]:'')
  for(const k of ['entry','tp','sl'])text(k,val(plan?.[k]))
  if(!server)return
  $('logout').hidden=!server.canLogout
  const a=server.account,c=a.config,bot=a.bot
  text('tpPct','+'+pct(c.tp));text('slPct','−'+pct(c.sl))
  text('balance',fmt(a.equity))
  text('amount',amount(c.amount));text('limit',amount(c.limit))
  html('botPair',(bot?.pair||pair)+'/USDT &nbsp;·&nbsp; '+label(bot?.frame||frame))
  $('botState').classList.toggle('live',!!bot)
  html('botState','<b class="dot"></b>'+(bot?(fresh(bot.pair)?'ทำงานอยู่':'รอราคา'):'ปิดอยู่'))
  html('auto',bot?icon('Square')+'ปิดบอทเทรด':icon('Play')+'เปิดบอทเทรด')
  $('auto').classList.toggle('danger',!!bot)
  $('auto').disabled=busy||(!bot&&!a.pos&&(!fresh(pair)||!s))
  if(!bot&&a.pos)html('auto',icon('Inbox')+'ดูสถานะที่เปิดอยู่')
  $('auto').title=!bot&&a.pos?'ปิดสถานะเดิมเพื่อเริ่มบอท':''
  $('manual').disabled=busy||!!bot||!!a.pos||!fresh(pair)
  $('manual').title=bot||a.pos?'ปิดบอทและสถานะเดิมเพื่อซื้อเอง':''
  text('count',a.pos?1:0)
  ledger()
  connection()
  if(page==='test'){
    $('run').disabled=!s||$('run').dataset.running==='1'
    html('params',`<span>เงินต่อครั้ง <b>${amount(c.amount)}</b></span><span>TP <b class="up">+${pct(c.tp)}</b> &nbsp; SL <b class="down">−${pct(c.sl)}</b></span>`)
  }
}
function connection(){
  text('clock',time(now(),'seconds'))
  const live=fresh(pair),stale=offline||!!server?.quotes[pair]&&!live
  $('feed').classList.toggle('live',live)
  $('feed').classList.toggle('neutral',!!stale)
  html('feed',`<b class="dot"></b><span>${live?'ข้อมูลสด':stale?'ขาดการเชื่อมต่อ':'กำลังเชื่อมต่อ'}</span>`)
  const risk=server?.account.pos||server?.account.bot
  const riskDelay=risk&&!fresh(risk.pair)
  const delayed=stale||riskDelay||(!live&&performance.now()>14000)
  const noBars=live&&server&&!server.signal&&chart.bars.length&&now()-chart.bars.at(-1)[0]>(chart.bars.at(-1)[0]-chart.bars.at(-2)[0])+12
  $('warning').hidden=!(delayed||noBars)
  if(noBars)text('warning','แท่งราคาล่าช้า · กำลังรอกราฟและสัญญาณรอบใหม่')
  if(delayed)text('warning',`ข้อมูล ${riskDelay?risk.pair:pair}/USDT ล่าช้า · หยุดประมวลผลคำสั่งของคู่นี้ชั่วคราวจนกว่าจะมีราคาใหม่`)
  if(!live){
    if(!server?.account.bot&&!server?.account.pos)$('auto').disabled=true
    $('manual').disabled=true
  }
}
async function poll(){
  clearTimeout(pollTimer)
  const id=++stateTask
  try{
    const data=await api(`state?pair=${pair}&frame=${frame}&rev=${rev}`)
    if(id!==stateTask)return
    offset=data.now-Date.now()/1000;server=data;offline=false
    if(data.bars){chart.bars=data.bars;rev=data.revision}
    render()
  }catch(e){
    if(id===stateTask){offline=true;connection();console.error(e)}
  }finally{
    if(id===stateTask)pollTimer=setTimeout(poll,!rev||!fresh(pair)||!server?.signal?1000:3000)
  }
}
function tradeTable(list){
  if(!list.length)return empty('ยังไม่มีประวัติการเทรด','History')
  return `<div class="scroll"><table><thead><tr><th>คู่เทรด</th><th>เวลาปิด</th><th>ราคาเข้า</th><th>ราคาออก</th><th>สาเหตุ</th><th>กำไรสุทธิ (USDT)</th></tr></thead><tbody>${list.map(t=>
    `<tr><td>${t.pair}/USDT<small>${t.source==='bot'?'บอท':'ซื้อเอง'} · ${t.frame}</small></td><td>${time(t.closed,'full')}</td><td>${val(t.entry,t.pair)}</td><td>${val(t.exit,t.pair)}</td><td>${reason[t.reason]}</td><td class="${color(t.pnl)}">${signed(t.pnl,3)}</td></tr>`).join('')}</tbody></table></div>`
}
function ledger(){
  document.querySelectorAll('[data-tab]').forEach(b=>b.classList.toggle('active',b.dataset.tab===tab))
  if(!server)return
  const a=server.account,p=a.pos
  if(tab==='history')html('ledger',tradeTable(a.trades))
  if(tab==='log')html('ledger',!a.logs.length?empty('ยังไม่มีบันทึกการทำงาน','ScrollText'):`<div class="scroll">${a.logs.map(l=>`<div class="log"><span>${time(l.time,'full')}</span> ${esc(l.text)}</div>`).join('')}</div>`)
  if(tab==='open'){
    if(!p)return html('ledger',empty(a.bot?'บอทกำลังรอจังหวะซื้อ '+a.bot.pair+'/USDT':'ยังไม่มีสถานะที่เปิดอยู่',a.bot?'Bot':'Inbox'))
    html('ledger',`<div class="order">
      <div><small>${p.source==='bot'?'บอท · '+label(p.frame):'ซื้อเอง'} · ${time(p.opened)}</small><strong>${p.pair}/USDT</strong></div>
      <div><small>ราคาเข้า</small><strong>${val(p.entry,p.pair)}</strong></div>
      <div><small>TP / SL</small><strong><span class="up">${val(p.tp,p.pair)}</span> / <span class="down">${val(p.sl,p.pair)}</span></strong></div>
      <div><small>กำไรสุทธิ (USDT)</small><strong class="${color(a.unrealized)}">${signed(a.unrealized,3)}</strong></div>
      <button class="outline" data-click="sell" ${fresh(p.pair)?'':'disabled'}>ปิดสถานะ</button></div>`)
  }
}
function show(title,content){
  text('modalTitle',title)
  html('body',content)
  if(!modal.open)modal.showModal()
  modal.scrollTop=0
}
function wallet(){
  const a=server.account
  show('พอร์ตเงินจำลอง',`<div class="balance"><small>มูลค่าพอร์ตโดยประมาณ</small><h1>${amount(a.equity)}</h1></div>
    ${row('เงินเริ่มต้น',amount(server.initial))}${row('เงินพร้อมใช้',amount(a.cash))}
    ${row('กำไรขาดทุนวันนี้',signed(a.today,3)+' USDT',color(a.today))}
    ${row('กำไรขาดทุนรวม',signed(a.equity-server.initial,3)+' USDT',color(a.equity-server.initial))}
    ${row('รายการที่ปิดแล้ว',a.total+' ครั้ง')}
    <p>กำไรสุทธิรวมค่าธรรมเนียมและมูลค่าที่คาดว่าจะได้รับหากขายตอนนี้ เริ่มนับวันใหม่เวลา 00:00 น. ตามเวลาไทย</p>
    <div class="transfers">
      <a class="subtle" href="/api/backup" download>สำรองพอร์ต</a>
      <button class="subtle" data-click="importFile" ${a.pos||a.bot||a.total||a.logs.length?'disabled':''}>กู้คืนจากไฟล์</button>
      <input type="file" id="snapshot" accept=".json,application/json" hidden>
    </div>
    <p class="transferNote">เก็บไฟล์ JSON ไว้ย้ายเครื่อง กู้คืนได้เฉพาะพอร์ตใหม่</p>
    <button class="resetBtn" data-click="reset" ${a.pos||a.bot?'disabled':''}>${icon('RotateCcw')}รีเซ็ตพอร์ตจำลอง</button>`)
}
function importFile(){
  const input=$('snapshot')
  input.value=''
  input.onchange=async()=>{
    const file=input.files[0]
    if(!file)return
    try{
      const data=JSON.parse(await file.text())
      if(data.version!=='PulseTrade-1'||!Array.isArray(data.trades)||!Number.isFinite(data.cash))throw Error()
      show('ยืนยันกู้คืนพอร์ต',`
        <div class="notice">${icon('Wallet')} เงินจำลอง · บอทจะปิดอยู่</div>
        ${row('บันทึกเมื่อ',time(data.saved,'full')+' น.')}
        ${row('เงินพร้อมใช้',amount(data.cash))}
        ${row('ประวัติการเทรด',data.trades.length+' ครั้ง')}
        ${row('สถานะที่เปิด',data.pos?'1 สถานะ':'ไม่มี')}
        <p>ใช้เฉพาะไฟล์สำรองของคุณ ระบบจะนำยอดเงิน ประวัติ และการตั้งค่ากลับมา${data.pos?' รวมทั้งตรวจจุดขายของสถานะเดิมทันทีที่มีราคาใหม่':''}</p>
        <div class="actions"><button class="subtle" data-click="dismiss">ยกเลิก</button>
        <button class="primary" id="restoreAccount">ยืนยันกู้คืน</button></div>`)
      $('restoreAccount').onclick=()=>action({action:'restore',snapshot:data})
    }catch{
      modal.close()
      toast('ไฟล์สำรองไม่ถูกต้อง กรุณาเลือกไฟล์ JSON ของ PulseTrade')
    }
  }
  input.click()
}
function settings(){
  const a=server.account,c=a.config,locked=!!(a.pos||a.bot)
  const field=(k,name,low,high,step,u)=>`<label>${name}<div class="input"><input name="${k}" type="number" min="${low}" max="${high}" step="${step}" value="${c[k]}" required ${locked?'disabled':''}><small>${u}</small></div></label>`
  show('ตั้งค่าการเทรด',`<form id="config">
    <div class="notice">${icon('Bot')} <span>AI Scalping · Spot · เงินจำลอง</span></div>
    ${field('amount','เงินต่อออเดอร์ (10 – 2,500)',10,2500,.01,'USDT')}
    <div class="fields">${field('tp','ทำกำไร (TP)',.3,10,.01,'%')}${field('sl','ตัดขาดทุน (SL)',.1,10,.01,'%')}</div>
    ${field('limit','ขาดทุนสูงสุดต่อวัน (5 – 1,000)',5,1000,.01,'USDT')}
    <p>ใช้กับการซื้อเองและบอท ค่าธรรมเนียม 0.10% และความคลาดเคลื่อนของราคา 0.02% ต่อฝั่ง คำสั่งจำลองอาจปิดเลยจุดตัดขาดทุนเมื่อราคากระโดด</p>
    ${locked?'<p class="neutral">ปิดบอทและสถานะเดิมก่อนแก้ไข</p>':'<button class="primary" type="submit">บันทึกการตั้งค่า</button>'}
    </form>`)
  $('config').onsubmit=e=>{
    e.preventDefault()
    const config=Object.fromEntries([...new FormData(e.target)].map(([k,v])=>[k,Number(v)]))
    action({action:'settings',pair,frame,config})
  }
}
function breakeven(){
  const p=server.plan,q=server.quotes[pair]
  if(!q||!p||!fresh(pair))return ''
  const factor=10**digits(pair)
  const bid=Math.ceil(p.breakeven*factor)/factor
  return row('ราคาขายคุ้มทุนโดยประมาณ',val(bid)+' (+'+pct((bid/q.bid-1)*100)+')')+
      '<p>เทียบกับราคาเสนอซื้อตอนนี้ รวมสเปรด ค่าธรรมเนียม 0.10% และความคลาดเคลื่อน 0.02% ต่อฝั่งแล้ว</p>'
}
function analysis(){
  const s=server.signal
  show('วิเคราะห์ '+pair+'/USDT · '+label(frame),s?`
    <div class="notice ${sides[s.side][1]}">${icon('Sparkles')} ${sides[s.side][0]} · ${s.score} / 100</div>
    <p>โมเดล k-NN พบว่าราคาสูงขึ้นหลังผ่านไป 5 แท่ง ใน ${s.wins} จาก ${s.count} รูปแบบที่ใกล้เคียงที่สุด จากตัวอย่างย้อนหลัง 356 ชุด</p>
    ${row('แนวโน้ม EMA 9 / 21',s.fast>s.slow?'ขาขึ้น':s.fast<s.slow?'ขาลง':'ทรงตัว',color(s.fast-s.slow))}
    ${row('EMA 9 · EMA 21',val(s.fast)+' · '+val(s.slow))}
    ${row('RSI 14',fmt(s.rsi))}${row('ปริมาณเทียบค่าเฉลี่ย 20 แท่ง',fmt(s.volume)+' เท่า')}
    ${row('แท่งล่าสุดปิดเมื่อ',time(s.asof,'full')+' น.')}
    <p>คะแนนรวมจากรูปแบบราคาและปริมาณซื้อขาย 60% แนวโน้ม EMA 24% และ RSI 16% เป็นคะแนนทิศทาง ไม่ใช่โอกาสทำกำไร</p>
    ${breakeven()}
    <h3>เงื่อนไขของบอท</h3>
    <p>ซื้อเมื่อคะแนน ≥ ${server.buy}, EMA 9 สูงกว่า EMA 21 และ RSI อยู่ที่ 50–75 ขายเมื่อคะแนน ≤ ${server.sell}, ครบเวลา 5 แท่ง หรือถึง TP / SL บอทไม่เปิดชอร์ต ข่าวใช้ประกอบการอ่านเท่านั้น</p>
    <button class="subtle" data-click="goTest">${icon('FlaskConical')}ทดสอบย้อนหลัง</button>`:empty('รอข้อมูลแท่งราคาล่าสุด','Clock'))
}
function confirm(op){
  const {account:a,plan:m}=server,p=a.pos,c=a.config
  const start=op==='start',buy=op==='buy',sell=op==='sell'
  confirmData={action:op,pair:sell?p.pair:pair,frame,config:c,opened:p?.opened}
  const titles={buy:'ซื้อจำลอง',sell:'ปิดสถานะจำลอง',start:'เปิดบอทเทรด',reset:'รีเซ็ตพอร์ตจำลอง'}
  const buttons={buy:'ยืนยันซื้อ',sell:'ยืนยันปิดสถานะ',start:'ยืนยันเปิดบอท',reset:'ลบข้อมูลและรีเซ็ต'}
  let detail=''
  if(start||buy){
    detail=`<div class="notice">${coin(pair)}${pair}/USDT · ${label(frame)} · เงินจำลอง</div>
      ${row('เงินต่อออเดอร์',amount(c.amount))}
      ${buy?row('ราคาซื้อโดยประมาณ',val(m.entry)+' USDT'):row('กลยุทธ์','AI Scalping')}
      ${row('ทำกำไร / ตัดขาดทุน','+'+pct(c.tp)+' / −'+pct(c.sl))}
      ${row('ขาดทุนสูงสุดต่อวัน',amount(c.limit))}
      ${breakeven()}
      <p>${start?'บอทจะรอสัญญาณซื้อจากแท่งที่ปิดแล้ว เปิดครั้งละ 1 สถานะ และปิดเมื่อถึง TP / SL มีสัญญาณขาย หรือครบเวลา 5 แท่ง การเปลี่ยนกราฟจะไม่เปลี่ยนคู่ของบอท':'ซื้อที่ราคาเสนอขายล่าสุด รวมค่าธรรมเนียมในวงเงิน สถานะที่ซื้อเองจะปิดเมื่อแตะ TP / SL ถึงขีดจำกัดรายวัน หรือคุณปิดเอง'}</p>
      <p>ระบบตรวจราคาทุกไม่กี่วินาทีขณะเซิร์ฟเวอร์ทำงาน หากหยุดพักหรือขาดการเชื่อมต่ออาจพลาดจุดออกได้</p>`
  }else if(sell){
    detail=row('สถานะ',p.pair+'/USDT')+row('กำไรสุทธิโดยประมาณ',signed(a.unrealized,3)+' USDT',color(a.unrealized))+
      '<p>ขายทั้งหมดที่ราคาเสนอซื้อล่าสุด รวมค่าธรรมเนียมแล้ว '+(a.bot?'บอทยังทำงานและอาจซื้อใหม่ในแท่งถัดไป':'')+'</p>'
  }else detail='<p>ประวัติการเทรด บันทึกบอท และการตั้งค่าจะถูกลบทั้งหมด เงินจำลองจะกลับเป็น 10,000 USDT การดำเนินการนี้ย้อนกลับไม่ได้</p>'
  show(titles[op],detail+`<div class="actions"><button class="subtle" data-click="dismiss">ยกเลิก</button><button class="primary ${start||buy?'':'danger'}" data-click="confirm">${buttons[op]}</button></div>`)
}
async function action(data){
  if(busy)return
  busy=true
  modal.querySelectorAll('.primary').forEach(el=>el.disabled=true)
  $('auto').disabled=true
  try{
    const account=data.action==='restore'?await api('restore',data.snapshot):await api('action',data)
    modal.close()
    server.account=account
    if(['settings','reset','restore'].includes(data.action)){backResult=null;renderTest()}
    tab=data.action==='sell'?'history':'open'
    render()
    toast({restore:'กู้คืนพอร์ตแล้ว · บอทปิดอยู่',start:'เปิดบอทเงินจำลองแล้ว',buy:'ซื้อด้วยเงินจำลองแล้ว',sell:'ปิดสถานะแล้ว',stop:account.pos?'ปิดบอทแล้ว · สถานะเดิมยังมีระบบดูแลจุดออก':'ปิดบอทแล้ว',settings:'บันทึกการตั้งค่าแล้ว',reset:'รีเซ็ตพอร์ตจำลองแล้ว'}[data.action])
  }catch(e){
    modal.close()
    toast(e.message)
  }finally{busy=false;poll()}
}
function renderTest(){
  if(!backResult){
    html('results','<div class="card">'+empty('เลือกคู่เทรดและช่วงเวลา แล้วกดเริ่มทดสอบ','FlaskConical')+'</div>')
    return
  }
  const r=backResult,trades=r.trades, curve=[0,...r.curve],lo=Math.min(...curve),hi=Math.max(...curve)
  const y=v=>hi===lo?80:147-(v-lo)/(hi-lo)*134
  const d=curve.map((v,i)=>(i?'L':'M')+i*3+' '+y(v).toFixed(2)).join(' ')
  const metric=(name,value,cls='')=>`<div><small>${name}</small><strong class="${cls}">${value}</strong></div>`
  html('results',`
    <div class="card result">
      <h2>${r.pair}/USDT · ${label(r.frame)} <small>${time(r.start,'full')} – ${time(r.end,'full')} น.</small></h2>
      <div class="metrics">
        ${metric('กำไรสุทธิ (USDT)',signed(r.profit,3),color(r.profit))}
        ${metric('จำนวนครั้ง',trades.length)}
        ${metric('สัดส่วนที่ได้กำไร',trades.length?pct(100*r.wins/trades.length):'—')}
        ${metric('ยอดลดลงสูงสุด (USDT)',fmt(r.drawdown,3))}
      </div>
      <h3>กำไรสะสม (USDT)</h3>
      <div class="curve ${color(r.profit)}"><svg viewBox="0 0 900 160" preserveAspectRatio="none" role="img" aria-label="กราฟกำไรสะสม">
        <defs><linearGradient id="area" x2="0" y2="1"><stop stop-color="currentColor" stop-opacity=".25"/><stop offset="1" stop-color="currentColor" stop-opacity=".01"/></linearGradient></defs>
        <path d="${d}V160H0Z" fill="url(#area)"/><path d="M0 ${y(0)}h900" stroke="#7e90a6" stroke-dasharray="5 6"/>
        <path d="${d}" fill="none" stroke="currentColor" stroke-width="2" vector-effect="non-scaling-stroke"/></svg>
        <small>${signed(hi,3)}</small><small>${signed(lo,3)}</small></div>
      <p>ทดสอบทีละแท่งโดยใช้เฉพาะข้อมูลก่อนหน้า เข้าแท่งถัดไปด้วยเงิน ${amount(r.config.amount)} ต่อครั้ง ค่าธรรมเนียม 0.10% ความคลาดเคลื่อนราคา 0.02% และครึ่งสเปรด 0.01% ต่อฝั่ง ถ้าแตะ TP และ SL ในแท่งเดียวกันจะนับ SL ก่อน ผลย้อนหลังไม่รับประกันผลในอนาคต</p>
    </div>
    <div class="card">${tradeTable(trades)}</div>`)
}
async function run(){
  $('run').disabled=true;$('run').dataset.running='1';text('run','กำลังทดสอบ…')
  try{
    const r=await api('backtest?pair='+pair+'&frame='+frame)
    if(r.pair===pair&&r.frame===frame&&JSON.stringify(r.config)===JSON.stringify(server.account.config)){backResult=r;renderTest()}
  }catch(e){toast(e.message)}
  finally{$('run').dataset.running='';$('run').disabled=false;html('run',icon('Play')+'เริ่มทดสอบ')}
}
function renderNews(){
  html('filters',['ทุกข่าว',...pairs].map(f=>`<button data-filter="${f}" class="${filter===f?'active':''}">${f}</button>`).join(''))
  const list=stories.filter(s=>filter==='ทุกข่าว'||s.coins.includes(filter))
  html('headlines',list.length?list.map(s=>`<a class="story" href="${esc(s.url)}" target="_blank" rel="noopener noreferrer">
    <span class="newsIcon">${s.coins.length?coin(s.coins[0]):icon('Newspaper')}</span>
    <div><div class="storyByline">${esc(s.source)} <span>·</span> ${time(s.time,'full')} น. <span class="${color(s.tone)}">${s.tone>0?'เชิงบวก':s.tone<0?'เชิงลบ':'เป็นกลาง'}</span></div>
    <h3>${esc(s.title)}</h3></div>${icon('ExternalLink')}</a>`).join(''):empty(stories.length?'ยังไม่มีข่าวของเหรียญนี้':newsDelayed?'ข่าวยังไม่พร้อม ระบบจะตรวจสอบอีกครั้งในไม่กี่นาที':'กำลังโหลดข่าวตลาด…','Newspaper'))
}
async function getNews(manual=false){
  try{
    const d=await api('news')
    stories=d.items
    newsDelayed=d.delayed
    text('newsTime',(d.time?(d.delayed?'ข่าวที่บันทึกไว้จาก ':'ข้อมูลจาก ')+stories[0].source+' เมื่อ '+time(d.time,'full')+' น.':d.delayed?'แหล่งข่าวไม่พร้อมใช้งาน':'กำลังโหลดข่าวตลาด…')+' · ประเมินโทนจากคำในหัวข้อเท่านั้น ไม่มีผลต่อคำสั่งของบอท')
    renderNews()
    if(manual)toast('โหลดรายการจากคลังข่าวแล้ว · ระบบตรวจข่าวใหม่ทุก 5 นาที')
    if(!stories.length&&!manual&&!d.delayed)setTimeout(()=>{if(page==='news')getNews()},6000)
  }catch(e){text('newsTime','โหลดข่าวไม่ได้ กรุณาลองอีกครั้ง')}
}
function closeMenus(exclude){
  document.querySelectorAll('.menu').forEach(el=>{if(el.id!==exclude)el.hidden=true})
}
function expand(){
  const active=$('chartPanel').classList.toggle('full')
  html('expand',icon(active?'Minimize':'Maximize'))
  $('expand').title=active?'ย่อกราฟ':'ขยายกราฟ'
  redraw()
}
async function logout(){
  $('logout').disabled=true
  try{
    clearTimeout(pollTimer)
    ++stateTask
    await api('logout',{})
    location.replace('/login')
  }catch{
    $('logout').disabled=false
    toast('ออกจากระบบไม่ได้ โปรดตรวจสอบการเชื่อมต่อแล้วลองอีกครั้ง')
    poll()
  }
}
const actions={
  logout,
  settings,wallet,importFile,analysis,run,restore:reset,expand,in:()=>zoom(2),out:()=>zoom(-2),
  auto:()=>{
    if(server.account.bot)return action({action:'stop',pair,frame})
    if(server.account.pos){
      tab='open';ledger();$('ledger').scrollIntoView({block:'center',behavior:'smooth'})
    }else confirm('start')
  },
  buy:()=>confirm('buy'),sell:()=>confirm('sell'),reset:()=>confirm('reset'),
  dismiss:()=>modal.close(),confirm:()=>action(confirmData),
  news:()=>getNews(true),goTest:()=>{modal.close();location.hash='test'}
}
document.addEventListener('click',e=>{
  const el=e.target.closest('button')
  if(!el){closeMenus();return}
  const d=el.dataset
  closeMenus(d.menu||(d.ind?'indMenu':''))
  if(d.pair)choose(d.pair,frame)
  else if(d.frame)choose(pair,d.frame)
  else if(d.tab){tab=d.tab;ledger()}
  else if(d.menu)$(d.menu).hidden=!$(d.menu).hidden
  else if(d.ind){chart[d.ind]=!chart[d.ind];menus();redraw()}
  else if(d.style){chart.style=d.style;menus();redraw()}
  else if(d.filter){filter=d.filter;renderNews()}
  else if(d.click){
    if(!server&&['settings','wallet','auto','buy','analysis'].includes(d.click))return toast('กำลังโหลดข้อมูล')
    actions[d.click]()
  }
})
modal.addEventListener('click',e=>{
  if(e.target!==modal)return
  const box=modal.getBoundingClientRect()
  if(e.clientX<box.left||e.clientX>box.right||e.clientY<box.top||e.clientY>box.bottom)modal.close()
})
document.addEventListener('keydown',e=>{
  if(e.key==='Escape'){
    closeMenus()
    if($('chartPanel').classList.contains('full'))expand()
  }
})
document.querySelectorAll('[data-icon]').forEach(n=>n.outerHTML=icon(n.dataset.icon))
html('markets',pairs.map(p=>`<button class="market" data-pair="${p}" id="market${p}" aria-label="${p}/USDT"></button>`).join(''))
html('testPair',pairs.map(p=>`<option value="${p}">${p}/USDT</option>`).join(''))
html('testFrame',frames.map(f=>`<option value="${f}">${label(f)}</option>`).join(''))
$('testFrame').value=frame
$('testPair').onchange=$('testFrame').onchange=()=>choose($('testPair').value,$('testFrame').value)
$('manual').disabled=true
window.addEventListener('pageshow',event=>{if(event.persisted)location.reload()})
window.onhashchange=navigate
window.addEventListener('online',poll)
document.addEventListener('visibilitychange',()=>{if(!document.hidden)poll()})
setInterval(connection,1000)
render()
navigate()
poll()
