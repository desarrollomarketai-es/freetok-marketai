import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

function startMockDiscoveryAndChatServer() {
  let discoveryMode = 'rich'
  const hits = []

  const server = createServer(async (req, res) => {
    const chunks = []
    for await (const c of req) chunks.push(c)
    const bodyText = Buffer.concat(chunks).toString('utf8')
    let parsed = null
    try { parsed = bodyText ? JSON.parse(bodyText) : null } catch { /* ignore */ }
    const urlPath = req.url || '/'
    hits.push({ method: req.method, url: urlPath, model: parsed?.model })

    if (urlPath.endsWith('/models')) {
      res.writeHead(200, { 'content-type': 'application/json' })
      if (discoveryMode === 'rich') {
        return res.end(JSON.stringify({
          data: [
            {
              id: 'rich-coder-vision',
              name: 'Rich Coder Vision',
              context_length: 131072,
              supported_parameters: ['tools', 'tool_choice', 'response_format', 'reasoning'],
              architecture: { input_modalities: ['text', 'image'], output_modalities: ['text'] },
              pricing: { prompt: '0', completion: '0' },
            },
            {
              id: 'opaque-model',
            },
            {
              id: 'paid-only-model',
              context_length: 65536,
              pricing: { prompt: '0.002', completion: '0.006' },
            },
          ],
        }))
      }
      return res.end(JSON.stringify({
        data: [
          {
            id: 'rich-coder-vision',
            name: 'Rich Coder Vision',
          },
          {
            id: 'opaque-model',
          },
        ],
      }))
    }

    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({
      id: 'chatcmpl-p15',
      object: 'chat.completion',
      model: parsed?.model ?? 'mock',
      choices: [{ index: 0, message: { role: 'assistant', content: `ok ${parsed?.model}` }, finish_reason: 'stop' }],
      usage: { prompt_tokens: 5, completion_tokens: 3, total_tokens: 8 },
    }))
  })

  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      resolve({
        server,
        port: server.address().port,
        hits,
        setDiscoveryMode(mode) { discoveryMode = mode },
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
  throw new Error('FreeTok server did not start in time')
}

function cookieFrom(res) {
  return (res.headers.get('set-cookie') || '').split(';')[0]
}

test('Fase 1.5: Costos, métricas por modelo, proveniencia, cuotas, discovery y 8 perfiles diferenciados', async (t) => {
  const dataDir = mkdtempSync(join(tmpdir(), 'freetok-phase15-'))
  const mock = await startMockDiscoveryAndChatServer()
  const serverPort = 3700 + Math.floor(Math.random() * 400)
  const baseUrl = `http://127.0.0.1:${serverPort}`

  const child = spawn(process.execPath, ['server/src/index.js'], {
    env: {
      ...process.env,
      PORT: String(serverPort),
      FREETOK_DATA: dataDir,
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

  const regRes = await fetch(`${baseUrl}/api/auth/register`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email: 'phase15@example.com', password: 'password123' }),
  })
  assert.equal(regRes.status, 201)
  const cookie = cookieFrom(regRes)

  const tokRes = await fetch(`${baseUrl}/api/tokens`, {
    method: 'POST',
    headers: { cookie, 'content-type': 'application/json' },
    body: JSON.stringify({ name: 'p15-agent' }),
  })
  assert.equal(tokRes.status, 201)
  const { token } = await tokRes.json()
  const bearer = `Bearer ${token}`

  const { DatabaseSync } = await import('node:sqlite')
  const testDb = new DatabaseSync(join(dataDir, 'freetok.db'))

  // 1. Verify Kilo inherits 200 RPM from providers table and OVH has 2 RPM
  const quotaRes = await fetch(`${baseUrl}/api/usage/quota`, { headers: { cookie } })
  assert.equal(quotaRes.status, 200)
  const quotaJson = await quotaRes.json()
  const kiloQuota = quotaJson.providers.find((p) => p.provider_id === 'kilo')
  const ovhQuota = quotaJson.providers.find((p) => p.provider_id === 'ovh')
  assert.equal(kiloQuota?.rpm_limit, 200)
  assert.equal(kiloQuota?.limits_source, 'inherited')
  assert.equal(ovhQuota?.rpm_limit, 2)

  // Verify providers with unknown cost don't default to free
  const huggingfaceRow = testDb.prepare('SELECT cost_tier FROM providers WHERE id = ?').get('huggingface')
  const nvidiaRow = testDb.prepare('SELECT cost_tier FROM providers WHERE id = ?').get('nvidia')
  assert.equal(huggingfaceRow.cost_tier, 'credits')
  assert.equal(nvidiaRow.cost_tier, 'unknown')

  // 2. Discovery metadata extraction & preservation without inventing missing fields
  testDb.exec(`
    INSERT INTO providers (id, name, base_url, needs_key, keyless_chat, enabled, source, cost_tier, rpm)
    VALUES ('mock_disc', 'Mock Discovery', 'http://127.0.0.1:${mock.port}/disc/v1', 0, 0, 1, 'custom', 'unknown', 60);
    INSERT INTO models (provider_id, model_id, label, free_tier, supports_chat, cost_tier, source)
    VALUES ('mock_disc', 'custom-locked', 'Custom Locked', 1, 1, 'credits', 'custom');
  `)

  const probe1Res = await fetch(`${baseUrl}/api/discovery/probe/mock_disc`, {
    method: 'POST',
    headers: { cookie },
  })
  assert.equal(probe1Res.status, 200)
  const probe1 = await probe1Res.json()
  assert.equal(probe1.ok, true)
  assert.equal(probe1.models_seen, 3)

  const richRow = testDb.prepare('SELECT * FROM models WHERE provider_id = ? AND model_id = ?').get('mock_disc', 'rich-coder-vision')
  assert.equal(richRow.context_length, 131072)
  assert.equal(richRow.supports_tools, 1)
  assert.equal(richRow.supports_json, 1)
  assert.equal(richRow.supports_reasoning, 1)
  assert.equal(richRow.supports_vision, 1)
  assert.equal(richRow.free_tier, 1)
  assert.equal(richRow.cost_tier, 'free')
  assert.equal(richRow.source, 'discovered')
  assert.deepEqual(JSON.parse(richRow.input_modalities), ['text', 'image'])
  assert.deepEqual(JSON.parse(richRow.output_modalities), ['text'])
  assert.equal(JSON.parse(richRow.pricing_json).prompt, '0')

  const opaqueRow = testDb.prepare('SELECT * FROM models WHERE provider_id = ? AND model_id = ?').get('mock_disc', 'opaque-model')
  assert.equal(opaqueRow.context_length, null)
  assert.equal(opaqueRow.supports_tools, null)
  assert.equal(opaqueRow.supports_reasoning, null)
  assert.equal(opaqueRow.supports_vision, null)
  assert.equal(opaqueRow.supports_json, null)
  assert.equal(opaqueRow.free_tier, null)
  assert.equal(opaqueRow.cost_tier, null)

  // Second probe omits rich fields -> COALESCE must preserve previously captured metadata
  mock.setDiscoveryMode('minimal')
  const probe2Res = await fetch(`${baseUrl}/api/discovery/probe/mock_disc`, {
    method: 'POST',
    headers: { cookie },
  })
  assert.equal(probe2Res.status, 200)
  const richAfterMinimal = testDb.prepare('SELECT * FROM models WHERE provider_id = ? AND model_id = ?').get('mock_disc', 'rich-coder-vision')
  assert.equal(richAfterMinimal.context_length, 131072)
  assert.equal(richAfterMinimal.supports_tools, 1)
  assert.equal(richAfterMinimal.supports_json, 1)
  assert.equal(richAfterMinimal.supports_vision, 1)
  const customAfterProbe = testDb.prepare('SELECT * FROM models WHERE provider_id = ? AND model_id = ?').get('mock_disc', 'custom-locked')
  assert.equal(customAfterProbe.source, 'custom')
  assert.equal(customAfterProbe.cost_tier, 'credits')

  // Disable mock_disc before testing isolated router scenarios so only controlled models participate alongside builtins
  testDb.exec(`UPDATE providers SET enabled = 0 WHERE id = 'mock_disc';`)

  // 3. No single-request cross-model inheritance & provenance levels (unknown vs estimated vs measured)
  testDb.exec(`
    INSERT INTO providers (id, name, base_url, needs_key, keyless_chat, enabled, source, cost_tier, rpm)
    VALUES ('p_single', 'Single Obs Prov', 'http://127.0.0.1:${mock.port}/single/v1', 0, 0, 1, 'custom', 'free', 100);
    INSERT INTO models (provider_id, model_id, label, context_length, free_tier, supports_chat, cost_tier, source)
    VALUES
      ('p_single', 'model-observed-1', 'Observed 1', 32768, 1, 1, 'free', 'custom'),
      ('p_single', 'model-unobserved-2', 'Unobserved 2', 32768, 1, 1, 'free', 'custom'),
      ('p_single', 'model-measured-3', 'Measured 3', 32768, 1, 1, 'free', 'custom');
  `)
  const now = Date.now()
  testDb.prepare(`
    INSERT INTO request_log (user_id, provider_id, model, status, http_status, latency_ms, prompt_tokens, completion_tokens, created_at)
    VALUES
      (1, 'p_single', 'model-observed-1', 'ok', 200, 180, 10, 10, ?),
      (1, 'p_single', 'model-measured-3', 'ok', 200, 210, 10, 10, ?),
      (1, 'p_single', 'model-measured-3', 'ok', 200, 230, 10, 10, ?),
      (1, 'p_single', 'model-measured-3', 'ok', 200, 220, 10, 10, ?)
  `).run(now - 5000, now - 4000, now - 3000, now - 2000)

  const prevObs1 = await fetch(`${baseUrl}/api/router/preview`, {
    method: 'POST',
    headers: { cookie, 'content-type': 'application/json' },
    body: JSON.stringify({ model: 'model-observed-1', profile: 'balanced' }),
  }).then((r) => r.json())
  assert.equal(prevObs1.selected.observed.requests, 1)
  assert.equal(prevObs1.selected.provenance.latency, 'estimated', '1 muestra no debe reportarse como medida')
  assert.equal(prevObs1.selected.provenance.reliability, 'estimated')

  const prevUnobs = await fetch(`${baseUrl}/api/router/preview`, {
    method: 'POST',
    headers: { cookie, 'content-type': 'application/json' },
    body: JSON.stringify({ model: 'model-unobserved-2', profile: 'balanced' }),
  }).then((r) => r.json())
  assert.equal(prevUnobs.selected.observed.requests, 0)
  assert.equal(prevUnobs.selected.observed.avg_latency_ms, null, 'no debe heredar latencia de otro modelo')
  assert.equal(prevUnobs.selected.observed.success_rate, null, 'no debe heredar confiabilidad de otro modelo')
  assert.equal(prevUnobs.selected.provenance.latency, 'unknown')
  assert.equal(prevUnobs.selected.provenance.reliability, 'unknown')

  const prevMeas = await fetch(`${baseUrl}/api/router/preview`, {
    method: 'POST',
    headers: { cookie, 'content-type': 'application/json' },
    body: JSON.stringify({ model: 'model-measured-3', profile: 'balanced' }),
  }).then((r) => r.json())
  assert.equal(prevMeas.selected.observed.requests, 3)
  assert.equal(prevMeas.selected.provenance.latency, 'measured')
  assert.equal(prevMeas.selected.provenance.reliability, 'measured')

  // 4. Cost tiers & strict free_only (excludes paid, credits, unknown on BOTH auto and explicit selection)
  testDb.exec(`UPDATE providers SET enabled = 0 WHERE id = 'p_single';`)
  testDb.exec(`
    INSERT INTO providers (id, name, base_url, needs_key, keyless_chat, enabled, source, cost_tier, rpm)
    VALUES
      ('p_cost_mix', 'Cost Mix', 'http://127.0.0.1:${mock.port}/cost/v1', 0, 0, 1, 'custom', 'unknown', 100),
      ('p_anon', 'Anon Keyless', 'http://127.0.0.1:${mock.port}/anon/v1', 0, 1, 1, 'custom', 'free', 100),
      ('p_credits', 'Credits Tier', 'http://127.0.0.1:${mock.port}/cred/v1', 0, 0, 1, 'custom', 'credits', 100);
    INSERT INTO models (provider_id, model_id, label, context_length, free_tier, supports_chat, cost_tier, source)
    VALUES
      ('p_cost_mix', 'declared-free-explicit', 'Declared Free', 65536, 1, 1, 'free', 'custom'),
      ('p_cost_mix', 'unknown-cost-keyless', 'Unknown Cost Keyless', 65536, NULL, 1, NULL, 'custom'),
      ('p_cost_mix', 'explicit-paid-model', 'Paid Model', 65536, 0, 1, 'paid', 'custom'),
      ('p_anon', 'anon-keyless-model', 'Anon Model', 65536, 0, 1, NULL, 'custom'),
      ('p_credits', 'credits-only-model', 'Credits Model', 65536, NULL, 1, 'credits', 'custom');
  `)

  // Keyless unknown-cost model must NOT be treated as free!
  const prevUnknownCost = await fetch(`${baseUrl}/api/router/preview`, {
    method: 'POST',
    headers: { cookie, 'content-type': 'application/json' },
    body: JSON.stringify({ model: 'unknown-cost-keyless', profile: 'free_only' }),
  }).then((r) => r.json())
  assert.equal(prevUnknownCost.selected, null)
  assert.equal(prevUnknownCost.ranked[0].cost_tier, 'unknown')
  assert.equal(prevUnknownCost.ranked[0].status, 'filtered_cost')

  // Credits model must be excluded by free_only even when selected explicitly
  const prevCreditsCost = await fetch(`${baseUrl}/api/router/preview`, {
    method: 'POST',
    headers: { cookie, 'content-type': 'application/json' },
    body: JSON.stringify({ model: 'credits-only-model', profile: 'free_only' }),
  }).then((r) => r.json())
  assert.equal(prevCreditsCost.selected, null)
  assert.equal(prevCreditsCost.ranked[0].cost_tier, 'credits')
  assert.equal(prevCreditsCost.ranked[0].status, 'filtered_cost')

  // /v1/chat/completions must reject explicit paid/credits/unknown model under free_only with 403
  for (const blockedModel of ['unknown-cost-keyless', 'credits-only-model']) {
    const blockedRes = await fetch(`${baseUrl}/v1/chat/completions`, {
      method: 'POST',
      headers: { authorization: bearer, 'content-type': 'application/json' },
      body: JSON.stringify({
        model: blockedModel,
        route_profile: 'free_only',
        messages: [{ role: 'user', content: 'hola' }],
      }),
    })
    assert.equal(blockedRes.status, 403, `${blockedModel} debe rechazarse bajo free_only`)
    const errBody = await blockedRes.json()
    assert.equal(errBody.error.type, 'filtered_cost')
  }

  // Anonymous keyless model is distinguished as anonymous_keyless and ranks behind declared_free
  const prevFreeAuto = await fetch(`${baseUrl}/api/router/preview`, {
    method: 'POST',
    headers: { cookie, 'content-type': 'application/json' },
    body: JSON.stringify({ model: 'auto:free_only' }),
  }).then((r) => r.json())
  const anonEntry = prevFreeAuto.ranked.find((r) => r.model_id === 'anon-keyless-model')
  const declaredEntry = prevFreeAuto.ranked.find((r) => r.model_id === 'declared-free-explicit')
  assert.equal(anonEntry.cost_tier, 'free')
  assert.equal(anonEntry.cost_basis, 'anonymous_keyless')
  assert.equal(declaredEntry.cost_tier, 'free')
  assert.equal(declaredEntry.cost_basis, 'declared_free')
  assert.ok(declaredEntry.breakdown.cost > anonEntry.breakdown.cost)

  testDb.exec(`UPDATE providers SET enabled = 0 WHERE id IN ('p_cost_mix', 'p_anon', 'p_credits');`)

  // 5. Cold-start differentiation across ALL 8 profiles (0 request_log history)
  // Disable builtin providers temporarily in this isolated temp DB to test pure cold-start model selection across archetypes
  testDb.exec(`UPDATE providers SET enabled = 0 WHERE source = 'builtin';`)
  testDb.exec(`
    INSERT INTO providers (id, name, base_url, needs_key, keyless_chat, enabled, source, cost_tier, rpm)
    VALUES
      ('p_fast', 'Fast P', 'http://127.0.0.1:${mock.port}/pfast/v1', 0, 0, 1, 'custom', 'free', 200),
      ('p_code', 'Code P', 'http://127.0.0.1:${mock.port}/pcode/v1', 0, 0, 1, 'custom', 'free', 100),
      ('p_reason', 'Reason P', 'http://127.0.0.1:${mock.port}/preason/v1', 0, 0, 1, 'custom', 'free', 100),
      ('p_research', 'Research P', 'http://127.0.0.1:${mock.port}/presearch/v1', 0, 0, 1, 'custom', 'free', 100),
      ('p_analysis', 'Analysis P', 'http://127.0.0.1:${mock.port}/panalysis/v1', 0, 0, 1, 'custom', 'free', 100),
      ('p_quality', 'Quality P', 'http://127.0.0.1:${mock.port}/pquality/v1', 0, 0, 1, 'custom', 'free', 100),
      ('p_tie_a', 'Tie A', 'http://127.0.0.1:${mock.port}/ta/v1', 0, 0, 1, 'custom', 'free', 100),
      ('p_tie_b', 'Tie B', 'http://127.0.0.1:${mock.port}/tb/v1', 0, 0, 1, 'custom', 'free', 100);

    INSERT INTO models (provider_id, model_id, label, context_length, free_tier, supports_chat, supports_tools, supports_reasoning, supports_json, cost_tier, source)
    VALUES
      ('p_fast', 'llama-3.1-8b-instant', 'Llama 8B Instant', 32768, 1, 1, 0, 0, 0, 'free', 'custom'),
      ('p_code', 'qwen3-coder-32b', 'Qwen3 Coder 32B', 65536, 1, 1, 1, 0, 1, 'free', 'custom'),
      ('p_reason', 'deepseek-r1', 'DeepSeek R1', 65536, 1, 1, 0, 1, 0, 'free', 'custom'),
      ('p_research', 'gemini-research-1m', 'Research 1M', 1000000, 1, 1, 1, 0, 0, 'free', 'custom'),
      ('p_analysis', 'analyst-structured-70b', 'Analyst 70B', 65536, 1, 1, 1, 1, 1, 'free', 'custom'),
      ('p_quality', 'frontier-opus-480b', 'Frontier 480B', 131072, 1, 1, 0, 0, 0, 'free', 'custom'),
      ('p_tie_a', 'tie-equal-model', 'Tie Model', 32768, 1, 1, 0, 0, 0, 'free', 'custom'),
      ('p_tie_b', 'tie-equal-model', 'Tie Model', 32768, 1, 1, 0, 0, 0, 'free', 'custom');
  `)

  async function pick(profileId) {
    const res = await fetch(`${baseUrl}/api/router/preview`, {
      method: 'POST',
      headers: { cookie, 'content-type': 'application/json' },
      body: JSON.stringify({ model: `auto:${profileId}`, messages: [{ role: 'user', content: 'test' }] }),
    })
    assert.equal(res.status, 200)
    const json = await res.json()
    return json
  }

  const resFast = await pick('fast')
  assert.equal(resFast.selected.model_id, 'llama-3.1-8b-instant', 'fast NO debe elegir deepseek-r1 en cold-start')
  assert.equal(resFast.selected.provenance.latency, 'unknown')
  assert.equal(resFast.selected.provenance.speed, 'estimated')

  const resReason = await pick('reasoning')
  assert.ok(['deepseek-r1', 'analyst-structured-70b'].includes(resReason.selected.model_id))
  assert.equal(resReason.selected.capabilities.supports_reasoning, true)

  const resCoding = await pick('coding')
  assert.equal(resCoding.selected.model_id, 'qwen3-coder-32b')

  const resResearch = await pick('research')
  assert.equal(resResearch.selected.model_id, 'gemini-research-1m')

  const resAnalysis = await pick('analysis')
  assert.equal(resAnalysis.selected.model_id, 'analyst-structured-70b')

  const resQuality = await pick('quality')
  assert.equal(resQuality.selected.model_id, 'frontier-opus-480b')

  // Deterministic tie breaking
  const resTie1 = await fetch(`${baseUrl}/api/router/preview`, {
    method: 'POST',
    headers: { cookie, 'content-type': 'application/json' },
    body: JSON.stringify({ model: 'tie-equal-model', profile: 'balanced' }),
  }).then((r) => r.json())
  const resTie2 = await fetch(`${baseUrl}/api/router/preview`, {
    method: 'POST',
    headers: { cookie, 'content-type': 'application/json' },
    body: JSON.stringify({ model: 'tie-equal-model', profile: 'balanced' }),
  }).then((r) => r.json())
  assert.equal(resTie1.selected.provider_id, 'p_tie_a')
  assert.equal(resTie2.selected.provider_id, 'p_tie_a')

  testDb.close()
})
