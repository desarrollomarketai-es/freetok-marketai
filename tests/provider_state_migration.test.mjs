import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'

async function freePort() {
  const server = createServer()
  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  const { port } = server.address()
  await new Promise((resolve) => server.close(resolve))
  return port
}

async function waitForHealth(baseUrl) {
  for (let attempt = 0; attempt < 50; attempt++) {
    try {
      const response = await fetch(`${baseUrl}/api/health`)
      if (response.ok) return response.json()
    } catch { /* server is starting */ }
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
  throw new Error('NEXORA server did not start in time')
}

function startServer(port, dataDir) {
  return spawn(process.execPath, ['server/src/index.js'], {
    env: {
      ...process.env,
      PORT: String(port),
      NEXORA_DATA: dataDir,
      WEB_ORIGIN: `http://127.0.0.1:${port}`,
    },
    stdio: ['ignore', 'ignore', 'pipe'],
  })
}

async function stopServer(child) {
  if (child.exitCode !== null) return
  child.kill('SIGTERM')
  await once(child, 'exit')
}

function cookieFrom(response) {
  return (response.headers.get('set-cookie') || '').split(';')[0]
}

test('legacy provider and quota state migrate into per-user and shared scopes', async (t) => {
  const dataDir = mkdtempSync(join(tmpdir(), 'nexora-provider-state-migration-'))
  const port = await freePort()
  const baseUrl = `http://127.0.0.1:${port}`
  let child = startServer(port, dataDir)

  t.after(async () => {
    if (child && child.exitCode === null) await stopServer(child)
    rmSync(dataDir, { recursive: true, force: true })
  })

  const health = await waitForHealth(baseUrl)
  assert.equal(health.ok, true)

  const register = async (email) => {
    const response = await fetch(`${baseUrl}/api/auth/register`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email, password: 'password123' }),
    })
    assert.equal(response.status, 201)
    return cookieFrom(response)
  }
  const cookieA = await register('migration-a@nexora.test')
  const cookieB = await register('migration-b@nexora.test')

  const dbPath = join(dataDir, 'nexora.db')
  const db = new DatabaseSync(dbPath)
  const keyedProvider = db.prepare('SELECT id FROM providers WHERE needs_key = 1 LIMIT 1').get()?.id
  const keylessProvider = db.prepare('SELECT id FROM providers WHERE needs_key = 0 LIMIT 1').get()?.id
  assert.ok(keyedProvider, 'fixture requires a provider with user credentials')
  assert.ok(keylessProvider, 'fixture requires a shared keyless provider')
  const userA = db.prepare('SELECT id FROM users WHERE email = ?').get('migration-a@nexora.test').id
  const userB = db.prepare('SELECT id FROM users WHERE email = ?').get('migration-b@nexora.test').id
  const now = Date.now()

  for (const userId of [userA, userB]) {
    db.prepare(`
      INSERT INTO provider_keys (user_id, provider_id, secret_enc, secret_iv, secret_tag, label, created_at)
      VALUES (?, ?, 'legacy-ciphertext', 'legacy-iv', 'legacy-tag', 'migration fixture', ?)
    `).run(userId, keyedProvider, now)
  }
  db.close()

  await stopServer(child)
  child = null

  const legacyDb = new DatabaseSync(dbPath)
  legacyDb.exec('PRAGMA foreign_keys = OFF')
  legacyDb.exec(`
    DROP TABLE provider_state;
    CREATE TABLE provider_state (
      provider_id TEXT PRIMARY KEY,
      status TEXT NOT NULL DEFAULT 'active',
      parked_until INTEGER,
      reason TEXT,
      strikes INTEGER NOT NULL DEFAULT 0,
      parked_at INTEGER,
      updated_at INTEGER NOT NULL
    );
    INSERT INTO provider_state
      (provider_id, status, parked_until, reason, strikes, parked_at, updated_at)
    VALUES
      ('${keyedProvider}', 'parked', ${now + 3600000}, 'legacy keyed quota', 2, ${now}, ${now}),
      ('${keylessProvider}', 'backoff', ${now + 60000}, 'legacy shared backoff', 0, NULL, ${now});

    DROP TABLE quota_state;
    CREATE TABLE quota_state (
      provider_id TEXT PRIMARY KEY,
      requests_remaining INTEGER,
      requests_total INTEGER,
      tokens_remaining INTEGER,
      tokens_total INTEGER,
      resets_at INTEGER,
      source TEXT,
      detail TEXT,
      observed_at INTEGER NOT NULL
    );
    INSERT INTO quota_state
      (provider_id, requests_remaining, requests_total, tokens_remaining, tokens_total, resets_at, source, detail, observed_at)
    VALUES
      ('${keyedProvider}', 3, 100, 500, 10000, ${now + 3600000}, 'legacy', 'keyed legacy quota', ${now}),
      ('${keylessProvider}', 7, 50, 900, 5000, ${now + 60000}, 'legacy', 'shared legacy quota', ${now});
  `)
  legacyDb.close()

  child = startServer(port, dataDir)
  const migratedHealth = await waitForHealth(baseUrl)
  assert.equal(migratedHealth.ok, true)

  const migrated = new DatabaseSync(dbPath)
  const state = (scope, provider) => migrated.prepare(
    'SELECT status, reason FROM provider_state WHERE scope_id = ? AND provider_id = ?',
  ).get(scope, provider)
  const quota = (scope, provider) => migrated.prepare(
    'SELECT requests_remaining, detail FROM quota_state WHERE scope_id = ? AND provider_id = ?',
  ).get(scope, provider)

  for (const userId of [userA, userB]) {
    const migratedState = state(`user:${userId}`, keyedProvider)
    assert.equal(migratedState?.status, 'parked')
    assert.equal(migratedState?.reason, 'legacy keyed quota')
    const migratedQuota = quota(`user:${userId}`, keyedProvider)
    assert.equal(migratedQuota?.requests_remaining, 3)
    assert.equal(migratedQuota?.detail, 'keyed legacy quota')
  }
  const sharedState = state('shared', keylessProvider)
  assert.equal(sharedState?.status, 'backoff')
  assert.equal(sharedState?.reason, 'legacy shared backoff')
  const sharedQuota = quota('shared', keylessProvider)
  assert.equal(sharedQuota?.requests_remaining, 7)
  assert.equal(sharedQuota?.detail, 'shared legacy quota')
  assert.equal(state('shared', keyedProvider), undefined)
  assert.equal(state(`user:${userA}`, keylessProvider), undefined)
  assert.equal(quota('shared', keyedProvider), undefined)
  assert.equal(quota(`user:${userA}`, keylessProvider), undefined)

  const providerColumns = migrated.prepare('PRAGMA table_info(provider_state)').all()
  const quotaColumns = migrated.prepare('PRAGMA table_info(quota_state)').all()
  assert.ok(providerColumns.some((column) => column.name === 'scope_id'))
  assert.ok(quotaColumns.some((column) => column.name === 'scope_id'))
  migrated.close()

  // The cookies are intentionally registered through the real API; keeping
  // them referenced here makes the two-user fixture explicit and verifies auth.
  assert.ok(cookieA)
  assert.ok(cookieB)
})
