// jsQR 1.4.0. Runs locally, accepting only Wut or PulseTrade pairing codes.
importScripts('/wut/jsqr.min.js')
self.onmessage=({data})=>{
  const text=jsQR(data.data,data.width,data.height)?.data
  self.postMessage(text&&/^(PULSEIQ1|WUT2|PULSEAI1|PULSEPOD1)\.[A-Za-z0-9_-]{1,1200}$/.test(text)?text:null)
}
