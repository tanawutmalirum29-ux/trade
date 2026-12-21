import { check, only, pick, Problem } from './common.js'
import { conditions, pairs, frames, features, signal } from './strategy.js'

const { fee, slip, maxAge, initial } = conditions
export const day = (t) => Math.floor((t + 7 * 3600) / 86400)
const fresh = (q, t) => q && t - q.time >= -3 && t - q.time <= maxAge
const reasons = {
  stop: 'ตัดขาดทุน',
  target: 'ทำกำไร',
  timeout: 'ครบเวลา',
  manual: 'ปิดเอง',
  signal: 'สัญญาณขาย',
  limit: 'ขาดทุนรายวัน',
  end: 'จบทดสอบ',
}
const settings = { amount: [10, 2500], tp: [0.3, 10], sl: [0.1, 10], limit: [5, 1000] }
const range = (x, lo, hi) => Number.isFinite(x) && x >= lo && x <= hi
const time = (x) => Number.isFinite(x) && x > 0 && x < 4102444800
const price = (x) => Number.isFinite(x) && x > 0 && x < 1e12
const near = (a, b, tol = 0) => Math.abs(a - b) <= Math.max(tol, 1e-9 * Math.max(Math.abs(a), Math.abs(b)))
export const marketOK = (p, f) => pairs.includes(p) && typeof f === 'string' && Object.hasOwn(frames, f)
function validConfig(cfg) {
  return (
    only(cfg, 'amount tp sl limit') &&
    Object.entries(settings).every(([k, limits]) => range(cfg[k], ...limits))
  )
}
export function empty() {
  return {
    cash: initial,
    pos: null,
    trades: [],
    logs: [],
    bot: null,
    lastExit: 0,
    paused: null,
    config: { amount: 100, tp: 0.8, sl: 0.4, limit: 50 },
  }
}
function log(a, text, time) {
  a.logs.unshift({ time, text })
  a.logs.length = Math.min(150, a.logs.length)
}
const fields = 'cash config trades pos logs'
export function snapshot(a, t) {
  return { version: 'PulseTrade-1', saved: t, ...pick(a, fields) }
}
function validPosition(p, closed) {
  return (
    only(
      p,
      'pair frame source opened expires qty entry cost breakeven tp sl' +
        (closed ? ' closed exit fees pnl reason' : ''),
    ) &&
    marketOK(p.pair, p.frame) &&
    time(p.opened) &&
    ['bot', 'manual'].includes(p.source) &&
    (time(p.expires) || (p.source === 'manual' && p.expires === null)) &&
    [p.qty, p.entry, p.breakeven, p.tp, p.sl].every(price) &&
    range(p.cost, 10, 2500) &&
    p.sl < p.entry &&
    p.entry < p.tp &&
    near(p.qty * p.entry * (1 + fee), p.cost)
  )
}
export function restore(data, t) {
  const msg = 'ไฟล์สำรองไม่ถูกต้อง'
  check(
    only(data, 'version saved ' + fields) &&
      data.version === 'PulseTrade-1' &&
      time(data.saved) &&
      validConfig(data.config) &&
      range(data.cash, 0, 1e12 - 1) &&
      Array.isArray(data.trades) &&
      (data.pos === null || validPosition(data.pos, false)) &&
      Array.isArray(data.logs) &&
      data.logs.length <= 150 &&
      data.logs.every(
        (l) => only(l, 'time text') && time(l.time) && typeof l.text === 'string' && l.text.length <= 512,
      ),
    msg,
  )
  let expected = initial - (data.pos?.cost || 0),
    latest = data.pos?.opened ?? data.saved
  for (const r of data.trades) {
    check(
      validPosition(r, true) &&
        time(r.closed) &&
        r.closed >= r.opened &&
        r.closed <= latest &&
        price(r.exit) &&
        Number.isFinite(r.fees) &&
        r.fees >= 0 &&
        Number.isFinite(r.pnl) &&
        near(r.qty * r.exit * (1 - fee) - r.cost, r.pnl, 1e-7) &&
        typeof r.reason === 'string' &&
        Object.hasOwn(reasons, r.reason) &&
        r.reason !== 'end',
      msg,
    )
    expected += r.pnl
    latest = r.opened
  }
  check(near(data.cash, expected, 1e-6), msg)
  const a = { ...empty(), ...pick(data, fields), lastExit: data.trades[0]?.closed || 0 }
  log(a, 'กู้คืนพอร์ตแล้ว · บอทปิดอยู่', t)
  return a
}

