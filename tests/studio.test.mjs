import test from 'node:test'
import assert from 'node:assert/strict'
import {Study,confirmed} from '../static/study.js'
import {Practice,STUDY_MIN} from '../static/practice.js'
import {invite} from '../static/wut/receiver.js'

const name='perp/BTC/10s/quick/pod/text'
function guide(t=100,side='up',bid=100){
  const asof=t-t%10,ask=bid+.015
  return {source:'perp',instrument:1979,bid,ask,asof,step:10,endAt:asof+10,entryUntil:asof+5,ready:true,
    current:[asof,100,101,99,(bid+ask)/2],quoteAt:t,ticks:[[t,bid,ask]],
    momentum:side,candle:side,trend:side,model:side,side,
    modes:{quick:{side},trend:{side:'wait'}}}
}
const verdict=g=>({side:g.side,asof:g.asof,until:g.endAt,reference:g.current[4],close:'none',model:'pod',elapsed:1})
function step(study,t,bid=100,overrides={}){
  const g=guide(t,'up',bid)
  study.advance({g,t,key:name,mode:'quick',pair:'BTC',v:{...verdict(g),...overrides}})
}

test('AI entry needs agreement, current data, acceptable spread, price and time',()=>{
  const g=guide(),v=verdict(g)
  assert.equal(confirmed(g,v,101),'up')
  const down=guide(110,'down')
  assert.equal(confirmed(down,verdict(down),111),'down')
  for(const extra of [{side:'down'},{matched:false},{reference:102},{asof:90},{until:101}])
    assert.equal(confirmed(g,{...v,...extra},101),'wait')
  for(const extra of [{ready:false},{ask:100.1},{quoteAt:94}])
    assert.equal(confirmed({...g,...extra},v,101),'wait')
  assert.equal(confirmed(guide(106),v,106),'wait')
})

test('forward observations use bid/ask, one opening per candle, and 1,3,5 bar outcomes',()=>{
  const s=new Study()
  for(let t=100;t<=150;t++)step(s,t,t<=100?100:100.2)
  const first=s.records.filter(r=>r.at===100)
  assert.equal(first.length,3)
  const row=first.find(r=>r.strategy==='ai')
  assert.equal(row.trade.entry,100.015)
  assert.equal(row.exit.reason,'target')
  assert.equal(row.exit.price,100.2)
  for(const h of [1,3,5]){
    assert.equal(row[h].time,100+h*10)
    assert.ok(Math.abs(row[h].up-(100.2/100.015-1)*100)<1e-7)
    assert.ok(row[h].down<0)
  }
  assert.equal(s.summary(name)[2].observations,1)
  assert.equal(s.summary(name)[1].skipped,1)
  assert.equal(s.summary('another')[2].observations,0)
})

test('gaps, disagreement, no vision match and a slow model cannot create AI trades',()=>{
  const s=new Study()
  step(s,100)
  step(s,106)
  assert.ok(s.records.every(r=>r.interrupted))
  step(s,110,100,{matched:false})
  assert.equal(s.open.ai,undefined)
  step(s,116)
  step(s,126)
  assert.equal(s.records.find(r=>r.at===120&&r.strategy==='ai').late,true)
  assert.equal(s.open.ai,undefined)
  step(s,130,100,{side:'down'})
  assert.equal(s.open.ai,undefined)
  s.interrupt()
  assert.equal(s.summary(name)[2].observations,0)
})

test('exit uses triggering tick and held position can be closed by a later model result',()=>{
  const s=new Study()
  step(s,100)
  for(let t=101;t<110;t++)step(s,t)
  step(s,110,100,{close:'up'})
  const row=s.records.find(r=>r.strategy==='ai'&&r.at===100)
  assert.equal(row.exit.reason,'ai')
  assert.equal(s.open.ai,undefined)
  const g=guide(112)
  g.ticks.unshift([111,99.8,99.815])
  s.advance({g,t:112,key:name,pair:'BTC',mode:'quick',v:verdict(g)})
  assert.equal(s.records[0].exit.price,99.8)
})

