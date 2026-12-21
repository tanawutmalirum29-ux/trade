import { now, pick, check } from './common.js'
import { direction, periods, pairs } from './strategy.js'

export const instruments = {
  perp: { BTC: 1979, ETH: 831, SOL: 2040, BNB: 1279, XRP: 1122 },
  crypto: { BTC: 816, ETH: 818, SOL: 1543, XRP: 817 },
}
export const maxDelay = 4
const fields =
  'id ticker name(source:TradeRoom) type isOTC quotation(instrument:MarginalCrypto){ask bid} charts{d1{change}}'
const minute = 60,
  history = 120,
  referenceAge = 10800
const bucket = (t, step, phase) => Math.floor((t - phase) / step) * step + phase

export function validateGuide({ source, pair, frame, phase, mode }) {
  const step = periods[frame]
  check(
    pairs.includes(pair) &&
      ['perp', 'crypto', 'binance'].includes(source) &&
      (source === 'binance' || instruments[source][pair]) &&
      ['quick', 'trend'].includes(mode) &&
      typeof frame === 'string' &&
      Number.isInteger(step) &&
      Number.isInteger(phase) &&
      phase >= 0 &&
      phase < step,
    'โปรดตรวจสอบคู่เทรดและเวลาแท่ง',
  )
  return step
}

export function readQuote(asset, source, pair, time) {
  const id = instruments[source][pair]
  if (
    asset?.id !== id ||
    asset.ticker !== pair ||
    asset.type !== 'Crypto' ||
    asset.isOTC !== false ||
    typeof asset.name !== 'string' ||
    asset.name.endsWith('-PerpFuture') !== (source === 'perp')
  )
    return
  const bid = Number(asset.quotation?.bid),
    ask = Number(asset.quotation?.ask),
    price = (bid + ask) / 2
  if (!(bid > 0 && ask >= bid && Number.isFinite(price))) return
  const change = asset.charts?.d1?.change
  return { id, name: asset.name, bid, ask, price, time, change: Number.isFinite(change) ? change : null }
}
export function candles(ticks, step, phase) {
  const bars = []
  for (const [t, bid, ask] of ticks) {
    const start = bucket(t, step, phase),
      mid = (bid + ask) / 2,
      b = bars.at(-1)
    if (b?.[0] !== start) bars.push([start, mid, mid, mid, mid, 1])
    else {
      b[2] = Math.max(b[2], mid)
      b[3] = Math.min(b[3], mid)
      b[4] = mid
    }
  }
  return bars.slice(-history - 1)
}
// Archive and Binance rows are complete, contiguous seconds. Public IQ
// observations may be sparse, so never fill a missing second with a fake tick.
export function aggregate(seconds, step, phase) {
  if (!seconds?.length) return []
  const first = bucket(seconds.at(-1)[0], step, phase) - history * step - seconds[0][0]
  if (first < 0) return []
  const bars = []
  for (let i = first; i < seconds.length; i += step) {
    const group = seconds.slice(i, i + step),
      active = group.filter((b) => b[5] > 0)
    const trades = active.length ? active : group
    bars.push([
      group[0][0],
      trades[0][1],
      Math.max(...trades.map((b) => b[2])),
      Math.min(...trades.map((b) => b[3])),
      trades.at(-1)[4],
      trades.reduce((n, b) => n + b[5], 0),
    ])
  }
  return bars
}
function chart(bars, step, rev, revision) {
  const current = bars.at(-1),
    asof = current[0]
  return {
    asof,
    step,
    current,
    endAt: asof + step,
    entryUntil: asof + Math.min(10, Math.max(5, Math.floor(step / 4))),
    bars: revision === rev ? null : bars,
  }
}
export function binanceGuide(seconds, { frame, phase, mode, rev }) {
  const step = periods[frame],
    bars = aggregate(seconds, step, phase)
  if (!bars.length) return null
  const recent = seconds
    .slice(-15)
    .filter((b) => b[5] > 0)
    .map(([t, , h, l, c]) => [t, h, l, c])
  return {
    ...direction(bars.slice(0, -1), mode),
    ...chart(bars, step, rev, bars.at(-1)[0]),
    recent,
    sample: seconds.at(-1)[0],
    quoteAt: recent.at(-1)?.[0] ?? null,
  }
}

