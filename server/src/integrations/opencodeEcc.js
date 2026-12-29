import { spawn, spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, join, resolve } from 'node:path'
import { config, ROOT } from '../config.js'
import { db } from '../lib/db.js'
import { validateWorkspaceRoot } from '../tools/workspace.js'

function parseFrontmatter(markdown) {
  const text = String(markdown ?? '')
  const match = text.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/)
  if (!match) return { meta: {}, body: text.trim() }
  const meta = {}
  for (const line of match[1].split(/\r?\n/)) {
    const idx = line.indexOf(':')
    if (idx <= 0) continue
    const k = line.slice(0, idx).trim().toLowerCase()
    const v = line.slice(idx + 1).trim().replace(/^["']|["']$/g, '')
    meta[k] = v
  }
  return { meta, body: match[2].trim() }
}

function safeJson(raw, fallback = null) {
  if (!raw) return fallback
  try { return JSON.parse(raw) } catch { return fallback }
}

function findBinary(name) {
  try {
    const res = spawnSync('which', [name], { shell: false, encoding: 'utf8', timeout: 3000 })
    if (res.status === 0 && res.stdout.trim()) return res.stdout.trim().split('\n')[0].trim()
  } catch { /* ignore */ }
  return null
}

export function redactSensitiveData(obj) {
  if (obj === null || obj === undefined) return obj
  if (typeof obj !== 'object') return obj
  if (Array.isArray(obj)) {
    return obj.map((item) => redactSensitiveData(item))
  }
  const result = {}
  for (const [key, value] of Object.entries(obj)) {
    if (/key|secret|token|password|auth/i.test(key) && typeof value === 'string' && value.length > 0) {
      result[key] = '[REDACTED]'
    } else if (typeof value === 'object' && value !== null) {
      result[key] = redactSensitiveData(value)
    } else {
      result[key] = value
    }
  }
  return result
}

function readJsonSafe(filePath) {
  try {
    const parsed = JSON.parse(readFileSync(filePath, 'utf8'))
    return redactSensitiveData(parsed)
  } catch {
    return null
  }
}

function scanMarkdownDir(dirPath, kind, maxItems = 40) {
  if (!dirPath || !existsSync(dirPath)) return []
  const items = []
  try {
    const entries = readdirSync(dirPath, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))
    for (const entry of entries) {
      if (items.length >= maxItems) break
      if (entry.isFile() && entry.name.endsWith('.md')) {
        const full = join(dirPath, entry.name)
        const raw = readFileSync(full, 'utf8').slice(0, 32_768)
        const { meta, body } = parseFrontmatter(raw)
        items.push({
          kind,
          name: meta.name || basename(entry.name, '.md'),
          description: meta.description || body.split(/\r?\n/).find((l) => l.trim() && !l.startsWith('#'))?.slice(0, 180) || '',
          content: raw,
          source_path: full,
          metadata: meta,
        })
      } else if (entry.isDirectory() && kind === 'ecc_skill') {
        const skillFile = join(dirPath, entry.name, 'SKILL.md')
        if (existsSync(skillFile) && statSync(skillFile).isFile()) {
          const raw = readFileSync(skillFile, 'utf8').slice(0, 32_768)
          const { meta, body } = parseFrontmatter(raw)
          items.push({
            kind,
            name: meta.name || entry.name,
            description: meta.description || body.split(/\r?\n/).find((l) => l.trim() && !l.startsWith('#'))?.slice(0, 180) || '',
            content: raw,
            source_path: skillFile,
            metadata: meta,
          })
        }
      }
    }
  } catch {
    /* ignore unreadable dir */
  }
  return items
}

