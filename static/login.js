const el = id => document.getElementById(id)
const field=el('password'), form=document.querySelector('form'), submit=el('enter')
let waitUntil=0, waiting
function message(note,invalid=false){
  el('message').hidden=!note
  el('message').textContent=note
  el('message').className=invalid?'':'hint'
  field.setAttribute('aria-invalid',String(invalid))
}
function visibility(visible){
  field.type=visible?'text':'password'
  el('show').setAttribute('aria-pressed',String(visible))
  el('show').setAttribute('aria-label',visible?'ซ่อนรหัสผ่าน':'แสดงรหัสผ่าน')
}
el('show').onclick=()=>visibility(field.type==='password')
el('help').onclick=()=>{
  el('tips').hidden=!el('tips').hidden
  el('help').setAttribute('aria-expanded',String(!el('tips').hidden))
  el('help').textContent=el('tips').hidden?'ลืมรหัสผ่าน?':'กลับไปเข้าสู่ระบบ'
  if(el('tips').hidden)field.focus({preventScroll:true})
}
function countdown(){
  const seconds=Math.ceil((waitUntil-Date.now())/1000)
  if(seconds>0){
    message('กรอกรหัสไม่ถูกต้องหลายครั้ง ลองอีกครั้งใน '+seconds+' วินาที')
    return
  }
  clearInterval(waiting)
  submit.disabled=false
  message('')
}
if(new URLSearchParams(location.search).has('expired'))message('หมดเวลาใช้งาน กรุณาเข้าสู่ระบบอีกครั้ง')
field.oninput=()=>{if(Date.now()>=waitUntil)message('')}
form.onsubmit=async event=>{
  event.preventDefault()
  if(submit.disabled)return
  if(!field.value.trim()){
    message('กรุณากรอกรหัสผ่าน',true)
    field.focus()
    return
  }
  visibility(false)
  message('')
  submit.disabled=true
  submit.firstElementChild.textContent='กำลังเข้าสู่ระบบ…'
  let complete=false
  try{
    const response = await fetch('/api/login',{
      method:'POST',credentials:'same-origin',cache:'no-store',
      headers:{'Content-Type':'application/json','X-Pulse':'paper'},
      body:JSON.stringify({password:field.value,remember:el('remember').checked})
    })
    if(response.status===429){
      waitUntil=Date.now()+1000*(Number(response.headers.get('Retry-After'))||60)
      countdown()
      waiting=setInterval(countdown,1000)
      return
    }
    if(!response.ok){
      if(response.status===503){message('กรุณาตั้ง PULSE_PASSWORD อย่างน้อย 6 ตัวอักษรใน Cloudflare ก่อน');return}
      if(response.status===401){
        message('รหัสผ่านไม่ตรงกัน ตรวจภาษาแป้นพิมพ์และตัวพิมพ์เล็ก–ใหญ่',true)
        field.focus()
        field.select()
      }else message('ยังเข้าสู่ระบบไม่ได้ โปรดรีเฟรชหน้าแล้วลองอีกครั้ง')
      return
    }
    field.value=''
    const check=await fetch('/api/session',{cache:'no-store',credentials:'same-origin'})
    if(check.status===401){
      message('รหัสถูกต้องแล้ว แต่เบราว์เซอร์ไม่รับคุกกี้ โปรดอนุญาตคุกกี้ของเว็บไซต์นี้')
      return
    }
    if(!check.ok)throw Error()
    complete=true
    if(['/','/index.html','/studio','/studio.html'].includes(location.pathname))location.reload()
    else location.replace('/')
  }catch{
    message('เชื่อมต่อเซิร์ฟเวอร์ไม่ได้ กรุณาลองใหม่อีกครั้ง')
  }finally{
    if(!complete){
      submit.disabled=Date.now()<waitUntil
      submit.firstElementChild.textContent='เข้าสู่ระบบ'
    }
  }
}
window.addEventListener('pageshow',event=>{if(event.persisted)location.reload()})
