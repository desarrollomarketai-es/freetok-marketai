import fs from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import mysql from 'mysql2/promise'

/**
 * NEXORA Phase M0 ETL Migration Script: SQLite -> MariaDB 10.11+
 * Safely and idempotently transfers all operational data preserving foreign key relationships,
 * organization IDs, memory history provenance, and audit logs.
 * Includes strict dependency-ordered migration, post-migration row count verification, and orphan checks.
 */

async function runEtl() {
  const sqliteDataDir = process.env.NEXORA_DATA || path.resolve(process.cwd(), 'data')
  const nexoraDbPath = path.resolve(sqliteDataDir, 'nexora.db')
  const sqliteDbPath = process.env.SQLITE_DB_PATH || process.env.NEXORA_DB_FILE || nexoraDbPath
  const mariadbConfig = {
    host: process.env.MARIADB_HOST || 'localhost',
    port: Number(process.env.MARIADB_PORT || 3306),
    user: process.env.MARIADB_USER || 'nexora_etl_migrator_m0',
    password: process.env.MARIADB_PASSWORD || '',
    database: process.env.MARIADB_DATABASE || 'nexora',
    charset: 'utf8mb4_unicode_ci',
    multipleStatements: true,
  }

  console.log(`[ETL] Starting migration from SQLite (${sqliteDbPath}) to MariaDB (${mariadbConfig.database}@${mariadbConfig.host})...`)

  if (!fs.existsSync(sqliteDbPath)) {
    throw new Error(`ETL_SOURCE_NOT_FOUND: no existe la base SQLite de NEXORA en "${sqliteDbPath}". Definí SQLITE_DB_PATH si la ubicación es distinta. No se conectó a MariaDB ni se modificaron datos.`)
  }

  const sqlite = new DatabaseSync(sqliteDbPath)
  const mariadb = await mysql.createConnection(mariadbConfig)

  // Strict topological dependency order for migration (parents before children)
  const tablesInDependencyOrder = [
    'organizations',
    'users',
    'sessions',
    'api_tokens',
    'service_principals',
    'providers',
    'provider_state',
    'quota_state',
    'probes',
    'models',
    'provider_keys',
    'request_log',
    'conversations',
    'messages',
    'agents',
    'departments',
    'department_agent_assignments',
    'department_director_conversations',
    'projects',
    'department_director_projects',
    'department_director_memories',
    'department_director_memory_proposals',
    'department_reports',
    'department_collaboration_requests',
    'department_collaboration_responses',
    'department_collaboration_projects',
    'tasks',
    'department_collaboration_project_approvals',
    'department_collaboration_project_tasks',
    'task_recovery_proposals',
    'executions',
    'execution_steps',
    'artifacts',
    'execution_budgets',
    'budget_reservations',
    'budget_ledger',
    'tool_executions',
    'approvals',
    'integrations_state',
    'memory_entries',
    'memory_history',
    'schema_migrations'
  ]

  const migrationStats = {}

  try {
    await mariadb.query('SET FOREIGN_KEY_CHECKS = 0;')

    for (const tableName of tablesInDependencyOrder) {
      const checkTable = sqlite.prepare(`SELECT name FROM sqlite_master WHERE type='table' AND name = ?`).get(tableName)
      if (!checkTable) {
        console.log(`[ETL] Table '${tableName}' does not exist in SQLite source. Skipping.`)
        continue
      }

      const rows = sqlite.prepare(`SELECT * FROM ${tableName}`).all()
      migrationStats[tableName] = { sourceCount: rows.length, destCount: 0 }
      console.log(`[ETL] Migrating ${rows.length} rows from table '${tableName}'...`)

      if (rows.length === 0) continue

      const columns = Object.keys(rows[0])
      const placeholders = columns.map(() => '?').join(', ')
      const colsEscaped = columns.map(c => '`' + c + '`').join(', ')
      const updateClause = columns.map(c => '`' + c + '` = VALUES(`' + c + '`)').join(', ')

      const insertSql = `INSERT INTO \`${tableName}\` (${colsEscaped}) VALUES (${placeholders}) ON DUPLICATE KEY UPDATE ${updateClause}`

      for (const row of rows) {
        const values = columns.map(col => {
          let val = row[col]
          if (typeof val === 'boolean') return val ? 1 : 0
          return val
        })
        await mariadb.execute(insertSql, values)
      }

      // Verify destination row count immediately after table migration
      const [destRows] = await mariadb.query(`SELECT COUNT(*) AS cnt FROM \`${tableName}\``)
      migrationStats[tableName].destCount = Number(destRows[0]?.cnt ?? 0)

      if (migrationStats[tableName].destCount !== migrationStats[tableName].sourceCount) {
        throw new Error(`ETL_VERIFICATION_ERROR: Table '${tableName}' row count mismatch. Source: ${migrationStats[tableName].sourceCount}, Destination: ${migrationStats[tableName].destCount}`)
      }
      console.log(`[ETL] Table '${tableName}' successfully migrated and verified (${migrationStats[tableName].destCount} rows).`)
    }

    await mariadb.query('SET FOREIGN_KEY_CHECKS = 1;')
    console.log('[ETL] FOREIGN_KEY_CHECKS re-enabled successfully.')

    // Post-migration referential integrity & orphan checks across all key relationships
    console.log('[ETL] Running post-migration referential integrity and orphan checks...')
    
    // 1. Users without valid organization
    const [orphanUsers] = await mariadb.query(`
      SELECT COUNT(*) AS cnt FROM users u 
      WHERE NOT EXISTS (SELECT 1 FROM organizations o WHERE o.id = u.organization_id)
    `)
    if (Number(orphanUsers[0]?.cnt ?? 0) > 0) {
      throw new Error(`INTEGRITY_CHECK_FAILED: Found ${orphanUsers[0].cnt} orphan users without valid organization_id`)
    }

    // 2. Projects without valid organization
    const [orphanProjects] = await mariadb.query(`
      SELECT COUNT(*) AS cnt FROM projects p 
      WHERE NOT EXISTS (SELECT 1 FROM organizations o WHERE o.id = p.organization_id)
    `)
    if (Number(orphanProjects[0]?.cnt ?? 0) > 0) {
      throw new Error(`INTEGRITY_CHECK_FAILED: Found ${orphanProjects[0].cnt} orphan projects without valid organization_id`)
    }

    // 3. Tasks without valid project/org
    const [orphanTasks] = await mariadb.query(`
      SELECT COUNT(*) AS cnt FROM tasks t
      WHERE NOT EXISTS (SELECT 1 FROM projects p WHERE p.id = t.project_id AND p.organization_id = t.organization_id)
    `)
    if (Number(orphanTasks[0]?.cnt ?? 0) > 0) {
      throw new Error(`INTEGRITY_CHECK_FAILED: Found ${orphanTasks[0].cnt} orphan tasks`)
    }

    // 4. Department parent references must remain inside their organization
    const [orphanDepartmentParents] = await mariadb.query(`
      SELECT COUNT(*) AS cnt FROM departments d
      WHERE d.parent_department_id IS NOT NULL
        AND NOT EXISTS (
          SELECT 1 FROM departments p
          WHERE p.id = d.parent_department_id AND p.organization_id = d.organization_id
        )
    `)
    if (Number(orphanDepartmentParents[0]?.cnt ?? 0) > 0) {
      throw new Error(`INTEGRITY_CHECK_FAILED: Found ${orphanDepartmentParents[0].cnt} cross-organization department parent references`)
    }

    // 5. Agent assignments must reference a department and an agent available to that organization
    const [orphanAssignments] = await mariadb.query(`
      SELECT COUNT(*) AS cnt FROM department_agent_assignments da
      WHERE NOT EXISTS (
        SELECT 1 FROM departments d
        WHERE d.id = da.department_id AND d.organization_id = da.organization_id
      )
      OR NOT EXISTS (
        SELECT 1 FROM agents a
        WHERE a.id = da.agent_id
          AND (a.organization_id IS NULL OR a.organization_id = da.organization_id)
      )
    `)
    if (Number(orphanAssignments[0]?.cnt ?? 0) > 0) {
      throw new Error(`INTEGRITY_CHECK_FAILED: Found ${orphanAssignments[0].cnt} invalid department agent assignments`)
    }

    // 6. Reporting lines must reference assignments in the same organization
    const [orphanReportingLines] = await mariadb.query(`
      SELECT COUNT(*) AS cnt FROM department_agent_assignments da
      WHERE da.reports_to_assignment_id IS NOT NULL
        AND NOT EXISTS (
          SELECT 1 FROM department_agent_assignments manager
          WHERE manager.id = da.reports_to_assignment_id
            AND manager.organization_id = da.organization_id
        )
    `)
    if (Number(orphanReportingLines[0]?.cnt ?? 0) > 0) {
      throw new Error(`INTEGRITY_CHECK_FAILED: Found ${orphanReportingLines[0].cnt} cross-organization agent reporting lines`)
    }

    // 7. Executions without valid project/org
    const [orphanExecs] = await mariadb.query(`
      SELECT COUNT(*) AS cnt FROM executions e
      WHERE NOT EXISTS (SELECT 1 FROM projects p WHERE p.id = e.project_id AND p.organization_id = e.organization_id)
    `)
    if (Number(orphanExecs[0]?.cnt ?? 0) > 0) {
      throw new Error(`INTEGRITY_CHECK_FAILED: Found ${orphanExecs[0].cnt} orphan executions`)
    }

    // 5. Memory entries without valid user/org
    const [orphanMemory] = await mariadb.query(`
      SELECT COUNT(*) AS cnt FROM memory_entries m
      WHERE NOT EXISTS (SELECT 1 FROM users u WHERE u.id = m.user_id AND u.organization_id = m.organization_id)
    `)
    if (Number(orphanMemory[0]?.cnt ?? 0) > 0) {
      throw new Error(`INTEGRITY_CHECK_FAILED: Found ${orphanMemory[0].cnt} orphan memory entries`)
    }

    console.log('[ETL] All post-migration integrity and orphan checks passed successfully.')
    console.log('[ETL] SQLite to MariaDB migration summary:', JSON.stringify(migrationStats, null, 2))
  } catch (err) {
    try {
      await mariadb.query('SET FOREIGN_KEY_CHECKS = 1;')
    } catch {
      /* ignore */
    }
    console.error('[ETL] Migration aborted due to error:', err)
    process.exit(1)
  } finally {
    sqlite.close()
    await mariadb.end()
  }
}

runEtl().catch(err => {
  console.error('[ETL] Unhandled error:', err)
  process.exit(1)
})
