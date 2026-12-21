import { encode, decode, token, random, now, Problem, only, validText, check } from './common.js'

const ttl = 43200,
  rememberTTL = 604800
const cookie = (sid, age) =>
  'pulse_session=' +
  sid +
  '; Path=/; Secure; HttpOnly; SameSite=Lax' +
  (age === undefined ? '' : '; Max-Age=' + age)

// Never persist raw cookies or a verifier derived from the short password alone.
// The independent high-entropy Worker Secret also protects temporary model keys.
export class Sessions {
  constructor(sql, env) {
    this.sql = sql
    this.password = env.PULSE_PASSWORD || ''
    this.enabled =
      Array.from(this.password.trim()).length >= 6 &&
      this.password.length <= 1024 &&
      !/[\x00-\x1f\x7f]/.test(this.password) &&
      /^[a-f0-9]{64}$/.test(env.PULSE_KEY || '')
    sql.exec(
      'CREATE TABLE IF NOT EXISTS sessions (sid TEXT PRIMARY KEY, expires REAL, profile BLOB, revision TEXT, until REAL, invite TEXT, deadline REAL)',
    )
    sql.exec('CREATE TABLE IF NOT EXISTS attempts (client TEXT PRIMARY KEY, since REAL, n INTEGER)')
    if (this.enabled) {
      const key = Uint8Array.from(env.PULSE_KEY.match(/../g), (h) => parseInt(h, 16))
      this.hmac = crypto.subtle.importKey('raw', key, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
      this.aes = this.sign('model-key').then((k) =>
        crypto.subtle.importKey('raw', k, 'AES-GCM', false, ['encrypt', 'decrypt']),
      )
      this.expected = this.sign('login:' + this.password)
    }
  }
  async sign(s) {
    return crypto.subtle.sign('HMAC', await this.hmac, encode(s))
  }
  async id(value) {
    if (!this.enabled || !value) return ''
    return btoa(
      String.fromCharCode(...new Uint8Array(await this.sign('session:' + value + ':' + this.password))),
    )
  }
  async identify(req) {
    return this.id(req.headers.get('Cookie')?.match(/(?:^|;\s*)pulse_session=([\w-]{43})(?:;|$)/)?.[1])
  }
  allows(sid) {
    return (
      this.enabled &&
      !!sid &&
      !!this.sql.exec('SELECT 1 FROM sessions WHERE sid=? AND expires>?', sid, now()).toArray().length
    )
  }
  revoke(sid) {
    if (sid) this.sql.exec('DELETE FROM sessions WHERE sid=?', sid)
    return Response.json({ ok: true }, { headers: { 'Set-Cookie': cookie('', 0) } })
  }
  async login(data, client, old) {
    check(this.enabled, 'ยังไม่ได้ตั้งรหัสผ่านเว็บ', 503)
    check(
      only(data, 'password remember') &&
        validText(data.password, 1024) &&
        (data.remember === undefined || typeof data.remember === 'boolean'),
    )
    const value = token()
    const [actual, expected, sid] = await Promise.all([
      this.sign('login:' + data.password),
      this.expected,
      this.id(value),
    ])
    // No await between testing and advancing either counter.
    const t = now(),
      limits = [
        [client, 60, 6],
        ['*', 600, 30],
      ]
    const attempts = limits.map(([key, seconds, n]) => {
      const [row] = this.sql.exec('SELECT since,n FROM attempts WHERE client=? AND since>?', key, t - seconds)
      if (row?.n >= n)
        throw new Problem(429, 'กรอกรหัสไม่ถูกต้องหลายครั้ง โปรดรอสักครู่', {
          'Retry-After': String(Math.ceil(row.since + seconds - t)),
        })
      return [key, row?.since ?? t, (row?.n ?? 0) + 1]
    })
    if (!crypto.subtle.timingSafeEqual(actual, expected)) {
      for (const args of attempts) this.sql.exec('INSERT OR REPLACE INTO attempts VALUES (?,?,?)', ...args)
      throw new Problem(401, 'รหัสผ่านไม่ถูกต้อง')
    }
    this.sql.exec('DELETE FROM attempts WHERE client=? OR since<?', client, t - 600)
    this.revoke(old)
    this.sql.exec('DELETE FROM sessions WHERE expires<=?', t)
    this.sql.exec(
      'DELETE FROM sessions WHERE rowid IN (SELECT rowid FROM sessions ORDER BY rowid DESC LIMIT -1 OFFSET 31)',
    )
    this.sql.exec(
      'INSERT INTO sessions(sid,expires) VALUES (?,?)',
      sid,
      t + (data.remember ? rememberTTL : ttl),
    )
    return Response.json(
      { ok: true },
      { headers: { 'Set-Cookie': cookie(value, data.remember ? rememberTTL : undefined) } },
    )
  }
  async seal(profile) {
    const iv = random(12)
    const encrypted = await crypto.subtle.encrypt(
      { name: 'AES-GCM', iv },
      await this.aes,
      encode(JSON.stringify(profile)),
    )
    const bytes = new Uint8Array(12 + encrypted.byteLength)
    bytes.set(iv)
    bytes.set(new Uint8Array(encrypted), 12)
    return bytes.buffer
  }
  async open(blob) {
    const bytes = new Uint8Array(blob)
    return JSON.parse(
      decode(
        await crypto.subtle.decrypt(
          { name: 'AES-GCM', iv: bytes.slice(0, 12) },
          await this.aes,
          bytes.slice(12),
        ),
      ),
    )
  }
}
