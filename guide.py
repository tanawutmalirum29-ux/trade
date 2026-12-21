"""Read-only, bidirectional candle guide. No portfolio or broker state."""
from math import isfinite
from strategy import features, nearest

PERIODS = {'10s': 10, '15s': 15, '30s': 30, '1m': 60}
HISTORY = 120  # closed candles, plus the current one
MAX_DELAY = 4  # seconds since the latest trade (Binance) or public quote response (IQ)


def valid_seconds(rows):
    return (all(b[0] == a[0] + 1 for a, b in zip(rows, rows[1:])) and
            all(all(map(isfinite, b)) and 0 < b[3] <= min(b[1], b[4])
                and max(b[1], b[4]) <= b[2] and b[5] >= 0 for b in rows))


def aggregate(seconds, step, phase):
    """Align the chart AND the indicators to the same user-selected second."""
    if not seconds:
        return []
    start = seconds[-1][0] - (seconds[-1][0] - phase) % step
    first = start - HISTORY * step - seconds[0][0]
    if first < 0:
        return []
    bars = []
    for i in range(first, len(seconds), step):
        group = seconds[i:i+step]
        # Binance fills seconds without trades with the previous close.
        trades = [b for b in group if b[5] > 0] or group
        bars.append([group[0][0], trades[0][1], max(b[2] for b in trades),
                     min(b[3] for b in trades), trades[-1][4], sum(b[5] for b in trades)])
    return bars


def direction(closed, mode, reference=None):
    """Classify up/down/flat separately. Never treat a tie as a short vote."""
    fs = features(closed)
    horizon = 1 if mode == 'quick' else 5
    # A delayed reference set must never be joined to the live series across a gap.
    examples = features(reference) if reference else fs
    neighbors = nearest(examples, len(examples)-1, horizon, 15, fs[-1])
    moves = [examples[j+horizon].c - examples[j].c for j in neighbors]
    up, down = sum(m > 0 for m in moves), sum(m < 0 for m in moves)
    model = 'up' if up > len(moves)/2 else 'down' if down > len(moves)/2 else 'wait'
    f = fs[-1]
    _, o, _, _, c, volume = closed[-1]
    prev = closed[-2]
    trend = 'up' if f.fast > f.slow else 'down' if f.fast < f.slow else 'wait'
    momentum = 'up' if 50 < f.rsi <= 75 else 'down' if 25 <= f.rsi < 50 else 'wait'
    high, low = (prev[2], prev[3]) if mode == 'quick' else (f.fast, f.fast)
    candle = 'wait'
    if volume > 0:
        if c > max(o, high):
            candle = 'up'
        elif c < min(o, low):
            candle = 'down'
    side = model if model == trend == momentum == candle else 'wait'
    return dict(side=side, model=model, up=up, down=down, count=len(moves), horizon=horizon,
                trend=trend, momentum=momentum, candle=candle,
                fast=f.fast, slow=f.slow, rsi=f.rsi, close=c)


def guide_snapshot(seconds, step, phase, mode, rev):
    bars = aggregate(seconds, step, phase)
    if not bars:
        return None
    start = bars[-1][0]
    result = direction(bars[:-1], mode)
    # Only forward public observations. The user's position stays in their tab.
    trades = [[t, high, low, close] for t, _, high, low, close, v in seconds[-15:] if v > 0]
    return dict(**result, asof=start, step=step, endAt=start+step, recent=trades,
                sample=seconds[-1][0],
                entryUntil=start+min(10, max(5, step//4)), quoteAt=trades[-1][0] if trades else None,
                current=bars[-1], bars=bars if rev != start else None)
