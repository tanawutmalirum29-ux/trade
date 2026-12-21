import asyncio
from contextlib import asynccontextmanager, suppress
from copy import deepcopy
import json
import os
from pathlib import Path
import time
from typing import Literal

from fastapi import FastAPI, HTTPException, Request
from fastapi.responses import JSONResponse, FileResponse, RedirectResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel
from access import COOKIE, PUBLIC, SIGN_IN, Credentials, Sessions
from portable import Settings, Snapshot, snapshot
from markets import Market
from studio import Studio
from guide import PERIODS, MAX_DELAY, guide_snapshot
from iq import INSTRUMENTS
from strategy import (PAIRS, FRAMES, FEE, SLIP, MAX_AGE, BUY, SELL, START, initial, tick, enter,
                      close, settled, daily, fresh, log_event, backtest, position, activity, day)

ROOT = Path(__file__).resolve().parent
FILE = Path(os.getenv('PULSE_FILE', ROOT/'state'/'paper.json'))
PASSWORD = os.getenv('PULSE_PASSWORD','')
HOSTED = any(os.getenv(k) for k in ('PULSE_DEPLOYED','RENDER','RAILWAY_ENVIRONMENT_ID'))
sessions = Sessions()
studio = Studio()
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
    if HOSTED and len(PASSWORD.strip()) < 16:
        raise RuntimeError('Set PULSE_PASSWORD to a private random password of 16+ characters.')
    if PASSWORD and (not PASSWORD.isprintable() or len(PASSWORD)>1024):
        raise RuntimeError('PULSE_PASSWORD must contain printable characters only (max 1024).')
    if FILE.exists():
        account.update(json.loads(FILE.read_text(encoding='utf8')))
    if account['bot']:
        account['bot'] = None
        log_event(account,'บอทปิดเมื่อเริ่มเซิร์ฟเวอร์ใหม่',time.time())
        save()
    if os.getenv('RENDER_GIT_COMMIT'):
        # Bounded startup check from the deployment network. Health probes never poll IQ.
        market.iq.watch('perp', 'BTC', 10)
    async def expire_models():
        while True:
            await asyncio.sleep(30)
            studio.prune(sessions)

    tasks = [asyncio.create_task(market.loop(account,process)), asyncio.create_task(expire_models())]
    try:
        yield
    finally:
        for task in tasks:
            task.cancel()
        for task in tasks:
            with suppress(asyncio.CancelledError):
                await task


app = FastAPI(lifespan=life,docs_url=None,redoc_url=None,openapi_url=None)


@app.middleware('http')
async def guard(request:Request, call_next):
    path = request.url.path
    if request.method=='POST' and (request.headers.get('X-Pulse')!='paper' or
                                   request.headers.get('sec-fetch-site')=='cross-site'):
        res = JSONResponse({'detail':'โปรดเปิดเว็บไซต์โดยตรงแล้วลองอีกครั้ง'},403)
    elif PASSWORD and path not in PUBLIC and not sessions.allows(request):
        if request.method in ('GET','HEAD') and path in SIGN_IN:
            res = FileResponse(ROOT/'static'/'login.html', media_type='text/html')
        elif path.startswith('/api/'):
            res = JSONResponse({'detail':'กรุณาเข้าสู่ระบบอีกครั้ง'},401)
        else:
            res = RedirectResponse('/login',status_code=303)
    elif path in ('/login','/login.html'):
        res = RedirectResponse('/',status_code=303)
    else:
        res = await call_next(request)
    if PASSWORD:
        res.headers['X-Frame-Options']='DENY'
        res.headers['Content-Security-Policy']=(
            "default-src 'self'; style-src 'self' 'unsafe-inline'; "
            "img-src 'self' data: blob:; connect-src 'self' wss://ws.iqoption.com wss://ws.trade.iqoption.com; "
            "object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'"
        )
    if path.startswith('/api') or PASSWORD:
        res.headers['Cache-Control']='no-store'
    res.headers['X-Content-Type-Options']='nosniff'
    res.headers['Referrer-Policy']='no-referrer'
    return res