export function discoverHostOpenCodeAndEcc() {
  const home = homedir()
  const opencodeBin = findBinary('opencode')
  const dshBin = findBinary('dsh')

  const opencodeCandidates = [
    process.env.OPENCODE_CONFIG_DIR || config.opencodeConfigDir,
    join(ROOT, '.opencode'),
    join(ROOT, 'opencode.json'),
    join(home, '.config', 'opencode'),
    join(home, '.opencode'),
  ].filter(Boolean)

  const eccCandidates = [
    process.env.ECC_DIR || config.eccDir,
    join(ROOT, '.claude'),
    join(ROOT, '.ecc'),
    join(home, '.claude'),
    join(home, '.ecc'),
  ].filter(Boolean)

  const detectedOpenCodePaths = []
  let opencodeConfigJson = null
  for (const p of opencodeCandidates) {
    if (!existsSync(p)) continue
    detectedOpenCodePaths.push(p)
    const cfgPath = p.endsWith('.json') ? p : join(p, 'opencode.json')
    if (existsSync(cfgPath) && !opencodeConfigJson) {
      opencodeConfigJson = { path: cfgPath, parsed: readJsonSafe(cfgPath) }
    }
  }

  const detectedEccDirs = eccCandidates.filter((p) => existsSync(p) && statSync(p).isDirectory())
  const eccDiscovered = []
  for (const dir of detectedEccDirs) {
    eccDiscovered.push(...scanMarkdownDir(join(dir, 'agents'), 'ecc_agent'))
    eccDiscovered.push(...scanMarkdownDir(join(dir, 'commands'), 'ecc_command'))
    eccDiscovered.push(...scanMarkdownDir(join(dir, 'skills'), 'ecc_skill'))
  }
  for (const dir of detectedOpenCodePaths) {
    if (statSync(dir).isDirectory()) {
      eccDiscovered.push(...scanMarkdownDir(join(dir, 'agent'), 'ecc_agent'))
      eccDiscovered.push(...scanMarkdownDir(join(dir, 'agents'), 'ecc_agent'))
      eccDiscovered.push(...scanMarkdownDir(join(dir, 'command'), 'ecc_command'))
      eccDiscovered.push(...scanMarkdownDir(join(dir, 'commands'), 'ecc_command'))
    }
  }

  const dshPatchPath = join(home, '.dsh', 'profiles', 'web', 'cordis.patch.yml')
  const dshPresent = existsSync(dshPatchPath) || Boolean(dshBin)
  const arrancarPresent = existsSync(join(ROOT, 'arrancar.sh'))

  return {
    opencode: {
      binary_path: opencodeBin,
      cli_installed: Boolean(opencodeBin),
      config_paths: detectedOpenCodePaths,
      config_found: Boolean(opencodeConfigJson),
      config_file: opencodeConfigJson?.path ?? null,
      config: opencodeConfigJson?.parsed ?? null,
    },
    ecc: {
      detected_dirs: detectedEccDirs,
      configured: detectedEccDirs.length > 0,
      discovered_count: eccDiscovered.length,
      items: eccDiscovered,
    },
    dsh: {
      binary_path: dshBin,
      arrancar_script: arrancarPresent,
      cordis_patch_exists: existsSync(dshPatchPath),
      configured: dshPresent,
    },
    vps_requirements: {
      opencode_cli_missing: !opencodeBin,
      ecc_dir_missing: detectedEccDirs.length === 0,
      notes: [
        !opencodeBin ? 'Instalar el CLI `opencode` en el VPS o definir `OPENCODE_CONFIG_DIR` para ejecutar sesiones OpenCode desde FreeTok.' : null,
        detectedEccDirs.length === 0 ? 'Montar o configurar `~/.claude` / `ECC_DIR` en el VPS (o importar definiciones ECC manualmente desde la UI).' : null,
      ].filter(Boolean),
    },
  }
}

export function buildOpenCodeConfigSnippet({ baseUrl = `http://localhost:${config.port}/v1`, defaultModel = 'auto' } = {}) {
  return {
    $schema: 'https://opencode.ai/config.json',
    provider: {
      freetok: {
        npm: '@ai-sdk/openai-compatible',
        name: 'FreeTok Router',
        options: {
          baseURL: baseUrl,
          apiKey: '{env:FREETOK_API_KEY}',
        },
        models: {
          [defaultModel]: { name: 'FreeTok Smart Auto' },
          'auto:coding': { name: 'FreeTok Coding Profile' },
          'auto:reasoning': { name: 'FreeTok Reasoning Profile' },
          'auto:research': { name: 'FreeTok Research Profile' },
          'auto:free': { name: 'FreeTok Free Only ($0)' },
        },
      },
    },
    model: `freetok/${defaultModel}`,
  }
}

