import { Router } from 'express'
import { requireApiAuth, requireRole } from '../lib/auth.js'
import { checkSources, probeAll, probeHistory, probeProvider } from '../lib/discovery.js'
import { sensitiveActionLimiter } from '../lib/rateLimit.js'

export const discoveryRouter = Router()
discoveryRouter.use(requireApiAuth)
discoveryRouter.use((req, res, next) => (req.method === 'GET' ? next() : requireRole('owner', 'operator')(req, res, next)))

discoveryRouter.get('/history', (req, res) => {
  res.json({ probes: probeHistory(req.user.id, Number(req.query.limit) || 200) })
})

discoveryRouter.get('/sources', async (req, res) => {
  res.json({
    sources: await checkSources(),
    note: 'Fuentes de metadatos sobre tiers gratuitos. El sondeo no crea cuentas: sólo informa y te deja el enlace de registro.',
  })
})

discoveryRouter.post('/probe/:id', sensitiveActionLimiter, async (req, res) => {
  res.json(await probeProvider(req.params.id, req.user.id))
})

discoveryRouter.post('/probe', sensitiveActionLimiter, async (req, res) => {
  res.json({ results: await probeAll(req.user.id) })
})
