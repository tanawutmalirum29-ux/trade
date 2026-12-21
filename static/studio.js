import {archive} from './archive.js'
import {live} from './live.js'
import {$,icon,coin,fmt,digits,time,signed} from './visual.js'
import {chart,redraw,reset} from './chart.js'
import {availability,move,exitPrice} from './position.js'
import {Study,confirmed,methods} from './study.js'
import {Receiver} from './wut/receiver.js'
import {scanner} from './wut/scan.js'
import {drawQR} from './wut/qr-encode.js'
import {connectPractice,STUDY_MIN} from './practice.js'

const text=(id,value)=>{const el=$(id);if(el.textContent!==String(value))el.textContent=value}
const esc=v=>String(v).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;')
const clock=t=>Number.isFinite(t)&&Math.abs(t)<8e12?time(t,'seconds'):'—'
const modal=$('modal')
const names={quick:'เก็บสั้น',trend:'ตามเทรนด์',ai:'กฎ + RunPod'}
const dir={up:'ซื้อ',down:'ขาย',wait:'รอ',none:'ไม่มีสถานะ'}
const exits={target:'ถึงเป้า',stop:'ตัดขาดทุน',trail:'หยุดตามราคา',model:'กลับทิศ',trend:'กลับเทรนด์',timeout:'ครบ 5 แท่ง',ai:'AI ให้ปิด'}
const storage='pulse.study.1'
let pair='BTC',source='perp',frame='10s',mode='quick',phase=0,offset=0,rev=0,task=0,timer
let g=null,offline=false,ai=null,version=0,busy=false,lastRequest='',apiError='',lastMessage='',paused=false
let model={},studying=false,phone=false,screenRequired=false,crop=null,frameTime=0
let demo=null,lockRelease,armAt=0,toastTimer,mod=0,cleanup,voices=false,readBar='',lab=false
const now=()=>Date.now()/1000+offset
const price=n=>fmt(n,digits(pair)+1)
const key=()=>[source,pair,frame,'+'+phase,mode,model.model||'rules',crop?'vision':'text'].join('/')
const connected=()=>!!model.connected
const hasFrame=()=>!!frameTime&&!$('screen').hidden&&performance.now()-frameTime<4000
const ready=()=>!document.hidden&&!offline&&!availability(g,now(),4,false)&&(!screenRequired||hasFrame())
const currentAI=()=>ai&&g?.asof===ai.asof&&now()<ai.until&&ai.model===model.model?ai:null

