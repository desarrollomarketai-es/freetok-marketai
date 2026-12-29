#!/usr/bin/env node
// Cuánto llevaría gastado el agente hoy, por proveedor, y qué quedó disponible.
import { DatabaseSync } from 'node:sqlite'
import { existsSync } from 'node:fs'

const dataDir = process.env.NEXORA_DATA || process.env.FREETOK_DATA || new URL('../data/', import.meta.url).pathname
const normalizedDataDir = dataDir.endsWith('/') ? dataDir.slice(0, -1) : dataDir
const nexoraDb = `${normalizedDataDir}/nexora.db`
const legacyDb = `${normalizedDataDir}/freetok.db`
const db = new DatabaseSync(process.env.NEXORA_DB_FILE || (existsSync(nexoraDb) ? nexoraDb : legacyDb), { readOnly: true })
const DIA_MS = 86_400_000
const desde = Date.now() - DIA_MS

const gasto = db.prepare(`
  SELECT provider_id,
         COUNT(*) pedidos,
         SUM(CASE WHEN status = 'ok' THEN 1 ELSE 0 END) ok,
         SUM(prompt_tokens) prompt_tokens,
         SUM(completion_tokens) completion_tokens,
         MAX(created_at) ultimo
  FROM request_log
  WHERE created_at >= ? AND provider_id IS NOT NULL AND provider_id NOT LIKE 'mock%'
  GROUP BY provider_id ORDER BY pedidos DESC
`).all(desde)

const fila = (o) => `  ${String(o.provider_id ?? '-').padEnd(14)} ${String(o.pedidos).padStart(5)} pedidos  ${String(o.ok).padStart(5)} ok   ${String(o.prompt_tokens ?? 0).padStart(8)} tok entrada  ${String(o.completion_tokens ?? 0).padStart(6)} tok salida`

if (!gasto.length) console.log('  todavía no hay pedidos en las últimas 24 h')
for (const g of gasto) {
  console.log(fila(g))
  const hace = Math.round((Date.now() - g.ultimo) / 1000)
  console.log(`  ${''.padEnd(14)} último pedido hace ${hace < 60 ? `${hace}s` : `${Math.round(hace / 60)}min`}`)
}

const estado = db.prepare(`
  SELECT p.id, IFNULL(q.requests_remaining, -1) restantes, q.resets_at, q.source,
         CASE WHEN q.requests_remaining = 0 THEN 'agotado' ELSE 'con saldo' END saldo
  FROM providers p
  LEFT JOIN quota_state q ON q.provider_id = p.id
  WHERE q.provider_id IS NOT NULL AND p.id NOT LIKE 'mock%'
  ORDER BY q.requests_remaining ASC
`).all()

console.log('\nCrédito informado por los proveedores:')
for (const e of estado) {
  console.log(`  ${e.id.padEnd(14)} ${e.restantes < 0 ? 'sin dato' : `${e.restantes} pedidos`}   (${e.source})`)
}

const total = gasto.reduce((a, g) => a + g.pedidos, 0)
const ok = gasto.reduce((a, g) => a + g.ok, 0)
console.log(`\nTotal 24 h: ${total} pedidos, ${ok} contestados.`)
console.log('Una tarea de coding real de dsh son ~400 pedidos: con esto calculá cuántas te quedan.')