export function position(pair, frame, ask, opened, cfg, source = 'bot') {
  const entry = ask * (1 + slip),
    cost = cfg.amount,
    qty = cost / (1 + fee) / entry
  return {
    pair,
    frame,
    entry,
    qty,
    cost,
    breakeven: cost / (qty * (1 - fee) * (1 - slip)),
    tp: entry * (1 + cfg.tp / 100),
    sl: entry * (1 - cfg.sl / 100),
    opened,
    source,
    expires: source === 'bot' ? opened + frames[frame] * 5 : null,
  }
}
function settle(p, bid, closed, reason) {
  const exit = bid * (1 - slip)
  return {
    ...p,
    exit,
    closed,
    reason,
    pnl: p.qty * exit * (1 - fee) - p.cost,
    fees: fee * p.qty * (p.entry + exit),
  }
}
function daily(a, t) {
  return a.trades.reduce((sum, r) => (day(r.closed) === day(t) ? sum + r.pnl : sum), 0)
}
function enter(a, pair, frame, q, t, source) {
  check(!a.pos && a.cash >= a.config.amount, 'เปิดได้ครั้งละ 1 สถานะ และต้องมีเงินคงเหลือเพียงพอ')
  check(fresh(q, t), 'ราคาไม่เป็นปัจจุบัน กรุณารอข้อมูลใหม่')
  const p = position(pair, frame, q.ask, t, a.config, source)
  check(q.bid > p.sl, 'ส่วนต่างราคากว้างเกินจุดตัดขาดทุน')
  check(
    daily(a, t) + settle(p, p.sl, t, 'stop').pnl > -a.config.limit,
    'ความเสี่ยงรวมถึงเพดานขาดทุนรายวันแล้ว กรุณาลดเงินต่อครั้ง',
  )
  a.cash -= p.cost
  a.pos = p
  log(
    a,
    'ซื้อ ' + pair + '/USDT · ' + p.cost.toFixed(2) + ' USDT · ' + (source === 'bot' ? 'บอท' : 'ด้วยตนเอง'),
    t,
  )
}
function close(a, bid, t, reason) {
  const r = settle(a.pos, bid, t, reason)
  a.trades.unshift(r)
  a.cash += r.pnl + r.cost
  a.pos = null
  a.lastExit = t
  log(a, 'ขาย ' + r.pair + '/USDT · ' + reasons[reason] + ' · ' + r.pnl.toFixed(3) + ' USDT', t)
}
function exitReason(p, bid, t, side) {
  if (bid <= p.sl) return 'stop'
  if (bid >= p.tp) return 'target'
  if (p.source === 'bot') {
    if (t >= p.expires) return 'timeout'
    if (side === 'sell') return 'signal'
  }
}

export function tick(a, market, t) {
  const { pos: p, bot } = a,
    focus = p || bot
  if (!focus) return false
  const { pair, frame } = focus,
    q = market.quotes[pair]
  if (!fresh(q, t)) return false
  if (p) {
    const side = p.source === 'bot' ? market.analysis(pair, frame)?.side : null
    let reason = exitReason(p, q.bid, t, side)
    if (daily(a, t) + settle(p, q.bid, t, '').pnl <= -a.config.limit) reason = 'limit'
    if (!reason) return false
    close(a, q.bid, t, reason)
    if (bot && (reason === 'limit' || daily(a, t) <= -a.config.limit)) {
      a.bot = null
      a.paused = 'ถึงขีดจำกัดขาดทุนรายวัน'
      log(a, 'หยุดบอทเพราะถึงขีดจำกัดขาดทุนรายวัน', t)
    }
    return true
  }
  const step = frames[frame],
    candle = Math.floor(t / step)
  if (Math.floor(a.lastExit / step) >= candle || bot.evaluated === candle) return false
  const s = market.analysis(pair, frame)
  if (!s || q.time < s.asof) return false
  Object.assign(bot, { evaluated: candle, checkedAt: t, decision: s })
  log(
    a,
    pair + ' · ' + frame + ' · คะแนน ' + s.score + '/100 · ' + (s.side === 'buy' ? 'พบสัญญาณซื้อ' : 'รอจังหวะ'),
    t,
  )
  if (s.side === 'buy') {
    try {
      enter(a, pair, frame, q, t, 'bot')
    } catch (e) {
      if (!(e instanceof Problem)) throw e
      a.bot = null
      a.paused = e.message
      log(a, 'พักบอท · ' + e.message, t)
    }
  }
  return true
}

