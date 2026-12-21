import test from 'node:test'
import assert from 'node:assert/strict'
import { cloud, marketMock, password } from './cloud-helper.js'
import { readQuote, IQ, validateGuide, candles } from '../worker/iq.js'
import { Market, parseNews } from '../worker/market.js'
import { features, direction, signal } from '../worker/strategy.js'
import { action, empty, restore, snapshot, tick, day, backtest } from '../worker/paper.js'
import { profile, messages, screenResult } from '../worker/studio.js'
import { Study } from '../static/study.js'

const t = 1800000000
const asset = {
  id: 1979,
  type: 'Crypto',
  ticker: 'BTC',
  name: 'Bitcoin-PerpFuture',
  isOTC: false,
  quotation: { bid: 100, ask: 100.02 },
}
const q = { pair: 'BTC', frame: '10s', source: 'perp', phase: 0, mode: 'quick' }
const spot = { pair: 'BTC', frame: '5m' }
const feed = (time = t, bid = 100, side = 'buy') => ({
  quotes: { BTC: { time, bid, ask: bid + 0.01 } },
  analysis: () => ({ side, asof: t, score: 77 }),
})
const runpod = { url: 'https://example-8000.proxy.runpod.net/v1', key: 'local-key-12345', model: 'model-a' }
const start = async (test, external = marketMock, extra) => {
  const instance = await cloud(external, extra)
  test.after(() => instance.mf.dispose())
  return instance
}
test('IQ validates product, instrument, bid/ask and OTC against the catalogue', () => {
  assert.equal(readQuote(asset, 'perp', 'BTC', t).ask, 100.02)
  for (const changes of [
    { id: 816 },
    { ticker: 'XRP' },
    { name: 'Bitcoin' },
    { isOTC: true },
    { type: 'OTC' },
    { quotation: { ask: 1, bid: 2 } },
    { quotation: { ask: 'NaN', bid: 2 } },
  ])
    assert.equal(readQuote({ ...asset, ...changes }, 'perp', 'BTC', t), undefined)
  for (const changes of [
    { pair: 'BNB', source: 'crypto' },
    { frame: '1s' },
    { mode: 'sell' },
    { phase: 10 },
    { phase: -1 },
    { frame: '__proto__' },
  ])
    assert.throws(() => validateGuide({ ...q, ...changes }))
})
test('IQ batches viewers, ignores cached and stale quotes, resets after an outage', async () => {
  let count = 0,
    age = 0,
    stamp = t
  const feed = new Market()
  feed.fetch = async (_, url, opts) => {
    count++
    assert.equal(opts.method, 'POST')
    assert.equal(Object.keys(opts.headers).length, 1)
    assert.match(opts.body, /active\(id:1979\)/)
    assert.match(opts.body, /active\(id:816\)/)
    return Response.json(
      { data: { q1979: asset } },
      { headers: { Date: new Date(stamp * 1000).toUTCString(), Age: String(age) } },
    )
  }
  const date = Date.now
  try {
    Date.now = () => stamp * 1000
    const iq = feed.iq
    iq.archive = async () => {}
    await Promise.all([iq.watch(q), iq.watch(q), iq.watch({ ...q, source: 'crypto' })])
    assert.equal(count, 1)
    assert.equal(iq.snapshot(q).guide.quoteAt, t)
    assert.equal(iq.snapshot({ ...q, source: 'crypto' }).guide, null)
    stamp++
    age = 2
    await iq.watch(q)
    assert.equal(iq.snapshot(q).guide.quoteAt, t)
    age = 0
    stamp += 5
    await iq.watch(q)
    assert.equal(iq.snapshot(q).guide.ticks.length, 1)
  } finally {
    Date.now = date
  }
})
test('IQ phase, midpoints, unfinished bars, both modes, and revision suppression', () => {
  const iq = new IQ(),
    ticks = Array.from({ length: 571 }, (_, i) => [t + i, 100 + Math.sin(i), 100.01 + Math.sin(i)])
  iq.samples[1979] = ticks
  iq.quotes[1979] = readQuote(asset, 'perp', 'BTC', t + 570)
  const g = iq.snapshot(q, t + 570).guide
  assert.equal(g.ready, true)
  assert.equal(g.collected, 57)
  assert.equal(g.modes.quick.horizon, 1)
  assert.equal(g.modes.trend.horizon, 5)
  assert.equal(g.endAt, t + 580)
  assert.equal(g.entryUntil, t + 575)
  assert.equal(iq.snapshot({ ...q, rev: g.revision }, t + 570).guide.bars, null)
  assert.equal(candles(ticks, 10, 3).at(-1)[0], t + 563)
  const initial = g.rsi
  ticks.at(-1)[2] = 1000
  assert.equal(iq.snapshot(q, t + 570).guide.rsi, initial)
  iq.samples[1979] = ticks.slice(0, 211)
  assert.equal(iq.snapshot(q, t + 210).guide.ready, false)
  iq.reference.set(
    '1979:10',
    Array.from({ length: 1210 }, (_, i) => [t - 4000 + i, 90, 90, 90, 90, 1]),
  )
  const early = iq.snapshot(q, t + 210).guide
  assert.equal(early.archived, true)
  assert.equal(early.ready, true)
  assert.equal(early.model, 'wait')
  assert.equal(early.down, 0)
})
test('no lookahead in features, neutral moves and the 300-bar backtest', () => {
  const bars = Array.from({ length: 720 }, (_, i) => [t + i * 300, 100, 101, 99, 100, 1])
  const fs = features(bars)
  assert.equal(direction(bars, 'quick').side, 'wait')
  const before = signal(fs, 450)
  fs[451].c = 1e6
  assert.deepEqual(signal(fs, 450), before)
  const result = backtest('BTC', '5m', bars, empty().config)
  assert.equal(result.curve.length, 300)
  assert.equal(result.profit, 0)
})
test('paper bot cannot enter on stale data or reenter on the same candle', () => {
  const a = empty(),
    order = { ...spot, action: 'start', config: a.config }
  assert.throws(() => action(a, feed(t - 21), order, t))
  action(a, feed(), order, t)
  assert.equal(tick(a, feed(t - 2), t), false)
  assert.equal(tick(a, feed(), t), true)
  assert.equal(a.cash, 9900)
  tick(a, feed(t + 1, 101), t + 1)
  assert.equal(a.trades[0].reason, 'target')
  assert.equal(tick(a, feed(t + 2), t + 2), false)
  tick(a, feed(t + 301), t + 301)
  assert.ok(a.pos)
  action(a, feed(), { ...spot, action: 'stop' }, t + 302)
  tick(a, feed(t + 303, 98), t + 303)
  assert.equal(a.trades[0].reason, 'stop')
  assert.notEqual(day(17 * 3600 - 1), day(17 * 3600))
})
test('paper daily cap and strict PulseTrade-1 validation never arm restored bots', () => {
  const a = empty()
  a.config.limit = 5
  a.config.amount = 2500
  assert.throws(() => action(a, feed(), { ...spot, action: 'buy', config: a.config }, t))
  a.config.amount = 100
  action(a, feed(), { ...spot, action: 'buy', config: a.config }, t)
  const data = snapshot(a, t + 1)
  for (const extra of [
    { bot: {} },
    { cash: 1 },
    { pos: { ...a.pos, qty: 1 } },
    { config: { ...a.config, tp: '1' } },
  ])
    assert.throws(() => restore({ ...data, ...extra }, t + 2))
  assert.equal(restore(data, t + 2).bot, null)
})
test('RSS rejects external links, bad dates and XML entity declarations', () => {
  const item = (url, date) =>
    '<item><title>Bitcoin rises</title><link>' +
    url +
    '</link><pubDate>' +
    date +
    '</pubDate><description><![CDATA[<b>text</b>]]></description></item>'
  const good = 'https://decrypt.co/1',
    date = new Date().toUTCString()
  const rows = parseNews(
    '<rss><channel>' +
      item(good, date) +
      item(good, 'bad') +
      item('https://decrypt.co.invalid/', date) +
      '</channel></rss>',
    'Decrypt',
  )
  assert.equal(rows.length, 1)
  assert.deepEqual(rows[0].coins, ['BTC'])
  assert.equal(rows[0].tone, 1)
  assert.equal(rows[0].summary, 'text')
  assert.throws(() => parseNews('<!DOCTYPE test>', 'Decrypt'))
})
test('RunPod endpoint allowlist and screen agreement', () => {
  assert.equal(profile({ ...runpod, url: runpod.url + '/chat/completions' }).url, runpod.url)
  for (const url of [
    'http://localhost',
    runpod.url + '?s=hi',
    'https://example-8000.proxy.runpod.net.evil.test',
    'https://api.runpod.ai/v2/../openai/v1',
  ])
    assert.throws(() => profile({ ...runpod, url }))
  const obs = { pair: 'BTC', product: 'perp', seconds: 10, ask: 100.02, bid: 100 }
  const request = { ...q, image: 'jpeg' },
    g = { step: 10, ...obs }
  assert.equal(screenResult(obs, request, g).matched, true)
  for (const extra of [{ pair: 'ETH' }, { product: 'crypto' }, { ask: 110 }, { seconds: 15 }, { bid: null }])
    assert.equal(screenResult({ ...obs, ...extra }, request, g).matched, false)
  assert.equal(screenResult(obs, q, g).screen, null)
})
test('AI facts exclude current candle, irrelevant news, future headlines and arbitrary fields', () => {
  const story = { title: 'news', time: t - 40, seen: t - 10, coins: [], summary: 'brief', source: 'CoinDesk' }
  const news = {
    time: t - 10,
    items: [story, { ...story, seen: t + 2 }, { ...story, coins: ['SOL'] }, { ...story, time: t - 90000 }],
  }
  const bars = Array.from({ length: 40 }, (_, i) => [i, 1, 2, 1, 2, 3])
  const out = messages({ ...q, history: [{ strategy: 'quick', token: 'secret', net: 1 }] }, { bars }, news, t)
  const facts = JSON.parse(out[1].content)
  assert.equal(facts.candles.length, 24)
  assert.equal(facts.candles.at(-1)[0], 38)
  assert.equal(facts.news.length, 1)
  assert.deepEqual(facts.previousPaperResults, [{ strategy: 'quick', net: 1 }])
  assert.throws(() => messages({ ...q, image: 'abc' }, { bars }, news, t))
})

