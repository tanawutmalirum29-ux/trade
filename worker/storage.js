import { check, now, only, validText } from './common.js'
import { action, empty, restore, tick } from './paper.js'

const sides = ['wait', 'up', 'down']
const strings = { key: 240, model: 160, reason: 500, risk: 350, news: 500 }
const numbers = 'at seen bid ask rsi fast slow newsAt latency'.split(' ')
const fields =
  'key strategy at seen bid ask side late mode rsi trend fast slow modelVote done model proposal reason risk news newsAt latency trade exit interrupted 1 3 5'
function validStudy(r) {
  if (
    !only(r, fields) ||
    r.done !== true ||
    !validText(r.key, 240) ||
    !['trend', 'quick', 'ai'].includes(r.strategy) ||
    !['quick', 'trend'].includes(r.mode) ||
    !sides.includes(r.side) ||
    !sides.includes(r.trend) ||
    !sides.includes(r.modelVote) ||
    !Number.isInteger(r.at) ||
    r.at <= 0 ||
    r.at > now() + 5 ||
    !(r.bid > 0 && r.ask >= r.bid) ||
    typeof r.late !== 'boolean' ||
    (r.interrupted !== undefined && r.interrupted !== true)
  )
    return false
  for (const k of numbers) if (k in r && !Number.isFinite(r[k])) return false
  for (const [k, max] of Object.entries(strings)) if (k in r && !validText(r[k], max)) return false
  if ('proposal' in r && !sides.includes(r.proposal)) return false
  if (
    'trade' in r &&
    !(
      only(r.trade, 'entry side') &&
      Number.isFinite(r.trade.entry) &&
      r.side !== 'wait' &&
      r.trade.side === r.side
    )
  )
    return false
  if (
    'exit' in r &&
    !(
      r.trade &&
      only(r.exit, 'price reason time net') &&
      validText(r.exit.reason, 32) &&
      [r.exit.price, r.exit.time, r.exit.net].every(Number.isFinite)
    )
  )
    return false
  if (!r.interrupted && r.trade && !r.exit) return false
  for (const k of [1, 3, 5]) {
    const h = r[k]
    if (r.interrupted && h === undefined) continue
    if (!only(h, 'time up down') || ![h.time, h.up, h.down].every(Number.isFinite)) return false
  }
  return true
}

export class Ledger {
  constructor(storage) {
    this.storage = storage
    const sql = (this.sql = storage.sql)
    sql.exec('CREATE TABLE IF NOT EXISTS cache(id TEXT PRIMARY KEY,data TEXT)')
    sql.exec('CREATE TABLE IF NOT EXISTS fills(id INTEGER PRIMARY KEY,data TEXT)')
    sql.exec('CREATE TABLE IF NOT EXISTS studies(id TEXT PRIMARY KEY,data TEXT) WITHOUT ROWID')
    const [row] = sql.exec("SELECT data FROM cache WHERE id='paper'")
    this.account = row
      ? {
          ...JSON.parse(row.data),
          trades: Array.from(sql.exec('SELECT data FROM fills ORDER BY id DESC'), (r) => JSON.parse(r.data)),
        }
      : empty()
    this.inserts = 89
  }
  // Only write when state changes. Closed fills are independent rows so the
  // portfolio can grow beyond the SQLite per-row size limit.
  save(a, replace = false) {
    const { trades, ...state } = a
    this.storage.transactionSync(() => {
      if (replace) this.sql.exec('DELETE FROM fills')
      const added = replace ? trades.length : trades.length - this.account.trades.length
      for (let i = added - 1; i >= 0; i--)
        this.sql.exec('INSERT INTO fills(data) VALUES (?)', JSON.stringify(trades[i]))
      this.sql.exec("INSERT OR REPLACE INTO cache VALUES ('paper',?)", JSON.stringify(state))
    })
    this.account = a
  }
  copy() {
    const a = this.account
    return { ...a, logs: a.logs.slice(), trades: a.trades.slice(), bot: a.bot && { ...a.bot } }
  }
  update(market, t) {
    if (!(this.account.pos || this.account.bot)) return
    const a = this.copy()
    if (tick(a, market, t)) this.save(a)
  }
  act(market, order, t) {
    this.save(action(this.copy(), market, order, t), order.action === 'reset')
  }
  restore(data, t) {
    const a = this.account
    check(
      !a.pos && !a.bot && !a.trades.length && !a.logs.length,
      'กู้คืนได้เฉพาะพอร์ตใหม่ เพื่อป้องกันข้อมูลเดิมถูกเขียนทับ',
      409,
    )
    this.save(restore(data, t), true)
  }
  study(rows) {
    if (rows === undefined)
      return {
        records: Array.from(this.sql.exec('SELECT data FROM studies ORDER BY id DESC LIMIT 1800'), (r) =>
          JSON.parse(r.data),
        ).reverse(),
      }
    check(Array.isArray(rows) && rows.length > 0 && rows.length <= 50 && rows.every(validStudy))
    this.storage.transactionSync(() => {
      for (const r of rows) {
        const id = String(r.at).padStart(12, '0') + ':' + r.strategy + ':' + r.key
        // A second screen may finish the same observation after a disconnected tab.
        this.sql.exec(
          "INSERT INTO studies VALUES (?,?) ON CONFLICT(id) DO UPDATE SET data=excluded.data WHERE json_extract(studies.data,'$.interrupted')=1 AND json_extract(excluded.data,'$.interrupted') IS NULL",
          id,
          JSON.stringify(r),
        )
      }
      this.inserts += rows.length
      if (this.inserts >= 90) {
        this.sql.exec(
          'DELETE FROM studies WHERE id < (SELECT id FROM studies ORDER BY id DESC LIMIT 1 OFFSET 1799)',
        )
        this.inserts = 0
      }
    })
    return { ok: true }
  }
}
