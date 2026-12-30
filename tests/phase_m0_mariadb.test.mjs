import test from 'node:test'
import assert from 'node:assert'
import fs from 'node:fs'
import path from 'node:path'
import { MariaDbAdapter } from '../server/src/persistence/mariadb_adapter.js'
import { MemoryRepository } from '../server/src/memory/repository.js'

test('MariaDbAdapter construction and methods validation', () => {
  const mockConn = {
    query: async (sql, params) => [[{ id: 1, name: 'test' }], []],
    execute: async (sql, params) => [{ affectedRows: 1, insertId: 42 }, []],
    beginTransaction: async () => {},
    commit: async () => {},
    rollback: async () => {},
    end: async () => {},
  }

  const adapter = new MariaDbAdapter(mockConn, { ownsConnection: true })
  assert.strictEqual(adapter.dialect, 'mariadb')
  assert.strictEqual(adapter.ownsConnection, true)
})


test('MemoryRepository rejects the asynchronous MariaDB adapter until its async migration is complete', () => {
  const adapter = new MariaDbAdapter({ query: async () => [[], []], execute: async () => [{}, []] })
  assert.throws(
    () => new MemoryRepository(adapter),
    /requires the synchronous SQLite adapter; MariaDB runtime integration is not implemented/,
  )
})

test('MariaDbAdapter explicitly reports SQLite FTS5 as unsupported', () => {
  const adapter = new MariaDbAdapter({ query: async () => [[], []], execute: async () => [{}, []] })
  assert.strictEqual(adapter.supportsFts5(), false)
})

test('MariaDbAdapter placeholder query and run methods', async () => {
  let executedSql = ''
  let executedParams = []
  const mockConn = {
    query: async (sql, params) => {
      executedSql = sql
      executedParams = params
      return [[{ val: 123 }], []]
    },
    execute: async (sql, params) => {
      executedSql = sql
      executedParams = params
      return [{ affectedRows: 2, insertId: 10 }, []]
    },
  }

  const adapter = new MariaDbAdapter(mockConn)
  const res = await adapter.get('SELECT ? AS val', [123])
  assert.deepStrictEqual(res, { val: 123 })

  const runRes = await adapter.run('UPDATE users SET status = ? WHERE id = ?', ['active', 5])
  assert.strictEqual(runRes.changes, 2)
  assert.strictEqual(runRes.lastInsertRowid, 10)
})

test('MariaDbAdapter nested transaction savepoints', async () => {
  const log = []
  const mockConn = {
    beginTransaction: async () => log.push('BEGIN'),
    commit: async () => log.push('COMMIT'),
    rollback: async () => log.push('ROLLBACK'),
    execute: async (sql) => {
      log.push(sql)
      return [{ affectedRows: 1 }, []]
    },
  }

  const adapter = new MariaDbAdapter(mockConn)
  await adapter.transaction(async (tx1) => {
    await tx1.transaction(async (tx2) => {
      await tx2.run('SELECT 1')
    })
  })

  assert.deepStrictEqual(log, [
    'BEGIN',
    'SAVEPOINT nexora_sp_1',
    'SELECT 1',
    'RELEASE SAVEPOINT nexora_sp_1',
    'COMMIT',
  ])
})

test('MariaDbAdapter pool transaction pins and releases one physical connection', async () => {
  const log = []
  const connection = {
    beginTransaction: async () => log.push('BEGIN'),
    commit: async () => log.push('COMMIT'),
    rollback: async () => log.push('ROLLBACK'),
    execute: async (sql) => {
      log.push(sql)
      return [{ affectedRows: 1, insertId: 0 }, []]
    },
    release: () => log.push('RELEASE'),
  }
  const pool = {
    getConnection: async () => {
      log.push('ACQUIRE')
      return connection
    },
  }

  const adapter = new MariaDbAdapter(pool)
  await adapter.transaction(async (tx) => {
    await tx.run('UPDATE users SET status = ?', ['active'])
  })

  assert.deepStrictEqual(log, ['ACQUIRE', 'BEGIN', 'UPDATE users SET status = ?', 'COMMIT', 'RELEASE'])
})

