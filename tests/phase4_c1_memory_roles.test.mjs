import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { openSqliteAdapter, translatePlaceholders } from '../server/src/persistence/adapter.js'
import { listAppliedMigrations, runMigrations } from '../server/src/persistence/migrations.js'
import { redactSensitiveData } from '../server/src/integrations/opencodeEcc.js'

async function waitForHealth(baseUrl) {
  for (let i = 0; i < 40; i++) {
    try {
      const res = await fetch(`${baseUrl}/api/health`)
      if (res.ok) return await res.json()
    } catch { /* wait */ }
    await new Promise((r) => setTimeout(r, 100))
  }
  throw new Error(`Server timeout for ${baseUrl}`)
}

function cookieFrom(res) {
  return (res.headers.get('set-cookie') || '').split(';')[0]
}

async function startServer({ port, dataDir, extraEnv = {} }) {
  const child = spawn('node', ['server/src/index.js'], {
    cwd: process.cwd(),
    env: {
      ...process.env,
      PORT: String(port),
      FREETOK_DATA: dataDir,
      NODE_ENV: 'test',
      ...extraEnv,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  let logs = ''
  child.stdout.on('data', (d) => { logs += d.toString() })
  child.stderr.on('data', (d) => { logs += d.toString() })

  const baseUrl = `http://127.0.0.1:${port}`
  try {
    const health = await waitForHealth(baseUrl)
    return { child, baseUrl, health, getLogs: () => logs }
  } catch (err) {
    child.kill('SIGKILL')
    throw new Error(`${err.message}\nLogs:\n${logs}`)
  }
}

async function stopServer(child) {
  if (!child || child.exitCode !== null) return
  await new Promise((resolve) => {
    const timer = setTimeout(() => {
      try { child.kill('SIGKILL') } catch { /* ignore */ }
      resolve()
    }, 3000)
    child.once('exit', () => {
      clearTimeout(timer)
      resolve()
    })
    child.kill('SIGTERM')
  })
}

async function pollExecutionUntilEnd(baseUrl, cookie, executionId, timeoutMs = 15_000) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const res = await fetch(`${baseUrl}/api/executions/${executionId}`, { headers: { cookie } })
    assert.equal(res.status, 200)
    const { execution } = await res.json()
    if (!['queued', 'planning', 'running', 'waiting_approval', 'consolidating'].includes(execution.status)) {
      return execution
    }
    if (execution.status === 'waiting_approval') return execution
    await new Promise((r) => setTimeout(r, 50))
  }
  throw new Error(`Execution ${executionId} timed out`)
}

function startMockLlm() {
  const calls = []
  const server = createServer(async (req, res) => {
    if (req.url === '/v1/chat/completions' && req.method === 'POST') {
      const chunks = []
      for await (const c of req) chunks.push(c)
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8'))
      const messages = Array.isArray(body.messages) ? body.messages : []
      const sysMsg = messages.find((m) => m.role === 'system')?.content ?? ''
      const userMsg = messages.find((m) => m.role === 'user')?.content ?? ''
      const lastToolMsg = [...messages].reverse().find((m) => m.role === 'tool')
      const toolNames = Array.isArray(body.tools) ? body.tools.map((t) => t.function?.name).filter(Boolean) : []

      calls.push({ sysMsg, userMsg, toolNames, hasToolResult: Boolean(lastToolMsg) })

      let message
      if (toolNames.includes('memory_search') && !lastToolMsg) {
        message = {
          role: 'assistant',
          content: '',
          tool_calls: [{
            id: 'call_mem_search_1',
            type: 'function',
            function: {
              name: 'memory_search',
              arguments: JSON.stringify({ query: 'MarketAI independencia financiera', top_k: 5 }),
            },
          }],
        }
      } else {
        message = {
          role: 'assistant',
          content: JSON.stringify({
            plan_summary: 'Plan verificado con memoria arquitectónica.',
            memory_used: true,
            tool_observed: lastToolMsg ? JSON.parse(lastToolMsg.content)?.ok ?? true : false,
          }),
        }
      }

      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({
        id: `mock-${calls.length}`,
        model: body.model || 'mock-c1-model',
        choices: [{ index: 0, message, finish_reason: 'stop' }],
        usage: { prompt_tokens: 45, completion_tokens: 30, total_tokens: 75 },
      }))
      return
    }
    res.writeHead(404)
    res.end()
  })

  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address()
      resolve({
        port: addr.port,
        calls,
        close: () => new Promise((r) => server.close(r)),
      })
    })
  })
}

