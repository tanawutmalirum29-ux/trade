// Upload completed observations only. Match one observation per configuration,
// strategy and candle across devices, preferring an uninterrupted result.
const id = (r) => JSON.stringify([r.key, r.strategy, r.at])
export function archive(study, request, status, redraw) {
  const saved = new Map()
  let loaded = false,
    syncing = false
  async function sync() {
    if (syncing || document.hidden) return
    syncing = true
    try {
      if (!loaded) {
        const { records } = await request('studio/study')
        const merged = new Map(study.records.map((r) => [id(r), r]))
        for (const r of records) {
          const key = id(r),
            local = merged.get(key)
          saved.set(key, !!r.interrupted)
          if (!local || (local.done && (!r.interrupted || local.interrupted))) merged.set(key, r)
        }
        loaded = true
        study.records = [...merged.values()].sort((a, b) => a.at - b.at).slice(-1800)
        study.save(study.records)
        redraw()
      }
      while (!document.hidden) {
        const batch = study.records
          .filter((r) => r.done && (!saved.has(id(r)) || (saved.get(id(r)) && !r.interrupted)))
          .slice(0, 40)
        if (!batch.length) break
        await request('studio/study', batch)
        for (const r of batch) saved.set(id(r), !!r.interrupted)
      }
      if (saved.size > 2000) {
        const keys = new Set(study.records.map(id))
        for (const k of saved.keys()) if (!keys.has(k)) saved.delete(k)
      }
      status('ซิงก์รอบที่สิ้นสุดแล้วกับ Cloudflare · แสดง 1,800 รายการล่าสุด ไม่เก็บภาพหรือรหัส API')
    } catch {
      status('ซิงก์กับเซิร์ฟเวอร์ไม่ได้ · ส่งออก JSON ก่อนปิดหน้า')
    } finally {
      syncing = false
    }
  }
  return sync
}
