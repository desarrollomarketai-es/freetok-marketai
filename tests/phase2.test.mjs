import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

const EXPECTED_AGENT_IDS = [
  'analyst', 'architect', 'coder', 'coordinator', 'documentation',
  'optimization', 'planner', 'reporting', 'researcher', 'reviewer', 'security', 'tester', 'general_director_operativo',
]

function startMockAgentUpstream() {
  let behavior = 'success'
  let transientCounters = new Map()
  const hits = []

  const server = createServer(async (req, res) => {
    const chunks = []
    for await (const c of req) chunks.push(c)
    const raw = Buffer.concat(chunks).toString('utf8')
    let parsed = null
    try { parsed = raw ? JSON.parse(raw) : null } catch { /* ignore */ }

    const messages = parsed?.messages ?? []
    const sys = String(messages.find((m) => m.role === 'system')?.content ?? '')
    const user = String(messages.at(-1)?.content ?? '')
    hits.push({
      url: req.url,
      model: parsed?.model,
      auth: req.headers.authorization ?? null,
      sysHead: sys.slice(0, 60),
    })

    const isPlan = sys.includes('INSTRUCCIONES DE PLANIFICACIÓN ESTRICTA')
    const isConsolidate = user.includes('CONSOLIDÁ TODOS LOS RESULTADOS')

    if (behavior === 'quota_exhausted') {
      res.writeHead(429, { 'content-type': 'application/json' })
      return res.end(JSON.stringify({ error: { message: 'Daily usage limit exhausted', retry_after: 86400 } }))
    }

    if (behavior === 'plan_always_fail' && isPlan) {
      res.writeHead(502, { 'content-type': 'application/json' })
      return res.end(JSON.stringify({ error: { message: 'Mock coordinator upstream down' } }))
    }

    if (behavior === 'bad_plan_json_once' && isPlan) {
      const count = (transientCounters.get('plan_json') ?? 0) + 1
      transientCounters.set('plan_json', count)
      if (count === 1) {
        res.writeHead(200, { 'content-type': 'application/json' })
        return res.end(JSON.stringify({
          id: 'chatcmpl-bad-json',
          object: 'chat.completion',
          model: parsed?.model ?? 'mock-model',
          choices: [{ index: 0, message: { role: 'assistant', content: 'Lo siento, acá tenés texto no JSON' }, finish_reason: 'stop' }],
        }))
      }
    }

    if (behavior === 'slow_delay') {
      await new Promise((r) => setTimeout(r, 800))
    }

    if (behavior === 'retry_once_on_architect' && sys.includes('Sos Architect')) {
      const count = (transientCounters.get('architect') ?? 0) + 1
      transientCounters.set('architect', count)
      if (count === 1) {
        res.writeHead(500, { 'content-type': 'application/json' })
        return res.end(JSON.stringify({ error: { message: 'Error transitorio en Architect intento 1' } }))
      }
    }

    if (behavior === 'fail_security_always' && sys.includes('Sos Security')) {
      res.writeHead(500, { 'content-type': 'application/json' })
      return res.end(JSON.stringify({ error: { message: 'Security upstream offline' } }))
    }

    let content
    let reasoning = ''
    if (isPlan) {
      if (behavior === 'fail_security_always') {
        content = JSON.stringify({
          summary: 'Plan con paso dependiente de Security',
          subtasks: [
            {
              key: 'sec_1',
              title: 'Auditoría de seguridad',
              description: 'Auditar controles de autenticación y cifrado.',
              agent_id: 'security',
              depends_on: [],
              priority: 'critical',
              deliverable_kind: 'security_audit',
            },
            {
              key: 'rev_2',
              title: 'Revisión posterior a seguridad',
              description: 'Revisar mitigaciones propuestas por Security.',
              agent_id: 'reviewer',
              depends_on: ['sec_1'],
              priority: 'high',
              deliverable_kind: 'review',
            },
          ],
        })
      } else {
        content = JSON.stringify({
          summary: 'Plan de arquitectura, implementación y QA',
          subtasks: [
            {
              key: 'arch_1',
              title: 'Diseñar esquema de módulo',
              description: 'Definir componentes y contratos de datos.',
              agent_id: 'architect',
              depends_on: [],
              priority: 'high',
              deliverable_kind: 'architecture',
            },
            {
              key: 'code_2',
              title: 'Especificar implementación',
              description: 'Implementar endpoints y validaciones.',
              agent_id: 'coder',
              depends_on: ['arch_1'],
              priority: 'high',
              deliverable_kind: 'code',
            },
            {
              key: 'test_3',
              title: 'Plan de pruebas automatizadas',
              description: 'Definir casos de regresión y bordes.',
              agent_id: 'tester',
              depends_on: ['code_2'],
              priority: 'normal',
              deliverable_kind: 'test_plan',
            },
          ],
        })
      }
    } else if (isConsolidate) {
      content = `# Consolidación Final\n\nSe integraron los aportes de Architect, Coder y Tester.\n\n- Arquitectura validada.\n- Implementación especificada.\n- Plan de pruebas completo.`
    } else if (sys.includes('Sos Architect')) {
      reasoning = 'Evaluando separación de capas y contratos.'
      content = '## Arquitectura\nDiseño modular con SQLite y router unificado.'
    } else if (sys.includes('Sos Coder')) {
      content = '## Código\n```ts\nexport const ok = true\n```'
    } else if (sys.includes('Sos Tester')) {
      content = '## Plan de QA\n- Validar casos borde, reintentos y fallos.'
    } else {
      content = `Resultado especialista para ${parsed?.model}`
    }

    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({
      id: 'chatcmpl-p2',
      object: 'chat.completion',
      model: parsed?.model ?? 'mock-model',
      choices: [{
        index: 0,
        message: { role: 'assistant', content, reasoning: reasoning || undefined },
        finish_reason: 'stop',
      }],
      usage: { prompt_tokens: 40, completion_tokens: 25, total_tokens: 65 },
    }))
  })

  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      resolve({
        server,
        port: server.address().port,
        hits,
        setBehavior(next) {
          behavior = next
          transientCounters = new Map()
        },
      })
    })
  })
}

