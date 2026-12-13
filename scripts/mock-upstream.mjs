import { createServer } from 'node:http'

// Stands in for a free-tier provider that has run out of daily credit and says
// when it will renew. Used to prove the router parks it instead of re-trying.
const port = Number(process.argv[2] || 9911)
let hits = 0

const server = createServer((req, res) => {
  if (req.url.endsWith('/models')) {
    res.writeHead(200, { 'content-type': 'application/json' })
    return res.end(JSON.stringify({ data: [{ id: 'mock/limited' }] }))
  }
  hits += 1
  console.log(`HIT ${hits} ${req.method} ${req.url}`)
  const mode = process.env.MOCK_MODE ?? 'quota'
  if (mode === 'ok') {
    res.writeHead(200, { 'content-type': 'application/json' })
    return res.end(JSON.stringify({
      id: 'x', choices: [{ message: { role: 'assistant', content: `respuesta ${hits}` } }],
      usage: { prompt_tokens: 5, completion_tokens: 3 },
    }))
  }
  res.writeHead(429, {
    'content-type': 'application/json',
    'x-ratelimit-limit-tokens': '100000',
    'x-ratelimit-remaining-tokens': '0',
    'x-ratelimit-reset-tokens': process.env.MOCK_RESET ?? '45',
  })
  res.end(JSON.stringify({ error: { message: 'You have exceeded your daily quota of 100000 tokens', type: 'rate_limit_exceeded' } }))
})

server.listen(port, '127.0.0.1', () => console.log(`mock upstream en ${port}`))

process.on('SIGUSR1', () => { console.log(`HITS=${hits}`); process.kill(process.pid, 'SIGCONT') })
setInterval(() => {}, 1 << 30)
