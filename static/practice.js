// Optional broker-authorized connection. No Wut input. OAuth and orders stay
// between this tab and the broker. The only eligible wallet is an SDK Demo.
const servers=['wss://ws.iqoption.com/echo/websocket','wss://ws.trade.iqoption.com/echo/websocket']
const positive=v=>Number.isFinite(v)&&v>0
const requireOK=(condition,message)=>{if(!condition)throw Error(message)}
export const STUDY_MIN=20
const later=ms=>new Promise(resolve=>setTimeout(resolve,ms))

export async function connectPractice({clientId,platform,accessToken,server},notice){
  requireOK(servers.includes(server)&&Number.isSafeInteger(platform)&&platform>0&&Number.isSafeInteger(clientId)&&clientId>0&&accessToken,
            'กรอกข้อมูล OAuth ที่ได้รับอนุมัติให้ครบ')
  const api=await import('./sdk/quadcode.js')
  const auth=new api.OAuthMethod({apiBaseUrl:'https://api.iqoption.com',clientId,
    redirectUri:location.origin+'/studio',accessToken})
  let sdk
  try{
    sdk=await api.ClientSdk.create(server,platform,auth)
    const [balances,positions,orders,margin,quotes,state]=await Promise.all([
      sdk.balances(),sdk.positions(),sdk.orders(),sdk.marginCrypto(),sdk.quotes(),sdk.wsConnectionState()])
    const bot=new Practice({api,sdk,balances,positions,orders,margin,quotes},notice)
    bot.wallet()
    state.subscribeOnStateChanged(s=>{if(s!=='connected'){bot.failed=true;bot.halt('การเชื่อมต่อ IQ ขาดช่วง ตรวจในแอป')}})
    return bot
  }catch{
    await sdk?.shutdown().catch(()=>{})
    throw Error('ยังยืนยันบัญชีฝึกหัดไม่ได้ ตรวจสิทธิ์ API, Platform ID และยอด Demo สกุล USD')
  }
}

