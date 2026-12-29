import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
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
