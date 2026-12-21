"""Unauthenticated IQ Option public market data, without account or order APIs."""
from collections import deque
from email.utils import parsedate_to_datetime
from itertools import islice
import math
import time

from guide import HISTORY, MAX_DELAY, PERIODS, aggregate, direction

# The same ticker can have very different prices. IDs are from the public
# Historical Quotes catalogue. Check both the ticker and product on every read.
INSTRUMENTS = {
    'perp': {'BTC': 1979, 'ETH': 831, 'SOL': 2040, 'BNB': 1279, 'XRP': 1122},
    'crypto': {'BTC': 816, 'ETH': 818, 'SOL': 1543, 'XRP': 817},
}
QUOTES = 'https://api.iqoption.com/v1/fininfo/graphql'
HISTORICAL = 'https://api.iqoption.com/v3/quotes'
WINDOW = (HISTORY+2)*max(PERIODS.values())
REFERENCE_AGE = 3*3600


def read_quote(asset, source, pair, stamp):
    name = asset['name']
    if (asset['id'] != INSTRUMENTS[source][pair] or asset['ticker'] != pair
            or asset['type'] != 'Crypto' or asset['isOTC'] is not False
            or name.endswith('-PerpFuture') != (source == 'perp')):
        raise ValueError('IQ instrument mismatch')
    bid, ask = (float(asset['quotation'][k]) for k in ('bid', 'ask'))
    mid = (bid+ask)/2
    if not (0 < bid <= ask and math.isfinite(mid)):
        raise ValueError('Invalid IQ quote')
    change = ((asset.get('charts') or {}).get('d1') or {}).get('change')
    return dict(id=asset['id'], name=name, bid=bid, ask=ask, price=mid, time=stamp,
                change=change if isinstance(change, (float, int)) and math.isfinite(change) else None)


def candles(samples, step, phase):
    """Bucket actual observations only. Midpoint is chart price, never a fill."""
    bars = []
    for t, bid, ask in samples:
        start = t-(t-phase)%step
        mid = (bid+ask)/2
        if not bars or start != bars[-1][0]:
            # Constant weight: there is no trade volume in public IQ quotes.
            bars.append([start, mid, mid, mid, mid, 1])
        else:
            b = bars[-1]
            b[2], b[3], b[4] = max(b[2], mid), min(b[3], mid), mid
    return bars[-HISTORY-1:]


