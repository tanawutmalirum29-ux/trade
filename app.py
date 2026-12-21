import asyncio
from contextlib import asynccontextmanager, suppress
from copy import deepcopy
import json
import os
import secrets
from pathlib import Path
import time
from typing import Literal

from fastapi import FastAPI, HTTPException, Request
from fastapi.responses import JSONResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel
from fastapi.security import HTTPBasic
from portable import Settings, Snapshot, snapshot
from markets import Market
from strategy import (PAIRS, FRAMES, FEE, SLIP, MAX_AGE, BUY, SELL, START, initial, tick, enter,
                      close, settled, daily, fresh, log_event, backtest, position)

ROOT = Path(__file__).resolve().parent
FILE = Path(os.getenv('PULSE_FILE', ROOT/'state'/'paper.json'))
PASSWORD = os.getenv('PULSE_PASSWORD','')
HOSTED = any(os.getenv(k) for k in ('PULSE_DEPLOYED','RENDER','RAILWAY_ENVIRONMENT_ID'))
basic = HTTPBasic(auto_error=False)
market = Market()
account = initial()


def save(data=None):
    FILE.parent.mkdir(parents=True,exist_ok=True)
    tmp = FILE.with_suffix('.tmp')
    with tmp.open('w',encoding='utf8') as out:
        json.dump(account if data is None else data, out, ensure_ascii=False, allow_nan=False)
        out.flush()
        os.fsync(out.fileno())
    tmp.replace(FILE)


def process():
    before = (len(account['trades']), account['pos'], (account['bot'] or {}).get('evaluated'))
    tick(account, market.quotes, market.analysis, time.time())
    after = (len(account['trades']), account['pos'], (account['bot'] or {}).get('evaluated'))
    if before!=after:
        save()


@asynccontextmanager
async def life(app):
    if HOSTED and len(PASSWORD) < 16:
        raise RuntimeError('Set PULSE_PASSWORD to a private random password of 16+ ASCII characters.')
    if PASSWORD and (not PASSWORD.isascii() or not PASSWORD.isprintable()):
        raise RuntimeError('PULSE_PASSWORD must contain printable ASCII only.')
    if FILE.exists():
        account.update(json.loads(FILE.read_text(encoding='utf8')))
    if account['bot']:
        account['bot'] = None
        log_event(account,'บอทปิดเมื่อเริ่มเซิร์ฟเวอร์ใหม่',time.time())
        save()
    task = asyncio.create_task(market.loop(account,process))
    yield
    task.cancel()
    with suppress(asyncio.CancelledError):
        await task


app = FastAPI(lifespan=life,docs_url=None,redoc_url=None,openapi_url=None)


@app.middleware('http')
async def guard(request:Request, call_next):
    if PASSWORD and request.url.path != '/healthz':
        try:
            credentials = await basic(request)
        except HTTPException:
            credentials = None
        if (not credentials or credentials.username != 'pulse' or
                not secrets.compare_digest(credentials.password, PASSWORD)):
            return JSONResponse({'detail':'Login required'},401,
                                headers={'WWW-Authenticate':'Basic realm="PulseTrade"', 'Cache-Control':'no-store'})
    if request.method=='POST' and (request.headers.get('X-Pulse')!='paper' or
                                   request.headers.get('sec-fetch-site')=='cross-site'):
        return JSONResponse({'detail':'ใช้หน้าต่างเว็บส่วนตัวเพื่อส่งคำสั่ง'},403)
    res = await call_next(request)
    if PASSWORD:
        res.headers['X-Frame-Options']='DENY'
    if request.url.path.startswith('/api') or PASSWORD:
        res.headers['Cache-Control']='no-store'
    res.headers['X-Content-Type-Options']='nosniff'
    res.headers['Referrer-Policy']='no-referrer'
    return res


class Order(BaseModel):
    action: Literal['start','stop','buy','sell','settings','reset']
    pair: str
    frame: str
    config: Settings | None = None
    opened: float | None = None


def validate(pair,frame):
    if pair not in PAIRS or frame not in FRAMES:
        raise HTTPException(400,'ไม่รองรับคู่หรือช่วงเวลานี้')


def portfolio(now):
    a = account
    p = a['pos']
    q = market.quotes.get(p['pair']) if p else None
    pnl = settled(p,q['bid'],now,'')['pnl'] if q else 0
    return dict(**{k:a[k] for k in ('cash','pos','config','logs','bot')},
                trades=a['trades'][:200], total=len(a['trades']), unrealized=pnl,
                equity=a['cash'] + (p['cost']+pnl if p else 0), today=daily(a,now)+pnl)


