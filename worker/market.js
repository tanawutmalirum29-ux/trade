import { XMLParser } from 'fast-xml-parser'
import { now, limited, decode, check, token } from './common.js'
import { pairs, frames, features, signal } from './strategy.js'
import { IQ } from './iq.js'

const feeds = {
  CoinDesk: ['https://www.coindesk.com/arc/outboundfeeds/rss/', 'coindesk.com'],
  Decrypt: ['https://decrypt.co/feed', 'decrypt.co'],
}
const positive =
  'surge surges rally rallies jumps soars gain gains bullish rises inflows approval rebounds climbs breakout record'.split(
    ' ',
  )
const negative =
  'hack hacked exploit crash falls drops bearish selloff outflows plunges slips loss losses fraud slides ban tumbles dips'.split(
    ' ',
  )
const names = ['bitcoin', 'ethereum', 'solana', 'binance', 'ripple']
export function parseNews(raw, source) {
  check(!/<!DOCTYPE|<!ENTITY/i.test(raw))
  const feed = new XMLParser({ parseTagValue: false, ignoreAttributes: true, htmlEntities: true }).parse(raw)
  const items = [],
    domain = feeds[source][1]
  for (const row of [feed.rss?.channel?.item].flat()) {
    try {
      const link = new URL(row.link),
        title = row.title.trim().slice(0, 500),
        time = Date.parse(row.pubDate) / 1000
      if (
        !title ||
        !Number.isFinite(time) ||
        link.protocol !== 'https:' ||
        link.username ||
        link.password ||
        ![domain, 'www.' + domain].includes(link.hostname) ||
        link.href.length > 2048
      )
        continue
      const words = new Set(title.toLowerCase().match(/[a-z]+/g))
      const tone = positive.filter((w) => words.has(w)).length - negative.filter((w) => words.has(w)).length
      const coins = pairs.filter((p, i) => words.has(p.toLowerCase()) || words.has(names[i]))
      const summary = String(row.description || '')
        .slice(0, 4000)
        .replace(/<[^>]*>/g, ' ')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 480)
      items.push({
        title,
        source,
        url: link.href,
        time,
        tone,
        coins,
        summary: summary === title ? '' : summary,
        seen: Math.floor(now()),
      })
    } catch {
      continue
    }
  }
  return items.sort((a, b) => b.time - a.time).slice(0, 30)
}

function bars(data, step) {
  const rows = data.map((v) => [v[0] / 1000, ...v.slice(1, 6).map(Number)])
  check(
    rows.length &&
      rows.every(
        ([t, o, h, l, c, v], i) =>
          Number.isInteger(t) &&
          t % step === 0 &&
          (!i || t === rows[i - 1][0] + step) &&
          [o, h, l, c, v].every(Number.isFinite) &&
          l >= 1e-10 &&
          h < 1e12 &&
          v < 1e25 &&
          l <= Math.min(o, c) &&
          h >= Math.max(o, c) &&
          v >= 0,
      ) &&
      rows.at(-1)[0] <= now() + 1,
  )
  return rows
}
const maxSeconds = 121 * 60