export class IQ {
  wanted = new Map()
  quotes = {}
  samples = {}
  reference = new Map()
  offset = 0
  attempted = new Set()
  constructor(feed) {
    this.feed = feed
  }
  async watch({ source, pair, frame }) {
    this.wanted.set(source, now())
    await this.feed.once('iq', 0.82, () => this.prices())
    const id = instruments[source][pair],
      step = periods[frame],
      ticks = this.samples[id],
      key = id + ':' + step
    const ref = this.reference.get(key)
    if (
      ticks &&
      now() - ticks.at(-1)[0] <= maxDelay &&
      now() - ticks[0][0] < 56 * step &&
      (!ref || now() - ref.at(-1)[0] >= referenceAge)
    ) {
      // Archive loading must never delay a current quote.
      this.feed.once('archive:' + key, 60, () => this.archive(id, step, key))
    }
  }
  async prices() {
    const sent = now(),
      items = []
    for (const [source, when] of this.wanted) {
      if (sent - when > 4) continue
      this.attempted.add(source)
      for (const [pair, id] of Object.entries(instruments[source])) items.push({ source, pair, id })
    }
    if (!items.length) return
    const query =
      'query PublicPrices {' +
      items.map(({ id }) => 'q' + id + ':active(id:' + id + '){' + fields + '}').join(' ') +
      '}'
    const r = await this.feed.fetch('iq', 'https://api.iqoption.com/v1/fininfo/graphql', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ query }),
      signal: AbortSignal.timeout(2900),
    })
    const { data } = await r.json(),
      received = now()
    const stamp = Date.parse(r.headers.get('date')) / 1000
    if (!(
      Number.isInteger(stamp) &&
      received - sent <= 2 &&
      received - stamp >= -1 &&
      received - stamp <= 3 &&
      Number(r.headers.get('age')) === 0
    ))
      return
    for (const { source, pair, id } of items) {
      const q = readQuote(data?.['q' + id], source, pair, stamp)
      if (!q) continue
      const ticks = (this.samples[id] ??= [])
      if (ticks.length && stamp <= ticks.at(-1)[0]) continue
      if (ticks.length && stamp - ticks.at(-1)[0] > maxDelay) ticks.length = 0
      ticks.push([stamp, q.bid, q.ask])
      if (ticks.length > (history + 2) * minute) ticks.shift()
      this.quotes[id] = q
      this.offset = Math.min(Math.max(0, stamp - received), stamp + 1 - sent)
    }
  }
  async archive(id, step, key) {
    const end = Math.min((Math.floor(now() / 60) - 31) * 60, this.samples[id][0][0])
    const first = end - (history + 1) * step,
      rows = []
    for (let start = first; start < end; start += 3600) {
      const params = new URLSearchParams({
        active_id: id,
        only_round: true,
        split_normalization: true,
        from: start * 1000,
        to: Math.min(start + 3600, end) * 1000 - 1,
      })
      const r = await this.feed.fetch('archive', 'https://api.iqoption.com/v3/quotes?' + params)
      for (const tick of (await r.json()).quotes) {
        const t = tick.ts / 1000,
          p = Number(tick.value)
        if (t !== first + rows.length || !Number.isFinite(p) || p <= 0) return
        rows.push([t, p, p, p, p, 1])
      }
    }
    if (rows.length === end - first) this.reference.set(key, rows)
  }
  snapshot({ source, pair, frame, phase, mode, rev }, t = now() + this.offset) {
    const ids = instruments[source],
      instrument = ids[pair],
      step = periods[frame],
      ticks = this.samples[instrument]
    const quotes = {},
      sparks = {}
    for (const [p, id] of Object.entries(ids)) {
      if (!this.quotes[id]) continue
      quotes[p] = this.quotes[id]
      sparks[p] = this.samples[id].slice(-60).map(([, bid, ask]) => (bid + ask) / 2)
    }
    const base = {
      quotes,
      sparks,
      now: t,
      source,
      maxAge: maxDelay,
      maxDelay,
      guide: null,
      unavailable: false,
    }
    if (!ticks?.length) return { ...base, unavailable: this.attempted.has(source) }
    const bars = candles(ticks, step, phase),
      asof = bars.at(-1)[0]
    const closed = bars.slice(ticks[0][0] > bars[0][0] ? 1 : 0, -1)
    const ref = this.reference.get(instrument + ':' + step)
    const archived = !!(
      closed.length < 55 &&
      ref &&
      t - ref.at(-1)[0] < referenceAge &&
      ref.at(-1)[0] < ticks[0][0]
    )
    const required = archived ? 21 : 55,
      ready = closed.length >= required
    let result = { side: 'wait', model: 'wait' }
    if (ready) {
      const examples = archived ? aggregate(ref, step, phase).slice(0, -1) : null
      if (examples) for (const row of examples) row[5] = 1
      const modes = {}
      for (const name of ['trend', 'quick']) {
        const d = direction(closed, name, examples)
        modes[name] = pick(d, 'side model candle horizon')
        if (name === mode) result = d
      }
      result.modes = modes
    }
    const revision =
      asof * 10000 + (bars.length < history + 1 ? (((asof - ticks[0][0]) % 10000) + 10000) % 10000 : 0)
    const { ask, bid, time: quoteAt } = quotes[pair]
    return {
      ...base,
      guide: {
        ...result,
        ...chart(bars, step, rev, revision),
        revision,
        source,
        instrument,
        ready,
        required,
        archived,
        collected: closed.length,
        ask,
        bid,
        quoteAt,
        ticks: ticks.slice(-15),
      },
    }
  }
}