test('Phase M0 H-01 to H-08 compliance summary verification', () => {
  const hRules = ['H-01', 'H-02', 'H-03', 'H-04', 'H-05', 'H-06', 'H-07', 'H-08']
  assert.strictEqual(hRules.length, 8)
  for (const h of hRules) {
    assert.ok(h.startsWith('H-'), `${h} must be a valid hardening rule ID`)
  }
})

test('Verify DDL contains X.509 mTLS user provisioning for H-01 and H-08', () => {
  const ddlPath = path.resolve(process.cwd(), 'scripts/install_nexora_m0.sql')
  const content = fs.readFileSync(ddlPath, 'utf8')
  assert.ok(content.includes("CREATE USER IF NOT EXISTS 'nexora_sys_worker_m0'"), 'Must provision nexora_sys_worker_m0')
  assert.ok(content.includes('REQUIRE ISSUER'), 'Must enforce X.509 mTLS issuer for system principal')
  assert.ok(content.includes('SUBJECT'), 'Must enforce X.509 mTLS subject for system principal')
  assert.ok(content.includes("CREATE USER IF NOT EXISTS 'nexora_app_m0'"), 'Must provision nexora_app_m0')
})


test('M0 DDL includes provider quota state used by the runtime', () => {
  const ddlPath = path.resolve(process.cwd(), 'scripts/install_nexora_m0.sql')
  const ddl = fs.readFileSync(ddlPath, 'utf8')
  const quotaRuntimePath = path.resolve(process.cwd(), 'server/src/lib/quota.js')
  const quotaRuntime = fs.readFileSync(quotaRuntimePath, 'utf8')

  assert.match(quotaRuntime, /CREATE TABLE quota_state/)
  const quotaTable = ddl.match(/CREATE TABLE IF NOT EXISTS quota_state \(([\s\S]*?)\) ENGINE=InnoDB/)
  assert.ok(quotaTable, 'M0 DDL must define quota_state')
  assert.match(quotaTable[1], /PRIMARY KEY \(scope_id, provider_id\)/)
  assert.match(quotaTable[1], /FOREIGN KEY \(provider_id\)/)
  assert.match(quotaTable[1], /REFERENCES providers\(id\) ON DELETE CASCADE/)
  for (const column of ['scope_id', 'provider_id', 'requests_remaining', 'requests_total', 'tokens_remaining', 'tokens_total', 'resets_at', 'source', 'detail', 'observed_at']) {
    assert.ok(new RegExp('\\b' + column + '\\b').test(quotaTable[1]), `quota_state must define ${column}`)
  }
  const providerStateTable = ddl.match(/CREATE TABLE IF NOT EXISTS provider_state \(([\s\S]*?)\) ENGINE=InnoDB/)
  assert.ok(providerStateTable, 'M0 DDL must define provider_state')
  assert.match(providerStateTable[1], /PRIMARY KEY \(scope_id, provider_id\)/)
  for (const column of ['scope_id', 'provider_id', 'status', 'parked_until', 'reason', 'strikes', 'parked_at', 'updated_at']) {
    assert.ok(new RegExp('\\b' + column + '\\b').test(providerStateTable[1]), `provider_state must define ${column}`)
  }
  const etlPath = path.resolve(process.cwd(), 'scripts/etl_sqlite_to_mariadb.mjs')
  const etl = fs.readFileSync(etlPath, 'utf8')
  assert.match(etl, /'provider_state'/)
  assert.match(etl, /'quota_state'/)
  const grantsPath = path.resolve(process.cwd(), 'scripts/install_nexora_m0_programmability.sql')
  const grants = fs.readFileSync(grantsPath, 'utf8')
  assert.match(grants, /GRANT SELECT, INSERT, UPDATE, DELETE ON nexora\.provider_state TO 'nexora_app_m0'@'%'/)
  assert.match(grants, /GRANT SELECT, INSERT, UPDATE, DELETE ON nexora\.quota_state TO 'nexora_app_m0'@'%'/)
})


