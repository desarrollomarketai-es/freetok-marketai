import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

function startPhase3MockUpstream() {
  const calls = []

  const server = createServer(async (req, res) => {
    const chunks = []
    for await (const c of req) chunks.push(c)
    const raw = Buffer.concat(chunks).toString('utf8')
    const parsed = raw ? JSON.parse(raw) : {}
    const messages = parsed?.messages ?? []
    const sys = String(messages.find((m) => m.role === 'system')?.content ?? '')
    const last = messages.at(-1)
    const toolMessages = messages.filter((m) => m.role === 'tool')
    const hasToolsSchema = Array.isArray(parsed?.tools) && parsed.tools.length > 0

    calls.push({
      model: parsed?.model,
      sysHead: sys.slice(0, 60),
      hasToolsSchema,
      toolCount: toolMessages.length,
      lastRole: last?.role,
    })

    const isProjectPlan = sys.includes('INSTRUCCIONES DE PLANIFICACIÓN ESTRICTA DE PROYECTO')
    const isConsolidate = String(last?.content ?? '').includes('CONSOLIDÁ TODOS LOS RESULTADOS')

    let messagePayload = { role: 'assistant', content: '' }

    if (isProjectPlan) {
      messagePayload.content = JSON.stringify({
        summary: 'Implementar función sum y verificarla con node --test.',
        scope: 'Código y test unitario en workspace aislado.',
        tasks: [
          {
            key: 't1',
            title: 'Escribir módulo sum.mjs y sum.test.mjs',
            description: 'Crear sum.mjs, sum.test.mjs y correr una verificación inicial con node -e.',
            agent_id: 'coder',
            depends_on: [],
            priority: 'high',
            deliverable_kind: 'code',
            rationale: 'Coder dispone de herramientas de archivos y terminal.',
          },
          {
            key: 't2',
            title: 'Ejecutar suite de pruebas sum.test.mjs',
            description: 'Correr node --test sum.test.mjs y validar exit_code 0.',
            agent_id: 'tester',
            depends_on: ['t1'],
            priority: 'high',
            deliverable_kind: 'test_report',
            rationale: 'Tester valida la ejecución real de las pruebas.',
          },
        ],
      })
    } else if (isConsolidate) {
      const userPrompt = String(last?.content ?? '')
      assert.ok(userPrompt.includes('sum.mjs') || userPrompt.includes('pass'), 'Consolidation should receive specialist deliverables')
      messagePayload.content = '# Consolidación Verificada\n\nCoder creó `sum.mjs` y `sum.test.mjs`, recibió aprobación humana para la verificación previa y Tester confirmó que `node --test sum.test.mjs` pasó.'
    } else if (sys.includes('Sos Coder')) {
      if (toolMessages.length === 0) {
        // Native OpenAI tool_calls: write sum.mjs + sum.test.mjs
        messagePayload = {
          role: 'assistant',
          content: '',
          tool_calls: [
            {
              id: 'call_write_sum',
              type: 'function',
              function: {
                name: 'write_file',
                arguments: JSON.stringify({
                  path: 'sum.mjs',
                  content: 'export function sum(a, b) {\n  return a + b;\n}\n',
                }),
              },
            },
            {
              id: 'call_write_test',
              type: 'function',
              function: {
                name: 'write_file',
                arguments: JSON.stringify({
                  path: 'sum.test.mjs',
                  content: "import test from 'node:test';\nimport assert from 'node:assert/strict';\nimport { sum } from './sum.mjs';\n\ntest('sum adds two numbers', () => {\n  assert.equal(sum(2, 3), 5);\n});\n",
                }),
              },
            },
          ],
        }
      } else if (toolMessages.length === 2) {
        // Trigger human approval gate via non-safe node -e command
        messagePayload = {
          role: 'assistant',
          content: '',
          tool_calls: [
            {
              id: 'call_node_eval',
              type: 'function',
              function: {
                name: 'run_command',
                arguments: JSON.stringify({
                  command: 'node',
                  args: ['-e', "console.log('prep-check-ok')"],
                }),
              },
            },
          ],
        }
      } else {
        const evalResult = JSON.parse(String(toolMessages.at(-1)?.content ?? '{}'))
        messagePayload.content = `Implementación lista en sum.mjs y sum.test.mjs. Salida de verificación aprobada: ${String(evalResult.stdout ?? '').trim()}`
      }
    } else if (sys.includes('Sos Tester')) {
      if (toolMessages.length === 0) {
        // Exercise JSON fallback tool invocation in content
        messagePayload.content = JSON.stringify({
          tool_call: {
            name: 'run_command',
            arguments: { command: 'node --test sum.test.mjs' },
          },
        })
      } else {
        const testOut = JSON.parse(String(toolMessages.at(-1)?.content ?? '{}'))
        messagePayload.content = `Pruebas verificadas con exit_code=${testOut.exit_code} ok=${testOut.ok}.\n${testOut.stdout ?? ''}`
      }
    } else {
      messagePayload.content = 'Resultado genérico del agente.'
    }

    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({
      id: 'chatcmpl-phase3',
      object: 'chat.completion',
      model: parsed?.model ?? 'mock-model',
      choices: [{ index: 0, message: messagePayload, finish_reason: messagePayload.tool_calls ? 'tool_calls' : 'stop' }],
      usage: { prompt_tokens: 40, completion_tokens: 25, total_tokens: 65 },
    }))
  })

  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      resolve({ server, port: server.address().port, calls })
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