@app.get('/healthz')
async def health():
    # Liveness only. A sleeping market feed is normal without a connected client.
    return {'ok': True}


@app.get('/api/backup')
async def backup():
    now = time.time()
    name = time.strftime('PulseTrade-%Y%m%d-%H%M%S.json',time.gmtime(now+7*3600))
    return JSONResponse(snapshot(account,now),
                        headers={'Content-Disposition':f'attachment; filename="{name}"'})


@app.post('/api/restore')
async def restore(data: Snapshot):
    if account != initial():
        raise HTTPException(409,'กู้คืนได้เฉพาะพอร์ตใหม่ เพื่อป้องกันข้อมูลเดิมถูกเขียนทับ')
    restored = data.portfolio()
    now = time.time()
    log_event(restored,'กู้คืนพอร์ตแล้ว · บอทปิดอยู่',now)
    save(restored)
    account.update(restored)
    return portfolio(now)


@app.get('/api/state')
async def state(pair:str='BTC', frame:str='5m', rev:int=0):
    validate(pair,frame)
    market.watch(pair,frame)
    data = market.series.get((pair,frame),{})
    q = market.quotes.get(pair)
    now = time.time()
    return dict(now=now, quotes=market.quotes, sparks=market.sparks, account=portfolio(now),
                signal=market.analysis(pair,frame), revision=data.get('revision',0),
                bars=data.get('bars') if rev!=data.get('revision') else None,
                plan=position(pair,frame,q['ask'],now,account['config'],'bot') if q else None,
                fee=FEE, slip=SLIP, maxAge=MAX_AGE, buy=BUY, sell=SELL, initial=START)


@app.get('/api/news')
async def news():
    market.active=time.time()
    return dict(time=market.news_time, items=market.news)


@app.post('/api/action')
async def action(order: Order):
    pair,frame,op = order.pair,order.frame,order.action
    validate(pair,frame)
    now = time.time()
    a = account
    q = market.quotes.get(pair)
    old = deepcopy(a)
    try:
        if op=='stop':
            a['bot']=None
            log_event(a,'ปิดบอท · หยุดเปิดสถานะใหม่',now)
        elif op=='sell':
            p = a['pos']
            if not p or p['opened']!=order.opened or p['pair']!=pair:
                raise ValueError('สถานะนี้ปิดแล้ว')
            if not fresh(q,now):
                raise ValueError('รอราคาใหม่เพื่อปิดสถานะ')
            close(a,q['bid'],now,'manual')
        elif a['bot'] or a['pos']:
            raise ValueError('โปรดปิดบอทและสถานะเดิมก่อน')
        elif op=='reset':
            a.update(initial())
        elif op=='settings':
            if not order.config:
                raise ValueError('โปรดตรวจสอบการตั้งค่า')
            a['config']=order.config.model_dump()
            log_event(a,'บันทึกการจัดการความเสี่ยงแล้ว',now)
        else:
            if not order.config or a['config']!=order.config.model_dump():
                raise ValueError('การตั้งค่าเปลี่ยนแปลง กรุณาตรวจสอบใหม่')
            if op=='buy':
                enter(a,pair,frame,q,now,'manual')
            else:
                if not fresh(q,now) or not market.analysis(pair,frame):
                    raise ValueError('รอราคาและสัญญาณล่าสุดก่อนเปิดบอท')
                if daily(a,now)<=-a['config']['limit'] or a['cash']<a['config']['amount']:
                    raise ValueError('ถึงขีดจำกัดขาดทุนหรือยอดคงเหลือไม่พอ')
                a['bot']=dict(pair=pair,frame=frame,evaluated=-1,started=now)
                log_event(a,f'เปิดบอท {pair}/USDT · {frame}',now)
        save()
    except ValueError as e:
        a.update(old)
        raise HTTPException(400,str(e)) from e
    return portfolio(now)


@app.get('/api/backtest')
async def test(pair:str,frame:str):
    validate(pair,frame)
    market.watch(pair,frame)
    if not market.analysis(pair,frame):
        raise HTTPException(409,'กำลังโหลดข้อมูลย้อนหลัง กรุณาลองอีกครั้ง')
    bars = market.series[pair,frame]['bars'][:-1]
    config = account['config'].copy()
    result = await asyncio.to_thread(backtest,pair,frame,bars,config)
    return dict(**result,pair=pair,frame=frame,config=config)


app.mount('/',StaticFiles(directory=ROOT/'static',html=True),name='static')
