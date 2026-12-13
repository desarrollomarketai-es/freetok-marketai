import { randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
export const ROOT = join(here, '..', '..')
export const DATA_DIR = process.env.FREETOK_DATA || join(ROOT, 'data')

mkdirSync(DATA_DIR, { recursive: true })

// The vault key encrypts provider API keys at rest. Keeping it in a sidecar
// file means a fresh clone boots without env setup; override with FREETOK_MASTER_KEY
// (hex, 64 chars) once this stops being a local-only tool.
function loadMasterKey() {
  const fromEnv = process.env.FREETOK_MASTER_KEY
  if (fromEnv) {
    const buf = Buffer.from(fromEnv, 'hex')
    if (buf.length !== 32) throw new Error('FREETOK_MASTER_KEY must be 32 bytes of hex')
    return buf
  }
  const keyFile = join(DATA_DIR, '.vault.key')
  if (existsSync(keyFile)) return Buffer.from(readFileSync(keyFile, 'utf8').trim(), 'hex')
  const buf = randomBytes(32)
  writeFileSync(keyFile, buf.toString('hex'), { mode: 0o600 })
  return buf
}

export const config = {
  port: Number(process.env.PORT || 8787),
  webOrigin: process.env.WEB_ORIGIN || 'http://localhost:5173',
  masterKey: loadMasterKey(),
  dbFile: join(DATA_DIR, 'freetok.db'),
  sessionDays: 30,
}
