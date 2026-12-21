// Same features and walk-forward boundaries as strategy.py and guide.py.
export const pairs = ['BTC', 'ETH', 'SOL', 'BNB', 'XRP']
export const frames = { '1m': 60, '3m': 180, '5m': 300, '15m': 900, '30m': 1800, '1h': 3600, '4h': 14400 }
export const periods = { '10s': 10, '15s': 15, '30s': 30, '1m': 60 }
export const conditions = { fee: 0.001, slip: 0.0002, maxAge: 20, buy: 65, sell: 35, initial: 10000 }

export function features(bars) {
  let prev = bars[0][4],
    fast = prev,
    slow = prev,
    up = 0,
    down = 0,
    atr = 0,
    vol = 0
  return bars.map(([, o, h, l, c, v], i) => {
    fast += (c - fast) / 5
    slow += (c - slow) / 11
    const k = Math.min(14, i + 1)
    up += (Math.max(0, c - prev) - up) / k
    down += (Math.max(0, prev - c) - down) / k
    const rsi = up + down ? (100 * up) / (up + down) : 50
    atr += (Math.max(h - l, Math.abs(h - prev), Math.abs(l - prev)) - atr) / k
    const scale = Math.max(atr, c * 1e-6)
    vol += (v - vol) / Math.min(i + 1, 20)
    const relative = vol ? v / vol : 0
    prev = c
    return {
      c,
      fast,
      slow,
      rsi,
      relative,
      x: [
        (c - fast) / scale,
        (fast - slow) / scale,
        (rsi - 50) / 15,
        (c - bars[Math.max(0, i - 3)][4]) / scale,
        (c - o) / scale,
        Math.log(1 + relative),
      ],
    }
  })
}

// Keep only the nearest labeled samples, preserving earlier indices on ties.
function votes(fs, i, horizon, count, probe = fs[i]) {
  const distances = [],
    moves = []
  for (let j = Math.max(35, i - 360); j <= i - horizon; j++) {
    let d = 0
    for (let k = 0; k < 6; k++) d += (probe.x[k] - fs[j].x[k]) ** 2
    if (distances.length === count && d >= distances[count - 1]) continue
    let pos = distances.length
    while (pos && distances[pos - 1] > d) {
      distances[pos] = distances[pos - 1]
      moves[pos] = moves[pos - 1]
      pos--
    }
    distances[pos] = d
    moves[pos] = fs[j + horizon].c - fs[j].c
    if (distances.length > count) {
      distances.pop()
      moves.pop()
    }
  }
  return {
    up: moves.filter((m) => m > 0).length,
    down: moves.filter((m) => m < 0).length,
    count: moves.length,
  }
}

export function signal(fs, i = fs.length - 1) {
  const { fast, slow, rsi, relative: volume } = fs[i]
  const { up: wins, count } = votes(fs, i, 5, 25)
  const momentum = Math.max(-1, Math.min(1, (rsi - 50) / 20))
  const raw = 50 + 0.6 * ((100 * wins) / count - 50) + 12 * Math.sign(fast - slow) + 8 * momentum
  const score = raw % 1 === 0.5 && Math.floor(raw) % 2 === 0 ? Math.floor(raw) : Math.round(raw)
  const checks = { score: score >= conditions.buy, trend: fast > slow, rsi: rsi >= 50 && rsi <= 75 }
  const side = Object.values(checks).every(Boolean) ? 'buy' : score <= conditions.sell ? 'sell' : 'wait'
  return { score, side, fast, slow, rsi, volume, wins, count, checks }
}

export function direction(closed, mode, reference) {
  const fs = features(closed),
    f = fs.at(-1)
  const examples = reference ? features(reference) : fs
  const horizon = mode === 'quick' ? 1 : 5
  const { up, down, count } = votes(examples, examples.length - 1, horizon, 15, f)
  const model = up > count / 2 ? 'up' : down > count / 2 ? 'down' : 'wait'
  const { fast, slow, rsi } = f
  const [, o, , , close, volume] = closed.at(-1)
  const trend = fast > slow ? 'up' : fast < slow ? 'down' : 'wait'
  const momentum = rsi > 50 && rsi <= 75 ? 'up' : rsi >= 25 && rsi < 50 ? 'down' : 'wait'
  const high = horizon === 1 ? closed.at(-2)[2] : fast,
    low = horizon === 1 ? closed.at(-2)[3] : fast
  const candle = !volume
    ? 'wait'
    : close > Math.max(o, high)
      ? 'up'
      : close < Math.min(o, low)
        ? 'down'
        : 'wait'
  const side = model === trend && trend === momentum && momentum === candle ? model : 'wait'
  return { side, model, up, down, count, horizon, trend, momentum, candle, fast, slow, rsi, close }
}
