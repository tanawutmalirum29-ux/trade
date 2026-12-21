// Adapted from Wut Browser web/src/direct-camera.ts. No decoded images leave this browser.
export function scanner(video,found,error){
  let closed=false,stream,timer
  const worker=new Worker('/wut/reader.js')
  const canvas=document.createElement('canvas')
  const ctx=canvas.getContext('2d',{willReadFrequently:true})
  function stop(){
    closed=true
    clearTimeout(timer)
    worker.terminate()
    stream?.getTracks().forEach(t=>t.stop())
    video.srcObject=null
    video.hidden=true
    document.removeEventListener('visibilitychange',hide)
    window.removeEventListener('pagehide',stop)
  }
  function hide(){if(document.hidden)stop()}
  document.addEventListener('visibilitychange',hide)
  window.addEventListener('pagehide',stop)
  function send(w,h){
    const image=ctx.getImageData(0,0,w,h)
    worker.postMessage(image,[image.data.buffer])
  }
  function sample(){
    if(closed)return
    const n=Math.min(video.videoWidth,video.videoHeight)
    if(!n){timer=setTimeout(sample,200);return}
    const edge=canvas.width=canvas.height=Math.min(960,n)
    ctx.drawImage(video,(video.videoWidth-n)/2,(video.videoHeight-n)/2,n,n,0,0,edge,edge)
    send(edge,edge)
  }
  function fail(msg){if(!closed){stop();error(msg)}}
  worker.onmessage=({data})=>{
    if(closed)return
    if(data){stop();found(data)}
    else if(stream)timer=setTimeout(sample,240)
    else fail('ไม่พบ QR ที่รองรับ ลองใช้ภาพที่ชัดขึ้น')
  }
  worker.onerror=()=>fail('เปิดตัวอ่าน QR ไม่ได้ ลองโหลดหน้าใหม่')
  return {stop,async camera(){
    try{
      stream=await navigator.mediaDevices.getUserMedia({video:{facingMode:{ideal:'environment'},width:{ideal:1280}},audio:false})
      if(closed)return stop()
      video.hidden=false
      video.srcObject=stream
      await video.play();sample()
    }catch{fail('เปิดกล้องไม่ได้ อนุญาตกล้องใน Safari หรือเลือกภาพ QR แทน')}
  },async image(file){
    if(!file||file.size>8*1024*1024||!/^image\/(png|jpeg|webp)$/.test(file.type))
      return fail('เลือก PNG, JPEG หรือ WebP ไม่เกิน 8 MB')
    const url=URL.createObjectURL(file)
    try{
      const img=new Image()
      img.src=url;await img.decode()
      if(closed)return
      const scale=Math.min(1,1600/Math.max(img.width,img.height))
      canvas.width=Math.round(img.width*scale);canvas.height=Math.round(img.height*scale)
      ctx.drawImage(img,0,0,canvas.width,canvas.height)
      send(canvas.width,canvas.height)
    }catch{fail('อ่านภาพนี้ไม่ได้')}finally{URL.revokeObjectURL(url)}
  }}
}
