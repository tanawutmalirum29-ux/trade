"""Read-only public data. No exchange account credentials or order APIs."""
import asyncio
from email.utils import parsedate_to_datetime
import json
import logging
from html import unescape
import math
import re
import time
from urllib.parse import urlparse
import xml.etree.ElementTree as ET
import httpx

from guide import HISTORY, PERIODS, valid_seconds
from iq import IQFeed
from strategy import FRAMES, PAIRS, features, signal

log = logging.getLogger(__name__)
BASE = 'https://data-api.binance.vision/api/v3/'
FEEDS = {
    'CoinDesk': ('https://www.coindesk.com/arc/outboundfeeds/rss/', ('www.coindesk.com','coindesk.com')),
    'Decrypt': ('https://decrypt.co/feed', ('decrypt.co','www.decrypt.co')),
}


def parse_news(raw, source='CoinDesk'):
    items = []
    for item in ET.fromstring(raw).findall('./channel/item'):
        url = item.findtext('link', '').strip()
        if urlparse(url).hostname not in FEEDS[source][1] or not url.startswith('https://'):
            continue
        title = item.findtext('title', '').strip()
        if not title:
            continue
        try:
            when = parsedate_to_datetime(item.findtext('pubDate','')).timestamp()
        except (ValueError, TypeError, OverflowError):
            continue
        words = set(re.findall('[a-z]+', title.lower()))
        positive = {'surge','surges','rally','rallies','jumps','soars','gain','gains','bullish','rises','inflows','approval','rebounds','climbs','breakout','record'}
        negative = {'hack','hacked','exploit','crash','falls','drops','bearish','selloff','outflows','plunges','slips','loss','losses','fraud','slides','ban','tumbles','dips'}
        tone = len(words & positive)-len(words & negative)
        coins = [k for k,name in zip(PAIRS,('bitcoin','ethereum','solana','binance','ripple'))
                 if k.lower() in words or name in words]
        description = unescape(item.findtext('description','')[:4000])
        summary = ' '.join(re.sub('<[^>]*>', ' ', description).split())[:480]
        items.append(dict(title=title, source=source, url=url, time=when, coins=coins, tone=tone,
                          summary=summary if summary!=title else '',seen=int(time.time())))
    return sorted(items,key=lambda x:-x['time'])[:30]


