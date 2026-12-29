import { spawn } from 'node:child_process'
import { basename } from 'node:path'
import { resolveSafeWorkspacePath, validateWorkspaceRoot, WorkspaceSecurityError } from './workspace.js'

const MAX_OUTPUT = 64 * 1024
const DEFAULT_TIMEOUT_MS = 15_000
const MAX_TIMEOUT_MS = 60_000

/**
 * NOTE ON PROCESS ISOLATION BOUNDARY (Fase A Security Audit):
 * Using `spawn(..., { shell: false })` prevents shell metacharacter injection,
 * sub-shell syntax (`&&`, `|`, `$(...)`), and workspace argument escapes, but it
 * does NOT provide OS-level container/UID/seccomp/network isolation.
 * Therefore:
 * 1) Interactive shells and arbitrary scripting interpreters are hard-blocked.
 * 2) Flag smuggling on `node`, `npm`, and `git` is strictly rejected.
 * 3) Any non-trivial Node/npm/script execution requires explicit human approval
 *    and runs under the NEXORA server OS user until containerized in VPS.
 */
const HARD_BLOCKED_BINS = new Set([
  // Privilege escalation & system administration
  'sudo', 'su', 'doas', 'chmod', 'chown', 'chgrp', 'dd', 'mkfs', 'fdisk', 'parted',
  'shutdown', 'reboot', 'halt', 'poweroff', 'init', 'iptables', 'ufw', 'nft',
  'passwd', 'useradd', 'userdel', 'usermod', 'groupadd', 'mount', 'umount',
  'chroot', 'kill', 'pkill', 'killall', 'nohup', 'setsid', 'ssh', 'scp', 'rsync',
  // Shells & command wrappers (would defeat shell: false)
  'sh', 'bash', 'zsh', 'dash', 'fish', 'ksh', 'csh', 'tcsh', 'ash', 'busybox',
  'pwsh', 'powershell', 'cmd', 'cmd.exe', 'env', 'xargs',
  // Unsandboxed scripting / debug / network socket interpreters
  'python', 'python2', 'python3', 'perl', 'ruby', 'php', 'lua', 'awk', 'gawk',
  'mawk', 'nawk', 'expect', 'tclsh', 'strace', 'ltrace', 'gdb',
  'socat', 'nc', 'ncat', 'netcat', 'telnet', 'ftp',
])

const SHELL_OPERATORS = ['&&', '||', ';', '|', '>', '<', '`', '$(', '\n', '\r']
const SAFE_READ_BINS = new Set(['pwd', 'ls', 'wc', 'head', 'tail', 'cat', 'which', 'echo'])
const SAFE_NPM_SCRIPTS = new Set(['test', 'lint', 'build', 'check'])
const SAFE_GIT_SUBCOMMANDS = new Set(['status', 'diff', 'log', 'branch', 'show', 'rev-parse'])

const SAFE_NODE_TEST_FLAGS = new Set(['--test-only', '--no-warnings'])
const SAFE_NODE_TEST_VALUE_PREFIXES = ['--test-name-pattern=', '--test-reporter=', '--test-concurrency=']
const NODE_BLOCKED_FLAGS = new Set([
  '--inspect', '--inspect-brk', '--inspect-port', '--loader', '--experimental-loader',
  '--experimental-permission', '--allow-fs-read', '--allow-fs-write',
  '--allow-child-process', '--allow-worker',
])

const NPM_BLOCKED_FLAGS = new Set([
  '--script-shell', '--userconfig', '--globalconfig', '--prefix', '--global', '-g',
  '--browser', '--foreground-scripts',
])