export class Practice{
  constructor(deps,notice){
    Object.assign(this,deps)
    this.notice=notice
    this.plan=null
    this.busy=false
    this.pending=false
    this.order=null
    this.generation=0
    this.lastBar=null
    this.failed=false
  }
  wallet(){
    const owner=this.sdk.userProfile.userId
    const demos=this.balances.getBalances().filter(b=>b.type===this.api.BalanceType.Demo&&
      b.type==='demo'&&b.userId===owner&&b.currency==='USD'&&Number.isSafeInteger(b.id)&&b.id>0)
    requireOK(Number.isSafeInteger(owner)&&owner>0&&demos.length===1,'ไม่พบบัญชี Demo USD ที่ยืนยันได้เพียงบัญชีเดียว')
    const wallet=demos[0]
    requireOK(!this.plan||this.plan.wallet===wallet.id&&this.plan.owner===owner,'บัญชีเปลี่ยนแล้ว')
    return wallet
  }
  halt(msg){
    ++this.generation
    this.plan=null
    this.notice(msg+(this.order||this.pending?' · อาจมีดีลเปิดอยู่ ตรวจ IQ ก่อนเสมอ':''))
  }
  async disconnect(){
    this.halt('หยุดบอท IQ แล้ว')
    this.failed=true
    await this.sdk.shutdown()
  }
  empty(wallet){
    requireOK(this.positions.getOpenedPositions().every(p=>positive(p.balanceId)&&p.balanceId!==wallet.id)&&
      this.orders.getAllOrders().every(o=>positive(o.userBalanceId)&&o.userBalanceId!==wallet.id),
      'มีดีลหรือคำสั่งเดิม หรือระบุบัญชีไม่ได้')
  }
  async prepare(g){
    requireOK(!this.failed&&!this.order&&!this.plan&&!this.busy,'หยุดและตรวจดีลเดิมก่อน')
    const wallet=this.wallet()
    this.empty(wallet)
    const underlying=this.margin.getUnderlyingsAvailableForTradingAt(this.sdk.currentTime())
      .find(u=>u.activeId===g.instrument)
    requireOK(underlying,'บัญชีนี้ไม่เปิดให้ซื้อขายสัญญาที่เลือก')
    const instruments=await underlying.instruments()
    const matches=instruments.getAvailableForBuyAt(this.sdk.currentTime())
      .filter(i=>i.activeId===g.instrument&&!i.isSuspended&&i.marginInstrumentType==='crypto')
    requireOK(matches.length===1,'ยืนยันสัญญา Margin Crypto ที่ตรงกันเพียงรายการเดียวไม่ได้')
    const item=matches[0]
    const count=item.minQty*item.lotSize
    requireOK(positive(count),'ตรวจขนาดขั้นต่ำไม่ได้')
    const quote=await this.quotes.getCurrentQuoteForActive(g.instrument)
    return {item,instruments,count,quote,instrument:g.instrument,wallet:wallet.id,owner:wallet.userId}
  }
  arm(setup,settings){
    const {limit,rounds,studied,key}=settings
    requireOK(!this.failed&&!this.plan&&!this.busy&&!this.order&&this.wallet().id===setup.wallet&&
      setup.owner===this.sdk.userProfile.userId,'บัญชีหรือการเชื่อมต่อเปลี่ยน')
    requireOK(positive(limit)&&Number.isInteger(rounds)&&rounds>=1&&rounds<=10&&
      Number.isInteger(studied)&&studied>=STUDY_MIN&&key,
      'รอผลการศึกษาหรือระบุขีดจำกัดให้ครบ')
    this.empty(this.wallet())
    this.plan={...setup,limit,rounds,key}
    this.notice('พร้อมเฉพาะ Demo · รอสัญญาณใหม่')
  }
  live(g,key){
    const c=this.plan
    requireOK(c&&c.key===key&&g.instrument===c.instrument,'กราฟเปลี่ยน')
    const q=c.quote
    const age=this.sdk.currentTime()-q.time
    requireOK(q.activeId===g.instrument&&q.phase==='T'&&age>=-500&&age<4000&&positive(q.bid)&&positive(q.ask)&&
      q.ask>=q.bid,'ราคา SDK ไม่พร้อม')
    const tolerance=Math.max(g.ask*.0001,(g.ask-g.bid)*.6)
    requireOK(Math.abs(q.bid-g.bid)<=tolerance&&Math.abs(q.ask-g.ask)<=tolerance,'ราคา IQ ต่างจากกราฟ')
    return q
  }
  ownPosition(){
    const o=this.order
    if(!o)return null
    const id=this.wallet().id
    requireOK(o.wallet===id&&o.owner===this.sdk.userProfile.userId,'เจ้าของดีลไม่ตรง')
    const found=this.positions.getOpenedPositions().filter(p=>p.balanceId===id&&p.userId===o.owner&&
      p.instrumentType==='marginal-crypto'&&p.activeId===o.instrument&&p.status==='open'&&
      p.orderIds?.length===1&&p.orderIds[0]===o.id&&positive(p.externalId))
    return found.length===1?found[0]:null
  }
  async open(g,side,key,valid){
    if(!this.plan||this.order||this.busy||this.failed||this.lastBar===g.asof||!valid())return
    this.busy=true
    this.lastBar=g.asof
    const gen=this.generation, c=this.plan
    let submitted=false
    try{
      this.live(g,key)
      requireOK((side==='up'||side==='down')&&g.ready&&side===g.side,'ทิศทางไม่ตรง')
      const up=side==='up'
      const wallet=this.wallet()
      this.empty(wallet)
      const direction=up?this.api.MarginDirection.Buy:this.api.MarginDirection.Sell
      const calc=await this.margin.calculateMargin(c.item,c.count,wallet,direction)
      if(gen!==this.generation||!valid())return
      const quote=this.live(g,key)
      requireOK(positive(calc.margin)&&calc.margin<=c.limit,'มาร์จินเกินวงเงินที่ตั้งไว้หรือไม่ทราบค่า')
      const item=c.instruments.getAvailableForBuyAt(this.sdk.currentTime()).find(i=>i.id===c.item.id)
      requireOK(item&&item.activeId===g.instrument&&item.marginInstrumentType==='crypto'&&!item.isSuspended&&
        (up?item.allowLongPosition:item.allowShortPosition)&&item.minQty*item.lotSize===c.count,'สัญญาเปลี่ยน')
      const entry=up?quote.ask:quote.bid, sign=up?1:-1
      requireOK(100*(quote.ask-quote.bid)/entry<.05,'สเปรดสูงเกินไป')
      const level=pct=>new this.api.MarginTradingTPSL(this.api.MarginTradingTPSLType.Price,
        Number((entry*(1+sign*pct/100)).toPrecision(10)))
      const demo=this.wallet()
      this.empty(demo)
      if(!valid()||gen!==this.generation)return
      this.pending=submitted=true
      // Protective levels are submitted with the market order, not added later.
      const result=await this.margin.buy(item,direction,c.count,demo,level(-.05),level(.10))
      requireOK(Number.isSafeInteger(result.id)&&result.id>0,'ไม่ได้เลขคำสั่ง')
      this.order={id:result.id,instrument:g.instrument,side,wallet:demo.id,owner:demo.userId,
        opened:g.asof,gen}
      c.rounds--
      for(let i=0;i<16;i++){
        if(this.ownPosition()){
          this.notice('ยืนยันดีล Demo #'+result.id+(this.plan?' · เฝ้าจุดปิด':' · ตรวจใน IQ'))
          return
        }
        await later(300)
      }
      throw Error('ยังยืนยันผลเปิดไม่ได้')
    }catch(e){
      if(submitted)this.failed=true
      this.halt(submitted?'ผลส่งคำสั่งไม่ชัดเจน · หยุดและไม่ส่งซ้ำ':e.message)
    }finally{this.pending=false;this.busy=false}
  }
  async monitor(g,verdict,key){
    if(!this.order||this.busy||!this.plan||this.failed)return
    const o=this.order
    this.busy=true
    try{
      const p=this.ownPosition()
      requireOK(p&&o.gen===this.generation&&positive(p.openQuote),'ดีลหายไปหรือถูกปิดแล้ว ตรวจผลใน IQ')
      const q=this.live(g,key)
      const pct=o.side==='up'?(q.bid/p.openQuote-1)*100:(1-q.ask/p.openQuote)*100
      const reversal=g.asof>o.opened&&verdict?.asof===g.asof&&verdict.matched!==false&&
        (verdict.close===o.side||verdict.close==='both')
      const opposite=o.side==='up'?'down':'up'
      if(pct<.10&&pct>-.05&&!(reversal&&g.momentum===opposite))return
      requireOK(this.ownPosition()===p,'ยืนยันเจ้าของสถานะไม่ได้')
      await p.sell()
      for(let i=0;i<16;i++){
        if(!this.positions.getOpenedPositions().some(r=>r.externalId===p.externalId&&r.balanceId===o.wallet)){
          this.order=null
          this.lastBar=g.asof
          if(!this.plan)this.notice('ยืนยันการปิดดีลแล้ว · หยุดบอทแล้ว')
          else if(!this.plan.rounds)this.halt('ครบจำนวนดีลแล้ว · ยืนยันการปิดดีลแล้ว')
          else this.notice('ปิดดีลฝึกหัดแล้ว · เหลือ '+this.plan.rounds+' รอบ')
          return
        }
        await later(300)
      }
      throw Error('ยังไม่ยืนยันการปิด')
    }catch{
      this.failed=true
      this.halt('ไม่พบดีลเดิมหรือยืนยันการปิดไม่ได้ ตรวจผลใน IQ')
    }finally{this.busy=false}
  }
}