function toast(s){
  text('toast',s);$('toast').hidden=false
  clearTimeout(toastTimer);toastTimer=setTimeout(()=>$('toast').hidden=true,4200)
}
function choosePage(page){
  lab=page==='lab'
  $('lab').hidden=!lab;$('desk').hidden=lab
  receiver.resumeIfWatching()
  document.querySelectorAll('[data-page]').forEach(b=>b.setAttribute('aria-pressed',String(b.dataset.page===page)))
  if(lab)renderResults()
  else redraw()
}
function closeModal(){
  mod++
  const stop=cleanup
  cleanup=null;stop?.()
  modal.close()
  $('body').replaceChildren()
}
function show(title,body){
  closeModal()
  text('title',title);text('error','')
  $('body').innerHTML=body
  modal.showModal()
  return mod
}
function error(e){text('error',e.message||'ดำเนินการไม่สำเร็จ')}
function working(el,action){
  const n=mod
  el.disabled=true
  Promise.resolve().then(action).catch(e=>{if(n===mod)error(e)}).finally(()=>el.disabled=false)
}
async function request(path,data){
  const response=await fetch('/api/'+path,{cache:'no-store',credentials:'same-origin',signal:AbortSignal.timeout(data?44000:9000),
    ...(data?{method:'POST',headers:{'X-Pulse':'paper','Content-Type':'application/json'},body:JSON.stringify(data)}:{})})
  if(response.status===401){pauseAll();location.reload();throw Error('เข้าสู่ระบบอีกครั้ง')}
  const result=await response.json()
  if(!response.ok)throw Object.assign(Error(typeof result.detail==='string'?result.detail:'คำขอไม่สำเร็จ'),{status:response.status})
  return result
}
function records(){
  try{
    const data=JSON.parse(localStorage.getItem(storage)||'[]')
    return Array.isArray(data)?data.filter(r=>r&&methods.includes(r.strategy)&&typeof r.key==='string'&&Number.isFinite(r.at)).slice(-1800):[]
  }catch{return []}
}
let syncStudy
const study=new Study(records(),rows=>{
  try{localStorage.setItem(storage,JSON.stringify(rows))}
  catch{text('saveStatus','เครื่องนี้บันทึกถาวรไม่ได้ ส่งออก JSON ก่อนปิดหน้า')}
  if(lab)renderResults()
  syncStudy?.()
})
study.interrupt()
syncStudy=archive(study,request,msg=>text('saveStatus',msg),()=>{if(lab)renderResults()})
function resultNote(s){
  const n=s.observations
  return 'AI ศึกษาครบ '+n+' รอบ · '+(n<STUDY_MIN?'รออีก '+(STUDY_MIN-n)+' รอบก่อนเปิดใช้ Demo':'ถึงเกณฑ์จำนวนรอบทดลองแล้ว')
}
function renderResults(){
  const stats=study.summary(key()),rows=study.records.filter(r=>r.key===key).slice(-90).reverse()
  $('metrics').innerHTML=stats.map(s=>'<tr><td>'+names[s.strategy]+'</td><td>'+s.observations+'</td><td>'+s.skipped+
    '</td><td>'+s.late+'</td><td>'+s.n+'</td><td>'+(s.n?fmt(s.wins*100/s.n,1)+'%':'—')+'</td><td>'+
    (s.n?signed(s.net/s.n,3)+'%':'—')+'</td><td>'+(s.n?fmt(s.maxDrawdown,3):'—')+'</td></tr>').join('')
  const enough=stats.filter(s=>s.n>=20)
  const best=enough.sort((a,b)=>b.net/b.n-a.net/a.n)[0]
  text('takeaway',resultNote(stats[2])+'. '+(enough.length===3?
    'ผลเฉลี่ยสูงสุดในช่วงนี้คือ '+names[best.strategy]+' ตรวจผลกับข้อมูลชุดถัดไปก่อนใช้จริง':
    'ยังสรุปไม่ได้จนแต่ละวิธีมีดีลปิดอย่างน้อย 20 ครั้ง จำนวนรอบไม่ได้รับรองกำไร'))
  const horizon=(r,h)=>r[h]?(r.side==='wait'?signed(r[h].up,3)+' / '+signed(r[h].down,3):signed(r[h][r.side],3)):'—'
  $('history').innerHTML=rows.map((r,i)=>'<tr><td><button data-row="'+i+'">'+clock(r.at)+'</button></td><td>'+names[r.strategy]+
    '</td><td>'+esc(dir[r.side]||'—')+'</td>'+[1,3,5].map(h=>'<td>'+horizon(r,h)+'</td>').join('')+
    '<td>'+(r.interrupted?'ขาดช่วง':r.exit?signed(r.exit.net,3)+'%':r.trade?'เฝ้าจุดปิด':r.late?'ช้า':'ข้าม')+'</td></tr>').join('')||
    '<tr><td colspan="7">ยังไม่มีข้อมูล กดเริ่มศึกษาแล้วรอแท่งปิด</td></tr>'
  $('history').onclick=e=>{
    const row=rows[e.target.closest('tr')?.querySelector('[data-row]')?.dataset.row]
    if(!row)return
    show('บันทึก · '+names[row.strategy]+' · '+clock(row.at),
      '<p>'+esc(row.key)+'</p><strong>'+esc(dir[row.side])+' · Ask '+price(row.ask)+' / Bid '+price(row.bid)+'</strong>'+
      '<p>สเปรด '+price(row.ask-row.bid)+' · RSI '+fmt(row.rsi,1)+' · เริ่มดู '+clock(row.seen)+' น.</p>'+
      (row.model?'<p>'+esc(row.model)+' · ตอบใน '+fmt(row.latency)+' วินาที · เสนอ '+esc(dir[row.proposal])+'</p>':'')+
      ['reason','risk','news'].map(k=>row[k]?'<p>'+esc(row[k])+'</p>':'').join('')+
      (row.trade?'<div class="tip">เปิดจำลอง '+price(row.trade.entry)+(row.exit?' · ปิด '+price(row.exit.price)+' · '+esc(exits[row.exit.reason])+' · '+signed(row.exit.net,3)+'%':'')+'</div>':''))
  }
}
$('export').onclick=()=>{
  const a=document.createElement('a')
  a.href=URL.createObjectURL(new Blob([JSON.stringify({version:1,records:study.records})],{type:'application/json'}))
  a.download='PulseTrade-study-'+Date.now()+'.json';a.click();setTimeout(()=>URL.revokeObjectURL(a.href),3000)
}
function notice(msg){
  text('orderStatus',msg)
  for(const el of document.querySelectorAll('.filters button,.filters select,#align,#modelBtn,#wutBtn,#vision,#joinPhone'))
    el.disabled=!!demo?.plan
  if(!demo?.plan&&lockRelease){lockRelease();lockRelease=null}
  $('stopDemo').hidden=$('labLive').hidden=!demo?.plan
  text('labOrder',msg)
  text('demoBadge',demo?.plan?'Demo ทำงานอยู่':demo?'เชื่อม Demo แล้ว':'บัญชีฝึกหัด IQ')
}
function resetAI(){
  ++version;ai=null;busy=false;lastRequest='';apiError='';lastMessage='';readBar='';lastExit=null
}
function interrupt(msg){
  resetAI();study.interrupt()
  if(demo?.plan)demo.halt(msg)
}
function toggleStudy(on){
  if(!on)interrupt('หยุดศึกษาแล้ว')
  studying=on
  receiver.resumeIfWatching()
  $('studyBtn').className=on?'danger':'primary'
  $('studyBtn').innerHTML=icon(on?'Pause':'Play')+(on?'พักการศึกษา':'เริ่มศึกษา')
  if(on){
    paused=false
    toast(connected()?'เริ่มศึกษา · RunPod จะเรียกเก็บค่าใช้บริการตามแผนของคุณ':'กำลังศึกษาด้วยกฎราคา · เชื่อม RunPod เพื่อเพิ่ม AI')
    process()
  }
  render()
}
function setModel(profile){
  interrupt('เปลี่ยนโมเดลแล้ว')
  if(model.connection!==profile.connection){
    crop=null
    $('vision').classList.remove('soft')
  }
  model=profile
  $('modelBtn').classList.toggle('online',connected())
  text('modelBadge',connected()?'RunPod พร้อม':'ต่อ RunPod')
  if(lab)renderResults()
  if(studying)toggleStudy(false)
}
function qr(title,value,note,ttl=0){
  const n=show(title,'<canvas id="showQR" aria-label="QR สำหรับสแกน"></canvas><p>'+esc(note)+'</p><strong id="qrTime" class="teal"></strong>')
  drawQR($('showQR'),value)
  if(ttl){
    const end=Date.now()+ttl*1000
    const tick=()=>{
      if(n!==mod)return
      const left=Math.ceil((end-Date.now())/1000)
      if(left<=0){closeModal();toast('QR หมดอายุแล้ว');return}
      text('qrTime','ใช้ครั้งเดียว · เหลือ '+left+' วินาที')
    }
    tick();const interval=setInterval(tick,500);cleanup=()=>clearInterval(interval)
  }
}
$('sharePage').onclick=()=>qr('เปิดจอ AI บน iPad',location.origin+'/studio','ใช้กล้อง iPad สแกนเพื่อเปิดหน้านี้ ต้องเข้าสู่ระบบแยกบนเครื่องรับ')
function scan(title,description,receive){
  const n=show(title,'<p>'+description+'</p><video id="camera" autoplay playsinline muted hidden></video>'+
    '<div class="row"><button id="cameraOn" class="primary">เปิดกล้อง</button><button id="upload" class="outline">เลือกภาพ QR</button></div>'+
    '<input hidden type="file" id="image" accept="image/png,image/jpeg,image/webp"><small>อ่าน QR ในเครื่อง · ไม่ส่งภาพ QR ไปวิเคราะห์</small>')
  let reader
  const start=()=>{
    reader?.stop()
    reader=scanner($('camera'),async code=>{
      if(n!==mod)return
      text('error','กำลังตรวจสอบ…')
      $('cameraOn').disabled=$('upload').disabled=true
      try{await receive(code,n)}catch(e){if(n===mod){error(e);$('cameraOn').disabled=$('upload').disabled=false}}
    },msg=>{if(n===mod)text('error',msg)})
    text('error','')
    return reader
  }
  $('cameraOn').onclick=()=>start().camera()
  $('upload').onclick=()=>$('image').click()
  $('image').onchange=e=>{if(e.target.files[0])start().image(e.target.files[0]);e.target.value=''}
  cleanup=()=>reader?.stop()
}
function modelDialog(preset){
  const n=show('เชื่อม AI บน RunPod',
    (connected()?'<div class="tip">โมเดล '+esc(model.model)+'</div><div class="row"><button class="primary" id="inviteAI">แสดง QR ของ AI</button><button id="testAI" class="outline">ทดสอบ</button></div>':'')+
    '<button class="soft" id="pairAI">'+icon('ScanLine')+'สแกน QR ของ RunPod</button>'+
    '<p>ครั้งแรกให้ใช้ปลายทางแบบ OpenAI ของ Pod หรือ Serverless แล้วแสดง QR เพื่อเชื่อมเครื่องอื่นที่ล็อกอินอยู่</p>'+
    '<details><summary>สร้าง QR ในเครื่อง RunPod</summary><p>ดาวน์โหลด <a href="https://github.com/tanawutmalirum29-ux/trade/blob/main/runpod_qr.py" target="_blank" rel="noreferrer">runpod_qr.py</a> ไว้บน Pod แล้วรันสองคำสั่งนี้โดยเปลี่ยน MODEL เป็นชื่อโมเดลจริง</p>'+
    '<code>python -m pip install "qrcode[pil]"</code><br><code>python runpod_qr.py --model MODEL --port 8000</code><p>สแกนไฟล์ pulsetrade-pod.png แล้วตรวจ URL ให้ตรงกับ Pod ของคุณก่อนกรอก API Key</p></details>'+
    '<form id="cfg" autocomplete="off"><label>Base URL<input type="url" name="url" placeholder="https://…-8000.proxy.runpod.net/v1" required></label>'+
    '<label>ชื่อโมเดล<input name="model" placeholder="ชื่อที่ให้บริการใน /v1/models" required maxlength="160"></label>'+
    '<label>API Key<input type="password" name="key" required autocomplete="off"></label>'+
    '<small>กุญแจอยู่ฝั่งเซิร์ฟเวอร์สูงสุด 12 ชั่วโมง การทดสอบจะเรียก API หนึ่งครั้ง เมื่อเริ่มศึกษาอาจเรียกทุกแท่งและมีค่าใช้จ่าย</small>'+
    '<button class="primary">ทดสอบและเชื่อมต่อ</button></form>'+
    (connected()&&!model.configured?'<button class="danger" id="forgetAI">ตัดการเชื่อมต่อเครื่องนี้</button>':''))
  if(preset){
    $('cfg').elements.url.value=preset.url
    $('cfg').elements.model.value=preset.model
  }
  $('cfg').onsubmit=e=>{
    e.preventDefault()
    const fields=Object.fromEntries(new FormData(e.target))
    e.target.elements.key.value=''
    text('error','กำลังทดสอบ…')
    working(e.submitter||e.target.querySelector('button'),async()=>{
      const res=await request('studio/model',fields)
      setModel(res)
      if(mod===n){modelDialog();toast('เชื่อม RunPod แล้ว')}
    })
  }
  $('pairAI').onclick=()=>scan('สแกน QR ของ AI','แสดง QR จากเครื่องที่ตั้งค่า RunPod แล้ว สแกนด้วยกล้องหรือเลือกภาพ QR จาก Pod',async(code,id)=>{
    if(code.startsWith('PULSEPOD1.')){
      const data=JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(code.slice(10).replace(/-/g,'+').replace(/_/g,'/')),c=>c.charCodeAt(0))))
      if(typeof data.model!=='string'||typeof data.url!=='string')throw Error('QR ไม่ถูกต้อง')
      modelDialog(data);text('error','ตรวจชื่อ Pod ให้ตรงกับของคุณก่อนกรอก API Key');return
    }
    if(!code.startsWith('PULSEAI1.'))throw Error('โปรดใช้ QR จากหน้า RunPod')
    const res=await request('studio/model',{op:'pair',code})
    setModel(res)
    if(mod===id){closeModal();toast('เชื่อมต่อ '+res.model+' แล้ว')}
  })
  if(!connected())return
  $('inviteAI').onclick=e=>working(e.currentTarget,async()=>{
    const res=await request('studio/model',{op:'invite'})
    if(n===mod)qr('จับคู่ AI กับ iPad',res.code,'ในหน้าจอ AI ของเครื่องรับ เปิด RunPod แล้วเลือกสแกน QR ของ RunPod เก็บ QR นี้ไว้เป็นส่วนตัว',res.ttl)
  })
  $('testAI').onclick=e=>working(e.currentTarget,async()=>{
    const res=await request('studio/model',{op:'test'})
    if(n===mod)text('error','ทดสอบสำเร็จ · '+res.model)
  })
  if($('forgetAI'))$('forgetAI').onclick=e=>working(e.currentTarget,async()=>{
    setModel(await request('studio/model',{op:'disconnect'}));closeModal()
  })
}
$('modelBtn').onclick=()=>modelDialog()