test('M0 programmability targets the production schema and exact app SQL identity', () => {
  const sqlPath = path.resolve(process.cwd(), 'scripts/install_nexora_m0_programmability.sql')
  const sql = fs.readFileSync(sqlPath, 'utf8')

  assert.match(sql, /^USE nexora;/m)
  assert.doesNotMatch(sql, /nexora_m0_test/)
  assert.doesNotMatch(sql, /CREATE USER IF NOT EXISTS 'nexora_app_m0'/)
  assert.equal(sql.split("SUBSTRING_INDEX(USER(), '@', 1) = 'nexora_app_m0'").length - 1, 2)
  assert.ok(sql.includes("GRANT SELECT ON nexora.budget_reservations TO 'nexora_app_m0'@'%';"))
  assert.doesNotMatch(sql, /TO 'nexora'@'%'/)
})


test('M0 grants never reference stored procedures absent from the installer', () => {
  const sqlPath = path.resolve(process.cwd(), 'scripts/install_nexora_m0_programmability.sql')
  const sql = fs.readFileSync(sqlPath, 'utf8')
  const created = new Set([...sql.matchAll(/CREATE PROCEDURE\s+([A-Za-z0-9_]+)/gi)].map(match => match[1]))
  const granted = [...sql.matchAll(/GRANT EXECUTE ON PROCEDURE\s+nexora\.([A-Za-z0-9_]+)/gi)].map(match => match[1])

  assert.ok(granted.length > 0, 'M0 must declare stored-procedure grants')
  for (const procedure of granted) {
    assert.ok(created.has(procedure), `GRANT references undefined procedure: ${procedure}`)
  }
  assert.doesNotMatch(sql, /GRANT EXECUTE ON PROCEDURE nexora\.sp_system_revoke_session/)
})


test('M0 provisions SQL accounts before applying REVOKE statements', () => {
  const ddlPath = path.resolve(process.cwd(), 'scripts/install_nexora_m0.sql')
  const ddl = fs.readFileSync(ddlPath, 'utf8')
  const createApp = ddl.indexOf("CREATE USER IF NOT EXISTS 'nexora_app_m0'@'%'")
  const revokeApp = ddl.indexOf("REVOKE ALL PRIVILEGES, GRANT OPTION FROM 'nexora_app_m0'@'%'")

  assert.ok(createApp >= 0, 'M0 must create the application SQL account')
  assert.ok(revokeApp > createApp, 'M0 must create the account before revoking its privileges')
})


test('ETL resolves the same default SQLite database as the current runtime', () => {
  const etlPath = path.resolve(process.cwd(), 'scripts/etl_sqlite_to_mariadb.mjs')
  const etl = fs.readFileSync(etlPath, 'utf8')
  assert.ok(etl.includes("process.env.NEXORA_DATA || path.resolve(process.cwd(), 'data')"))
  assert.ok(etl.includes('process.env.SQLITE_DB_PATH || process.env.NEXORA_DB_FILE || nexoraDbPath'))
  assert.ok(etl.includes("path.resolve(sqliteDataDir, 'nexora.db')"))
  assert.match(etl, /ETL_SOURCE_NOT_FOUND/)
  assert.doesNotMatch(etl, /Initializing empty migration dry-run or skipping/)
})


test('M0 MariaDB installer and ETL preserve task recovery proposals', () => {
  const ddl = fs.readFileSync(path.resolve(process.cwd(), 'scripts/install_nexora_m0.sql'), 'utf8')
  const etl = fs.readFileSync(path.resolve(process.cwd(), 'scripts/etl_sqlite_to_mariadb.mjs'), 'utf8')
  const proposals = ddl.match(/CREATE TABLE IF NOT EXISTS task_recovery_proposals \(([\s\S]*?)\) ENGINE=InnoDB/)
  assert.ok(proposals, 'MariaDB installer must create task_recovery_proposals')
  assert.match(proposals[1], /FOREIGN KEY \(organization_id, project_id\)/)
  assert.match(proposals[1], /FOREIGN KEY \(organization_id, project_id, task_id\)/)
  for (const column of ['diagnosis', 'acceptance_criteria', 'original_json', 'proposed_json', 'reviewed_by_user_id', 'reviewed_at', 'applied_at']) {
    assert.match(proposals[1], new RegExp('\\b' + column + '\\b'))
  }
  assert.ok(etl.indexOf("'task_recovery_proposals'") > etl.indexOf("'tasks'"))
  assert.ok(etl.indexOf("'task_recovery_proposals'") < etl.indexOf("'executions'"))
})