function activity(a, market, t) {
  const { pos, bot } = a,
    focus = pos || bot
  if (!focus) return { phase: a.paused ? 'paused' : 'off', reason: a.paused }
  const { pair, frame } = focus,
    q = market.quotes[pair],
    period = frames[frame],
    candle = Math.floor(t / period)
  const state = {
    pair,
    frame,
    period,
    quoteAt: q?.time ?? null,
    nextAt: bot && !pos ? (candle + 1) * period : null,
  }
  if (!fresh(q, t)) return { ...state, phase: 'stale' }
  if (pos)
    return {
      ...state,
      phase: 'holding',
      expires: pos.expires,
      bid: q.bid,
      signal: pos.source === 'bot' ? market.analysis(pair, frame) : null,
    }
  if (Math.floor(a.lastExit / period) >= candle) return { ...state, phase: 'cooldown' }
  if (bot.evaluated === candle)
    return { ...state, phase: 'waiting', signal: bot.decision, checkedAt: bot.checkedAt }
  return { ...state, phase: 'checking' }
}

export function portfolio(a, market, t) {
  const { cash, pos, config, logs, bot, trades } = a,
    q = pos && market.quotes[pos.pair]
  const pnl = q ? settle(pos, q.bid, t, '').pnl : 0
  return {
    cash,
    pos,
    config,
    logs,
    bot,
    activity: activity(a, market, t),
    closedToday: trades.filter((r) => day(r.closed) === day(t)).length,
    trades: trades.slice(0, 200),
    total: trades.length,
    unrealized: pnl,
    equity: cash + (pos ? pos.cost + pnl : 0),
    today: daily(a, t) + pnl,
  }
}

export function action(a, market, order, t) {
  const { action: op, pair, frame, config, opened } = order || {}
  check(marketOK(pair, frame) && ['start', 'stop', 'buy', 'sell', 'settings', 'reset'].includes(op))
  const q = market.quotes[pair]
  if (op === 'stop') {
    a.bot = null
    a.paused = null
    log(a, 'ปิดบอท · หยุดเปิดสถานะใหม่', t)
  } else if (op === 'sell') {
    check(a.pos && a.pos.opened === opened && a.pos.pair === pair, 'สถานะนี้ปิดแล้ว')
    check(fresh(q, t), 'รอราคาใหม่เพื่อปิดสถานะ')
    close(a, q.bid, t, 'manual')
  } else {
    check(!a.bot && !a.pos, 'โปรดปิดบอทและสถานะเดิมก่อน')
    if (op === 'reset') return empty()
    check(validConfig(config), 'โปรดตรวจสอบการตั้งค่า')
    if (op === 'settings') {
      a.config = config
      a.paused = null
      log(a, 'บันทึกการจัดการความเสี่ยงแล้ว', t)
    } else {
      check(
        Object.keys(settings).every((k) => config[k] === a.config[k]),
        'การตั้งค่าเปลี่ยนแปลง กรุณาตรวจสอบใหม่',
      )
      if (op === 'buy') enter(a, pair, frame, q, t, 'manual')
      else {
        check(fresh(q, t) && market.analysis(pair, frame), 'รอราคาและสัญญาณล่าสุดก่อนเปิดบอท')
        check(daily(a, t) > -config.limit && a.cash >= config.amount, 'ถึงขีดจำกัดขาดทุนหรือยอดคงเหลือไม่พอ')
        a.paused = null
        a.bot = { pair, frame, evaluated: -1, started: t }
        log(a, 'เปิดบอท ' + pair + '/USDT · ' + frame, t)
      }
    }
  }
  return a
}

export function backtest(pair, frame, bars, config) {
  const fs = features(bars),
    a = empty(),
    curve = [],
    begin = bars.length - 300
  a.config = config
  let peak = initial,
    drawdown = 0,
    end
  for (let i = begin; i < bars.length; i++) {
    const [t, o, h, l, c] = bars[i],
      side = signal(fs, i - 1).side,
      bid = o * 0.9999
    if (a.pos) {
      const reason = exitReason(a.pos, bid, t, side)
      if (reason) close(a, bid, t, reason)
    } else if (side === 'buy') {
      try {
        enter(a, pair, frame, { time: t, ask: o * 1.0001, bid }, t, 'bot')
      } catch (e) {
        if (!(e instanceof Problem)) throw e
      }
    }
    end = t + frames[frame] - 1
    if (a.pos) {
      if (l * 0.9999 <= a.pos.sl) close(a, a.pos.sl, end, 'stop')
      else if (h * 0.9999 >= a.pos.tp) close(a, a.pos.tp, end, 'target')
      else if (i === bars.length - 1) close(a, c * 0.9999, end, 'end')
    }
    const value = a.cash + (a.pos ? a.pos.cost + settle(a.pos, c * 0.9999, end, '').pnl : 0)
    curve.push(Number((value - initial).toFixed(5)))
    peak = Math.max(peak, value)
    drawdown = Math.max(drawdown, peak - value)
  }
  return {
    pair,
    frame,
    config,
    start: bars[begin][0],
    end,
    curve,
    trades: a.trades,
    drawdown,
    profit: a.cash - initial,
    wins: a.trades.filter((r) => r.pnl > 0).length,
  }
}