function displayPhone(show){
  phone=show
  receiver.resumeIfWatching()
  $('phone').hidden=!show;$('plot').hidden=show
  $('chartTab').setAttribute('aria-pressed',String(!show))
  $('phoneTab').setAttribute('aria-pressed',String(show))
  $('vision').hidden=!hasFrame()
  text('wutLabel',receiver.streaming||receiver.pulse?'จัดการจอ':receiver.paired?'เลือกแอป':'สแกน QR จอ')
  if(!show){$('phone').classList.remove('expanded');redraw()}
}
let latest=null
function clearImage(msg){
  if(latest||crop){
    interrupt('ภาพขาดช่วง · ตรวจแอป IQ')
    if(crop&&studying)toggleStudy(false)
  }
  crop=null;frameTime=0;latest=null
  $('vision').classList.remove('soft')
  $('screen').hidden=$('expand').hidden=true
  $('screen').removeAttribute('src');$('noImage').hidden=false
  $('phone').classList.remove('expanded')
  text('wutStatus',msg||'แชร์หน้าต่าง IQ Option จาก Android')
  if($('crop'))closeModal()
  displayPhone(phone)
}
const receiver=new Receiver({
  watching:()=>studying||(!lab&&phone),
  frame(img,start){
    if(crop&&(img.naturalWidth!==crop.w||img.naturalHeight!==crop.h)){
      clearImage('ขนาดภาพเปลี่ยน');toast('เลือกกรอบใหม่ก่อนเปิดอ่านภาพ')
    }
    latest=img;frameTime=start
    $('screen').src=img.src
    $('screen').hidden=$('expand').hidden=$('vision').hidden=false
    $('noImage').hidden=true
  },
  status:msg=>text('wutStatus',msg),expired:clearImage
})
function scanPhone(){
  scan('สแกนจอ Android','เปิด Pulse IQ Share บน Android 14 ขึ้นไป เข้าระบบด้วยรหัสเว็บ แล้วสแกน QR ที่มือถือแสดง<br><a href="/PulseIQShare.apk" download>ดาวน์โหลด Pulse IQ Share สำหรับ Android</a>',async(code,id)=>{
    if(!/^(PULSEIQ1|WUT2)\./.test(code))throw Error('โปรดใช้ QR จับคู่จอ Android')
    if(await receiver.pair(code)&&id===mod)manageWut()
  })
}
function manageWut(){
  if(!receiver.paired&&!screenRequired)return scanPhone()
  if(receiver.pulse){
    const n=show('Pulse IQ Share · Android',
      '<p>กดเริ่มแชร์บนมือถือ เลือกแชร์แอปเดียว แล้วเลือก IQ Option เปิดแอปไว้ด้านหน้า</p>'+
      '<button class="primary" id="watchIQ">ดูจอ IQ Option</button>'+
      (hasFrame()?'<button class="soft" id="selectArea">เลือกส่วนของภาพให้ AI อ่าน</button>':'')+
      '<button class="outline" id="relink">สแกน QR ใหม่</button><button class="danger" id="unpair">เลิกเชื่อมจอ</button>'+
      '<small>ภาพส่งแบบเข้ารหัส ดูอย่างเดียว หยุดการจับภาพได้จากการแจ้งเตือนบนมือถือ</small>')
    $('relink').onclick=scanPhone
    if($('selectArea'))$('selectArea').onclick=visionDialog
    $('unpair').onclick=()=>{toggleStudy(false);receiver.stop();screenRequired=false;closeModal();displayPhone(false)}
    $('watchIQ').onclick=e=>working(e.currentTarget,async()=>{
      const [app]=await receiver.list()
      if(n!==mod)return
      if(app?.name!=='IQ Option')throw Error('ไม่พบ IQ Option')
      interrupt('เปลี่ยนจอ');screenRequired=true
      if(await receiver.open(app)&&n===mod){
        closeModal();displayPhone(true);text('wutStatus','รอภาพจาก IQ Option บน Android')
      }else receiver.stop(false)
    })
    return
  }
  const n=show('จอ Android · Wut',
    '<p>ใน Wut เลือกอุปกรณ์ PulseTrade แล้วแชร์ IQ Option แบบดูอย่างเดียว จากนั้นดึงรายชื่อแอปและเปิด IQ ไว้ด้านหน้า</p>'+
    (receiver.paired?'<button class="primary" id="listApps">ดึงรายชื่อแอปที่อนุญาต</button><div id="apps"></div>':'')+
    (hasFrame()?'<button class="soft" id="selectArea">เลือกส่วนของภาพให้ AI อ่าน</button>':'')+
    '<button class="outline" id="relink">สแกน QR ใหม่</button><button class="danger" id="unpair">เลิกเชื่อมจอ · กลับไปใช้ราคากราฟ</button>'+
    '<small>การดูจอไม่ให้สิทธิ์กดปุ่ม Android ภาพที่แอปป้องกันจะไม่แสดง ยกเลิกสิทธิ์ได้จาก Wut บนเครื่องส่ง</small>')
  $('relink').onclick=scanPhone
  if($('selectArea'))$('selectArea').onclick=visionDialog
  $('unpair').onclick=()=>{
    toggleStudy(false);receiver.stop();screenRequired=false
    closeModal();displayPhone(false)
  }
  if($('listApps'))$('listApps').onclick=e=>working(e.currentTarget,async()=>{
    $('apps').replaceChildren()
    text('error','กำลังขอรายการ…')
    const apps=await receiver.list()
    if(n!==mod)return
    text('error','')
    const choices=apps.filter(a=>/iq[\s.-]*option/i.test(a.name))
    if(!choices.length)throw Error('ไม่พบ IQ Option ในรายการที่แชร์ ตรวจชื่อแอปและสิทธิ์บน Android')
    for(const row of choices){
      const b=document.createElement('button')
      b.className='soft';b.textContent='ดูจอ · '+row.name
      b.onclick=()=>working(b,async()=>{
        interrupt('เปลี่ยนจอ');screenRequired=true
        if(await receiver.open(row)&&n===mod){
          closeModal();displayPhone(true);text('wutStatus','รอภาพแรกจาก Android')
        }else receiver.stop(false)
      })
      $('apps').append(b)
    }
  })
}
function drawArea(area,canvas){
  if(!hasFrame()||!latest||latest.naturalWidth!==area.w||latest.naturalHeight!==area.h)
    throw Error('รอภาพใหม่แล้วเลือกกรอบอีกครั้ง')
  const {w,h,left,right,top,bottom}=area
  canvas.width=Math.round(w*(100-left-right)/100)
  canvas.height=Math.round(h*(100-top-bottom)/100)
  canvas.getContext('2d').drawImage(latest,-Math.round(w*left/100),-Math.round(h*top/100))
  return canvas
}
function visionDialog(){
  if(!hasFrame())return toast('รอภาพใหม่จาก Android')
  const area=crop?{...crop}:{w:latest.naturalWidth,h:latest.naturalHeight,left:0,right:0,top:20,bottom:0}
  const edges={top:'ตัดบน',bottom:'ตัดล่าง',left:'ตัดซ้าย',right:'ตัดขวา'}
  show('ภาพที่จะส่งให้ RunPod','<canvas id="crop"></canvas>'+
    '<small>เลื่อนขอบให้พ้นชื่อและยอดบัญชี เหลือชื่อสัญญา เวลาแท่ง และราคาซื้อขาย หากอ่านข้อมูลไม่ครบ ระบบจะงดเข้า</small>'+
    Object.entries(edges).map(([k,label])=>'<label class="row">'+label+'<input type="range" id="'+k+'" min="0" max="48" value="'+area[k]+'"></label>').join('')+
    '<p>เมื่อเริ่มศึกษา ภาพในกรอบนี้จะผ่านเซิร์ฟเวอร์ PulseTrade ไปที่โมเดลที่เลือกทุกแท่ง ใช้ได้กับโมเดลที่รับภาพเท่านั้น ตรวจนโยบายการเก็บภาพของ Pod ก่อนเปิด</p>'+
    '<button class="primary" id="useImage">อนุญาตให้ส่งภาพในกรอบ</button>'+
    '<button class="outline" id="noVision">ปิดการส่งภาพ</button>')
  drawArea(area,$('crop'))
  for(const k of Object.keys(edges))$(k).oninput=e=>{
    area[k]=Number(e.target.value)
    try{drawArea(area,$('crop'))}catch{closeModal()}
  }
  function select(value){
    toggleStudy(false);crop=value
    $('vision').classList.toggle('soft',!!crop)
    closeModal();render()
    toast(value?'เลือกกรอบแล้ว · กดเริ่มศึกษาเพื่อส่งภาพ':'ปิดการส่งภาพแล้ว')
  }
  $('useImage').onclick=()=>select(area)
  $('noVision').onclick=()=>select(null)
}
$('wutBtn').onclick=$('joinPhone').onclick=manageWut
$('chartTab').onclick=()=>displayPhone(false)
$('phoneTab').onclick=()=>displayPhone(true)
$('vision').onclick=visionDialog
$('expand').onclick=()=>$('phone').classList.toggle('expanded')
document.addEventListener('keydown',e=>{if(e.key==='Escape')$('phone').classList.remove('expanded')})

