import { convertV4MiniflareOptions, Miniflare, Response } from 'miniflare'
import { build } from 'esbuild'
import { readFile } from 'node:fs/promises'
import { extname } from 'node:path'
import { randomBytes } from 'node:crypto'

export const password = 'local6'
const types = {
  '.js': 'application/javascript',
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css',
  '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2',
}
export async function cloud(external, extra = {}, persist = false) {
  const bundle = await build({
    entryPoints: ['worker/index.js'],
    bundle: true,
    write: false,
    format: 'esm',
    external: ['cloudflare:workers'],
  })
  const mf = new Miniflare(
    convertV4MiniflareOptions({
      resourcePersistencePath: persist || undefined,
      host: '127.0.0.1',
      workers: [
        {
          name: 'pulsetrade',
          script: bundle.outputFiles[0].text,
          modules: true,
          compatibilityDate: '2026-06-01',
          durableObjects: { PULSE: { className: 'Pulse', useSQLite: true } },
          bindings: { PULSE_PASSWORD: password, PULSE_KEY: randomBytes(32).toString('hex'), ...extra },
          serviceBindings: {
            ASSETS: async (req) => {
              const path = new URL(req.url).pathname
              try {
                return new Response(await readFile('static' + path), {
                  headers: { 'Content-Type': types[extname(path)] || 'text/plain' },
                })
              } catch {
                return new Response(null, { status: 404 })
              }
            },
          },
          outboundService: async (req) => {
            const r = await external(req)
            return new Response(await r.arrayBuffer(), { status: r.status, headers: r.headers })
          },
        },
      ],
    }),
  )
  const url = (await mf.ready).origin
  return {
    mf,
    url,
    client() {
      let cookie = ''
      async function call(path, data, opts = {}) {
        const r = await mf.dispatchFetch(url + path, {
          method: data === undefined ? 'GET' : 'POST',
          headers: { cookie, 'X-Pulse': 'paper', origin: url, 'Content-Type': 'application/json', ...opts },
          body: data === undefined ? undefined : JSON.stringify(data),
        })
        if (r.headers.get('Set-Cookie')) cookie = r.headers.get('Set-Cookie').split(';')[0]
        return r
      }
      return { call, login: () => call('/api/login', { password }) }
    },
  }
}
export function marketMock(req) {
  const u = new URL(req.url),
    t = Math.floor(Date.now() / 1000)
  if (u.host === 'api.iqoption.com' && req.method === 'POST') {
    const asset = {
      id: 1979,
      type: 'Crypto',
      ticker: 'BTC',
      name: 'Bitcoin-PerpFuture',
      isOTC: false,
      quotation: { bid: 100, ask: 100.02 },
    }
    return Response.json({ data: { q1979: asset } }, { headers: { Date: new Date().toUTCString() } })
  }
  if (u.pathname.endsWith('/ticker/24hr'))
    return Response.json([
      {
        symbol: 'BTCUSDT',
        closeTime: Date.now(),
        bidPrice: 100,
        askPrice: 100.01,
        lastPrice: 100,
        lowPrice: 99,
        highPrice: 101,
        quoteVolume: 100000,
        priceChangePercent: 0.5,
      },
    ])
  if (u.pathname.endsWith('/klines')) {
    const n = Number(u.searchParams.get('limit')),
      interval = u.searchParams.get('interval')
    const step = { '5m': 300, '15m': 900, '1s': 1 }[interval],
      end = Math.floor((Number(u.searchParams.get('endTime')) / 1000 || t) / step)
    return Response.json(
      Array.from({ length: n }, (_, i) => [
        (end + i - n + 1) * step * 1000,
        100,
        101,
        99,
        100 + Math.sin(i),
        3,
      ]),
    )
  }
  return new Response('unavailable', { status: 503 })
}
