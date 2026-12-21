// End-to-end with actual QR decoder, crypto, Worker HTTP and hibernating WS.
// Only the Android host/relay, market and RunPod endpoints are test doubles.
import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash, createHmac, createCipheriv, createDecipheriv, randomBytes } from 'node:crypto'
import { chromium } from 'playwright-core'
import { cloud, password, marketMock } from './cloud-helper.js'

const hex = () => randomBytes(32).toString('hex')
const digest = (v) => createHash('sha256').update(v).digest()
const code = (name, body) => name + '.' + Buffer.from(JSON.stringify(body)).toString('base64url')
function android() {
  const ticket = {
    protocol: 'wut-peer-v2',
    scope: 'tabs',
    id: hex(),
    token: hex(),
    seededGrant: true,
    relay: true,
    expires: Date.now() + 120000,
  }
  const lease = hex(),
    app = hex(),
    stream = hex(),
    events = []
  let token = ticket.token
  return {
    qr: code('WUT2', ticket),
    events,
    async respond(req, jpeg) {
      assert.equal(req.url, 'https://wut-scan-qr.thanawutmalirum29.workers.dev/route/' + ticket.id)
      assert.equal(req.headers.get('cookie'), null)
      assert.equal(req.headers.get('authorization'), null)
      const packet = Buffer.from(await req.arrayBuffer())
      assert.deepEqual(packet.subarray(0, 32), digest(token))
      const auth = Buffer.from(token, 'hex')
      const key = (dir) => createHmac('sha256', auth).update(['WUT2', ticket.id, dir].join('|')).digest()
      const cipher = createDecipheriv('aes-256-gcm', key('request'), packet.subarray(32, 44))
      cipher.setAuthTag(packet.subarray(-16))
      const { body } = JSON.parse(Buffer.concat([cipher.update(packet.subarray(44, -16)), cipher.final()]))
      const event = body.action || body.op
      events.push(event)
      let value
      if (event === 'pair') {
        token = digest(['wut-peer-v2', 'grant', ticket.id, ticket.token, body.seed].join('|')).toString('hex')
        value = { id: ticket.id, platform: 'Android', grant: token }
      } else if (event === 'info')
        value = { id: ticket.id, platform: 'Android', status: 'Online', appShare: 'view' }
      else if (event === 'list')
        value = {
          lease,
          mode: 'view',
          apps: [
            { id: app, name: 'IQ Option' },
            { id: hex(), name: 'Other' },
          ],
        }
      else if (event === 'open') {
        assert.equal(body.app, app)
        assert.equal(body.lease, lease)
        value = { stream }
      } else if (event === 'frame') {
        assert.equal(body.stream, stream)
        assert.equal(body.keyboard, false)
        value = { state: 'ready', frame: hex(), jpeg }
      } else {
        assert.equal(event, 'leave')
        value = { done: true }
      }
      const iv = randomBytes(12),
        seal = createCipheriv('aes-256-gcm', key('response'), iv)
      seal.setAAD(digest(packet))
      const reply = Buffer.concat([
        iv,
        seal.update(JSON.stringify({ ok: true, value })),
        seal.final(),
        seal.getAuthTag(),
      ])
      return new Response(reply, { headers: { 'X-Wut-Length': String(reply.length) } })
    },
  }
}

test('iPad scans Android WUT2, displays encrypted frames and pauses on hide', async (t) => {
  const phone = android(),
    errors = []
  let jpeg,
    binary = 0,
    quotes = 0
  const { mf, url } = await cloud(async (req) => {
    if (req.url.includes('wut-scan-qr')) return phone.respond(req, jpeg)
    if (req.url.includes('fininfo')) quotes++
    return marketMock(req)
  })
  t.after(() => mf.dispose())
  const browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_PATH || '/usr/bin/chromium',
    args: ['--no-sandbox'],
  })
  t.after(() => browser.close())
  const p = await browser.newPage({ viewport: { width: 1024, height: 768 }, isMobile: true, hasTouch: true })
  p.on('pageerror', (e) => errors.push(e.message))
  p.on('websocket', (ws) =>
    ws.on('framereceived', ({ payload }) => {
      if (Buffer.isBuffer(payload)) binary++
    }),
  )
  p.setDefaultTimeout(7000)
  await p.goto(url + '/studio')
  await p.fill('#password', password)
  await p.click('#enter')
  await p.waitForSelector('#wutBtn')
  jpeg = await p.evaluate(() => {
    const c = document.createElement('canvas')
    c.width = 360
    c.height = 640
    const g = c.getContext('2d')
    g.fillStyle = '#0a101b'
    g.fillRect(0, 0, 360, 640)
    g.font = 'bold 20px sans-serif'
    g.fillStyle = 'white'
    g.fillText('IQ Option     DEMO', 25, 50)
    g.font = '16px sans-serif'
    g.fillText('BTC / USD    10s', 25, 110)
    for (let i = 0; i < 19; i++) {
      g.fillStyle = i % 3 ? '#29ccb0' : '#fd6271'
      g.fillRect(25 + i * 16, 350 - i * 8 + Math.sin(i * 2) * 17, 10, 30)
    }
    return c.toDataURL('image/jpeg').split(',')[1]
  })
  async function scan(ticket) {
    const png = await p.evaluate(async (text) => {
      const { drawQR } = await import('/wut/qr-encode.js')
      const c = document.createElement('canvas')
      drawQR(c, text)
      return c.toDataURL().split(',')[1]
    }, ticket)
    await p.setInputFiles('#image', {
      name: 'qr.png',
      mimeType: 'image/png',
      buffer: Buffer.from(png, 'base64'),
    })
  }
  try {
    await p.click('#modelBtn')
    await p.click('#pairAI')
    await scan(code('PULSEPOD1', { url: 'https://example-8000.proxy.runpod.net/v1', model: 'model-a' }))
    await p.waitForSelector('#cfg')
    assert.equal(await p.inputValue('#cfg input[name=model]'), 'model-a')
    await p.click('#dismiss')
    await p.click('#wutBtn')
    await scan(phone.qr)
    await p.click('#listApps')
    await p.click('#apps button')
    await p.waitForSelector('#screen:visible')
    assert.equal(await p.locator('#screen').evaluate((el) => el.naturalWidth), 360)
    assert.deepEqual(phone.events.slice(0, 5), ['pair', 'info', 'list', 'open', 'frame'])
    assert.ok(binary > 0)
    await p.waitForTimeout(300)
    if (process.env.SCREENSHOT) await p.screenshot({ path: process.env.SCREENSHOT })
    await p.click('#vision')
    await p.waitForSelector('#crop')
    await p.evaluate(() => {
      Object.defineProperty(document, 'hidden', { value: true })
      document.dispatchEvent(new Event('visibilitychange'))
    })
    await p.waitForSelector('#screen', { state: 'hidden' })
    await p.waitForTimeout(300)
    const n = quotes
    await p.waitForTimeout(1800)
    assert.equal(n, quotes)
    assert.equal(phone.events.at(-1), 'leave')
    assert.deepEqual(errors, [])
  } catch (e) {
    console.error(
      'Screen state',
      phone.events,
      errors,
      await p
        .locator('#error')
        .textContent()
        .catch(() => ''),
      await p
        .locator('#message')
        .textContent({ timeout: 150 })
        .catch(() => ''),
    )
    throw e
  }
})