test('Worker refuses missing or short passwords and protects HTML and API', async (t) => {
  const { client } = await start(t, marketMock, { PULSE_PASSWORD: 'abc12' })
  const c = client()
  assert.equal((await c.login()).status, 503)
  const res = await c.call('/studio')
  assert.match(await res.text(), /id="password"/)
  assert.match(res.headers.get('Content-Security-Policy'), /frame-ancestors 'none'/)
  for (const path of ['state', 'backup', 'guide', 'news', 'live', 'studio/model', 'studio/study'])
    assert.equal((await c.call('/api/' + path)).status, 401)
})
test('Worker validates origin, remembers 7 days, invalidates on logout and throttles failures', async (t) => {
  const { client } = await start(t)
  const c = client(),
    path = '/api/login'
  assert.equal((await c.call(path, { password }, { origin: 'https://bad.invalid' })).status, 403)
  assert.equal((await c.call(path, { password }, { 'X-Pulse': '' })).status, 403)
  assert.equal((await c.call(path, { password, remember: 1 })).status, 400)
  const r = await c.call(path, { password, remember: true })
  assert.match(r.headers.get('set-cookie'), /Secure; HttpOnly; SameSite=Lax; Max-Age=604800/)
  assert.equal((await c.call('/api/session')).status, 200)
  assert.equal((await c.call('/api/logout', {})).status, 200)
  assert.equal((await c.call('/api/backup')).status, 401)
  for (let i = 0; i < 6; i++) assert.equal((await c.call(path, { password: 'wrong' })).status, 401)
  const limited = await c.login()
  assert.equal(limited.status, 429)
  assert.ok(limited.headers.get('retry-after'))
})
test('shared feed, concurrent paper orders, backtest, reset and guarded restore', async (t) => {
  let reads = 0
  const { client } = await start(t, (req) => {
    if (req.url.includes('ticker')) reads++
    return marketMock(req)
  })
  const a = client(),
    b = client()
  await Promise.all([a.login(), b.login()])
  const [state, other] = await Promise.all([a, b].map(async (c) => (await c.call('/api/state')).json()))
  assert.equal(reads, 1)
  assert.deepEqual(state.quotes, other.quotes)
  assert.equal(state.bars.length, 720)
  assert.equal((await (await a.call('/api/backtest?pair=BTC&frame=5m')).json()).curve.length, 300)
  const guide = await (await a.call('/api/guide')).json()
  assert.equal(guide.guide.bars.length, 121)
  const buy = { action: 'buy', ...spot, config: state.account.config }
  const buys = await Promise.all([a, b].map((c) => c.call('/api/action', buy)))
  assert.deepEqual(buys.map((r) => r.status).sort(), [200, 400])
  const p = await (await a.call('/api/backup')).json()
  const sell = { action: 'sell', ...spot, opened: p.pos.opened }
  assert.equal((await b.call('/api/action', sell)).status, 200)
  assert.equal((await a.call('/api/action', sell)).status, 400)
  const backup = await (await a.call('/api/backup')).json()
  assert.equal(backup.trades.length, 1)
  assert.equal((await a.call('/api/restore', backup)).status, 409)
  await a.call('/api/action', { ...spot, action: 'reset' })
  assert.equal((await b.call('/api/restore', { ...backup, cash: 5 })).status, 400)
  assert.equal((await b.call('/api/restore', backup)).status, 200)
  assert.deepEqual((await (await a.call('/api/backup')).json()).trades, backup.trades)
})
test('Worker caches fallback news and confines Wut to sealed packets', async (t) => {
  const calls = []
  const { client } = await start(t, async (r) => {
    calls.push(r.url)
    if (r.url.includes('coindesk')) return new Response('', { status: 429 })
    if (r.url.includes('decrypt.co'))
      return new Response(
        '<rss><channel><item><title>BTC</title><link>https://decrypt.co/post</link><pubDate>' +
          new Date().toUTCString() +
          '</pubDate></item></channel></rss>',
      )
    return marketMock(r)
  })
  const c = client()
  await c.login()
  for (let i = 0; i < 2; i++)
    assert.equal((await (await c.call('/api/news')).json()).items[0].source, 'Decrypt')
  assert.equal(calls.length, 2)
  assert.equal((await c.call('/api/studio/wut', {})).status, 415)
  assert.equal(
    (
      await c.call('/api/studio/wut', 'x'.repeat(65), {
        'Content-Type': 'application/octet-stream',
        'X-Wut-Route': 'https://example.net',
      })
    ).status,
    400,
  )
  assert.equal(calls.length, 2)
})
test('RunPod pairing is single-use across sessions, analysis rejects stale or unreadable images', async (t) => {
  const requests = []
  const { client } = await start(t, async (req) => {
    if (!req.url.includes('runpod.net')) return marketMock(req)
    const data = await req.json()
    requests.push(data)
    const verdict = { side: 'up', close: 'down', reason: 'a', risk: 'b', news: 'c', screen: null }
    return Response.json({
      choices: [{ message: { content: data.max_tokens === 32 ? 'OK' : JSON.stringify(verdict) } }],
    })
  })
  const a = client(),
    b = client(),
    path = '/api/studio/model'
  await a.login()
  await b.login()
  const r = await a.call(path, runpod)
  assert.equal(r.status, 200)
  assert.ok(!(await r.text()).includes(runpod.key))
  const invite = await (await a.call(path, { op: 'invite' })).json()
  assert.equal(invite.ttl, 120)
  const pair = { op: 'pair', code: invite.code }
  const joined = await (await b.call(path, pair)).json()
  assert.equal(joined.model, runpod.model)
  assert.equal((await a.call(path, pair)).status, 410)
  await a.call('/api/logout', {})
  const { guide } = await (await b.call('/api/guide?source=perp')).json()
  const body = { ...q, asof: guide.asof, connection: joined.connection }
  const analyze = (change) => b.call('/api/studio/analyze', { ...body, ...change })
  assert.equal((await analyze({ asof: 0 })).status, 409)
  assert.equal((await analyze({ image: 'abc' })).status, 400)
  const result = await (await analyze({ image: '/9j//9k=' })).json()
  assert.equal(result.matched, false)
  assert.equal(result.side, 'wait')
  assert.equal(result.close, 'none')
  assert.equal(requests.length, 2)
  const status = await (await b.call(path, { op: 'disconnect' })).json()
  assert.equal(status.connected, false)
})
test('completed study rows persist once across devices and reject arbitrary private fields', async (t) => {
  const { client } = await start(t)
  const a = client(),
    b = client()
  await a.login()
  await b.login()
  const study = new Study()
  const base = Math.floor(Date.now() / 10000) * 10 - 100
  for (let i = 0; i < 6; i++) {
    const time = base + i * 10
    const g = {
      ...q,
      asof: time,
      step: 10,
      quoteAt: time,
      ready: true,
      endAt: time + 10,
      entryUntil: time + 5,
      ticks: [[time, 100, 100.02]],
      bid: 100,
      ask: 100.02,
      current: [time, 100, 101, 99, 100.01],
      side: 'wait',
      trend: 'wait',
      rsi: 50,
      model: 'wait',
      fast: 100,
      slow: 100,
    }
    study.advance({ g, t: time, key: 'perp/BTC/10s/+0/quick/rules/text', pair: 'BTC', mode: 'quick' })
    study.lastQuote = time + 9
  }
  const rows = study.records.filter((r) => r.done),
    path = '/api/studio/study'
  assert.equal(rows.length, 2)
  assert.equal((await a.call(path, [{ ...rows[0], image: 'no' }])).status, 400)
  for (const c of [a, b]) assert.equal((await c.call(path, rows)).status, 200)
  assert.equal((await (await b.call(path)).json()).records.length, 2)
})

