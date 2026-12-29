import { existsSync } from 'node:fs'
import { join } from 'node:path'
import cookieParser from 'cookie-parser'
import express from 'express'
import { config, ROOT } from './config.js'
import { seedProviders } from './lib/seed.js'
import { seedAgents } from './agents/registry.js'
import { reconcileStaleExecutions } from './agents/coordinator.js'
import { authRouter } from './routes/auth.js'
import { providerRouter, tokenRouter } from './routes/providers.js'
import { chatRouter } from './routes/chat.js'
import { discoveryRouter } from './routes/discovery.js'
import { routerApiRouter } from './routes/router.js'
import { agentsRouter } from './routes/agents.js'
import { organizationRouter } from './routes/organization.js'
import { executiveRouter } from './routes/executive.js'
import { approvalsRouter } from './routes/approvals.js'
import { memoryRouter } from './routes/memory.js'
import { executionsRouter, projectsRouter, tasksRouter } from './routes/projects.js'
import { toolsRouter } from './routes/tools.js'
import { usageRouter, v1Router } from './routes/v1.js'
import { healthSnapshot } from './router/engine.js'

const seeded = seedProviders()
const seededAgents = seedAgents()
reconcileStaleExecutions()

const app = express()
app.set('trust proxy', 1)
app.disable('x-powered-by')
app.use(express.json({ limit: '2mb' }))
app.use(cookieParser())

const allowedCorsOrigins = new Set(config.corsOrigins)

function isAllowedOrigin(origin, req) {
  const normalized = origin.trim().replace(/\/+$/, '')
  if (allowedCorsOrigins.has(normalized)) return true
  try {
    const parsedOrigin = new URL(normalized)
    const reqHost = req.get('x-forwarded-host') || req.get('host') || ''
    if (reqHost && parsedOrigin.host === reqHost) return true
  } catch {
    return false
  }
  return false
}

app.use((req, res, next) => {
  const origin = req.get('origin')
  if (origin) {
    res.setHeader('vary', 'origin')
    if (!isAllowedOrigin(origin, req)) {
      if (req.method === 'OPTIONS' || ['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) {
        return res.status(403).json({
          error: { message: 'Origen no autorizado por política CORS', type: 'cors_forbidden' },
        })
      }
      return next()
    }
    res.setHeader('access-control-allow-origin', origin)
    res.setHeader('access-control-allow-credentials', 'true')
    res.setHeader('access-control-allow-headers', 'content-type,authorization')
    res.setHeader('access-control-allow-methods', 'GET,POST,PUT,PATCH,DELETE,OPTIONS')
  }
  if (req.method === 'OPTIONS') return res.sendStatus(204)
  next()
})

app.get('/api/health', (req, res) => {
  res.json({
    ok: true,
    providers: seeded.providers,
    models: seeded.models,
    agents: seededAgents,
    cooldowns: healthSnapshot(req.user?.id ?? null),
  })
})

app.use('/api/auth', authRouter)
app.use('/api/providers', providerRouter)
app.use('/api/tokens', tokenRouter)
app.use('/api/chat', chatRouter)
app.use('/api/discovery', discoveryRouter)
app.use('/api/router', routerApiRouter)
app.use('/api/agents', agentsRouter)
app.use('/api/organization', organizationRouter)
app.use('/api/executive', executiveRouter)
app.use('/api/projects', projectsRouter)
app.use('/api/tasks', tasksRouter)
app.use('/api/executions', executionsRouter)
app.use('/api/tools', toolsRouter)
app.use('/api/approvals', approvalsRouter)
app.use('/api/memory', memoryRouter)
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
  console.error('[NEXORA]', err)
  res.status(500).json({ error: { message: 'Error interno del servidor', type: 'server_error' } })
})

app.listen(config.port, '0.0.0.0', () => {
  console.log(`NEXORA API  http://0.0.0.0:${config.port}`)
  console.log(`  providers: ${seeded.providers}  modelos: ${seeded.models}`)
  console.log(`  openai-compatible endpoint: http://0.0.0.0:${config.port}/v1`)
})