test('persistence/adapter y migrations: WAL, FK, savepoints anidados, rollback y migraciones idempotentes', () => {
  const dir = mkdtempSync(join(tmpdir(), 'freetok-c1-persist-'))
  try {
    const dbPath = join(dir, 'compat.db')
    const adapter = openSqliteAdapter(dbPath)

    // WAL and foreign keys active
    assert.equal(String(adapter.get('PRAGMA journal_mode')?.journal_mode).toLowerCase(), 'wal')
    assert.equal(adapter.get('PRAGMA foreign_keys')?.foreign_keys, 1)

    // Placeholder translation leaves string literals untouched
    assert.equal(
      translatePlaceholders("SELECT * FROM items WHERE label = 'a?b' AND id = ? AND status = ?", 'postgres'),
      "SELECT * FROM items WHERE label = 'a?b' AND id = $1 AND status = $2",
    )

    // Versioned migrations idempotency
    const testMigrations = [
      {
        version: '001_init_items',
        name: 'Crea tabla items',
        up(tx) {
          tx.exec('CREATE TABLE items (id INTEGER PRIMARY KEY, name TEXT NOT NULL)')
        },
      },
      {
        version: '002_seed_item',
        name: 'Inserta item semilla',
        up(tx) {
          tx.run('INSERT INTO items (id, name) VALUES (?, ?)', [1, 'base'])
        },
      },
    ]
    const r1 = runMigrations(adapter, testMigrations)
    assert.deepEqual(r1.applied, ['001_init_items', '002_seed_item'])
    const r2 = runMigrations(adapter, testMigrations)
    assert.deepEqual(r2.applied, [])
    assert.equal(listAppliedMigrations(adapter).length, 2)

    // Nested transaction savepoint rollback preserves outer work
    adapter.transaction((outerTx) => {
      outerTx.run('INSERT INTO items (id, name) VALUES (?, ?)', [2, 'outer_ok'])
      assert.throws(() => {
        outerTx.transaction((innerTx) => {
          innerTx.run('INSERT INTO items (id, name) VALUES (?, ?)', [3, 'inner_rolled_back'])
          throw new Error('force savepoint rollback')
        })
      }, /force savepoint rollback/)
    })

    const rowsAfterSavepoint = adapter.query('SELECT id, name FROM items ORDER BY id ASC').map((r) => ({ ...r }))
    assert.deepEqual(rowsAfterSavepoint, [
      { id: 1, name: 'base' },
      { id: 2, name: 'outer_ok' },
    ])

    // Top-level rollback reverts full transaction
    assert.throws(() => {
      adapter.transaction((tx) => {
        tx.run('INSERT INTO items (id, name) VALUES (?, ?)', [4, 'rolled_back_all'])
        throw new Error('abort outer')
      })
    }, /abort outer/)
    assert.equal(adapter.get('SELECT COUNT(*) AS c FROM items')?.c, 2)

    adapter.close()
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('Fase C1 end-to-end: roles base, Memory Engine con persistencia tras reinicio, 4 especialistas y Coordinator', async (t) => {
  const dataDir = mkdtempSync(join(tmpdir(), 'freetok-c1-e2e-'))
  const workDir = mkdtempSync(join(tmpdir(), 'freetok-c1-ws-'))
  const mock = await startMockLlm()
  let srv = null

  t.after(async () => {
    await stopServer(srv?.child)
    await mock.close()
    rmSync(dataDir, { recursive: true, force: true })
    rmSync(workDir, { recursive: true, force: true })
  })

  const port1 = 3400 + Math.floor(Math.random() * 400)
  srv = await startServer({
    port: port1,
    dataDir,
    extraEnv: {
      FREETOK_ALLOW_REGISTRATION: 'true',
      FREETOK_DEFAULT_ROLE: 'viewer',
      FREETOK_WORKSPACE_ROOT: workDir,
    },
  })

  // Health reports 12 builtin agents (8 existing + 4 new C1 specialists)
  assert.equal(srv.health.ok, true)
  assert.equal(srv.health.agents >= 12, true)

  // 1) Roles base: first user -> owner (even if trying to send role='viewer'), second user -> viewer (FREETOK_DEFAULT_ROLE=viewer)
  const regOwner = await fetch(`${srv.baseUrl}/api/auth/register`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email: 'owner@marketai.local', password: 'PasswordSeguro123!' }),
  })
  assert.equal(regOwner.status, 201)
  const ownerBody = await regOwner.json()
  assert.equal(ownerBody.user.role, 'owner')
  const ownerCookie = cookieFrom(regOwner)

  const regViewer = await fetch(`${srv.baseUrl}/api/auth/register`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email: 'viewer@marketai.local', password: 'PasswordSeguro123!', role: 'owner' }),
  })
  assert.equal(regViewer.status, 201)
  const viewerBody = await regViewer.json()
  assert.equal(viewerBody.user.role, 'viewer')
  const viewerCookie = cookieFrom(regViewer)

  // Viewer gets 200 on GET routes and 403 on mutations
  for (const getPath of ['/api/projects', '/api/agents', '/api/memory', '/api/tools/catalog', '/api/approvals', '/api/providers']) {
    const g = await fetch(`${srv.baseUrl}${getPath}`, { headers: { cookie: viewerCookie } })
    assert.equal(g.status, 200, `viewer debería poder leer ${getPath}`)
  }
  for (const [method, path, body] of [
    ['POST', '/api/projects', { name: 'X', objective: 'Y' }],
    ['POST', '/api/memory', { title: 'X', content: 'Y' }],
    ['PATCH', '/api/agents/coordinator', { max_tokens: 1024 }],
    ['POST', '/api/tools/execute', { tool_name: 'memory_search', args: { query: 'test' } }],
    ['PATCH', `/api/auth/users/${ownerBody.user.id}/role`, { role: 'viewer' }],
  ]) {
    const m = await fetch(`${srv.baseUrl}${path}`, {
      method,
      headers: { 'content-type': 'application/json', cookie: viewerCookie },
      body: JSON.stringify(body),
    })
    assert.equal(m.status, 403, `viewer debe recibir 403 en ${method} ${path}`)
  }

  // Owner can list users, cannot demote last owner (409), can promote viewer -> operator -> viewer
  const listUsers = await fetch(`${srv.baseUrl}/api/auth/users`, { headers: { cookie: ownerCookie } })
  assert.equal(listUsers.status, 200)
  assert.equal((await listUsers.json()).users.length, 2)

  const demoteLastOwner = await fetch(`${srv.baseUrl}/api/auth/users/${ownerBody.user.id}/role`, {
    method: 'PATCH',
    headers: { 'content-type': 'application/json', cookie: ownerCookie },
    body: JSON.stringify({ role: 'operator' }),
  })
  assert.equal(demoteLastOwner.status, 409)

  const promoteRes = await fetch(`${srv.baseUrl}/api/auth/users/${viewerBody.user.id}/role`, {
    method: 'PATCH',
    headers: { 'content-type': 'application/json', cookie: ownerCookie },
    body: JSON.stringify({ role: 'operator' }),
  })
  assert.equal(promoteRes.status, 200)
  assert.equal((await promoteRes.json()).user.role, 'operator')

  // Verify no financial/accounting roles or endpoints exist in C1
  const invalidRole = await fetch(`${srv.baseUrl}/api/auth/users/${viewerBody.user.id}/role`, {
    method: 'PATCH',
    headers: { 'content-type': 'application/json', cookie: ownerCookie },
    body: JSON.stringify({ role: 'finance_admin' }),
  })
  assert.equal(invalidRole.status, 400)

  // Demote back to viewer for clean test separation
  await fetch(`${srv.baseUrl}/api/auth/users/${viewerBody.user.id}/role`, {
    method: 'PATCH',
    headers: { 'content-type': 'application/json', cookie: ownerCookie },
    body: JSON.stringify({ role: 'viewer' }),
  })

  // 2) Verify 12 built-in agents including the 4 new specialists + memory_scope + reset behavior
  const agentsRes = await fetch(`${srv.baseUrl}/api/agents`, { headers: { cookie: ownerCookie } })
  assert.equal(agentsRes.status, 200)
  const { agents } = await agentsRes.json()
  for (const requiredId of ['coordinator', 'planner', 'documentation', 'optimization', 'reporting']) {
    const found = agents.find((a) => a.id === requiredId)
    assert.ok(found, `Falta especialista requerido: ${requiredId}`)
    assert.ok(found.allowed_tools.includes('memory_search'))
    assert.ok(Array.isArray(found.memory_scope?.read_scopes))
  }

  // Test patch + reset restores memory_scope & max_memory_items
  await fetch(`${srv.baseUrl}/api/agents/planner`, {
    method: 'PATCH',
    headers: { 'content-type': 'application/json', cookie: ownerCookie },
    body: JSON.stringify({
      max_memory_items: 12,
      allowed_tools: ['memory_search'],
      memory_scope: { read_scopes: ['project'], write_scopes: ['project'], read_other_agents: false },
    }),
  })
  const resetPlanner = await fetch(`${srv.baseUrl}/api/agents/planner/reset`, {
    method: 'POST',
    headers: { cookie: ownerCookie },
  })
  assert.equal(resetPlanner.status, 200)
  const resetPlannerJson = await resetPlanner.json()
  assert.equal(resetPlannerJson.agent.max_memory_items, 6)
  assert.ok(resetPlannerJson.agent.memory_scope.write_scopes.includes('global'))
  assert.ok(resetPlannerJson.agent.allowed_tools.includes('memory_save'))

  // 3) Memory Engine: create approved_decision, update with history, mark obsolete, TTL sweep, FTS5 search
  const createApproved = await fetch(`${srv.baseUrl}/api/memory`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie: ownerCookie },
    body: JSON.stringify({
      title: 'Regla arquitectónica MarketAI Finance',
      content: 'MarketAI es propietaria del sistema financiero y contable; FreeTok solo consulta con permisos controlados.',
      scope: 'global',
      lifecycle: 'approved_decision',
      tags: ['marketai', 'finanzas', 'arquitectura'],
      source_type: 'user',
      source_ref: 'Documento Maestro v1.2 §9',
      confidence: 0.99,
      retention_policy: 'indefinite',
      reason: 'Aprobación fundacional',
    }),
  })
  assert.equal(createApproved.status, 201)
  const { entry: approvedMem } = await createApproved.json()
  assert.equal(approvedMem.lifecycle, 'approved_decision')
  assert.equal(approvedMem.confidence, 0.99)
  assert.equal(approvedMem.created_by_user_id, ownerBody.user.id)

  const updateMem = await fetch(`${srv.baseUrl}/api/memory/${approvedMem.id}`, {
    method: 'PATCH',
    headers: { 'content-type': 'application/json', cookie: ownerCookie },
    body: JSON.stringify({
      tags: ['marketai', 'finanzas', 'arquitectura', 'c1'],
      reason: 'Tagging C1',
    }),
  })
  assert.equal(updateMem.status, 200)

  const memDetailRes = await fetch(`${srv.baseUrl}/api/memory/${approvedMem.id}`, { headers: { cookie: ownerCookie } })
  assert.equal(memDetailRes.status, 200)
  const memDetail = await memDetailRes.json()
  assert.equal(memDetail.history.length, 2)
  assert.equal(memDetail.history[0].action, 'update')
  assert.equal(memDetail.history[1].action, 'create')

  // Create obsolete entry -> excluded by default
  const createObs = await fetch(`${srv.baseUrl}/api/memory`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie: ownerCookie },
    body: JSON.stringify({
      title: 'Regla vieja reemplazada',
      content: 'Este criterio quedó obsoleto sobre MarketAI.',
      scope: 'global',
      lifecycle: 'operational',
    }),
  })
  const { entry: obsMem } = await createObs.json()
  const markObs = await fetch(`${srv.baseUrl}/api/memory/${obsMem.id}/obsolete`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie: ownerCookie },
    body: JSON.stringify({ superseded_by: approvedMem.id, reason: 'Reemplazada por v1.2' }),
  })
  assert.equal(markObs.status, 200)

  // Search FTS5 finds approvedMem and excludes obsMem
  const searchRes = await fetch(`${srv.baseUrl}/api/memory?q=MarketAI`, { headers: { cookie: ownerCookie } })
  assert.equal(searchRes.status, 200)
  const searchJson = await searchRes.json()
  assert.equal(searchJson.entries.some((e) => e.id === approvedMem.id), true)
  assert.equal(searchJson.entries.some((e) => e.id === obsMem.id), false)

  // Create short-lived ephemeral memory, backdate expires_at in DB, verify sweepExpiredMemories marks it obsolete
  const createExp = await fetch(`${srv.baseUrl}/api/memory`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie: ownerCookie },
    body: JSON.stringify({
      title: 'Nota temporal de sesión',
      content: 'Debe vencer al cumplirse el TTL.',
      scope: 'global',
      lifecycle: 'ephemeral',
      retention_policy: 'session',
    }),
  })
  const { entry: expMem } = await createExp.json()
  const { DatabaseSync } = await import('node:sqlite')
  const dbBeforeRestart = new DatabaseSync(join(dataDir, 'freetok.db'))
  dbBeforeRestart.prepare('UPDATE memory_entries SET expires_at = ? WHERE id = ?').run(Date.now() - 10_000, expMem.id)
  dbBeforeRestart.close()

  const sweepRes = await fetch(`${srv.baseUrl}/api/memory/sweep-expired`, {
    method: 'POST',
    headers: { cookie: ownerCookie },
  })
  assert.equal(sweepRes.status, 200)
  const sweepJson = await sweepRes.json()
  assert.equal(sweepJson.swept >= 1, true)
  assert.equal(sweepJson.ids.includes(expMem.id), true)

  const expHistoryRes = await fetch(`${srv.baseUrl}/api/memory/${expMem.id}`, { headers: { cookie: ownerCookie } })
  const expHistory = await expHistoryRes.json()
  assert.equal(expHistory.memory.lifecycle, 'obsolete')
  assert.equal(expHistory.history[0].action, 'expire')

  // 4) Acceptance Test C: Restart server cleanly on SAME dataDir and verify memory + history persist
  await stopServer(srv.child)
  const port2 = 3400 + Math.floor(Math.random() * 400)
  srv = await startServer({
    port: port2,
    dataDir,
    extraEnv: {
      FREETOK_ALLOW_REGISTRATION: 'true',
      FREETOK_DEFAULT_ROLE: 'viewer',
      FREETOK_WORKSPACE_ROOT: workDir,
    },
  })

  const loginAfterRestart = await fetch(`${srv.baseUrl}/api/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email: 'owner@marketai.local', password: 'PasswordSeguro123!' }),
  })
  assert.equal(loginAfterRestart.status, 200)
  const restartCookie = cookieFrom(loginAfterRestart)

  const persistedRes = await fetch(`${srv.baseUrl}/api/memory/${approvedMem.id}`, {
    headers: { cookie: restartCookie },
  })
  assert.equal(persistedRes.status, 200)
  const persistedJson = await persistedRes.json()
  assert.equal(persistedJson.memory.title, 'Regla arquitectónica MarketAI Finance')
  assert.equal(persistedJson.memory.lifecycle, 'approved_decision')
  assert.equal(persistedJson.history.length, 2)

  // 5) memory_save tool scope enforcement + human approval gate for approved_decision
  const projRes = await fetch(`${srv.baseUrl}/api/projects`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie: restartCookie },
    body: JSON.stringify({
      name: 'Proyecto Memoria C1',
      objective: 'Validar alcance y memoria con planner',
      workspace_path: workDir,
      workspace_policy: { approval_mode: 'balanced' },
    }),
  })
  assert.equal(projRes.status, 201)
  const { project } = await projRes.json()

  // Coder agent has write_scopes: ['project', 'agent', 'task'] (NOT global)
  const deniedGlobalSave = await fetch(`${srv.baseUrl}/api/tools/execute`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie: restartCookie },
    body: JSON.stringify({
      project_id: project.id,
      agent_id: 'coder',
      tool_name: 'memory_save',
      args: {
        title: 'Intento global no autorizado',
        content: 'No debe guardarse en global desde coder',
        scope: 'global',
        lifecycle: 'operational',
      },
    }),
  })
  assert.equal(deniedGlobalSave.status, 403)

  // Planner agent saving approved_decision requires human approval -> consumed atomically -> creates memory with agent provenance
  const pendingDecisionSave = await fetch(`${srv.baseUrl}/api/tools/execute`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie: restartCookie },
    body: JSON.stringify({
      project_id: project.id,
      agent_id: 'planner',
      tool_name: 'memory_save',
      args: {
        title: 'Roadmap validado por Planner',
        content: 'Secuencia confirmada C1 -> C2 -> C3 -> C4.',
        scope: 'project',
        lifecycle: 'approved_decision',
        tags: ['roadmap'],
      },
    }),
  })
  assert.equal(pendingDecisionSave.status, 202)
  const pendingPayload = await pendingDecisionSave.json()
  assert.equal(pendingPayload.pending_approval, true)

  const approveSave = await fetch(`${srv.baseUrl}/api/approvals/${pendingPayload.approval.id}/decide`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie: restartCookie },
    body: JSON.stringify({ decision: 'approve', note: 'Decisión validada' }),
  })
  assert.equal(approveSave.status, 200)
  const approveSaveJson = await approveSave.json()
  assert.equal(approveSaveJson.approval.status, 'consumed')
  assert.equal(approveSaveJson.tool_execution.status, 'completed')
  const createdByAgentMemId = approveSaveJson.tool_execution.output.entry.id
  assert.equal(approveSaveJson.tool_execution.output.entry.created_by_agent_id, 'planner')
  assert.equal(approveSaveJson.tool_execution.output.entry.lifecycle, 'approved_decision')
  assert.equal(approveSaveJson.tool_execution.output.entry.confidence, 0.95)

  // Replay same approval_id is blocked
  const replay = await fetch(`${srv.baseUrl}/api/tools/execute`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie: restartCookie },
    body: JSON.stringify({
      project_id: project.id,
      agent_id: 'planner',
      tool_name: 'memory_save',
      args: { title: 'Replay', content: 'Replay', scope: 'project', lifecycle: 'approved_decision' },
      approval_id: pendingPayload.approval.id,
    }),
  })
  assert.equal(replay.status, 403)

  // Verify the saved memory exists with full history
  const agentMemDetail = await fetch(`${srv.baseUrl}/api/memory/${createdByAgentMemId}`, {
    headers: { cookie: restartCookie },
  })
  assert.equal(agentMemDetail.status, 200)
  assert.equal((await agentMemDetail.json()).memory.source_type, 'agent')

  // 6) Seed mock LLM provider and run a task assigned to 'planner' verifying Coordinator memory injection + memory_search tool
  const dbMock = new DatabaseSync(join(dataDir, 'freetok.db'))
  dbMock.exec(`
    UPDATE providers SET enabled = 0 WHERE source = 'builtin';
    INSERT INTO providers (id, name, base_url, needs_key, keyless_chat, enabled, source, cost_tier, rpm)
    VALUES ('mock-c1-free', 'Mock C1', 'http://127.0.0.1:${mock.port}/v1', 0, 1, 1, 'custom', 'free', 120);
    INSERT INTO models (provider_id, model_id, label, context_length, supports_tools, supports_reasoning, supports_json, cost_tier)
    VALUES ('mock-c1-free', 'mock-c1-model', 'Mock C1 Model', 64000, 1, 1, 1, 'free');
  `)
  dbMock.close()

  const taskRes = await fetch(`${srv.baseUrl}/api/projects/${project.id}/tasks`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie: restartCookie },
    body: JSON.stringify({
      title: 'Planificar integración respetando MarketAI',
      description: 'Revisá las decisiones de MarketAI e independencia financiera antes de responder.',
      assigned_agent_id: 'planner',
    }),
  })
  assert.equal(taskRes.status, 201)
  const { task } = await taskRes.json()

  const runRes = await fetch(`${srv.baseUrl}/api/tasks/${task.id}/run`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie: restartCookie },
    body: JSON.stringify({ mode: 'direct' }),
  })
  assert.equal(runRes.status, 201)
  const { execution } = await runRes.json()
  const doneExec = await pollExecutionUntilEnd(srv.baseUrl, restartCookie, execution.id)
  assert.equal(doneExec.status, 'completed')

  // Verify Coordinator injected persistent memory context into planner's user message AND planner called memory_search
  assert.equal(mock.calls.length >= 2, true)
  assert.match(mock.calls[0].userMsg, /MEMORIA CONTEXTUAL RELEVANTE/)
  assert.match(mock.calls[0].userMsg, /Regla arquitectónica MarketAI Finance/)
  assert.equal(doneExec.tool_executions.some((te) => te.tool_name === 'memory_search' && te.status === 'completed'), true)
  assert.equal(doneExec.artifacts.some((a) => a.kind === 'plan' && a.agent_id === 'planner'), true)
})

test('C1 Etapa 1: Migración 003 (con FK ON), huérfanos sin auto-asignación, inmutabilidad, cascadas users/projects, rollback y aislamiento org', async (t) => {
  const extRoot = mkdtempSync(join(tmpdir(), 'freetok-etapa1-'))
  t.after(() => {
    rmSync(extRoot, { recursive: true, force: true })
  })

  // A) Pre-003 database with FK ON: classified history + user-linked orphan + unresolvable orphan
  const { C1_MIGRATIONS } = await import('../server/src/persistence/migrations.js')
  const { createMemoryEngine } = await import('../server/src/memory/engine.js')
  const dbPath = join(extRoot, 'pre003.db')
  const adapter = openSqliteAdapter(dbPath)
  assert.equal(adapter.get('PRAGMA foreign_keys')?.foreign_keys, 1)

  // Create minimal base tables matching server/src/lib/db.js (users, projects, tasks, executions, agents)
  adapter.exec(`
    CREATE TABLE users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      email TEXT NOT NULL UNIQUE,
      password_hash TEXT NOT NULL,
      created_at INTEGER NOT NULL
    );
    CREATE TABLE api_tokens (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      token_hash TEXT NOT NULL UNIQUE,
      prefix TEXT NOT NULL,
      name TEXT,
      created_at INTEGER NOT NULL,
      last_used_at INTEGER
    );
    CREATE TABLE agents (id TEXT PRIMARY KEY);
    CREATE TABLE projects (
      id TEXT PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      objective TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );
    CREATE TABLE tasks (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      title TEXT NOT NULL,
      description TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );
    CREATE TABLE executions (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      task_id TEXT REFERENCES tasks(id) ON DELETE SET NULL,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );
  `)

  // Apply only 001 + 002 first
  const preMigrations = C1_MIGRATIONS.slice(0, 2)
  assert.deepEqual(runMigrations(adapter, preMigrations).applied, [
    '001_c1_roles_and_agent_memory',
    '002_c1_memory_engine',
  ])

  const now = Date.now()
  adapter.run(
    "INSERT INTO users (id, email, password_hash, role, created_at) VALUES (1, 'ana@marketai.local', 'h1', 'owner', ?)",
    [now],
  )
  adapter.run(
    "INSERT INTO users (id, email, password_hash, role, created_at) VALUES (2, 'bob@marketai.local', 'h2', 'operator', ?)",
    [now],
  )
  adapter.run(
    "INSERT INTO projects (id, user_id, name, objective, created_at, updated_at) VALUES ('proj-1', 1, 'Proj 1', 'Obj', ?, ?)",
    [now, now],
  )
  adapter.run(
    `INSERT INTO memory_entries (
      id, user_id, project_id, scope, lifecycle, title, content, tags_json,
      source_type, confidence, retention_policy, created_by_user_id, created_at, updated_at
    ) VALUES ('mem-valid', 1, 'proj-1', 'global', 'approved_decision', 'Regla Org', 'Contenido MarketAI', '[]', 'user', 0.95, 'indefinite', 1, ?, ?)`,
    [now, now],
  )
  adapter.run(
    `INSERT INTO memory_history (id, memory_id, user_id, action, actor_type, actor_id, reason, previous_json, next_json, created_at)
     VALUES ('hist-valid', 'mem-valid', 1, 'create', 'user', '1', 'Creada antes de 003', NULL, '{"title":"Regla Org"}', ?)`,
    [now],
  )

  // Simulate legacy orphan rows from before 003 (e.g. imported with FK disabled previously)
  adapter.exec('PRAGMA foreign_keys = OFF')
  adapter.run(
    `INSERT INTO memory_history (id, memory_id, user_id, action, actor_type, actor_id, reason, previous_json, next_json, created_at)
     VALUES ('hist-orphan-user', 'mem-deleted-legacy', 2, 'update', 'user', '2', 'Huérfano con usuario válido', '{"x":1}', '{"x":2}', ?)`,
    [now - 2000],
  )
  adapter.run(
    `INSERT INTO memory_history (id, memory_id, user_id, action, actor_type, actor_id, reason, previous_json, next_json, created_at)
     VALUES ('hist-orphan-unknown', 'mem-lost-99', 9999, 'delete', 'coordinator', 'coord-old', 'Huérfano sin memoria ni usuario', '{"a":"b"}', NULL, ?)`,
    [now - 3000],
  )
  adapter.exec('PRAGMA foreign_keys = ON')
  assert.equal(adapter.get('PRAGMA foreign_keys')?.foreign_keys, 1)

  // Apply Migration 003 with PRAGMA foreign_keys = ON active!
  const mig003 = runMigrations(adapter, C1_MIGRATIONS)
  assert.deepEqual(mig003.applied, ['003_c1_audit_and_org_isolation'])
  assert.equal(runMigrations(adapter, C1_MIGRATIONS).applied.length, 0)

  // Verify classified vs pending_classification rows + NO automatic 'marketai' assignment for unresolvable orphans
  const validHist = adapter.get("SELECT * FROM memory_history WHERE id = 'hist-valid'")
  assert.equal(validHist.classification_status, 'classified')
  assert.equal(validHist.memory_id, 'mem-valid')
  assert.equal(validHist.original_memory_id, 'mem-valid')
  assert.equal(validHist.organization_id, 'marketai')
  assert.equal(validHist.actor_email, 'ana@marketai.local')

  const orphanUserHist = adapter.get("SELECT * FROM memory_history WHERE id = 'hist-orphan-user'")
  assert.equal(orphanUserHist.classification_status, 'pending_classification')
  assert.equal(orphanUserHist.memory_id, null)
  assert.equal(orphanUserHist.original_memory_id, 'mem-deleted-legacy')
  assert.equal(orphanUserHist.organization_id, 'marketai')
  assert.equal(orphanUserHist.actor_email, 'bob@marketai.local')

  const orphanUnknownHist = adapter.get("SELECT * FROM memory_history WHERE id = 'hist-orphan-unknown'")
  assert.equal(orphanUnknownHist.classification_status, 'pending_classification')
  assert.equal(orphanUnknownHist.memory_id, null)
  assert.equal(orphanUnknownHist.original_memory_id, 'mem-lost-99')
  assert.equal(orphanUnknownHist.organization_id, null)
  assert.equal(orphanUnknownHist.user_id, 9999)
  assert.equal(orphanUnknownHist.actor_id, 'coord-old')
  assert.equal(orphanUnknownHist.reason, 'Huérfano sin memoria ni usuario')
  assert.equal(orphanUnknownHist.previous_json, '{"a":"b"}')

  // B) Immutability triggers, compiled actor_type CHECK & strict insert checks
  const histDdl = adapter.get("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'memory_history'")?.sql || ''
  assert.match(histDdl, /actor_type\s+TEXT\s+NOT\s+NULL\s+CHECK\s*\(\s*actor_type\s+IN\s*\(\s*'user'\s*,\s*'agent'\s*,\s*'coordinator'\s*,\s*'system'\s*\)\s*\)/i)

  assert.throws(() => {
    adapter.run("UPDATE memory_history SET reason = 'alterado' WHERE id = 'hist-valid'")
  }, /immutable/i)
  assert.throws(() => {
    adapter.run("DELETE FROM memory_history WHERE id = 'hist-valid'")
  }, /immutable/i)
  assert.throws(() => {
    adapter.run(
      `INSERT INTO memory_history (id, memory_id, original_memory_id, user_id, organization_id, classification_status, action, actor_type, actor_id, created_at)
       VALUES ('bad-actor', 'mem-valid', 'mem-valid', 1, 'marketai', 'classified', 'create', 'hacker', '1', ?)`,
      [now],
    )
  }, /Invalid memory_history actor_type|CHECK constraint failed/i)
  assert.throws(() => {
    adapter.run(
      `INSERT INTO memory_history (id, memory_id, original_memory_id, user_id, organization_id, classification_status, action, actor_type, actor_id, created_at)
       VALUES ('bad-pending', NULL, 'mem-lost', NULL, NULL, 'pending_classification', 'create', 'system', 'sys', ?)`,
      [now],
    )
  }, /must be classified/i)
  assert.throws(() => {
    adapter.run(
      `INSERT INTO memory_history (id, memory_id, original_memory_id, user_id, organization_id, classification_status, action, actor_type, actor_id, created_at)
       VALUES ('bad-user', 'mem-valid', 'mem-valid', 8888, 'marketai', 'classified', 'update', 'user', '8888', ?)`,
      [now],
    )
  }, /(?:active|existing) user in the same organization/i)

  // C) Real cascades: direct DELETE on memory_entries AND cascade DELETE FROM users fail (ON DELETE RESTRICT);
  // DELETE FROM projects sets project_id=NULL without deleting memory_entries or memory_history!
  assert.throws(() => {
    adapter.run("DELETE FROM memory_entries WHERE id = 'mem-valid'")
  }, /FOREIGN KEY constraint failed/i)
  assert.throws(() => {
    adapter.run('DELETE FROM users WHERE id = 1')
  }, /FOREIGN KEY constraint failed/i)

  const engine = createMemoryEngine(adapter)
  const projMem = engine.createMemory({
    userId: 1,
    organizationId: 'marketai',
    projectId: 'proj-1',
    scope: 'project',
    lifecycle: 'operational',
    title: 'Memoria ligada a proyecto',
    content: 'Debe sobrevivir aunque se elimine el proyecto.',
  })
  adapter.run("DELETE FROM projects WHERE id = 'proj-1'")
  const projMemAfter = adapter.get('SELECT * FROM memory_entries WHERE id = ?', [projMem.id])
  assert.ok(projMemAfter)
  assert.equal(projMemAfter.project_id, null)
  const projHistAfter = adapter.query('SELECT * FROM memory_history WHERE memory_id = ?', [projMem.id])
  assert.equal(projHistAfter.length, 1)

  // D) User Bob updates Ana's global memory; even if Bob's row were removed externally in SQL, Bob's audit row stays immutable & non-NULL
  const updatedByBob = engine.updateMemory({
    userId: 2,
    organizationId: 'marketai',
    memoryId: 'mem-valid',
    patch: { tags: ['audit-kept'] },
    actorType: 'user',
    actorId: '2',
    reason: 'Edición por Bob',
  })
  assert.ok(updatedByBob)
  adapter.run('DELETE FROM users WHERE id = 2') // Bob owns no memory_entries rows; no UPDATE/SET NULL fires on memory_history!
  const bobAuditRow = adapter.get(
    "SELECT user_id, actor_id, actor_email FROM memory_history WHERE memory_id = 'mem-valid' AND action = 'update'",
  )
  assert.equal(bobAuditRow.user_id, 2)
  assert.equal(bobAuditRow.actor_id, '2')
  assert.equal(bobAuditRow.actor_email, 'bob@marketai.local')

  // E) Transactional rollback under active triggers works cleanly without firing no_delete
  assert.throws(() => {
    adapter.transaction((tx) => {
      engine.createMemory({
        userId: 1,
        organizationId: 'marketai',
        scope: 'global',
        lifecycle: 'working',
        title: 'Rollback test',
        content: 'Debe revertirse atómicamente',
      })
      throw new Error('simulated failure after history insert')
    })
  }, /simulated failure/)
  assert.equal(adapter.get("SELECT COUNT(*) AS c FROM memory_entries WHERE title = 'Rollback test'")?.c, 0)

  // F) Traceable soft delete + organizational isolation (marketai vs otra-org) + private isolation
  adapter.run(
    "INSERT INTO users (id, email, password_hash, role, organization_id, status, created_at) VALUES (3, 'carla@marketai.local', 'h3', 'operator', 'marketai', 'active', ?)",
    [now],
  )
  adapter.run(
    "INSERT INTO users (id, email, password_hash, role, organization_id, status, created_at) VALUES (4, 'david@otra.local', 'h4', 'owner', 'otra-org', 'active', ?)",
    [now],
  )

  const anaPrivate = engine.createMemory({
    userId: 1,
    scope: 'agent',
    agentId: 'coder',
    lifecycle: 'working',
    title: 'Secreto privado de Ana',
    content: 'Solo Ana puede ver esta nota privada.',
  })

  // Carla (same org 'marketai') sees Ana's global memory, does NOT see Ana's private memory or pending_classification orphans
  const carlaList = engine.listMemories({ userId: 3, organizationId: 'marketai' })
  assert.equal(carlaList.some((m) => m.id === 'mem-valid'), true)
  assert.equal(carlaList.some((m) => m.id === anaPrivate.id), false)
  const carlaSearch = engine.searchMemories({ userId: 3, organizationId: 'marketai', query: 'MarketAI Huérfano' })
  assert.equal(carlaSearch.some((m) => m.id === 'mem-valid'), true)
  assert.equal(carlaSearch.some((m) => m.id === anaPrivate.id), false)

  // David (different org 'otra-org') does NOT see 'marketai' global memories
  const davidList = engine.listMemories({ userId: 4, organizationId: 'otra-org' })
  assert.equal(davidList.length, 0)
  assert.equal(engine.getMemoryWithHistory(4, 'mem-valid', { organizationId: 'otra-org' }), null)

  // Soft delete preserves row + adds 'delete' audit event; hidden normally, visible with includeDeleted=true
  const softOk = engine.deleteMemory({
    userId: 1,
    organizationId: 'marketai',
    memoryId: projMem.id,
    reason: 'Prueba de baja lógica',
  })
  assert.equal(softOk, true)
  assert.equal(engine.getMemoryWithHistory(1, projMem.id), null)
  assert.equal(engine.searchMemories({ userId: 1, query: 'sobrevivir' }).some((m) => m.id === projMem.id), false)
  const deletedAudit = engine.getMemoryWithHistory(1, projMem.id, { includeDeleted: true })
  assert.ok(deletedAudit)
  assert.ok(deletedAudit.memory.deleted_at)
  assert.equal(deletedAudit.memory.deleted_by_user_id, 1)
  assert.equal(deletedAudit.history[0].action, 'delete')
  assert.equal(deletedAudit.history[0].reason, 'Prueba de baja lógica')

  // Double soft delete returns false and never duplicates 'delete' history events
  assert.equal(engine.deleteMemory({ userId: 1, organizationId: 'marketai', memoryId: projMem.id }), false)
  assert.equal(
    adapter.query("SELECT * FROM memory_history WHERE memory_id = ? AND action = 'delete'", [projMem.id]).length,
    1,
  )

  adapter.close()
})

test('C1 Etapa 1 cierre: HTTP baja lógica, rollback 003, cascadas completas, referencias cruzadas, usuarios disabled, coordinator y sweep por org', async (t) => {
  const extRoot = mkdtempSync(join(tmpdir(), 'freetok-etapa1-cierre-'))
  const dataDir = join(extRoot, 'http-data')
  const workDir = join(extRoot, 'http-ws')
  let srv = null

  t.after(async () => {
    await stopServer(srv?.child)
    rmSync(extRoot, { recursive: true, force: true })
  })

  // 1) Simulated mid-migration 003 failure rolls back cleanly without leaving memory_history_v3 or partial schema
  const { C1_MIGRATIONS } = await import('../server/src/persistence/migrations.js')
  const { createMemoryEngine } = await import('../server/src/memory/engine.js')
  const { MemoryRepository } = await import('../server/src/memory/repository.js')

  const rollbackDb = openSqliteAdapter(join(extRoot, 'rollback003.db'))
  rollbackDb.exec(`
    CREATE TABLE users (id INTEGER PRIMARY KEY AUTOINCREMENT, email TEXT NOT NULL UNIQUE, password_hash TEXT NOT NULL, created_at INTEGER NOT NULL);
    CREATE TABLE api_tokens (id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, token_hash TEXT NOT NULL UNIQUE, prefix TEXT NOT NULL, name TEXT, created_at INTEGER NOT NULL, last_used_at INTEGER);
    CREATE TABLE agents (id TEXT PRIMARY KEY);
    CREATE TABLE projects (id TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, name TEXT NOT NULL, objective TEXT NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
    CREATE TABLE tasks (id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, title TEXT NOT NULL, description TEXT NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
    CREATE TABLE executions (id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE, task_id TEXT REFERENCES tasks(id) ON DELETE SET NULL, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
  `)
  runMigrations(rollbackDb, C1_MIGRATIONS.slice(0, 2))
  const now = Date.now()
  rollbackDb.run("INSERT INTO users (id, email, password_hash, role, created_at) VALUES (1, 'ana@marketai.local', 'h', 'owner', ?)", [now])
  rollbackDb.run("INSERT INTO memory_entries (id, user_id, scope, lifecycle, title, content, tags_json, source_type, confidence, retention_policy, created_at, updated_at) VALUES ('m-pre', 1, 'global', 'working', 'Pre', 'Contenido', '[]', 'user', 0.9, 'indefinite', ?, ?)", [now, now])
  rollbackDb.run("INSERT INTO memory_history (id, memory_id, user_id, action, actor_type, actor_id, created_at) VALUES ('h-pre', 'm-pre', 1, 'create', 'user', '1', ?)", [now])

  const failing003 = {
    ...C1_MIGRATIONS[2],
    up(tx) {
      C1_MIGRATIONS[2].up(tx)
      throw new Error('simulated crash mid-migration 003')
    },
  }
  assert.throws(() => runMigrations(rollbackDb, [...C1_MIGRATIONS.slice(0, 2), failing003]), /simulated crash mid-migration 003/)
  assert.equal(listAppliedMigrations(rollbackDb).some((m) => m.version === '003_c1_audit_and_org_isolation'), false)
  assert.equal(rollbackDb.get("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'memory_history_v3'"), null)
  assert.equal(rollbackDb.get("SELECT COUNT(*) AS c FROM memory_history WHERE id = 'h-pre'")?.c, 1)
  assert.equal(rollbackDb.pragma('table_info(memory_history)').some((c) => c.name === 'classification_status'), false)

  // Re-run genuine 003 succeeds cleanly after rollback
  assert.deepEqual(runMigrations(rollbackDb, C1_MIGRATIONS).applied, ['003_c1_audit_and_org_isolation'])
  rollbackDb.close()

  // 2) Full cascades (projects -> tasks -> executions -> memory_entries; users -> projects/memories),
  // cross-org references, scope invariants, disabled user trigger, coordinator actor_type, stats & org-isolated sweep
  const adapter = openSqliteAdapter(join(extRoot, 'full.db'))
  adapter.exec(`
    CREATE TABLE users (id INTEGER PRIMARY KEY AUTOINCREMENT, email TEXT NOT NULL UNIQUE, password_hash TEXT NOT NULL, created_at INTEGER NOT NULL);
    CREATE TABLE api_tokens (id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, token_hash TEXT NOT NULL UNIQUE, prefix TEXT NOT NULL, name TEXT, created_at INTEGER NOT NULL, last_used_at INTEGER);
    CREATE TABLE agents (id TEXT PRIMARY KEY);
    CREATE TABLE projects (id TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, name TEXT NOT NULL, objective TEXT NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
    CREATE TABLE tasks (id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, title TEXT NOT NULL, description TEXT NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
    CREATE TABLE executions (id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE, task_id TEXT REFERENCES tasks(id) ON DELETE SET NULL, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
  `)
  runMigrations(adapter, C1_MIGRATIONS)

  adapter.run("INSERT INTO users (id, email, password_hash, role, organization_id, status, created_at) VALUES (1, 'owner@marketai.local', 'h1', 'owner', 'marketai', 'active', ?)", [now])
  adapter.run("INSERT INTO users (id, email, password_hash, role, organization_id, status, created_at) VALUES (2, 'disabled@marketai.local', 'h2', 'operator', 'marketai', 'disabled', ?)", [now])
  adapter.run("INSERT INTO users (id, email, password_hash, role, organization_id, status, created_at) VALUES (3, 'ext@otra.local', 'h3', 'owner', 'otra-org', 'active', ?)", [now])

  adapter.run("INSERT INTO projects (id, user_id, name, objective, created_at, updated_at) VALUES ('p-mkt', 1, 'Mkt', 'Obj', ?, ?)", [now, now])
  adapter.run("INSERT INTO tasks (id, project_id, user_id, title, description, created_at, updated_at) VALUES ('t-mkt', 'p-mkt', 1, 'Task', 'Desc', ?, ?)", [now, now])
  adapter.run("INSERT INTO executions (id, project_id, task_id, user_id, created_at, updated_at) VALUES ('e-mkt', 'p-mkt', 't-mkt', 1, ?, ?)", [now, now])

  adapter.run("INSERT INTO projects (id, user_id, name, objective, created_at, updated_at) VALUES ('p-otra', 3, 'Otra', 'Obj', ?, ?)", [now, now])
  adapter.run("INSERT INTO tasks (id, project_id, user_id, title, description, created_at, updated_at) VALUES ('t-otra', 'p-otra', 3, 'Task O', 'Desc', ?, ?)", [now, now])
  adapter.run("INSERT INTO executions (id, project_id, task_id, user_id, created_at, updated_at) VALUES ('e-otra', 'p-otra', 't-otra', 3, ?, ?)", [now, now])

  const engine = createMemoryEngine(adapter)
  const repo = new MemoryRepository(adapter)

  // Valid actor_type = 'coordinator'
  const coordMem = engine.createMemory({
    userId: 1,
    organizationId: 'marketai',
    scope: 'task',
    projectId: 'p-mkt',
    taskId: 't-mkt',
    executionId: 'e-mkt',
    lifecycle: 'operational',
    title: 'Decisión de tarea por Coordinator',
    content: 'Memoria vinculada a proyecto/tarea/ejecución.',
    sourceType: 'coordinator',
    actorType: 'coordinator',
    actorId: 'coordinator',
  })
  const coordHist = adapter.get('SELECT actor_type, actor_id, organization_id FROM memory_history WHERE memory_id = ?', [coordMem.id])
  assert.equal(coordHist.actor_type, 'coordinator')
  assert.equal(coordHist.actor_id, 'coordinator')
  assert.equal(coordHist.organization_id, 'marketai')

  // Reject cross-org/foreign project_id, task_id, execution_id, superseded_by
  const otraMem = engine.createMemory({
    userId: 3,
    organizationId: 'otra-org',
    scope: 'global',
    lifecycle: 'operational',
    title: 'Global otra org',
    content: 'Aislada en otra-org.',
  })
  assert.throws(() => engine.createMemory({ userId: 1, scope: 'project', projectId: 'p-otra', title: 'X', content: 'Y' }), /project_id inválido/)
  assert.throws(() => engine.createMemory({ userId: 1, scope: 'task', projectId: 'p-mkt', taskId: 't-otra', title: 'X', content: 'Y' }), /task_id inválido/)
  assert.throws(() => engine.createMemory({ userId: 1, scope: 'global', executionId: 'e-otra', title: 'X', content: 'Y' }), /execution_id inválido/)
  assert.throws(() => engine.updateMemory({ userId: 1, memoryId: coordMem.id, patch: { superseded_by: otraMem.id } }), /superseded_by inválido/)
  assert.throws(() => engine.updateMemory({ userId: 1, memoryId: coordMem.id, patch: { superseded_by: coordMem.id } }), /sí misma/)

  // Reject scope update leaving required reference null + allowlist in MemoryRepository.updateEntry
  const gMem = engine.createMemory({ userId: 1, scope: 'global', lifecycle: 'working', title: 'Global base', content: 'Cuerpo' })
  assert.throws(() => engine.updateMemory({ userId: 1, memoryId: gMem.id, patch: { scope: 'project' } }), /requieren "project_id"/)
  assert.throws(() => engine.updateMemory({ userId: 1, memoryId: gMem.id, patch: { scope: 'task' } }), /requieren "task_id"/)
  assert.throws(() => {
    repo.transaction((tx) => repo.updateEntry(tx, gMem.id, { userId: 1, organizationId: 'marketai' }, { organization_id: 'otra-org' }))
  }, /not updatable/)

  // Reject disabled user in engine AND in SQLite trigger trg_memory_history_strict_insert
  assert.throws(() => engine.createMemory({ userId: 2, scope: 'global', title: 'Dis', content: 'Blocked' }), /desactivada/i)
  assert.throws(() => {
    adapter.run(
      `INSERT INTO memory_history (id, memory_id, original_memory_id, user_id, organization_id, classification_status, action, actor_type, actor_id, created_at)
       VALUES ('hist-dis', ?, ?, 2, 'marketai', 'classified', 'update', 'user', '2', ?)`,
      [gMem.id, gMem.id, now],
    )
  }, /active user in the same organization/i)

  // Real cascade: DELETE FROM users (who owns project/task/execution/memory with history) fails atomically;
  // DELETE FROM projects cascades tasks & executions while preserving memory_entries (refs -> NULL) and memory_history!
  assert.throws(() => adapter.run('DELETE FROM users WHERE id = 1'), /FOREIGN KEY constraint failed/i)
  adapter.run("DELETE FROM projects WHERE id = 'p-mkt'")
  assert.equal(adapter.get("SELECT COUNT(*) AS c FROM tasks WHERE id = 't-mkt'")?.c, 0)
  assert.equal(adapter.get("SELECT COUNT(*) AS c FROM executions WHERE id = 'e-mkt'")?.c, 0)
  const coordMemAfterProjDel = adapter.get('SELECT project_id, task_id, execution_id FROM memory_entries WHERE id = ?', [coordMem.id])
  assert.equal(coordMemAfterProjDel.project_id, null)
  assert.equal(coordMemAfterProjDel.task_id, null)
  assert.equal(coordMemAfterProjDel.execution_id, null)
  assert.equal(adapter.query('SELECT * FROM memory_history WHERE memory_id = ?', [coordMem.id]).length, 1)

  // Stats (both active rows and expired_pending_sweep) exclude soft-deleted memories; org-isolated sweep ignores other org & deleted memories
  const activeToDel = engine.createMemory({ userId: 1, scope: 'global', lifecycle: 'working', title: 'Active To Del', content: '0' })
  const expMkt = engine.createMemory({ userId: 1, scope: 'global', lifecycle: 'ephemeral', retentionPolicy: 'session', title: 'Exp Mkt', content: '1' })
  const expMktDeleted = engine.createMemory({ userId: 1, scope: 'global', lifecycle: 'ephemeral', retentionPolicy: 'session', title: 'Exp Mkt Del', content: '2' })
  const expOtra = engine.createMemory({ userId: 3, scope: 'global', lifecycle: 'ephemeral', retentionPolicy: 'session', title: 'Exp Otra', content: '3' })
  adapter.run('UPDATE memory_entries SET expires_at = ? WHERE id IN (?, ?, ?)', [now - 5000, expMkt.id, expMktDeleted.id, expOtra.id])

  const statsBeforeActive = engine.stats(1, 'marketai').rows.reduce((s, r) => s + r.count, 0)
  assert.equal(engine.deleteMemory({ userId: 1, memoryId: activeToDel.id }), true)
  assert.equal(engine.stats(1, 'marketai').rows.reduce((s, r) => s + r.count, 0), statsBeforeActive - 1)

  const pendingBeforeDel = engine.stats(1, 'marketai').expired_pending_sweep
  assert.equal(pendingBeforeDel, 2)
  assert.equal(engine.deleteMemory({ userId: 1, memoryId: expMktDeleted.id }), true)
  assert.equal(engine.stats(1, 'marketai').expired_pending_sweep, 1)

  const sweepMkt = engine.sweepExpiredMemories(1, { organizationId: 'marketai' })
  assert.deepEqual(sweepMkt.ids, [expMkt.id]) // does NOT sweep expMktDeleted or expOtra
  assert.equal(adapter.get('SELECT lifecycle FROM memory_entries WHERE id = ?', [expOtra.id]).lifecycle, 'ephemeral')
  assert.equal(adapter.query("SELECT * FROM memory_history WHERE memory_id = ? AND action = 'expire'", [expMktDeleted.id]).length, 0)

  adapter.close()

  // 3) Full HTTP flow for soft delete + ?include_deleted=1 audit recovery + stats + double DELETE 404
  const port = 3400 + Math.floor(Math.random() * 400)
  srv = await startServer({
    port,
    dataDir,
    extraEnv: { FREETOK_ALLOW_REGISTRATION: 'true', FREETOK_WORKSPACE_ROOT: workDir },
  })
  const reg = await fetch(`${srv.baseUrl}/api/auth/register`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email: 'http-audit@marketai.local', password: 'PasswordSeguro123!' }),
  })
  assert.equal(reg.status, 201)
  const cookie = cookieFrom(reg)

  const created = await (await fetch(`${srv.baseUrl}/api/memory`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie },
    body: JSON.stringify({ title: 'HTTP Audit Mem', content: 'Para probar baja lógica HTTP', scope: 'global', lifecycle: 'operational' }),
  })).json()
  const memId = created.entry.id

  const beforeList = await (await fetch(`${srv.baseUrl}/api/memory`, { headers: { cookie } })).json()
  assert.equal(beforeList.entries.some((e) => e.id === memId), true)
  const countBefore = beforeList.stats.rows.reduce((s, r) => s + r.count, 0)

  const del1 = await fetch(`${srv.baseUrl}/api/memory/${memId}`, {
    method: 'DELETE',
    headers: { 'content-type': 'application/json', cookie },
    body: JSON.stringify({ reason: 'Baja HTTP auditable' }),
  })
  assert.equal(del1.status, 200)
  assert.equal((await del1.json()).soft_deleted, true)

  const del2 = await fetch(`${srv.baseUrl}/api/memory/${memId}`, { method: 'DELETE', headers: { cookie } })
  assert.equal(del2.status, 404)

  const afterList = await (await fetch(`${srv.baseUrl}/api/memory`, { headers: { cookie } })).json()
  assert.equal(afterList.entries.some((e) => e.id === memId), false)
  assert.equal(afterList.stats.rows.reduce((s, r) => s + r.count, 0), countBefore - 1)

  assert.equal((await fetch(`${srv.baseUrl}/api/memory/${memId}`, { headers: { cookie } })).status, 404)
  const auditRes = await fetch(`${srv.baseUrl}/api/memory/${memId}?include_deleted=1`, { headers: { cookie } })
  assert.equal(auditRes.status, 200)
  const auditJson = await auditRes.json()
  assert.ok(auditJson.memory.deleted_at)
  assert.equal(auditJson.history.filter((h) => h.action === 'delete').length, 1)
  assert.equal(auditJson.history[0].reason, 'Baja HTTP auditable')
})

test('Etapa 2 - Roles, permisos, scoping de tokens, ciclo de vida de usuario y redacción de secretos', async (t) => {
  // 1) Verificación unitaria de redacción recursiva de secretos
  const rawSensitiveObj = {
    apiKey: 'sk-secret-key-123',
    token: 'jwt.token.val',
    nested: {
      client_secret: 'super_secret',
      auth_header: 'Bearer xyz',
      normal_field: 'public_value',
      count: 42,
    },
    list: [
      { password: 'p@ssword', name: 'agent1' },
      { label: 'clean_item', id: 99 },
    ],
  }
  const redactedObj = redactSensitiveData(rawSensitiveObj)
  assert.equal(redactedObj.apiKey, '[REDACTED]')
  assert.equal(redactedObj.token, '[REDACTED]')
  assert.equal(redactedObj.nested.client_secret, '[REDACTED]')
  assert.equal(redactedObj.nested.auth_header, '[REDACTED]')
  assert.equal(redactedObj.nested.normal_field, 'public_value')
  assert.equal(redactedObj.nested.count, 42)
  assert.equal(redactedObj.list[0].password, '[REDACTED]')
  assert.equal(redactedObj.list[0].name, 'agent1')
  assert.equal(redactedObj.list[1].label, 'clean_item')

  // 2) Entorno aislado fuera de /app/applet
  const dataDir = mkdtempSync(join(tmpdir(), 'freetok-stage2-data-'))
  const workDir = mkdtempSync(join(tmpdir(), 'freetok-stage2-work-'))
  let srv = null

  t.after(async () => {
    if (srv?.child) await stopServer(srv.child)
    try { rmSync(dataDir, { recursive: true, force: true }) } catch { /* ignore */ }
    try { rmSync(workDir, { recursive: true, force: true }) } catch { /* ignore */ }
  })

  const port = 3800 + Math.floor(Math.random() * 400)
  srv = await startServer({
    port,
    dataDir,
    extraEnv: {
      FREETOK_ALLOW_REGISTRATION: 'true',
      FREETOK_WORKSPACE_ROOT: workDir,
    },
  })

  // 3) Registro de usuarios: owner, operator, viewer
  const regOwner = await fetch(`${srv.baseUrl}/api/auth/register`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email: 'owner@marketai.local', password: 'OwnerPassword123!' }),
  })
  assert.equal(regOwner.status, 201)
  const ownerCookie = cookieFrom(regOwner)
  const ownerJson = await regOwner.json()
  assert.equal(ownerJson.user.role, 'owner')
  const ownerId = ownerJson.user.id

  const regOperator = await fetch(`${srv.baseUrl}/api/auth/register`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email: 'operator@marketai.local', password: 'OperatorPassword123!' }),
  })
  assert.equal(regOperator.status, 201)
  const operatorCookie = cookieFrom(regOperator)
  const operatorJson = await regOperator.json()
  const operatorId = operatorJson.user.id

  const regViewer = await fetch(`${srv.baseUrl}/api/auth/register`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email: 'viewer@marketai.local', password: 'ViewerPassword123!' }),
  })
  assert.equal(regViewer.status, 201)
  const viewerCookie = cookieFrom(regViewer)
  const viewerJson = await regViewer.json()
  const viewerId = viewerJson.user.id

  // Asignar roles con el owner
  const roleOpRes = await fetch(`${srv.baseUrl}/api/auth/users/${operatorId}/role`, {
    method: 'PATCH',
    headers: { 'content-type': 'application/json', cookie: ownerCookie },
    body: JSON.stringify({ role: 'operator' }),
  })
  assert.equal(roleOpRes.status, 200)

  const roleViewRes = await fetch(`${srv.baseUrl}/api/auth/users/${viewerId}/role`, {
    method: 'PATCH',
    headers: { 'content-type': 'application/json', cookie: ownerCookie },
    body: JSON.stringify({ role: 'viewer' }),
  })
  assert.equal(roleViewRes.status, 200)

  // 4) Control de permisos del rol VIEWER
  // a) Chat: lectura permitida, mutación denegada (403)
  const viewerGetChat = await fetch(`${srv.baseUrl}/api/chat/conversations`, { headers: { cookie: viewerCookie } })
  assert.equal(viewerGetChat.status, 200)

  const viewerPostChat = await fetch(`${srv.baseUrl}/api/chat/conversations`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie: viewerCookie },
    body: JSON.stringify({ title: 'Chat No Permitido' }),
  })
  assert.equal(viewerPostChat.status, 403)
  assert.equal((await viewerPostChat.json()).error.type, 'forbidden')

  // b) Discovery: lectura permitida, sondeo denegado (403)
  const viewerGetDisc = await fetch(`${srv.baseUrl}/api/discovery/history`, { headers: { cookie: viewerCookie } })
  assert.equal(viewerGetDisc.status, 200)

  const viewerPostDisc = await fetch(`${srv.baseUrl}/api/discovery/probe`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie: viewerCookie },
  })
  assert.equal(viewerPostDisc.status, 403)
  assert.equal((await viewerPostDisc.json()).error.type, 'forbidden')

  // c) Integraciones: acceso denegado a inspección de filesystem del host (403)
  const viewerGetInteg = await fetch(`${srv.baseUrl}/api/integrations/opencode-ecc`, { headers: { cookie: viewerCookie } })
  assert.equal(viewerGetInteg.status, 403)
  assert.equal((await viewerGetInteg.json()).error.type, 'forbidden')

  // d) Completions: denegado para viewer (403)
  const viewerCompletion = await fetch(`${srv.baseUrl}/v1/chat/completions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie: viewerCookie },
    body: JSON.stringify({ model: 'auto', messages: [{ role: 'user', content: 'Hola' }] }),
  })
  assert.equal(viewerCompletion.status, 403)
  assert.equal((await viewerCompletion.json()).error.type, 'forbidden')

  // e) Catálogo de modelos y cuota accesibles para viewer
  const viewerModels = await fetch(`${srv.baseUrl}/v1/models`, { headers: { cookie: viewerCookie } })
  assert.equal(viewerModels.status, 200)
  const viewerQuota = await fetch(`${srv.baseUrl}/api/usage/quota`, { headers: { cookie: viewerCookie } })
  assert.equal(viewerQuota.status, 200)

  // 5) Control de permisos del rol OPERATOR
  // a) Agentes integrados (builtin): operator bloqueado para modificar o resetear
  const opPatchBuiltin = await fetch(`${srv.baseUrl}/api/agents/coordinator`, {
    method: 'PATCH',
    headers: { 'content-type': 'application/json', cookie: operatorCookie },
    body: JSON.stringify({ name: 'Coordinator Hackeado' }),
  })
  assert.equal(opPatchBuiltin.status, 403)
  assert.equal((await opPatchBuiltin.json()).error.type, 'forbidden')

  const opResetBuiltin = await fetch(`${srv.baseUrl}/api/agents/coordinator/reset`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie: operatorCookie },
  })
  assert.equal(opResetBuiltin.status, 403)
  assert.equal((await opResetBuiltin.json()).error.type, 'forbidden')

  // Operator SÍ puede crear y modificar sus propios agentes custom
  const opCreateAgent = await fetch(`${srv.baseUrl}/api/agents`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie: operatorCookie },
    body: JSON.stringify({
      name: 'Custom Marketing Agent',
      role: 'Especialista de campañas',
      system_prompt: 'Sos un agente de marketing de MarketAI.',
    }),
  })
  assert.equal(opCreateAgent.status, 201)
  const opAgentJson = await opCreateAgent.json()
  assert.equal(opAgentJson.agent.source, 'custom')

  // b) Memoria global: operator bloqueado para crear, editar, marcar obsoleta o eliminar
  const opCreateGlobalMem = await fetch(`${srv.baseUrl}/api/memory`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie: operatorCookie },
    body: JSON.stringify({
      title: 'Memoria Global No Autorizada',
      content: 'Contenido global que un operador no debe crear',
      scope: 'global',
    }),
  })
  assert.equal(opCreateGlobalMem.status, 403)
  assert.equal((await opCreateGlobalMem.json()).error.type, 'forbidden')

  // Owner crea una memoria global legítima
  const ownerCreateGlobal = await fetch(`${srv.baseUrl}/api/memory`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie: ownerCookie },
    body: JSON.stringify({
      title: 'Política Global de MarketAI',
      content: 'Norma institucional aprobada por dirección.',
      scope: 'global',
    }),
  })
  assert.equal(ownerCreateGlobal.status, 201)
  const globalMem = (await ownerCreateGlobal.json()).entry
  const globalMemId = globalMem.id

  // Operator intenta modificar memoria global existente
  const opPatchGlobal = await fetch(`${srv.baseUrl}/api/memory/${globalMemId}`, {
    method: 'PATCH',
    headers: { 'content-type': 'application/json', cookie: operatorCookie },
    body: JSON.stringify({ title: 'Modificada por Operator' }),
  })
  assert.equal(opPatchGlobal.status, 403)
  assert.equal((await opPatchGlobal.json()).error.type, 'forbidden')

  // Operator intenta marcar como obsoleta la memoria global
  const opObsoleteGlobal = await fetch(`${srv.baseUrl}/api/memory/${globalMemId}/obsolete`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie: operatorCookie },
    body: JSON.stringify({ reason: 'Intento de operador' }),
  })
  assert.equal(opObsoleteGlobal.status, 403)
  assert.equal((await opObsoleteGlobal.json()).error.type, 'forbidden')

  // Operator intenta eliminar la memoria global
  const opDeleteGlobal = await fetch(`${srv.baseUrl}/api/memory/${globalMemId}`, {
    method: 'DELETE',
    headers: { 'content-type': 'application/json', cookie: operatorCookie },
    body: JSON.stringify({ reason: 'Intento de borrado' }),
  })
  assert.equal(opDeleteGlobal.status, 403)
  assert.equal((await opDeleteGlobal.json()).error.type, 'forbidden')

  // Operator crea proyecto y memoria de scope project (permitido)
  const opProjRes = await fetch(`${srv.baseUrl}/api/projects`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie: operatorCookie },
    body: JSON.stringify({
      name: 'Proyecto Operativo MarketAI',
      objective: 'Objetivo operativo del proyecto',
    }),
  })
  assert.equal(opProjRes.status, 201)
  const opProj = (await opProjRes.json()).project

  const opCreateProjMem = await fetch(`${srv.baseUrl}/api/memory`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie: operatorCookie },
    body: JSON.stringify({
      title: 'Memoria de Proyecto Operador',
      content: 'Documentación técnica del proyecto',
      scope: 'project',
      project_id: opProj.id,
    }),
  })
  assert.equal(opCreateProjMem.status, 201)

  // 6) Aprobaciones: decisión sobre memory_save con scope global
  // Simular una solicitud de aprobación de memory_save con scope: 'global'
  // 6) Aprobaciones: decisión sobre memory_save con scope global
  // Simular una solicitud de aprobación de memory_save con scope: 'global'
  const approvalIdOp = 'appr_test_mem_global_op'
  const approvalIdOwner = 'appr_test_mem_global_owner'
  const adapter = openSqliteAdapter(join(dataDir, 'freetok.db'), { foreignKeys: true })
  adapter.run(`
    INSERT INTO approvals (id, user_id, execution_id, tool_name, category, risk_level, title, summary, payload_json, status, created_at)
    VALUES (?, ?, NULL, 'memory_save', 'memory', 'sensitive', 'Aprobar guardado global', 'Memoria de gobernanza', ?, 'pending', ?)
  `, [
    approvalIdOp,
    operatorId,
    JSON.stringify({ tool_name: 'memory_save', args: { title: 'Gobernanza', content: 'Regla global', scope: 'global' } }),
    Date.now(),
  ])
  adapter.run(`
    INSERT INTO approvals (id, user_id, execution_id, tool_name, category, risk_level, title, summary, payload_json, status, created_at)
    VALUES (?, ?, NULL, 'memory_save', 'memory', 'sensitive', 'Aprobar guardado global', 'Memoria de gobernanza', ?, 'pending', ?)
  `, [
    approvalIdOwner,
    ownerId,
    JSON.stringify({ tool_name: 'memory_save', args: { title: 'Gobernanza Owner', content: 'Regla institucional', scope: 'global' } }),
    Date.now(),
  ])
  adapter.close()

  // Operator no puede decidir aprobaciones de memoria global (403 forbidden)
  const opDecideGlobal = await fetch(`${srv.baseUrl}/api/approvals/${approvalIdOp}/decide`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie: operatorCookie },
    body: JSON.stringify({ decision: 'approved' }),
  })
  assert.equal(opDecideGlobal.status, 403)
  assert.equal((await opDecideGlobal.json()).error.type, 'forbidden')

  // Owner sí puede decidir sobre su memoria global (200)
  const ownerDecideGlobal = await fetch(`${srv.baseUrl}/api/approvals/${approvalIdOwner}/decide`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie: ownerCookie },
    body: JSON.stringify({ decision: 'approved', auto_resume: false }),
  })
  assert.equal(ownerDecideGlobal.status, 200)
  const ownerDecideJson = await ownerDecideGlobal.json()
  assert.ok(['approved', 'consumed'].includes(ownerDecideJson.approval.status))

  // 7) Scoping de API Tokens (full vs read_only)
  // Crear token de sólo lectura
  const roTokenRes = await fetch(`${srv.baseUrl}/api/tokens`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie: ownerCookie },
    body: JSON.stringify({ name: 'read-only-monitor', scope: 'read_only' }),
  })
  assert.equal(roTokenRes.status, 201)
  const roTokenData = await roTokenRes.json()
  assert.equal(roTokenData.scope, 'read_only')
  assert.deepEqual(roTokenData.scopes, ['read_only'])
  const roToken = roTokenData.token

  // Crear token con alcance completo (full)
  const fullTokenRes = await fetch(`${srv.baseUrl}/api/tokens`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie: ownerCookie },
    body: JSON.stringify({ name: 'full-admin', scope: 'full' }),
  })
  assert.equal(fullTokenRes.status, 201)
  const fullTokenData = await fullTokenRes.json()
  assert.equal(fullTokenData.scope, 'full')
  assert.deepEqual(fullTokenData.scopes, ['full'])
  const fullToken = fullTokenData.token

  // Listar tokens confirma el scope almacenado
  const listTokensRes = await fetch(`${srv.baseUrl}/api/tokens`, {
    headers: { cookie: ownerCookie },
  })
  assert.equal(listTokensRes.status, 200)
  const listedTokens = (await listTokensRes.json()).tokens
  const foundRo = listedTokens.find((t) => t.id === roTokenData.id)
  assert.equal(foundRo.scope, 'read_only')
  assert.deepEqual(foundRo.scopes, ['read_only'])

  // Token read_only puede leer catálogo y cuota
  const roModels = await fetch(`${srv.baseUrl}/v1/models`, {
    headers: { authorization: `Bearer ${roToken}` },
  })
  assert.equal(roModels.status, 200)

  // Token read_only es rechazado en /v1/chat/completions (403 forbidden)
  const roChat = await fetch(`${srv.baseUrl}/v1/chat/completions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${roToken}` },
    body: JSON.stringify({ model: 'auto', messages: [{ role: 'user', content: 'Prueba RO' }] }),
  })
  assert.equal(roChat.status, 403)
  assert.equal((await roChat.json()).error.type, 'forbidden')

  // 8) Ciclo de vida del usuario y desactivación de cuentas
  // Owner lista usuarios y verifica campos extendidos
  const listUsers = await (await fetch(`${srv.baseUrl}/api/auth/users`, { headers: { cookie: ownerCookie } })).json()
  const opUserInList = listUsers.users.find((u) => u.id === operatorId)
  assert.equal(opUserInList.status, 'active')
  assert.equal(opUserInList.organization_id, 'marketai')

  // Protección: Owner no puede auto-desactivarse
  const selfDeact = await fetch(`${srv.baseUrl}/api/auth/users/${ownerId}/status`, {
    method: 'PATCH',
    headers: { 'content-type': 'application/json', cookie: ownerCookie },
    body: JSON.stringify({ status: 'disabled' }),
  })
  assert.equal(selfDeact.status, 400)

  // Protección: No se puede quitar rol owner o desactivar al único propietario activo
  const soleOwnerDemote = await fetch(`${srv.baseUrl}/api/auth/users/${ownerId}/role`, {
    method: 'PATCH',
    headers: { 'content-type': 'application/json', cookie: ownerCookie },
    body: JSON.stringify({ role: 'operator' }),
  })
  assert.equal(soleOwnerDemote.status, 409)
  assert.equal((await soleOwnerDemote.json()).error.type, 'last_owner_protected')

  // Desactivación del usuario operador por parte del owner
  const deactRes = await fetch(`${srv.baseUrl}/api/auth/users/${operatorId}/status`, {
    method: 'PATCH',
    headers: { 'content-type': 'application/json', cookie: ownerCookie },
    body: JSON.stringify({ status: 'disabled' }),
  })
  assert.equal(deactRes.status, 200)
  const deactJson = await deactRes.json()
  assert.equal(deactJson.user.status, 'disabled')
  assert.ok(deactJson.user.disabled_at)
  assert.equal(deactJson.user.disabled_by_user_id, ownerId)

  // Sesión abierta del operador queda invalidada de inmediato
  const opInvalidSession = await fetch(`${srv.baseUrl}/api/auth/me`, { headers: { cookie: operatorCookie } })
  assert.equal(opInvalidSession.status, 401)

  // Intento de login del operador desactivado es rechazado con 403 account_disabled
  const opLoginBlocked = await fetch(`${srv.baseUrl}/api/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email: 'operator@marketai.local', password: 'OperatorPassword123!' }),
  })
  assert.equal(opLoginBlocked.status, 403)
  assert.equal((await opLoginBlocked.json()).error.type, 'account_disabled')

  // Reactivación del operador por parte del owner
  const reactRes = await fetch(`${srv.baseUrl}/api/auth/users/${operatorId}/status`, {
    method: 'PATCH',
    headers: { 'content-type': 'application/json', cookie: ownerCookie },
    body: JSON.stringify({ status: 'active' }),
  })
  assert.equal(reactRes.status, 200)
  assert.equal((await reactRes.json()).user.status, 'active')

  // Operador reactivado puede iniciar sesión con éxito
  const opLoginOk = await fetch(`${srv.baseUrl}/api/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email: 'operator@marketai.local', password: 'OperatorPassword123!' }),
  })
  assert.equal(opLoginOk.status, 200)
  const newOpCookie = cookieFrom(opLoginOk)
  const opMeAfterReact = await fetch(`${srv.baseUrl}/api/auth/me`, { headers: { cookie: newOpCookie } })
  assert.equal(opMeAfterReact.status, 200)
  assert.equal((await opMeAfterReact.json()).user.status, 'active')
})