// All tabs, timeframes and sessions share a single request in flight per feed.
// No timers, outgoing persistent sockets, or alarms keep the object awake.
export class Market {
  quotes = {}
  sparks = {}
  status = {}
  series = {}
  seconds = {}
  running = new Map()
  next = new Map()
  retry = new Map()
  leases = new Map()
  due = new Map()
  constructor(sql) {
    this.sql = sql
    this.iq = new IQ(this)
    const cached = sql?.exec("SELECT data FROM cache WHERE id='news'").toArray()[0]
    this.news = cached ? JSON.parse(cached.data) : { items: [], time: 0 }
    this.next.set('news', this.news.checked + 300 || 0)
    for (const [source, t] of Object.entries(this.news.retry || {})) this.retry.set(source, t)
  }
  once(key, seconds, fn) {
    if (this.running.has(key)) return this.running.get(key)
    if (now() < this.next.get(key)) return
    this.next.set(key, now() + seconds)
    const work = Promise.resolve()
      .then(fn)
      .catch(() => {})
      .finally(() => this.running.delete(key))
    this.running.set(key, work)
    return work
  }
  async fetch(source, url, opts = {}) {
    check(!(now() < this.retry.get(source)))
    const r = await fetch(url, {
      headers: {
        'User-Agent': 'PulseTrade/1.0 (+https://github.com/tanawutmalirum29-ux/trade)',
        Accept: feeds[source] ? 'application/rss+xml, application/xml, */*' : 'application/json',
      },
      redirect: 'manual',
      cache: 'no-store',
      signal: AbortSignal.timeout(7500),
      ...opts,
    })
    this.status[source] = r.status
    if (!r.ok) {
      if ([403, 418, 429, 451].includes(r.status)) {
        const raw = r.headers.get('retry-after') || ''
        const delay = /^\d+$/.test(raw) ? Number(raw) : Date.parse(raw) / 1000 - now()
        this.retry.set(source, now() + Math.max(60, delay || (feeds[source] ? 900 : 120)))
      }
      await r.body?.cancel()
      throw Error('Public feed unavailable')
    }
    return r
  }
  async headlines() {
    await this.once('news', 300, async () => {
      for (const [source, [url]] of Object.entries(feeds)) {
        try {
          const r = await this.fetch(source, url, { redirect: 'follow', signal: AbortSignal.timeout(3800) })
          const items = parseNews(decode(await limited(r, 2000000)), source)
          if (items.length) {
            this.news = { time: now(), items }
            break
          }
        } catch {
          continue
        }
      }
      this.news.checked = now()
      this.news.retry = Object.fromEntries(Object.keys(feeds).map((k) => [k, this.retry.get(k) || 0]))
      this.sql?.exec("INSERT OR REPLACE INTO cache VALUES ('news',?)", JSON.stringify(this.news))
    })
    const { items, time } = this.news
    return { items, time, delayed: !items.length || now() - time > 600 }
  }
  async query(path, params) {
    const resource = '/api/v3/' + path + '?' + new URLSearchParams(params)
    return (await this.fetch('binance', 'https://data-api.binance.vision' + resource)).json()
  }
  acceptPrices(rows) {
    check(Array.isArray(rows) && rows.length <= pairs.length)
    for (const row of rows) {
      if (typeof row?.symbol !== 'string') continue
      const pair = row.symbol.replace(/USDT$/, '')
      const q = {
        time: row.closeTime / 1000,
        bid: +row.bidPrice,
        ask: +row.askPrice,
        price: +row.lastPrice,
        high: +row.highPrice,
        low: +row.lowPrice,
        volume: +row.quoteVolume,
        change: +row.priceChangePercent,
      }
      if (
        pairs.includes(pair) &&
        row.symbol === pair + 'USDT' &&
        Object.values(q).every(Number.isFinite) &&
        q.ask >= q.bid &&
        q.bid > 0 &&
        q.price > 0 &&
        q.bid >= 1e-10 &&
        q.ask < 1e12 &&
        q.price < 1e12 &&
        q.time >= now() - 20 &&
        q.time > (this.quotes[pair]?.time || 0) &&
        q.time <= now() + 3
      )
        this.quotes[pair] = q
    }
  }
  analysis(pair, frame) {
    const s = this.series[pair + frame]?.signal
    return s?.asof === Math.floor(now() / frames[frame]) * frames[frame] ? s : null
  }
  history(pair, frame, spark = false) {
    const key = pair + frame,
      step = frames[frame],
      prev = this.series[key]
    const latest = Math.floor(now() / step) * step
    if (spark && this.sparks[pair] && now() - prev.revision / 1000 < 180) return
    if (!spark && !this.analysis(pair, frame) && prev?.signal.asof < latest && this.next.get(key) > now() + 3)
      this.next.delete(key)
    return this.once(key, this.analysis(pair, frame) ? 20 : 3, async () => {
      const limit = prev && latest - prev.signal.asof < 4 * step ? 6 : 720
      this.acceptHistory(
        pair,
        frame,
        await this.query('klines', { symbol: pair + 'USDT', interval: frame, limit }),
      )
    })
  }
  acceptHistory(pair, frame, data) {
    const key = pair + frame,
      step = frames[frame],
      prev = this.series[key]
    let rows = bars(data, step)
    const asof = rows.at(-1)[0]
    if (prev) {
      if (asof < prev.signal.asof) return
      rows = [...prev.bars.filter((b) => b[0] < rows[0][0]), ...rows].slice(-720)
    }
    check(rows.length >= 680 && asof - rows[0][0] === (rows.length - 1) * step)
    const model = prev?.signal.asof === asof ? prev.signal : { ...signal(features(rows.slice(0, -1))), asof }
    this.series[key] = { bars: rows, signal: model, revision: Date.now() }
    if (frame === '15m') this.sparks[pair] = rows.slice(-96).map((b) => b[4])
  }
  async secondHistory(pair, step) {
    const page = async (limit, params = {}) =>
      bars(await this.query('klines', { symbol: pair + 'USDT', interval: '1s', limit, ...params }), 1)
    const old = this.seconds[pair] || []
    const gap = old.length ? Math.floor(now()) - old.at(-1)[0] : 1000
    let rows = await page(Math.min(1000, Math.max(8, gap + 5)))
    if (old.length && rows.at(-1)[0] < old.at(-1)[0]) return
    if (old.length && rows[0][0] <= old.at(-1)[0])
      rows = [...old.slice(0, Math.max(0, rows[0][0] - old[0][0])), ...rows]
    const need = 121 * step
    if (rows.length < need) {
      const pages = Math.ceil((need - rows.length) / 1000)
      const earlier = await Promise.all(
        Array.from({ length: pages }, (_, i) =>
          page(1000, { endTime: (rows[0][0] - 1000 * (pages - i - 1)) * 1000 - 1 }),
        ),
      )
      rows = [...earlier.flat(), ...rows]
    }
    rows = rows.slice(-maxSeconds)
    check(rows.length >= need && rows.at(-1)[0] - rows[0][0] === rows.length - 1)
    this.seconds[pair] = rows
  }
  // If Cloudflare cannot read public Spot data, lease each missing series
  // to one authenticated visible tab. Never mix browser data into IQ/RunPod.
  plan(sid, focus, view) {
    if (this.status.binance !== 403 || (!focus && !view)) return []
    const tasks = [],
      t = now()
    const offer = (key, job, ttl) => {
      if (this.leases.get(key)?.until > t || this.due.get(key) > t) return
      const ticket = token()
      this.leases.set(key, { sid, ticket, until: t + 10, ttl, ...job })
      tasks.push({ key, ticket, ...job })
    }
    offer('ticker', { type: 'ticker' }, 2.4)
    const history = ({ pair, frame }, spark = false) => {
      const key = pair + frame,
        prev = this.series[key]
      if (!spark && prev && !this.analysis(pair, frame)) this.due.delete(key)
      if (spark && this.sparks[pair] && t - prev.revision / 1000 < 180) return
      const limit = prev && t - prev.signal.asof < frames[frame] * 4 ? 6 : 720
      offer(key, { type: 'history', pair, frame, limit }, 18)
    }
    if (focus) history(focus)
    if (view) {
      const { pair, step } = view
      if (!step) history(view)
      else {
        const old = this.seconds[pair] || [],
          last = old.at(-1)?.[0]
        const need = 121 * step
        const limit = old.length >= need && t - last < 990 ? Math.max(8, Math.floor(t - last) + 5) : need
        offer(pair + '1s', { type: 'seconds', pair, frame: '1s', limit, need }, 0.55)
      }
      for (const p of pairs) history({ pair: p, frame: '15m' }, true)
    }
    return tasks
  }
  accept(sid, batch) {
    check(Array.isArray(batch) && batch.length > 0 && batch.length <= 8)
    for (const item of batch) {
      const task = this.leases.get(item?.key)
      check(
        task && task.sid === sid && task.ticket === item.ticket && now() < task.until,
        'คำขอ Spot หมดอายุ',
        409,
      )
      const { pair, frame, type, limit, need, ttl } = task
      this.leases.delete(item.key)
      if (type === 'ticker') this.acceptPrices(item.rows)
      else {
        check(
          Array.isArray(item.rows) &&
            item.rows.length === limit &&
            item.rows.every((v) => Array.isArray(v) && v.length === 6),
        )
        if (type === 'history') this.acceptHistory(pair, frame, item.rows)
        else {
          let rows = bars(item.rows, 1)
          const old = this.seconds[pair] || []
          if (old.length && rows[0][0] <= old.at(-1)[0])
            rows = [...old.slice(0, Math.max(0, rows[0][0] - old[0][0])), ...rows]
          check(
            rows.length >= need &&
              rows.at(-1)[0] - rows[0][0] === rows.length - 1 &&
              rows.at(-1)[0] >= now() - 4,
          )
          this.seconds[pair] = rows.slice(-maxSeconds)
        }
      }
      this.due.set(item.key, task.until - 10 + ttl)
    }
    return { ok: true }
  }
  async watchSpot(focus, view) {
    if (now() < this.retry.get('binance')) return
    const jobs = [
      this.once('ticker', 2.5, async () =>
        this.acceptPrices(
          await this.query('ticker/24hr', { symbols: JSON.stringify(pairs.map((p) => p + 'USDT')) }),
        ),
      ),
    ]
    if (focus) jobs.push(this.history(focus.pair, focus.frame))
    if (view) {
      const { pair, frame, step } = view
      jobs.push(
        step ? this.once(pair + '1s', 0.8, () => this.secondHistory(pair, step)) : this.history(pair, frame),
      )
      for (const p of pairs) this.history(p, '15m', true)
    }
    await Promise.all(jobs)
  }
}