async function waitForHealth(baseUrl) {
  for (let i = 0; i < 40; i++) {
    try {
      const res = await fetch(`${baseUrl}/api/health`)
      if (res.ok) return await res.json()
    } catch { /* wait */ }
    await new Promise((r) => setTimeout(r, 100))
  }
  throw new Error('NEXORA server did not start in time')
}

function cookieFrom(res) {
  return (res.headers.get('set-cookie') || '').split(';')[0]
}

async function pollExecution(baseUrl, cookie, executionId, timeoutMs = 10_000) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const res = await fetch(`${baseUrl}/api/executions/${executionId}`, { headers: { cookie } })
    assert.equal(res.status, 200)
    const { execution } = await res.json()
    if (!['queued', 'planning', 'running', 'consolidating'].includes(execution.status)) {
      return execution
    }
    await new Promise((r) => setTimeout(r, 50))
  }
  throw new Error(`Execution ${executionId} timed out`)
}

test('Fase 2: Sistema multiagente real (agentes, proyectos, planificación, delegación, reintentos, fallos y consolidación)', async (t) => {
  const dataDir = mkdtempSync(join(tmpdir(), 'nexora-phase2-'))
  const mock = await startMockAgentUpstream()
  const serverPort = 4100 + Math.floor(Math.random() * 400)
  const baseUrl = `http://127.0.0.1:${serverPort}`

  const child = spawn(process.execPath, ['server/src/index.js'], {
    env: {
      ...process.env,
      PORT: String(serverPort),
      NEXORA_DATA: dataDir,
      NEXORA_AGENT_RETRY_DELAY_MS: '20',
      WEB_ORIGIN: baseUrl,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  })

  t.after(() => {
    child.kill('SIGTERM')
    mock.server.close()
    rmSync(dataDir, { recursive: true, force: true })
  })

  const health = await waitForHealth(baseUrl)
  assert.equal(health.ok, true)
  assert.equal(health.providers, 24)
  assert.equal(health.agents, 13)

  // 1. Register user + second user (for ownership isolation check)
  const regRes = await fetch(`${baseUrl}/api/auth/register`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email: 'ops@marketai.test', password: 'password123' }),
  })
  assert.equal(regRes.status, 201)
  const cookie = cookieFrom(regRes)

  const reg2Res = await fetch(`${baseUrl}/api/auth/register`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email: 'other@marketai.test', password: 'password123' }),
  })
  assert.equal(reg2Res.status, 201)
  const cookie2 = cookieFrom(reg2Res)

  // 2. Verify all builtin agents + custom agent CRUD
  const agRes = await fetch(`${baseUrl}/api/agents`, { headers: { cookie } })
  assert.equal(agRes.status, 200)
  const agJson = await agRes.json()
  assert.deepEqual(agJson.agents.map((a) => a.id).sort(), [...EXPECTED_AGENT_IDS].sort())

  // Custom agent create & edit & delete
  const customCreate = await fetch(`${baseUrl}/api/agents`, {
    method: 'POST',
    headers: { cookie, 'content-type': 'application/json' },
    body: JSON.stringify({
      name: 'DocsWriter',
      role: 'Documentación técnica',
      route_profile: 'research',
      system_prompt: 'Escribí guías claras.',
    }),
  })
  assert.equal(customCreate.status, 201)
  const { agent: customAgent } = await customCreate.json()
  assert.equal(customAgent.source, 'custom')

  const customDel = await fetch(`${baseUrl}/api/agents/${customAgent.id}`, {
    method: 'DELETE',
    headers: { cookie },
  })
  assert.equal(customDel.status, 200)

  // Cannot delete builtin agent
  const delBuiltin = await fetch(`${baseUrl}/api/agents/coordinator`, {
    method: 'DELETE',
    headers: { cookie },
  })
  assert.equal(delBuiltin.status, 400)

  // 3. Register a controlled mock provider WITH API key in the real AES-256-GCM vault
  // to verify agents seamlessly route through existing router + vault without real external keys.
  const { DatabaseSync } = await import('node:sqlite')
  const testDb = new DatabaseSync(join(dataDir, 'nexora.db'))
  testDb.exec(`
    UPDATE providers SET enabled = 0 WHERE source = 'builtin';
    INSERT INTO providers (id, name, base_url, needs_key, keyless_chat, enabled, source, cost_tier, rpm)
    VALUES ('mock_vault', 'Mock Vault Provider', 'http://127.0.0.1:${mock.port}/v1', 1, 0, 1, 'custom', 'free', 120);
    INSERT INTO models (provider_id, model_id, label, context_length, free_tier, supports_chat, supports_tools, supports_reasoning, supports_json, cost_tier, source)
    VALUES ('mock_vault', 'mock-agent-model', 'Mock Agent Model', 131072, 1, 1, 1, 1, 1, 'free', 'custom');
  `)
  testDb.close()

  const saveKeyRes = await fetch(`${baseUrl}/api/providers/mock_vault/key`, {
    method: 'PUT',
    headers: { cookie, 'content-type': 'application/json' },
    body: JSON.stringify({ secret: 'sk-vault-test-secret-phase2', label: 'Mock Vault Key' }),
  })
  assert.equal(saveKeyRes.status, 200)

  const saveKeyUser2Res = await fetch(`${baseUrl}/api/providers/mock_vault/key`, {
    method: 'PUT',
    headers: { cookie: cookie2, 'content-type': 'application/json' },
    body: JSON.stringify({ secret: 'sk-vault-test-secret-user-two', label: 'Mock Vault Key B' }),
  })
  assert.equal(saveKeyUser2Res.status, 200)

  // A quota exhaustion reported in the error body must be stored under the
  // credential that received it, never in the shared scope or another user's row.
  mock.setBehavior('quota_exhausted')
  const exhaustedA = await fetch(`${baseUrl}/v1/chat/completions`, {
    method: 'POST',
    headers: { cookie, 'content-type': 'application/json' },
    body: JSON.stringify({ model: 'mock-agent-model', messages: [{ role: 'user', content: 'probá cuota' }] }),
  })
  assert.notEqual(exhaustedA.status, 200)
  const quotaDb = new DatabaseSync(join(dataDir, 'nexora.db'))
  const quotaUserA = quotaDb.prepare('SELECT id FROM users WHERE email = ?').get('ops@marketai.test').id
  const quotaUserB = quotaDb.prepare('SELECT id FROM users WHERE email = ?').get('other@marketai.test').id
  assert.ok(quotaDb.prepare("SELECT 1 FROM quota_state WHERE scope_id = ? AND provider_id = 'mock_vault'").get(`user:${quotaUserA}`))
  assert.equal(quotaDb.prepare("SELECT 1 FROM quota_state WHERE scope_id = ? AND provider_id = 'mock_vault'").get(`user:${quotaUserB}`), undefined)
  assert.equal(quotaDb.prepare("SELECT 1 FROM quota_state WHERE scope_id = 'shared' AND provider_id = 'mock_vault'").get(), undefined)
  quotaDb.close()
  mock.setBehavior('success')

  // Provider cooldowns must follow the credential owner, not the provider id.
  const stateDb = new DatabaseSync(join(dataDir, 'nexora.db'))
  const userA = stateDb.prepare('SELECT id FROM users WHERE email = ?').get('ops@marketai.test').id
  const userB = stateDb.prepare('SELECT id FROM users WHERE email = ?').get('other@marketai.test').id
  const cooldownUntil = Date.now() + 60_000
  stateDb.prepare(`
    INSERT INTO provider_state (scope_id, provider_id, status, parked_until, reason, strikes, parked_at, updated_at)
    VALUES (?, 'mock_vault', 'parked', ?, 'quota A', 1, ?, ?)
    ON CONFLICT (scope_id, provider_id) DO UPDATE SET
      status = 'parked', parked_until = excluded.parked_until, reason = excluded.reason,
      strikes = excluded.strikes, parked_at = excluded.parked_at, updated_at = excluded.updated_at
  `).run(`user:${userA}`, cooldownUntil, Date.now(), Date.now())

  const previewA = await fetch(`${baseUrl}/api/router/preview`, {
    method: 'POST', headers: { cookie, 'content-type': 'application/json' },
    body: JSON.stringify({ model: 'mock-agent-model' }),
  }).then((res) => res.json())
  const previewB = await fetch(`${baseUrl}/api/router/preview`, {
    method: 'POST', headers: { cookie: cookie2, 'content-type': 'application/json' },
    body: JSON.stringify({ model: 'mock-agent-model' }),
  }).then((res) => res.json())
  assert.equal(previewA.ranked.find((row) => row.provider_id === 'mock_vault').status, 'parked')
  assert.equal(previewB.ranked.find((row) => row.provider_id === 'mock_vault').status, 'ready')

  // A successful request by B resets only B's counters and cannot erase A's park.
  stateDb.prepare(`
    INSERT INTO provider_state (scope_id, provider_id, status, parked_until, reason, strikes, updated_at)
    VALUES (?, 'mock_vault', 'active', NULL, 'before successful response', 2, ?)
    ON CONFLICT (scope_id, provider_id) DO UPDATE SET
      status = 'active', parked_until = NULL, reason = excluded.reason, strikes = 2
  `).run(`user:${userB}`, Date.now())
  const chatB = await fetch(`${baseUrl}/v1/chat/completions`, {
    method: 'POST',
    headers: { cookie: cookie2, 'content-type': 'application/json' },
    body: JSON.stringify({ model: 'mock-agent-model', messages: [{ role: 'user', content: 'hola' }] }),
  })
  assert.equal(chatB.status, 200)
  assert.equal(stateDb.prepare('SELECT status FROM provider_state WHERE scope_id = ? AND provider_id = ?').get(`user:${userA}`, 'mock_vault').status, 'parked')
  const stateBAfterSuccess = stateDb.prepare('SELECT status, strikes FROM provider_state WHERE scope_id = ? AND provider_id = ?').get(`user:${userB}`, 'mock_vault')
  assert.equal(stateBAfterSuccess.status, 'active')
  assert.equal(stateBAfterSuccess.strikes, 0)

  // Updating A's key resumes only A; B's independent exhaustion remains intact.
  stateDb.prepare(`
    UPDATE provider_state SET status = 'parked', parked_until = ?, reason = 'quota B'
    WHERE scope_id = ? AND provider_id = 'mock_vault'
  `).run(cooldownUntil, `user:${userB}`)
  assert.ok(stateDb.prepare('SELECT 1 FROM quota_state WHERE scope_id = ? AND provider_id = ?').get(`user:${userA}`, 'mock_vault'))
  stateDb.prepare(`
    INSERT INTO quota_state (scope_id, provider_id, requests_remaining, source, detail, observed_at)
    VALUES (?, 'mock_vault', 9, 'test', 'quota B remains', ?)
  `).run(`user:${userB}`, Date.now())
  const refreshKeyA = await fetch(`${baseUrl}/api/providers/mock_vault/key`, {
    method: 'PUT',
    headers: { cookie, 'content-type': 'application/json' },
    body: JSON.stringify({ secret: 'sk-vault-test-secret-phase2-refreshed', label: 'Refreshed A' }),
  })
  assert.equal(refreshKeyA.status, 200)
  assert.equal(stateDb.prepare('SELECT status FROM provider_state WHERE scope_id = ? AND provider_id = ?').get(`user:${userA}`, 'mock_vault').status, 'active')
  assert.equal(stateDb.prepare('SELECT status FROM provider_state WHERE scope_id = ? AND provider_id = ?').get(`user:${userB}`, 'mock_vault').status, 'parked')
  assert.equal(stateDb.prepare('SELECT 1 FROM quota_state WHERE scope_id = ? AND provider_id = ?').get(`user:${userA}`, 'mock_vault'), undefined)
  assert.equal(stateDb.prepare('SELECT detail FROM quota_state WHERE scope_id = ? AND provider_id = ?').get(`user:${userB}`, 'mock_vault').detail, 'quota B remains')

  // Importing a replacement key must apply the same per-user quota/state reset
  // as the single-key endpoint, without touching another user's account.
  stateDb.prepare(`
    INSERT INTO quota_state (scope_id, provider_id, requests_remaining, source, detail, observed_at)
    VALUES (?, 'mock_vault', 4, 'test', 'old imported account', ?)
    ON CONFLICT (scope_id, provider_id) DO UPDATE SET
      requests_remaining = excluded.requests_remaining, source = excluded.source,
      detail = excluded.detail, observed_at = excluded.observed_at
  `).run(`user:${userA}`, Date.now())
  stateDb.prepare(`
    UPDATE provider_state SET status = 'parked', parked_until = ?, reason = 'old imported account'
    WHERE scope_id = ? AND provider_id = 'mock_vault'
  `).run(cooldownUntil, `user:${userA}`)
  const importKeys = await fetch(`${baseUrl}/api/providers/import`, {
    method: 'POST',
    headers: { cookie, 'content-type': 'application/json' },
    body: JSON.stringify({
      raw: JSON.stringify([{ provider: 'mock_vault', api_key: 'sk-imported-vault-key-phase2' }]),
      apply: true,
    }),
  })
  assert.equal(importKeys.status, 200)
  assert.equal(stateDb.prepare('SELECT 1 FROM quota_state WHERE scope_id = ? AND provider_id = ?').get(`user:${userA}`, 'mock_vault'), undefined)
  assert.equal(stateDb.prepare('SELECT detail FROM quota_state WHERE scope_id = ? AND provider_id = ?').get(`user:${userB}`, 'mock_vault').detail, 'quota B remains')
  assert.equal(stateDb.prepare('SELECT status FROM provider_state WHERE scope_id = ? AND provider_id = ?').get(`user:${userA}`, 'mock_vault').status, 'active')
  assert.equal(stateDb.prepare('SELECT status FROM provider_state WHERE scope_id = ? AND provider_id = ?').get(`user:${userB}`, 'mock_vault').status, 'parked')

  // A provider that requires a key must never fall back to shared quota/state
  // when this user removes their credential. Deletion also resets their own scope.
  stateDb.prepare(`
    INSERT INTO quota_state (scope_id, provider_id, requests_remaining, source, detail, observed_at)
    VALUES ('shared', 'mock_vault', 2, 'test', 'must not leak to keyless user', ?)
    ON CONFLICT (scope_id, provider_id) DO UPDATE SET
      requests_remaining = excluded.requests_remaining, source = excluded.source,
      detail = excluded.detail, observed_at = excluded.observed_at
  `).run(Date.now())
  stateDb.prepare(`
    INSERT INTO provider_state (scope_id, provider_id, status, parked_until, reason, strikes, parked_at, updated_at)
    VALUES ('shared', 'mock_vault', 'parked', ?, 'shared legacy state', 1, ?, ?)
    ON CONFLICT (scope_id, provider_id) DO UPDATE SET
      status = 'parked', parked_until = excluded.parked_until, reason = excluded.reason,
      strikes = excluded.strikes, parked_at = excluded.parked_at, updated_at = excluded.updated_at
  `).run(cooldownUntil, Date.now(), Date.now())
  const deleteKeyB = await fetch(`${baseUrl}/api/providers/mock_vault/key`, {
    method: 'DELETE', headers: { cookie: cookie2 },
  })
  assert.equal(deleteKeyB.status, 200)
  assert.equal(stateDb.prepare('SELECT 1 FROM quota_state WHERE scope_id = ? AND provider_id = ?').get(`user:${userB}`, 'mock_vault'), undefined)
  assert.equal(stateDb.prepare('SELECT status FROM provider_state WHERE scope_id = ? AND provider_id = ?').get(`user:${userB}`, 'mock_vault').status, 'active')
  const quotaWithoutKey = await fetch(`${baseUrl}/api/usage/quota`, { headers: { cookie: cookie2 } }).then((res) => res.json())
  const keyedProviderWithoutKey = quotaWithoutKey.providers.find((row) => row.provider_id === 'mock_vault')
  assert.equal(keyedProviderWithoutKey.reported, null)
  assert.equal(keyedProviderWithoutKey.parked, null)
  assert.equal(stateDb.prepare('SELECT detail FROM quota_state WHERE scope_id = ? AND provider_id = ?').get('shared', 'mock_vault').detail, 'must not leak to keyless user')

  // Keyless providers intentionally retain one shared cooldown for every user.
  stateDb.exec(`
    INSERT INTO providers (id, name, base_url, needs_key, keyless_chat, enabled, source, cost_tier)
    VALUES ('mock_shared', 'Mock Shared Provider', 'http://127.0.0.1:${mock.port}/v1', 0, 1, 1, 'custom', 'free');
    INSERT INTO models (provider_id, model_id, label, context_length, free_tier, supports_chat, cost_tier, source)
    VALUES ('mock_shared', 'mock-shared-model', 'Mock Shared Model', 131072, 1, 1, 'free', 'custom');
  `)
  stateDb.prepare(`
    INSERT INTO provider_state (scope_id, provider_id, status, parked_until, reason, strikes, parked_at, updated_at)
    VALUES ('shared', 'mock_shared', 'parked', ?, 'shared quota', 1, ?, ?)
  `).run(cooldownUntil, Date.now(), Date.now())
  stateDb.close()

  const sharedPreviewA = await fetch(`${baseUrl}/api/router/preview`, {
    method: 'POST', headers: { cookie, 'content-type': 'application/json' },
    body: JSON.stringify({ model: 'mock-shared-model' }),
  }).then((res) => res.json())
  const sharedPreviewB = await fetch(`${baseUrl}/api/router/preview`, {
    method: 'POST', headers: { cookie: cookie2, 'content-type': 'application/json' },
    body: JSON.stringify({ model: 'mock-shared-model' }),
  }).then((res) => res.json())
  assert.equal(sharedPreviewA.ranked.find((row) => row.provider_id === 'mock_shared').status, 'parked')
  assert.equal(sharedPreviewB.ranked.find((row) => row.provider_id === 'mock_shared').status, 'parked')

  // 4. Create Project & Tasks + verify user isolation
  const projRes = await fetch(`${baseUrl}/api/projects`, {
    method: 'POST',
    headers: { cookie, 'content-type': 'application/json' },
    body: JSON.stringify({
      name: 'Módulo Multiagente MarketAI',
      objective: 'Diseñar, especificar y probar un servicio de reportes en SQLite',
      context_text: 'Mantener compatibilidad OpenAI y trazabilidad por paso.',
    }),
  })
  assert.equal(projRes.status, 201)
  const { project } = await projRes.json()

  // User 2 must get 404 on User 1's project
  const forbiddenProj = await fetch(`${baseUrl}/api/projects/${project.id}`, { headers: { cookie: cookie2 } })
  assert.equal(forbiddenProj.status, 404)

  const taskRes = await fetch(`${baseUrl}/api/projects/${project.id}/tasks`, {
    method: 'POST',
    headers: { cookie, 'content-type': 'application/json' },
    body: JSON.stringify({
      title: 'Construir módulo de reportes',
      description: 'Generar arquitectura, implementación y plan de pruebas completo.',
      assigned_agent_id: 'coordinator',
      priority: 'high',
      max_retries: 2,
    }),
  })
  assert.equal(taskRes.status, 201)
  const { task } = await taskRes.json()

  // 5. Test standalone planning (POST /api/tasks/:id/plan)
  const planOnlyRes = await fetch(`${baseUrl}/api/tasks/${task.id}/plan`, {
    method: 'POST',
    headers: { cookie, 'content-type': 'application/json' },
    body: JSON.stringify({}),
  })
  assert.equal(planOnlyRes.status, 200)
  const planOnly = await planOnlyRes.json()
  assert.equal(planOnly.task.status, 'planned')
  assert.equal(planOnly.subtasks.length, 3)
  assert.deepEqual(planOnly.subtasks.map((s) => s.assigned_agent_id), ['architect', 'coder', 'tester'])

  // 6. Test full orchestrated execution WITH a transient retry on Architect (1st attempt 500 -> 2nd succeeds)
  mock.setBehavior('retry_once_on_architect')
  const runRes = await fetch(`${baseUrl}/api/tasks/${task.id}/run`, {
    method: 'POST',
    headers: { cookie, 'content-type': 'application/json' },
    body: JSON.stringify({ mode: 'orchestrated', reuse_plan: false }),
  })
  assert.equal(runRes.status, 201)
  const { execution: initialExec } = await runRes.json()

  const finishedExec = await pollExecution(baseUrl, cookie, initialExec.id)
  assert.equal(finishedExec.status, 'completed')
  assert.equal(finishedExec.failed_steps, 0)
  assert.equal(finishedExec.total_steps, 5, '1 plan + 3 delegaciones + 1 consolidación')
  assert.equal(finishedExec.completed_steps, 5)
  assert.match(finishedExec.final_output, /Consolidación Final/)

  // Verify Architect step retried once and persisted full attempts_log + reasoning + vault Bearer key reached upstream
  const archStep = finishedExec.steps.find((s) => s.phase === 'delegate' && s.agent_id === 'architect')
  assert.equal(archStep.status, 'completed')
  assert.equal(archStep.attempt, 2)
  assert.equal(archStep.attempts_log.length, 2)
  assert.equal(archStep.attempts_log[0].status, 'failed')
  assert.equal(archStep.attempts_log[1].status, 'completed')
  assert.equal(archStep.provider_id, 'mock_vault')
  assert.equal(archStep.model_id, 'mock-agent-model')
  assert.match(archStep.reasoning, /separación de capas/)

  // Verify vault decrypted secret actually reached upstream
  assert.ok(mock.hits.some((h) => h.auth === 'Bearer sk-imported-vault-key-phase2'))

  // Verify artifacts were persisted for plan, 3 specialists, and consolidation
  assert.equal(finishedExec.artifacts.length, 5)
  assert.ok(finishedExec.artifacts.some((a) => a.kind === 'plan'))
  assert.ok(finishedExec.artifacts.some((a) => a.kind === 'consolidation'))

  // Verify persistence via GET /api/projects/:id
  const projDetailRes = await fetch(`${baseUrl}/api/projects/${project.id}`, { headers: { cookie } })
  const projDetail = await projDetailRes.json()
  assert.equal(projDetail.project.status, 'completed')
  assert.ok(projDetail.tasks.some((t) => t.id === task.id && t.status === 'completed'))
  assert.equal(projDetail.tasks.filter((t) => t.parent_task_id === task.id && t.status === 'completed').length, 3)

  // 7. Test strict failure handling: if Security fails after retries, dependent step & consolidation are skipped and job FAILS
  mock.setBehavior('fail_security_always')
  const failTaskRes = await fetch(`${baseUrl}/api/projects/${project.id}/tasks`, {
    method: 'POST',
    headers: { cookie, 'content-type': 'application/json' },
    body: JSON.stringify({
      title: 'Auditoría estricta con fallo simulado',
      description: 'Probar que un fallo en Security impide marcar la ejecución como exitosa.',
      assigned_agent_id: 'coordinator',
      max_retries: 1,
    }),
  })
  const { task: failTask } = await failTaskRes.json()

  const failRunRes = await fetch(`${baseUrl}/api/tasks/${failTask.id}/run`, {
    method: 'POST',
    headers: { cookie, 'content-type': 'application/json' },
    body: JSON.stringify({ mode: 'orchestrated' }),
  })
  assert.equal(failRunRes.status, 201)
  const { execution: failExecInit } = await failRunRes.json()
  const failExec = await pollExecution(baseUrl, cookie, failExecInit.id)

  assert.equal(failExec.status, 'failed', 'nunca debe marcarse completed si falló una subtarea')
  assert.equal(failExec.task.status, 'failed')
  assert.equal(failExec.final_output, null)
  const secStep = failExec.steps.find((s) => s.agent_id === 'security')
  const revStep = failExec.steps.find((s) => s.agent_id === 'reviewer')
  const consStep = failExec.steps.find((s) => s.phase === 'consolidate')
  assert.equal(secStep.status, 'failed')
  assert.equal(secStep.attempt, 2, '1 intento inicial + 1 reintento')
  assert.equal(revStep.status, 'skipped')
  assert.equal(consStep.status, 'skipped')

  // 8. Test direct specialist execution mode
  mock.setBehavior('success')
  const directTaskRes = await fetch(`${baseUrl}/api/projects/${project.id}/tasks`, {
    method: 'POST',
    headers: { cookie, 'content-type': 'application/json' },
    body: JSON.stringify({
      title: 'Análisis directo con Analyst',
      description: 'Generar resumen directo sin orquestación.',
      assigned_agent_id: 'analyst',
    }),
  })
  const { task: directTask } = await directTaskRes.json()
  const directRunRes = await fetch(`${baseUrl}/api/tasks/${directTask.id}/run`, {
    method: 'POST',
    headers: { cookie, 'content-type': 'application/json' },
    body: JSON.stringify({ mode: 'direct' }),
  })
  assert.equal(directRunRes.status, 201)
  const { execution: directInit } = await directRunRes.json()
  const directExec = await pollExecution(baseUrl, cookie, directInit.id)
  assert.equal(directExec.status, 'completed')
  assert.equal(directExec.steps.length, 1)
  assert.equal(directExec.steps[0].phase, 'direct')
  assert.equal(directExec.steps[0].agent_id, 'analyst')

  // 9. Test malformed JSON retry on Coordinator planning
  mock.setBehavior('bad_plan_json_once')
  const jsonPlanTaskRes = await fetch(`${baseUrl}/api/projects/${project.id}/tasks`, {
    method: 'POST',
    headers: { cookie, 'content-type': 'application/json' },
    body: JSON.stringify({
      title: 'Planificación con recuperación de JSON',
      description: 'Probar que si el coordinador devuelve texto inválido reintenta y corrige.',
      assigned_agent_id: 'coordinator',
      max_retries: 2,
    }),
  })
  const { task: jsonPlanTask } = await jsonPlanTaskRes.json()
  const jsonPlanRes = await fetch(`${baseUrl}/api/tasks/${jsonPlanTask.id}/plan`, {
    method: 'POST',
    headers: { cookie, 'content-type': 'application/json' },
    body: JSON.stringify({}),
  })
  assert.equal(jsonPlanRes.status, 200)
  const jsonPlanBody = await jsonPlanRes.json()
  assert.equal(jsonPlanBody.execution.status, 'completed')
  assert.equal(jsonPlanBody.execution.steps[0].attempt, 2)
  assert.equal(jsonPlanBody.execution.steps[0].attempts_log[0].status, 'failed')
  assert.equal(jsonPlanBody.execution.steps[0].attempts_log[1].status, 'completed')

  // 10. Test cancelling an active execution marks it cancelled and never completed
  mock.setBehavior('slow_delay')
  const cancelTaskRes = await fetch(`${baseUrl}/api/projects/${project.id}/tasks`, {
    method: 'POST',
    headers: { cookie, 'content-type': 'application/json' },
    body: JSON.stringify({
      title: 'Tarea cancelable',
      description: 'Ejecución lenta para probar cancelación.',
      assigned_agent_id: 'researcher',
    }),
  })
  const { task: cancelTask } = await cancelTaskRes.json()
  const cancelRunRes = await fetch(`${baseUrl}/api/tasks/${cancelTask.id}/run`, {
    method: 'POST',
    headers: { cookie, 'content-type': 'application/json' },
    body: JSON.stringify({ mode: 'direct' }),
  })
  assert.equal(cancelRunRes.status, 201)
  const { execution: cancelInit } = await cancelRunRes.json()
  await new Promise((r) => setTimeout(r, 80))
  const cancelActionRes = await fetch(`${baseUrl}/api/executions/${cancelInit.id}/cancel`, {
    method: 'POST',
    headers: { cookie },
  })
  assert.equal(cancelActionRes.status, 200)
  const cancelFinished = await pollExecution(baseUrl, cookie, cancelInit.id)
  assert.equal(cancelFinished.status, 'cancelled')
})