test('SQLite retains paper settings across process restart, and a password rotation invalidates cookies', async (t) => {
  const { mkdir, mkdtemp, rm } = await import('node:fs/promises')
  const { resolve } = await import('node:path')
  await mkdir('.wrangler', { recursive: true })
  const dir = await mkdtemp(resolve('.wrangler', 'ledger-test-'))
  const key = 'ca'.repeat(32)
  t.after(() => rm(dir, { recursive: true, force: true }))
  let saved
  const { mf, client } = await cloud(marketMock, { PULSE_KEY: key }, dir)
  try {
    const a = client()
    saved = (await a.login()).headers.get('Set-Cookie').split(';')[0]
    const config = { amount: 123, tp: 0.7, sl: 0.5, limit: 60 }
    assert.equal((await a.call('/api/action', { action: 'settings', ...spot, config })).status, 200)
  } finally {
    await mf.dispose()
  }
  for (const secret of [password, 'changed']) {
    const server = await cloud(marketMock, { PULSE_KEY: key, PULSE_PASSWORD: secret }, dir)
    try {
      const b = server.client()
      const res = await b.call('/api/backup', undefined, { cookie: saved })
      assert.equal(res.status, secret === password ? 200 : 401)
      if (res.ok) assert.equal((await res.json()).config.amount, 123)
    } finally {
      await server.mf.dispose()
    }
  }
})

test('Binance 403 only leases Spot series to one session and rejects unrequested or replayed input', async (t) => {
  const { client } = await start(t, (req) =>
    req.url.includes('binance') ? new Response('', { status: 403 }) : marketMock(req),
  )
  const a = client(),
    b = client()
  await a.login()
  await b.login()
  const state = await (await a.call('/api/state')).json()
  assert.equal(state.spot.length, 7)
  assert.equal((await (await b.call('/api/state')).json()).spot.length, 0)
  const task = state.spot.find((r) => r.key === 'ticker')
  const rows = await marketMock(new Request('https://data-api.binance.vision/api/v3/ticker/24hr')).json()
  const batch = [{ key: task.key, ticket: task.ticket, rows }]
  assert.equal((await b.call('/api/spot', batch)).status, 409)
  assert.equal((await a.call('/api/spot', batch)).status, 200)
  assert.equal((await a.call('/api/spot', batch)).status, 409)
  assert.equal((await (await b.call('/api/state')).json()).quotes.BTC.ask, 100.01)
  const g = await (await b.call('/api/guide?source=perp')).json()
  assert.equal(g.guide.ask, 100.02)
  assert.deepEqual(g.spot, [])
})