async function pollExecutionUntilPauseOrEnd(baseUrl, cookie, executionId, timeoutMs = 12_000) {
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

test('Fase 3: workspace seguro, Git, terminal sin shell, aprobaciones humanas, pausa/reanudación de agentes y OpenCode/ECC', async (t) => {
  const tempRoot = mkdtempSync(join(tmpdir(), 'freetok-phase3-'))
  const dataDir = join(tempRoot, 'data')
  const workspacesRoot = join(tempRoot, 'workspaces')
  const projectRepo = join(workspacesRoot, 'demo-repo')
  const outsideDir = join(tempRoot, 'outside')
  const opencodeDir = join(tempRoot, 'opencode-cfg')
  const eccDir = join(tempRoot, 'ecc-cfg')

  mkdirSync(dataDir, { recursive: true })
  mkdirSync(projectRepo, { recursive: true })
  mkdirSync(outsideDir, { recursive: true })
  mkdirSync(opencodeDir, { recursive: true })
  mkdirSync(join(eccDir, 'agents'), { recursive: true })
  mkdirSync(join(eccDir, 'commands'), { recursive: true })
  mkdirSync(join(eccDir, 'skills', 'tdd-strict'), { recursive: true })

  // Secret outside workspace + symlink escape inside workspace
  writeFileSync(join(outsideDir, 'secret.txt'), 'TOP_SECRET_OUTSIDE', 'utf8')
  symlinkSync(join(outsideDir, 'secret.txt'), join(projectRepo, 'escape-link.txt'))

  // Initialize real Git repo inside allowed workspace
  spawnSync('git', ['init'], { cwd: projectRepo, shell: false })
  spawnSync('git', ['config', 'user.email', 'bot@freetok.local'], { cwd: projectRepo, shell: false })
  spawnSync('git', ['config', 'user.name', 'FreeTok Bot'], { cwd: projectRepo, shell: false })
  writeFileSync(join(projectRepo, 'README.md'), '# Demo Repo\n', 'utf8')
  spawnSync('git', ['add', 'README.md'], { cwd: projectRepo, shell: false })
  spawnSync('git', ['commit', '-m', 'init'], { cwd: projectRepo, shell: false })

  // Populate OpenCode + ECC fixture files on host
  writeFileSync(join(opencodeDir, 'opencode.json'), JSON.stringify({
    $schema: 'https://opencode.ai/config.json',
    model: 'freetok/auto:coding',
  }, null, 2))
  writeFileSync(join(eccDir, 'agents', 'code-reviewer.md'), '---\nname: code-reviewer\ndescription: Revisa calidad y seguridad\n---\nVerificar manejo de errores.\n')
  writeFileSync(join(eccDir, 'commands', 'verify.md'), '---\ndescription: Verifica tests antes de entregar\n---\nEjecutar suite de pruebas.\n')
  writeFileSync(join(eccDir, 'skills', 'tdd-strict', 'SKILL.md'), '---\nname: tdd-strict\ndescription: Flujo TDD estricto\n---\nEscribir prueba primero.\n')

  const mock = await startPhase3MockUpstream()
  const serverPort = 5100 + Math.floor(Math.random() * 400)
  const baseUrl = `http://127.0.0.1:${serverPort}`

  const child = spawn(process.execPath, ['server/src/index.js'], {
    env: {
      ...process.env,
      PORT: String(serverPort),
      FREETOK_DATA: dataDir,
      FREETOK_WORKSPACE_ROOT: workspacesRoot,
      OPENCODE_CONFIG_DIR: opencodeDir,
      ECC_DIR: eccDir,
      FREETOK_AGENT_RETRY_DELAY_MS: '15',
      WEB_ORIGIN: baseUrl,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  })

  t.after(() => {
    child.kill('SIGTERM')
    mock.server.close()
    rmSync(tempRoot, { recursive: true, force: true })
  })

  await waitForHealth(baseUrl)

  // Register two users for ownership isolation checks
  const reg1 = await fetch(`${baseUrl}/api/auth/register`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email: 'ops@freetok.test', password: 'password123' }),
  })
  assert.equal(reg1.status, 201)
  const cookie1 = cookieFrom(reg1)

  const reg2 = await fetch(`${baseUrl}/api/auth/register`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email: 'other@freetok.test', password: 'password123' }),
  })
  assert.equal(reg2.status, 201)
  const cookie2 = cookieFrom(reg2)

  // Seed mock provider supporting tools & coding
  const { DatabaseSync } = await import('node:sqlite')
  const testDb = new DatabaseSync(join(dataDir, 'freetok.db'))
  testDb.exec(`
    UPDATE providers SET enabled = 0 WHERE source = 'builtin';
    INSERT INTO providers (id, name, base_url, needs_key, keyless_chat, enabled, source, cost_tier, rpm)
    VALUES ('mock-tools-free', 'Mock Tools Provider', 'http://127.0.0.1:${mock.port}/v1', 0, 1, 1, 'custom', 'free', 120);
    INSERT INTO models (provider_id, model_id, label, context_length, supports_tools, supports_reasoning, supports_json, cost_tier)
    VALUES ('mock-tools-free', 'mock-coder-tools', 'Mock Coder Tools', 64000, 1, 1, 1, 'free');
  `)
  testDb.close()

  // 1. Workspace security: rejecting workspace outside allowed roots
  const badProjRes = await fetch(`${baseUrl}/api/projects`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie: cookie1 },
    body: JSON.stringify({
      name: 'Invalid Workspace',
      objective: 'Should fail',
      mode: 'manual',
      workspace_path: outsideDir,
    }),
  })
  assert.equal(badProjRes.status, 403)

  // 2. Create manual project bound to projectRepo for direct tool & security tests
  const manualProjRes = await fetch(`${baseUrl}/api/projects`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie: cookie1 },
    body: JSON.stringify({
      name: 'Repo Sandbox Manual',
      objective: 'Pruebas de herramientas controladas',
      mode: 'manual',
      workspace_path: projectRepo,
    }),
  })
  assert.equal(manualProjRes.status, 201)
  const { project: manualProject } = await manualProjRes.json()

  // 2a. Path traversal & sensitive files & symlink escape must be blocked (403)
  for (const dangerousPath of ['../outside/secret.txt', '../../data/.vault.key', '.env', 'freetok.db', 'escape-link.txt']) {
    const res = await fetch(`${baseUrl}/api/tools/execute`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie: cookie1 },
      body: JSON.stringify({
        project_id: manualProject.id,
        tool_name: 'read_file',
        args: { path: dangerousPath },
      }),
    })
    assert.equal(res.status, 403, `Expected 403 for ${dangerousPath}`)
  }

  // 2b. Shell operator injection & dangerous binary must be blocked (403)
  for (const cmd of ['node --version && rm -rf /', 'ls | cat', 'echo $(whoami)', 'cat .vault.key']) {
    const res = await fetch(`${baseUrl}/api/tools/execute`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie: cookie1 },
      body: JSON.stringify({
        project_id: manualProject.id,
        tool_name: 'run_command',
        args: { command: cmd },
      }),
    })
    assert.equal(res.status, 403, `Expected 403 for command: ${cmd}`)
  }

  // 2c. Safe read, write, patch, git tools & safe terminal execute directly
  const writeDirect = await fetch(`${baseUrl}/api/tools/execute`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie: cookie1 },
    body: JSON.stringify({
      project_id: manualProject.id,
      tool_name: 'write_file',
      args: { path: 'notes.txt', content: 'linea 1\n' },
    }),
  })
  assert.equal(writeDirect.status, 200)

  const patchDirect = await fetch(`${baseUrl}/api/tools/execute`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie: cookie1 },
    body: JSON.stringify({
      project_id: manualProject.id,
      tool_name: 'patch_file',
      args: { path: 'notes.txt', search: 'linea 1', replace: 'linea 1 editada' },
    }),
  })
  assert.equal(patchDirect.status, 200)
  assert.equal(readFileSync(join(projectRepo, 'notes.txt'), 'utf8'), 'linea 1 editada\n')

  const gitStatusRes = await fetch(`${baseUrl}/api/tools/execute`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie: cookie1 },
    body: JSON.stringify({ project_id: manualProject.id, tool_name: 'git_status', args: {} }),
  })
  assert.equal(gitStatusRes.status, 200)
  const gitStatusBody = await gitStatusRes.json()
  assert.equal(gitStatusBody.result.ok, true)
  assert.ok(gitStatusBody.result.stdout.includes('notes.txt'))

  const nodeVerRes = await fetch(`${baseUrl}/api/tools/execute`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie: cookie1 },
    body: JSON.stringify({ project_id: manualProject.id, tool_name: 'run_command', args: { command: 'node --version' } }),
  })
  assert.equal(nodeVerRes.status, 200)
  const nodeVerBody = await nodeVerRes.json()
  assert.equal(nodeVerBody.result.exit_code, 0)
  assert.ok(nodeVerBody.result.stdout.startsWith('v'))

  // 3. Human approval gate on delete_file (reject leaves file intact; approve executes once)
  const delPending = await fetch(`${baseUrl}/api/tools/execute`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie: cookie1 },
    body: JSON.stringify({ project_id: manualProject.id, tool_name: 'delete_file', args: { path: 'notes.txt' } }),
  })
  assert.equal(delPending.status, 202)
  const delPendingBody = await delPending.json()
  assert.equal(delPendingBody.pending_approval, true)
  assert.equal(existsSync(join(projectRepo, 'notes.txt')), true)

  // User 2 cannot access or decide User 1's approval
  const foreignApprovalRes = await fetch(`${baseUrl}/api/approvals/${delPendingBody.approval.id}`, {
    headers: { cookie: cookie2 },
  })
  assert.equal(foreignApprovalRes.status, 404)

  const rejectRes = await fetch(`${baseUrl}/api/approvals/${delPendingBody.approval.id}/decide`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie: cookie1 },
    body: JSON.stringify({ decision: 'rejected', note: 'No borrar todavía' }),
  })
  assert.equal(rejectRes.status, 200)
  assert.equal(existsSync(join(projectRepo, 'notes.txt')), true)

  // Request again and approve -> deletes notes.txt
  const delPending2 = await fetch(`${baseUrl}/api/tools/execute`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie: cookie1 },
    body: JSON.stringify({ project_id: manualProject.id, tool_name: 'delete_file', args: { path: 'notes.txt' } }),
  })
  assert.equal(delPending2.status, 202)
  const delPending2Body = await delPending2.json()

  const approveRes = await fetch(`${baseUrl}/api/approvals/${delPending2Body.approval.id}/decide`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie: cookie1 },
    body: JSON.stringify({ decision: 'approved', note: 'Autorizado' }),
  })
  assert.equal(approveRes.status, 200)
  const approveBody = await approveRes.json()
  assert.equal(approveBody.tool_execution.status, 'completed')
  assert.equal(existsSync(join(projectRepo, 'notes.txt')), false)

  // 4. OpenCode & ECC discovery, sync, manual catalog, and honest CLI check
  const oeRes = await fetch(`${baseUrl}/api/integrations/opencode-ecc`, { headers: { cookie: cookie1 } })
  assert.equal(oeRes.status, 200)
  const oeBody = await oeRes.json()
  assert.equal(oeBody.host.opencode.config_found, true)
  assert.equal(oeBody.host.ecc.configured, true)
  assert.ok(oeBody.host.ecc.discovered_count >= 3)
  assert.equal(oeBody.host.opencode.cli_installed, false)
  assert.ok(oeBody.host.vps_requirements.notes.length >= 1)

  const syncRes = await fetch(`${baseUrl}/api/integrations/opencode-ecc/sync`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie: cookie1 },
    body: JSON.stringify({}),
  })
  assert.equal(syncRes.status, 200)
  const syncBody = await syncRes.json()
  assert.ok(syncBody.synced >= 4)

  const eccToolRes = await fetch(`${baseUrl}/api/tools/execute`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie: cookie1 },
    body: JSON.stringify({ project_id: manualProject.id, tool_name: 'ecc_catalog', args: {} }),
  })
  assert.equal(eccToolRes.status, 200)
  const eccToolBody = await eccToolRes.json()
  assert.ok(eccToolBody.result.data.ecc_agents.some((i) => i.name === 'code-reviewer'))
  assert.ok(eccToolBody.result.data.ecc_commands.some((i) => i.name === 'verify'))
  assert.ok(eccToolBody.result.data.ecc_skills.some((i) => i.name === 'tdd-strict'))

  // 5. Autonomous Project Workflow: Plan -> Approve -> Coder writes -> Approval pause -> Approve & Resume -> Tester verifies -> Consolidate
  const autoRepo = join(workspacesRoot, 'auto-app')
  mkdirSync(autoRepo, { recursive: true })

  const autoProjRes = await fetch(`${baseUrl}/api/projects`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie: cookie1 },
    body: JSON.stringify({
      name: 'Calculadora Verificada',
      objective: 'Crear sum.mjs y sum.test.mjs y verificarlos con pruebas reales',
      mode: 'auto',
      auto_plan: true,
      workspace_path: autoRepo,
      workspace_policy: { approval_mode: 'balanced' },
    }),
  })
  assert.equal(autoProjRes.status, 201)
  const { project: autoProj } = await autoProjRes.json()
  assert.equal(autoProj.plan_status, 'draft')

  const approvePlanRes = await fetch(`${baseUrl}/api/projects/${autoProj.id}/approve`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie: cookie1 },
    body: JSON.stringify({}),
  })
  assert.equal(approvePlanRes.status, 200)

  const runAutoRes = await fetch(`${baseUrl}/api/projects/${autoProj.id}/run`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie: cookie1 },
    body: JSON.stringify({}),
  })
  assert.equal(runAutoRes.status, 201)
  const { execution: startedExec } = await runAutoRes.json()

  // Should pause in waiting_approval when Coder requests `node -e`
  const waitingExec = await pollExecutionUntilPauseOrEnd(baseUrl, cookie1, startedExec.id)
  assert.equal(waitingExec.status, 'waiting_approval')
  assert.equal(existsSync(join(autoRepo, 'sum.mjs')), true)
  assert.equal(existsSync(join(autoRepo, 'sum.test.mjs')), true)
  const pendingApp = waitingExec.approvals.find((a) => a.status === 'pending')
  assert.ok(pendingApp, 'Expected pending approval attached to waiting_approval execution')
  assert.equal(pendingApp.tool_name, 'run_command')

  // Approve and auto-resume execution through Coder -> Tester -> Consolidation
  const decideAutoRes = await fetch(`${baseUrl}/api/approvals/${pendingApp.id}/decide`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie: cookie1 },
    body: JSON.stringify({ decision: 'approved', auto_resume: true }),
  })
  assert.equal(decideAutoRes.status, 200)
  const decideAutoBody = await decideAutoRes.json()
  assert.ok(decideAutoBody.resumed_execution?.id, 'Expected auto_resume to launch resumed_execution')

  const completedExec = await pollExecutionUntilPauseOrEnd(baseUrl, cookie1, decideAutoBody.resumed_execution.id)
  assert.equal(completedExec.status, 'completed')
  assert.ok(completedExec.final_output.includes('Consolidación Verificada'))

  const projToolExecRes = await fetch(`${baseUrl}/api/tools/executions?project_id=${autoProj.id}`, {
    headers: { cookie: cookie1 },
  })
  assert.equal(projToolExecRes.status, 200)
  const { executions: projToolExecs } = await projToolExecRes.json()
  assert.ok(projToolExecs.some((te) => te.tool_name === 'write_file' && te.status === 'completed'))
  assert.ok(projToolExecs.some((te) => te.tool_name === 'run_command' && te.exit_code === 0 && te.stdout.includes('prep-check-ok')))
  assert.ok(projToolExecs.some((te) => te.tool_name === 'run_command' && te.exit_code === 0 && te.args?.command === 'node --test sum.test.mjs'))

  // Verify steps captured tool_calls
  const coderStep = completedExec.steps.find((s) => s.agent_id === 'coder')
  const testerStep = completedExec.steps.find((s) => s.agent_id === 'tester')
  assert.ok(coderStep.tool_calls.length >= 3)
  assert.ok(testerStep.tool_calls.some((tc) => tc.tool_name === 'run_command' && tc.ok && tc.exit_code === 0))

  // 6. Rejecting an approval on a paused execution cleanly marks execution & task failed (never completed)
  const strictRepo = join(workspacesRoot, 'strict-app')
  mkdirSync(strictRepo, { recursive: true })
  const strictProjRes = await fetch(`${baseUrl}/api/projects`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie: cookie1 },
    body: JSON.stringify({
      name: 'Strict Reject Test',
      objective: 'Verificar fallo limpio al rechazar aprobación',
      mode: 'manual',
      workspace_path: strictRepo,
      workspace_policy: { approval_mode: 'strict' },
    }),
  })
  const { project: strictProj } = await strictProjRes.json()
  const strictTaskRes = await fetch(`${baseUrl}/api/projects/${strictProj.id}/tasks`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie: cookie1 },
    body: JSON.stringify({
      title: 'Escribir archivo bajo política estricta',
      description: 'Debe requerir aprobación y fallar si se rechaza.',
      assigned_agent_id: 'coder',
    }),
  })
  const { task: strictTask } = await strictTaskRes.json()
  const runStrictTask = await fetch(`${baseUrl}/api/tasks/${strictTask.id}/run`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie: cookie1 },
    body: JSON.stringify({ mode: 'direct' }),
  })
  assert.equal(runStrictTask.status, 201)
  const { execution: strictExec } = await runStrictTask.json()
  const strictWaiting = await pollExecutionUntilPauseOrEnd(baseUrl, cookie1, strictExec.id)
  assert.equal(strictWaiting.status, 'waiting_approval')

  const strictPending = strictWaiting.approvals.find((a) => a.status === 'pending')
  const rejectStrict = await fetch(`${baseUrl}/api/approvals/${strictPending.id}/decide`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie: cookie1 },
    body: JSON.stringify({ decision: 'rejected', note: 'Bloqueado en auditoría' }),
  })
  assert.equal(rejectStrict.status, 200)
  const rejectStrictBody = await rejectStrict.json()
  assert.equal(rejectStrictBody.execution.status, 'failed')
  assert.equal(existsSync(join(strictRepo, 'sum.mjs')), false)
})
