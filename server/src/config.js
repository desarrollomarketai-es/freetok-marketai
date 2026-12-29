import { randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
export const ROOT = join(here, '..', '..')
export const DATA_DIR = process.env.FREETOK_DATA || join(ROOT, 'data')
export const WORKSPACES_DIR = join(DATA_DIR, 'workspaces')

mkdirSync(DATA_DIR, { recursive: true })
mkdirSync(WORKSPACES_DIR, { recursive: true })

// The vault key encrypts provider API keys at rest. Keeping it in a sidecar
// file means a fresh clone boots without env setup; override with FREETOK_MASTER_KEY
// (hex, 64 chars) once this stops being a local-only tool.
function loadMasterKey() {
  const fromEnv = process.env.FREETOK_MASTER_KEY
  if (fromEnv) {
    const buf = Buffer.from(fromEnv, 'hex')
    if (buf.length !== 32) throw new Error('FREETOK_MASTER_KEY must be 32 bytes of hex')
    return buf
  }
  const keyFile = join(DATA_DIR, '.vault.key')
  if (existsSync(keyFile)) return Buffer.from(readFileSync(keyFile, 'utf8').trim(), 'hex')
  const buf = randomBytes(32)
  writeFileSync(keyFile, buf.toString('hex'), { mode: 0o600 })
  return buf
}

const VALID_REG_MODES = new Set(['open', 'first_user', 'invite', 'closed'])
const rawRegMode = (process.env.FREETOK_REGISTRATION_MODE || '').trim().toLowerCase()
const registrationMode = VALID_REG_MODES.has(rawRegMode)
  ? rawRegMode
  : (process.env.NODE_ENV === 'production' ? 'first_user' : 'open')

const rawDefaultRole = (process.env.FREETOK_DEFAULT_ROLE || 'operator').trim().toLowerCase()
const defaultRegistrationRole = rawDefaultRole === 'viewer' ? 'viewer' : 'operator'

const webOrigin = (process.env.WEB_ORIGIN || 'http://localhost:3000').trim().replace(/\/+$/, '')
const extraCors = (process.env.FREETOK_CORS_ORIGINS || '')
  .split(',')
  .map((s) => s.trim().replace(/\/+$/, ''))
  .filter(Boolean)

export const config = {
  port: Number(process.env.PORT || 3000),
  webOrigin,
  corsOrigins: [...new Set([webOrigin, ...extraCors])],
  registrationMode,
  defaultRegistrationRole,
  defaultOrganizationId: (process.env.FREETOK_DEFAULT_ORGANIZATION_ID || 'marketai').trim().toLowerCase() || 'marketai',
  inviteCode: (process.env.FREETOK_INVITE_CODE || '').trim(),
  masterKey: loadMasterKey(),
  dbFile: join(DATA_DIR, 'freetok.db'),
  workspacesDir: WORKSPACES_DIR,
  workspaceRoot: process.env.FREETOK_WORKSPACE_ROOT || '',
  allowSelfWorkspace: process.env.FREETOK_ALLOW_SELF_WORKSPACE === '1',
  opencodeConfigDir: process.env.OPENCODE_CONFIG_DIR || '',
  eccDir: process.env.ECC_DIR || '',
  webSearch: {
    provider: (process.env.FREETOK_WEB_SEARCH_PROVIDER || 'duckduckgo').trim().toLowerCase(),
    baseUrl: (process.env.FREETOK_WEB_SEARCH_BASE_URL || '').trim().replace(/\/+$/, ''),
    apiKey: (process.env.FREETOK_WEB_SEARCH_API_KEY || '').trim(),
  },
  sessionDays: 30,
}
