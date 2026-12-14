import { Router } from 'express'
import { requireAuth } from '../lib/auth.js'
import { listRoutingProfiles } from '../router/profiles.js'
import { previewRouting, promptTokensFrom, requestTokensFrom } from '../router/engine.js'

export const routerApiRouter = Router()
routerApiRouter.use(requireAuth)

routerApiRouter.get('/profiles', (req, res) => {
  res.json({ profiles: listRoutingProfiles() })
})

routerApiRouter.post('/preview', (req, res) => {
  const body = req.body ?? {}
  const model = typeof body.model === 'string' && body.model.trim() ? body.model.trim() : 'auto'
  const profile = typeof body.profile === 'string' ? body.profile : undefined
  const messages = Array.isArray(body.messages) ? body.messages : []
  const promptTokens = typeof body.prompt_tokens === 'number' && Number.isFinite(body.prompt_tokens)
    ? Math.max(0, Math.round(body.prompt_tokens))
    : body.tools
      ? requestTokensFrom(messages, body.tools)
      : promptTokensFrom(messages)

  const preview = previewRouting({
    userId: req.user.id,
    model,
    profile,
    promptTokens,
    requirements: {
      requires_tools: Boolean(body.requires_tools || body.tools),
      requires_vision: Boolean(body.requires_vision),
      requires_reasoning: Boolean(body.requires_reasoning),
      requires_json: Boolean(body.requires_json || body.response_format),
    },
  })
  res.json(preview)
})
