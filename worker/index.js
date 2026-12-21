import { attach, relayScreen } from './screen.js'
import { DurableObject } from 'cloudflare:workers'
import { check, Problem, failure, now, limited, decode, json } from './common.js'
import { Sessions } from './session.js'
import { Ledger } from './storage.js'
import { Market } from './market.js'
import { binanceGuide, validateGuide, maxDelay } from './iq.js'
import { conditions } from './strategy.js'
import { portfolio, position, snapshot, backtest, marketOK } from './paper.js'
import { Studio, forward, binary } from './studio.js'

const publicFiles = new Set([
  '/login.css',
  '/login.js',
  '/orbit.svg',
  '/logo.svg',
  '/fonts/thai.woff2',
  '/fonts/inter.woff2',
])
const pages = new Set(['/', '/index.html', '/login', '/login.html', '/studio', '/studio.html'])
const security = {
  'Cache-Control': 'no-store',
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'no-referrer',
  'Strict-Transport-Security': 'max-age=31536000',
  'Content-Security-Policy':
    "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self' https://data-api.binance.vision wss://ws.iqoption.com wss://ws.trade.iqoption.com; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'",
}

async function route(req, env) {
  const url = new URL(req.url),
    path = url.pathname,
    headers = req.headers
  if (url.protocol !== 'https:' && !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname))
    return Response.redirect('https://' + url.host + path + url.search, 308)
  const upgrade = headers.get('Upgrade')?.toLowerCase() === 'websocket'
  check(['GET', 'HEAD', 'POST'].includes(req.method), 'ไม่รองรับคำขอนี้', 405)
  if (upgrade || req.method === 'POST') {
    const origin = headers.get('Origin')
    check(
      headers.get('Sec-Fetch-Site') !== 'cross-site' &&
        (!origin || origin === url.origin) &&
        (upgrade
          ? path === '/api/live' && origin === url.origin && req.method === 'GET'
          : headers.get('X-Pulse') === 'paper'),
      'โปรดเปิดเว็บไซต์โดยตรงแล้วลองอีกครั้ง',
      403,
    )
  }
  if (path === '/healthz') return Response.json({ ok: true })
  const stub = env.PULSE.getByName('pulsetrade-v1', { locationHint: 'apac' })
  if (path.startsWith('/api/')) return stub.fetch(req)
  check(req.method !== 'POST', 'ไม่พบหน้านี้', 404)
  const asset = (p) => env.ASSETS.fetch(new Request(new URL(p, url.origin), { method: req.method }))
  if (publicFiles.has(path)) return asset(path)
  const session = await stub.fetch(new URL('/api/session', url.origin), { headers: req.headers })
  if (session.status === 401)
    return pages.has(path) ? asset('/login.html') : Response.redirect(url.origin + '/login', 303)
  if (!session.ok) return session
  if (path === '/login' || path === '/login.html') return Response.redirect(url.origin + '/', 303)
  if (path === '/') return asset('/index.html')
  if (path === '/studio') return asset('/studio.html')
  if (path === '/PulseIQShare.apk') {
    const file = await asset(path)
    if (!file.ok) return file
    const response = new Response(file.body, file)
    response.headers.set('Content-Type', 'application/vnd.android.package-archive')
    response.headers.set('Content-Disposition', 'attachment; filename="PulseIQShare.apk"')
    return response
  }
  check(/^\/[a-zA-Z0-9_.\/-]+$/.test(path) && !path.includes('//'), 'ไม่พบหน้านี้', 404)
  return asset(path)
}
export default {
  async fetch(request, env) {
    let response
    try {
      response = await route(request, env)
    } catch (e) {
      response = failure(e)
    }
    if (response.status === 101) return response
    const res = new Response(request.method === 'HEAD' ? null : response.body, response)
    for (const [k, v] of Object.entries(security)) res.headers.set(k, v)
    const url = new URL(request.url)
    // Safari does not consistently include same-host WebSockets in 'self'.
    if (url.protocol === 'https:')
      res.headers.set(
        'Content-Security-Policy',
        security['Content-Security-Policy'].replace(
          "connect-src 'self'",
          "connect-src 'self' wss://" + url.host,
        ),
      )
    return res
  },
}