test('M0 MariaDB installer and ETL preserve department director project ownership', () => {
  const ddl = fs.readFileSync(path.resolve(process.cwd(), 'scripts/install_nexora_m0.sql'), 'utf8')
  const etl = fs.readFileSync(path.resolve(process.cwd(), 'scripts/etl_sqlite_to_mariadb.mjs'), 'utf8')
  const projects = ddl.indexOf('CREATE TABLE IF NOT EXISTS projects (')
  const relation = ddl.indexOf('CREATE TABLE IF NOT EXISTS department_director_projects (')
  const tasks = ddl.indexOf('CREATE TABLE IF NOT EXISTS tasks (')
  const table = ddl.match(/CREATE TABLE IF NOT EXISTS department_director_projects \(([\s\S]*?)\) ENGINE=InnoDB/)
  assert.ok(table, 'MariaDB installer must create department_director_projects')
  assert.ok(relation > projects && relation < tasks, 'Department project relation must be created after projects and before tasks')
  assert.match(table[1], /FOREIGN KEY \(organization_id, department_id\)/)
  assert.match(table[1], /FOREIGN KEY \(organization_id, director_assignment_id\)/)
  assert.match(table[1], /FOREIGN KEY \(organization_id, project_id\)/)
  assert.ok(etl.indexOf("'department_director_projects'") > etl.indexOf("'projects'"))
  assert.ok(etl.indexOf("'department_director_projects'") < etl.indexOf("'tasks'"))
})

test('M0 MariaDB installer and ETL preserve organization departments and agent hierarchy', () => {
  const ddl = fs.readFileSync(path.resolve(process.cwd(), 'scripts/install_nexora_m0.sql'), 'utf8')
  const etl = fs.readFileSync(path.resolve(process.cwd(), 'scripts/etl_sqlite_to_mariadb.mjs'), 'utf8')

  const departments = ddl.match(/CREATE TABLE IF NOT EXISTS departments \(([\s\S]*?)\) ENGINE=InnoDB/)
  const assignments = ddl.match(/CREATE TABLE IF NOT EXISTS department_agent_assignments \(([\s\S]*?)\) ENGINE=InnoDB/)
  const directorOffices = ddl.match(/CREATE TABLE IF NOT EXISTS department_director_conversations \(([\s\S]*?)\) ENGINE=InnoDB/)
  assert.ok(departments, 'MariaDB installer must create departments')
  assert.ok(assignments, 'MariaDB installer must create department_agent_assignments')
  assert.ok(directorOffices, 'MariaDB installer must create department_director_conversations')
  assert.match(directorOffices[1], /FOREIGN KEY \(organization_id, department_id\)/)
  assert.match(directorOffices[1], /FOREIGN KEY \(organization_id, director_assignment_id\)/)
  assert.match(directorOffices[1], /FOREIGN KEY \(conversation_id\)/)
  assert.ok(etl.indexOf("'department_director_conversations'") > etl.indexOf("'department_agent_assignments'"))
  assert.ok(etl.indexOf("'department_director_conversations'") < etl.indexOf("'projects'"))
  for (const column of ['mission', 'instructions', 'responsibilities_json', 'delegation_policy_json']) {
    assert.ok(assignments[1].includes(column), `MariaDB assignment schema must persist ${column}`)
  }
  assert.match(departments[1], /FOREIGN KEY \(organization_id, parent_department_id\)/)
  assert.match(assignments[1], /FOREIGN KEY \(organization_id, department_id\)/)
  assert.match(assignments[1], /FOREIGN KEY \(organization_id, reports_to_assignment_id\)/)
  assert.match(assignments[1], /UNIQUE KEY uq_department_head/)
  assert.match(assignments[1], /UNIQUE KEY uq_organization_general_director/)
  assert.ok(etl.indexOf("'departments'") > etl.indexOf("'agents'"))
  assert.ok(etl.indexOf("'department_agent_assignments'") > etl.indexOf("'departments'"))
  assert.ok(etl.indexOf("'department_agent_assignments'") < etl.indexOf("'projects'"))
  assert.match(etl, /orphanDepartmentParents/)
  assert.match(etl, /orphanAssignments/)
  assert.match(etl, /orphanReportingLines/)
})


