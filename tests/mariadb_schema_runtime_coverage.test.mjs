import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'

const read = (file) => fs.readFileSync(path.resolve(process.cwd(), file), 'utf8')

test('MariaDB schema and ETL preserve the runtime provider discovery history table', () => {
  const ddl = read('scripts/install_nexora_m0.sql')
  const etl = read('scripts/etl_sqlite_to_mariadb.mjs')
  const runtime = read('server/src/lib/discovery.js')

  assert.match(runtime, /CREATE TABLE IF NOT EXISTS probes/)
  const table = ddl.match(/CREATE TABLE IF NOT EXISTS probes \(([\s\S]*?)\) ENGINE=InnoDB/)
  assert.ok(table, 'MariaDB DDL must define probes')
  for (const column of ['id', 'provider_id', 'ok', 'http_status', 'latency_ms', 'models_seen', 'new_models', 'error', 'checked_at']) {
    assert.match(table[1], new RegExp('\\b' + column + '\\b'), `probes must define ${column}`)
  }
  assert.match(table[1], /KEY idx_probe_provider \(provider_id, checked_at\)/)
  assert.match(table[1], /REFERENCES providers\(id\) ON DELETE CASCADE/)

  const provider = etl.indexOf("'providers'")
  const probes = etl.indexOf("'probes'")
  const models = etl.indexOf("'models'")
  assert.ok(provider >= 0 && probes > provider && models > probes, 'ETL must migrate providers before probes and probes before models')
})

test('every persistent SQLite runtime table has a MariaDB DDL definition and ETL entry', () => {
  const runtimeFiles = [
    'server/src/lib/db.js',
    'server/src/persistence/migrations.js',
    'server/src/lib/discovery.js',
    'server/src/lib/quota.js',
    'server/src/lib/providerState.js',
  ]
  const runtimeTables = new Set()
  for (const file of runtimeFiles) {
    const source = read(file)
    for (const match of source.matchAll(/CREATE TABLE IF NOT EXISTS\s+([A-Za-z0-9_]+)/gi)) {
      runtimeTables.add(match[1])
    }
  }

  const ddl = read('scripts/install_nexora_m0.sql')
  const ddlTables = new Set([...ddl.matchAll(/CREATE TABLE IF NOT EXISTS\s+([A-Za-z0-9_]+)/gi)].map((match) => match[1]))
  const etl = read('scripts/etl_sqlite_to_mariadb.mjs')
  const etlTables = new Set([...etl.matchAll(/^\s*'([a-z][a-z0-9_]*)',?$/gm)].map((match) => match[1]))

  assert.ok(runtimeTables.size > 0, 'runtime table inventory must not be empty')
  for (const table of runtimeTables) {
    assert.ok(ddlTables.has(table), `MariaDB DDL is missing runtime table: ${table}`)
    assert.ok(etlTables.has(table), `SQLite-to-MariaDB ETL is missing runtime table: ${table}`)
  }
})

test('MariaDB DDL and ETL preserve all current memory-domain tables', () => {
  const ddl = read('scripts/install_nexora_m0.sql')
  const etl = read('scripts/etl_sqlite_to_mariadb.mjs')
  const runtimeFiles = [
    'server/src/memory/repository.js',
    'server/src/memory/director.js',
    'server/src/memory/collaboration-projects.js',
  ]
  const runtime = runtimeFiles.map(read).join('\n')
  const requiredTables = [
    'memory_entries',
    'memory_history',
    'department_director_memories',
    'department_director_memory_proposals',
    'department_collaboration_requests',
    'department_collaboration_responses',
    'department_collaboration_projects',
    'department_collaboration_project_approvals',
    'department_collaboration_project_tasks',
  ]
  for (const table of requiredTables) {
    assert.match(runtime, new RegExp('\\b' + table + '\\b'), `runtime must reference ${table}`)
    assert.match(ddl, new RegExp('CREATE TABLE IF NOT EXISTS\\s+' + table + '\\b'), `MariaDB DDL must define ${table}`)
    assert.match(etl, new RegExp("['\\\\"]" + table + "['\\\\"]"), `ETL must migrate ${table}`)
  }
})