export function listStoredIntegrations(userId) {
  const rows = db.prepare(`
    SELECT * FROM integrations_state
    WHERE user_id IS NULL OR user_id = ?
    ORDER BY kind, name
  `).all(userId)
  return rows.map((r) => ({
    ...r,
    enabled: Boolean(r.enabled),
    metadata: safeJson(r.metadata_json, {}),
  }))
}

export function syncHostIntegrationsForUser(userId) {
  const host = discoverHostOpenCodeAndEcc()
  const now = Date.now()
  let synced = 0

  db.exec('BEGIN')
  try {
    if (host.opencode.config_found && host.opencode.config) {
      const id = `opencode_host_${userId}`
      db.prepare(`
        INSERT INTO integrations_state (id, user_id, kind, name, source, source_path, description, content, metadata_json, enabled, created_at, updated_at)
        VALUES (?, ?, 'opencode_config', 'opencode.json', 'host_filesystem', ?, 'Configuración OpenCode detectada en disco', ?, ?, 1, ?, ?)
        ON CONFLICT (id) DO UPDATE SET
          source_path = excluded.source_path,
          content = excluded.content,
          metadata_json = excluded.metadata_json,
          updated_at = excluded.updated_at
      `).run(
        id,
        userId,
        host.opencode.config_file,
        JSON.stringify(host.opencode.config, null, 2),
        JSON.stringify({ binary_path: host.opencode.binary_path }),
        now,
        now,
      )
      synced += 1
    }

    for (const item of host.ecc.items) {
      const slug = `${item.kind}_${item.name}`.toLowerCase().replace(/[^a-z0-9_-]+/g, '_').slice(0, 64)
      const id = `host_${userId}_${slug}`
      db.prepare(`
        INSERT INTO integrations_state (id, user_id, kind, name, source, source_path, description, content, metadata_json, enabled, created_at, updated_at)
        VALUES (?, ?, ?, ?, 'host_filesystem', ?, ?, ?, ?, 1, ?, ?)
        ON CONFLICT (id) DO UPDATE SET
          source_path = excluded.source_path,
          description = excluded.description,
          content = excluded.content,
          metadata_json = excluded.metadata_json,
          updated_at = excluded.updated_at
      `).run(
        id,
        userId,
        item.kind,
        item.name,
        item.source_path,
        item.description,
        item.content,
        JSON.stringify(item.metadata ?? {}),
        now,
        now,
      )
      synced += 1
    }
    db.exec('COMMIT')
  } catch (err) {
    db.exec('ROLLBACK')
    throw err
  }

  return { synced, host, items: listStoredIntegrations(userId) }
}

export function upsertEccItem(userId, { kind, name, description = '', content = '', metadata = {}, enabled = true }) {
  const validKinds = ['opencode_config', 'ecc_agent', 'ecc_command', 'ecc_skill']
  if (!validKinds.includes(kind)) {
    throw new Error(`Tipo inválido "${kind}". Valores permitidos: ${validKinds.join(', ')}`)
  }
  const cleanName = String(name ?? '').trim().slice(0, 80)
  if (!cleanName) throw new Error('Se requiere "name"')
  const now = Date.now()
  const existing = db.prepare(`
    SELECT id FROM integrations_state WHERE user_id = ? AND kind = ? AND name = ?
  `).get(userId, kind, cleanName)
  const id = existing?.id ?? randomUUID()

  db.prepare(`
    INSERT INTO integrations_state (id, user_id, kind, name, source, source_path, description, content, metadata_json, enabled, created_at, updated_at)
    VALUES (?, ?, ?, ?, 'imported', NULL, ?, ?, ?, ?, ?, ?)
    ON CONFLICT (id) DO UPDATE SET
      description = excluded.description,
      content = excluded.content,
      metadata_json = excluded.metadata_json,
      enabled = excluded.enabled,
      updated_at = excluded.updated_at
  `).run(
    id,
    userId,
    kind,
    cleanName,
    String(description ?? '').trim().slice(0, 300),
    String(content ?? ''),
    JSON.stringify(metadata ?? {}),
    enabled ? 1 : 0,
    now,
    now,
  )

  return db.prepare('SELECT * FROM integrations_state WHERE id = ?').get(id)
}

