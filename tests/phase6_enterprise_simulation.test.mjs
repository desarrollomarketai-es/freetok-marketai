import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { DatabaseSync } from 'node:sqlite'
import { createServer as createNetServer } from 'node:net'
import { createServer as createHttpServer } from 'node:http'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

async function freePort() {
  const server = createNetServer()
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const port = server.address().port
  await new Promise((resolve) => server.close(resolve))
  return port
}

async function waitForHealth(url, child, getLogs) {
  for (let i = 0; i < 80; i++) {
    const startupLogs = getLogs()
    if (child.exitCode !== null) throw new Error(`NEXORA exited during startup:\n${startupLogs}`)
    // Do not accept a health response from another test's server if its port
    // was allocated in the small gap between freePort() and child.listen().
    if (!startupLogs.includes('NEXORA API  http://0.0.0.0:')) {
      await new Promise((resolve) => setTimeout(resolve, 100))
      continue
    }
    try {
      const response = await fetch(url)
      if (response.ok) return response.json()
    } catch { /* wait for this child process to finish binding */ }
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
  throw new Error(`NEXORA startup timeout:\n${getLogs()}`)
}

async function stopProcess(child) {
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

function startScenarioProvider() {
  const requests = []
  const server = createHttpServer(async (req, res) => {
    const chunks = []
    for await (const chunk of req) chunks.push(chunk)
    const request = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')
    requests.push({ url: req.url, model: request.model, messages: request.messages })
    const system = (request.messages || [])
      .filter((message) => message.role === 'system')
      .map((message) => String(message.content || ''))
      .join('\n')
    let content

    if (system.includes('INSTRUCCIONES DE PLANIFICACIÓN ESTRICTA DE PROYECTO')) {
      content = JSON.stringify({
        summary: 'Plan de investigación simulado con entregables verificables.',
        scope: 'Validación documental de la oportunidad, sin ejecutar cambios externos.',
        tasks: [
          {
            key: 'research_task_1',
            title: 'Analizar demanda y competencia',
            description: 'Preparar un análisis de demanda, segmentos y competidores usando únicamente la información disponible en el contexto.',
            agent_id: 'architect',
            depends_on: [],
            priority: 'high',
            deliverable_kind: 'research',
            rationale: 'El especialista asignado al departamento puede preparar el diagnóstico.',
          },
        ],
      })
    } else if (system.includes('PREPARACIÓN DE INFORME OPERATIVO PARA DIRECCIÓN GENERAL')) {
      content = JSON.stringify({
        category: 'progress',
        priority: 'normal',
        title: 'Informe simulado de investigación',
        summary: 'El especialista completó el diagnóstico de prueba y dejó un entregable verificable.',
        details: 'Este informe fue generado por el proveedor controlado de simulación. No representa datos reales de mercado ni actividad comercial.',
      })
    } else {
      content = '## Entregable de simulación\n\nEl especialista procesó la tarea asignada.\n\n- Resultado: completado en entorno controlado.\n- Evidencia: respuesta emitida por el proveedor simulado.\n- Limitación: no se consultaron fuentes externas ni se realizaron acciones reales.'
    }

    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({
      id: `chatcmpl-simulation-${requests.length}`,
      object: 'chat.completion',
      model: request.model || 'mock-enterprise-model',
      choices: [{ index: 0, message: { role: 'assistant', content }, finish_reason: 'stop' }],
      usage: { prompt_tokens: 40, completion_tokens: 60, total_tokens: 100 },
    }))
  })

  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve({
      server,
      port: server.address().port,
      requests,
    }))
  })
}

