import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { spawn } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { createServer } from 'node:http'
import { createServer as createNetServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

async function freePort() {
  const server = createNetServer()
  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  const { port } = server.address()
  await new Promise((resolve) => server.close(resolve))
  return port
}

const EXPECTED_BUILTIN_IDS = [
  'agnes', 'ainative', 'aionlabs', 'cerebras', 'cohere', 'electronhub',
  'gemini', 'groq', 'huggingface', 'iteracompute', 'kenari', 'kilo',
  'llm7', 'llmtr', 'mistral', 'nvidia', 'ollama', 'openrouter',
  'ovh', 'router9', 'septor', 'siliconflow', 'simplellm', 'zai',
]

function startMockUpstream() {
  const state = {
    hits: [],
    failProviders: new Set(),
    delayMsByPath: new Map(),
  }
  const server = createServer(async (req, res) => {
    const chunks = []
    for await (const c of req) chunks.push(c)
    const bodyText = Buffer.concat(chunks).toString('utf8')
    let parsed = null
    try { parsed = bodyText ? JSON.parse(bodyText) : null } catch { /* ignore */ }

    const urlPath = req.url || '/'
    state.hits.push({ url: urlPath, model: parsed?.model, stream: Boolean(parsed?.stream), headers: req.headers })

    const delay = state.delayMsByPath.get(urlPath) ?? 0
    if (delay > 0) await new Promise((r) => setTimeout(r, delay))

    if (urlPath.startsWith('/fail/')) {
      res.writeHead(429, {
        'content-type': 'application/json',
        'retry-after': '30',
      })
      return res.end(JSON.stringify({ error: { message: 'Rate limit too fast, slow down' } }))
    }

    if (parsed?.stream) {
      res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8' })
      const model = parsed.model
      if (parsed.tools?.length) {
        res.write(`data: ${JSON.stringify({ choices: [{ index: 0, delta: { role: 'assistant', tool_calls: [{ index: 0, id: 'call_1', type: 'function', function: { name: 'list_files', arguments: '{"path":"/tmp"}' } }] } }] })}\n\n`)
        res.write(`data: ${JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }], usage: { prompt_tokens: 12, completion_tokens: 8, total_tokens: 20 } })}\n\n`)
        res.write('data: [DONE]\n\n')
        return res.end()
      }
      res.write(`data: ${JSON.stringify({ choices: [{ index: 0, delta: { role: 'assistant', reasoning: 'Paso 1: pensar.' } }] })}\n\n`)
      res.write(`data: ${JSON.stringify({ choices: [{ index: 0, delta: { content: `Hola desde ${model}` } }] })}\n\n`)
      res.write(`data: ${JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 10, completion_tokens: 6, total_tokens: 16 } })}\n\n`)
      res.write('data: [DONE]\n\n')
      return res.end()
    }

    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({
      id: 'chatcmpl-mock-1',
      object: 'chat.completion',
      model: parsed?.model ?? 'mock-model',
      choices: [{
        index: 0,
        message: { role: 'assistant', content: `JSON ok desde ${parsed?.model}` },
        finish_reason: 'stop',
      }],
      usage: { prompt_tokens: 9, completion_tokens: 5, total_tokens: 14 },
    }))
  })

  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address()
      resolve({ server, port: addr.port, state })
    })
  })
}

async function waitForHealth(baseUrl) {
  for (let i = 0; i < 100; i++) {
    try {
      const res = await fetch(`${baseUrl}/api/health`)
      if (res.ok) return await res.json()
    } catch { /* wait */ }
    await new Promise((r) => setTimeout(r, 100))
  }
  throw new Error('NEXORA server did not start in time')
}

function cookieFrom(res) {
  const raw = res.headers.get('set-cookie') || ''
  return raw.split(';')[0]
}