@app.post('/api/login')
async def login(request:Request):
    # Avoid putting invalid password data into framework validation responses.
    try:
        data = Credentials.model_validate_json(await request.body())
        data.password.get_secret_value().encode()
    except ValueError:
        raise HTTPException(400,'กรุณาตรวจสอบรหัสผ่านแล้วลองอีกครั้ง') from None
    return sessions.create(request,data,PASSWORD,HOSTED or request.url.scheme=='https')


@app.get('/api/session')
async def session():
    return {'authenticated':bool(PASSWORD)}


@app.post('/api/logout')
async def logout(request:Request):
    studio.forget(request.cookies.get(COOKIE))
    sessions.revoke(request)
    response = JSONResponse({'ok':True})
    response.delete_cookie(COOKIE,path='/',secure=HOSTED or request.url.scheme=='https',httponly=True)
    return response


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
                activity=activity(a,market.quotes,market.analysis,now),
                closedToday=sum(day(t['closed'])==day(now) for t in a['trades']),
                trades=a['trades'][:200], total=len(a['trades']), unrealized=pnl,
                equity=a['cash'] + (p['cost']+pnl if p else 0), today=daily(a,now)+pnl)


@app.get('/healthz')
async def health():
    # Liveness only. A sleeping market feed is normal without a connected client.
    if os.getenv('RENDER_GIT_COMMIT'):
        return {'ok': True, 'revision': os.environ['RENDER_GIT_COMMIT'][:12],
                'iqQuoteReceived': INSTRUMENTS['perp']['BTC'] in market.iq.quotes,
                'iqHistoryReceived': (INSTRUMENTS['perp']['BTC'], 10) in market.iq.reference}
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
    return dict(now=now, canLogout=bool(PASSWORD), quotes=market.quotes, sparks=market.sparks, account=portfolio(now),
                signal=market.analysis(pair,frame), revision=data.get('revision',0),
                bars=data.get('bars') if rev!=data.get('revision') else None,
                plan=position(pair,frame,q['ask'],now,account['config'],'bot') if q else None,
                fee=FEE, slip=SLIP, maxAge=MAX_AGE, buy=BUY, sell=SELL, initial=START)


@app.get('/api/guide')
async def guide(pair: str = 'BTC', frame: str = '10s', mode: Literal['trend','quick'] = 'trend',
                phase: int = 0, rev: int = 0, source: Literal['perp','crypto','binance'] = 'binance'):
    step = PERIODS.get(frame)
    if pair not in PAIRS or not step or not 0 <= phase < step:
        raise HTTPException(400, 'โปรดตรวจสอบคู่เทรดและเวลาแท่ง')
    if source != 'binance':
        if pair not in INSTRUMENTS[source]:
            raise HTTPException(400, 'ไม่มีสัญญานี้ในแหล่งราคาที่เลือก')
        market.active = time.time()
        iq = market.iq
        iq.watch(source, pair, step)
        now = market.active + iq.clock_offset
        quotes, sparks, data = iq.snapshot(source, pair, step, phase, mode, rev, now)
        return dict(now=now, canLogout=bool(PASSWORD), quotes=quotes, sparks=sparks,
                    maxAge=MAX_DELAY, maxDelay=MAX_DELAY, source=source, guide=data,
                    unavailable=data is None and (source in iq.attempted or market.active < iq.retry_at),
                    paperActive=bool(account['bot'] or account['pos']))
    market.watch_guide(pair, step)
    guide = guide_snapshot(market.seconds.get(pair, []), step, phase, mode, rev)
    return dict(now=time.time(), canLogout=bool(PASSWORD), quotes=market.quotes, source=source,
                sparks=market.sparks, maxAge=MAX_AGE, maxDelay=MAX_DELAY,
                paperActive=bool(account['bot'] or account['pos']), guide=guide)


@app.get('/api/news')
async def news():
    market.active=time.time()
    return dict(time=market.news_time, items=market.news,
                delayed=bool(market.last.get('news') and not market.news or
                             market.news_time and time.time()-market.news_time>600))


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
            a['paused']=None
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
            a['paused']=None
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
                a['paused']=None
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


@app.get('/studio')
async def studio_page():
    return FileResponse(ROOT/'static'/'studio.html',media_type='text/html')


studio.attach(app,market,lambda:sessions,lambda:PASSWORD)
app.mount('/',StaticFiles(directory=ROOT/'static',html=True),name='static')
