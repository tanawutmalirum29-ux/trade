import {live} from './live.js'
import {describe,monitorDetail} from './monitor.js'
import {$,coin,color,dial,digits,fmt,frames,icon,label,signed,spark,time,tokens} from './visual.js'
import {chart,redraw,reset,zoom} from './chart.js'
import {createGuide,guideFrames} from './guide.js'

const pairs=Object.keys(tokens)
let pair='BTC',frame='5m',page='trade',tab='open',rev=0,server=null,offset=0,
    stateTask=0, pollTimer, toastTimer, filter='ทุกข่าว', stories=[], newsDelayed=false, newsTimer,
    confirmData=null,backResult=null, busy=false, offline=false
const modal=$('modal')
let focusView=null, testPage=0, newsPage=0, ledgerPage=0, ledgerRows=1, newsRows=4
const compactLedger=()=>getComputedStyle($('ledger')).display==='none'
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
let paperFrame=frame,guideFrameTimer
const guide=createGuide({show,toast,now,text,html,refresh:()=>choose(pair,guide.prefs.frame,true)})
const iq=()=>page==='guide'&&guide.prefs.source!=='binance'
const supported=p=>!(iq()&&guide.prefs.source==='crypto'&&p==='BNB')
const currency=()=>iq()?'USD':'USDT'
$('guideSource').onchange=e=>guide.changeSource(e.target.value)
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
function choose(p,f,reload=false){
  if(!supported(p))p='BTC'
  if(reload||p!==pair||f!==frame){
    pair=p;frame=f;rev=0
    chart.iq=iq()
    chart.quote=null
    text('emptyChart',chart.iq?'กำลังรับราคาจาก IQ Option…':'กำลังโหลดข้อมูลตลาด…')
    document.body.classList.toggle('iq',chart.iq)
    $('markets').classList.toggle('four',!supported('BNB'))
    $('markets').setAttribute('aria-label',chart.iq?'ตลาด IQ Option':'ตลาด Spot')
    $('chart').setAttribute('aria-label',chart.iq?'กราฟราคากลางจาก Bid และ Ask ของ IQ Option':'กราฟราคาและปริมาณการซื้อขาย')
    $('guideSource').value=guide.prefs.source
    text('venue',chart.iq?'IQ Option · ราคาสาธารณะ':'Binance Spot')
    text('countdownLabel',chart.iq?'ปิดแท่งใน ≈':'ปิดแท่งใน')
    text('guideNote',chart.iq?'ราคา IQ สาธารณะ · เวลาแท่งโดยประมาณ · ไม่ใช้กับ OTC':'ราคา Binance อาจต่างจาก IQ Option · ไม่ใช้กับ OTC')
    text('footerNote',page!=='guide'?'การซื้อขายทั้งหมดใช้เงินจำลองเท่านั้น':chart.iq?
      'ราคาและเวลาอาจต่างจากแอป · ไม่เชื่อมบัญชี IQ Option':'เทียบเวลาแท่งด้วยตนเอง · ไม่เชื่อมบัญชี IQ Option')
    chart.bars=[];chart.levels=[];chart.pair=p;chart.frame=f;reset()
    guide.reset()
    if(page==='guide'||reload){server=null;offline=false}
    else if(server){server.signal=null;server.plan=null}
    $('testPair').value=p;$('testFrame').value=page==='guide'?paperFrame:f
    backResult=null
    renderTest()
    render()
  }
  closeMenus()
  poll()
}
function navigate(){
  const h=location.hash.slice(1),wasGuide=page==='guide'
  page=['test','news','guide'].includes(h)?h:'trade'
  const guiding=page==='guide'
  for(const a of document.querySelectorAll('[data-page]')){
    const active=a.dataset.page===page
    a.classList.toggle('active',active)
    if(a.dataset.page!=='guide')$(a.dataset.page).hidden=!active
  }
  $('trade').hidden=!guiding&&page!=='trade'
  if(guiding!==wasGuide){
    modal.close()
    if($('chartPanel').classList.contains('full'))expand()
    document.body.classList.toggle('guiding',guiding)
    for(const id of ['align','guideChecks','guidePanel','guideSource'])$(id).hidden=!guiding
    $('paperActive').hidden=true
    $('botPill').hidden=true
    clearInterval(guideFrameTimer)
    if(guiding){
      paperFrame=frame
      guideFrameTimer=setInterval(()=>guide.draw(server,pair,offline),200)
    }
    choose(guiding?guide.watchPair()||pair:pair,guiding?guide.prefs.frame:paperFrame,true)
  }
  clearInterval(newsTimer)
  if(page==='news'){
    getNews()
    newsTimer=setInterval(()=>getNews(),300000)
  }
  if(page==='test'){renderTest();render()}
  if(page==='trade')redraw()
  if(page==='news')renderNews()
}
function menus(){
  const name=iq()?esc(server?.quotes[pair]?.name??$('guideSource').selectedOptions[0].textContent):tokens[pair]+' <em>·</em> Spot'
  html('chosen',`${coin(pair)}<span><b>${pair}/${currency()} ${icon('ChevronDown')}</b><small>${name}</small></span>`)
  html('pairs',pairs.filter(supported).map(p=>`<button data-pair="${p}">${coin(p)}${p}/${currency()} ${pair===p?icon('Check'):''}</button>`).join(''))
  html('frames',(page==='guide'?guideFrames:frames).map(f=>`<button data-frame="${f}" class="${frame===f?'active':''}">${label(f)}</button>`).join(''))
  const styles={candles:['ChartCandlestick','แท่งเทียน'],area:['ChartArea','กราฟพื้นที่']}
  html('styleBtn',icon(styles[chart.style][0])+icon('ChevronDown'))
  html('styleMenu',Object.keys(styles).map(s=>`<button data-style="${s}">${icon(styles[s][0])}${styles[s][1]}${s===chart.style?icon('Check'):''}</button>`).join(''))
  html('indMenu',[['fast','EMA 9','#f9b74c'],['slow','EMA 21','#ab8afa'],['vol','Volume','#27d3b9']].filter(([k])=>!iq()||k!=='vol').map(([k,s,c])=>`<button data-ind="${k}"><b class="dot" style="color:${c}"></b>${s}${chart[k]?icon('Check'):''}</button>`).join(''))
}
function render(){
  menus()
  for(const p of pairs){
    const q=server?.quotes[p],change=q?.change
    const el=$('market'+p)
    el.hidden=!supported(p)
    el.setAttribute('aria-label',p+'/'+currency())
    el.classList.toggle('active',p===pair)
    el.setAttribute('aria-pressed',p===pair)
    html(el.id,`<span class="coinTop"><span>${coin(p)}${p}<span class="quote">/${currency()}</span></span>
      <span class="marketPercent ${color(change)}">${Number.isFinite(change)?icon(change<0?'ArrowDownRight':'ArrowUpRight')+signed(change)+'%':'—'}</span></span>
      <span class="coinBase"><strong>${val(p===pair?server?.guide?.current[4]??q?.price:q?.price,p)}</strong>${spark(server?.sparks[p],p,change)}</span>`)
  }
  const q=server?.quotes[pair],s=server?.signal,plan=server?.plan
  text('frameLabel',label(frame))
  if(iq()){
    chart.quote=q
    const places=digits(pair)+1
    text('price',fmt(q?.price,places))
    text('change',q?'ราคากลาง · '+time(q.time,'seconds'):'ราคากลาง')
    $('change').className=''
    text('iqAsk',fmt(q?.ask,places))
    text('iqBid',fmt(q?.bid,places))
    text('iqSpread',fmt(q?.ask-q?.bid,places))
  }else{
    text('price',val(server?.guide?.current[4]??q?.price))
    text('change',q?signed(q.change)+'% (24 ชม.)':'—')
    $('change').className=color(q?.change)
    text('high',val(q?.high));text('low',val(q?.low));text('volume',q?unit(q.volume):'—')
  }
  if(page!=='guide'&&q && chart.bars.length){
    const bar=chart.bars.at(-1)
    if(q.time>=bar[0] && q.time<bar[0]+(bar[0]-chart.bars.at(-2)[0])){
      bar[4]=q.price;bar[2]=Math.max(bar[2],q.price);bar[3]=Math.min(bar[3],q.price)
    }
  }
  redraw()
  if(page==='guide'){
    $('paperActive').hidden=!server?.paperActive
    if(server)$('logout').hidden=!server.canLogout
    connection()
    return
  }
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

  html('auto',bot?icon('Square')+'ปิดบอทเทรด':a.pos?icon('Inbox')+'ดูสถานะที่เปิดอยู่':icon('Play')+'เปิดบอทเทรด')
  $('auto').classList.toggle('danger',!!bot)
  $('auto').disabled=busy||(!bot&&!a.pos&&(!fresh(pair)||!s))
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
  const guiding=page==='guide',g=server?.guide
  const live=guiding?!!g&&!offline&&now()<g.endAt&&g.quoteAt!=null&&now()-g.quoteAt<=server.maxDelay:fresh(pair)
  const stale=offline||(guiding?server?.unavailable||!!g&&(now()>g.endAt+server.maxDelay||
    iq()&&now()-g.quoteAt>server.maxDelay):!!server?.quotes[pair]&&!live)
  document.body.classList.toggle('iqDelayed',!!(iq()&&stale))
  $('feed').classList.toggle('live',live)
  $('feed').classList.toggle('neutral',!!stale)
  html('feed',`<b class="dot"></b><span>${live?(iq()?'รับราคา IQ':'ข้อมูลสด'):stale?'ขาดการเชื่อมต่อ':'กำลังเชื่อมต่อ'}</span>`)
  if(guiding){
    text('emptyChart',iq()?(stale?'รอเชื่อมต่อ IQ Option อีกครั้ง':'กำลังรับราคาจาก IQ Option…'):'กำลังโหลดข้อมูลตลาด…')
    $('warning').hidden=!stale
    if(stale)text('warning','ข้อมูลล่าช้า · งดเข้าสถานะ')
    guide.draw(server,pair,offline)
    chart.levels=guide.chartLevels()
    redraw()
    return
  }
  const risk=server?.account.pos||server?.account.bot
  const riskDelay=risk&&!fresh(risk.pair)
  const delayed=stale||riskDelay||(!live&&performance.now()>14000)
  const noBars=live&&server&&!server.signal&&chart.bars.length&&now()-chart.bars.at(-1)[0]>(chart.bars.at(-1)[0]-chart.bars.at(-2)[0])+12
  $('warning').hidden=!(delayed||noBars)
  if(noBars)text('warning','แท่งราคาล่าช้า · กำลังรอสัญญาณรอบใหม่')
  if(delayed)text('warning',offline?'ขาดการเชื่อมต่อ · ยังยืนยันสถานะไม่ได้':
    `ราคา ${riskDelay?risk.pair:pair} ล่าช้า · พักคำสั่งของคู่นี้ชั่วคราว`)
  if(server)showActivity()
  if(!live){
    if(!server?.account.bot&&!server?.account.pos)$('auto').disabled=true
    $('manual').disabled=true
  }
}
function showActivity(){
  const v=focusView=describe(server,pair,frame,now(),offline)
  const active=v.mode==='holding'||v.style==='live'
  const state=$('botState'), activity=$('activity')
  state.className='status '+v.style
  html('botState','<b class="dot"></b>'+v.badge)
  text('botPair',v.symbol+' · '+label(v.interval))
  $('botPair').classList.toggle('different',v.symbol!==pair||v.interval!==frame)
  activity.dataset.mode=v.mode
  activity.classList.toggle('active',active)
  activity.classList.toggle('attention',v.style==='neutral')
  text('activityTitle',v.title)
  const hint=v.end?(v.mode==='holding'?'ครบเวลาถือใน':'ตรวจแท่งถัดไปใน'):''
  text('activityTime',v.counter)
  text('activityHint',v.end?(v.mode==='holding'?'เหลือ':'ตรวจใน'):'')
  $('activityTime').title=hint
  activity.setAttribute('aria-label',[v.title,v.reason,hint,v.counter,'ดูรายละเอียด'].filter(Boolean).join(' · '))
  text('activityReason',v.reason)
  html('activityIcon',icon(v.icon))
  $('botProgress').parentNode.hidden=!v.end
  $('botProgress').style.transform='scaleX('+v.progress+')'
  $('botPill').hidden=!v.bound&&v.mode!=='paused'
  html('botPill',icon('Bot')+'<span>'+v.symbol+' · '+v.title+'</span>')
  $('botPill').classList.toggle('neutral',v.style==='neutral')
  if(modal.open&&$('watchDetail'))updateMonitor(v)
}
function updateMonitor(v){
  // A ticking clock should not replace the rest of the open details panel.
  html('watchDetail',monitorDetail(v,server))
  if($('detailCountdown'))text('detailCountdown',v.counter)
}
function monitor(){
  if(!server)return
  showActivity()
  show('การทำงานของบอท','<div id="watchDetail"></div><button data-click="follow" class="subtle follow">'+icon('ChartCandlestick')+'ดูกราฟคู่เทรด</button>')
  updateMonitor(focusView)
}
function follow(){
  if(!server)return
  modal.close()
  choose(focusView.symbol,focusView.interval)
  if(page!=='trade')location.hash='trade'
}
function pager(domain,at,pages){
  if(pages<=1)return ''
  const nav=(delta,name,glyph)=>`<button data-list="${domain}" data-step="${delta}" aria-label="${name}" ${at+delta<0||at+delta>=pages?'disabled':''}>${icon(glyph)}</button>`
  return nav(-1,'ก่อนหน้า','ChevronLeft')+'<span>'+(at+1)+' / '+pages+'</span>'+nav(1,'ถัดไป','ChevronRight')
}
async function poll(){
  clearTimeout(pollTimer)
  const started=performance.now(),id=++stateTask,guiding=page==='guide'
  try{
    const {mode,phase,source}=guide.prefs
    const route=guiding?'guide?'+new URLSearchParams({pair,rev,frame,mode,phase,source}):`state?pair=${pair}&frame=${frame}&rev=${rev}`
    const sent=performance.now()
    if(document.hidden)return
    const data=await live(route,api)
    if(id!==stateTask)return
    const elapsed=(performance.now()-sent)/1000
    if(guiding&&elapsed>2)throw Error('ข้อมูลมาถึงช้าเกินไป')
    if(guiding&&((data.source??'binance')!==source||data.guide&&(data.guide.source??'binance')!==source))
      throw Error('แหล่งราคาไม่ตรงกับที่เลือก')
    offset=data.now+Math.max(0,elapsed-(data.processing||0))/2-Date.now()/1000;server=data;offline=false
    if(!iq())text('venue',data.browserSpot?'Binance Spot · ผ่านเบราว์เซอร์':'Binance Spot')
    if(data.guide){
      const g=data.guide
      chart.step=g.step
      if(g.bars){chart.bars=g.bars;rev=g.revision??g.asof}
      else if(chart.bars.length)chart.bars[chart.bars.length-1]=g.current
    }
    if(data.bars){chart.bars=data.bars;rev=data.revision}
    render()
  }catch(e){
    if(id===stateTask){offline=true;connection();console.error(e)}
  }finally{
    const delay=guiding?Math.max(200,1000-(performance.now()-started)):3000
    if(id===stateTask&&!document.hidden)pollTimer=setTimeout(poll,delay)
  }
}
function ledger(){
  document.querySelectorAll('[data-tab]').forEach(b=>b.classList.toggle('active',b.dataset.tab===tab))
  if(!server?.account)return
  const a=server.account,p=a.pos
  if(tab==='open'){
    const metric=(k,v,cls='')=>`<div><small>${k}</small><strong class="${cls}">${v}</strong></div>`
    if(!p)html('ledger',`<div class="overview">
      <div class="noPosition">${icon('Inbox')}<span>ยังไม่มีสถานะเปิด</span></div>
      ${metric('เงินพร้อมใช้',fmt(a.cash)+' <em>USDT</em>')}
      ${metric('ปิดวันนี้',a.closedToday+' ครั้ง')}
      ${metric('กำไรวันนี้',signed(a.today,3)+' <em>USDT</em>',color(a.today))}
      </div>`)
    else html('ledger',`<div class="order">
      ${metric((p.source==='bot'?'บอท':'ซื้อเอง')+' · '+time(p.opened),p.pair+'/USDT')}
      ${metric('ราคาเข้า',val(p.entry,p.pair))}
      ${metric('TP / SL','<span class="up">'+val(p.tp,p.pair)+'</span> / <span class="down">'+val(p.sl,p.pair)+'</span>')}
      ${metric('สุทธิ (USDT)',signed(a.unrealized,3),color(a.unrealized))}
      <button class="outline" data-click="sell" ${fresh(p.pair)?'':'disabled'}>ปิดสถานะ</button></div>`)
  }else{
    const isLog=tab==='log'
    const rows=isLog?a.logs:a.trades
    const pages=Math.ceil(rows.length/ledgerRows)
    ledgerPage=Math.max(0,Math.min(pages-1,ledgerPage))
    const items=rows.slice(ledgerRows*ledgerPage,ledgerRows*(ledgerPage+1))
    const lines=items.map((x,i)=>`<button class="record" data-record="${i+ledgerPage*ledgerRows}"><time>${time(isLog?x.time:x.closed,'full')}</time>${
      isLog?'<span>'+esc(x.text)+'</span>':
      '<strong>'+x.pair+'/USDT</strong><span class="wideText">'+val(x.entry,x.pair)+' → '+val(x.exit,x.pair)+'</span><span>'+reason[x.reason]+'</span><b class="'+color(x.pnl)+'">'+signed(x.pnl,3)+'</b>'
    }</button>`).join('')
    html('ledger',items.length?`<div class="records"><div class="rows">${lines}</div><div class="pager">${pager('ledger',ledgerPage,pages)}</div></div>`:
      empty(isLog?'ยังไม่มีบันทึกการทำงาน':'ยังไม่มีประวัติการเทรด',isLog?'ScrollText':'History'))
  }
  if(modal.open&&$('liftedLedger'))html('liftedLedger',$('ledger').innerHTML)
}
function selectTab(next){
  ledgerPage=0;tab=next;ledger()
  if(compactLedger()){
    show(({open:'สถานะที่เปิด',history:'ประวัติการเทรด',log:'บันทึกบอท'})[next],'<div id="liftedLedger">'+$('ledger').innerHTML+'</div>')
  }
}
function record(index){
  const a=server.account
  if(tab==='log'){
    const l=a.logs[index]
    if(l)show('บันทึกบอท',row('เวลา',time(l.time,'full'))+'<p>'+esc(l.text)+'</p>')
  }else{
    const t=a.trades[index]
    if(t)show(t.pair+'/USDT · '+reason[t.reason],tradeDetails(t))
  }
}
function tradeDetails(t){
  return row('เปิดเมื่อ',time(t.opened,'full'))+row('ปิดเมื่อ',time(t.closed,'full'))+
      row('ราคาเข้า',val(t.entry,t.pair))+row('ราคาออก',val(t.exit,t.pair))+row('ค่าธรรมเนียม',fmt(t.fees,3)+' USDT')+
      row('กำไรสุทธิ',signed(t.pnl,3)+' USDT',color(t.pnl))
}
function testTrades(at=0){
  if(!backResult?.trades.length)return
  const list=backResult.trades
  testPage=Math.max(0,Math.min(at,list.length-1))
  const t=list[testPage]
  show('รายการทดสอบย้อนหลัง',
    '<div class="notice">'+coin(t.pair)+t.pair+'/USDT · '+label(t.frame)+' · '+reason[t.reason]+'</div>'+
    tradeDetails(t)+'<div class="pager">'+pager('test',testPage,list.length)+'</div>')
}
function method(){
  if(!backResult)return
  show('วิธีทดสอบย้อนหลัง','<p>'+methodText(backResult)+'</p>')
}
function methodText(r){
  return `ทดสอบทีละแท่งโดยใช้เฉพาะข้อมูลก่อนหน้า เข้าแท่งถัดไปด้วยเงิน ${amount(r.config.amount)} ต่อครั้ง ค่าธรรมเนียม 0.10% ความคลาดเคลื่อนราคา 0.02% และครึ่งสเปรด 0.01% ต่อฝั่ง ถ้าแตะ TP และ SL ในแท่งเดียวกันจะนับ SL ก่อน ผลย้อนหลังไม่รับประกันผลในอนาคต`
}
function show(title,content){
  text('modalTitle',title)
  html('body',content)
  if(!modal.open)modal.showModal()
  modal.scrollTop=0
}
function wallet(){
  const a=server.account
  show('พอร์ตเงินจำลอง',`<div class="pane"><div class="balance"><small>มูลค่าพอร์ตโดยประมาณ</small><h1>${amount(a.equity)}</h1></div>
    ${row('เงินเริ่มต้น',amount(server.initial))}${row('เงินพร้อมใช้',amount(a.cash))}
    ${row('กำไรขาดทุนวันนี้',signed(a.today,3)+' USDT',color(a.today))}
    ${row('กำไรขาดทุนรวม',signed(a.equity-server.initial,3)+' USDT',color(a.equity-server.initial))}
    ${row('รายการที่ปิดแล้ว',a.total+' ครั้ง')}
    </div><div class="pane"><p>กำไรสุทธิรวมค่าธรรมเนียมและมูลค่าที่คาดว่าจะได้รับหากขายตอนนี้ เริ่มนับวันใหม่เวลา 00:00 น. ตามเวลาไทย</p>
    <div class="transfers">
      <a class="subtle" href="/api/backup" download>สำรองพอร์ต</a>
      <button class="subtle" data-click="importFile" ${a.pos||a.bot||a.total||a.logs.length?'disabled':''}>กู้คืนจากไฟล์</button>
      <input type="file" id="snapshot" accept=".json,application/json" hidden>
    </div>
    <p class="transferNote">เก็บไฟล์ JSON ไว้ย้ายเครื่อง กู้คืนได้เฉพาะพอร์ตใหม่</p>
    <button class="resetBtn" data-click="reset" ${a.pos||a.bot?'disabled':''}>${icon('RotateCcw')}รีเซ็ตพอร์ตจำลอง</button></div>`)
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
    <div class="pane"><div class="notice ${sides[s.side][1]}">${icon('Sparkles')} ${sides[s.side][0]} · ${s.score} / 100</div>
    <p>k-NN เทียบข้อมูลย้อนหลัง 356 ชุด พบว่าราคาสูงขึ้นใน 5 แท่งถัดไป ${s.wins} จาก ${s.count} รูปแบบที่ใกล้เคียงที่สุด</p>
    ${row('แนวโน้ม EMA 9 / 21',s.fast>s.slow?'ขาขึ้น':s.fast<s.slow?'ขาลง':'ทรงตัว',color(s.fast-s.slow))}
    ${row('EMA 9 · EMA 21',val(s.fast)+' · '+val(s.slow))}
    ${row('RSI 14',fmt(s.rsi))}${row('ปริมาณเทียบค่าเฉลี่ย 20 แท่ง',fmt(s.volume)+' เท่า')}
    ${row('แท่งล่าสุดปิดเมื่อ',time(s.asof,'full')+' น.')}
    </div><div class="pane"><p>คะแนนทิศทางมาจากราคาและปริมาณซื้อขาย 60% แนวโน้ม EMA 24% และ RSI 16% คะแนนนี้ไม่ได้บอกโอกาสทำกำไร</p>
    ${breakeven()}
    <h3>เงื่อนไขของบอท</h3>
    <p>ซื้อเมื่อคะแนน ≥ ${server.buy}, EMA 9 สูงกว่า EMA 21 และ RSI อยู่ที่ 50–75 ขายเมื่อคะแนน ≤ ${server.sell}, ครบเวลา 5 แท่ง หรือถึง TP / SL บอทไม่เปิดชอร์ต ข่าวใช้ประกอบการอ่านเท่านั้น</p>
    <button class="subtle" data-click="goTest">${icon('FlaskConical')}ทดสอบย้อนหลัง</button></div>`:empty('รอข้อมูลแท่งราคาล่าสุด','Clock'))
}
function confirm(op){
  const {account:a,plan:m}=server,p=a.pos,c=a.config
  const start=op==='start',buy=op==='buy',sell=op==='sell'
  confirmData={action:op,pair:sell?p.pair:pair,frame,config:c,opened:p?.opened}
  const titles={buy:'ซื้อจำลอง',sell:'ปิดสถานะจำลอง',start:'เปิดบอทเทรด',reset:'รีเซ็ตพอร์ตจำลอง'}
  const buttons={buy:'ยืนยันซื้อ',sell:'ยืนยันปิดสถานะ',start:'ยืนยันเปิดบอท',reset:'ลบข้อมูลและรีเซ็ต'}
  let detail=''
  if(start||buy){
    detail=`<div class="pane"><div class="notice">${coin(pair)}${pair}/USDT · ${label(frame)} · เงินจำลอง</div>
      ${row('เงินต่อออเดอร์',amount(c.amount))}
      ${buy?row('ราคาซื้อโดยประมาณ',val(m.entry)+' USDT'):row('กลยุทธ์','AI Scalping')}
      ${row('ทำกำไร / ตัดขาดทุน','+'+pct(c.tp)+' / −'+pct(c.sl))}
      ${row('ขาดทุนสูงสุดต่อวัน',amount(c.limit))}
      </div><div class="pane">${breakeven()}
      <p>${start?'บอทจะรอสัญญาณซื้อจากแท่งที่ปิดแล้ว เปิดครั้งละ 1 สถานะ และปิดเมื่อถึง TP / SL มีสัญญาณขาย หรือครบเวลา 5 แท่ง การเปลี่ยนกราฟจะไม่เปลี่ยนคู่ของบอท':'ซื้อที่ราคาเสนอขายล่าสุด รวมค่าธรรมเนียมในวงเงิน สถานะที่ซื้อเองจะปิดเมื่อแตะ TP / SL ถึงขีดจำกัดรายวัน หรือคุณปิดเอง'}</p>
      <p>ตรวจราคาเฉพาะเมื่อเปิดดูเว็บ หากซ่อนหรือปิดทุกจอ บอท Spot จะพักและอาจพลาดจุดออก เปิดจออีกครั้งเพื่อให้บอททำงานต่อ</p>`
  }else if(sell){
    detail=row('สถานะ',p.pair+'/USDT')+row('กำไรสุทธิโดยประมาณ',signed(a.unrealized,3)+' USDT',color(a.unrealized))+
      '<p>ขายทั้งหมดที่ราคาเสนอซื้อล่าสุด รวมค่าธรรมเนียมแล้ว '+(a.bot?'บอทยังทำงานและอาจซื้อใหม่ในแท่งถัดไป':'')+'</p>'
  }else detail='<p>ประวัติการเทรด บันทึกบอท และการตั้งค่าจะถูกลบทั้งหมด เงินจำลองจะกลับเป็น 10,000 USDT การดำเนินการนี้ย้อนกลับไม่ได้</p>'
  show(titles[op],detail+`<div class="actions"><button class="subtle" data-click="dismiss">ยกเลิก</button><button class="primary ${start||buy?'':'danger'}" data-click="confirm">${buttons[op]}</button></div>${start||buy?'</div>':''}`)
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
    ledgerPage=0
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
    html('results','<div class="card testIntro">'+empty('เลือกคู่เทรดและช่วงเวลา แล้วกดเริ่มทดสอบ','FlaskConical')+'</div>')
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
      <div class="testActions"><p>${methodText(r)}</p>
        <button class="subtle" data-click="method">${icon('Info')}วิธีทดสอบ</button>
        <button class="outline" data-click="testTrades" ${trades.length?'':'disabled'}>${icon('History')}รายการเทรด (${trades.length})</button>
      </div>
    </div>`)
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
  const selected=stories.filter(s=>filter==='ทุกข่าว'||s.coins.includes(filter))
  const pages=Math.ceil(selected.length/newsRows)
  newsPage=Math.max(0,Math.min(newsPage,pages-1))
  const list=selected.slice(newsPage*newsRows,(newsPage+1)*newsRows)
  html('newsPages',pager('news',newsPage,pages))
  html('headlines',list.length?list.map(s=>`<a class="story" href="${esc(s.url)}" target="_blank" rel="noopener noreferrer">
    <span class="newsIcon">${s.coins.length?coin(s.coins[0]):icon('Newspaper')}</span>
    <div><div class="storyByline">${esc(s.source)} <span>·</span> ${time(s.time,'full')} น. <span class="${color(s.tone)}">${s.tone>0?'เชิงบวก':s.tone<0?'เชิงลบ':'เป็นกลาง'}</span></div>
    <h3>${esc(s.title)}</h3></div>${icon('ExternalLink')}</a>`).join(''):empty(stories.length?'ยังไม่มีข่าวของเหรียญนี้':newsDelayed?'ข่าวยังไม่พร้อม ระบบจะตรวจสอบอีกครั้งในไม่กี่นาที':'กำลังโหลดข่าวตลาด…','Newspaper'))
}
async function getNews(manual=false){
  if(document.hidden)return
  try{
    const d=await api('news')
    stories=d.items
    newsDelayed=d.delayed
    text('newsTime',(d.time&&stories.length?(d.delayed?'ข่าวที่บันทึกไว้จาก ':'ข้อมูลจาก ')+stories[0].source+' เมื่อ '+time(d.time,'full')+' น.':d.delayed?'แหล่งข่าวไม่พร้อมใช้งาน':'กำลังโหลดข่าวตลาด…')+' · ประเมินโทนจากคำในหัวข้อเท่านั้น ไม่มีผลต่อคำสั่งของบอท')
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
  $('expand').setAttribute('aria-label',$('expand').title)
  redraw()
}
async function logout(){
  $('logout').disabled=true
  try{
    clearTimeout(pollTimer)
    ++stateTask
    await api('logout',{})
    guide.clear()
    location.replace('/login')
  }catch{
    $('logout').disabled=false
    toast('ออกจากระบบไม่ได้ โปรดตรวจสอบการเชื่อมต่อแล้วลองอีกครั้ง')
    poll()
  }
}
const actions={
  ...guide.actions,
  logout,follow,monitor,method,testTrades,
  settings,wallet,importFile,analysis,run,restore:reset,expand,in:()=>zoom(2),out:()=>zoom(-2),
  auto:()=>{
    if(server.account.bot)return action({action:'stop',pair,frame})
    if(server.account.pos){
      selectTab('open')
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
  if(d.pair){
    if(page==='guide'&&d.pair!==pair&&guide.locked())return
    choose(d.pair,frame)
  }
  else if(d.mode&&el.closest('.guideModes')){
    if(guide.prefs.mode!==d.mode)guide.changeMode(d.mode)
  }
  else if(d.frame&&page==='guide'){
    if(frame!==d.frame)guide.changeFrame(d.frame)
  }
  else if(d.frame)choose(pair,d.frame)
  else if(d.tab)selectTab(d.tab)
  else if(d.record!=null)record(+d.record)
  else if(d.list==='ledger'){ledgerPage+=Number(d.step);ledger()}
  else if(d.list==='test')testTrades(testPage+Number(d.step))
  else if(d.list==='news'){newsPage+=Number(d.step);renderNews()}
  else if(d.menu)$(d.menu).hidden=!$(d.menu).hidden
  else if(d.ind){chart[d.ind]=!chart[d.ind];menus();redraw()}
  else if(d.style){chart.style=d.style;menus();redraw()}
  else if(d.filter){filter=d.filter;newsPage=0;renderNews()}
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
window.addEventListener('offline',()=>{offline=true;connection()})
document.addEventListener('visibilitychange',()=>{
  if(page==='guide'){offline=true;connection()}
  if(document.hidden){++stateTask;clearTimeout(pollTimer)}
  else{poll();if(page==='news')getNews()}
})
// Use the actual panel sizes, including dynamic browser bars, for paging.
const layoutObserver=new ResizeObserver(entries=>{
  for(const entry of entries){
    const {height,width}=entry.contentRect
    if(entry.target===$('headlines')&&height){
      newsRows=Math.max(1,Math.floor(height/(width<560?91:88)))
      renderNews()
    }else if(entry.target===$('ledger')){
      ledgerRows=height?Math.max(1,Math.floor((height-6)/(width<560?37:32))):1
      ledger()
    }
  }
})
layoutObserver.observe($('ledger'))
layoutObserver.observe($('headlines'))
setInterval(connection,1000)
render()
navigate()
if(page!=='guide')poll()
