import test from 'node:test'
import assert from 'node:assert/strict'
import {position,move,exitPrice,atMove,stopLevel,evaluate,availability,entryCue} from '../static/position.js'

const quick={mode:'quick',tp:.1,sl:.05,trail:.05}
const trend={...quick,mode:'trend'}
const open=(side='up')=>position({pair:'BTC',side,spot:100,now:101.4})
const bar=(price,extra={})=>({current:[100,100,price,price,price],recent:[],sample:102,
  quoteAt:102,asof:100,entryUntil:105,endAt:110,side:'up',...extra})

test('only fresh trades in an early window can generate either direction',()=>{
  const g=bar(100)
  assert.equal(availability(g,102,4,false),undefined)
  for(const invalid of [availability(g,102,4,true),availability(g,107,4,false),
    availability({...g,quoteAt:99},101,4,false),availability(g,110,4,false),
    availability(null,110,4,false),availability({...g,quoteAt:null},101,4,false)])
    assert.ok(invalid&&!invalid.enter)
  assert.equal(entryCue(g,104,0).tone,'up')
  assert.equal(entryCue({...g,side:'down'},104,0).tone,'down')
  assert.ok(!entryCue(g,105,0).enter)
  assert.ok(!entryCue(g,104,110).enter)
  assert.ok(!entryCue({...g,side:'wait'},102,0).enter)
})

test('the two prices from the app set a relative baseline including its current spread',()=>{
  const p=position({pair:'BTC',side:'down',spot:100,now:101,entry:50000,close:50010})
  assert.ok(Math.abs(move(p,100)+.02)<1e-8)
  assert.ok(Math.abs(move(p,99)-.9802)<1e-8)
  assert.equal(atMove(p,.1),49950)
})

for(const [side,s] of [['up',1],['down',-1]]){
  test(side+' target, stop and persistent first exit',()=>{
    const p=open(side),out=evaluate(p,bar(100+s*.1),quick,102)
    assert.equal(out.exit,'target')
    assert.equal(evaluate(out,bar(100-s*.2),quick,104),out)
    assert.equal(evaluate(p,bar(100-s*.05),quick,102).exit,'stop')
  })
  test(side+' trails a favorable move without an automatic candle expiry',()=>{
    let p=evaluate(open(side),bar(100+s*.2),trend,102)
    assert.equal(p.exit,null)
    assert.ok(Math.abs(stopLevel(p,trend)-.15)<1e-8)
    p=evaluate(p,bar(100+s*.3,{asof:110,sample:110}),trend,110)
    assert.ok(Math.abs(stopLevel(p,trend)-.25)<1e-8)
    assert.equal(p.exit,null)
    assert.equal(evaluate(p,bar(100+s*.24,{asof:110,sample:111}),trend,111).exit,'trail')
  })
  test(side+' adverse market requires a newly closed signal',()=>{
    const opposite=side==='up'?'down':'up'
    const g=bar(100,{model:opposite,momentum:opposite})
    assert.equal(evaluate(open(side),g,quick,102).exit,null)
    assert.equal(evaluate(open(side),{...g,asof:110},trend,111).exit,'model')
    assert.equal(evaluate(open(side),{...g,asof:110,model:'wait',trend:opposite},trend,111).exit,'trend')
  })
}
test('do not use pre-entry extremes and prefer the stop on an ambiguous second',()=>{
  const g=bar(100,{recent:[[101,120,80,100]]})
  const p=evaluate(open(),g,quick,102)
  assert.equal(p.exit,null)
  const next=bar(100,{recent:[[102,101,99,100],[103,120,100,100]],sample:104})
  assert.equal(evaluate(p,next,quick,104).exit,'stop')
})
test('an earlier low cannot trigger a stop raised later in that second',()=>{
  const p=evaluate(open(),bar(100.2),trend,102)
  const g=bar(100.2,{recent:[[102,100.2,99.99,100.2]],sample:103})
  assert.equal(evaluate(p,g,trend,103).exit,null)
})

const iq=(bid,ask,extra={})=>bar((bid+ask)/2,{bid,ask,source:'perp',ticks:[[102,bid,ask]],ready:true,...extra})
for(const [side,s] of [['up',1],['down',-1]]){
  test(side+' uses the actual IQ quote for each side and includes the spread',()=>{
    const p=position({pair:'BTC',side,now:101.4,source:'perp',bid:100,ask:100.02})
    assert.equal(p.entry,side==='up'?100.02:100)
    const g=iq(100,100.02)
    assert.equal(exitPrice(p,g),side==='up'?100:100.02)
    assert.ok(move(p,exitPrice(p,g))<-.0199)
    // A midpoint crossing the target without an executable quote is insufficient.
    const reference=side==='up'?iq(100.11,100.15):iq(99.87,99.91)
    assert.equal(evaluate(p,reference,quick,102).exit,null)
    const target=side==='up'?iq(100.13,100.15):iq(99.87,99.89)
    assert.equal(evaluate(p,target,quick,102).exit,'target')
    assert.equal(evaluate(p,iq(99.9,100.1),quick,102).exit,'stop')
    assert.equal(evaluate(p,{...target,source:'crypto'},quick,102),p)
    assert.equal(evaluate(p,bar(100+s),quick,102),p)
  })
  test(side+' can track an actual fill while collecting IQ candles',()=>{
    const p=position({pair:'BTC',side,now:101.4,source:'perp',bid:92,ask:93,entry:100})
    assert.equal(p.entry,100)
    assert.ok(Math.abs(move(p,100+s*.01)-.01)<1e-8)
    const g=iq(99.99,100.01,{ready:false,asof:110,trend:s>0?'down':'up',momentum:s>0?'down':'up'})
    assert.equal(evaluate(p,g,trend,111).exit,null)
    const ticks=[[101,90,110],[102,100+s*.2,100+s*.2],[103,100,100]]
    const closed=evaluate(p,{...g,ticks,quoteAt:103},trend,111)
    assert.equal(closed.exit,'trail')
    assert.equal(closed.at,103)
  })
}
test('warmup, invalid bid/ask, stale IQ and spread greater than the stop cannot prompt entries',()=>{
  const g=iq(100,100.1)
  assert.equal(entryCue(g,102,0,.05).enter,undefined)
  assert.equal(entryCue(g,102,0,.2).enter,true)
  assert.equal(entryCue({...g,ready:false},102,0,.2).enter,undefined)
  assert.ok(availability(iq(100,99),102,4,false))
  assert.ok(availability(iq(0,100),102,4,false))
  assert.ok(availability(g,107,4,false))
})
