import { existsSync } from 'node:fs'
import { join } from 'node:path'
import cookieParser from 'cookie-parser'
import express from 'express'
import { config, ROOT } from './config.js'
import { seedProviders } from './lib/seed.js'
import { authRouter } from './routes/auth.js'
import { providerRouter, tokenRouter } from './routes/providers.js'
import { chatRouter } from './routes/chat.js'
import { discoveryRouter } from './routes/discovery.js'
import { usageRouter, v1Router } from './routes/v1.js'
import { healthSnapshot } from './router/engine.js'

const seeded = seedProviders()

const app = express()
app.disable('x-powered-by')
app.use(express.json({ limit: '2mb' }))
app.use(cookieParser())

app.use((req, res, next) => {
  const origin = req.get('origin')
  if (origin) {
    res.setHeader('access-control-allow-origin', origin)
    res.setHeader('access-control-allow-credentials', 'true')
    res.setHeader('access-control-allow-headers', 'content-type,authorization')
    res.setHeader('access-control-allow-methods', 'GET,POST,PUT,DELETE,OPTIONS')
    res.setHeader('vary', 'origin')
  }
  if (req.method === 'OPTIONS') return res.sendStatus(204)
  next()
})

app.get('/api/health', (req, res) => {
  res.json({
    ok: true,
    providers: seeded.providers,
    models: seeded.models,
    cooldowns: healthSnapshot(),
  })
})

app.use('/api/auth', authRouter)
app.use('/api/providers', providerRouter)
app.use('/api/tokens', tokenRouter)
app.use('/api/chat', chatRouter)
app.use('/api/discovery', discoveryRouter)
app.use('/v1', v1Router)
app.use('/api/usage', usageRouter)

const dist = join(ROOT, 'web', 'dist')
if (existsSync(join(dist, 'index.html'))) {
  app.use(express.static(dist))
  app.get(/^(?!\/api|\/v1).*/, (req, res) => res.sendFile(join(dist, 'index.html')))
}

app.use((err, req, res, next) => {
  if (err?.type === 'entity.parse.failed') {
    return res.status(400).json({ error: { message: 'JSON inválido', type: 'invalid_request_error' } })
  }
  console.error('[freetok]', err)
  res.status(500).json({ error: { message: 'Error interno del servidor', type: 'server_error' } })
})

app.listen(config.port, () => {
  console.log(`FreeTok API  http://localhost:${config.port}`)
  console.log(`  providers: ${seeded.providers}  modelos: ${seeded.models}`)
  console.log(`  openai-compatible endpoint: http://localhost:${config.port}/v1`)
})
