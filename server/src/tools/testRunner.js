import { spawn } from 'node:child_process'
import { existsSync, lstatSync, readdirSync, readFileSync } from 'node:fs'
import { basename, join, relative } from 'node:path'
import { resolveSafeWorkspacePath, validateWorkspaceRoot, WorkspaceSecurityError } from './workspace.js'

const MAX_OUTPUT = 128 * 1024
const DEFAULT_TIMEOUT_MS = 20_000
const MAX_TIMEOUT_MS = 60_000
const TEST_FILE_RE = /\.(test|spec)\.(js|mjs|cjs)$/i
const IGNORED_DIRS = new Set(['node_modules', '.git', 'dist', 'build', '.next', 'coverage'])

function buildSanitizedEnv() {
  const env = {}
  for (const key of ['PATH', 'HOME', 'USER', 'LANG', 'LC_ALL', 'TERM', 'TMPDIR', 'TZ']) {
    if (process.env[key]) env[key] = process.env[key]
  }
  env.NO_COLOR = '1'
  env.CI = '1'
  return env
}

function discoverTestFiles(workspaceRoot, targetRelPath = '.', maxFiles = 100) {
  const safeStart = resolveSafeWorkspacePath(workspaceRoot, targetRelPath, { mustExist: true, allowRoot: true })
  const st = lstatSync(safeStart.absPath)
  if (st.isSymbolicLink()) {
    throw new WorkspaceSecurityError(`Symlink no permitido en descubrimiento de pruebas: "${targetRelPath}"`, 'symlink_escape', 403)
  }
  if (st.isFile()) {
    if (!TEST_FILE_RE.test(basename(safeStart.absPath))) {
      throw new WorkspaceSecurityError(
        `Solo se permite ejecutar archivos de prueba (*.test.js/mjs/cjs o *.spec.js/mjs/cjs): "${safeStart.relPath}"`,
        'disallowed_test_file',
        403,
      )
    }
    return [safeStart.relPath]
  }

  const found = []
  function walk(absDir) {
    if (found.length >= maxFiles) return
    const entries = readdirSync(absDir, { withFileTypes: true })
      .sort((a, b) => a.name.localeCompare(b.name))

    for (const entry of entries) {
      if (found.length >= maxFiles) break
      if (IGNORED_DIRS.has(entry.name)) continue
      const full = join(absDir, entry.name)
      const entryStat = lstatSync(full)
      if (entryStat.isSymbolicLink()) {
        // Ignore or reject symlinks outside workspace; validate explicitly via resolveSafeWorkspacePath
        continue
      }
      if (entryStat.isDirectory()) {
        walk(full)
      } else if (entryStat.isFile() && TEST_FILE_RE.test(entry.name)) {
        const verified = resolveSafeWorkspacePath(workspaceRoot, relative(workspaceRoot, full), {
          mustExist: true,
          allowRoot: false,
        })
        found.push(verified.relPath)
      }
    }
  }

  walk(safeStart.absPath)
  return found
}

