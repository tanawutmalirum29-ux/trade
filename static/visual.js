import {paths} from './icons.js'
export const $ = id => document.getElementById(id)
export const icon = name => `<svg class="icon" aria-hidden="true" viewBox="0 0 24 24">${paths[name]}</svg>`
export const tokens={BTC:'Bitcoin',ETH:'Ethereum',SOL:'Solana',BNB:'BNB',XRP:'XRP'}
export const frames=['1m','3m','5m','15m','30m','1h','4h']
export const digits=pair=>pair==='XRP'?4:2
export const fmt=(x,d=2)=> Number.isFinite(x)?x.toLocaleString('en-US',{minimumFractionDigits:d,maximumFractionDigits:d}):'—'
export const signed=(x,d=2)=>(x>0?'+':'')+fmt(x,d)
export const color=x=>x<0?'down':x>0?'up':''
export const label=frame=>frame.replace('h','H')
export const time=(t,kind='short')=>{
  const d=new Date((t+7*3600)*1000).toISOString()
  const day=d.slice(8,10)+'/'+d.slice(5,7)
  return kind==='short'?d.slice(11,16):kind==='seconds'?d.slice(11,19):day+' '+d.slice(11,16)
}
const symbols={
  BTC:'<circle cx="16" cy="16" r="16" fill="#ff961b"/><path fill="white" d="M23.6 13.1c.4-2.2-1.4-3.5-3.9-4.4l.8-3.2-2-.5-.8 3.2-1.6-.4.8-3.2-2-.5-.8 3.2L10 6.4l-.5 2.1 1.5.4c.8.2 1 .7.9 1.1l-2.2 8.8c-.1.3-.4.6-.9.5l-1.6-.4-1 2.3 4.1 1-.8 3.3 2 .5.8-3.3 1.6.4-.8 3.3 2 .5.8-3.3c3.5.7 6 .4 7-2.8.8-2.4 0-3.8-1.9-4.7 1.4-.4 2.3-1.3 2.6-3zm-4.7 6.6c-.6 2.6-5 1.2-6.4.8l1.2-4.7c1.4.4 5.9 1.1 5.2 3.9zm.7-6.5c-.6 2.4-4.2 1.2-5.4.9l1.1-4.2c1.2.3 4.9.9 4.3 3.3z"/>',
  ETH:'<circle cx="16" cy="16" r="16" fill="#637fee"/><path fill="#fff" d="M16 3.5 8.6 16 16 20.4 23.4 16Zm0 18.5-7.4-4.4 7.4 10.8 7.4-10.8Z"/><path fill="#bbc9ff" d="M16 3.5v16.9l7.4-4.4Zm0 18.5v6.4l7.4-10.8Z"/><path fill="#4a65d3" opacity=".4" d="m8.6 16 7.4-3.4 7.4 3.4-7.4 4.4Z"/>',
  SOL:'<circle cx="16" cy="16" r="15.7" fill="#07090e" stroke="#343a49" stroke-width=".6"/><path d="M9.7 7.5H26l-3.7 4H6Z" fill="#26efba"/><path d="M6 14h16.3l3.7 4H9.7Z" fill="#6b96ed"/><path d="M9.7 20.5H26l-3.7 4H6Z" fill="#b461ff"/>',
  BNB:'<circle cx="16" cy="16" r="16" fill="#f4bb0b"/><path fill="white" d="M16 4 8.7 11.3l2.7 2.7 4.6-4.6 4.6 4.6 2.7-2.7ZM4 16l2.7 2.7L9.4 16l-2.7-2.7Zm9.2 0 2.8 2.8 2.8-2.8-2.8-2.8Zm9.4 0 2.7 2.7L28 16l-2.7-2.7Zm-6.6 6.6L11.4 18l-2.7 2.7L16 28l7.3-7.3-2.7-2.7Z"/>',
  XRP:'<circle cx="16" cy="16" r="16" fill="#e8edf4"/><path fill="#141926" d="M5 8h4.2l4.2 4a3.8 3.8 0 0 0 5.2 0l4.2-4H27l-6.3 6.1a6.9 6.9 0 0 1-9.4 0Zm0 16h4.2l4.2-4a3.8 3.8 0 0 1 5.2 0l4.2 4H27l-6.3-6.1a6.9 6.9 0 0 0-9.4 0Z"/>'
}
export const coin=k=>`<svg class="coin" aria-hidden="true" viewBox="0 0 32 32">${symbols[k]}</svg>`
export function spark(values,key,change){
  if(!values||values.length<2)return '<span class="spark"></span>'
  const min=Math.min(...values),scale=29/(Math.max(...values)-min||1)
  const path=values.map((v,i)=>(i?'L':'M')+(i*116/(values.length-1)).toFixed(1)+' '+(31-(v-min)*scale).toFixed(1)).join(' ')
  return `<svg class="spark ${color(change)}" viewBox="0 0 116 34" preserveAspectRatio="none" aria-hidden="true">
    <defs><linearGradient id="fill${key}" x2="0" y2="1"><stop stop-color="currentColor" stop-opacity=".27"/><stop offset="1" stop-color="currentColor" stop-opacity="0"/></linearGradient></defs>
    <path d="${path}V35H0Z" fill="url(#fill${key})"/><path d="${path}" fill="none" stroke="currentColor" stroke-width="1.55" stroke-linecap="round" stroke-linejoin="round" vector-effect="non-scaling-stroke"/></svg>`
}

export function dial(score){
  let ticks=''
  for(let i=0;i<=60;i++){
    const angle=i*3-90
    ticks+=`<path d="M130 13v17" transform="rotate(${angle} 130 119)" stroke-width="3.25" stroke-linecap="round"/>`
  }
  return `<svg viewBox="0 0 260 150" aria-hidden="true">
   <defs><linearGradient id="spectrum" gradientUnits="userSpaceOnUse" x1="24" x2="236">
    <stop stop-color="#ff506b"/><stop offset=".2" stop-color="#ff8358"/><stop offset=".49" stop-color="#ffce53"/>
    <stop offset=".67" stop-color="#a9dc79"/><stop offset=".86" stop-color="#3cd9a8"/><stop offset="1" stop-color="#13d4b1"/>
   </linearGradient><filter id="glow" x="-50%" y="-50%" width="200%" height="200%"><feGaussianBlur stdDeviation="8"/></filter></defs>
   <path d="M32 119a98 98 0 0 1 196 0" stroke="url(#spectrum)" filter="url(#glow)" stroke-width="14" opacity=".18" fill="none"/>
   <mask id="meter"><g stroke="white">${ticks}</g></mask>
   <rect width="260" height="134" mask="url(#meter)" fill="${score==null?'#2b394b':'url(#spectrum)'}"/>
   <path d="M49 119a81 81 0 0 1 162 0" stroke="#344052" stroke-width="1" fill="none"/>
   ${score==null?'':`<g transform="rotate(${score*1.8-90} 130 119)"><path d="M130 37 123 10Q122 4 130 4T137 10Z" fill="white" stroke="#101722" stroke-width="2.5" stroke-linejoin="round"/></g>`}
  </svg>`
}
