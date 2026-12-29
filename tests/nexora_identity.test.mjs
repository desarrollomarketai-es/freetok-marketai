import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'

function resolveDatabase(dataDir, extraEnv = {}) {
  const script = "import { config } from './server/src/config.js'; process.stdout.write(config.dbFile)"
  const result = spawnSync(process.execPath, ['--input-type=module', '-e', script], {
    cwd: process.cwd(),
    encoding: 'utf8',
    env: { ...process.env, NEXORA_DATA: dataDir, ...extraEnv },
  })
  assert.equal(result.status, 0, result.stderr)
  return result.stdout
}

test('NEXORA keeps using the legacy SQLite file when it is the only existing database', () => {
  const dir = mkdtempSync(join(tmpdir(), 'nexora-legacy-'))
  try {
    writeFileSync(join(dir, 'freetok.db'), '')
    assert.equal(resolveDatabase(dir), join(dir, 'freetok.db'))
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('NEXORA prefers nexora.db when both database files exist', () => {
  const dir = mkdtempSync(join(tmpdir(), 'nexora-current-'))
  try {
    writeFileSync(join(dir, 'freetok.db'), '')
    writeFileSync(join(dir, 'nexora.db'), '')
    assert.equal(resolveDatabase(dir), join(dir, 'nexora.db'))
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('NEXORA_DB_FILE explicitly overrides automatic database selection', () => {
  const dir = mkdtempSync(join(tmpdir(), 'nexora-override-'))
  try {
    const custom = join(dir, 'custom.sqlite')
    assert.equal(resolveDatabase(dir, { NEXORA_DB_FILE: custom }), custom)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('NEXORA_DATA takes precedence over the legacy FREETOK_DATA directory', () => {
  const currentDir = mkdtempSync(join(tmpdir(), 'nexora-priority-'))
  const legacyDir = mkdtempSync(join(tmpdir(), 'freetok-legacy-'))
  try {
    writeFileSync(join(currentDir, 'nexora.db'), '')
    writeFileSync(join(legacyDir, 'freetok.db'), '')
    assert.equal(resolveDatabase(currentDir, { FREETOK_DATA: legacyDir }), join(currentDir, 'nexora.db'))
  } finally {
    rmSync(currentDir, { recursive: true, force: true })
    rmSync(legacyDir, { recursive: true, force: true })
  }
})

test('workspace package identities and API session cookie use NEXORA names', async () => {
  const fs = await import('node:fs')
  const root = JSON.parse(fs.readFileSync('package.json', 'utf8'))
  const server = JSON.parse(fs.readFileSync('server/package.json', 'utf8'))
  const web = JSON.parse(fs.readFileSync('web/package.json', 'utf8'))
  const auth = fs.readFileSync('server/src/lib/auth.js', 'utf8')
  assert.equal(root.name, 'nexora')
  assert.equal(server.name, '@nexora/server')
  assert.equal(web.name, '@nexora/web')
  assert.match(auth, /SESSION_COOKIE = 'nexora_session'/)
  assert.match(auth, /ftk_session/)
})
