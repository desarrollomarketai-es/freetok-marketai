import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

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

function startMockUpstream() {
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

    calls.push({ sys: sys.slice(0, 50), hasToolsSchema, toolCount: toolMessages.length })

    let messagePayload = { role: 'assistant', content: '' }

    if (sys.includes('STRICT_NO_TOOLS_AGENT')) {
      // Attempt to emit a JSON tool_call even when no tools are authorized
      if (toolMessages.length === 0 && !String(last?.content ?? '').includes('Herramienta')) {
        messagePayload.content = JSON.stringify({ tool_call: { name: 'list_files', arguments: { path: '.' } } })
      } else {
        messagePayload.content = 'Completado sin herramientas.'
      }
    } else if (sys.includes('Sos Coder')) {
      if (toolMessages.length === 0) {
        messagePayload = {
          role: 'assistant',
          content: '',
          tool_calls: [
            {
              id: 'call_w1',
              type: 'function',
              function: {
                name: 'write_file',
                arguments: JSON.stringify({ path: 'app.mjs', content: 'export const x = 42\n' }),
              },
            },
            {
              id: 'call_w2',
              type: 'function',
              function: {
                name: 'write_file',
                arguments: JSON.stringify({
                  path: 'app.test.mjs',
                  content: "import test from 'node:test';\nimport assert from 'node:assert/strict';\nimport { x } from './app.mjs';\ntest('x is 42', () => assert.equal(x, 42));\n",
                }),
              },
            },
          ],
        }
      } else if (toolMessages.length === 2) {
        messagePayload = {
          role: 'assistant',
          content: '',
          tool_calls: [
            {
              id: 'call_eval',
              type: 'function',
              function: {
                name: 'run_command',
                arguments: JSON.stringify({ command: 'node', args: ['-e', "console.log('eval-ok')"] }),
              },
            },
          ],
        }
      } else if (toolMessages.length === 3) {
        messagePayload = {
          role: 'assistant',
          content: '',
          tool_calls: [
            {
              id: 'call_test',
              type: 'function',
              function: {
                name: 'run_command',
                arguments: JSON.stringify({ command: 'node --test app.test.mjs' }),
              },
            },
          ],
        }
      } else {
        messagePayload.content = 'Implementado y probado con éxito.'
      }
    } else {
      messagePayload.content = 'OK'
    }

    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({
      id: 'chatcmpl-hardening',
      object: 'chat.completion',
      model: parsed?.model ?? 'mock-model',
      choices: [{ index: 0, message: messagePayload, finish_reason: messagePayload.tool_calls ? 'tool_calls' : 'stop' }],
      usage: { prompt_tokens: 20, completion_tokens: 15, total_tokens: 35 },
    }))
  })

  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve({ server, port: server.address().port, calls }))
  })
}

