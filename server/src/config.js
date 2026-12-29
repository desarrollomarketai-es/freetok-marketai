import { randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
export const ROOT = join(here, '..', '..')

function env(name, legacyName, fallback = '') {
  const current = process.env[name]
  if (current !== undefined && current !== '') return current
  const legacy = legacyName ? process.env[legacyName] : undefined
  if (legacy !== undefined && legacy !== '') {
    if (!globalThis.__nexoraLegacyEnvWarned) {
      console.warn('[NEXORA] Se detectaron variables FREETOK_* heredadas; migrá a NEXORA_*.')
      globalThis.__nexoraLegacyEnvWarned = true
    }
    return legacy
  }
  return fallback
}

export const DATA_DIR = env('NEXORA_DATA', 'FREETOK_DATA', join(ROOT, 'data'))
export const WORKSPACES_DIR = join(DATA_DIR, 'workspaces')

mkdirSync(DATA_DIR, { recursive: true })
mkdirSync(WORKSPACES_DIR, { recursive: true })

// Preserve existing user data: prefer nexora.db, but keep using freetok.db
// when it is the only database present. Never copy over or overwrite it here.
const nexoraDbFile = env('NEXORA_DB_FILE', null, join(DATA_DIR, 'nexora.db'))
const legacyDbFile = join(DATA_DIR, 'freetok.db')
export const DB_FILE = process.env.NEXORA_DB_FILE
  ? nexoraDbFile
  : existsSync(nexoraDbFile)
    ? nexoraDbFile
    : existsSync(legacyDbFile) || (!process.env.NEXORA_DATA && Boolean(process.env.FREETOK_DATA))
      ? legacyDbFile
      : nexoraDbFile

function loadMasterKey() {
  const fromEnv = env('NEXORA_MASTER_KEY', 'FREETOK_MASTER_KEY')
  if (fromEnv) {
    const buf = Buffer.from(fromEnv, 'hex')
    if (buf.length !== 32) throw new Error('NEXORA_MASTER_KEY must be 32 bytes of hex')
    return buf
  }
  const keyFile = join(DATA_DIR, '.vault.key')
  if (existsSync(keyFile)) return Buffer.from(readFileSync(keyFile, 'utf8').trim(), 'hex')
  const buf = randomBytes(32)
  writeFileSync(keyFile, buf.toString('hex'), { mode: 0o600 })
  return buf
}

const VALID_REG_MODES = new Set(['open', 'first_user', 'invite', 'closed'])
const rawRegMode = env('NEXORA_REGISTRATION_MODE', 'FREETOK_REGISTRATION_MODE').trim().toLowerCase()
const registrationMode = VALID_REG_MODES.has(rawRegMode)
  ? rawRegMode
  : (process.env.NODE_ENV === 'production' ? 'first_user' : 'open')

const rawDefaultRole = env('NEXORA_DEFAULT_ROLE', 'FREETOK_DEFAULT_ROLE', 'operator').trim().toLowerCase()
const defaultRegistrationRole = rawDefaultRole === 'viewer' ? 'viewer' : 'operator'

const webOrigin = (process.env.WEB_ORIGIN || 'http://localhost:3000').trim().replace(/[/]+$/, '')
const extraCors = env('NEXORA_CORS_ORIGINS', 'FREETOK_CORS_ORIGINS')
  .split(',')
  .map((s) => s.trim().replace(/[/]+$/, ''))
  .filter(Boolean)

export const config = {
  port: Number(process.env.PORT || 3000),
  webOrigin,
  corsOrigins: [...new Set([webOrigin, ...extraCors])],
  registrationMode,
  defaultRegistrationRole,
  defaultOrganizationId: env('NEXORA_DEFAULT_ORGANIZATION_ID', 'FREETOK_DEFAULT_ORGANIZATION_ID', 'marketai').trim().toLowerCase() || 'marketai',
  inviteCode: env('NEXORA_INVITE_CODE', 'FREETOK_INVITE_CODE').trim(),
  masterKey: loadMasterKey(),
  dbFile: DB_FILE,
  workspacesDir: WORKSPACES_DIR,
  workspaceRoot: env('NEXORA_WORKSPACE_ROOT', 'FREETOK_WORKSPACE_ROOT'),
  allowSelfWorkspace: env('NEXORA_ALLOW_SELF_WORKSPACE', 'FREETOK_ALLOW_SELF_WORKSPACE') === '1',
  opencodeConfigDir: process.env.OPENCODE_CONFIG_DIR || '',
  eccDir: process.env.ECC_DIR || '',
  webSearch: {
    provider: env('NEXORA_WEB_SEARCH_PROVIDER', 'FREETOK_WEB_SEARCH_PROVIDER', 'duckduckgo').trim().toLowerCase(),
    baseUrl: env('NEXORA_WEB_SEARCH_BASE_URL', 'FREETOK_WEB_SEARCH_BASE_URL').trim().replace(/[/]+$/, ''),
    apiKey: env('NEXORA_WEB_SEARCH_API_KEY', 'FREETOK_WEB_SEARCH_API_KEY').trim(),
  },
  sessionDays: 30,
}