export function tokenizeCommand(command) {
  const raw = String(command ?? '').trim()
  if (!raw) throw new WorkspaceSecurityError('Comando vacío', 'empty_command', 400)
  if (raw.includes('\0')) throw new WorkspaceSecurityError('Comando contiene bytes nulos', 'invalid_command', 400)

  const tokens = []
  let current = ''
  let quote = null
  let escaped = false

  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i]
    if (escaped) {
      current += ch
      escaped = false
      continue
    }
    if (ch === '\\' && quote !== "'") {
      escaped = true
      continue
    }
    if (quote) {
      if (ch === quote) quote = null
      else current += ch
      continue
    }
    if (ch === "'" || ch === '"') {
      quote = ch
      continue
    }
    if (/\s/.test(ch)) {
      if (current) {
        tokens.push(current)
        current = ''
      }
      continue
    }
    for (const op of SHELL_OPERATORS) {
      if (raw.startsWith(op, i)) {
        throw new WorkspaceSecurityError(
          `Operador de shell no permitido en ejecución controlada ("${op}")`,
          'disallowed_shell_operator',
          403,
        )
      }
    }
    current += ch
  }

  if (quote) throw new WorkspaceSecurityError('Comillas sin cerrar en el comando', 'unclosed_quote', 400)
  if (current) tokens.push(current)
  if (!tokens.length) throw new WorkspaceSecurityError('Comando vacío', 'empty_command', 400)
  return tokens
}

function checkCandidatePathArg(workspaceRoot, candidateArg) {
  if (!candidateArg) return
  if (candidateArg === '~' || candidateArg.startsWith('~/')) {
    throw new WorkspaceSecurityError('Acceso fuera del workspace bloqueado ("~")', 'path_escape', 403)
  }
  resolveSafeWorkspacePath(workspaceRoot, candidateArg, { mustExist: false, allowRoot: true })
}

function inspectArgsForSensitiveAccess(workspaceRoot, tokens) {
  for (const tok of tokens) {
    if (typeof tok !== 'string') continue
    if (tok.includes('\0')) {
      throw new WorkspaceSecurityError('Argumento contiene bytes nulos', 'invalid_command', 403)
    }
    const lower = tok.toLowerCase()
    if (
      lower.includes('.vault.key')
      || lower.includes('nexora.db') || lower.includes('freetok.db')
      || lower === '.env'
      || lower.startsWith('.env.')
      || lower.includes('/.env')
      || lower.includes('=.env')
      || lower.includes('.git/config')
      || lower.includes('.git/hooks')
      || lower.includes('.git/credentials')
    ) {
      throw new WorkspaceSecurityError('Acceso bloqueado a archivos sensibles de bóveda o configuración', 'blocked_sensitive_arg', 403)
    }

    if (!tok.startsWith('-')) {
      checkCandidatePathArg(workspaceRoot, tok)
      continue
    }

    // Handle `--flag=value` and `-f=value`
    const eqIdx = tok.indexOf('=')
    if (eqIdx > 0) {
      const val = tok.slice(eqIdx + 1)
      checkCandidatePathArg(workspaceRoot, val)
    }

    // Handle attached short-flag paths like `-f/etc/passwd` or `-C../outside`
    if (!tok.startsWith('--')) {
      const slashIdx = tok.indexOf('/')
      const dotsIdx = tok.indexOf('..')
      const idx = slashIdx >= 0 && dotsIdx >= 0 ? Math.min(slashIdx, dotsIdx) : Math.max(slashIdx, dotsIdx)
      if (idx >= 0) {
        checkCandidatePathArg(workspaceRoot, tok.slice(idx))
      }
    }
  }
}

function assertCleanNodeInvocation(workspaceRoot, args) {
  for (const a of args) {
    const flagName = a.includes('=') ? a.slice(0, a.indexOf('=')) : a
    if (NODE_BLOCKED_FLAGS.has(flagName)) {
      throw new WorkspaceSecurityError(`Flag de Node bloqueado por seguridad: "${flagName}"`, 'disallowed_node_flag', 403)
    }
  }

  if (args.length === 1 && (args[0] === '--version' || args[0] === '-v')) {
    return { risk_level: 'safe', reason: 'Consulta de versión de Node.js' }
  }

  if (args.length >= 1 && (args[0] === '--test' || args[0] === '--check')) {
    for (let i = 1; i < args.length; i++) {
      const a = args[i]
      if (a.startsWith('-')) {
        const okFlag = SAFE_NODE_TEST_FLAGS.has(a) || SAFE_NODE_TEST_VALUE_PREFIXES.some((p) => a.startsWith(p))
        if (!okFlag) {
          throw new WorkspaceSecurityError(
            `Flag no permitido junto a "node ${args[0]}": "${a}"`,
            'disallowed_node_flag',
            403,
          )
        }
      } else {
        resolveSafeWorkspacePath(workspaceRoot, a, { mustExist: true, allowRoot: false })
      }
    }
    return {
      risk_level: 'safe',
      reason: `Verificación/pruebas Node en workspace (${args[0]}). Sin aislamiento de contenedor OS.`,
    }
  }

  return {
    risk_level: 'sensitive',
    reason: 'Ejecución de código Node bajo usuario del servidor (sin sandbox OS); requiere aprobación humana',
  }
}

