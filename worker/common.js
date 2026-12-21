export const now = () => Date.now() / 1000
export const encode = (s) => new TextEncoder().encode(s)
export const decode = (a) => new TextDecoder().decode(a)
export const random = (size = 32) => crypto.getRandomValues(new Uint8Array(size))
export const token = () =>
  btoa(String.fromCharCode(...random()))
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .replace(/=+$/, '')
export const pick = (record, keys) => Object.fromEntries(keys.split(' ').map((k) => [k, record[k]]))
export const object = (v) => !!v && typeof v === 'object' && !Array.isArray(v)
export const only = (v, keys) => object(v) && Object.keys(v).every((k) => keys.split(' ').includes(k))
export const validText = (s, max) => typeof s === 'string' && s.length > 0 && s.length <= max
export class Problem extends Error {
  constructor(status, detail, headers = {}) {
    super(detail)
    this.status = status
    this.headers = headers
  }
}
export function check(ok, message = 'กรุณาตรวจสอบข้อมูลอีกครั้ง', status = 400) {
  if (!ok) throw new Problem(status, message)
}
export function failure(e) {
  if (!(e instanceof Problem)) {
    console.error('Pulse request failed', e?.name)
    e = new Problem(500, 'ระบบขัดข้องชั่วคราว')
  }
  return Response.json({ detail: e.message }, { status: e.status, headers: e.headers })
}
export async function limited(request, max) {
  check(Number(request.headers.get('Content-Length') || 0) <= max, 'ข้อมูลใหญ่เกินไป', 413)
  const chunks = []
  let len = 0
  if (request.body)
    for await (const bytes of request.body) {
      len += bytes.length
      check(len <= max, 'ข้อมูลใหญ่เกินไป', 413)
      chunks.push(bytes)
    }
  const data = new Uint8Array(len)
  let offset = 0
  for (const chunk of chunks) {
    data.set(chunk, offset)
    offset += chunk.length
  }
  return data
}
export async function json(request, max = 8192) {
  const bytes = await limited(request, max)
  try {
    return JSON.parse(decode(bytes))
  } catch {
    throw new Problem(400, 'ตรวจรูปแบบข้อมูลอีกครั้ง')
  }
}