test('NEXORA enterprise simulation: department plans, executes a specialist, consolidates and publishes a DGO report', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'nexora-enterprise-simulation-'))
  const appPort = await freePort()
  const provider = await startScenarioProvider()
  const child = spawn(process.execPath, ['server/src/index.js'], {
    cwd: process.cwd(),
    env: {
      ...process.env,
      PORT: String(appPort),
      NEXORA_DATA: dataDir,
      NEXORA_REGISTRATION_MODE: 'open',
      NEXORA_UPSTREAM_TIMEOUT_MS: '5000',
      NODE_ENV: 'test',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  let logs = ''
  child.stdout.on('data', (chunk) => { logs += chunk.toString() })
  child.stderr.on('data', (chunk) => { logs += chunk.toString() })
  const baseUrl = `http://127.0.0.1:${appPort}`
  const dbPath = join(dataDir, 'nexora.db')

  try {
    await waitForHealth(`${baseUrl}/api/health`, child, () => logs)
    const register = await fetch(`${baseUrl}/api/auth/register`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email: 'simulation-owner@nexora.test', password: 'password123' }),
    })
    assert.equal(register.status, 201)
    const cookie = (register.headers.get('set-cookie') || '').split(';')[0]
    const headers = { cookie, 'content-type': 'application/json' }

    const initialized = await fetch(`${baseUrl}/api/organization/initialize`, { method: 'POST', headers })
    assert.equal(initialized.status, 201)
    const structure = await initialized.json()
    const research = structure.departments.find((department) => department.code === 'investigacion-innovacion')
    assert.ok(research, 'the independent Research & Innovation department must exist')

    const director = research.assignments.find((assignment) => assignment.is_department_head)
    assert.ok(director)
    const profile = await fetch(`${baseUrl}/api/organization/assignments/${director.id}/director-profile`, {
      method: 'PATCH',
      headers,
      body: JSON.stringify({
        mission: 'Validar oportunidades con evidencia y elevar resultados a Dirección General.',
        instructions: 'Coordinar investigación documental, delegar a especialistas asignados y reportar únicamente resultados observados.',
        responsibilities: ['Investigación', 'Validación de oportunidades', 'Informes a Dirección General'],
      }),
    })
    assert.equal(profile.status, 200)

    const specialist = research.assignments.find((assignment) => !assignment.is_department_head)
    assert.ok(specialist, 'the department must have at least one assigned specialist')
    const db = new DatabaseSync(dbPath)
    db.exec('PRAGMA busy_timeout = 5000')
    db.prepare(`
      INSERT INTO providers (id, name, base_url, needs_key, keyless_chat, enabled, source, cost_tier, rpm)
      VALUES (?, ?, ?, 0, 1, 1, 'custom', 'free', 120)
    `).run('mock-enterprise-simulation', 'NEXORA Enterprise Simulation', `http://127.0.0.1:${provider.port}/v1`)
    db.prepare(`
      INSERT INTO models (provider_id, model_id, label, context_length, supports_tools, supports_reasoning, supports_json, cost_tier)
      VALUES ('mock-enterprise-simulation', 'mock/enterprise-simulation', 'Enterprise Simulation Model', 64000, 1, 0, 1, 'free')
    `).run()
    db.close()

    const planResponse = await fetch(`${baseUrl}/api/organization/departments/${research.id}/plans`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ objective: 'Validar una oportunidad de producto mediante un diagnóstico de investigación simulado.' }),
    })
    assert.equal(planResponse.status, 201, JSON.stringify(await planResponse.clone().json()))
    const plan = await planResponse.json()
    assert.ok(plan.project?.id)
    assert.ok(Array.isArray(plan.tasks) && plan.tasks.length > 0, JSON.stringify(plan))
    assert.equal(plan.plan_error, undefined)
    assert.equal(plan.approval_required, true)
    assert.equal(plan.execution_started, false)
    assert.ok(plan.tasks.every((task) => task.assigned_agent_id === specialist.agent_id),
      'the generated plan must use only the department specialist roster')

    const approval = await fetch(`${baseUrl}/api/organization/departments/${research.id}/plans/${plan.project.id}/approve`, {
      method: 'POST', headers,
    })
    assert.equal(approval.status, 200, JSON.stringify(await approval.clone().json()))
    assert.equal((await approval.json()).approval_required, false)

    const start = await fetch(`${baseUrl}/api/organization/departments/${research.id}/plans/${plan.project.id}/run`, {
      method: 'POST', headers,
    })
    assert.equal(start.status, 201, JSON.stringify(await start.clone().json()))
    const execution = (await start.json()).execution
    assert.ok(execution?.id)

    let finalExecution = null
    const deadline = Date.now() + 20000
    while (Date.now() < deadline) {
      const status = await fetch(`${baseUrl}/api/executions/${execution.id}`, { headers })
      assert.equal(status.status, 200)
      finalExecution = (await status.json()).execution
      if (!['queued', 'planning', 'running', 'consolidating', 'paused'].includes(finalExecution.status)) break
      await new Promise((resolve) => setTimeout(resolve, 50))
    }
    assert.equal(finalExecution?.status, 'completed', JSON.stringify(finalExecution))
    assert.ok(finalExecution.final_output, 'Coordinator must consolidate the specialist deliverable')

    const verificationDb = new DatabaseSync(dbPath)
    const tasks = verificationDb.prepare('SELECT id, status, assigned_agent_id FROM tasks WHERE project_id = ?').all(plan.project.id)
    const artifacts = verificationDb.prepare('SELECT id, task_id, agent_id, content FROM artifacts WHERE project_id = ?').all(plan.project.id)
    const steps = verificationDb.prepare('SELECT phase, status FROM execution_steps WHERE execution_id = ?').all(execution.id)
    verificationDb.close()
    assert.ok(tasks.length >= 1 && tasks.every((task) => task.status === 'completed'))
    assert.ok(artifacts.some((artifact) => artifact.agent_id === specialist.agent_id && artifact.content.includes('Entregable de simulación')))
    assert.ok(steps.some((step) => step.phase === 'delegate' && step.status === 'completed'))
    assert.ok(steps.some((step) => step.phase === 'consolidate' && step.status === 'completed'))

    const progressResponse = await fetch(`${baseUrl}/api/organization/departments/${research.id}/plans`, { headers })
    assert.equal(progressResponse.status, 200)
    const monitoredPlan = (await progressResponse.json()).plans.find((item) => item.id === plan.project.id)
    assert.ok(monitoredPlan?.latest_execution)
    assert.equal(monitoredPlan.latest_execution.id, execution.id)
    assert.ok(monitoredPlan.latest_execution.final_output)
    assert.ok(Array.isArray(monitoredPlan.latest_execution.steps))
    assert.ok(monitoredPlan.latest_execution.steps.some((step) => step.phase === 'delegate' && step.output_text))
    assert.ok(Array.isArray(monitoredPlan.artifacts))
    assert.ok(monitoredPlan.artifacts.some((artifact) => artifact.agent_id === specialist.agent_id))
    assert.ok(monitoredPlan.tasks.every((task) => Object.hasOwn(task, 'result_summary')))

    const reportDraftResponse = await fetch(`${baseUrl}/api/organization/departments/${research.id}/reports/generate`, {
      method: 'POST', headers,
    })
    assert.equal(reportDraftResponse.status, 201, JSON.stringify(await reportDraftResponse.clone().json()))
    const reportDraft = (await reportDraftResponse.json()).report
    assert.equal(reportDraft.status, 'draft')
    assert.equal(reportDraft.source_project_id, plan.project.id)
    assert.equal(reportDraft.source_execution_id, execution.id)

    const publish = await fetch(`${baseUrl}/api/organization/departments/${research.id}/reports/${reportDraft.id}/publish`, {
      method: 'POST', headers,
    })
    assert.equal(publish.status, 200)
    assert.equal((await publish.json()).report.status, 'published')

    const dgoReports = await fetch(`${baseUrl}/api/executive/reports`, { headers })
    assert.equal(dgoReports.status, 200)
    const reports = (await dgoReports.json()).reports
    assert.ok(reports.some((report) => report.id === reportDraft.id && report.department_name === 'Investigación e Innovación'))
    assert.ok(provider.requests.length >= 3, 'the simulation must call the mock provider for planning, specialist execution and reporting')
  } finally {
    await stopProcess(child)
    await new Promise((resolve) => provider.server.close(resolve))
    rmSync(dataDir, { recursive: true, force: true })
  }
})