function assertCleanNpmInvocation(args) {
  for (const a of args) {
    const flagName = a.includes('=') ? a.slice(0, a.indexOf('=')) : a
    if (NPM_BLOCKED_FLAGS.has(flagName)) {
      throw new WorkspaceSecurityError(`Flag de npm bloqueado por seguridad: "${flagName}"`, 'disallowed_npm_flag', 403)
    }
  }

  if (args.length === 1 && (args[0] === '--version' || args[0] === '-v')) {
    return { risk_level: 'safe', reason: 'Consulta de versión de npm' }
  }
  if (args.length === 1 && args[0] === 'test') {
    return { risk_level: 'safe', reason: 'Ejecución de suite npm test del workspace (sin sandbox OS)' }
  }
  if (args.length === 2 && args[0] === 'run' && SAFE_NPM_SCRIPTS.has(args[1])) {
    return { risk_level: 'safe', reason: `Script seguro npm run ${args[1]} (sin sandbox OS)` }
  }
  if (['install', 'i', 'add', 'uninstall', 'publish', 'exec', 'x'].includes(args[0])) {
    return { risk_level: 'external', reason: `Operación de paquetes/red npm ${args[0]} requiere aprobación` }
  }
  return { risk_level: 'sensitive', reason: `Comando npm ${args[0] || ''} requiere aprobación humana` }
}

function assertCleanGitInvocation(args) {
  for (const a of args) {
    const lower = a.toLowerCase()
    if (
      a === '-c'
      || a.startsWith('-c')
      || lower.startsWith('--config-env')
      || lower.startsWith('--git-dir')
      || lower.startsWith('--work-tree')
      || lower.startsWith('--upload-pack')
      || lower.startsWith('--receive-pack')
      || lower.startsWith('--exec')
      || lower === '--ext-diff'
    ) {
      throw new WorkspaceSecurityError(`Flag Git potencialmente peligroso bloqueado: "${a}"`, 'disallowed_git_flag', 403)
    }
  }

  const sub = args[0] || ''
  if (SAFE_GIT_SUBCOMMANDS.has(sub)) {
    return { risk_level: 'safe', reason: `Inspección Git de solo lectura (git ${sub})` }
  }
  if (['push', 'fetch', 'pull', 'clone', 'remote'].includes(sub)) {
    return { risk_level: 'external', reason: `Operación Git remota (${sub}) requiere aprobación` }
  }
  if (['reset', 'clean', 'rm', 'rebase'].includes(sub)) {
    return { risk_level: 'destructive', reason: `Operación Git destructiva (${sub}) requiere aprobación` }
  }
  return { risk_level: 'sensitive', reason: `Operación Git mutante (${sub || 'git'}) requiere aprobación` }
}

