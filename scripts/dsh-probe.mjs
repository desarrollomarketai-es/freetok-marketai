// Sonda de compatibilidad-agente: pasa tools + stream por el router y reporta si
// el modelo devolvió tool_calls reales, qué proveedor lo atendió y cuánto tardó.
// Con --record guarda el veredicto en models.supports_tools, que es lo que ordena
// la ruta `auto` del router.
import { db } from '../server/src/lib/db.js'

const token = process.env.NEXORA_API_KEY || process.env.FREETOK_API_KEY
const args = process.argv.slice(2)
const record = args.includes('--record')
const models = args.filter((a) => !a.startsWith('--'))

async function probe(model) {
  const started = Date.now()
  const res = await fetch('http://localhost:8787/v1/chat/completions', {
    method: 'POST',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: JSON.stringify({
      model,
      stream: true,
      max_tokens: 200,
      tools: [{
        type: 'function',
        function: {
          name: 'list_files',
          description: 'List files in a directory',
          parameters: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] },
        },
      }],
      tool_choice: 'auto',
      messages: [
        { role: 'system', content: 'You are a coding agent. Always use tools.' },
        { role: 'user', content: 'List the files in /tmp using the tool.' },
      ],
    }),
    signal: AbortSignal.timeout(120_000),
  })
  const provider = res.headers.get('x-provider')
  if (!res.ok) return { model, verdict: `HTTP ${res.status}`, provider, ms: Date.now() - started, detail: (await res.text()).slice(0, 160) }

  let toolCalls = 0, text = '', finish = null, idOk = true
  const buf = await res.text()
  for (const line of buf.split('\n')) {
    if (!line.startsWith('data: ')) continue
    const raw = line.slice(6)
    if (raw === '[DONE]') continue
    let c
    try { c = JSON.parse(raw) } catch { continue }
    if (!c.id?.startsWith('chatcmpl-')) idOk = false
    const d = c.choices?.[0]?.delta
    if (d?.tool_calls?.length) toolCalls += d.tool_calls.length
    if (d?.content) text += d.content
    if (c.choices?.[0]?.finish_reason) finish = c.choices[0].finish_reason
  }
  return { model, provider, ms: Date.now() - started, toolCalls, finish, idOk, texto: text.slice(0, 60) }
}

for (const m of models) {
  try {
    const r = await probe(m)
    const ok = r.toolCalls > 0 && r.finish === 'tool_calls'
    console.log(`${ok ? 'HERRAMIENTAS ' : 'no-herramientas'} ${m} [${r.provider ?? r.verdict}] ${r.ms}ms finish=${r.finish ?? '-'} deltas=${r.toolCalls ?? 0}${r.texto ? ' texto=' + JSON.stringify(r.texto) : ''}${r.detail ? ' ' + r.detail : ''}`)
    if (record && r.provider) {
      // 1 = pidió la herramienta; 0 = contesto en prosa con tools ofrecidas.
      // Un error de red o de cuota no dice nada, así que queda intacto.
      const verdict = ok ? 1 : r.finish === 'stop' ? 0 : null
      if (verdict !== null) {
        const info = db.prepare('UPDATE models SET supports_tools = ? WHERE model_id = ?').run(verdict, m)
        console.log(`     registrado supports_tools=${verdict} en ${info.changes} fila(s)`)
      }
    }
  } catch (err) {
    console.log(`ERROR ${m}: ${err.message}`)
  }
  await new Promise((r) => setTimeout(r, 3000))
}
