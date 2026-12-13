import { readFileSync } from 'node:fs'
import { parseKeyBackup, applyImport } from '../server/src/lib/keyImport.js'
import { db } from '../server/src/lib/db.js'

const raw = readFileSync('/home/cristian/Descargas/freellmapi-keys.json', 'utf8')
const parsed = parseKeyBackup(raw)
if (parsed.error) {
  console.log('ERROR:', parsed.error)
  process.exit(1)
}

console.log('reconocidas:', parsed.matched.length, '| sin reconocer:', parsed.unmatched.length)
for (const m of parsed.matched) console.log('  OK    ', m.provider_id.padEnd(13), m.provider_name.padEnd(22), m.preview, '  hint=' + m.hint)
for (const u of parsed.unmatched) console.log('  SINEMP', u.hint.padEnd(20), u.preview)

if (process.argv[2] === '--apply') {
  const user = db.prepare('SELECT id FROM users ORDER BY id LIMIT 1').get()
  const { written } = applyImport(user.id, parsed.matched)
  console.log('\nescritas en la bóveda:', written)
  console.log('\nestado final de la bóveda:')
  for (const r of db.prepare('SELECT provider_id, label FROM provider_keys ORDER BY provider_id').all()) console.log('  ', r.provider_id.padEnd(13), r.label ?? '(sin etiqueta)')
}