export function classifyCommandPolicy(workspaceRoot, rawCommand, explicitArgs = null) {
  const cleanRoot = validateWorkspaceRoot(workspaceRoot)
  const tokens = Array.isArray(explicitArgs)
    ? [String(rawCommand ?? '').trim(), ...explicitArgs.map(String)]
    : tokenizeCommand(rawCommand)

  const bin = tokens[0]
  if (!bin) throw new WorkspaceSecurityError('Comando vacío', 'empty_command', 400)
  if (bin.includes('/') || bin.includes('\\')) {
    throw new WorkspaceSecurityError('No se permiten rutas arbitrarias de ejecutables', 'disallowed_binary_path', 403)
  }

  const binName = basename(bin).toLowerCase()
  const args = tokens.slice(1)

  if (HARD_BLOCKED_BINS.has(binName)) {
    throw new WorkspaceSecurityError(`Comando "${binName}" bloqueado por política de seguridad`, 'blocked_command', 403)
  }

  if (binName === 'find') {
    for (const a of args) {
      if (['-exec', '-execdir', '-ok', '-okdir', '-delete'].includes(a.toLowerCase())) {
        throw new WorkspaceSecurityError(`Opción "${a}" de find bloqueada por política de seguridad`, 'blocked_command', 403)
      }
    }
  }

  inspectArgsForSensitiveAccess(cleanRoot, args)

  if (SAFE_READ_BINS.has(binName)) {
    return { bin, binName, args, tokens, risk_level: 'safe', reason: 'Lectura segura dentro del workspace' }
  }

  if (binName === 'node') {
    const policy = assertCleanNodeInvocation(cleanRoot, args)
    return { bin, binName, args, tokens, ...policy }
  }

  if (binName === 'npm') {
    const policy = assertCleanNpmInvocation(args)
    return { bin, binName, args, tokens, ...policy }
  }

  if (binName === 'git') {
    const policy = assertCleanGitInvocation(args)
    return { bin, binName, args, tokens, ...policy }
  }

  if (['rm', 'rmdir', 'mv', 'truncate', 'shred'].includes(binName)) {
    return { bin, binName, args, tokens, risk_level: 'destructive', reason: `Comando potencialmente destructivo (${binName}) requiere aprobación` }
  }

  if (['curl', 'wget', 'opencode', 'npx', 'pnpm', 'yarn'].includes(binName)) {
    return { bin, binName, args, tokens, risk_level: 'external', reason: `Comando externo o de red (${binName}) requiere aprobación` }
  }

  return { bin, binName, args, tokens, risk_level: 'sensitive', reason: `Comando "${binName}" fuera de la lista de solo lectura; requiere aprobación` }
}

function buildSanitizedEnv() {
  const env = {}
  for (const key of ['PATH', 'HOME', 'USER', 'LANG', 'LC_ALL', 'TERM', 'TMPDIR', 'TZ']) {
    if (process.env[key]) env[key] = process.env[key]
  }
  env.NO_COLOR = '1'
  env.CI = '1'
  return env
}

export async function runControlledCommand(workspaceRoot, { command, args = null, timeoutMs = DEFAULT_TIMEOUT_MS, signal } = {}) {
  const cwd = validateWorkspaceRoot(workspaceRoot)
  const parsed = classifyCommandPolicy(cwd, command, args)
  const effectiveTimeout = Math.max(1000, Math.min(MAX_TIMEOUT_MS, Number(timeoutMs) || DEFAULT_TIMEOUT_MS))

  return new Promise((resolve) => {
    const started = Date.now()
    const child = spawn(parsed.binName, parsed.args, {
      cwd,
      shell: false,
      env: buildSanitizedEnv(),
      stdio: ['ignore', 'pipe', 'pipe'],
    })

    let stdout = ''
    let stderr = ''
    let timedOut = false
    let aborted = false

    const timer = setTimeout(() => {
      timedOut = true
      child.kill('SIGTERM')
      setTimeout(() => { try { child.kill('SIGKILL') } catch { /* ignore */ } }, 1500)
    }, effectiveTimeout)

    function onAbort() {
      aborted = true
      child.kill('SIGTERM')
    }
    signal?.addEventListener('abort', onAbort, { once: true })

    child.stdout.on('data', (chunk) => {
      if (stdout.length < MAX_OUTPUT) stdout += chunk.toString('utf8').slice(0, MAX_OUTPUT - stdout.length)
    })
    child.stderr.on('data', (chunk) => {
      if (stderr.length < MAX_OUTPUT) stderr += chunk.toString('utf8').slice(0, MAX_OUTPUT - stderr.length)
    })

    child.on('error', (err) => {
      clearTimeout(timer)
      signal?.removeEventListener('abort', onAbort)
      resolve({
        ok: false,
        command: parsed.tokens.join(' '),
        cwd,
        exit_code: null,
        stdout,
        stderr: err.message,
        timed_out: false,
        aborted,
        duration_ms: Date.now() - started,
        risk_level: parsed.risk_level,
      })
    })

    child.on('close', (code) => {
      clearTimeout(timer)
      signal?.removeEventListener('abort', onAbort)
      resolve({
        ok: !timedOut && !aborted && code === 0,
        command: parsed.tokens.join(' '),
        cwd,
        exit_code: code,
        stdout,
        stderr,
        timed_out: timedOut,
        aborted,
        duration_ms: Date.now() - started,
        risk_level: parsed.risk_level,
      })
    })
  })
}