class IQFeed:
    def __init__(self, client):
        self.client = client
        self.wanted = {}
        self.quotes = {}
        self.samples = {}
        self.reference = {}
        self.retry_at = 0
        self.archive_retry_at = 0
        self.clock_offset = 0
        self.attempted = set()

    def watch(self, source, pair, step):
        self.wanted[source, pair, step] = time.time()

    def jobs(self, now):
        if now < self.retry_at:
            return {}
        jobs = {}
        for (source, pair, step), when in self.wanted.items():
            if now-when < 10:
                jobs['iq'] = .5
                ident = INSTRUMENTS[source][pair]
                ticks = self.samples.get(ident)
                ref = self.reference.get((ident, step))
                if (now >= self.archive_retry_at and ticks and
                        now-ticks[-1][0] <= MAX_DELAY and now-ticks[0][0] < 56*step
                        and (not ref or now-ref[-1][0] >= REFERENCE_AGE)):
                    jobs['archive', ident, step] = 60
        return jobs

    def check_response(self, response, archive=False):
        if response.status_code in (403, 429):
            delay = response.headers.get('retry-after', '')
            try:
                wait = int(delay) if delay.isdigit() else parsedate_to_datetime(delay).timestamp()-time.time()
            except (ValueError, TypeError, OverflowError):
                wait = 120
            if archive:
                self.archive_retry_at = time.time()+max(wait, 60)
            else:
                self.retry_at = time.time()+max(wait, 60)
        response.raise_for_status()

    async def prices(self):
        sent = time.time()
        # One fixed read-only query shared by viewers, limited to active product groups.
        sources = {s for (s, _, _), t in self.wanted.items() if sent-t < 10}
        items = [(s, pair, ident) for s in sorted(sources) for pair, ident in INSTRUMENTS[s].items()]
        if not items or sent < self.retry_at:
            return
        fields = 'id ticker name(source:TradeRoom) type isOTC quotation(instrument:MarginalCrypto){ask bid} charts{d1{change}}'
        query = 'query PublicPrices {' + ' '.join(
            f'q{i}:active(id:{i}){{{fields}}}' for _, _, i in items) + '}'
        try:
            response = await self.client.post(QUOTES, json={'query': query}, timeout=3)
        finally:
            self.attempted.update(sources)
        received = time.time()
        self.check_response(response)
        # This is the HTTP response second, NOT the transaction timestamp.
        stamp = int(parsedate_to_datetime(response.headers.get('Date', '')).timestamp())
        if (received-sent > 2 or not -1 <= received-stamp <= 3
                or int(response.headers.get('age', 0)) > 0):
            raise ValueError('Delayed IQ response')
        data = response.json().get('data') or {}
        updated = False
        for source, pair, ident in items:
            try:
                q = read_quote(data[f'q{ident}'], source, pair, stamp)
            except (ValueError, TypeError, KeyError, AttributeError):
                continue
            ticks = self.samples.setdefault(ident, deque(maxlen=WINDOW))
            if ticks and stamp <= ticks[-1][0]:
                continue
            if ticks and stamp-ticks[-1][0] > MAX_DELAY:
                ticks.clear()  # do not bridge outages or append old data to a new session
            ticks.append((stamp, q['bid'], q['ask']))
            self.quotes[ident] = q
            updated = True
        if not updated:
            raise ValueError('No newer valid IQ quotes')
        # Date truncates to whole seconds. Preserve the local fractional clock
        # when consistent with the broker's response, correct larger skew.
        self.clock_offset = min(max(0, stamp-received), stamp+1-sent)

    async def history(self, ident, step):
        # This public archive has a delay. Use it only for labeled historical
        # examples, never for live quotes, candle timing or position exits.
        end = (int(time.time())//60-31)*60
        if self.samples.get(ident):
            end = min(end, self.samples[ident][0][0])
        first = end-(HISTORY+1)*step
        rows = []
        for start in range(first, end, 3600):
            if time.time() < max(self.retry_at, self.archive_retry_at):
                return
            until = min(end, start+3600)
            r = await self.client.get(HISTORICAL, params=dict(
                active_id=ident, only_round='true', split_normalization='true',
                **{'from':start*1000, 'to':until*1000-1}))
            self.check_response(r, archive=True)
            for tick in r.json()['quotes']:
                t, price = tick['ts']/1000, float(tick['value'])
                if t != first+len(rows) or not math.isfinite(price) or price <= 0:
                    raise ValueError('Incomplete IQ archive')
                rows.append([int(t), price, price, price, price, 1])
        if len(rows) != end-first:
            raise ValueError('Missing seconds in IQ archive')
        self.reference[ident, step] = rows

    def snapshot(self, source, pair, step, phase, mode, rev, now):
        ids = INSTRUMENTS[source]
        quotes = {p:self.quotes[i] for p, i in ids.items() if i in self.quotes}
        sparks = {p:[(b+a)/2 for _, b, a in islice(reversed(self.samples[i]), 60)][::-1]
                  for p, i in ids.items() if i in self.samples}
        ident = ids[pair]
        ticks = self.samples.get(ident)
        if not ticks:
            return quotes, sparks, None
        bars = candles(ticks, step, phase)
        start = bars[-1][0]
        # Exclude the incomplete first candle as well as the forming one.
        closed = bars[int(ticks[0][0] > bars[0][0]):-1]
        reference = self.reference.get((ident, step))
        use_archive = (len(closed) < 55 and reference and
                       now-reference[-1][0] < REFERENCE_AGE and reference[-1][0] < ticks[0][0])
        required = 21 if use_archive else 55
        ready = len(closed) >= required
        result = dict(side='wait', model='wait')
        if ready:
            examples = aggregate(reference, step, phase)[:-1] if use_archive else None
            if examples:
                for bar in examples:
                    bar[5] = 1
            result = direction(closed, mode, examples)
            alt = 'quick' if mode=='trend' else 'trend'
            other = direction(closed, alt, examples)
            result['modes'] = {name:{k:view[k] for k in ('side','model','candle','horizon')}
                               for name,view in ((mode,result),(alt,other))}
        q = quotes[pair]
        revision = start*10000+(start-ticks[0][0])%10000 if len(bars)<HISTORY+1 else start*10000
        return quotes, sparks, dict(
            **result, source=source, instrument=ident, ready=ready, collected=len(closed),
            required=required, archived=bool(use_archive), step=step, asof=start, endAt=start+step,
            entryUntil=start+min(10, max(5, step//4)), bid=q['bid'], ask=q['ask'],
            quoteAt=q['time'], ticks=list(islice(reversed(ticks), 15))[::-1], current=bars[-1],
            revision=revision, bars=bars if rev != revision else None)
