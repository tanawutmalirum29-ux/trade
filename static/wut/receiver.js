import {liveFrame,phonePacket} from '../live.js'
// Wut Browser WUT2 receiver, based on direct-worker.js and shared-apps.ts at
// 3483eba62f3127d501effdbf1466b10172f4a81e. View only, no input or keyboard operations.
const relay='https://wut-scan-qr.thanawutmalirum29.workers.dev'
const hex=v=>typeof v==='string'&&/^[0-9a-f]{64}$/.test(v)
const encode=value=>new TextEncoder().encode(value)
const toHex=buffer=>Array.from(new Uint8Array(buffer),b=>b.toString(16).padStart(2,'0')).join('')
const sha=async value=>toHex(await crypto.subtle.digest('SHA-256',encode(value)))
const unhex=s=>Uint8Array.from(s.match(/../g),byte=>parseInt(byte,16))
function check(ok){if(!ok)throw Error('ตรวจข้อมูลจากมือถือ ไม่ผ่าน')}
function problem(reason){throw Error(reason==='skew'?'ตรวจเวลา Android และ iPad ให้ตรงกัน':'รูปแบบคำตอบจากมือถือ ไม่ถูกต้อง')}
async function webPeer(row,body,signal) {
    check(hex(row.id) && hex(row.token))
    const mac = await crypto.subtle.importKey('raw',unhex(row.token),{name:'HMAC',hash:'SHA-256'},false,['sign'])
    const key = async direction => crypto.subtle.importKey('raw',
      await crypto.subtle.sign('HMAC',mac,encode('WUT2|'+row.id+'|'+direction)),'AES-GCM',false,
      [direction==='request'?'encrypt':'decrypt'])
    const iv = crypto.getRandomValues(new Uint8Array(12))
    const payload = encode(JSON.stringify({at:Date.now(),body}))
    check(payload.length+60<=131072)
    const cipher = await crypto.subtle.encrypt({name:'AES-GCM',iv},await key('request'),payload)
    const packet = new Uint8Array(44+cipher.byteLength)
    packet.set(unhex(await sha(row.token)))
    packet.set(iv,32)
    packet.set(new Uint8Array(cipher),44)
    const frame=body.op==='sharedApp'&&body.action==='frame'
    const response=row.pulse?await phonePacket(row.id,packet,signal):await ((frame&&liveFrame(row.id,packet,signal))||fetch('/api/studio/wut',{
      method:'POST',signal,credentials:'same-origin',mode:'same-origin',cache:'no-store',redirect:'error',
      headers:{'Content-Type':'application/octet-stream','X-Wut-Route':row.id,'X-Pulse':'paper'},body:packet}))
    if (!response.ok) throw Object.assign(Error('ส่งข้อมูลไม่สำเร็จ ตรวจมือถือและ QR'),{status:response.status})
    const size=Number(response.headers.get("x-wut-length") ?? response.headers.get("content-length"))
    if (!Number.isSafeInteger(size) || size<28 || size>4194304 || !response.body) problem('response')
    const answer = new Uint8Array(size)
    let pos=0
    const stream=response.body.getReader()
    try {
      while (true) {
        const {value,done}=await stream.read()
        if (done) break
        if (pos+value.length>size) problem('response')
        answer.set(value,pos)
        pos+=value.length
      }
    } finally { await stream.cancel().catch(()=>{}) }
    if (pos!==size) problem('response')
    const plain=await crypto.subtle.decrypt({name:'AES-GCM',iv:answer.subarray(0,12),
      additionalData:await crypto.subtle.digest('SHA-256',packet)},await key('response'),answer.subarray(12))
    const result=JSON.parse(new TextDecoder().decode(plain))
    if (result.ok===false && result.error==='clock') problem('skew')
    if (result.ok!==true || !result.value) throw Error('มือถือปฏิเสธคำขอ ตรวจสิทธิ์ดูแอปบน Android')
    return result.value
}

export async function invite(code){
  if(/^PULSEIQ1\.[a-zA-Z0-9_-]{1,1200}$/.test(code)){
    let t
    try{t=JSON.parse(atob(code.slice(9).replace(/-/g,'+').replace(/_/g,'/')))}catch{throw Error('QR ไม่สมบูรณ์')}
    check(t?.protocol==='pulse-iq-1'&&hex(t.id)&&hex(t.token))
    if(!Number.isSafeInteger(t.expires)||t.expires<=Date.now()||t.expires>Date.now()+150000)
      throw Error('QR หมดอายุแล้ว สร้างใหม่ใน Pulse IQ Share')
    return {id:t.id,token:t.token,pulse:true}
  }
  if(!/^WUT2\.[a-zA-Z0-9_-]{1,1200}$/.test(code))throw Error('ใช้ QR จาก Pulse IQ Share')
  let t
  try{t=JSON.parse(atob(code.slice(5).replace(/-/g,'+').replace(/_/g,'/')))}catch{throw Error('QR ไม่สมบูรณ์')}
  check(t?.protocol==='wut-peer-v2'&&t.scope==='tabs'&&hex(t.id)&&hex(t.token)&&t.seededGrant===true)
  if(t.relay!==true||t.relayHash!==undefined&&t.relayHash!==await sha(relay))
    throw Error('เปิด Relay มาตรฐานของ Wut แล้วสร้าง QR ใหม่')
  if(!Number.isSafeInteger(t.expires)||('reusable' in t?
    t.reusable!==true||t.expires!==0:t.expires<=Date.now()||t.expires>Date.now()+330000))
    throw Error('QR หมดอายุแล้ว สร้าง QR ใหม่บน Android')
  return {id:t.id,token:t.token}
}

