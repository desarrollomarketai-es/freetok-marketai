import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'

test('organizational migration creates scoped departments and agent assignments safely', () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'nexora-org-'))
  try {
    const script = `
      import assert from 'node:assert/strict'
      import { db, dbAdapter } from './server/src/lib/db.js'
      import { readFileSync } from 'node:fs'
      import { join } from 'node:path'
      import { seedAgents } from './server/src/agents/registry.js'
      import { C1_MIGRATIONS, runMigrations } from './server/src/persistence/migrations.js'

      seedAgents()
      assert.equal(db.prepare("SELECT COUNT(*) AS n FROM organizations WHERE id = 'marketai'").get().n, 1)
      assert.equal(db.prepare("SELECT COUNT(*) AS n FROM agents WHERE id = 'general_director_operativo'").get().n, 1)

      db.prepare("INSERT INTO organizations (id, name, created_at, updated_at) VALUES (?, ?, 1, 1)").run('org-a', 'Org A')
      db.prepare("INSERT INTO organizations (id, name, created_at, updated_at) VALUES (?, ?, 1, 1)").run('org-b', 'Org B')
      db.prepare("INSERT INTO departments (id, organization_id, code, name, created_at, updated_at) VALUES (?, ?, ?, ?, 1, 1)").run('dept-a', 'org-a', 'root', 'Root A')
      db.prepare("INSERT INTO departments (id, organization_id, code, name, created_at, updated_at) VALUES (?, ?, ?, ?, 1, 1)").run('dept-b', 'org-b', 'root', 'Root B')

      assert.throws(() => db.prepare("INSERT INTO departments (id, organization_id, parent_department_id, code, name, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 1, 1)").run('cross-dept', 'org-b', 'dept-a', 'child', 'Cross Org'), /same organization/)

      db.prepare("INSERT INTO department_agent_assignments (id, organization_id, department_id, agent_id, assignment_title, is_department_head, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 1, 1, 1)").run('assignment-a', 'org-a', 'dept-a', 'general_director_operativo', 'Directora General')
      db.prepare("INSERT INTO department_agent_assignments (id, organization_id, department_id, agent_id, assignment_title, is_department_head, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 1, 1, 1)").run('assignment-b', 'org-b', 'dept-b', 'general_director_operativo', 'Directora General')
      assert.throws(() => db.prepare("INSERT INTO department_agent_assignments (id, organization_id, department_id, agent_id, assignment_title, reports_to_assignment_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, 1, 1)").run('cross-report', 'org-b', 'dept-b', 'planner', 'Planner', 'assignment-a'))

      assert.deepEqual(runMigrations(dbAdapter, C1_MIGRATIONS).applied, [])
      const assignmentColumns = new Set(db.prepare('PRAGMA table_info(department_agent_assignments)').all().map((column) => column.name))
      for (const column of ['mission', 'instructions', 'responsibilities_json', 'delegation_policy_json']) {
        assert.ok(assignmentColumns.has(column), 'Missing department director profile column: ' + column)
      }
      assert.equal(db.prepare("SELECT COUNT(*) AS n FROM department_agent_assignments WHERE agent_id = 'general_director_operativo'").get().n, 2)
      const officeColumns = new Set(db.prepare('PRAGMA table_info(department_director_conversations)').all().map((column) => column.name))
      for (const column of ['organization_id', 'department_id', 'director_assignment_id', 'user_id', 'conversation_id']) {
        assert.ok(officeColumns.has(column), 'Missing department director office column: ' + column)
      }
      const projectColumns = new Set(db.prepare('PRAGMA table_info(projects)').all().map((column) => column.name))
      assert.ok(projectColumns.has('organization_id'), 'Projects must carry their organization scope')
      const directorProjects = new Set(db.prepare('PRAGMA table_info(department_director_projects)').all().map((column) => column.name))
      const departmentReports = new Set(db.prepare('PRAGMA table_info(department_reports)').all().map((column) => column.name))
      for (const column of ['organization_id', 'department_id', 'director_assignment_id', 'source_project_id', 'source_execution_id', 'category', 'priority', 'status', 'published_at']) {
        assert.ok(departmentReports.has(column), 'Missing department report column: ' + column)
      }
      const reportAssignmentForeignKey = db.prepare('PRAGMA foreign_key_list(department_reports)').all()
        .filter((foreignKey) => foreignKey.table === 'department_agent_assignments')
      assert.deepEqual(reportAssignmentForeignKey.map((foreignKey) => foreignKey.from).sort(), ['department_id', 'director_assignment_id', 'organization_id'])
      const installer = readFileSync(join(process.cwd(), 'scripts/install_nexora_m0.sql'), 'utf8')
      const etl = readFileSync(join(process.cwd(), 'scripts/etl_sqlite_to_mariadb.mjs'), 'utf8')
      assert.match(installer, /CREATE TABLE IF NOT EXISTS department_reports/)
      assert.ok(installer.includes('UNIQUE KEY uq_department_assignment_scope (organization_id, department_id, id)'))
      assert.ok(installer.includes('FOREIGN KEY (organization_id, department_id, director_assignment_id)'))
      assert.match(etl, /'department_reports'/)

      const collaborationRequests = new Set(db.prepare('PRAGMA table_info(department_collaboration_requests)').all().map((column) => column.name))
      for (const column of ['organization_id', 'source_department_id', 'source_director_assignment_id', 'target_department_id', 'status', 'created_by_user_id', 'reviewed_by_user_id']) {
        assert.ok(collaborationRequests.has(column), 'Missing collaboration request column: ' + column)
      }
      const collaborationForeignKeys = db.prepare('PRAGMA foreign_key_list(department_collaboration_requests)').all()
      const sourceDirectorForeignKeys = collaborationForeignKeys.filter((foreignKey) => foreignKey.table === 'department_agent_assignments')
      assert.deepEqual(sourceDirectorForeignKeys.map((foreignKey) => foreignKey.from).sort(), ['organization_id', 'source_department_id', 'source_director_assignment_id'])
      assert.match(installer, /CREATE TABLE IF NOT EXISTS department_collaboration_requests/)
      assert.ok(installer.includes('FOREIGN KEY (organization_id, source_department_id, source_director_assignment_id)'))
      assert.match(etl, /'department_collaboration_requests'/)

      const collaborationResponses = new Set(db.prepare('PRAGMA table_info(department_collaboration_responses)').all().map((column) => column.name))
      for (const column of ['organization_id', 'request_id', 'target_department_id', 'receiver_director_assignment_id', 'decision', 'created_by_user_id']) {
        assert.ok(collaborationResponses.has(column), 'Missing collaboration response column: ' + column)
      }
      const responseForeignKeys = db.prepare('PRAGMA foreign_key_list(department_collaboration_responses)').all()
      assert.ok(responseForeignKeys.some((foreignKey) => foreignKey.table === 'department_collaboration_requests' && foreignKey.from === 'request_id'))
      assert.ok(responseForeignKeys.some((foreignKey) => foreignKey.table === 'department_agent_assignments' && foreignKey.from === 'receiver_director_assignment_id'))
      assert.match(installer, /CREATE TABLE IF NOT EXISTS department_collaboration_responses/)
      assert.ok(installer.includes('UNIQUE KEY uq_department_collaboration_org_id (organization_id, id)'))
      assert.ok(installer.includes('UNIQUE KEY uq_department_collaboration_response_request (organization_id, request_id)'))
      assert.match(etl, /'department_collaboration_responses'/)

      for (const column of ['organization_id', 'department_id', 'director_assignment_id', 'project_id', 'created_by_user_id']) {
        assert.ok(directorProjects.has(column), 'Missing department project ownership column: ' + column)
      }
      assert.equal(db.prepare('PRAGMA foreign_key_check').all().length, 0)
    `
    const result = spawnSync(process.execPath, ['--input-type=module', '-e', script], {
      cwd: process.cwd(),
      encoding: 'utf8',
      env: { ...process.env, NEXORA_DATA: dataDir },
    })
    assert.equal(result.status, 0, result.stderr || result.stdout)
  } finally {
    rmSync(dataDir, { recursive: true, force: true })
  }
})
