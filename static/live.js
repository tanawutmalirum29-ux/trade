// One on-demand connection per visible tab. Never replay actions on reconnect.
let socket,
  opening,
  nextTry = 0,
  seq = 0
const pending = new Map()

function disconnect(ws = socket) {
  if (!ws || ws !== socket) return
  socket = null
  opening = null
  ws.close()
  for (const call of pending.values()) call.reject(Error('การเชื่อมต่อขาดช่วง'))
  pending.clear()
}
if (typeof window !== 'undefined') {
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) disconnect()
  })
  window.addEventListener('pagehide', () => disconnect())
}
async function connect() {
  if (socket?.readyState === 1) return socket
  if (opening) return opening
  if (document.hidden || Date.now() < nextTry || !window.WebSocket) return null
  const url = new URL('/api/live', location.href)
  url.protocol = location.protocol === 'https:' ? 'wss:' : 'ws:'
  const ws = (socket = new WebSocket(url))
  ws.binaryType = 'arraybuffer'
  opening = new Promise((resolve) => {
    const timer = setTimeout(() => {
      if (ws === socket) {
        nextTry = Date.now() + 15000
        disconnect(ws)
      }
      resolve(null)
    }, 4000)
    ws.onopen = () => {
      clearTimeout(timer)
      resolve(ws)
    }
    ws.onclose = (e) => {
      clearTimeout(timer)
      resolve(null)
      if (socket !== ws) return
      if (e.code === 4001) location.replace('/login?expired=1')
      nextTry = Date.now() + 15000
      disconnect(ws)
    }
    ws.onmessage = ({ data }) => {
      if (ws !== socket) return
      if (data instanceof ArrayBuffer) {
        const id = new DataView(data).getUint32(0)
        pending
          .get(id)
          ?.resolve(new Response(data.slice(4), { headers: { 'X-Wut-Length': String(data.byteLength - 4) } }))
        return
      }
      const reply = JSON.parse(data),
        call = pending.get(reply.id)
      if (!call) return
      if (reply.status) call.reject(Error('โหลดข้อมูลไม่ได้'))
      else {
        reply.data.processing = reply.processing
        call.resolve(reply.data)
      }
    }
  })
  return opening
}
function exchange(ws, make, signal) {
  const id = ++seq
  return new Promise((resolve, reject) => {
    const abort = () => {
      finish(reject, Error('หมดเวลารอข้อมูล'))
      if (ws === socket && !document.hidden && signal.reason?.name === 'TimeoutError') disconnect(ws)
    }
    function finish(fn, value) {
      pending.delete(id)
      signal.removeEventListener('abort', abort)
      fn(value)
    }
    if (signal.aborted || ws !== socket || document.hidden) return abort()
    signal.addEventListener('abort', abort, { once: true })
    pending.set(id, { resolve: (v) => finish(resolve, v), reject: (e) => finish(reject, e) })
    try {
      ws.send(make(id))
    } catch (e) {
      finish(reject, e)
    }
  })
}
export async function live(route, http) {
  const ws = await connect()
  if (document.hidden) throw Error('พักจอ')
  const data = await (ws
    ? exchange(ws, (id) => JSON.stringify({ id, route }), AbortSignal.timeout(9000))
    : http(route))
  if (data.spot?.length)
    import('./spot.js')
      .then(({ collect }) =>
        collect(data.spot, (batch) =>
          ws
            ? exchange(ws, (id) => JSON.stringify({ id, route: 'spot', batch }), AbortSignal.timeout(5000))
            : http('spot', batch),
        ),
      )
      .catch(() => {})
  return data
}
export function liveFrame(route, packet, signal) {
  if (socket?.readyState !== 1) return null
  return exchange(
    socket,
    (id) => {
      const bytes = new Uint8Array(68 + packet.length)
      new DataView(bytes.buffer).setUint32(0, id)
      bytes.set(new TextEncoder().encode(route), 4)
      bytes.set(packet, 68)
      return bytes
    },
    signal,
  )
}

// Dedicated Android host. A fixed marker keeps Pulse frames separate from
// legacy hex routes. A failed connection must never fall back to another relay.
export async function phonePacket(channel, packet, signal) {
  const ws = await connect()
  if (!ws) throw Error('กรุณาเปิด WebSocket แล้วลองอีกครั้ง')
  return exchange(
    ws,
    (id) => {
      const bytes = new Uint8Array(69 + packet.length)
      new DataView(bytes.buffer).setUint32(0, id)
      bytes.set(new TextEncoder().encode('P' + channel), 4)
      bytes.set(packet, 69)
      return bytes
    },
    signal,
  )
}