test('Fase A Hardening: workspace ROOT excluido, symlinks internos/externos, aprobaciones atómicas, permisos, historial unificado, CORS y terminal', async (t) => {
  const tempRoot = mkdtempSync(join(tmpdir(), 'freetok-fase-a-'))
  const dataDir = join(tempRoot, 'data')
  const workspacesRoot = join(dataDir, 'workspaces')
  const repoDir = join(workspacesRoot, 'sec-repo')
  const outsideDir = join(tempRoot, 'outside')

  mkdirSync(repoDir, { recursive: true })
  mkdirSync(outsideDir, { recursive: true })

  // Fixtures for symlink & sensitive file bypass attempts
  writeFileSync(join(outsideDir, 'secret.txt'), 'OUTSIDE_SECRET', 'utf8')
  writeFileSync(join(repoDir, '.env'), 'SECRET_ENV=1\n', 'utf8')
  writeFileSync(join(repoDir, 'normal.txt'), 'hola mundo\n', 'utf8')

  spawnSync('git', ['init'], { cwd: repoDir, shell: false })
  spawnSync('git', ['config', 'user.email', 'sec@freetok.local'], { cwd: repoDir, shell: false })
  spawnSync('git', ['config', 'user.name', 'Sec Bot'], { cwd: repoDir, shell: false })
  spawnSync('git', ['add', 'normal.txt'], { cwd: repoDir, shell: false })
  spawnSync('git', ['commit', '-m', 'init'], { cwd: repoDir, shell: false })

  // Symlinks: internal sensitive (no . or / in link name!), git config, external, dangling, dir escape
  symlinkSync('.env', join(repoDir, 'secretlink'))
  symlinkSync('.git/config', join(repoDir, 'gitcfglink'))
  symlinkSync(join(outsideDir, 'secret.txt'), join(repoDir, 'extlink'))
  symlinkSync(join(outsideDir, 'missing.txt'), join(repoDir, 'danglinglink'))
  symlinkSync('..', join(repoDir, 'dirlink'))

  const mock = await startMockUpstream()
  const serverPort = 5600 + Math.floor(Math.random() * 400)
  const baseUrl = `http://127.0.0.1:${serverPort}`

  // Boot WITHOUT FREETOK_WORKSPACE_ROOT so we verify default allowed_roots excludes server ROOT!
  const child = spawn(process.execPath, ['server/src/index.js'], {
    env: {
      ...process.env,
      PORT: String(serverPort),
      FREETOK_DATA: dataDir,
      FREETOK_WORKSPACE_ROOT: '',
      FREETOK_ALLOW_SELF_WORKSPACE: '0',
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

  // 7a. CORS restriction: foreign Origin rejected on OPTIONS and mutating POST; no ACAO leaked on GET
  const badPreflight = await fetch(`${baseUrl}/api/auth/login`, {
    method: 'OPTIONS',
    headers: { origin: 'https://evil.attacker' },
  })
  assert.equal(badPreflight.status, 403)
  assert.equal(badPreflight.headers.get('access-control-allow-origin'), null)

  const badCorsPost = await fetch(`${baseUrl}/api/auth/login`, {
    method: 'POST',
    headers: { origin: 'https://evil.attacker', 'content-type': 'application/json' },
    body: JSON.stringify({ email: 'x@y.z', password: 'password123' }),
  })
  assert.equal(badCorsPost.status, 403)
  assert.equal(badCorsPost.headers.get('access-control-allow-origin'), null)

  const badCorsGet = await fetch(`${baseUrl}/api/health`, {
    headers: { origin: 'https://evil.attacker' },
  })
  assert.equal(badCorsGet.status, 200)
  assert.equal(badCorsGet.headers.get('access-control-allow-origin'), null)

  const okPreflight = await fetch(`${baseUrl}/api/health`, {
    method: 'OPTIONS',
    headers: { origin: baseUrl },
  })
  assert.equal(okPreflight.status, 204)
  assert.equal(okPreflight.headers.get('access-control-allow-origin'), baseUrl)

  // Register user
  const regRes = await fetch(`${baseUrl}/api/auth/register`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email: 'sec@freetok.test', password: 'password123' }),
  })
  assert.equal(regRes.status, 201)
  const cookie = cookieFrom(regRes)

  // Seed mock provider
  const { DatabaseSync } = await import('node:sqlite')
  const testDb = new DatabaseSync(join(dataDir, 'freetok.db'))
  testDb.exec(`
    UPDATE providers SET enabled = 0 WHERE source = 'builtin';
    INSERT INTO providers (id, name, base_url, needs_key, keyless_chat, enabled, source, cost_tier, rpm)
    VALUES ('mock-sec-free', 'Mock Sec Provider', 'http://127.0.0.1:${mock.port}/v1', 0, 1, 1, 'custom', 'free', 120);
    INSERT INTO models (provider_id, model_id, label, context_length, supports_tools, supports_reasoning, supports_json, cost_tier)
    VALUES ('mock-sec-free', 'mock-sec-model', 'Mock Sec Model', 64000, 1, 1, 1, 'free');
  `)
  testDb.close()

  // 2. Default allowed_roots must NOT contain FreeTok server ROOT
  const catRes = await fetch(`${baseUrl}/api/tools/catalog`, { headers: { cookie } })
  assert.equal(catRes.status, 200)
  const catBody = await catRes.json()
  assert.ok(!catBody.allowed_roots.includes(process.cwd()), 'Server ROOT must NOT be in default allowed_roots')

  const rootProjRes = await fetch(`${baseUrl}/api/projects`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie },
    body: JSON.stringify({ name: 'Root Escape', objective: 'Must reject ROOT', mode: 'manual', workspace_path: process.cwd() }),
  })
  assert.equal(rootProjRes.status, 403)

  // Create valid project inside data/workspaces
  const projRes = await fetch(`${baseUrl}/api/projects`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie },
    body: JSON.stringify({ name: 'Sec Sandbox', objective: 'Security checks', mode: 'manual', workspace_path: repoDir }),
  })
  assert.equal(projRes.status, 201)
  const { project } = await projRes.json()

  // 3a. Symlink & path validation on file tools (internal sensitive symlinks, external, dangling, dirlink)
  for (const dangerous of ['secretlink', 'gitcfglink', 'extlink', 'danglinglink', 'dirlink/outside/secret.txt', '.env', '.git/config']) {
    const r = await fetch(`${baseUrl}/api/tools/execute`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify({ project_id: project.id, tool_name: 'read_file', args: { path: dangerous } }),
    })
    assert.equal(r.status, 403, `read_file must block ${dangerous}`)
  }

  for (const dangerous of ['secretlink', 'danglinglink', 'dirlink/evil.txt']) {
    const w = await fetch(`${baseUrl}/api/tools/execute`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify({ project_id: project.id, tool_name: 'write_file', args: { path: dangerous, content: 'pwn' } }),
    })
    assert.equal(w.status, 403, `write_file must block ${dangerous}`)
  }

  // 3b. Symlink & path validation in run_command (even without '.' or '/' in argument!)
  for (const cmd of [
    'cat secretlink',
    'cat gitcfglink',
    'cat extlink',
    'head --lines=5 secretlink',
    'cat --file=secretlink',
    'ls dirlink',
    'cat ~/secret',
  ]) {
    const r = await fetch(`${baseUrl}/api/tools/execute`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify({ project_id: project.id, tool_name: 'run_command', args: { command: cmd } }),
    })
    assert.equal(r.status, 403, `run_command must block: ${cmd}`)
  }

  // 8. Interpreter & flag smuggling hardening
  for (const cmd of [
    'sh -c id',
    'bash -c ls',
    'python3 -c print(1)',
    'perl -e 1',
    'env ls',
    '/bin/ls',
    'find . -exec id ;',
    'node --test -e "1+1"',
    'node --test --import=./normal.txt',
    'node --test --require=./normal.txt',
    'node --test --env-file=.env',
    'node --inspect',
    'git -c core.pager=id status',
    'git -cuser.name=evil status',
    'git --git-dir=/tmp status',
    'git --work-tree=/tmp status',
    'git diff --ext-diff',
    'npm run test --script-shell=/bin/sh',
    'npm --prefix=/tmp test',
  ]) {
    const r = await fetch(`${baseUrl}/api/tools/execute`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify({ project_id: project.id, tool_name: 'run_command', args: { command: cmd } }),
    })
    assert.equal(r.status, 403, `run_command must reject dangerous command/flag: ${cmd}`)
  }

  // 1a. Concurrent approval decisions: only 1 succeeds, 1 gets 409, and approval_id cannot be replayed
  writeFileSync(join(repoDir, 'disposable.txt'), 'delete-me', 'utf8')
  const pending1 = await fetch(`${baseUrl}/api/tools/execute`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie },
    body: JSON.stringify({ project_id: project.id, tool_name: 'delete_file', args: { path: 'disposable.txt' } }),
  })
  assert.equal(pending1.status, 202)
  const { approval: app1 } = await pending1.json()

  const [decA, decB] = await Promise.all([
    fetch(`${baseUrl}/api/approvals/${app1.id}/decide`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify({ decision: 'approved' }),
    }),
    fetch(`${baseUrl}/api/approvals/${app1.id}/decide`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify({ decision: 'approved' }),
    }),
  ])
  const decideStatuses = [decA.status, decB.status].sort()
  assert.deepEqual(decideStatuses, [200, 409], 'Concurrent decide requests must allow only one approval')
  const winnerBody = decA.status === 200 ? await decA.json() : await decB.json()
  assert.equal(winnerBody.approval.status, 'consumed')
  assert.ok(winnerBody.approval.consumed_at > 0)
  assert.equal(existsSync(join(repoDir, 'disposable.txt')), false)

  // Replay attack with already consumed approval_id via /api/tools/execute
  writeFileSync(join(repoDir, 'disposable.txt'), 'should-survive', 'utf8')
  const replayRes = await fetch(`${baseUrl}/api/tools/execute`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie },
    body: JSON.stringify({
      project_id: project.id,
      tool_name: 'delete_file',
      args: { path: 'disposable.txt' },
      approval_id: app1.id,
    }),
  })
  assert.equal(replayRes.status, 403)
  assert.equal(existsSync(join(repoDir, 'disposable.txt')), true)

  // 1b. Concurrent replay race directly on /api/tools/execute with an 'approved' approval
  const pending2 = await fetch(`${baseUrl}/api/tools/execute`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie },
    body: JSON.stringify({ project_id: project.id, tool_name: 'delete_file', args: { path: 'disposable.txt' } }),
  })
  assert.equal(pending2.status, 202)
  const { approval: app2 } = await pending2.json()

  // Simulate an 'approved' unconsumed row and fire 3 concurrent execute requests
  const raceDb = new DatabaseSync(join(dataDir, 'freetok.db'))
  raceDb.prepare(`UPDATE approvals SET status = 'approved', decided_at = ? WHERE id = ?`).run(Date.now(), app2.id)
  raceDb.close()

  const raceExecs = await Promise.all([1, 2, 3].map(() => (
    fetch(`${baseUrl}/api/tools/execute`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify({
        project_id: project.id,
        tool_name: 'delete_file',
        args: { path: 'disposable.txt' },
        approval_id: app2.id,
      }),
    })
  )))
  const raceStatuses = raceExecs.map((r) => r.status).sort()
  assert.deepEqual(raceStatuses, [200, 403, 403], 'Only one concurrent /tools/execute may consume an approved approval_id')
  assert.equal(existsSync(join(repoDir, 'disposable.txt')), false)

  // 4. allowed_tools = [] means ZERO tools authorized (never full access)
  const customAgRes = await fetch(`${baseUrl}/api/agents`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie },
    body: JSON.stringify({
      name: 'NoToolsAgent',
      role: 'Solo texto',
      system_prompt: 'STRICT_NO_TOOLS_AGENT',
      tools_enabled: true,
      allowed_tools: [],
    }),
  })
  assert.equal(customAgRes.status, 201)
  const { agent: noToolsAgent } = await customAgRes.json()
  assert.deepEqual(noToolsAgent.allowed_tools, [])

  const noToolTaskRes = await fetch(`${baseUrl}/api/projects/${project.id}/tasks`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie },
    body: JSON.stringify({
      title: 'Tarea sin herramientas',
      description: 'No debe recibir schemas de tools ni poder ejecutar list_files.',
      assigned_agent_id: noToolsAgent.id,
    }),
  })
  assert.equal(noToolTaskRes.status, 201)
  const { task: noToolTask } = await noToolTaskRes.json()

  const callsBefore = mock.calls.length
  const runNoTool = await fetch(`${baseUrl}/api/tasks/${noToolTask.id}/run`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie },
    body: JSON.stringify({ mode: 'direct' }),
  })
  assert.equal(runNoTool.status, 201)
  const { execution: noToolExecInit } = await runNoTool.json()
  const noToolExec = await pollExecutionUntilPauseOrEnd(baseUrl, cookie, noToolExecInit.id)
  const newCalls = mock.calls.slice(callsBefore)
  assert.ok(newCalls.length >= 1)
  assert.equal(newCalls[0].hasToolsSchema, false, 'Agent with allowed_tools=[] must NOT receive tool schemas')
  assert.equal(noToolExec.tool_executions.length, 0, 'Agent with allowed_tools=[] must NOT execute any tool')

  // 5. Agent reset must restore allowed_tools_json
  const patchCoder = await fetch(`${baseUrl}/api/agents/coder`, {
    method: 'PATCH',
    headers: { 'content-type': 'application/json', cookie },
    body: JSON.stringify({ allowed_tools: ['read_file'], tools_enabled: false }),
  })
  assert.equal(patchCoder.status, 200)
  const patchedCoder = (await patchCoder.json()).agent
  assert.deepEqual(patchedCoder.allowed_tools, ['read_file'])
  assert.equal(patchedCoder.tools_enabled, false)

  const resetCoderRes = await fetch(`${baseUrl}/api/agents/coder/reset`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie },
    body: JSON.stringify({}),
  })
  assert.equal(resetCoderRes.status, 200)
  const resetCoder = (await resetCoderRes.json()).agent
  assert.equal(resetCoder.tools_enabled, true)
  assert.equal(resetCoder.customized, false)
  assert.ok(resetCoder.allowed_tools.includes('write_file'))
  assert.ok(resetCoder.allowed_tools.includes('delete_file'))
  assert.ok(resetCoder.allowed_tools.includes('run_command'))

  // 6. Unified execution lineage across original waiting_approval E1 and resumed E2
  const lineageTaskRes = await fetch(`${baseUrl}/api/projects/${project.id}/tasks`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie },
    body: JSON.stringify({
      title: 'Escribir app y probar',
      description: 'Usa write_file, node -e (con aprobación) y node --test.',
      assigned_agent_id: 'coder',
    }),
  })
  assert.equal(lineageTaskRes.status, 201)
  const { task: lineageTask } = await lineageTaskRes.json()

  const runE1 = await fetch(`${baseUrl}/api/tasks/${lineageTask.id}/run`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie },
    body: JSON.stringify({ mode: 'direct' }),
  })
  assert.equal(runE1.status, 201)
  const { execution: e1Init } = await runE1.json()
  const e1Waiting = await pollExecutionUntilPauseOrEnd(baseUrl, cookie, e1Init.id)
  assert.equal(e1Waiting.status, 'waiting_approval')
  const pendingNodeEval = e1Waiting.approvals.find((a) => a.status === 'pending')
  assert.ok(pendingNodeEval)

  const decideLineage = await fetch(`${baseUrl}/api/approvals/${pendingNodeEval.id}/decide`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie },
    body: JSON.stringify({ decision: 'approved', auto_resume: true }),
  })
  assert.equal(decideLineage.status, 200)
  const { resumed_execution: e2Init } = await decideLineage.json()
  assert.ok(e2Init?.id && e2Init.id !== e1Waiting.id)

  const e2Done = await pollExecutionUntilPauseOrEnd(baseUrl, cookie, e2Init.id)
  assert.equal(e2Done.status, 'completed')
  assert.deepEqual(e2Done.lineage_execution_ids, [e1Waiting.id, e2Done.id])
  assert.ok(e2Done.tool_executions.some((te) => te.execution_id === e1Waiting.id && te.tool_name === 'write_file'))
  assert.ok(e2Done.tool_executions.some((te) => te.execution_id === e1Waiting.id && te.tool_name === 'run_command' && te.stdout.includes('eval-ok')))
  assert.ok(e2Done.tool_executions.some((te) => te.execution_id === e2Done.id && te.tool_name === 'run_command' && te.args?.command === 'node --test app.test.mjs'))
  assert.ok(e2Done.approvals.some((ap) => ap.id === pendingNodeEval.id && ap.status === 'consumed'))

  const toolExecsLineageRes = await fetch(`${baseUrl}/api/tools/executions?execution_id=${e2Done.id}`, {
    headers: { cookie },
  })
  assert.equal(toolExecsLineageRes.status, 200)
  const { executions: toolExecsLineage } = await toolExecsLineageRes.json()
  assert.ok(toolExecsLineage.some((te) => te.execution_id === e1Waiting.id))
  assert.ok(toolExecsLineage.some((te) => te.execution_id === e2Done.id))
})

