import { check, decode, encode, token } from './common.js'

// The relay sees a random channel, a per-socket return address and sealed bytes.
// QR secrets and images never enter SQLite. Attachments survive hibernation.
export function attach(ctx, socket, sid, request) {
  const channel = request.headers.get('X-Pulse-Channel')
  if (channel !== null) {
    check(/^[0-9a-f]{64}$/.test(channel))
    check(!ctx.getWebSockets('phone:' + channel).some((ws) => ws.readyState === 1), 'ช่องนี้ใช้งานอยู่', 409)
    ctx.acceptWebSocket(socket, [sid, 'phone:' + channel])
    socket.serializeAttachment({ sid, channel })
  } else {
    const viewer = token()
    ctx.acceptWebSocket(socket, [sid, 'view:' + viewer])
    socket.serializeAttachment({ sid, viewer })
  }
}

export function relayScreen(ctx, sessions, socket, attachment, message) {
  if (attachment.channel) {
    // Phone echoes the 43-byte address and 4-byte request id, then the answer.
    check(
      message instanceof ArrayBuffer && message.byteLength >= 47 + 28 && message.byteLength <= 47 + 1600000,
    )
    const address = decode(message.slice(0, 43))
    check(/^[a-zA-Z0-9_-]{43}$/.test(address))
    const [viewer] = ctx.getWebSockets('view:' + address)
    if (!viewer || viewer.readyState !== 1) return
    const to = viewer.deserializeAttachment()
    if (to.screen !== attachment.channel || !sessions.allows(to.sid)) return
    viewer.send(message.slice(43))
    return
  }
  check(message.byteLength >= 69 + 60 && message.byteLength <= 69 + 131072)
  const channel = decode(message.slice(5, 69))
  check(/^[0-9a-f]{64}$/.test(channel))
  const phone = ctx.getWebSockets('phone:' + channel).find((ws) => ws.readyState === 1)
  check(phone && sessions.allows(phone.deserializeAttachment().sid), 'เปิด Pulse IQ Share บน Android', 410)
  if (attachment.screen !== channel) socket.serializeAttachment({ ...attachment, screen: channel })
  const packet = new Uint8Array(47 + message.byteLength - 69)
  packet.set(encode(attachment.viewer))
  packet.set(new Uint8Array(message, 0, 4), 43)
  packet.set(new Uint8Array(message, 69), 47)
  phone.send(packet)
}
