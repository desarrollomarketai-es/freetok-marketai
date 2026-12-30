const modelBlocked = new Map()
const colgadas = new Map()
const generations = new Map()

function scopeFor({ userId = null, keyed = false } = {}) {
  if (keyed && userId == null) {
    throw new TypeError('userId is required for credential-scoped transient provider state')
  }
  return keyed ? `user:${userId}` : 'shared'
}

function stateKey(providerId, options = {}) {
  return `${scopeFor(options)}::${providerId}`
}

export function getTransientProviderGeneration(providerId, options = {}) {
  return generations.get(stateKey(providerId, options)) ?? 0
}

export function isTransientProviderGenerationCurrent(providerId, generation, options = {}) {
  return getTransientProviderGeneration(providerId, options) === generation
}

export function resetTransientProviderState(providerId, options = {}) {
  const scope = scopeFor(options)
  const key = stateKey(providerId, options)
  generations.set(key, (generations.get(key) ?? 0) + 1)
  colgadas.delete(`${scope}::${providerId}`)
  const modelPrefix = `${scope}::${providerId}::`
  for (const key of modelBlocked.keys()) {
    if (key.startsWith(modelPrefix)) modelBlocked.delete(key)
  }
}

export function noteHangFailure(providerId, options = {}, baseCooldownMs = 60_000) {
  const key = `${scopeFor(options)}::${providerId}`
  const count = (colgadas.get(key) ?? 0) + 1
  colgadas.set(key, count)
  return Math.min(baseCooldownMs * 2 ** (count - 1), 30 * 60_000)
}

export function clearHangFailure(providerId, options = {}) {
  colgadas.delete(`${scopeFor(options)}::${providerId}`)
}

export function blockModel(providerId, modelId, ms = 60_000, options = {}) {
  modelBlocked.set(`${scopeFor(options)}::${providerId}::${modelId}`, Date.now() + ms)
}

export function isModelBlocked(providerId, modelId, options = {}) {
  const key = `${scopeFor(options)}::${providerId}::${modelId}`
  const until = modelBlocked.get(key)
  if (!until) return false
  if (until <= Date.now()) {
    modelBlocked.delete(key)
    return false
  }
  return true
}

export function getBlockedModelSnapshot(userId = null, now = Date.now(), keyedProviderIds = []) {
  const modelPrefix = userId == null ? 'shared::' : `user:${userId}::`
  const keyedProviders = new Set(keyedProviderIds)
  return Object.fromEntries([...modelBlocked.entries()]
    .filter(([key, until]) => {
      if (until <= now) return false
      if (key.startsWith(modelPrefix)) return true
      if (userId == null || !key.startsWith('shared::')) return false
      const providerId = key.slice('shared::'.length).split('::')[0]
      return !keyedProviders.has(providerId)
    })
    .map(([key, until]) => [key.slice(key.indexOf('::') + 2), { retry_in_ms: until - now }]))
}
