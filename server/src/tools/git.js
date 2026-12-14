import { spawn } from 'node:child_process'
import { resolveSafeWorkspacePath, validateWorkspaceRoot, WorkspaceSecurityError } from './workspace.js'

const MAX_OUTPUT = 64 * 1024
const GIT_TIMEOUT_MS = 15_000

function sanitizedEnv() {
  const env = {}
  for (const key of ['PATH', 'HOME', 'USER', 'LANG', 'LC_ALL', 'TERM', 'GIT_AUTHOR_NAME', 'GIT_AUTHOR_EMAIL', 'GIT_COMMITTER_NAME', 'GIT_COMMITTER_EMAIL']) {
    if (process.env[key]) env[key] = process.env[key]
  }
  env.GIT_TERMINAL_PROMPT = '0'
  return env
}

function runGitArgs(workspaceRoot, args, { timeoutMs = GIT_TIMEOUT_MS, signal } = {}) {
  const cwd = validateWorkspaceRoot(workspaceRoot)
  return new Promise((resolve) => {
    const started = Date.now()
    const child = spawn('git', args, {
      cwd,
      shell: false,
      env: sanitizedEnv(),
      stdio: ['ignore', 'pipe', 'pipe'],
    })

    let stdout = ''
    let stderr = ''
    let timedOut = false
    let aborted = false

    const timer = setTimeout(() => {
      timedOut = true
      child.kill('SIGTERM')
      setTimeout(() => { try { child.kill('SIGKILL') } catch { /* already exited */ } }, 1500)
    }, timeoutMs)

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
        exit_code: null,
        stdout,
        stderr: err.message,
        timed_out: false,
        duration_ms: Date.now() - started,
      })
    })

    child.on('close', (code) => {
      clearTimeout(timer)
      signal?.removeEventListener('abort', onAbort)
      resolve({
        ok: !timedOut && !aborted && code === 0,
        exit_code: code,
        stdout,
        stderr,
        timed_out: timedOut,
        aborted,
        duration_ms: Date.now() - started,
      })
    })
  })
}

export async function gitStatus(workspaceRoot, opts = {}) {
  const res = await runGitArgs(workspaceRoot, ['status', '--short', '--branch'], opts)
  return { ...res, workspace: workspaceRoot }
}

export async function gitDiff(workspaceRoot, { path = null, staged = false } = {}, opts = {}) {
  const args = ['diff']
  if (staged) args.push('--staged')
  if (path) {
    const safe = resolveSafeWorkspacePath(workspaceRoot, path, { mustExist: false, allowRoot: true })
    args.push('--', safe.relPath)
  }
  return runGitArgs(workspaceRoot, args, opts)
}

export async function gitLog(workspaceRoot, { limit = 15 } = {}, opts = {}) {
  const n = Math.max(1, Math.min(50, Number(limit) || 15))
  return runGitArgs(workspaceRoot, ['log', `-n`, String(n), '--oneline', '--decorate'], opts)
}

export async function gitBranches(workspaceRoot, opts = {}) {
  return runGitArgs(workspaceRoot, ['branch', '-a'], opts)
}

export async function gitStage(workspaceRoot, { paths = ['.'] } = {}, opts = {}) {
  const list = Array.isArray(paths) && paths.length ? paths : ['.']
  const safePaths = list.map((p) => resolveSafeWorkspacePath(workspaceRoot, String(p), { mustExist: false, allowRoot: true }).relPath)
  return runGitArgs(workspaceRoot, ['add', '--', ...safePaths], opts)
}

export async function gitCommit(workspaceRoot, { message, all = false } = {}, opts = {}) {
  const cleanMsg = String(message ?? '').trim()
  if (!cleanMsg) throw new WorkspaceSecurityError('Se requiere "message" para git commit', 'missing_commit_message', 400)
  if (all) {
    const addRes = await runGitArgs(workspaceRoot, ['add', '-A'], opts)
    if (!addRes.ok) return addRes
  }
  return runGitArgs(workspaceRoot, ['commit', '-m', cleanMsg.slice(0, 400)], opts)
}