function eligibility(){
  if(!connected()||!studying)return 'เชื่อม RunPod และเริ่มศึกษาก่อน'
  if(!ready()||!g.ready)return 'รอข้อมูลราคาและแท่งปิดให้ครบ'
  const s=study.summary(key())[2]
  if(s.observations<STUDY_MIN)return resultNote(s)
  if(!navigator.locks)return 'ต้องใช้เบราว์เซอร์ที่รองรับ Web Locks ผ่าน HTTPS'
  return ''
}
function holdTab(){
  return new Promise((resolve,reject)=>{
    navigator.locks.request('pulse-practice',{ifAvailable:true},lock=>{
      if(!lock){reject(Error('อีกแท็บกำลังใช้ Demo อยู่'));return}
      return new Promise(release=>{lockRelease=release;resolve()})
    }).catch(reject)
  })
}
function dropDemo(){
  const old=demo
  demo=null
  if(old)old.disconnect().catch(()=>{})
  notice('ตัดการเชื่อมต่อแล้ว · ตรวจดีลที่ค้างอยู่ใน IQ')
}
function stopDemo(){
  demo?.halt('หยุดบอทแล้ว')
  closeModal()
}
function demoDialog(){
  const issue=eligibility()
  const n=show('บัญชีฝึกหัด IQ Option',
    '<div class="tip">ใช้ได้เฉพาะบัญชี Demo USD ผ่านสิทธิ์ OAuth ของโบรกเกอร์ที่รองรับ Quadcode Margin Crypto โปรดตรวจสอบกับ IQ ก่อน ระบบยังไม่ได้รับการยืนยันกับบัญชีของคุณ</div>'+
    '<p>'+esc(issue||resultNote(study.summary(key())[2]))+'</p>'+
    (demo?(
      '<strong>เชื่อมต่อ Demo แล้ว · '+esc(pair)+' / USD</strong>'+
      (demo.plan?'<button class="danger" id="kill">หยุดบอท IQ</button>':
        demo.failed||demo.order?'<p>โปรดตรวจผลในแอปแล้วเชื่อมต่อใหม่</p>':
        '<button class="primary" id="review" '+(issue?'disabled':'')+'>ตรวจสัญญาและบัญชี</button>')+
      '<button class="outline" id="drop">ตัดการเชื่อมต่อ</button>'):
    '<p>หากมีสิทธิ์สำหรับระบบฝึกหัด ให้ใช้โทเคนที่โบรกเกอร์ออกให้เท่านั้น ห้ามใช้รหัสผ่าน คุกกี้ หรือรหัส OTP ของบัญชี IQ</p>'+
    '<form id="oauth" autocomplete="off">'+
    '<label>เซิร์ฟเวอร์ที่โบรกเกอร์อนุมัติ<select name="server" required><option value="">เลือกเซิร์ฟเวอร์</option>'+
    '<option value="wss://ws.iqoption.com/echo/websocket">ws.iqoption.com</option><option value="wss://ws.trade.iqoption.com/echo/websocket">ws.trade.iqoption.com</option></select></label>'+
    '<div class="row"><label>Client ID<input name="clientId" type="number" min="1" step="1" required></label>'+
    '<label>Platform ID<input name="platform" type="number" min="1" step="1" required></label></div>'+
    '<label>OAuth Access Token<input name="accessToken" type="password" autocomplete="off" required></label>'+
    '<small>รับส่งกับ IQ โดยตรงผ่าน SDK ในแท็บนี้ ไม่ส่งโทเคนไปที่ PulseTrade หรือ RunPod</small>'+
    '<button class="primary">เชื่อมต่อเพื่อตรวจบัญชี</button></form>')+
    '<small>การหยุดบอทจะหยุดส่งคำสั่งใหม่ ดีลที่เปิดแล้วต้องตรวจเองใน IQ ใช้บอทบนเครื่องเดียวเท่านั้น</small>')
  if($('oauth'))$('oauth').onsubmit=e=>{
    e.preventDefault()
    const cfg=Object.fromEntries(new FormData(e.target))
    cfg.platform=Number(cfg.platform);cfg.clientId=Number(cfg.clientId)
    e.target.elements.accessToken.value=''
    text('error','รอยืนยันบัญชีจากโบรกเกอร์…')
    working(e.submitter||e.target.querySelector('button'),async()=>{
      let client
      client=await connectPractice(cfg,msg=>{if(client&&client===demo)notice(msg)})
      if(mod!==n||document.hidden){await client.disconnect();return}
      demo=client;notice('ตรวจพบ Demo USD · ยังไม่เปิดบอท');demoDialog()
    })
  }
  if($('drop'))$('drop').onclick=()=>{dropDemo();closeModal()}
  if($('kill'))$('kill').onclick=stopDemo
  if($('review'))$('review').onclick=e=>working(e.currentTarget,async()=>{
    const session=demo,context=key()
    if(eligibility())throw Error(eligibility())
    text('error','กำลังตรวจคำสั่งและสัญญา…')
    const setup=await session.prepare(g)
    if(mod!==n||demo!==session||context!==key())return
    const panel=show('ยืนยันเปิดบอท · Demo USD',
      '<p>'+esc(pair)+' · '+esc(source)+' · '+frame+' · '+esc(names[mode])+' · ID '+setup.instrument+'</p>'+
      '<p>ส่งครั้งละ '+setup.count+' หน่วยตามขั้นต่ำ ใช้คำสั่งตลาด พร้อมขอตัดขาดทุนที่ 0.05% และทำกำไรที่ 0.10% ของราคาเข้าโดยประมาณ หรือปิดก่อนเมื่อ AI และโมเมนตัมยืนยันกลับทิศ</p>'+
      '<form id="arm"><label>มาร์จินสูงสุดโดยประมาณต่อดีล (USD)<input name="limit" type="number" min="0.01" step="0.01" required></label>'+
      '<label>จำนวนดีลสูงสุด (1–10)<input name="rounds" type="number" min="1" max="10" step="1" value="1" required></label>'+
      '<label class="row"><input type="checkbox" required>อนุญาตให้เปิดและปิดอัตโนมัติใน Demo เท่านั้น ฉันจะเปิดหน้านี้ค้างและตรวจผลใน IQ เมื่อระบบหยุด</label>'+
      '<button class="primary">เปิดบอทบัญชีฝึกหัด</button></form>')
    $('arm').onsubmit=e=>{
      e.preventDefault()
      const f=e.target.elements,limit=Number(f.limit.value),rounds=Number(f.rounds.value)
      working(e.submitter||e.target.querySelector('button'),async()=>{
        await holdTab()
        try{
          if(panel!==mod||demo!==session||key()!==context||eligibility())throw Error(eligibility()||'ข้อมูลเปลี่ยนแล้ว')
          armAt=g.asof
          session.arm(setup,{limit,rounds,studied:study.summary(context)[2].observations,key:context})
          closeModal()
          choosePage('desk')
        }catch(e){lockRelease?.();lockRelease=null;throw e}
      })
    }
  })
}
$('demoBtn').onclick=demoDialog
$('stopDemo').onclick=$('labStop').onclick=stopDemo

