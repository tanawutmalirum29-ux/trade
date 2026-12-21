import {$,fmt,time,digits} from './visual.js'
const up='#22cfab',down='#f65975', muted='#8696ac', gold='#f9b74c', purple='#ab8afa'
const canvas=$('chart'),ctx=canvas.getContext('2d')
export const chart={style:'candles',fast:true,slow:true,vol:true,bars:[],levels:[],pair:'BTC',frame:'5m',price:null}
let size=10, shift=0, mouse=null, drag=null, currentN=0, pending=false
let indicators={}, legend=''
function ema(bars,n){
  let e=bars[0][4]
  return bars.map(b=>e+=(b[4]-e)*2/(n+1))
}
function line(x,y,u,v,color,width=1){
  ctx.beginPath()
  ctx.moveTo(x,y);ctx.lineTo(u,v)
  ctx.strokeStyle=color;ctx.lineWidth=width;ctx.stroke()
}
function print(s,x,y,color=muted,align='left'){
  ctx.textBaseline='middle';ctx.textAlign=align;ctx.fillStyle=color;ctx.fillText(s,x,y)
}
function tag(text,x,y,w,fill,ink){
  ctx.fillStyle=fill;ctx.beginPath();ctx.roundRect(x,y-10,w,20,3);ctx.fill()
  print(text,x+w/2,y+1,ink,'center')
}
function nice(v){
  const f=10**Math.floor(Math.log10(v))
  return ([1,2,2.5,4,5,8,10].find(t=>t*f>=v)||10)*f
}
function draw(){
  pending=false
  const w=canvas.clientWidth,h=canvas.clientHeight, r=window.devicePixelRatio||1
  if(w<100 || h<60)return
  const width=Math.round(w*r),height=Math.round(h*r)
  if(canvas.width!==width)canvas.width=width
  if(canvas.height!==height)canvas.height=height
  ctx.setTransform(r,0,0,r,0,0)
  ctx.clearRect(0,0,w,h)
  ctx.setLineDash([])
  const small=w<540
  const bars=chart.bars, n=bars.length
  $('emptyChart').hidden=!!n
  if(!n){$('plotLegend').innerHTML=legend='';return}
  const places=digits(chart.pair)+(chart.iq?1:0)
  const axis=(small?65:80)+(chart.iq?5:0), right=w-axis, left=7, bottom=h-27
  ctx.font=(small?'10':'11')+'px Inter, sans-serif'
  const startY=h<190?20:small?39:31, vHeight=chart.vol&&!chart.iq?Math.round((bottom-startY)*.18):0
  const endY=bottom-vHeight-6
  const gutter=Math.min(58,Math.floor(right*.075))
  const count=currentN=Math.max(6,Math.floor((right-left-gutter)/size))
  const space=right-left-gutter
  const dx=chart.iq&&n<count?Math.min(28,space/n):space/count
  const origin=left+Math.max(0,space-dx*n)*.65
  shift=Math.min(shift,Math.max(0,n-count))
  const last=n-shift,first=Math.max(0,last-count)
  const x=i=>origin+(i-first+.5)*dx
  const visible=bars.slice(first,last)
  // Reuse indicators while panning and moving the crosshair between price ticks.
  if(indicators.bars!==bars||indicators.close!==bars[n-1][4]){
    indicators={bars,close:bars[n-1][4],a:ema(bars,9),b:ema(bars,21),prices:bars.map(row=>row[4])}
  }
  const {a,b}=indicators
  let max=Math.max(...visible.map(row=>row[2])), min=Math.min(...visible.map(row=>row[3]))
  const quote=chart.iq&&!shift&&chart.quote
  if(quote){
    max=Math.max(max,quote.ask)
    min=Math.min(min,quote.bid)
  }
  for(const values of [chart.fast&&a,chart.slow&&b]){
    if(!values)continue
    max=Math.max(max,...values.slice(first,last));min=Math.min(min,...values.slice(first,last))
  }
  const pad=Math.max((max-min)*.075,10**-places)
  max+=pad;min-=pad
  const dy=(endY-startY)/(max-min)
  const y=p=>startY+(max-p)*dy
  const yStep=nice((max-min)/Math.max(2,Math.round((endY-startY)/44)))
  ctx.setLineDash([3,4])
  for(let p=Math.ceil(min/yStep)*yStep;p<=max;p+=yStep){
    const cy=Math.round(y(p))+.5
    line(left,cy,right,cy,'#25303d')
    if(Math.abs(cy-y(bars[n-1][4]))>16)print(fmt(p,places),w-5,cy,muted,'right')
  }
  const interval=n>1?bars[1][0]-bars[0][0]:chart.step
  const subminute=interval<60||bars[0][0]%60!==0
  const inc=[1,2,3,4,6,8,10,12,15,20,24,30,36,48,60].find(v=>v*dx>(small?60:87))||60
  for(let i=first;i<last;i++){
    const t=bars[i][0]
    if((n>1&&Math.floor(t/interval)%inc!==0)||x(i)<29)continue
    const cx=Math.round(x(i))+.5
    line(cx,startY,cx,bottom,'#222c38')
    print(interval>=14400?time(t,'full').slice(0,5):time(t,subminute?'seconds':'short'),cx,h-11,muted,'center')
  }
  ctx.setLineDash([])
  line(left,bottom+.5,right,bottom+.5,'#1e2834')
  const maxVol=Math.max(...visible.map(row=>row[5]))||1
  const barWidth=Math.max(1,Math.floor(dx*.72))
  for(let i=first;i<last;i++){
    const [,o,hi,lo,c,v]=bars[i], ink=c>=o?up:down
    const cx=Math.round(x(i))+(barWidth%2?.5:0), rx=cx-barWidth/2
    if(vHeight){
      ctx.fillStyle=ink+'72'
      const vh=Math.max(1,Math.round(v/maxVol*vHeight))
      ctx.fillRect(rx,bottom-vh,barWidth,vh)
    }
    if(chart.style==='candles'){
      line(Math.floor(cx)+.5,y(hi),Math.floor(cx)+.5,y(lo),ink,1.1)
      ctx.fillStyle=ink
      ctx.fillRect(rx,Math.round(y(Math.max(o,c))),barWidth,Math.max(1.3,Math.round(Math.abs(o-c)*dy)))
    }
  }
  const path=(values,ink,fill=false)=>{
    ctx.beginPath()
    for(let i=first;i<last;i++)ctx.lineTo(x(i),y(values[i]))
    ctx.lineJoin='round';ctx.strokeStyle=ink;ctx.lineWidth=fill?2:1.6;ctx.stroke()
    if(fill){
      ctx.lineTo(x(last-1),endY);ctx.lineTo(x(first),endY);ctx.closePath()
      const grad=ctx.createLinearGradient(0,startY,0,endY)
      grad.addColorStop(0,ink+'45');grad.addColorStop(1,ink+'00')
      ctx.fillStyle=grad;ctx.fill()
    }
  }
  if(chart.style==='area')path(indicators.prices,'#33ded1',true)
  if(chart.fast)path(a,gold)
  if(chart.slow)path(b,purple)
  if(!shift&&endY-startY>64){
    const marked=[]
    if(quote&&y(quote.bid)-y(quote.ask)>36){
      for(const [label,price,ink] of [['Ask',quote.ask,up],['Bid',quote.bid,down]]){
        const cy=y(price)
        marked.push(cy)
        ctx.setLineDash([2,5]);line(left+29,cy,right,cy,ink+'aa');ctx.setLineDash([])
        print(label,left+3,cy,ink)
      }
    }
    for(const level of chart.levels){
      const cy=y(level.price)
      if(cy<startY+9||cy>endY-8)continue
      ctx.setLineDash([3,5]);line(left,cy,right,cy,level.ink+'ba');ctx.setLineDash([])
      if(marked.some(prev=>Math.abs(prev-cy)<17))continue
      marked.push(cy)
      ctx.fillStyle='#101620'
      ctx.fillRect(left,cy-8,38,16)
      print(level.label,left+4,cy,level.ink)
    }
  }
  const p=bars[n-1][4],mark=p>=bars[n-1][1]?up:down
  if(y(p)>=startY-5 && y(p)<=endY+5){
    ctx.setLineDash([4,4]);line(left,y(p),right,y(p),mark+'aa');ctx.setLineDash([])
    ctx.font='600 '+(small?'10':'11')+'px Inter'
    tag(fmt(p,places),right,y(p),axis,mark,'#07191e')
  }
  let idx=last-1
  let detail=''
  if(mouse && mouse.x<right && mouse.y>=startY && mouse.y<bottom){
    idx=Math.max(first,Math.min(last-1,first+Math.floor((mouse.x-origin)/dx)))
    const cy=mouse.y,cx=x(idx)
    ctx.setLineDash([4,4]);line(cx,startY,cx,bottom,'#8c9eaf');line(left,cy,right,cy,'#8c9eaf');ctx.setLineDash([])
    ctx.font='11px Inter'
    if(cy<=endY)tag(fmt(max-(cy-startY)/dy,places),right,cy,axis,'#354555','#fff')
    tag(time(bars[idx][0],subminute?'seconds':'full'),Math.max(0,cx-42),h-12,84,'#354555','#fff')
    const [,o,hi,lo,c]=bars[idx]
    if(h>=190)detail='<span class="ohlc">'+[o,hi,lo,c].map((v,i)=>`<span>${'OHLC'[i]}<b style="color:${o>c?down:up}">${fmt(v,places)}</b></span>`).join('')+'</span>'
  }
  const nextLegend=(chart.fast?`<span style="color:${gold}">EMA 9<b>${fmt(a[idx],places)}</b></span>`:'')+
    (chart.slow?`<span style="color:${purple}">EMA 21<b>${fmt(b[idx],places)}</b></span>`:'')+detail
  if(nextLegend!==legend)$('plotLegend').innerHTML=legend=nextLegend
}
export function redraw(){if(!pending){pending=true;requestAnimationFrame(draw)}}
export function reset(){size=canvas.clientWidth<540?7:10;shift=0;mouse=null;redraw()}
export function zoom(by){size=Math.min(32,Math.max(4,size+by));redraw()}
canvas.onwheel=e=>{e.preventDefault();zoom(-Math.sign(e.deltaY))}
canvas.ondblclick=reset
canvas.onpointerdown=e=>{
  canvas.setPointerCapture(e.pointerId)
  drag={x:e.clientX,shift}
}
canvas.onpointermove=e=>{
  if(drag){
    shift=Math.max(0,Math.min(chart.bars.length-currentN,drag.shift+Math.round((e.clientX-drag.x)/size)))
  }
  mouse={x:e.offsetX,y:e.offsetY}
  redraw()
}
canvas.onpointerup=canvas.onpointercancel=canvas.onlostpointercapture=()=>{drag=null}
canvas.onpointerleave=()=>{mouse=null;redraw()}
new ResizeObserver(redraw).observe(canvas)
document.fonts.ready.then(redraw)
reset()