export class Receiver{
  #row=null
  #binding=null
  #controller=new AbortController()
  #timer
  #age
  #waiting=false
  #version=0
  #call(row,body,timeout=8500){
    const request=new AbortController()
    const parent=this.#controller.signal
    const abort=()=>request.abort()
    const timer=setTimeout(abort,timeout)
    parent.addEventListener('abort',abort,{once:true})
    return webPeer(row,body,request.signal).finally(()=>{
      clearTimeout(timer);parent.removeEventListener('abort',abort)
    })
  }
  constructor({frame,status,expired,watching=()=>true}){
    this.frame=frame;this.status=status;this.expired=expired
    this.watching=watching
  }
  resumeIfWatching(){
    if(this.#waiting&&this.watching())this.#poll(this.#version)
  }
  get paired(){return this.#row!==null}
  get pulse(){return !!this.#row?.pulse}
  get streaming(){return !!this.#binding}
  async pair(code){
    this.stop(true)
    const version=this.#version
    const ticket=await invite(code)
    const seed=toHex(crypto.getRandomValues(new Uint8Array(32)))
    const row={id:ticket.id,pulse:ticket.pulse,token:await sha(['wut-peer-v2','grant',ticket.id,ticket.token,seed].join('|'))}
    if(version!==this.#version)return false
    let ack
    try{ack=await this.#call(ticket,{op:'pair',name:'PulseTrade',seed})}
    catch(e){
      if(version!==this.#version)return false
      // Recover only the grant from this scan if its acknowledgement was lost.
      const info=await this.#call(row,{op:'info'}).catch(()=>null)
      if(info?.id!==ticket.id||info.platform!=='Android')throw e
      ack={...info,grant:row.token}
    }
    check(ack.id===row.id&&ack.grant===row.token&&ack.platform==='Android')
    if(version!==this.#version)return false
    this.#row=row
    return true
  }
  async #shared(action,params={}){
    check(this.#row&&['list','open','frame','leave'].includes(action))
    return this.#call(this.#row,{op:'sharedApp',host:this.#row.id,action,...params},action==='frame'?4500:8500)
  }
  async list(){
    const row=this.#row
    check(row)
    const info=await this.#call(row,{op:'info'})
    check(this.#row===row&&info.id===row.id&&info.platform==='Android'&&info.status==='Online')
    if(info.appShare!=='view')throw Error('บน Android ให้เลือก PulseTrade แล้วแชร์ IQ Option แบบดูอย่างเดียว')
    const list=await this.#shared('list')
    check(this.#row===row&&hex(list.lease)&&list.mode==='view'&&Array.isArray(list.apps)&&list.apps.length<=24)
    return list.apps.filter(app=>hex(app.id)&&typeof app.name==='string').map(app=>({
      name:app.name.slice(0,70),app:app.id,lease:list.lease
    }))
  }
  async open({lease,app}){
    this.stop(false)
    const v=this.#version
    const {stream}=await this.#shared('open',{lease,app})
    check(hex(stream))
    if(this.#version!==v||document.hidden)return false
    this.#binding={lease,app,stream}
    this.#poll(v)
    return true
  }
  async #poll(v){
    if(!this.#binding||v!==this.#version||document.hidden)return
    // Keep the grant, but don't wake the relay or capture service for an idle panel.
    this.#waiting=!this.watching()
    if(this.#waiting)return
    try{
      const start=performance.now()
      const res=await this.#shared('frame',{...this.#binding,maxEdge:960,keyboard:false})
      if(v!==this.#version)return
      if(res.state==='ready'){
        check(hex(res.frame)&&typeof res.jpeg==='string'&&res.jpeg.length<1500000)
        const img=new Image()
        img.src='data:image/jpeg;base64,'+res.jpeg
        await img.decode()
        if(v!==this.#version||document.hidden)return
        check(img.naturalWidth>0&&img.naturalHeight>0&&Math.max(img.naturalWidth,img.naturalHeight)<=960)
        const age=performance.now()-start
        if(age>4000)throw Error('ภาพล่าช้า')
        clearTimeout(this.#age)
        this.#age=setTimeout(()=>this.expired('ภาพล่าช้า · พักสัญญาณ'),4000-age)
        this.frame(img,start)
      }else if(res.state!=='wait'){
        this.expired(res.reason==='protected'?'แอปป้องกันการจับภาพ · ตรวจใน Android':'เปิด IQ Option ไว้ด้านหน้าบน Android')
      }
      this.#timer=setTimeout(()=>this.#poll(v),900)
    }catch{
      if(v!==this.#version)return
      this.stop(false)
      this.status('จอหลุด · ตรวจสิทธิ์แล้วเชื่อมต่อใหม่')
    }
  }
  stop(forget=true){
    const binding=this.#binding,row=this.#row
    ++this.#version
    this.#controller.abort()
    this.#controller=new AbortController()
    clearTimeout(this.#age);clearTimeout(this.#timer)
    this.#waiting=false
    this.#binding=null
    if(binding&&row)this.#shared('leave',binding).catch(()=>{})
    if(forget)this.#row=null
    this.expired('')
  }
}
