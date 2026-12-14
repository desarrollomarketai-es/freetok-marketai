import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

function startMockUpstream() {
  let behavior = 'normal'
  let failCoder = false
  const specialistHits = []
  const allHits = []

  const server = createServer(async (req, res) => {
    const chunks = []
    for await (const c of req) chunks.push(c)
    const raw = Buffer.concat(chunks).toString('utf8')
    let parsed = null
    try { parsed = raw ? JSON.parse(raw) : null } catch { /* ignore */ }

    const messages = parsed?.messages ?? []
    const sys = String(messages.find((m) => m.role === 'system')?.content ?? '')
    const user = String(messages.at(-1)?.content ?? '')
    allHits.push({ model: parsed?.model, sysHead: sys.slice(0, 70) })

    const isProjectPlan = sys.includes('INSTRUCCIONES DE PLANIFICACIÓN ESTRICTA DE PROYECTO')
    const isTaskPlan = !isProjectPlan && sys.includes('INSTRUCCIONES DE PLANIFICACIÓN ESTRICTA')
    const isConsolidate = user.includes('CONSOLIDÁ TODOS LOS RESULTADOS')

    if (!isProjectPlan && !isTaskPlan && !isConsolidate) {
      specialistHits.push({ model: parsed?.model, sysHead: sys.slice(0, 50), user })
    }

    if (behavior === 'slow_tasks' && !isProjectPlan && !isConsolidate) {
      await new Promise((r) => setTimeout(r, 350))
    }

    if (failCoder && sys.includes('Sos Coder')) {
      res.writeHead(500, { 'content-type': 'application/json' })
      return res.end(JSON.stringify({ error: { message: 'Fallo simulado en Coder' } }))
    }

    let content = ''
    if (isProjectPlan) {
      content = JSON.stringify({
        summary: 'Estrategia integral en 3 etapas: arquitectura, implementación y QA.',
        scope: 'Incluye diseño de API, implementación base y matriz de pruebas. Excluye despliegue productivo.',
        tasks: [
          {
            key: 't1',
            title: 'Definir arquitectura del módulo',
            description: 'Especificar esquema SQLite y endpoints REST.',
            agent_id: 'architect',
            depends_on: [],
            priority: 'high',
            deliverable_kind: 'architecture',
            rationale: 'Requiere diseño previo antes de codificar.',
          },
          {
            key: 't2',
            title: 'Implementar endpoints principales',
            description: 'Escribir rutas CRUD y validaciones.',
            agent_id: 'coder',
            depends_on: ['t1'],
            priority: 'high',
            deliverable_kind: 'code',
            rationale: 'Depende del contrato definido por Architect.',
          },
          {
            key: 't3',
            title: 'Auditoría preliminar de seguridad',
            description: 'Revisar controles de autorización.',
            agent_id: 'security',
            depends_on: ['t1'],
            priority: 'normal',
            deliverable_kind: 'security_audit',
            rationale: 'Validar aislamiento por usuario.',
          },
          {
            key: 't4',
            title: 'Diseñar suite de pruebas',
            description: 'Cubrir flujo feliz y bordes.',
            agent_id: 'tester',
            depends_on: ['t2'],
            priority: 'normal',
            deliverable_kind: 'test_plan',
            rationale: 'Verificar implementación.',
          },
        ],
      })
    } else if (isTaskPlan) {
      content = JSON.stringify({
        summary: 'Plan manual de tarea única',
        subtasks: [
          {
            key: 'm1',
            title: 'Análisis manual',
            description: 'Analizar requerimiento.',
            agent_id: 'analyst',
            depends_on: [],
            priority: 'normal',
            deliverable_kind: 'analysis',
          },
        ],
      })
    } else if (isConsolidate) {
      content = '# Consolidación del Proyecto\n\nTodas las tareas aprobadas se ejecutaron respetando dependencias.'
    } else if (sys.includes('Sos Architect')) {
      content = '## Arquitectura\nContrato modular aprobado.'
    } else if (sys.includes('Sos Coder')) {
      content = '## Implementación\nRutas implementadas en base al contrato.'
    } else if (sys.includes('Sos Tester')) {
      content = '## Pruebas\nSuite de regresión completa.'
    } else if (sys.includes('Sos Reviewer')) {
      content = '## Revisión\nCódigo revisado sin hallazgos críticos.'
    } else {
      content = `Entregable completado con modelo ${parsed?.model}`
    }

    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({
      id: 'chatcmpl-redesign',
      object: 'chat.completion',
      model: parsed?.model ?? 'mock-model',
      choices: [{ index: 0, message: { role: 'assistant', content }, finish_reason: 'stop' }],
      usage: { prompt_tokens: 30, completion_tokens: 20, total_tokens: 50 },
    }))
  })

  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      resolve({
        server,
        port: server.address().port,
        specialistHits,
        allHits,
        setBehavior(next) { behavior = next },
        setFailCoder(v) { failCoder = v },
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
  throw new Error('Server timeout')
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
    await new Promise((r) => setTimeout(r, 40))
  }
  throw new Error(`Execution ${executionId} timed out`)
}

