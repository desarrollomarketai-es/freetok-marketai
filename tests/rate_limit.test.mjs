import assert from 'node:assert/strict'
import test from 'node:test'

process.env.NEXORA_RATE_LIMIT_LOGIN_IP_MAX = '2'
const { authLoginIpLimiter } = await import('../server/src/lib/rateLimit.js')

test('login IP limiter counts attempts across different email addresses', () => {
  const statuses = []
  let passed = 0

  for (const email of ['one@example.com', 'two@example.com', 'three@example.com']) {
    const req = { ip: '192.0.2.40', body: { email } }
    const headers = {}
    const res = {
      setHeader(name, value) { headers[name] = value },
      status(code) { statuses.push(code); return this },
      json(body) { this.body = body; return this },
    }
    authLoginIpLimiter(req, res, () => { passed += 1 })
  }

  assert.equal(passed, 2)
  assert.deepEqual(statuses, [429])
  assert.equal(statuses.length, 1)
})
