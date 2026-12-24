// A relay just big enough for the old app (0.2), for scripts/test-image.sh. Keeps events in memory.
import { createRequire } from 'node:module'
const { WebSocketServer } = createRequire(import.meta.url)('/ws')

const events = new Map()
const matches = (f, e) =>
  (!f.ids || f.ids.includes(e.id)) &&
  (!f.kinds || f.kinds.includes(e.kind)) &&
  (!f.authors || f.authors.includes(e.pubkey)) &&
  (!f['#d'] || e.tags.some(([k, v]) => k === 'd' && f['#d'].includes(v))) &&
  (!f.since || e.created_at >= f.since) &&
  (!f.until || e.created_at <= f.until)

new WebSocketServer({ port: 8080 }).on('connection', (ws) => {
  ws.on('message', (raw) => {
    const [kind, a, ...filters] = JSON.parse(String(raw))
    if (kind === 'EVENT') {
      events.set(a.id, a)
      ws.send(JSON.stringify(['OK', a.id, true, '']))
    } else if (kind === 'REQ') {
      for (const e of events.values()) {
        if (filters.some((f) => matches(f, e))) ws.send(JSON.stringify(['EVENT', a, e]))
      }
      ws.send(JSON.stringify(['EOSE', a]))
    }
  })
})
