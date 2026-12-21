"""Spot paper strategy. All timestamps use seconds since Unix epoch."""
from dataclasses import dataclass
from heapq import nsmallest
from math import log

PAIRS = ('BTC', 'ETH', 'SOL', 'BNB', 'XRP')
FRAMES = {'1m': 60, '3m': 180, '5m': 300, '15m': 900, '30m': 1800, '1h': 3600, '4h': 14400}
FEE = .001
SLIP = .0002
START = 10000.
HORIZON = 5
BUY = 65
SELL = 35
MAX_AGE = 20
BACKTEST_HALF_SPREAD = .0001


def day(t):
    return int((t + 7 * 3600) // 86400)


def fresh(q, now):
    return bool(q) and -3 <= now - q['time'] <= MAX_AGE


@dataclass
class Feature:
    x: tuple
    c: float
    fast: float
    slow: float
    rsi: float
    relative: float


def features(bars):
    """EMA, Wilder RSI and volatility-normalized features. No future input."""
    fast = slow = prev = bars[0][4]
    up = down = atr = vol = 0
    out = []
    for i, (_, o, h, l, c, v) in enumerate(bars):
        fast += (c - fast) / 5
        slow += (c - slow) / 11
        k = min(14, i+1)
        up += (max(0, c-prev) - up) / k
        down += (max(0, prev-c) - down) / k
        rsi = 100 * up / (up+down) if up+down else 50
        atr += (max(h-l, abs(h-prev), abs(l-prev)) - atr) / k
        scale = max(atr, c * 1e-6)
        vol += (v - vol) / min(i+1, 20)
        rel = v / vol if vol else 0
        x = ((c-fast)/scale, (fast-slow)/scale, (rsi-50)/15,
             (c-bars[max(0,i-3)][4])/scale, (c-o)/scale, log(1+rel))
        out.append(Feature(x, c, fast, slow, rsi, rel))
        prev = c
    return out


def entry_checks(score, fast, slow, rsi):
    return dict(score=score >= BUY, trend=fast > slow, rsi=50 <= rsi <= 75)


def nearest(fs, i, horizon, count, probe=None):
    """Only consider examples whose complete outcome is known at i."""
    indices = range(max(35, i-360), i-horizon+1)
    f = probe or fs[i]
    return nsmallest(count, indices, key=lambda j:
                     sum((a-b)**2 for a,b in zip(f.x, fs[j].x)))


def signal(fs, i):
    """k-NN on preceding, fully labeled examples, plus trend confirmation."""
    f = fs[i]
    neighbors = nearest(fs, i, HORIZON, 25)
    wins = sum(fs[j+HORIZON].c > fs[j].c for j in neighbors)
    trend = (1 if f.fast > f.slow else -1 if f.fast < f.slow else 0)
    momentum = max(-1, min(1, (f.rsi-50)/20))
    score = round(50 + 0.60 * (100 * wins / len(neighbors) - 50) + 12 * trend + 8 * momentum)
    checks = entry_checks(score, f.fast, f.slow, f.rsi)
    enter = all(checks.values())
    side = 'buy' if enter else 'sell' if score <= SELL else 'wait'
    return dict(score=score, side=side, fast=f.fast, slow=f.slow, rsi=f.rsi,
                volume=f.relative, wins=wins, count=len(neighbors), checks=checks)


def position(pair, frame, ask, now, cfg, source):
    price = ask * (1 + SLIP)
    budget = cfg['amount']
    qty = budget / (1+FEE) / price
    return dict(pair=pair, frame=frame, entry=price, qty=qty, cost=budget,
                breakeven=budget/(qty*(1-FEE)*(1-SLIP)),
                tp=price*(1+cfg['tp']/100), sl=price*(1-cfg['sl']/100),
                opened=now, source=source, expires=now + FRAMES[frame]*HORIZON if source=='bot' else None)


def settled(pos, bid, now, reason):
    price = bid * (1-SLIP)
    proceeds = pos['qty'] * price * (1-FEE)
    return dict(**pos, exit=price, closed=now, reason=reason, pnl=proceeds-pos['cost'],
                fees=FEE * pos['qty'] * (pos['entry']+price))


def close_reason(p, bid, now, side):
    if bid <= p['sl']:
        return 'stop'
    if bid >= p['tp']:
        return 'target'
    if p['source'] == 'bot':
        if now >= p['expires']:
            return 'timeout'
        if side == 'sell':
            return 'signal'


def initial():
    return dict(cash=START, pos=None, trades=[], logs=[], bot=None, lastExit=0, paused=None,
                config=dict(amount=100., tp=.8, sl=.4, limit=50.))


def log_event(a, text, now):
    a['logs'] = [dict(time=now, text=text)] + a['logs'][:149]


def close(a, bid, now, reason):
    trade = settled(a['pos'], bid, now, reason)
    a['trades'].insert(0, trade)
    a['cash'] += trade['pnl'] + trade['cost']
    a['pos'] = None
    a['lastExit'] = now
    why = dict(stop='ตัดขาดทุน', target='ทำกำไร', timeout='ครบเวลา', manual='ปิดเอง',
               signal='สัญญาณขาย', limit='ขาดทุนรายวัน', end='จบทดสอบ')
    log_event(a, f"ขาย {trade['pair']}/USDT · {why[reason]} · {trade['pnl']:+.3f} USDT", now)


def daily(a, now):
    return sum(t['pnl'] for t in a['trades'] if day(t['closed']) == day(now))


def enter(a, pair, frame, q, now, source):
    cfg = a['config']
    if a['pos'] or a['cash'] < cfg['amount']:
        raise ValueError('เปิดได้ครั้งละ 1 สถานะ และต้องมีเงินคงเหลือเพียงพอ')
    if not fresh(q, now):
        raise ValueError('ราคาไม่เป็นปัจจุบัน กรุณารอข้อมูลใหม่')
    p = position(pair, frame, q['ask'], now, cfg, source)
    if q['bid'] <= p['sl']:
        raise ValueError('ส่วนต่างราคากว้างเกินจุดตัดขาดทุน')
    if daily(a, now) + settled(p, p['sl'], now, 'stop')['pnl'] <= -cfg['limit']:
        raise ValueError('ความเสี่ยงรวมถึงเพดานขาดทุนรายวันแล้ว กรุณาลดเงินต่อครั้ง')
    a['cash'] -= p['cost']
    a['pos'] = p
    log_event(a, f"ซื้อ {pair}/USDT · {p['cost']:,.2f} USDT · " +
              ('บอท' if source == 'bot' else 'ด้วยตนเอง'), now)


def tick(a, quotes, get_signal, now):
    """Exit protections stay active even when new entries are switched off."""
    p, bot = a['pos'], a['bot']
    if p:
        q = quotes.get(p['pair'])
        if not fresh(q, now):
            return
        s = get_signal(p['pair'], p['frame']) if p['source']=='bot' else None
        reason = close_reason(p, q['bid'], now, s and s['side'])
        if daily(a, now) + settled(p, q['bid'], now, '')['pnl'] <= -a['config']['limit']:
            reason = 'limit'
        if reason:
            close(a, q['bid'], now, reason)
            if bot and (reason=='limit' or daily(a,now) <= -a['config']['limit']):
                a['bot'] = None
                a['paused'] = 'ถึงขีดจำกัดขาดทุนรายวัน'
                log_event(a, 'หยุดบอทเพราะถึงขีดจำกัดขาดทุนรายวัน', now)
        return
    if not bot:
        return
    pair, frame = bot['pair'], bot['frame']
    q = quotes.get(pair)
    if not fresh(q, now):
        return
    candle = int(now//FRAMES[frame])
    if int(a['lastExit']//FRAMES[frame]) >= candle or bot['evaluated'] == candle:
        return
    s = get_signal(pair, frame)
    if not s or q['time'] < s['asof']:
        return
    bot.update(evaluated=candle, checkedAt=now, decision=s.copy())
    log_event(a, f"{pair} · {frame} · คะแนน {s['score']}/100 · " +
              ('พบสัญญาณซื้อ' if s['side']=='buy' else 'รอจังหวะ'), now)
    if s['side']=='buy':
        try:
            enter(a, pair, frame, q, now, 'bot')
        except ValueError as e:
            a['bot'] = None
            a['paused'] = str(e)
            log_event(a, f'พักบอท · {e}', now)


def activity(a, quotes, get_signal, now):
    """Report the actual monitored position or bot, independently of the visible chart."""
    p, bot = a['pos'], a['bot']
    focus = p or bot
    if not focus:
        return dict(phase='paused' if a.get('paused') else 'off', reason=a.get('paused'))
    pair, frame = focus['pair'], focus['frame']
    q = quotes.get(pair)
    step = FRAMES[frame]
    candle = int(now//step)
    state = dict(pair=pair, frame=frame, period=step, quoteAt=q and q['time'],
                 nextAt=(candle+1)*step if bot and not p else None)
    if not fresh(q,now):
        return dict(**state,phase='stale')
    if p:
        return dict(**state, phase='holding', expires=p['expires'], bid=q['bid'],
                    signal=get_signal(pair,frame) if p['source']=='bot' else None)
    if int(a['lastExit']//step) >= candle:
        return dict(**state,phase='cooldown')
    if bot['evaluated']==candle:
        return dict(**state,phase='waiting',signal=bot.get('decision'),checkedAt=bot.get('checkedAt'))
    return dict(**state,phase='checking')


def backtest(pair, frame, bars, cfg):
    """Walk forward on closed bars. Buy at next open, stop wins ambiguous bars."""
    fs = features(bars)
    a = initial()
    a['config'] = cfg
    curve, peak, drawdown = [], START, 0.
    begin = len(bars)-300
    for i in range(begin,len(bars)):
        t,o,h,l,c,_ = bars[i]
        side = signal(fs,i-1)['side']
        bid = o*(1-BACKTEST_HALF_SPREAD)
        p = a['pos']
        if p:
            reason = close_reason(p,bid,t,side)
            if reason:
                close(a,bid,t,reason)
        elif side=='buy':
            try:
                enter(a,pair,frame,dict(time=t,ask=o*(1+BACKTEST_HALF_SPREAD),bid=bid),t,'bot')
            except ValueError:
                pass
        p = a['pos']
        end = t+FRAMES[frame]-1
        if p:
            if l*(1-BACKTEST_HALF_SPREAD) <= p['sl']:
                close(a,p['sl'],end,'stop')
            elif h*(1-BACKTEST_HALF_SPREAD) >= p['tp']:
                close(a,p['tp'],end,'target')
            elif i==len(bars)-1:
                close(a,c*(1-BACKTEST_HALF_SPREAD),end,'end')
        value = a['cash']
        if a['pos']:
            value += a['pos']['cost'] + settled(a['pos'],c*(1-BACKTEST_HALF_SPREAD),end,'')['pnl']
        curve.append(round(value-START,5))
        peak = max(value,peak)
        drawdown = max(drawdown,peak-value)
    return dict(start=bars[begin][0], end=end, curve=curve, trades=a['trades'],
                drawdown=drawdown, profit=a['cash']-START,
                wins=sum(t['pnl'] > 0 for t in a['trades']))