export function getEnabledEccSummary(userId) {
  const items = listStoredIntegrations(userId).filter((i) => i.enabled)
  const host = discoverHostOpenCodeAndEcc()
  return {
    opencode_cli_installed: host.opencode.cli_installed,
    opencode_config_found: host.opencode.config_found,
    ecc_dirs_found: host.ecc.detected_dirs,
    ecc_agents: items.filter((i) => i.kind === 'ecc_agent').map((i) => ({ name: i.name, description: i.description, source: i.source })),
    ecc_commands: items.filter((i) => i.kind === 'ecc_command').map((i) => ({ name: i.name, description: i.description, source: i.source })),
    ecc_skills: items.filter((i) => i.kind === 'ecc_skill').map((i) => ({ name: i.name, description: i.description, source: i.source })),
  }
}

export async function runOpenCodeCli(workspaceRoot, { prompt, agent = null, model = null, timeoutMs = 45_000, signal } = {}) {
  const cwd = validateWorkspaceRoot(workspaceRoot)
  const binary = findBinary('opencode')
  if (!binary) {
    return {
      ok: false,
      exit_code: null,
      stdout: '',
      stderr: 'El CLI `opencode` no está instalado en este entorno. Configuralo en el VPS o ejecutá las subtareas con los agentes nativos de FreeTok.',
      requires_vps_setup: true,
      duration_ms: 0,
    }
  }
  const cleanPrompt = String(prompt ?? '').trim()
  if (!cleanPrompt) {
    return { ok: false, exit_code: null, stdout: '', stderr: 'Se requiere "prompt" para opencode_run', duration_ms: 0 }
  }

  const args = ['run', cleanPrompt]
  if (agent) args.push('--agent', String(agent).trim())
  if (model) args.push('--model', String(model).trim())

  const env = {}
  for (const key of ['PATH', 'HOME', 'USER', 'LANG', 'LC_ALL', 'TERM', 'OPENCODE_CONFIG_DIR']) {
    if (process.env[key]) env[key] = process.env[key]
  }

  return new Promise((resolve) => {
    const started = Date.now()
    const child = spawn(binary, args, { cwd, shell: false, env, stdio: ['ignore', 'pipe', 'pipe'] })
    let stdout = ''
    let stderr = ''
    let timedOut = false
    const timer = setTimeout(() => {
      timedOut = true
      child.kill('SIGTERM')
    }, Math.max(5000, Math.min(120_000, Number(timeoutMs) || 45_000)))

    const onAbort = () => child.kill('SIGTERM')
    signal?.addEventListener('abort', onAbort, { once: true })

    child.stdout.on('data', (c) => { if (stdout.length < 65536) stdout += c.toString('utf8') })
    child.stderr.on('data', (c) => { if (stderr.length < 65536) stderr += c.toString('utf8') })
    child.on('error', (err) => {
      clearTimeout(timer)
      signal?.removeEventListener('abort', onAbort)
      resolve({ ok: false, exit_code: null, stdout, stderr: err.message, timed_out: false, duration_ms: Date.now() - started })
    })
    child.on('close', (code) => {
      clearTimeout(timer)
      signal?.removeEventListener('abort', onAbort)
      resolve({ ok: !timedOut && code === 0, exit_code: code, stdout, stderr, timed_out: timedOut, duration_ms: Date.now() - started })
    })
  })
}