test('Etapa 2 auditoría 2: normalizeRole estricto y validación estricta de scopes en API tokens', async (t) => {
  const unitDataDir = mkdtempSync(join(tmpdir(), 'freetok-audit2-unit-'))
  const dataDir = mkdtempSync(join(tmpdir(), 'freetok-audit2-data-'))
  const workDir = mkdtempSync(join(tmpdir(), 'freetok-audit2-work-'))
  const prevFreetokData = process.env.FREETOK_DATA
  let srv = null
  let unitDb = null

  t.after(async () => {
    if (srv?.child) await stopServer(srv.child)
    try { unitDb?.close?.() } catch { /* ignore */ }
    if (prevFreetokData === undefined) delete process.env.FREETOK_DATA
    else process.env.FREETOK_DATA = prevFreetokData
    try { rmSync(unitDataDir, { recursive: true, force: true }) } catch { /* ignore */ }
    try { rmSync(dataDir, { recursive: true, force: true }) } catch { /* ignore */ }
    try { rmSync(workDir, { recursive: true, force: true }) } catch { /* ignore */ }
  })

  // Importar auth.js apuntando FREETOK_DATA a un directorio temporal para no tocar /data real
  process.env.FREETOK_DATA = unitDataDir
  const { normalizeRole, requireRole, resolveTokenScope } = await import('../server/src/lib/auth.js')
  const dbMod = await import('../server/src/lib/db.js')
  unitDb = dbMod.db

  // 1) Pruebas unitarias de normalizeRole
  assert.equal(normalizeRole('owner'), 'owner')
  assert.equal(normalizeRole('operator'), 'operator')
  assert.equal(normalizeRole('viewer'), 'viewer')
  assert.equal(normalizeRole('  OWNER  '), 'owner')
  assert.equal(normalizeRole('unknown'), null)
  assert.equal(normalizeRole('superadmin'), null)
  assert.equal(normalizeRole(null), null)
  assert.equal(normalizeRole(''), null)
  assert.equal(normalizeRole('   '), null)
  assert.equal(normalizeRole(123), null)
  assert.equal(normalizeRole({ role: 'owner' }), null)
  assert.equal(normalizeRole(['owner']), null)
  assert.equal(normalizeRole(undefined), null)

  // requireRole rechaza cualquier rol desconocido/inválido sin elevar privilegios
  const guardAllValid = requireRole('owner', 'operator', 'viewer')
  for (const invalidRole of ['unknown', 'admin', null, '', 123, { role: 'owner' }]) {
    let statusCode = null
    let payload = null
    let nextCalled = false
    const resStub = {
      status(code) {
        statusCode = code
        return this
      },
      json(body) {
        payload = body
        return this
      },
    }
    guardAllValid({ user: { id: 1, role: invalidRole, status: 'active' } }, resStub, () => {
      nextCalled = true
    })
    assert.equal(nextCalled, false, `rol inválido ${String(invalidRole)} no debe pasar requireRole`)
    assert.equal(statusCode, 403)
    assert.equal(payload?.error?.type, 'forbidden')
  }

  // 2) Pruebas unitarias de resolveTokenScope
  assert.deepEqual(resolveTokenScope('["full"]'), { valid: true, scope: 'full', scopes: ['full'], legacy: false })
  assert.deepEqual(resolveTokenScope('["read_only"]'), { valid: true, scope: 'read_only', scopes: ['read_only'], legacy: false })
  assert.deepEqual(resolveTokenScope(null), { valid: true, scope: 'full', scopes: ['full'], legacy: true })
  assert.equal(resolveTokenScope('{malformed-json').valid, false)
  assert.equal(resolveTokenScope('').valid, false)
  assert.equal(resolveTokenScope('[]').valid, false)
  assert.equal(resolveTokenScope('"full"').valid, false)
  assert.equal(resolveTokenScope('{}').valid, false)
  assert.equal(resolveTokenScope('["admin"]').valid, false)
  assert.equal(resolveTokenScope('["full", "admin"]').valid, false)
  assert.equal(resolveTokenScope('["full", "read_only"]').valid, false)

  // 3) Pruebas HTTP end-to-end contra servidor real aislado
  const port = 4200 + Math.floor(Math.random() * 400)
  srv = await startServer({
    port,
    dataDir,
    extraEnv: {
      FREETOK_ALLOW_REGISTRATION: 'true',
      FREETOK_WORKSPACE_ROOT: workDir,
    },
  })

  const regOwner = await fetch(`${srv.baseUrl}/api/auth/register`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email: 'audit-owner@marketai.local', password: 'OwnerPassword123!' }),
  })
  assert.equal(regOwner.status, 201)
  const ownerCookie = cookieFrom(regOwner)
  const ownerId = (await regOwner.json()).user.id

  const regViewer = await fetch(`${srv.baseUrl}/api/auth/register`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email: 'audit-viewer@marketai.local', password: 'ViewerPassword123!' }),
  })
  assert.equal(regViewer.status, 201)
  const viewerCookie = cookieFrom(regViewer)
  const viewerId = (await regViewer.json()).user.id

  await fetch(`${srv.baseUrl}/api/auth/users/${viewerId}/role`, {
    method: 'PATCH',
    headers: { 'content-type': 'application/json', cookie: ownerCookie },
    body: JSON.stringify({ role: 'viewer' }),
  })

  const regTarget = await fetch(`${srv.baseUrl}/api/auth/register`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email: 'audit-target@marketai.local', password: 'TargetPassword123!' }),
  })
  assert.equal(regTarget.status, 201)
  const targetCookie = cookieFrom(regTarget)
  const targetId = (await regTarget.json()).user.id

  // Creación vía API rechaza scopes desconocidos, vacíos o contradictorios
  for (const badBody of [
    { name: 'bad-scope', scope: 'admin' },
    { name: 'empty-scope', scope: '' },
    { name: 'contradictory-scopes', scopes: ['full', 'read_only'] },
    { name: 'empty-scopes', scopes: [] },
  ]) {
    const badRes = await fetch(`${srv.baseUrl}/api/tokens`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie: ownerCookie },
      body: JSON.stringify(badBody),
    })
    assert.equal(badRes.status, 400, `POST /api/tokens debe rechazar ${JSON.stringify(badBody)}`)
  }

  // Tokens válidos (full y read_only)
  const fullTok = await (await fetch(`${srv.baseUrl}/api/tokens`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie: ownerCookie },
    body: JSON.stringify({ name: 'valid-full', scope: 'full' }),
  })).json()
  const roTok = await (await fetch(`${srv.baseUrl}/api/tokens`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie: ownerCookie },
    body: JSON.stringify({ name: 'valid-ro', scope: 'read_only' }),
  })).json()

  // Token full del owner pasa auth + rol en /v1/models (200) y /v1/chat/completions (400 validación payload, no 401/403)
  assert.equal((await fetch(`${srv.baseUrl}/v1/models`, {
    headers: { authorization: `Bearer ${fullTok.token}` },
  })).status, 200)
  assert.equal((await fetch(`${srv.baseUrl}/v1/chat/completions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${fullTok.token}` },
    body: JSON.stringify({}),
  })).status, 400)

  // Token read_only: 200 en /v1/models, 403 en /v1/chat/completions
  assert.equal((await fetch(`${srv.baseUrl}/v1/models`, {
    headers: { authorization: `Bearer ${roTok.token}` },
  })).status, 200)
  assert.equal((await fetch(`${srv.baseUrl}/v1/chat/completions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${roTok.token}` },
    body: JSON.stringify({ model: 'auto', messages: [{ role: 'user', content: 'Hola' }] }),
  })).status, 403)

  // Insertar tokens directos en SQLite para probar histórico NULL, malformados, vacíos, desconocidos y contradictorios
  const { sha256 } = await import('../server/src/lib/crypto.js')
  const { DatabaseSync } = await import('node:sqlite')
  const srvDb = new DatabaseSync(join(dataDir, 'freetok.db'))
  const now = Date.now()
  const rawTokens = {
    legacyOwner: 'ftk_legacy_owner_token_001',
    legacyViewer: 'ftk_legacy_viewer_token_002',
    malformed: 'ftk_malformed_json_token_003',
    emptyArr: 'ftk_empty_array_token_004',
    emptyStr: 'ftk_empty_string_token_005',
    unknownScope: 'ftk_unknown_scope_token_006',
    contradictory: 'ftk_contradictory_scope_token_007',
    targetFull: 'ftk_target_full_token_008',
  }

  const insertTokenRow = srvDb.prepare(
    'INSERT INTO api_tokens (user_id, token_hash, prefix, name, scopes_json, created_at) VALUES (?, ?, ?, ?, ?, ?)',
  )
  insertTokenRow.run(ownerId, sha256(rawTokens.legacyOwner), 'ftk_lego', 'legacy-owner', null, now)
  insertTokenRow.run(viewerId, sha256(rawTokens.legacyViewer), 'ftk_legv', 'legacy-viewer', null, now)
  insertTokenRow.run(ownerId, sha256(rawTokens.malformed), 'ftk_malf', 'malformed', '{bad-json', now)
  insertTokenRow.run(ownerId, sha256(rawTokens.emptyArr), 'ftk_earr', 'empty-array', '[]', now)
  insertTokenRow.run(ownerId, sha256(rawTokens.emptyStr), 'ftk_estr', 'empty-string', '', now)
  insertTokenRow.run(ownerId, sha256(rawTokens.unknownScope), 'ftk_unkn', 'unknown-scope', '["admin"]', now)
  insertTokenRow.run(ownerId, sha256(rawTokens.contradictory), 'ftk_cont', 'contradictory', '["full","read_only"]', now)
  insertTokenRow.run(targetId, sha256(rawTokens.targetFull), 'ftk_targ', 'target-full', '["full"]', now)

  // Token histórico (scopes_json = NULL) para owner funciona según su rol; para viewer sigue limitado a viewer (403)
  assert.equal((await fetch(`${srv.baseUrl}/v1/models`, {
    headers: { authorization: `Bearer ${rawTokens.legacyOwner}` },
  })).status, 200)
  assert.equal((await fetch(`${srv.baseUrl}/v1/chat/completions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${rawTokens.legacyOwner}` },
    body: JSON.stringify({}),
  })).status, 400)
  assert.equal((await fetch(`${srv.baseUrl}/v1/models`, {
    headers: { authorization: `Bearer ${rawTokens.legacyViewer}` },
  })).status, 200)
  assert.equal((await fetch(`${srv.baseUrl}/v1/chat/completions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${rawTokens.legacyViewer}` },
    body: JSON.stringify({ model: 'auto', messages: [{ role: 'user', content: 'Hola' }] }),
  })).status, 403)

  // Tokens con JSON malformado, [], "", scope desconocido o contradictorio deben ser rechazados (401)
  for (const [label, tok] of [
    ['malformed', rawTokens.malformed],
    ['emptyArr', rawTokens.emptyArr],
    ['emptyStr', rawTokens.emptyStr],
    ['unknownScope', rawTokens.unknownScope],
    ['contradictory', rawTokens.contradictory],
  ]) {
    const mRes = await fetch(`${srv.baseUrl}/v1/models`, {
      headers: { authorization: `Bearer ${tok}` },
    })
    assert.equal(mRes.status, 401, `Token ${label} debe recibir 401 en /v1/models`)
    const cRes = await fetch(`${srv.baseUrl}/v1/chat/completions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${tok}` },
      body: JSON.stringify({ model: 'auto', messages: [{ role: 'user', content: 'Test' }] }),
    })
    assert.equal(cRes.status, 401, `Token ${label} debe recibir 401 en /v1/chat/completions`)
  }

  // GET /api/tokens no interpreta tokens corruptos como 'full'
  const listed = (await (await fetch(`${srv.baseUrl}/api/tokens`, { headers: { cookie: ownerCookie } })).json()).tokens
  for (const badName of ['malformed', 'empty-array', 'empty-string', 'unknown-scope', 'contradictory']) {
    const row = listed.find((t) => t.name === badName)
    assert.ok(row, `Debe listar ${badName}`)
    assert.equal(row.valid, false)
    assert.equal(row.scope, 'invalid')
  }

  // Rol inválido persistido en base de datos: login (403), sesión (401) y API token (401) son rechazados
  srvDb.prepare("UPDATE users SET role = 'superadmin' WHERE id = ?").run(targetId)
  const badRoleLogin = await fetch(`${srv.baseUrl}/api/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email: 'audit-target@marketai.local', password: 'TargetPassword123!' }),
  })
  assert.equal(badRoleLogin.status, 403)
  assert.equal((await badRoleLogin.json()).error.type, 'invalid_role')

  const badRoleMe = await fetch(`${srv.baseUrl}/api/auth/me`, { headers: { cookie: targetCookie } })
  assert.equal(badRoleMe.status, 401)

  const badRoleToken = await fetch(`${srv.baseUrl}/v1/models`, {
    headers: { authorization: `Bearer ${rawTokens.targetFull}` },
  })
  assert.equal(badRoleToken.status, 401)

  // Restaurar rol válido y probar usuario desactivado con token full válido -> 401
  srvDb.prepare("UPDATE users SET role = 'operator' WHERE id = ?").run(targetId)
  srvDb.close()

  const disRes = await fetch(`${srv.baseUrl}/api/auth/users/${targetId}/status`, {
    method: 'PATCH',
    headers: { 'content-type': 'application/json', cookie: ownerCookie },
    body: JSON.stringify({ status: 'disabled' }),
  })
  assert.equal(disRes.status, 200)

  const disTokenModels = await fetch(`${srv.baseUrl}/v1/models`, {
    headers: { authorization: `Bearer ${rawTokens.targetFull}` },
  })
  assert.equal(disTokenModels.status, 401)
  const disTokenChat = await fetch(`${srv.baseUrl}/v1/chat/completions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${rawTokens.targetFull}` },
    body: JSON.stringify({ model: 'auto', messages: [{ role: 'user', content: 'Test' }] }),
  })
  assert.equal(disTokenChat.status, 401)
})