test('Fase A Hardening: modos seguros de registro (first_user, invite, closed) y rate limiting auth', async (t) => {
  // Mode 1: first_user + tight auth rate limit
  const temp1 = mkdtempSync(join(tmpdir(), 'freetok-reg-first-'))
  const port1 = 5900 + Math.floor(Math.random() * 200)
  const url1 = `http://127.0.0.1:${port1}`
  const child1 = spawn(process.execPath, ['server/src/index.js'], {
    env: {
      ...process.env,
      PORT: String(port1),
      FREETOK_DATA: temp1,
      WEB_ORIGIN: url1,
      FREETOK_REGISTRATION_MODE: 'first_user',
      FREETOK_RATE_LIMIT_AUTH_MAX: '3',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  })

  t.after(() => {
    child1.kill('SIGTERM')
    rmSync(temp1, { recursive: true, force: true })
  })

  await waitForHealth(url1)
  const cfgBefore = await (await fetch(`${url1}/api/auth/config`)).json()
  assert.equal(cfgBefore.registration_mode, 'first_user')
  assert.equal(cfgBefore.can_register, true)

  const firstReg = await fetch(`${url1}/api/auth/register`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email: 'admin@freetok.test', password: 'password123' }),
  })
  assert.equal(firstReg.status, 201)

  const cfgAfter = await (await fetch(`${url1}/api/auth/config`)).json()
  assert.equal(cfgAfter.can_register, false)

  const secondReg = await fetch(`${url1}/api/auth/register`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email: 'intruder@freetok.test', password: 'password123' }),
  })
  assert.equal(secondReg.status, 403)

  // Rate limit on /api/auth/login (limit = 3, so 4th attempt must be 429)
  for (let i = 0; i < 3; i++) {
    const r = await fetch(`${url1}/api/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email: 'admin@freetok.test', password: 'wrongpass' }),
    })
    assert.equal(r.status, 401)
  }
  const limited = await fetch(`${url1}/api/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email: 'admin@freetok.test', password: 'wrongpass' }),
  })
  assert.equal(limited.status, 429)
  assert.ok(Number(limited.headers.get('retry-after')) >= 1)

  // Mode 2: invite mode
  const temp2 = mkdtempSync(join(tmpdir(), 'freetok-reg-invite-'))
  const port2 = port1 + 250
  const url2 = `http://127.0.0.1:${port2}`
  const child2 = spawn(process.execPath, ['server/src/index.js'], {
    env: {
      ...process.env,
      PORT: String(port2),
      FREETOK_DATA: temp2,
      WEB_ORIGIN: url2,
      FREETOK_REGISTRATION_MODE: 'invite',
      FREETOK_INVITE_CODE: 'ftk-invite-2026',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  })

  t.after(() => {
    child2.kill('SIGTERM')
    rmSync(temp2, { recursive: true, force: true })
  })

  await waitForHealth(url2)
  const noCode = await fetch(`${url2}/api/auth/register`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email: 'user1@freetok.test', password: 'password123' }),
  })
  assert.equal(noCode.status, 403)

  const validCode = await fetch(`${url2}/api/auth/register`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email: 'user1@freetok.test', password: 'password123', invite_code: 'ftk-invite-2026' }),
  })
  assert.equal(validCode.status, 201)
})
