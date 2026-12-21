// Anonymous public data only. No keys, cookies, broker calls, or open proxy.
const symbols = ['BTC', 'ETH', 'SOL', 'BNB', 'XRP'].map((p) => p + 'USDT')
let retry = 0
const pending = new Set()
document.addEventListener('visibilitychange', () => {
  if (document.hidden) for (const request of pending) request.abort()
})
async function query(path, params, signal) {
  if (document.hidden || Date.now() < retry) throw Error()
  const r = await fetch(
    'https://data-api.binance.vision/api/v3/' + path + '?' + new URLSearchParams(params),
    { signal, credentials: 'omit', redirect: 'error', cache: 'no-store' },
  )
  if (!r.ok) {
    if ([403, 418, 429, 451].includes(r.status))
      retry = Date.now() + 1000 * Math.max(60, Number(r.headers.get('Retry-After')) || 120)
    throw Error()
  }
  return r.json()
}
async function read(task, signal) {
  if (task.type === 'ticker') return query('ticker/24hr', { symbols: JSON.stringify(symbols) }, signal)
  const { pair, frame, limit } = task,
    symbol = pair + 'USDT'
  if (!symbols.includes(symbol) || !Number.isInteger(limit) || limit < 1 || limit > 7260) throw Error()
  const page = async (n, params = {}) => {
    const data = await query('klines', { symbol, interval: frame, limit: n, ...params }, signal)
    return data.map((bar) => bar.slice(0, 6))
  }
  const recent = await page(Math.min(1000, limit))
  if (limit <= 1000) return recent
  const earlier = []
  for (let left = limit - 1000, i = 0; left > 0; left -= 1000, i++)
    earlier.unshift(page(Math.min(1000, left), { endTime: recent[0][0] - i * 1000000 - 1 }))
  return [...(await Promise.all(earlier)).flat(), ...recent]
}
export async function collect(tasks, send) {
  if (!tasks?.length || document.hidden || Date.now() < retry) return
  const controller = new AbortController()
  pending.add(controller)
  const timer = setTimeout(() => controller.abort(), 8200)
  try {
    const rows = await Promise.allSettled(
      tasks.map(async (task) => ({
        key: task.key,
        ticket: task.ticket,
        rows: await read(task, controller.signal),
      })),
    )
    const batch = rows.filter((r) => r.status === 'fulfilled').map((r) => r.value)
    if (batch.length && !document.hidden) await send(batch)
  } finally {
    clearTimeout(timer)
    pending.delete(controller)
  }
}
