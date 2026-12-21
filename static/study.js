import {availability,position,evaluate,move,exitPrice} from './position.js'

// Only completed, forward observations inform future calls. Never backfill a gap.
export const methods=['quick','trend','ai']
const spreadOK=(g,side)=>100*(g.ask-g.bid)/(side==='up'?g.ask:g.bid)<.05
export function confirmed(g,v,t){
  if(!v||!g?.ready||availability(g,t,4,false)||g.asof!==v.asof||t>=v.until||v.matched===false)return 'wait'
  if(g.side!==v.side||!['up','down'].includes(g.side)||!spreadOK(g,g.side)||t>=g.entryUntil)return 'wait'
  return Math.abs(g.current[4]/v.reference-1)<=.0005?g.side:'wait'
}
export const cfg=mode=>({mode,tp:.10,sl:.05,trail:.05})
export class Study{
  constructor(records=[],save=()=>{}){
    this.records=records
    this.save=save
    this.open={}
    this.last={}
    this.lastQuote=null
  }
  interrupt(){
    let changed=false
    for(const row of this.records)if(!row.done){
      row.interrupted=true;row.done=true;changed=true
    }
    this.open={}
    this.lastQuote=null
    if(changed)this.save(this.records)
  }
  advance({g,t,v,key,pair,mode}){
    if(!g||availability(g,t,4,false))return
    if(this.lastQuote!=null&&(g.quoteAt-this.lastQuote>4||g.quoteAt<this.lastQuote))this.interrupt()
    this.lastQuote=g.quoteAt
    let changed=false
    for(const row of this.records){
      if(row.done||row.key!==key)continue
      for(const horizon of [1,3,5]){
        const boundary=row.at+horizon*g.step
        if(row[horizon]||g.quoteAt<boundary)continue
        const tick=g.ticks.find(([stamp])=>stamp>=boundary)
        if(!tick||tick[0]-boundary>4){row.interrupted=true;row.done=true;changed=true;break}
        row[horizon]={time:tick[0],up:100*(tick[1]/row.ask-1),down:100*(1-tick[2]/row.bid)}
        changed=true
      }
      if(row[5]&&(!row.trade||row.exit))row.done=true
    }
    for(const strategy of methods){
      const rule=strategy==='ai'?mode:strategy
      const view={...g,...g.modes?.[rule]}
      const held=this.open[strategy]
      if(held){
        const {row}=held
        const p=held.p=evaluate(held.p,view,cfg(rule),t)
        const exitAI=strategy==='ai'&&v&&v.asof===g.asof&&t<v.until&&v.matched!==false&&
          g.asof>row.at&&[p.side,'both'].includes(v.close)
        if(p.exit||exitAI||t>=row.at+g.step*5){
          const hit=p.exit&&g.ticks.find(([stamp])=>stamp===p.at)
          const close=exitPrice(p,hit?{bid:hit[1],ask:hit[2]}:g)
          row.exit={price:close,reason:p.exit||(exitAI?'ai':'timeout'),time:hit?hit[0]:t,net:move(p,close)}
          if(row[5])row.done=true
          delete this.open[strategy]
          changed=true
        }
      }
      if(!g.ready||this.last[strategy]===g.asof)continue
      if(strategy==='ai'&&(!v||v.asof!==g.asof||v.matched===false||t>=v.until))continue
      this.last[strategy]=g.asof
      const late=t>=g.entryUntil
      const side=strategy==='ai'?confirmed(g,v,t):late||!spreadOK(g,view.side)?'wait':view.side
      const row={key,strategy,at:g.asof,seen:t,bid:g.bid,ask:g.ask,side,late,mode:rule,
        rsi:g.rsi,trend:g.trend,fast:g.fast,slow:g.slow,modelVote:view.model,done:false}
      if(strategy==='ai')Object.assign(row,{model:v.model,proposal:v.side,reason:v.reason,risk:v.risk,
        news:v.news,newsAt:v.newsAt,latency:v.elapsed})
      if(!held&&side!=='wait'){
        const p=position({pair,side,source:g.source,bid:g.bid,ask:g.ask,now:t})
        row.trade={entry:p.entry,side}
        this.open[strategy]={p,row}
      }
      this.records.push(row)
      changed=true
    }
    if(changed){
      this.records=this.records.slice(-1800)
      this.save(this.records)
    }
  }
  summary(key){
    const selected=this.records.filter(r=>r.key===key&&!r.interrupted)
    return methods.map(strategy=>{
      const rows=selected.filter(r=>r.strategy===strategy)
      const closed=rows.filter(r=>r.exit)
      let net=0,peak=0,maxDrawdown=0
      for(const r of closed){
        net+=r.exit.net
        peak=Math.max(peak,net)
        maxDrawdown=Math.max(maxDrawdown,peak-net)
      }
      const complete=rows.filter(r=>r.done)
      const held=complete.filter(r=>r.trade&&r[1]&&r[3]&&r[5])
      const stats={sample:held.length}
      if(held.length)for(const h of [1,3,5]){
        stats['hold'+h]=held.reduce((sum,r)=>sum+r[h][r.side],0)/held.length
      }
      return {...stats,strategy,n:closed.length,wins:closed.filter(r=>r.exit.net>0).length,net,maxDrawdown,
        up:closed.filter(r=>r.side==='up').length,down:closed.filter(r=>r.side==='down').length,
        observations:complete.length,late:rows.filter(r=>r.late).length,
        skipped:complete.filter(r=>r.side==='wait').length}
    })
  }
}
