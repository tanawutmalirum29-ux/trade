import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn, execFileSync } from 'node:child_process'
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { createInterface } from 'node:readline'
import { chromium } from 'playwright-core'
import { cloud, password, marketMock } from './cloud-helper.js'

test('Pulse IQ Share JVM host → Worker → QR scanner and iPad screen', async (t) => {
  const live = !!process.env.PULSE_TEST_PASSWORD_FILE
  const prod = 'https://pulsetrade.tanawutmalirum29.workers.dev'
  const server = live ? null : await cloud(marketMock)
  const url = server?.url ?? prod
  const secret = live ? readFileSync(process.env.PULSE_TEST_PASSWORD_FILE, 'utf8').trim() : password
  const src = 'android/src/io/pulsetrade/share/',
    dir = 'android/build/harness'
  mkdirSync(dir, { recursive: true })
  const cp = 'android/build/deps/*:android/build/json.jar:' + dir
  writeFileSync(dir + '/Link.java', readFileSync(src + 'Link.java', 'utf8').replace(prod, url))
  execFileSync('javac', [
    '-encoding',
    'UTF-8',
    '-classpath',
    cp,
    '-d',
    dir,
    src + 'PhoneWire.java',
    dir + '/Link.java',
    'android/test/PhoneHarness.java',
  ])
  const jvm = spawn(
    'java',
    ['-Djava.awt.headless=true', '-classpath', cp, 'io.pulsetrade.share.PhoneHarness'],
    { stdio: ['pipe', 'pipe', 'inherit'] },
  )
  t.after(async () => {
    if (jvm.exitCode === null) {
      const done = new Promise((resolve) => jvm.once('close', resolve))
      jvm.stdin.end('\n')
      setTimeout(() => jvm.kill(), 3500).unref()
      await done
    }
    if (server) await server.mf.dispose()
  })
  const lines = createInterface({ input: jvm.stdout })[Symbol.asyncIterator]()
  jvm.stdin.write(secret + '\n')
  const browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_PATH || '/usr/bin/chromium',
    args: ['--no-sandbox'],
  })
  t.after(() => browser.close())
  const p = await browser.newPage({ viewport: { width: 1024, height: 768 }, isMobile: true, hasTouch: true })
  const errors = []
  let screenRequests = 0
  p.on('websocket', (ws) =>
    ws.on('framesent', ({ payload }) => {
      if (Buffer.isBuffer(payload) && payload[4] === 80) screenRequests++
    }),
  )
  p.on('pageerror', (e) => errors.push(e.message))
  p.setDefaultTimeout(15000)
  await p.goto(url + '/studio')
  await p.fill('#password', secret)
  await p.click('#enter')
  await p.waitForFunction(() => !!document.getElementById('wutBtn')?.onclick)
  await p.click('#wutBtn')
  const qr = await Promise.race([
    lines.next(),
    new Promise((_, reject) => setTimeout(() => reject(Error('Phone login timeout')), 12000).unref()),
  ])
  assert.ok(qr.value?.length > 200)
  await p.setInputFiles('#image', {
    name: 'phone.png',
    mimeType: 'image/png',
    buffer: Buffer.from(qr.value, 'base64'),
  })
  try {
    await p.click('#watchIQ')
    assert.equal((await lines.next()).value, 'paired')
    await p.waitForSelector('#screen:visible')
    assert.equal(await p.locator('#screen').evaluate((e) => e.naturalWidth), 360)
    if (process.env.PHONE_SCREENSHOT) await p.screenshot({ path: process.env.PHONE_SCREENSHOT })
    await p.click('#chartTab')
    const before = screenRequests
    assert.ok(before >= 5)
    await p.waitForTimeout(1600)
    assert.equal(screenRequests, before, 'no new images needed when looking at the price chart')
    await p.click('#phoneTab')
    await p.waitForTimeout(350)
    assert.ok(screenRequests > before, 'switching back resumes the paired screen')
    await p.click('[data-page="lab"]')
    const duringLab = screenRequests
    await p.waitForTimeout(1600)
    assert.equal(screenRequests, duringLab, 'opening results pauses requests too')
    await p.click('[data-page="desk"]')
    await p.waitForSelector('#screen:visible')
    await p.waitForSelector('#screen', { state: 'hidden' })
    assert.match(await p.locator('#wutStatus').innerText(), /ด้านหน้า/)
    assert.deepEqual(errors, [])
    await p.click('#logout')
    await p.waitForSelector('#password')
  } catch (e) {
    console.error(
      await p
        .locator('#error')
        .textContent({ timeout: 100 })
        .catch(() => ''),
      await p.locator('#wutStatus').innerText(),
    )
    throw e
  }
})