let lastExit=null,news=null,unavailable=false
function renderNews(){
  text('newsTime',news?.time?clock(news.time)+(news.delayed?' · ล่าช้า':''):'รอข้อมูล')
  const stories=(news?.items||[]).filter(r=>r.time<=now()&&now()-r.time<86400&&
      (!r.coins.length||r.coins.includes(pair))&&r.url.startsWith('https://')).slice(0,5)
  $('stories').innerHTML=stories.map(r=>'<a target="_blank" rel="noopener noreferrer" href="'+esc(r.url)+'"><span>'+
    esc(r.title)+'</span><small>'+esc(r.source)+' · '+time(r.time,'day')+'</small></a>').join('')||
    '<small>ยังไม่มีข่าวตรงกับสัญญาใน 24 ชั่วโมงล่าสุด</small>'
}
async function fetchNews(){
  if(document.hidden)return
  try{news=await request('news')}catch{if(news)news.delayed=true}
  renderNews()
}
async function analyze(){
  if(!connected()||!studying||busy||!ready())return
  const id=g.ready?g.asof:'warmup'
  if(lastRequest===id)return
  const v=version
  lastRequest=id;busy=true;apiError=''
  try{
    const body={source,pair,frame,mode,phase,asof:g.asof,connection:model.connection,history:study.summary(key())}
    const capture=crop&&frameTime
    if(crop)body.image=drawArea(crop,document.createElement('canvas')).toDataURL('image/jpeg',.78).split(',')[1]
    const data=await request('studio/analyze',body)
    if(v!==version||document.hidden||!studying||data.model!==model.model)return
    lastMessage=data.news
    if(capture&&performance.now()-capture>4000){
      apiError='ภาพตอนวิเคราะห์เก่ากว่า 4 วินาที · ข้ามสัญญาณ'
      if(demo?.plan)demo.halt('ผลวิเคราะห์ภาพล่าช้า')
      return
    }
    if(ready()&&data.asof===g.asof&&now()<data.until){
      ai=data
      if(data.matched===false&&demo?.plan)demo.halt('ภาพไม่ตรงกับสัญญา')
    }else apiError='AI ตอบช้ากว่าเวลาแท่ง · ข้ามรอบนี้'
  }catch(e){
    if(v!==version)return
    if(demo?.plan)demo.halt('RunPod ไม่พร้อม')
    apiError=e.name==='TimeoutError'?'AI ตอบไม่ทัน · พักรอบนี้':e.message
    if(e.status===409&&e.message.includes('RunPod')){
      toggleStudy(false);setModel({});crop=null;toast('การเชื่อมต่อเปลี่ยนแล้ว · ตรวจ RunPod ก่อนเริ่มใหม่')
    }
  }finally{
    if(v===version){busy=false;observe();render()}
  }
}
function observe(){
  if(!ready()||!studying)return
  const t=now(),v=currentAI()
  const selected=connected()?'ai':mode,held=study.open[selected]?.row
  study.advance({g,t,v,key:key(),pair,mode})
  if(held?.exit)lastExit=held
  if(!demo?.plan)return
  const session=demo
  if(session.order){session.monitor(g,v,key());return}
  const side=confirmed(g,v,t)
  if(side==='wait'||g.asof<=armAt||modal.open||!study.open.ai||study.open.ai.row.at!==g.asof)return
  const stamp=g.asof
  session.open(g,side,key(),()=>session===demo&&!!session.plan&&studying&&connected()&&ready()&&
    !modal.open&&session.plan.key===key()&&g.asof===stamp&&currentAI()===v&&
    study.open.ai?.row.at===stamp&&confirmed(g,v,now())===side)
}
function process(){
  if(!ready())return
  observe();analyze()
}
function speech(value){
  if(!voices||document.hidden||!window.speechSynthesis)return
  speechSynthesis.cancel()
  const msg=new SpeechSynthesisUtterance(value)
  msg.lang='th-TH';speechSynthesis.speak(msg)
}
function cue(t){
  const blocked=availability(g,t,4,offline)
  if(screenRequired&&!hasFrame())return ['พักสัญญาณ','รอภาพจาก Android','เชื่อมจอใหม่หรือเลือกเลิกเชื่อมจอเพื่อใช้ราคากราฟ']
  if(blocked)return [blocked.title,blocked.reason,unavailable?'ยังไม่ได้รับราคา IQ Option · ระบบจะลองใหม่เอง':blocked.reason]
  if(!g.ready)return ['สะสมแท่ง','ปิดแล้ว '+g.collected+' / '+g.required+' แท่ง','รอแท่งจริงให้ครบก่อนวิเคราะห์ · ปรับขนาดแท่งให้ตรงกับแอป IQ']
  const v=currentAI(),holding=study.open[connected()?'ai':mode]?.p
  if(lastExit&&t-lastExit.exit.time<Math.min(5,g.step))
    return ['ปิดดีลจำลอง',exits[lastExit.exit.reason],dir[lastExit.side]+' · ผลจำลอง '+signed(lastExit.exit.net,3)+'%','close']
  if(holding&&t<g.entryUntil&&holding.opened>=g.asof&&(!connected()||confirmed(g,v,t)===holding.side))return [dir[holding.side]+(holding.side==='up'?' · ขึ้น':' · ลง'),'ช่วงเข้าเหลือ '+Math.ceil(g.entryUntil-t)+' วินาที',v?.reason||'เข้าในพอร์ตจำลองที่ '+price(holding.entry),holding.side]
  if(holding)return ['ถือฝั่ง'+dir[holding.side],'จำลอง · '+signed(move(holding,exitPrice(holding,g)),3)+'%',
    v?.reason||'เฝ้าจุดปิดจากราคาฝั่งตรงข้ามและสัญญาณกลับทิศ',holding.side]
  if(!studying)return ['รอเริ่มศึกษา',names[mode]+' · '+frame,'กดเริ่มศึกษาเพื่อจับเวลาและบันทึกดีลจำลอง'+(connected()?' พร้อมให้ RunPod วิเคราะห์':' หรือเชื่อม RunPod เพื่ออ่านข่าวด้วย AI')]
  if(connected()&&!v)return ['รอผล AI',busy?'กำลังอ่านข้อมูล…':'ยังไม่มีผลแท่งนี้',apiError||'รอผลวิเคราะห์ที่ตรงกับแท่งปัจจุบัน']
  if(v?.matched===false)return ['งดเข้า','ภาพอ่านไม่ครบหรือไม่ตรง','ตรวจชื่อสัญญา ราคา และขนาดแท่งในจอ Android']
  const left=Math.ceil(g.entryUntil-t)
  if(left<=0)return ['รอแท่งใหม่','พ้นช่วงเข้าแล้ว',v?.reason||'งดไล่ราคา · รอแท่งปิดรอบถัดไป']
  if(g.side==='wait'||v&&confirmed(g,v,t)==='wait'||(g.ask/g.bid-1)*100>=.05)
    return ['รอจังหวะ',v?'รอให้กฎและ AI ยืนยัน':'รอกฎยืนยันทิศ',v?.reason||'ตรวจ EMA, RSI, แท่งปิด, k-NN และสเปรดก่อนเข้า']
  return [dir[g.side]+(g.side==='up'?' · ขึ้น':' · ลง'),'ช่วงเข้า '+left+' วินาที',v?.reason||'ทิศทางผ่านกฎราคา · ตรวจในแอป',g.side]
}
function render(){
  const t=now(),v=currentAI(),fresh=ready()
  const [title,hint,reason,tone]=cue(t)
  text('engine',(connected()?'RunPod + กฎราคา':'กฎจากแท่งปิด')+' · '+names[mode])
  text('cue',title);text('timerHint',hint);text('reason',reason)
  const remaining=g?Math.max(0,Math.ceil(g.endAt-t)):0
  text('time',remaining&&!offline?String(Math.floor(remaining/60)).padStart(2,'0')+':'+String(remaining%60).padStart(2,'0'):'—')
  $('ring').style.setProperty('--t',g?Math.min(100,remaining/g.step*100)+'%':'0%')
  $('ring').parentElement.style.setProperty('--tone','var(--'+({up:'green',down:'red',close:'gold'}[tone]||'teal')+')')
  if(studying&&fresh&&tone&&readBar!==g.asof+tone){
    readBar=g.asof+tone;speech(title+' '+hint)
  }
  text('frameAge',hasFrame()?fmt((performance.now()-frameTime)/1000,1)+' วินาที':screenRequired?'รอภาพสด':'ยังไม่เชื่อม')
  text('readout',!crop?'ปิดอยู่':v?.matched?('ตรง · '+(dir[v.screen.side]||'ไม่ทราบสถานะ')+(v.screen.entry?' '+price(v.screen.entry):'')):
    v?.matched===false?'ภาพไม่ตรง':'รอวิเคราะห์ภาพ')
  $('visualPrices').hidden=!v?.screen
  if(v?.screen)text('visionQuote',price(v.screen.ask)+' / '+price(v.screen.bid))
  $('analysisTime').hidden=!v
  if(v)text('modelAge',clock(v.answered||v.asof)+' · '+fmt(v.elapsed,1)+' วินาที')
  document.querySelector('.screen').classList.toggle('stale',!!g&&(offline||t-g.quoteAt>4))
  text('risk',apiError||v?.risk||'ราคาสาธารณะและเวลาแท่งอาจต่างจากแอปจริง ตรวจใน IQ ก่อนตัดสินใจ')
  text('studyStatus',!studying?(paused?'พักแล้ว · กดเริ่มศึกษาอีกครั้งเมื่อพร้อม':'เปิดหน้านี้ค้างไว้ระหว่างศึกษา'):
    (!fresh?'พักเก็บผล · รอข้อมูลสด':connected()?resultNote(study.summary(key())[2]):'กำลังศึกษากฎเก็บสั้นและตามเทรนด์ · ยังไม่ได้ใช้ RunPod'))
  text('newsSummary',lastMessage||'เมื่อเชื่อม RunPod และเริ่มศึกษา โมเดลจะอ่านหัวข้อและคำโปรยที่มีใน RSS')
  const cards=methods.map(m=>{
    const p=study.open[m]?.p
    return '<div><span>'+names[m]+'</span><strong>'+(!p||!fresh?
      (m==='ai'&&!connected()?'ยังไม่เชื่อม':!studying?'พักอยู่':'รอจังหวะ'):
      dir[p.side]+' '+price(p.entry)+' · '+signed(move(p,exitPrice(p,g)),3)+'%')+'</strong></div>'
  }).join('')
  if(cards!==$('trials').innerHTML)$('trials').innerHTML=cards
}
function paint(data){
  $('logout').hidden=!data.canLogout
  text('sourceTime',g?'IQ Option · '+clock(g.quoteAt)+' น.':'รอราคา IQ Option')
  text('mid',price(g?.current[4]));text('ask',price(g?.ask));text('bid',price(g?.bid))
  text('spread',g?price(g.ask-g.bid):'—');text('barTime',g?clock(g.endAt):'—')
  text('ema',g?.ready?price(g.fast)+' / '+price(g.slow):'—')
  text('rsi',fmt(g?.rsi,1));text('knn',g?.ready?'ขึ้น '+g.up+' · ลง '+g.down:'—')
  if(g){
    chart.quote=data.quotes[pair];chart.step=g.step
    if(g.bars){chart.bars=g.bars;rev=g.revision}
    else if(chart.bars.length)chart.bars[chart.bars.length-1]=g.current
  }else{
    rev=0;chart.bars=[];chart.quote=null
    text('emptyChart',unavailable?'รอราคาใหม่จาก IQ Option':'กำลังรับราคา IQ Option…')
  }
  redraw();render()
}
function checkFresh(){
  if(!studying||!g)return
  const t=now()
  if(offline||t-g.quoteAt>4||g.quoteAt>t+1||t>=g.endAt+4||screenRequired&&!hasFrame()){
    if(study.lastQuote!==null||demo?.plan||ai||busy)interrupt('ข้อมูลขาดช่วง')
  }
}
async function poll(){
  const id=++task,start=performance.now()
  clearTimeout(timer)
  if(document.hidden)return
  try{
    const data=await live('guide?'+new URLSearchParams({pair,frame,mode,phase,source,rev}),request)
    if(id!==task)return
    const elapsed=(performance.now()-start)/1000
    if(elapsed>2)throw Error('ราคาอัปเดตช้า')
    offset=data.now+Math.max(0,elapsed-(data.processing||0))/2-Date.now()/1000
    if(studying&&g&&(!data.guide||data.guide.quoteAt-g.quoteAt>4||data.guide.quoteAt<g.quoteAt||g.ready&&!data.guide.ready))
      interrupt('ราคา IQ ขาดช่วง')
    g=data.guide;unavailable=data.unavailable;offline=false
    checkFresh();process();paint(data)
  }catch{
    if(id!==task)return
    offline=true;checkFresh();render()
  }finally{
    if(id===task&&!document.hidden)timer=setTimeout(poll,Math.max(200,1000-(performance.now()-start)))
  }
}
function change(){
  if(studying)toggleStudy(false)
  interrupt('เปลี่ยนสัญญาแล้ว')
  source=$('product').value
  const opt=$('pair').querySelector('[value="BNB"]')
  opt.disabled=source==='crypto'
  if(opt.disabled&&$('pair').value==='BNB')$('pair').value='BTC'
  pair=$('pair').value;frame=$('frame').value
  for(const b of document.querySelectorAll('[data-mode]'))b.setAttribute('aria-pressed',String(mode===b.dataset.mode))
  g=null;rev=0;unavailable=false;lastExit=null
  $('asset').innerHTML=coin(pair)
  text('instrument',pair+' / USD · '+(source==='perp'?'PerpFuture':'Crypto'))
  Object.assign(chart,{iq:true,pair,frame});reset()
  paint({canLogout:!$('logout').hidden})
  if(lab)renderResults()
  renderNews();poll()
}
function pauseAll(){
  ++task;clearTimeout(timer)
  closeModal();paused=true;toggleStudy(false)
  receiver.stop(false)
  if(demo)dropDemo()
  window.speechSynthesis?.cancel()
}
$('pair').innerHTML=['BTC','ETH','SOL','BNB','XRP'].map(p=>'<option>'+p+'</option>').join('')
$('pair').querySelectorAll('option').forEach(o=>o.value=o.text)
for(const id of ['product','pair','frame'])$(id).onchange=()=>{phase=0;change()}
$('align').onclick=()=>{
  if(!g||offline)return toast('รอเวลาจาก IQ ก่อน')
  const step=g.step
  show('เทียบเวลาแท่งกับ IQ','<p>เว็บจับเวลาโดยประมาณจากคำตอบราคา IQ ปัจจุบันเลื่อน '+phase+' วินาทีต่อแท่ง '+step+' วินาที</p>'+
    '<p>เมื่อแท่งใหม่เริ่มบน Android ให้กดปุ่มด้านล่าง ภาพแชร์อาจล่าช้า การปรับเวลาจะหยุดการศึกษารอบนี้และแยกชุดผลใหม่</p>'+
    '<button class="primary" id="boundary">แท่งใหม่เริ่มตอนนี้</button><button class="outline" id="standard">ใช้เวลามาตรฐาน</button>')
  $('boundary').onclick=()=>{
    if(!g||offline||now()-g.quoteAt>4)return text('error','รอราคาสดก่อนเทียบเวลา')
    phase=Math.floor(now())%step
    closeModal();change()
  }
  $('standard').onclick=()=>{phase=0;closeModal();change()}
}
for(const b of document.querySelectorAll('[data-mode]'))b.onclick=()=>{if(mode!==b.dataset.mode){mode=b.dataset.mode;change()}}
for(const b of document.querySelectorAll('[data-page]'))b.onclick=()=>choosePage(b.dataset.page)
for(const i of document.querySelectorAll('[data-i]'))i.outerHTML=icon(i.dataset.i)
$('dismiss').onclick=closeModal
modal.oncancel=e=>{e.preventDefault();closeModal()}
$('resultsLink').onclick=()=>choosePage('lab')
$('studyBtn').onclick=()=>toggleStudy(!studying)
$('logout').onclick=async()=>{
  pauseAll();receiver.stop()
  try{await request('logout',{});location.replace('/studio')}catch{toast('ออกจากระบบไม่สำเร็จ โปรดลองอีกครั้ง')}
}
$('sound').onclick=()=>{
  if(!window.speechSynthesis)return toast('เบราว์เซอร์นี้ยังไม่รองรับเสียง')
  voices=!voices
  $('sound').setAttribute('aria-pressed',String(voices))
  $('sound').querySelector('span').textContent=voices?'ปิดเสียง':'เปิดเสียง'
  if(voices)speech('เปิดเสียงแล้ว');else speechSynthesis.cancel()
}
document.addEventListener('visibilitychange',()=>{
  if(document.hidden)pauseAll()
  else{poll();fetchNews();syncStudy();if(!modelLoaded)loadModel()}
})
window.addEventListener('pagehide',()=>{pauseAll();receiver.stop()})
window.addEventListener('pageshow',e=>{if(e.persisted)location.reload()})
setInterval(()=>{if(!document.hidden){checkFresh();render()}},250)
setInterval(fetchNews,300000)
let modelLoaded=false
function loadModel(){
  if(document.hidden)return
  request('studio/model').then(data=>{modelLoaded=true;setModel(data)}).catch(e=>toast(e.message))
}
change();fetchNews();syncStudy();loadModel()
if(location.hash==='#install'){
  show('ติดตั้ง Pulse IQ Share','<p>สำหรับ Android 14 ขึ้นไปที่รองรับการแชร์แอปเดียว ใช้กับ IQ Option รุ่น com.iqoption</p>'+
    '<a class="primary apk" href="/PulseIQShare.apk" download>ดาวน์โหลด APK · รุ่น 1.0</a>'+
    '<p>เปิดแอป กรอกรหัสเว็บ PulseTrade แล้วกดสร้าง QR ส่วนตัว บน iPad เปิดจอ AI และเลือกสแกน QR จอ</p>'+
    '<small>แอปใช้สิทธิ์ดูข้อมูลการใช้งานเพื่อตรวจว่า IQ Option อยู่ด้านหน้า เลือกแชร์เฉพาะ IQ Option ไม่เลือกทั้งจอ</small>')
}