class Market:
    def __init__(self):
        self.client = httpx.AsyncClient(timeout=10)
        self.iq = IQFeed(self.client)
        self.quotes = {}
        self.series = {}
        self.sparks = {}
        self.news = []
        self.news_time = 0
        self.news_retry = {}
        self.wanted = {}
        self.guide_wanted = {}
        self.seconds = {}
        self.running = set()
        self.last = {}
        self.cooldown = 0
        self.active = time.time()

    def watch(self, pair, frame):
        self.active = self.wanted[pair, frame] = time.time()

    def watch_guide(self, pair, step):
        self.active = self.guide_wanted[pair, step] = time.time()

    async def second_history(self, pair):
        """Share one rolling 1s feed across all guide windows for this asset."""
        now = time.time()
        step = max((s for (p, s), t in self.guide_wanted.items()
                    if p == pair and now - t < 10), default=0)
        if not step:
            return

        async def page(limit, **params):
            data = await self.query('klines', dict(symbol=pair+'USDT', interval='1s',
                                                   limit=limit, **params))
            return [[v[0]//1000, *map(float, v[1:6])] for v in data]

        old = self.seconds.get(pair, [])
        # Always re-read the forming second, including after short disconnects.
        gap = int(now) - old[-1][0] if old else 1000
        recent = await page(min(1000, max(8, gap+5)))
        if not recent or (old and recent[-1][0] < old[-1][0]):
            return
        rows = recent
        if old and recent[0][0] <= old[-1][0]:
            rows = old[:max(0, recent[0][0]-old[0][0])] + recent
        need = (HISTORY+1)*step
        if len(rows) < need:
            # Fetch only missing earlier pages, ending just before the new data.
            pages = (need-len(rows)+999)//1000
            earlier = await asyncio.gather(*(
                page(1000, endTime=(rows[0][0]-i*1000)*1000-1)
                for i in reversed(range(pages))))
            rows = [b for part in earlier for b in part] + rows
        rows = rows[-(HISTORY+1)*max(PERIODS.values()):]
        if len(rows) < need or not valid_seconds(rows) or rows[-1][0] > time.time()+1:
            raise ValueError('Incomplete second history')
        self.seconds[pair] = rows

    def analysis(self, pair, frame):
        data = self.series.get((pair,frame))
        if data and data['bars'][-1][0] == int(time.time()//FRAMES[frame])*FRAMES[frame]:
            return data['signal']

    async def query(self, route, params):
        r = await self.client.get(BASE + route, params=params)
        if r.status_code in (429,418):
            self.cooldown = time.time()+int(r.headers.get('retry-after', 120))
        r.raise_for_status()
        return r.json()

    async def prices(self):
        names = json.dumps([p+'USDT' for p in PAIRS], separators=(',',':'))
        data = await self.query('ticker/24hr', {'symbols':names})
        for row in data:
            pair = row['symbol'].removesuffix('USDT')
            q = dict(time=row['closeTime']/1000, bid=float(row['bidPrice']), ask=float(row['askPrice']),
                     price=float(row['lastPrice']), high=float(row['highPrice']), low=float(row['lowPrice']),
                     volume=float(row['quoteVolume']), change=float(row['priceChangePercent']))
            if (pair in PAIRS and all(math.isfinite(n) for n in q.values()) and
                q['ask'] >= q['bid'] > 0 and q['price']>0 and
                self.quotes.get(pair,{}).get('time',0) < q['time'] <= time.time()+3):
                self.quotes[pair] = q

    async def history(self,key):
        pair, frame = key
        prev = self.series.get(key)
        step = FRAMES[frame]
        latest = int(time.time()//step)*step
        if prev and latest - prev['bars'][-1][0] < 4*step:
            limit = 6
        else:
            limit = 720
        data = await self.query('klines', dict(symbol=pair+'USDT', interval=frame, limit=limit))
        bars = [[v[0]//1000,*map(float,v[1:6])] for v in data]
        if prev:
            if bars[-1][0] < prev['bars'][-1][0]:
                return
            bars = ([b for b in prev['bars'] if b[0]<bars[0][0]] + bars)[-720:]
        if len(bars)<680 or any(b[0]-a[0]!=step for a,b in zip(bars,bars[1:])):
            raise ValueError('Incomplete history')
        if not prev or prev['bars'][-1][0] != bars[-1][0]:
            fs = features(bars[:-1])
            model = signal(fs,len(fs)-1)
            model['asof'] = bars[-1][0]
        else:
            model = prev['signal']
        self.series[key] = dict(bars=bars,signal=model,revision=time.time_ns()//1000000)
        if frame=='15m':
            self.sparks[pair] = [b[4] for b in bars[-96:]]

    async def headlines(self):
        for source, (url, _) in FEEDS.items():
            now = time.time()
            if now < self.news_retry.get(source,0):
                continue
            try:
                r = await self.client.get(url,follow_redirects=True)
                if r.status_code == 429:
                    retry = r.headers.get('retry-after','')
                    try:
                        wait = int(retry) if retry.isdigit() else parsedate_to_datetime(retry).timestamp() - now
                    except (ValueError, TypeError, OverflowError):
                        wait = 900
                    self.news_retry[source] = now + max(300,wait)
                    log.info('%s news temporarily rate limited',source)
                    continue
                r.raise_for_status()
                items = parse_news(r.content,source)
                if items:
                    self.news, self.news_time = items, time.time()
                    return
            except (httpx.HTTPError,ET.ParseError,ValueError):
                log.info('%s feed unavailable',source)
            self.news_retry[source] = now + 300

    async def update(self, key):
        try:
            if key=='ticker':
                await self.prices()
            elif key=='news':
                await self.headlines()
            elif key=='iq':
                await self.iq.prices()
            elif key[0]=='archive':
                await self.iq.history(*key[1:])
            elif key[1]=='1s':
                await self.second_history(key[0])
            else:
                await self.history(key)
        except Exception as e:
            log.warning('Public feed %s: %s',key,e)
        finally:
            self.last[key] = time.time()
            self.running.remove(key)

    async def loop(self, account, process):
        tasks = set()
        self.watch('BTC','5m')
        try:
            while True:
                now = time.time()
                for item in (account['bot'], account['pos']):
                    if item:
                        self.watch(item['pair'],item['frame'])
                if now-self.active<60:
                    jobs = {'ticker':2.5,'news':300}
                    jobs.update(self.iq.jobs(now))
                    jobs.update({(p,'15m'):180 if p in self.sparks else 12 for p in PAIRS})
                    for (pair, _), when in self.guide_wanted.items():
                        if now-when < 10:
                            jobs[pair, '1s'] = .5
                    for key, when in self.wanted.items():
                        if now-when<45:
                            step = FRAMES[key[1]]
                            jobs[key] = 20 if self.analysis(*key) and now%step>4 else 3
                    for key, delay in jobs.items():
                        if key not in ('news','iq') and key[0]!='archive' and now<self.cooldown:
                            continue
                        if key not in self.running and now-self.last.get(key,0)>delay:
                            self.running.add(key)
                            task = asyncio.create_task(self.update(key))
                            tasks.add(task)
                            task.add_done_callback(tasks.discard)
                    process()
                await asyncio.sleep(.5)
        finally:
            for task in tasks:
                task.cancel()
            await asyncio.gather(*tasks,return_exceptions=True)
            await self.client.aclose()