function broker(){
  const real={id:10,type:'real',currency:'USD',userId:1}
  const demo={id:20,type:'demo',currency:'USD',userId:1}
  const accounts=[real,demo]
  const instrument={id:'btc',activeId:1979,minQty:.1,lotSize:1,marginInstrumentType:'crypto',
    allowLongPosition:true,allowShortPosition:true,isSuspended:false}
  const quote={activeId:1979,time:new Date(100000),bid:100,ask:100.015,phase:'T'}
  const calls=[],opened=[],pending=[],messages=[]
  const instruments={getAvailableForBuyAt:()=>[instrument]}
  const api={BalanceType:{Demo:'demo'},MarginDirection:{Buy:'buy',Sell:'sell'},
    MarginTradingTPSL:class{constructor(type,value){this.type=type;this.value=value}},MarginTradingTPSLType:{Price:'price'}}
  const margin={
    getUnderlyingsAvailableForTradingAt:()=>[{activeId:1979,instruments:async()=>instruments}],
    calculateMargin:async()=>({margin:1.5}),
    buy:async(item,dir,count,wallet,sl,tp)=>{
      calls.push({dir,wallet,count,sl,tp})
      assert.equal(wallet,demo)
      opened.push({balanceId:wallet.id,userId:1,instrumentType:'marginal-crypto',activeId:1979,status:'open',
        orderIds:[73],externalId:500,openQuote:dir==='buy'?quote.ask:quote.bid,
        sell:async()=>{calls.push('sell');opened.splice(0,1)}})
      return {id:73}
    }}
  const bot=new Practice({api,balances:{getBalances:()=>accounts},positions:{getOpenedPositions:()=>opened},
    orders:{getAllOrders:()=>pending},quotes:{getCurrentQuoteForActive:async()=>quote},
    sdk:{currentTime:()=>new Date(101000),userProfile:{userId:1}},margin},msg=>messages.push(msg))
  const cfg={limit:2,rounds:1,key:name,studied:STUDY_MIN}
  async function arm(){bot.arm(await bot.prepare(guide()),cfg)}
  return {bot,cfg,arm,demo,real,accounts,quote,calls,opened,pending,margin,messages}
}
const open=(b,side='up')=>b.open(guide(100,side),side,name,()=>true)
test('practice rejects real-only, ambiguous or wrong-owner wallets, prior positions and orders',async()=>{
  for(const modify of [
    b=>b.accounts.pop(),b=>b.accounts.push({...b.demo,id:40}),b=>b.demo.userId=2,b=>b.demo.currency='THB',
    b=>b.opened.push({balanceId:20}),b=>b.pending.push({userBalanceId:20}),b=>b.opened.push({})
  ]){
    const b=broker()
    modify(b)
    await assert.rejects(b.arm())
    assert.equal(b.calls.length,0)
  }
})
test('requires study, bounded rounds, positive cap and matching, fresh live quotes',async()=>{
  for(const extra of [{limit:0},{rounds:0},{rounds:11},{studied:STUDY_MIN-1}]){
    const b=broker();Object.assign(b.cfg,extra)
    await assert.rejects(b.arm())
  }
  for(const modify of [
    b=>b.demo.type='real',b=>b.quote.phase='C',b=>b.quote.activeId=816,b=>b.quote.ask=101,
    b=>b.quote.time=new Date(90000),b=>b.margin.calculateMargin=async()=>({margin:5})
  ]){
    const b=broker()
    await b.arm();modify(b);await open(b.bot)
    assert.equal(b.calls.length,0)
    assert.equal(b.bot.plan,null)
  }
})
test('buy and short use Demo with protection, then exit only the original deal',async()=>{
  for(const side of ['up','down']){
    const b=broker()
    await b.arm()
    await Promise.all([open(b.bot,side),open(b.bot,side)])
    const o=b.calls[0]
    assert.equal(b.calls.length,1)
    assert.equal(o.wallet.type,'demo')
    assert.equal(o.dir,side==='up'?'buy':'sell')
    assert.equal(o.sl.value<o.tp.value,side==='up')
    const opp=guide(110,side==='up'?'down':'up')
    await b.bot.monitor(opp,{...verdict(opp),close:side,matched:false},name)
    assert.equal(b.calls.length,1)
    await b.bot.monitor(opp,{...verdict(opp),close:side},name)
    assert.equal(b.calls[1],'sell')
    assert.equal(b.bot.order,null)
    assert.equal(b.bot.plan,null)
  }
})
test('wrong order or wallet never receives a close request',async()=>{
  for(const mismatch of [{orderIds:[45]},{balanceId:10},{userId:4},{activeId:816},{orderIds:[73,75]}]){
    const b=broker()
    await b.arm();await open(b.bot)
    Object.assign(b.opened[0],mismatch)
    const g=guide(110,'down')
    await b.bot.monitor(g,{...verdict(g),close:'up'},name)
    assert.equal(b.calls.length,1)
    assert.equal(b.bot.failed,true)
    assert.equal(b.bot.plan,null)
  }
})
test('stop while calculating, wallet change, and ambiguous broker response prevent retry',async()=>{
  for(const mutate of [b=>b.bot.halt('paused'),b=>b.demo.type='real']){
    const b=broker();await b.arm()
    b.margin.calculateMargin=async()=>{mutate(b);return {margin:1}}
    await open(b.bot)
    assert.equal(b.calls.length,0)
  }
  const b=broker();await b.arm()
  b.margin.buy=async()=>{b.calls.push('submit');throw Error('timeout')}
  await open(b.bot);await open(b.bot)
  assert.deepEqual(b.calls,['submit'])
  assert.equal(b.bot.failed,true)
})
test('Wut accepts Android WUT2 format and rejects stale or custom relay QR',async()=>{
  const code=extra=>'WUT2.'+Buffer.from(JSON.stringify({id:'a'.repeat(64),token:'b'.repeat(64),
    scope:'tabs',protocol:'wut-peer-v2',relay:true,seededGrant:true,expires:Date.now()+240000,...extra})).toString('base64url')
  assert.equal((await invite(code({}))).id,'a'.repeat(64))
  for(const extra of [{expires:0},{relay:false},{relayHash:'c'.repeat(64)},{seededGrant:false},{scope:'control'}])
    await assert.rejects(invite(code(extra)))
  await assert.rejects(invite('https://example.invalid'))
})