test('Rediseño de Proyectos: modo automático, selección inteligente, aprobación obligatoria, edición, pausa/reanudación y modo manual', async (t) => {
  const dataDir = mkdtempSync(join(tmpdir(), 'freetok-redesign-'))
  const mock = await startMockUpstream()
  const serverPort = 4600 + Math.floor(Math.random() * 400)
  const baseUrl = `http://127.0.0.1:${serverPort}`

  const child = spawn(process.execPath, ['server/src/index.js'], {
    env: {
      ...process.env,
      PORT: String(serverPort),
      FREETOK_DATA: dataDir,
      FREETOK_AGENT_RETRY_DELAY_MS: '15',
      WEB_ORIGIN: baseUrl,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  })

  t.after(() => {
    child.kill('SIGTERM')
    mock.server.close()
    rmSync(dataDir, { recursive: true, force: true })
  })

  await waitForHealth(baseUrl)

  // Users for auth & isolation tests
  const reg1 = await fetch(`${baseUrl}/api/auth/register`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email: 'lead@marketai.test', password: 'password123' }),
  })
  const cookie = cookieFrom(reg1)

  const reg2 = await fetch(`${baseUrl}/api/auth/register`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email: 'outsider@marketai.test', password: 'password123' }),
  })
  const cookie2 = cookieFrom(reg2)

  // Seed mock providers: one available free coding/reasoning model, and one unavailable/paid model
  const { DatabaseSync } = await import('node:sqlite')
  const testDb = new DatabaseSync(join(dataDir, 'freetok.db'))
  testDb.exec(`
    UPDATE providers SET enabled = 0 WHERE source = 'builtin';
    INSERT INTO providers (id, name, base_url, needs_key, keyless_chat, enabled, source, cost_tier, rpm)
    VALUES
      ('mock_free', 'Mock Free Router', 'http://127.0.0.1:${mock.port}/v1', 0, 1, 1, 'custom', 'free', 120),
      ('mock_unavailable', 'Mock Needs Key', 'http://127.0.0.1:${mock.port}/locked/v1', 1, 0, 1, 'custom', 'paid', 60);
    INSERT INTO models (provider_id, model_id, label, context_length, free_tier, supports_chat, supports_tools, supports_reasoning, supports_json, cost_tier, source)
    VALUES
      ('mock_free', 'mock-smart-coder', 'Mock Smart Coder', 131072, 1, 1, 1, NULL, NULL, 'free', 'custom'),
      ('mock_unavailable', 'locked-paid-model', 'Locked Paid Model', 131072, 0, 1, 1, 1, 1, 'paid', 'custom');
  `)
  testDb.close()

  // Scenario 1 & 2: Create automatic project from only Name + Objective + Context
  const autoCreateRes = await fetch(`${baseUrl}/api/projects`, {
    method: 'POST',
    headers: { cookie, 'content-type': 'application/json' },
    body: JSON.stringify({
      name: 'Sistema de Reportes Automático',
      objective: 'Diseñar, implementar y probar un servicio de reportes financieros.',
      context_text: 'Usar SQLite existente y validar seguridad.',
      mode: 'auto',
      auto_plan: true,
    }),
  })
  assert.equal(autoCreateRes.status, 201)
  const autoCreated = await autoCreateRes.json()
  const project = autoCreated.project
  assert.equal(project.mode, 'auto')
  assert.equal(project.plan_status, 'draft', 'el plan debe quedar en borrador esperando aprobación')
  assert.equal(project.approved_at, null)
  assert.match(project.plan_summary, /3 etapas/)
  assert.match(project.plan_scope, /SQLite|API|despliegue/)

  // Verify Coordinator generated multiple tasks + assigned specialists + recorded auditable decisions
  assert.equal(autoCreated.tasks.length, 4)
  assert.deepEqual(autoCreated.tasks.map((t) => t.assigned_agent_id), ['architect', 'coder', 'security', 'tester'])
  assert.ok(autoCreated.tasks.every((t) => t.status === 'planned'), 'ninguna tarea debe haberse iniciado automáticamente')
  assert.equal(mock.specialistHits.length, 0, 'cero ejecuciones de especialistas antes de aprobar')
  assert.ok(project.plan_decisions?.task_decisions?.length === 4, 'decisiones auditables guardadas')

  // Scenario 3: Verify intelligent model selection, agent profile adherence, no invented unknown capabilities
  const coderTask = autoCreated.tasks.find((t) => t.assigned_agent_id === 'coder')
  const archTask = autoCreated.tasks.find((t) => t.assigned_agent_id === 'architect')
  assert.equal(coderTask.route_profile, 'coding', 'debe respetar perfil coding de Coder')
  assert.equal(archTask.route_profile, 'reasoning', 'debe respetar perfil reasoning de Architect')
  assert.equal(coderTask.model, 'auto', 'si preferred_model es auto debe conservar auto para usar el router')
  assert.equal(coderTask.routing_decision.available, true)
  assert.equal(coderTask.routing_decision.resolved_provider_id, 'mock_free')
  assert.equal(coderTask.routing_decision.resolved_model_id, 'mock-smart-coder')
  assert.notEqual(coderTask.routing_decision.resolved_model_id, 'locked-paid-model', 'no debe asignar modelos no disponibles')
  assert.equal(coderTask.routing_decision.provenance.json, 'unknown', 'no debe inventar capacidades desconocidas (supports_json=NULL)')
  assert.equal(coderTask.routing_decision.capabilities.supports_json, null)

  // Scenario 5: Verify NO execution is allowed before approval (both project-level & task-level)
  const blockedProjectRun = await fetch(`${baseUrl}/api/projects/${project.id}/run`, {
    method: 'POST',
    headers: { cookie, 'content-type': 'application/json' },
    body: JSON.stringify({}),
  })
  assert.equal(blockedProjectRun.status, 409)

  const blockedTaskRun = await fetch(`${baseUrl}/api/tasks/${coderTask.id}/run`, {
    method: 'POST',
    headers: { cookie, 'content-type': 'application/json' },
    body: JSON.stringify({ mode: 'direct' }),
  })
  assert.equal(blockedTaskRun.status, 409)
  assert.equal(mock.specialistHits.length, 0)

  // User isolation check before approval
  const otherUserApprove = await fetch(`${baseUrl}/api/projects/${project.id}/approve`, {
    method: 'POST',
    headers: { cookie: cookie2, 'content-type': 'application/json' },
    body: JSON.stringify({}),
  })
  assert.equal(otherUserApprove.status, 404)

  // Scenario 4: Modify plan BEFORE approving (edit task, delete task, add task with dependency)
  const secTask = autoCreated.tasks.find((t) => t.assigned_agent_id === 'security')
  const testerTask = autoCreated.tasks.find((t) => t.assigned_agent_id === 'tester')

  // Edit coder task priority and title
  const editRes = await fetch(`${baseUrl}/api/tasks/${coderTask.id}`, {
    method: 'PATCH',
    headers: { cookie, 'content-type': 'application/json' },
    body: JSON.stringify({ title: 'Implementar API REST optimizada', priority: 'critical' }),
  })
  assert.equal(editRes.status, 200)
  const edited = await editRes.json()
  assert.equal(edited.task.title, 'Implementar API REST optimizada')
  assert.equal(edited.task.priority, 'critical')

  // Delete security task from the draft plan
  const delSec = await fetch(`${baseUrl}/api/tasks/${secTask.id}`, {
    method: 'DELETE',
    headers: { cookie },
  })
  assert.equal(delSec.status, 200)

  // Add a Reviewer task depending on Tester
  const addRev = await fetch(`${baseUrl}/api/projects/${project.id}/tasks`, {
    method: 'POST',
    headers: { cookie, 'content-type': 'application/json' },
    body: JSON.stringify({
      title: 'Revisión final de calidad',
      description: 'Validar código y pruebas finales.',
      assigned_agent_id: 'reviewer',
      priority: 'high',
      depends_on: [testerTask.id],
    }),
  })
  assert.equal(addRev.status, 201)
  const { task: reviewerTask } = await addRev.json()
  assert.deepEqual(reviewerTask.depends_on, [testerTask.id])
  assert.equal(reviewerTask.status, 'planned')

  // Scenario 6: Approve plan explicitly
  const approveRes = await fetch(`${baseUrl}/api/projects/${project.id}/approve`, {
    method: 'POST',
    headers: { cookie, 'content-type': 'application/json' },
    body: JSON.stringify({}),
  })
  assert.equal(approveRes.status, 200)
  const approved = await approveRes.json()
  assert.equal(approved.project.plan_status, 'approved')
  assert.ok(approved.project.approved_at > 0)
  assert.equal(approved.tasks.length, 4, '3 originales restantes + 1 agregada')

  // Scenario 7a: Dependency enforcement when running selected tasks (cannot run coderTask without archTask!)
  const badSelection = await fetch(`${baseUrl}/api/projects/${project.id}/run`, {
    method: 'POST',
    headers: { cookie, 'content-type': 'application/json' },
    body: JSON.stringify({ task_ids: [coderTask.id] }),
  })
  assert.equal(badSelection.status, 400)

  // Scenario 7b & Pause/Resume: Run full project slowly -> Pause -> Resume -> Complete
  mock.setBehavior('slow_tasks')
  const startRunRes = await fetch(`${baseUrl}/api/projects/${project.id}/run`, {
    method: 'POST',
    headers: { cookie, 'content-type': 'application/json' },
    body: JSON.stringify({}),
  })
  assert.equal(startRunRes.status, 201)
  const { execution: runInit } = await startRunRes.json()

  // Wait for Architect to finish and Coder to begin, then pause cleanly
  await new Promise((r) => setTimeout(r, 420))
  const pauseRes = await fetch(`${baseUrl}/api/executions/${runInit.id}/pause`, {
    method: 'POST',
    headers: { cookie },
  })
  assert.equal(pauseRes.status, 200)
  const { execution: pausedExec } = await pauseRes.json()
  assert.equal(pausedExec.status, 'paused')

  // Resume execution and simulate a Coder failure on first resumed attempt so we also test failed-task recovery!
  mock.setBehavior('normal')
  mock.setFailCoder(true)
  const resume1Res = await fetch(`${baseUrl}/api/executions/${pausedExec.id}/resume`, {
    method: 'POST',
    headers: { cookie },
  })
  assert.equal(resume1Res.status, 201)
  const { execution: resume1Init } = await resume1Res.json()
  const failedExec = await pollExecution(baseUrl, cookie, resume1Init.id)
  assert.equal(failedExec.status, 'failed')

  // Verify Architect remained completed (not re-run unnecessarily or preserved!) and Coder failed
  const projAfterFail = await fetch(`${baseUrl}/api/projects/${project.id}`, { headers: { cookie } }).then((r) => r.json())
  assert.equal(projAfterFail.tasks.find((t) => t.id === archTask.id).status, 'completed')
  assert.equal(projAfterFail.tasks.find((t) => t.id === coderTask.id).status, 'failed')

  // Fix Coder fault & safely resume failed tasks!
  mock.setFailCoder(false)
  const resume2Res = await fetch(`${baseUrl}/api/executions/${failedExec.id}/resume`, {
    method: 'POST',
    headers: { cookie },
  })
  assert.equal(resume2Res.status, 201)
  const { execution: resume2Init } = await resume2Res.json()
  const completedExec = await pollExecution(baseUrl, cookie, resume2Init.id)
  assert.equal(completedExec.status, 'completed')
  assert.match(completedExec.final_output, /Consolidación del Proyecto/)

  const finalProject = await fetch(`${baseUrl}/api/projects/${project.id}`, { headers: { cookie } }).then((r) => r.json())
  assert.equal(finalProject.project.status, 'completed')
  assert.ok(finalProject.tasks.every((t) => t.status === 'completed'))
  assert.ok(finalProject.artifacts.some((a) => a.kind === 'consolidation'))
  // Verify Coder received Architect's prior output as context
  const coderHit = mock.specialistHits.find((h) => h.user.includes('Implementar API REST optimizada'))
  assert.ok(coderHit?.user.includes('Contrato modular aprobado'), 'el especialista dependiente debe recibir entregables previos')

  // Scenario 8: Manual project retains all advanced options (task creation, overrides, dependencies, direct & orchestrated run)
  const manualProjRes = await fetch(`${baseUrl}/api/projects`, {
    method: 'POST',
    headers: { cookie, 'content-type': 'application/json' },
    body: JSON.stringify({
      name: 'Proyecto Manual Avanzado',
      objective: 'Controlar manualmente cada tarea y sus overrides.',
      mode: 'manual',
      default_profile: 'fast',
    }),
  })
  assert.equal(manualProjRes.status, 201)
  const { project: manualProj } = await manualProjRes.json()
  assert.equal(manualProj.mode, 'manual')

  const manualTask1Res = await fetch(`${baseUrl}/api/projects/${manualProj.id}/tasks`, {
    method: 'POST',
    headers: { cookie, 'content-type': 'application/json' },
    body: JSON.stringify({
      title: 'Tarea manual con override',
      description: 'Ejecutar con override explícito de perfil y modelo.',
      assigned_agent_id: 'analyst',
      priority: 'critical',
      route_profile: 'free_only',
      model: 'mock-smart-coder',
    }),
  })
  assert.equal(manualTask1Res.status, 201)
  const { task: manualTask1 } = await manualTask1Res.json()
  assert.equal(manualTask1.route_profile, 'free_only')
  assert.equal(manualTask1.model, 'mock-smart-coder')

  // Manual task executes directly without needing project plan approval
  const manualDirectRes = await fetch(`${baseUrl}/api/tasks/${manualTask1.id}/run`, {
    method: 'POST',
    headers: { cookie, 'content-type': 'application/json' },
    body: JSON.stringify({ mode: 'direct' }),
  })
  assert.equal(manualDirectRes.status, 201)
  const { execution: manualExecInit } = await manualDirectRes.json()
  const manualExecDone = await pollExecution(baseUrl, cookie, manualExecInit.id)
  assert.equal(manualExecDone.status, 'completed')
  assert.equal(manualExecDone.steps[0].route_profile, 'free_only')
  assert.equal(manualExecDone.steps[0].model_id, 'mock-smart-coder')
})
