import assert from 'node:assert/strict'
import test from 'node:test'
import { invite } from '../static/wut/receiver.js'
import { attach, relayScreen } from '../worker/screen.js'

const id = 'a'.repeat(64),
  key = 'b'.repeat(64)
const ticket = (change) =>
  'PULSEIQ1.' +
  Buffer.from(
    JSON.stringify({ protocol: 'pulse-iq-1', id, token: key, expires: Date.now() + 119000, ...change }),
  ).toString('base64url')

test('Pulse screen QR is short lived, protocol specific and cannot select another relay', async () => {
  assert.deepEqual(await invite(ticket({ relay: 'https://unknown.invalid' })), {
    id,
    token: key,
    pulse: true,
  })
  for (const bad of [
    { id: 'xyz' },
    { protocol: 'wut-peer-v2' },
    { token: null },
    { expires: Date.now() - 1000 },
    { expires: Date.now() + 360000 },
  ])
    await assert.rejects(invite(ticket(bad)))
})

function room() {
  const sockets = []
  const ctx = {
    acceptWebSocket(ws, tags) {
      sockets.push({ ws, tags })
    },
    getWebSockets(tag) {
      return sockets.filter((r) => r.tags.includes(tag)).map((r) => r.ws)
    },
  }
  const revoked = new Set()
  const sessions = { allows: (sid) => !revoked.has(sid) }
  const open = (sid, channel) => {
    let state
    const ws = {
      readyState: 1,
      messages: [],
      serializeAttachment(v) {
        state = structuredClone(v)
      },
      deserializeAttachment() {
        return structuredClone(state)
      },
      send(data) {
        this.messages.push(data)
      },
    }
    attach(
      ctx,
      ws,
      sid,
      new Request('https://pulse.test/api/live', { headers: channel ? { 'X-Pulse-Channel': channel } : {} }),
    )
    ws.write = (bytes) => relayScreen(ctx, sessions, ws, ws.deserializeAttachment(), bytes)
    return ws
  }
  const request = new Uint8Array(129)
  new DataView(request.buffer).setUint32(0, 43)
  request.set(new TextEncoder().encode('P' + id), 4)
  request.set(crypto.getRandomValues(new Uint8Array(60)), 69)
  return { revoked, open, request }
}

test('only the matching channel can answer an attached viewer, including after hibernation', () => {
  const { open, request, revoked } = room()
  const phone = open('android', id),
    viewer = open('ipad'),
    other = open('other', key)
  assert.throws(() => open('again', id))
  viewer.write(request.buffer)
  assert.equal(other.messages.length, 0)
  const data = phone.messages[0]
  assert.deepEqual(data.slice(43, 47), request.slice(0, 4))
  assert.deepEqual(data.slice(47), request.slice(69))
  other.write(data.buffer)
  assert.equal(viewer.messages.length, 0)
  phone.write(data.buffer)
  assert.equal(viewer.messages.length, 1)
  assert.deepEqual(new Uint8Array(viewer.messages[0]), data.slice(43))
  revoked.add('ipad')
  phone.write(data.buffer)
  assert.equal(viewer.messages.length, 1)
  revoked.add('android')
  assert.throws(() => viewer.write(request.buffer))
})

test('reject malformed channels, missing hosts and invalid packet sizes', () => {
  const { open, request } = room()
  assert.throws(() => open('android', 'not-a-channel'))
  const viewer = open('v')
  assert.throws(() => viewer.write(request.buffer))
  const phone = open('phone', id)
  assert.throws(() => phone.write('{"route":"state"}'))
  assert.throws(() => phone.write(new ArrayBuffer(74)))
  assert.throws(() => viewer.write(new ArrayBuffer(128)))
})