test('Fase 1: Chat consolidado, Router inteligente y compatibilidad /v1', async (t) => {
  const dataDir = mkdtempSync(join(tmpdir(), 'nexora-phase1-'))
  const mock = await startMockUpstream()
  const serverPort = await freePort()
  const baseUrl = `http://127.0.0.1:${serverPort}`

  const child = spawn(process.execPath, ['server/src/index.js'], {
    env: {
      ...process.env,
      PORT: String(serverPort),
      NEXORA_DATA: dataDir,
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
  assert.equal(health.providers, 24, 'deben conservarse los 24 proveedores originales')

  // 1. Register user & keep session cookie
  const regRes = await fetch(`${baseUrl}/api/auth/register`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email: 'marketai-test@example.com', password: 'password123' }),
  })
  assert.equal(regRes.status, 201)
  const cookie = cookieFrom(regRes)
  assert.ok(cookie.startsWith('nexora_session='))

  // Session cookies remain usable, but only a one-way digest is persisted.
  const sessionToken = cookie.slice('nexora_session='.length)
  const { DatabaseSync: SessionDatabase } = await import('node:sqlite')
  const sessionDb = new SessionDatabase(join(dataDir, 'nexora.db'))
  const storedSession = sessionDb.prepare('SELECT id FROM sessions').get()
  assert.equal(storedSession.id, createHash('sha256').update(sessionToken).digest('hex'))
  assert.notEqual(storedSession.id, sessionToken)
  sessionDb.close()

  // Unknown accounts and incorrect passwords share the same public response.
  const unknownLogin = await fetch(`${baseUrl}/api/auth/login`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email: 'missing-account@example.com', password: 'wrong-password' }),
  })
  const wrongPasswordLogin = await fetch(`${baseUrl}/api/auth/login`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email: 'marketai-test@example.com', password: 'wrong-password' }),
  })
  assert.equal(unknownLogin.status, 401)
  assert.equal(wrongPasswordLogin.status, 401)
  assert.deepEqual(await unknownLogin.json(), await wrongPasswordLogin.json())

  // 2. Verify all 24 builtin providers are present
  const provRes = await fetch(`${baseUrl}/api/providers`, { headers: { cookie } })
  assert.equal(provRes.status, 200)
  const provJson = await provRes.json()
  assert.equal(provJson.providers.length, 24)
  const actualIds = provJson.providers.map((p) => p.id).sort()
  assert.deepEqual(actualIds, [...EXPECTED_BUILTIN_IDS].sort())

  // 3. Create API token to verify /v1 bearer auth compatibility
  const tokRes = await fetch(`${baseUrl}/api/tokens`, {
    method: 'POST',
    headers: { cookie, 'content-type': 'application/json' },
    body: JSON.stringify({ name: 'test-agent' }),
  })
  assert.equal(tokRes.status, 201)
  const tokJson = await tokRes.json()
  assert.ok(tokJson.token.startsWith('nxr_'))
  const bearer = `Bearer ${tokJson.token}`

  // 4. Verify /v1/models OpenAI compatibility
  const v1ModelsRes = await fetch(`${baseUrl}/v1/models`, { headers: { authorization: bearer } })
  assert.equal(v1ModelsRes.status, 200)
  const v1Models = await v1ModelsRes.json()
  assert.equal(v1Models.object, 'list')
  assert.equal(v1Models.data[0].id, 'auto')
  assert.ok(v1Models.data.length > 1)

  // 5. Seed two controlled mock providers directly in the isolated test DB
  // to test routing profiles, latency/success scoring, fallback, JSON & SSE without external API keys.
  const { DatabaseSync } = await import('node:sqlite')
  const testDb = new DatabaseSync(join(dataDir, 'nexora.db'))
  testDb.exec(`
    INSERT INTO providers (id, name, base_url, needs_key, keyless_chat, enabled, source, cost_tier)
    VALUES
      ('mock_fast', 'Mock Fast', 'http://127.0.0.1:${mock.port}/fast/v1', 0, 1, 1, 'custom', 'free'),
      ('mock_fail', 'Mock Fail', 'http://127.0.0.1:${mock.port}/fail/v1', 0, 1, 1, 'custom', 'free'),
      ('mock_tools', 'Mock Tools', 'http://127.0.0.1:${mock.port}/tools/v1', 0, 1, 1, 'custom', 'free');
    INSERT INTO models (provider_id, model_id, label, context_length, free_tier, supports_chat, supports_tools, supports_reasoning, cost_tier, source)
    VALUES
      ('mock_fast', 'mock-shared-model', 'Mock Fast Model', 131072, 1, 1, 0, 0, 'free', 'custom'),
      ('mock_fail', 'mock-shared-model', 'Mock Fail Model', 131072, 1, 1, 0, 0, 'free', 'custom'),
      ('mock_tools', 'mock-coder-pro', 'Mock Coder Pro', 131072, 1, 1, 1, 1, 'free', 'custom');
  `)
  const now = Date.now()
  testDb.prepare(`
    INSERT INTO request_log (user_id, provider_id, model, status, http_status, latency_ms, prompt_tokens, completion_tokens, created_at)
    VALUES
      (1, 'mock_fast', 'mock-shared-model', 'ok', 200, 120, 10, 10, ?),
      (1, 'mock_fast', 'mock-shared-model', 'ok', 200, 140, 10, 10, ?),
      (1, 'mock_fail', 'mock-shared-model', 'error', 429, 900, 10, 0, ?),
      (1, 'mock_tools', 'mock-coder-pro', 'ok', 200, 1800, 10, 10, ?)
  `).run(now - 5000, now - 4000, now - 3000, now - 2000)
  testDb.close()

  // 6. Test routing profiles & explainable preview (/api/router/profiles & /api/router/preview)
  const profRes = await fetch(`${baseUrl}/api/router/profiles`, { headers: { cookie } })
  assert.equal(profRes.status, 200)
  const profJson = await profRes.json()
  const profileIds = profJson.profiles.map((p) => p.id)
  for (const required of ['balanced', 'coding', 'reasoning', 'fast', 'research', 'analysis', 'quality', 'free_only']) {
    assert.ok(profileIds.includes(required), `falta perfil ${required}`)
  }

  const prevFastRes = await fetch(`${baseUrl}/api/router/preview`, {
    method: 'POST',
    headers: { cookie, 'content-type': 'application/json' },
    body: JSON.stringify({ model: 'mock-shared-model', profile: 'fast', messages: [{ role: 'user', content: 'hola' }] }),
  })
  assert.equal(prevFastRes.status, 200)
  const prevFast = await prevFastRes.json()
  assert.equal(prevFast.selected?.provider_id, 'mock_fast', 'el perfil fast debe elegir mock_fast sobre mock_fail')
  assert.ok(prevFast.selected?.reason.includes('perfil fast'))
  assert.ok(prevFast.ranked.length >= 2)

  const prevCodingRes = await fetch(`${baseUrl}/api/router/preview`, {
    method: 'POST',
    headers: { cookie, 'content-type': 'application/json' },
    body: JSON.stringify({ model: 'auto:coding', requires_tools: true, messages: [{ role: 'user', content: 'edita archivo' }] }),
  })
  assert.equal(prevCodingRes.status, 200)
  const prevCoding = await prevCodingRes.json()
  assert.equal(prevCoding.profile.id, 'coding')
  assert.ok(prevCoding.ranked.some((r) => r.provider_id === 'mock_tools' && r.capabilities.supports_tools))

  // 6b. Test free_only profile excludes paid models and keeps free models
  const dbCheck = new DatabaseSync(join(dataDir, 'nexora.db'))
  dbCheck.exec(`
    INSERT INTO providers (id, name, base_url, needs_key, keyless_chat, enabled, source, cost_tier)
    VALUES ('mock_paid', 'Mock Paid', 'http://127.0.0.1:${mock.port}/paid/v1', 0, 1, 1, 'custom', 'paid');
    INSERT INTO models (provider_id, model_id, label, context_length, free_tier, supports_chat, cost_tier, source)
    VALUES ('mock_paid', 'mock-paid-only', 'Mock Paid Only', 131072, 0, 1, 'paid', 'custom');
  `)
  dbCheck.close()

  const prevFreeRes = await fetch(`${baseUrl}/api/router/preview`, {
    method: 'POST',
    headers: { cookie, 'content-type': 'application/json' },
    body: JSON.stringify({ model: 'auto:free_only', messages: [{ role: 'user', content: 'hola' }] }),
  })
  assert.equal(prevFreeRes.status, 200)
  const prevFree = await prevFreeRes.json()
  assert.equal(prevFree.profile.id, 'free_only')
  const paidEntry = prevFree.ranked.find((r) => r.provider_id === 'mock_paid')
  if (paidEntry) {
    assert.equal(paidEntry.available, false)
    assert.equal(paidEntry.status, 'filtered_cost')
  }

  // 7. Test /v1/chat/completions non-streaming JSON + route headers + OpenAI payload
  const jsonChatRes = await fetch(`${baseUrl}/v1/chat/completions`, {
    method: 'POST',
    headers: { authorization: bearer, 'content-type': 'application/json' },
    body: JSON.stringify({
      model: 'mock-shared-model',
      route_profile: 'fast',
      messages: [{ role: 'user', content: 'di ok' }],
    }),
  })
  assert.equal(jsonChatRes.status, 200)
  assert.equal(jsonChatRes.headers.get('x-provider'), 'mock_fast')
  assert.equal(jsonChatRes.headers.get('x-model'), 'mock-shared-model')
  assert.equal(jsonChatRes.headers.get('x-route-profile'), 'fast')
  assert.ok(jsonChatRes.headers.get('x-route-reason'))
  const jsonChat = await jsonChatRes.json()
  assert.equal(jsonChat.provider, 'mock_fast')
  assert.equal(jsonChat.choices[0].message.content, 'JSON ok desde mock-shared-model')

  // 7b. Test fallback when one provider returns 429 (mock_only_fail -> mock_fallback via same model)
  const dbFallback = new DatabaseSync(join(dataDir, 'nexora.db'))
  dbFallback.exec(`
    INSERT INTO models (provider_id, model_id, label, context_length, free_tier, supports_chat, cost_tier, source)
    VALUES
      ('mock_fail', 'mock-fallback-model', 'Fail First', 131072, 1, 1, 'free', 'custom'),
      ('mock_fast', 'mock-fallback-model', 'Fast Backup', 131072, 1, 1, 'free', 'custom');
  `)
  dbFallback.close()
  const fbRes = await fetch(`${baseUrl}/v1/chat/completions`, {
    method: 'POST',
    headers: { authorization: bearer, 'content-type': 'application/json' },
    body: JSON.stringify({
      model: 'mock-fallback-model',
      messages: [{ role: 'user', content: 'prueba fallback' }],
    }),
  })
  assert.equal(fbRes.status, 200)
  assert.equal(fbRes.headers.get('x-provider'), 'mock_fast')

  // 8. Test /v1/chat/completions SSE streaming with reasoning + usage AND tool_calls
  const sseRes = await fetch(`${baseUrl}/v1/chat/completions`, {
    method: 'POST',
    headers: { authorization: bearer, 'content-type': 'application/json' },
    body: JSON.stringify({
      model: 'mock-coder-pro',
      stream: true,
      messages: [{ role: 'user', content: 'explica' }],
    }),
  })
  assert.equal(sseRes.status, 200)
  assert.equal(sseRes.headers.get('x-provider'), 'mock_tools')
  const sseText = await sseRes.text()
  assert.match(sseText, /"reasoning":"Paso 1: pensar\."/)
  assert.match(sseText, /"content":"Hola desde mock-coder-pro"/)
  assert.match(sseText, /\[DONE\]/)

  const toolSseRes = await fetch(`${baseUrl}/v1/chat/completions`, {
    method: 'POST',
    headers: { authorization: bearer, 'content-type': 'application/json' },
    body: JSON.stringify({
      model: 'mock-coder-pro',
      stream: true,
      tools: [{ type: 'function', function: { name: 'list_files', parameters: { type: 'object' } } }],
      messages: [{ role: 'user', content: 'lista /tmp' }],
    }),
  })
  assert.equal(toolSseRes.status, 200)
  const toolSseText = await toolSseRes.text()
  assert.match(toolSseText, /"tool_calls"/)
  assert.match(toolSseText, /"finish_reason":"tool_calls"/)

  // 9. Test Chat persistence: create, save messages with reasoning/provider/model/metadata, reload, rename, delete
  const convRes = await fetch(`${baseUrl}/api/chat/conversations`, {
    method: 'POST',
    headers: { cookie, 'content-type': 'application/json' },
    body: JSON.stringify({
      title: 'Prueba MarketAI',
      model: 'auto',
      system_prompt: 'Sos asistente técnico',
      route_profile: 'coding',
      max_tokens: 4096,
    }),
  })
  assert.equal(convRes.status, 201)
  const convCreated = await convRes.json()

  const saveRes = await fetch(`${baseUrl}/api/chat/conversations/${convCreated.id}/messages`, {
    method: 'POST',
    headers: { cookie, 'content-type': 'application/json' },
    body: JSON.stringify({
      messages: [
        { role: 'user', content: 'Hola' },
        {
          role: 'assistant',
          content: 'Respuesta final',
          reasoning: 'Cadena de pensamiento guardada',
          provider_id: 'mock_tools',
          model_id: 'mock-coder-pro',
          metadata: { route_profile: 'coding', latency_ms: 350 },
        },
      ],
    }),
  })
  assert.equal(saveRes.status, 200)

  const getConvRes = await fetch(`${baseUrl}/api/chat/conversations/${convCreated.id}`, { headers: { cookie } })
  assert.equal(getConvRes.status, 200)
  const getConv = await getConvRes.json()
  assert.equal(getConv.conversation.system_prompt, 'Sos asistente técnico')
  assert.equal(getConv.conversation.route_profile, 'coding')
  assert.equal(getConv.conversation.max_tokens, 4096)
  assert.equal(getConv.messages.length, 2)
  assert.equal(getConv.messages[1].reasoning, 'Cadena de pensamiento guardada')
  assert.equal(getConv.messages[1].provider_id, 'mock_tools')
  assert.equal(getConv.messages[1].model_id, 'mock-coder-pro')
  assert.equal(getConv.messages[1].metadata.latency_ms, 350)

  // Rename conversation
  const patchRes = await fetch(`${baseUrl}/api/chat/conversations/${convCreated.id}`, {
    method: 'PATCH',
    headers: { cookie, 'content-type': 'application/json' },
    body: JSON.stringify({ title: 'Renombrada MarketAI' }),
  })
  assert.equal(patchRes.status, 200)
  const patchJson = await patchRes.json()
  assert.equal(patchJson.conversation.title, 'Renombrada MarketAI')

  // Delete conversation
  const delRes = await fetch(`${baseUrl}/api/chat/conversations/${convCreated.id}`, {
    method: 'DELETE',
    headers: { cookie },
  })
  assert.equal(delRes.status, 200)
  const afterDel = await fetch(`${baseUrl}/api/chat/conversations/${convCreated.id}`, { headers: { cookie } })
  assert.equal(afterDel.status, 404)

  // Verify re-seeding never wipes out custom providers
  const healthAfter = await fetch(`${baseUrl}/api/health`).then((r) => r.json())
  assert.ok(healthAfter.providers >= 24)
})