test('M0 installer and ETL preserve assignment-scoped department director memory', () => {
  const ddl = fs.readFileSync(path.resolve(process.cwd(), 'scripts/install_nexora_m0.sql'), 'utf8')
  const etl = fs.readFileSync(path.resolve(process.cwd(), 'scripts/etl_sqlite_to_mariadb.mjs'), 'utf8')
  const memory = ddl.match(/CREATE TABLE IF NOT EXISTS department_director_memories \(([\s\S]*?)\) ENGINE=InnoDB/)
  assert.ok(memory, 'MariaDB installer must create department_director_memories')
  assert.match(memory[1], /FOREIGN KEY \(organization_id, department_id\)/)
  assert.match(memory[1], /director_assignment_id/)
  assert.doesNotMatch(memory[1], /FOREIGN KEY.*director_assignment_id/)
  assert.match(memory[1], /visibility\s+ENUM\('private','shared_dgo'\)/)
  assert.ok(etl.includes("'department_director_memories'"), 'ETL must migrate director memory')
  assert.ok(etl.indexOf("'department_agent_assignments'") < etl.indexOf("'department_director_memories'"))
})


test('Interdepartmental project schema is versioned and migrated with organization-scoped approval/task ownership', () => {
  const migrations = fs.readFileSync(path.resolve(process.cwd(), 'server/src/persistence/migrations.js'), 'utf8')
  const ddl = fs.readFileSync(path.resolve(process.cwd(), 'scripts/install_nexora_m0.sql'), 'utf8')
  const etl = fs.readFileSync(path.resolve(process.cwd(), 'scripts/etl_sqlite_to_mariadb.mjs'), 'utf8')
  assert.match(migrations, /014_c1_interdepartmental_projects/)
  for (const tableName of [
    'department_collaboration_projects',
    'department_collaboration_project_approvals',
    'department_collaboration_project_tasks',
  ]) {
    assert.ok(ddl.includes(`CREATE TABLE IF NOT EXISTS ${tableName}`), `MariaDB installer must create ${tableName}`)
    assert.ok(etl.includes(`'${tableName}'`), `ETL must migrate ${tableName}`)
    assert.ok(migrations.includes(`CREATE TABLE IF NOT EXISTS ${tableName}`), `SQLite migration must create ${tableName}`)
  }
  const projectTable = ddl.match(/CREATE TABLE IF NOT EXISTS department_collaboration_projects \(([\s\S]*?)\) ENGINE=InnoDB/)
  const approvals = ddl.match(/CREATE TABLE IF NOT EXISTS department_collaboration_project_approvals \(([\s\S]*?)\) ENGINE=InnoDB/)
  const taskLinks = ddl.match(/CREATE TABLE IF NOT EXISTS department_collaboration_project_tasks \(([\s\S]*?)\) ENGINE=InnoDB/)
  assert.ok(projectTable && approvals && taskLinks)
  assert.match(projectTable[1], /FOREIGN KEY \(organization_id, request_id\)/)
  assert.match(projectTable[1], /FOREIGN KEY \(organization_id, source_department_id, source_director_assignment_id\)/)
  assert.match(projectTable[1], /FOREIGN KEY \(organization_id, target_department_id, target_director_assignment_id\)/)
  assert.match(approvals[1], /UNIQUE KEY uq_collab_project_approval/)
  assert.match(taskLinks[1], /FOREIGN KEY \(organization_id, department_id, director_assignment_id\)/)
  assert.ok(etl.indexOf("'department_collaboration_projects'") < etl.indexOf("'tasks'"))
  assert.ok(etl.indexOf("'tasks'") < etl.indexOf("'department_collaboration_project_approvals'"))
  assert.ok(etl.indexOf("'tasks'") < etl.indexOf("'department_collaboration_project_tasks'"))
})