function parseYamlFailureBlock(lines) {
  const meta = {
    file: null,
    line: null,
    message: null,
    error: null,
    failureType: null,
  }
  let inErrorBlock = false
  const errorLines = []

  for (const rawLine of lines) {
    const trimmed = rawLine.trim()
    if (!trimmed) continue

    if (trimmed.startsWith('location:')) {
      inErrorBlock = false
      const rawLoc = trimmed.slice('location:'.length).trim().replace(/^['"]|['"]$/g, '')
      const m = rawLoc.match(/^(.*?):(\d+)(?::(\d+))?$/)
      if (m) {
        meta.file = m[1]
        meta.line = Number(m[2])
      } else {
        meta.file = rawLoc
      }
      continue
    }

    if (trimmed.startsWith('failureType:')) {
      inErrorBlock = false
      meta.failureType = trimmed.slice('failureType:'.length).trim().replace(/^['"]|['"]$/g, '')
      continue
    }

    if (trimmed.startsWith('error:')) {
      const rest = trimmed.slice('error:'.length).trim()
      if (rest === '|-' || rest === '|' || rest === '>-' || rest === '>') {
        inErrorBlock = true
      } else {
        inErrorBlock = false
        meta.error = rest.replace(/^['"]|['"]$/g, '')
      }
      continue
    }

    if (inErrorBlock) {
      if (/^[a-zA-Z0-9_]+:/.test(trimmed) && !trimmed.startsWith('Error:')) {
        inErrorBlock = false
      } else {
        errorLines.push(trimmed)
      }
    }
  }

  if (errorLines.length > 0) {
    meta.error = errorLines.join('\n')
  }
  if (meta.error) {
    meta.message = meta.error.split('\n')[0]
  }
  return meta
}

export function parseTapOutput(stdout, stderr = '', exitCode = 0) {
  const lines = String(stdout || '').split(/\r?\n/)
  const cases = []
  let summaryTests = null
  let summaryPass = null
  let summaryFail = null
  let summarySkipped = null
  let summaryDuration = null

  let i = 0
  while (i < lines.length) {
    const line = lines[i]

    const sumTests = line.match(/^#\s+tests\s+(\d+)/i)
    if (sumTests) { summaryTests = Number(sumTests[1]); i++; continue }
    const sumPass = line.match(/^#\s+pass\s+(\d+)/i)
    if (sumPass) { summaryPass = Number(sumPass[1]); i++; continue }
    const sumFail = line.match(/^#\s+fail\s+(\d+)/i)
    if (sumFail) { summaryFail = Number(sumFail[1]); i++; continue }
    const sumSkip = line.match(/^#\s+(?:skipped|skip)\s+(\d+)/i)
    if (sumSkip) { summarySkipped = Number(sumSkip[1]); i++; continue }
    const sumDur = line.match(/^#\s+duration_ms\s+([\d.]+)/i)
    if (sumDur) { summaryDuration = Math.round(Number(sumDur[1])); i++; continue }

    const testMatch = line.match(/^(\s*)(ok|not ok)\s+(\d+)\s*-\s*(.+)$/)
    if (testMatch) {
      const indent = testMatch[1].length
      const passed = testMatch[2] === 'ok'
      const rawTitle = testMatch[4].trim()
      const skipMatch = rawTitle.match(/\s+#\s*(SKIP|TODO)\b(.*)$/i)
      const skipped = Boolean(skipMatch)
      const name = skipMatch ? rawTitle.replace(/\s+#\s*(SKIP|TODO)\b.*$/i, '').trim() : rawTitle

      let yamlMeta = null
      let hasChildSubtests = false
      // Inspect indented block following this test line (YAML block or nested subtests)
      if (i + 1 < lines.length) {
        const nextLine = lines[i + 1]
        const nextIndent = (nextLine.match(/^(\s*)/)?.[1] || '').length
        if (nextIndent > indent && nextLine.trim().startsWith('# Subtest:')) {
          hasChildSubtests = true
        }
        // Look ahead for YAML diagnostic (`---` ... `...`) at indent + 2
        let j = i + 1
        while (j < lines.length) {
          const look = lines[j]
          const lookIndent = (look.match(/^(\s*)/)?.[1] || '').length
          if (look.trim() === '---' && lookIndent >= indent) {
            const yamlLines = []
            j++
            while (j < lines.length && lines[j].trim() !== '...') {
              yamlLines.push(lines[j])
              j++
            }
            yamlMeta = parseYamlFailureBlock(yamlLines)
            break
          }
          if (lookIndent <= indent && /^(ok|not ok)\s+\d+/.test(look.trim())) break
          if (/^1\.\.\d+/.test(look.trim()) && lookIndent <= indent) break
          j++
        }
      }

      cases.push({
        indent,
        name,
        passed,
        skipped,
        isSuiteWrapper: hasChildSubtests,
        file: yamlMeta?.file ?? null,
        line: yamlMeta?.line ?? null,
        message: yamlMeta?.message ?? null,
        error: yamlMeta?.error ?? null,
        failureType: yamlMeta?.failureType ?? null,
      })
    }

    i++
  }

  // Prefer leaf test cases when subtests exist so suite wrappers aren't double-counted
  const leafCases = cases.filter((c) => !c.isSuiteWrapper)
  const effectiveCases = leafCases.length > 0 ? leafCases : cases

  const parsedTotal = effectiveCases.length
  const parsedPassed = effectiveCases.filter((c) => c.passed && !c.skipped).length
  const parsedFailed = effectiveCases.filter((c) => !c.passed && !c.skipped).length
  const parsedSkipped = effectiveCases.filter((c) => c.skipped).length

  const total = summaryTests ?? parsedTotal
  const passed = summaryPass ?? parsedPassed
  let failed = summaryFail ?? parsedFailed
  const skipped = summarySkipped ?? parsedSkipped

  const failures = effectiveCases
    .filter((c) => !c.passed && !c.skipped)
    .map((c) => ({
      name: c.name,
      file: c.file,
      line: c.line,
      message: c.message || (stderr ? stderr.trim().split('\n')[0] : 'Prueba fallida'),
      error: c.error || null,
    }))

  // If process exited non-zero without a parsed test failure (e.g. syntax/import error in test file)
  if (exitCode !== 0 && failed === 0) {
    failed = 1
    const cleanErr = String(stderr || stdout || '').trim()
    const fileMatch = cleanErr.match(/(?:file:\/\/)?([^\s:()]+\.(?:js|mjs|cjs|ts|tsx)):(\d+)/)
    failures.push({
      name: 'Ejecución de suite',
      file: fileMatch ? fileMatch[1] : null,
      line: fileMatch ? Number(fileMatch[2]) : null,
      message: cleanErr ? cleanErr.split('\n')[0].slice(0, 300) : `Proceso finalizó con código ${exitCode}`,
      error: cleanErr.slice(0, 2000) || null,
    })
  }

  return {
    total: Math.max(total, passed + failed + skipped),
    passed,
    failed,
    skipped,
    duration_ms: summaryDuration,
    failures,
  }
}

function parseGenericOutput(stdout, stderr, exitCode) {
  const combined = `${stdout || ''}\n${stderr || ''}`
  if (/^TAP version \d+/m.test(stdout || '') || /^#\s+tests\s+\d+/m.test(stdout || '')) {
    return parseTapOutput(stdout, stderr, exitCode)
  }

  // Vitest / Jest style summary
  const testsLine = combined.match(/Tests?\s*:\s*(?:(\d+)\s+failed,\s*)?(?:(\d+)\s+skipped,\s*)?(\d+)\s+passed,\s*(\d+)\s+total/i)
    || combined.match(/Tests\s+(\d+)\s+failed\s*\|\s*(\d+)\s+passed\s*\((\d+)\)/i)

  if (testsLine) {
    if (testsLine.length === 5) {
      const failed = Number(testsLine[1] || 0)
      const skipped = Number(testsLine[2] || 0)
      const passed = Number(testsLine[3] || 0)
      const total = Number(testsLine[4] || passed + failed + skipped)
      return {
        total,
        passed,
        failed,
        skipped,
        duration_ms: null,
        failures: failed > 0 ? [{ name: 'Suite npm', file: null, line: null, message: String(stderr || stdout).trim().slice(0, 400), error: null }] : [],
      }
    }
    const failed = Number(testsLine[1] || 0)
    const passed = Number(testsLine[2] || 0)
    const total = Number(testsLine[3] || failed + passed)
    return {
      total,
      passed,
      failed,
      skipped: 0,
      duration_ms: null,
      failures: failed > 0 ? [{ name: 'Suite npm', file: null, line: null, message: String(stderr || stdout).trim().slice(0, 400), error: null }] : [],
    }
  }

  const failed = exitCode === 0 ? 0 : 1
  const errSnippet = String(stderr || stdout || '').trim()
  return {
    total: exitCode === 0 ? 1 : 1,
    passed: exitCode === 0 ? 1 : 0,
    failed,
    skipped: 0,
    duration_ms: null,
    failures: failed > 0
      ? [{
          name: 'npm test',
          file: 'package.json',
          line: null,
          message: errSnippet ? errSnippet.split('\n')[0].slice(0, 300) : `Código de salida ${exitCode}`,
          error: errSnippet.slice(0, 2000) || null,
        }]
      : [],
  }
}

function readPackageJsonIfSafe(workspaceRoot) {
  const pkgPath = join(workspaceRoot, 'package.json')
  if (!existsSync(pkgPath)) return null
  const safePkg = resolveSafeWorkspacePath(workspaceRoot, 'package.json', { mustExist: true, allowRoot: false })
  try {
    return JSON.parse(readFileSync(safePkg.absPath, 'utf8'))
  } catch {
    throw new WorkspaceSecurityError('package.json del workspace no es un JSON válido', 'invalid_package_json', 400)
  }
}

function spawnControlled(bin, args, cwd, timeoutMs, signal) {
  return new Promise((resolve) => {
    const started = Date.now()
    const child = spawn(bin, args, {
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
        exit_code: null,
        stdout,
        stderr: err.message,
        timed_out: false,
        aborted,
        duration_ms: Date.now() - started,
      })
    })

    child.on('close', (code) => {
      clearTimeout(timer)
      signal?.removeEventListener('abort', onAbort)
      resolve({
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

export async function runTestSuite(workspaceRoot, args = {}, { signal = null } = {}) {
  const cleanRoot = validateWorkspaceRoot(workspaceRoot)
  const requestedRunner = typeof args.runner === 'string' && args.runner.trim()
    ? args.runner.trim().toLowerCase()
    : 'auto'

  if (!['auto', 'node_test', 'npm_test'].includes(requestedRunner)) {
    throw new WorkspaceSecurityError(
      `Runner de pruebas no autorizado: "${requestedRunner}". Permitidos: auto, node_test, npm_test`,
      'unsupported_test_runner',
      400,
    )
  }

  const timeoutMs = Math.max(2000, Math.min(MAX_TIMEOUT_MS, Number(args.timeoutMs) || DEFAULT_TIMEOUT_MS))
  const testNamePattern = typeof args.testNamePattern === 'string' ? args.testNamePattern.trim() : ''
  if (testNamePattern && (testNamePattern.includes('\0') || testNamePattern.length > 200)) {
    throw new WorkspaceSecurityError('Patrón de filtro de pruebas inválido', 'invalid_test_pattern', 400)
  }

  const explicitFiles = Array.isArray(args.files)
    ? args.files.map((f) => String(f || '').trim()).filter(Boolean)
    : []
  const targetPath = typeof args.path === 'string' && args.path.trim() ? args.path.trim() : null

  const pkg = readPackageJsonIfSafe(cleanRoot)
  const rawTestScript = typeof pkg?.scripts?.test === 'string' ? pkg.scripts.test.trim() : ''
  const hasRealNpmTest = Boolean(rawTestScript && !/no test specified/i.test(rawTestScript))

  const selectedScript = typeof args.script === 'string' && args.script.trim() ? args.script.trim() : 'test'
  if (selectedScript !== 'test' && !/^test:[a-z0-9:_-]+$/i.test(selectedScript)) {
    throw new WorkspaceSecurityError(
      `Solo se permiten scripts npm "test" o "test:*", no "${selectedScript}"`,
      'disallowed_test_script',
      403,
    )
  }

  let effectiveRunner = requestedRunner
  if (requestedRunner === 'auto') {
    if (explicitFiles.length > 0 || targetPath) {
      effectiveRunner = 'node_test'
    } else if (hasRealNpmTest) {
      effectiveRunner = 'npm_test'
    } else {
      effectiveRunner = 'node_test'
    }
  }

  if (effectiveRunner === 'npm_test') {
    if (!pkg || typeof pkg?.scripts?.[selectedScript] !== 'string' || !pkg.scripts[selectedScript].trim()) {
      throw new WorkspaceSecurityError(
        `No existe el script "${selectedScript}" en package.json del workspace`,
        'missing_test_script',
        400,
      )
    }
    if (explicitFiles.length > 0 || targetPath) {
      throw new WorkspaceSecurityError(
        'Con runner "npm_test" no se admiten rutas arbitrarias; usá "node_test" para seleccionar archivos específicos',
        'invalid_test_runner_args',
        400,
      )
    }

    const npmArgs = selectedScript === 'test' ? ['test'] : ['run', selectedScript]
    const proc = await spawnControlled('npm', npmArgs, cleanRoot, timeoutMs, signal)
    const parsed = parseGenericOutput(proc.stdout, proc.stderr, proc.exit_code)
    const ok = !proc.timed_out && !proc.aborted && proc.exit_code === 0 && parsed.failed === 0
    const durationMs = parsed.duration_ms ?? proc.duration_ms

    return {
      ok,
      timed_out: proc.timed_out,
      exit_code: proc.exit_code,
      stdout: proc.stdout,
      stderr: proc.stderr,
      duration_ms: durationMs,
      data: {
        runner: 'npm_test',
        script: selectedScript,
        command: `npm ${npmArgs.join(' ')}`,
        workspace: cleanRoot,
        files: ['package.json'],
        total: parsed.total,
        passed: parsed.passed,
        failed: parsed.failed,
        skipped: parsed.skipped,
        duration_ms: durationMs,
        exit_code: proc.exit_code,
        ok,
        failures: parsed.failures,
        errors: parsed.failures.map((f) => ({
          file: f.file,
          line: f.line,
          test: f.name,
          message: f.message,
        })),
      },
    }
  }

  // node_test runner: validate every file strictly inside workspace (never execute outside workspace)
  let resolvedFiles = []
  if (explicitFiles.length > 0) {
    for (const f of explicitFiles) {
      if (f.startsWith('-')) {
        throw new WorkspaceSecurityError(`Flag no permitido en lista de archivos de prueba: "${f}"`, 'disallowed_test_flag', 403)
      }
      const safe = resolveSafeWorkspacePath(cleanRoot, f, { mustExist: true, allowRoot: false })
      const st = lstatSync(safe.absPath)
      if (st.isDirectory()) {
        resolvedFiles.push(...discoverTestFiles(cleanRoot, safe.relPath))
      } else if (st.isFile()) {
        if (!TEST_FILE_RE.test(basename(safe.absPath))) {
          throw new WorkspaceSecurityError(
            `Solo se permite ejecutar archivos de prueba (*.test.js/mjs/cjs o *.spec.js/mjs/cjs): "${safe.relPath}"`,
            'disallowed_test_file',
            403,
          )
        }
        resolvedFiles.push(safe.relPath)
      }
    }
  } else {
    resolvedFiles = discoverTestFiles(cleanRoot, targetPath || '.')
  }

  resolvedFiles = [...new Set(resolvedFiles)]
  if (resolvedFiles.length === 0) {
    throw new WorkspaceSecurityError(
      `No se encontraron archivos de prueba (*.test.js/mjs/cjs o *.spec.js/mjs/cjs) dentro del workspace (${targetPath || '.'})`,
      'no_test_files_found',
      404,
    )
  }

  const nodeArgs = ['--test', '--test-reporter=tap']
  if (testNamePattern) {
    nodeArgs.push(`--test-name-pattern=${testNamePattern}`)
  }
  nodeArgs.push(...resolvedFiles)

  const proc = await spawnControlled('node', nodeArgs, cleanRoot, timeoutMs, signal)
  const parsed = parseTapOutput(proc.stdout, proc.stderr, proc.exit_code)
  const ok = !proc.timed_out && !proc.aborted && proc.exit_code === 0 && parsed.failed === 0
  const durationMs = parsed.duration_ms ?? proc.duration_ms

  return {
    ok,
    timed_out: proc.timed_out,
    exit_code: proc.exit_code,
    stdout: proc.stdout,
    stderr: proc.stderr,
    duration_ms: durationMs,
    data: {
      runner: 'node_test',
      command: `node --test --test-reporter=tap ${resolvedFiles.join(' ')}`,
      workspace: cleanRoot,
      files: resolvedFiles,
      total: parsed.total,
      passed: parsed.passed,
      failed: parsed.failed,
      skipped: parsed.skipped,
      duration_ms: durationMs,
      exit_code: proc.exit_code,
      ok,
      failures: parsed.failures,
      errors: parsed.failures.map((f) => ({
        file: f.file,
        line: f.line,
        test: f.name,
        message: f.message,
      })),
    },
  }
}
