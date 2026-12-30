/**
 * In-memory fixed-window rate limiter with automatic stale bucket cleanup.
 * Zero external dependencies; suitable for single-instance Node deployment.
 */
export function createRateLimiter({
  windowMs = 60_000,
  max = 60,
  keyFn = (req) => req.ip || 'unknown',
  message = 'Demasiadas solicitudes. Intentá de nuevo en unos segundos.',
} = {}) {
  const buckets = new Map()
  const sweepMs = Math.max(30_000, Math.min(windowMs, 120_000))
  const timer = setInterval(() => {
    const now = Date.now()
    for (const [key, entry] of buckets.entries()) {
      if (entry.resetAt <= now) buckets.delete(key)
    }
  }, sweepMs)
  timer.unref?.()

  return function rateLimitMiddleware(req, res, next) {
    const limit = typeof max === 'function' ? Number(max(req)) : Number(max)
    if (!Number.isFinite(limit) || limit <= 0) return next()

    const now = Date.now()
    const key = String(keyFn(req) || req.ip || 'unknown')
    let entry = buckets.get(key)
    if (!entry || entry.resetAt <= now) {
      entry = { count: 0, resetAt: now + windowMs }
      buckets.set(key, entry)
    }

    entry.count += 1
    const remaining = Math.max(0, limit - entry.count)
    res.setHeader('x-ratelimit-limit', String(limit))
    res.setHeader('x-ratelimit-remaining', String(remaining))
    res.setHeader('x-ratelimit-reset', String(Math.ceil(entry.resetAt / 1000)))

    if (entry.count > limit) {
      const retryAfterSec = Math.max(1, Math.ceil((entry.resetAt - now) / 1000))
      res.setHeader('retry-after', String(retryAfterSec))
      return res.status(429).json({
        error: {
          message,
          type: 'rate_limit_exceeded',
          retry_after_seconds: retryAfterSec,
        },
      })
    }

    next()
  }
}

export function envLimit(name, fallback) {
  const raw = Number(process.env[name])
  return Number.isFinite(raw) && raw > 0 ? Math.floor(raw) : fallback
}

export const authLoginLimiter = createRateLimiter({
  windowMs: envLimit('NEXORA_RATE_LIMIT_WINDOW_MS', 5 * 60_000),
  max: () => envLimit('NEXORA_RATE_LIMIT_AUTH_MAX', 20),
  keyFn: (req) => `login:${req.ip}:${String(req.body?.email ?? '').trim().toLowerCase().slice(0, 120)}`,
  message: 'Demasiados intentos de inicio de sesión. Esperá unos minutos antes de reintentar.',
})

export const authRegisterLimiter = createRateLimiter({
  windowMs: envLimit('NEXORA_RATE_LIMIT_WINDOW_MS', 15 * 60_000),
  max: () => envLimit('NEXORA_RATE_LIMIT_AUTH_MAX', 20),
  keyFn: (req) => `register:${req.ip}`,
  message: 'Demasiados intentos de registro desde esta dirección. Esperá unos minutos.',
})

export const toolsExecuteLimiter = createRateLimiter({
  windowMs: 60_000,
  max: () => envLimit('NEXORA_RATE_LIMIT_TOOLS_MAX', 120),
  keyFn: (req) => `tools:${req.user?.id ?? req.ip}`,
  message: 'Límite de ejecuciones de herramientas alcanzado. Esperá unos segundos.',
})

export const sensitiveActionLimiter = createRateLimiter({
  windowMs: 60_000,
  max: () => envLimit('NEXORA_RATE_LIMIT_SENSITIVE_MAX', 60),
  keyFn: (req) => `sensitive:${req.user?.id ?? req.ip}`,
  message: 'Demasiadas operaciones sensibles en poco tiempo. Esperá unos segundos.',
})


export const authLoginIpLimiter = createRateLimiter({
  windowMs: 5 * 60_000,
  // Keep a second, IP-wide ceiling so rotating email addresses cannot bypass
  // the per-account login limiter from one source.
  max: () => envLimit('NEXORA_RATE_LIMIT_LOGIN_IP_MAX', 100),
  keyFn: (req) => `login-ip:${req.ip || 'unknown'}`,
  message: 'Demasiados intentos de inicio de sesión desde esta dirección. Esperá unos minutos antes de reintentar.',
})