export class Pulse extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env)
    this.sessions = new Sessions(ctx.storage.sql, env)
    this.ledger = new Ledger(ctx.storage)
    this.market = new Market(ctx.storage.sql)
    this.studio = new Studio(this.sessions, this.market, env, ctx.storage)
    this.pending = new WeakMap()
  }
  alarm() {
    return this.studio.expire()
  }
  auth(sid) {
    check(this.sessions.allows(sid), 'กรุณาเข้าสู่ระบบอีกครั้ง', 401)
  }
  async fetch(req) {
    try {
      const url = new URL(req.url),
        path = url.pathname.slice(5)
      const sid = await this.sessions.identify(req)
      if (path === 'login' && req.method === 'POST')
        return await this.sessions.login(
          await json(req),
          req.headers.get('CF-Connecting-IP') || 'unknown',
          sid,
        )
      this.auth(sid)
      if (req.method === 'GET') {
        if (path === 'session') return Response.json({ authenticated: true })
        if (path === 'feeds') return Response.json({ status: this.market.status })
        if (path === 'live') {
          check(req.headers.get('Upgrade')?.toLowerCase() === 'websocket', 'ต้องใช้ WebSocket', 426)
          const [client, server] = Object.values(new WebSocketPair())
          attach(this.ctx, server, sid, req)
          return new Response(null, { status: 101, webSocket: client })
        }
        if (path === 'studio/model') return Response.json(await this.studio.model(sid))
        if (path === 'studio/study') return Response.json(this.ledger.study())
        if (path === 'news') return Response.json(await this.market.headlines())
        if (path === 'backup') {
          const t = now(),
            name = new Date((t + 25200) * 1000)
              .toISOString()
              .slice(0, 19)
              .replace(/[-:]/g, '')
              .replace('T', '-')
          return Response.json(snapshot(this.ledger.account, t), {
            headers: { 'Content-Disposition': 'attachment; filename="PulseTrade-' + name + '.json"' },
          })
        }
        if (['guide', 'state', 'backtest'].includes(path))
          return Response.json(await this.view(path, url.searchParams, sid))
      }
      if (req.method === 'POST') {
        if (path === 'logout') {
          for (const ws of this.ctx.getWebSockets(sid)) ws.close(4001, 'Logged out')
          return this.sessions.revoke(sid)
        }
        if (path === 'studio/wut') {
          check(req.headers.get('Content-Type') === binary, 'ชนิดข้อมูลไม่ถูกต้อง', 415)
          const packet = await limited(req, 131072)
          this.auth(sid)
          const data = await forward(req.headers.get('X-Wut-Route'), packet)
          this.auth(sid)
          return new Response(data, {
            headers: { 'Content-Type': binary, 'X-Wut-Length': String(data.length) },
          })
        }
        const limits = {
          spot: 1500000,
          restore: 10000000,
          'studio/analyze': 560000,
          'studio/model': 4096,
          'studio/study': 250000,
          action: 4096,
        }
        check(Object.hasOwn(limits, path), 'ไม่พบคำสั่งนี้', 404)
        const body = await json(req, limits[path])
        this.auth(sid)
        if (path === 'spot') return Response.json(this.receiveSpot(sid, body))
        if (path === 'studio/model') return Response.json(await this.studio.model(sid, body))
        if (path === 'studio/analyze') return Response.json(await this.studio.analyze(sid, body))
        if (path === 'studio/study') return Response.json(this.ledger.study(body))
        const t = now()
        if (path === 'restore') this.ledger.restore(body, t)
        else this.ledger.act(this.market, body, t)
        return Response.json(portfolio(this.ledger.account, this.market, t))
      }
      throw new Problem(404, 'ไม่พบคำสั่งนี้')
    } catch (e) {
      return failure(e)
    }
  }

  receiveSpot(sid, batch) {
    const result = this.market.accept(sid, batch)
    this.ledger.update(this.market, now())
    return result
  }
  async view(path, params, sid) {
    const guiding = path === 'guide',
      market = this.market,
      ledger = this.ledger
    const pair = params.get('pair') ?? 'BTC',
      frame = params.get('frame') ?? (guiding ? '10s' : '5m')
    const rev = Number(params.get('rev')),
      source = params.get('source') ?? 'binance'
    const q = {
      pair,
      frame,
      rev,
      source,
      phase: Number(params.get('phase')),
      mode: params.get('mode') ?? 'trend',
    }
    const step = guiding ? validateGuide(q) : null
    if (!guiding) check(marketOK(pair, frame), 'ไม่รองรับคู่หรือช่วงเวลานี้')
    const focus = ledger.account.pos || ledger.account.bot
    if (guiding && source !== 'binance') {
      await market.iq.watch(q)
      if (focus)
        market.watchSpot(focus, null).then(() => {
          if (this.sessions.allows(sid)) ledger.update(market, now())
        })
    } else await market.watchSpot(focus, { pair, frame, step })
    this.auth(sid)
    const t = now()
    ledger.update(market, t)
    const a = ledger.account
    const spot =
      path === 'backtest'
        ? []
        : market.plan(sid, focus, guiding && source !== 'binance' ? null : { pair, frame, step })
    const base = {
      browserSpot: market.status.binance === 403,
      now: t,
      canLogout: true,
      sparks: market.sparks,
      quotes: market.quotes,
    }
    if (guiding) {
      const view =
        source === 'binance'
          ? {
              ...base,
              source,
              maxDelay,
              maxAge: conditions.maxAge,
              guide: binanceGuide(market.seconds[pair], q),
            }
          : market.iq.snapshot(q)
      return { ...view, spot, canLogout: true, paperActive: !!(a.bot || a.pos) }
    }
    const data = market.series[pair + frame],
      signal = market.analysis(pair, frame),
      quote = market.quotes[pair]
    if (path === 'backtest') {
      check(signal, 'กำลังโหลดข้อมูลย้อนหลัง กรุณาลองอีกครั้ง', 409)
      return backtest(pair, frame, data.bars.slice(0, -1), a.config)
    }
    return {
      ...base,
      spot,
      ...conditions,
      account: portfolio(a, market, t),
      signal,
      revision: data?.revision || 0,
      bars: data && rev !== data.revision ? data.bars : null,
      plan: quote ? position(pair, frame, quote.ask, t, a.config) : null,
    }
  }

  // The socket carries quotes and opaque WUT2 frames.
  // Commands, credentials and model calls always use authenticated HTTP POST.
  async webSocketMessage(ws, message) {
    const attachment = ws.deserializeAttachment()
    const { sid } = attachment
    let id,
      active = false
    try {
      this.auth(sid)
      if (attachment.channel) {
        relayScreen(this.ctx, this.sessions, ws, attachment, message)
        return
      }
      check((this.pending.get(ws) || 0) < 4, 'รอคำขอก่อนหน้า', 429)
      this.pending.set(ws, (this.pending.get(ws) || 0) + 1)
      active = true
      if (typeof message !== 'string') {
        check(message.byteLength >= 128 && message.byteLength <= 131141)
        id = new DataView(message).getUint32(0)
        if (new Uint8Array(message)[4] === 80) {
          relayScreen(this.ctx, this.sessions, ws, attachment, message)
          return
        }
        const packet = await forward(decode(message.slice(4, 68)), new Uint8Array(message, 68))
        this.auth(sid)
        const reply = new Uint8Array(4 + packet.length)
        new DataView(reply.buffer).setUint32(0, id)
        reply.set(packet, 4)
        ws.send(reply)
        return
      }
      check(message.length <= 1500000)
      const input = JSON.parse(message)
      id = input.id
      check(Number.isSafeInteger(id) && typeof input.route === 'string')
      if (input.route === 'spot') {
        const data = this.receiveSpot(sid, input.batch)
        ws.send(JSON.stringify({ id, data }))
        return
      }
      check(message.length <= 1024)
      const [path, query] = input.route.split('?')
      check(['state', 'guide'].includes(path))
      const start = now(),
        data = await this.view(path, new URLSearchParams(query), sid)
      this.auth(sid)
      ws.send(JSON.stringify({ id, data, processing: now() - start }))
    } catch (e) {
      if (e.status === 401) {
        ws.close(4001, 'Expired')
        return
      }
      if (ws.readyState === 1) ws.send(JSON.stringify({ id, status: e.status || 400 }))
    } finally {
      if (active) this.pending.set(ws, this.pending.get(ws) - 1)
    }
  }
  webSocketClose(ws) {
    if (ws.readyState < 2) ws.close(1000)
  }
  webSocketError(ws) {
    ws.close(1011, 'Connection error')
  }
}
