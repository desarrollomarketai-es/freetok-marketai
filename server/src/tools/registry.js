import { randomUUID } from 'node:crypto'
import { resolve } from 'node:path'
import { db } from '../lib/db.js'
import { memoryEngine, MEMORY_LIFECYCLES, MEMORY_SCOPES, normalizeAgentMemoryScope } from '../memory/engine.js'
import { deleteFile, listFiles, patchFile, readFile, searchFiles, writeFile } from './files.js'
import { gitBranches, gitCommit, gitDiff, gitLog, gitStage, gitStatus } from './git.js'
import { classifyCommandPolicy, runControlledCommand } from './terminal.js'
import { runTestSuite } from './testRunner.js'
import { validateAndNormalizeUrl, webFetch } from './webFetch.js'
import { webSearch } from './webSearch.js'
import { isSensitiveCorePath, resolveProjectWorkspace, resolveSafeWorkspacePath, WorkspaceSecurityError } from './workspace.js'

export class ApprovalRequiredError extends Error {
  constructor({ approval, toolExecution }) {
    super(`Se requiere aprobación humana para "${approval.tool_name}": ${approval.summary}`)
    this.name = 'ApprovalRequiredError'
    this.code = 'approval_required'
    this.status = 409
    this.approval = approval
    this.toolExecution = toolExecution
  }
}

export const TOOL_CATALOG = [
  {
    name: 'list_files',
    category: 'filesystem',
    default_risk: 'safe',
    description: 'Lista archivos y directorios dentro del workspace del proyecto (solo lectura).',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Ruta relativa dentro del workspace (por defecto ".")' },
        maxDepth: { type: 'number', description: 'Profundidad máxima (1-6)' },
      },
    },
  },
  {
    name: 'read_file',
    category: 'filesystem',
    default_risk: 'safe',
    description: 'Lee líneas de un archivo de texto dentro del workspace del proyecto.',
    parameters: {
      type: 'object',
      required: ['path'],
      properties: {
        path: { type: 'string', description: 'Ruta relativa del archivo dentro del workspace' },
        startLine: { type: 'number' },
        endLine: { type: 'number' },
      },
    },
  },
  {
    name: 'search_files',
    category: 'filesystem',
    default_risk: 'safe',
    description: 'Busca texto dentro de los archivos del workspace del proyecto.',
    parameters: {
      type: 'object',
      required: ['query'],
      properties: {
        query: { type: 'string' },
        path: { type: 'string' },
        maxMatches: { type: 'number' },
      },
    },
  },
  {
    name: 'write_file',
    category: 'filesystem',
    default_risk: 'sensitive',
    description: 'Crea o sobrescribe un archivo dentro del workspace del proyecto.',
    parameters: {
      type: 'object',
      required: ['path', 'content'],
      properties: {
        path: { type: 'string' },
        content: { type: 'string' },
      },
    },
  },
  {
    name: 'patch_file',
    category: 'filesystem',
    default_risk: 'sensitive',
    description: 'Reemplaza un fragmento exacto dentro de un archivo existente del workspace.',
    parameters: {
      type: 'object',
      required: ['path', 'search', 'replace'],
      properties: {
        path: { type: 'string' },
        search: { type: 'string' },
        replace: { type: 'string' },
        replaceAll: { type: 'boolean' },
      },
    },
  },
  {
    name: 'delete_file',
    category: 'filesystem',
    default_risk: 'destructive',
    description: 'Elimina un archivo del workspace. Siempre requiere aprobación humana.',
    parameters: {
      type: 'object',
      required: ['path'],
      properties: {
        path: { type: 'string' },
      },
    },
  },
  {
    name: 'git_status',
    category: 'git',
    default_risk: 'safe',
    description: 'Muestra el estado actual del repositorio Git del workspace.',
    parameters: { type: 'object', properties: {} },
  },
  {
    name: 'git_diff',
    category: 'git',
    default_risk: 'safe',
    description: 'Muestra diferencias de Git (staged o working tree).',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string' },
        staged: { type: 'boolean' },
      },
    },
  },
  {
    name: 'git_log',
    category: 'git',
    default_risk: 'safe',
    description: 'Lista los últimos commits del repositorio.',
    parameters: {
      type: 'object',
      properties: { limit: { type: 'number' } },
    },
  },
  {
    name: 'git_branches',
    category: 'git',
    default_risk: 'safe',
    description: 'Lista las ramas del repositorio.',
    parameters: { type: 'object', properties: {} },
  },
  {
    name: 'git_stage',
    category: 'git',
    default_risk: 'sensitive',
    description: 'Agrega archivos al área de staging (git add).',
    parameters: {
      type: 'object',
      properties: {
        paths: { type: 'array', items: { type: 'string' } },
      },
    },
  },
  {
    name: 'git_commit',
    category: 'git',
    default_risk: 'sensitive',
    description: 'Crea un commit en Git. Siempre requiere aprobación humana.',
    parameters: {
      type: 'object',
      required: ['message'],
      properties: {
        message: { type: 'string' },
        all: { type: 'boolean' },
      },
    },
  },
  {
    name: 'run_command',
    category: 'terminal',
    default_risk: 'sensitive',
    description: 'Ejecuta un comando controlado sin shell en el workspace. Lectura/pruebas seguras corren directo; comandos mutantes o externos requieren aprobación.',
    parameters: {
      type: 'object',
      required: ['command'],
      properties: {
        command: { type: 'string', description: 'Comando completo a ejecutar sin operadores de shell' },
        args: { type: 'array', items: { type: 'string' } },
        timeoutMs: { type: 'number' },
      },
    },
  },
  {
    name: 'test_runner',
    category: 'testing',
    default_risk: 'safe',
    description: 'Ejecuta únicamente suites de pruebas autorizadas dentro del workspace (node:test o npm test) y devuelve totales, fallos y archivos con error.',
    parameters: {
      type: 'object',
      properties: {
        runner: { type: 'string', description: 'auto | node_test | npm_test (por defecto auto)' },
        files: { type: 'array', items: { type: 'string' }, description: 'Archivos *.test.* o *.spec.* relativos al workspace' },
        path: { type: 'string', description: 'Subdirectorio o archivo de prueba dentro del workspace' },
        script: { type: 'string', description: 'Script npm permitido ("test" o "test:*") cuando runner=npm_test' },
        testNamePattern: { type: 'string', description: 'Filtro opcional de nombre de prueba (--test-name-pattern)' },
        timeoutMs: { type: 'number', description: 'Tiempo máximo en ms (2000-60000)' },
      },
    },
  },
  {
    name: 'web_search',
    category: 'web',
    default_risk: 'safe',
    description: 'Realiza búsquedas web mediante proveedor desacoplado configurable y devuelve resultados estructurados (título, URL, extracto y fuente).',
    parameters: {
      type: 'object',
      required: ['query'],
      properties: {
        query: { type: 'string', description: 'Consulta de búsqueda' },
        maxResults: { type: 'number', description: 'Cantidad máxima de resultados (1-10, por defecto 5)' },
        timeoutMs: { type: 'number', description: 'Tiempo máximo en ms (2000-20000)' },
      },
    },
  },
  {
    name: 'web_fetch',
    category: 'web',
    default_risk: 'safe',
    description: 'Recupera contenido web público (HTTP/HTTPS en puertos estándar) validando DNS/IP, redirecciones, tamaño y aislando contenido externo no confiable.',
    parameters: {
      type: 'object',
      required: ['url'],
      properties: {
        url: { type: 'string', description: 'URL pública http:// o https://' },
        maxChars: { type: 'number', description: 'Máximo de caracteres de texto extraído (500-32000)' },
        maxBytes: { type: 'number', description: 'Máximo de bytes descargados (4096-1048576)' },
        timeoutMs: { type: 'number', description: 'Tiempo máximo en ms (1000-20000)' },
      },
    },
  },
  {
    name: 'memory_search',
    category: 'memory',
    default_risk: 'safe',
    description: 'Consulta la memoria empresarial persistente de NEXORA con búsqueda contextual, respetando alcance del agente y excluyendo memorias obsoletas o expiradas.',
    parameters: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Consulta de búsqueda (términos clave o tema)' },
        scope: { type: 'string', description: 'Filtro opcional: global | project | agent | task' },
        lifecycle: { type: 'string', description: 'Filtro opcional: ephemeral | working | operational | permanent | approved_decision' },
        topK: { type: 'number', description: 'Cantidad máxima de resultados (1-15, por defecto 6)' },
      },
    },
  },
  {
    name: 'memory_save',
    category: 'memory',
    default_risk: 'sensitive',
    description: 'Guarda un aprendizaje, contexto operativo o decisión en la memoria persistente con procedencia, confianza y retención. Guardar approved_decision o conocimiento permanente global requiere aprobación humana.',
    parameters: {
      type: 'object',
      required: ['title', 'content'],
      properties: {
        title: { type: 'string', description: 'Título corto y descriptivo' },
        content: { type: 'string', description: 'Contenido completo y verificable' },
        scope: { type: 'string', description: 'global | project | agent | task (por defecto project si hay proyecto, sino working/global)' },
        lifecycle: { type: 'string', description: 'ephemeral | working | operational | permanent | approved_decision' },
        tags: { type: 'array', items: { type: 'string' }, description: 'Etiquetas opcionales' },
        confidence: { type: 'number', description: 'Confianza entre 0 y 1 (por defecto 0.8)' },
        retention_policy: { type: 'string', description: 'session | days_7 | days_30 | days_90 | indefinite' },
        reason: { type: 'string', description: 'Motivo o evidencia de esta memoria' },
      },
    },
  },
]

const TOOL_BY_NAME = new Map(TOOL_CATALOG.map((t) => [t.name, t]))

export function openAiToolsForAgent(agent) {
  if (agent && agent.tools_enabled === false) return []
  // When allowed_tools is an array (including []), restrict strictly to those tools.
  const allowed = Array.isArray(agent?.allowed_tools)
    ? new Set(agent.allowed_tools)
    : null
  return TOOL_CATALOG
    .filter((t) => !allowed || allowed.has(t.name))
    .map((t) => ({
      type: 'function',
      function: {
        name: t.name,
        description: t.description,
        parameters: t.parameters,
      },
    }))
}

function safeJson(raw, fallback = null) {
  if (!raw) return fallback
  try { return JSON.parse(raw) } catch { return fallback }
}

function assertCurrentCollaborationTaskScope({ projectId, taskId }) {
  if (!taskId) {
    // A direct project-level tool call must not bypass the department workflow
    // by omitting taskId when its project belongs to an interdepartmental effort.
    const collaboration = projectId
      ? db.prepare('SELECT id FROM department_collaboration_projects WHERE project_id = ? LIMIT 1').get(projectId)
      : null
    if (collaboration) {
      throw new WorkspaceSecurityError(
        'Las herramientas de un proyecto interdepartamental deben ejecutarse desde una tarea con asignación autorizada.',
        'collaboration_scope_invalid',
        409,
      )
    }
    return
  }
  const task = db.prepare('SELECT project_id FROM tasks WHERE id = ?').get(taskId)
  if (!task) {
    throw new WorkspaceSecurityError(
      'La tarea ya no existe; la herramienta no puede ejecutarse.',
      'collaboration_scope_invalid',
      409,
    )
  }
  const mapping = db.prepare(`
    SELECT cp.id AS collaboration_project_id, cp.organization_id, cp.status,
      cp.plan_version, cpt.plan_version AS task_plan_version, cpt.department_id,
      cpt.director_assignment_id, cp.source_department_id, cp.target_department_id,
      cp.source_director_assignment_id, cp.target_director_assignment_id,
      t.project_id
    FROM department_collaboration_project_tasks cpt
    JOIN department_collaboration_projects cp
      ON cp.id = cpt.collaboration_project_id AND cp.organization_id = cpt.organization_id
    JOIN tasks t ON t.id = cpt.task_id
    WHERE cpt.task_id = ?
    LIMIT 1
  `).get(taskId)
  if (!mapping) {
    // Ordinary project tasks have no collaboration record and remain unaffected.
    // If the base project is collaborative, a missing task mapping is a security
    // invariant violation, not permission to bypass the collaboration checks.
    const collaboration = db.prepare(`
      SELECT id FROM department_collaboration_projects
      WHERE project_id = ? LIMIT 1
    `).get(task.project_id)
    if (collaboration) {
      throw new WorkspaceSecurityError(
        'La tarea pertenece a un proyecto interdepartamental pero perdió su asignación autorizada.',
        'collaboration_scope_invalid',
        409,
      )
    }
    return
  }

  const expectedDirectorId = mapping.department_id === mapping.source_department_id
    ? mapping.source_director_assignment_id
    : mapping.department_id === mapping.target_department_id
      ? mapping.target_director_assignment_id : null
  const approvals = db.prepare(`
    SELECT COUNT(*) AS total, COUNT(DISTINCT stage) AS stages
    FROM department_collaboration_project_approvals
    WHERE organization_id = ? AND collaboration_project_id = ?
      AND plan_version = ? AND decision = 'approved'
  `).get(mapping.organization_id, mapping.collaboration_project_id, mapping.plan_version)
  const validDirector = expectedDirectorId && db.prepare(`
    SELECT da.id FROM department_agent_assignments da
    JOIN agents a ON a.id = da.agent_id AND a.user_id IS NULL
      AND a.source = 'builtin' AND a.enabled = 1
    JOIN departments d ON d.id = da.department_id
      AND d.organization_id = da.organization_id AND d.status = 'active'
    WHERE da.id = ? AND da.organization_id = ? AND da.department_id = ?
      AND da.enabled = 1 AND da.is_department_head = 1
  `).get(expectedDirectorId, mapping.organization_id, mapping.department_id)
  const validSpecialist = db.prepare(`
    SELECT da.id FROM department_agent_assignments da
    JOIN agents a ON a.id = da.agent_id AND a.user_id IS NULL
      AND a.source = 'builtin' AND a.enabled = 1
    JOIN departments d ON d.id = da.department_id
      AND d.organization_id = da.organization_id AND d.status = 'active'
    WHERE da.organization_id = ? AND da.department_id = ?
      AND da.agent_id = (SELECT assigned_agent_id FROM tasks WHERE id = ?)
      AND da.enabled = 1 AND da.is_department_head = 0
  `).get(mapping.organization_id, mapping.department_id, taskId)

  const valid = mapping.status === 'ready' &&
    mapping.plan_version === mapping.task_plan_version &&
    mapping.project_id === projectId &&
    Number(approvals.total) === 3 && Number(approvals.stages) === 3 &&
    Boolean(validDirector) && Boolean(validSpecialist)
  if (!valid) {
    throw new WorkspaceSecurityError(
      'La autorización del proyecto interdepartamental cambió; la herramienta no puede ejecutarse.',
      'collaboration_scope_invalid',
      409,
    )
  }
}

export function assessToolRisk({ toolName, args = {}, workspaceRoot, projectPolicy = {}, agent = null, hasProject = false }) {
  const def = TOOL_BY_NAME.get(toolName)
  if (!def) {
    throw new WorkspaceSecurityError(`Herramienta desconocida "${toolName}"`, 'unknown_tool', 400)
  }

  const approvalMode = projectPolicy?.approval_mode === 'strict' ? 'strict' : 'balanced'

  if (['list_files', 'read_file', 'search_files', 'git_status', 'git_diff', 'git_log', 'git_branches', 'memory_search'].includes(toolName)) {
    return { category: def.category, risk_level: 'safe', requiresApproval: false, reason: 'Operación de solo lectura' }
  }

  if (toolName === 'delete_file') {
    const safe = resolveSafeWorkspacePath(workspaceRoot, args.path || '', { mustExist: false, allowRoot: false })
    return {
      category: 'filesystem',
      risk_level: 'destructive',
      requiresApproval: true,
      title: `Eliminar archivo ${safe.relPath}`,
      summary: `Eliminar permanentemente "${safe.relPath}" en ${workspaceRoot}`,
    }
  }

  if (toolName === 'write_file' || toolName === 'patch_file') {
    const safe = resolveSafeWorkspacePath(workspaceRoot, args.path || '', { mustExist: false, allowRoot: false })
    const coreSensitive = isSensitiveCorePath(workspaceRoot, safe.relPath)
    const needsApproval = approvalMode === 'strict' || coreSensitive || Boolean(args.require_approval)
    return {
      category: 'filesystem',
      risk_level: coreSensitive ? 'destructive' : (needsApproval ? 'sensitive' : 'safe'),
      requiresApproval: needsApproval,
      title: `${toolName === 'write_file' ? 'Escribir' : 'Parchear'} ${safe.relPath}`,
      summary: needsApproval
        ? `${toolName} sobre archivo protegido o modo estricto: "${safe.relPath}"`
        : `Edición dentro del workspace aislado: "${safe.relPath}"`,
    }
  }

  if (toolName === 'git_commit') {
    return {
      category: 'git',
      risk_level: 'sensitive',
      requiresApproval: true,
      title: `Git commit: ${String(args.message || '').slice(0, 60)}`,
      summary: `Crear commit en repositorio (${workspaceRoot})`,
    }
  }

  if (toolName === 'git_stage') {
    const needsApproval = approvalMode === 'strict'
    return {
      category: 'git',
      risk_level: needsApproval ? 'sensitive' : 'safe',
      requiresApproval: needsApproval,
      title: 'Git stage',
      summary: `Agregar archivos al staging de Git: ${(args.paths || ['.']).join(', ')}`,
    }
  }

  if (toolName === 'run_command') {
    const classified = classifyCommandPolicy(workspaceRoot, args.command, args.args ?? null)
    const requiresApproval = classified.risk_level !== 'safe'
    return {
      category: 'terminal',
      risk_level: classified.risk_level,
      requiresApproval,
      title: `Terminal: ${classified.tokens.join(' ').slice(0, 80)}`,
      summary: classified.reason,
      commandTokens: classified.tokens,
    }
  }

  if (toolName === 'test_runner') {
    const runner = typeof args.runner === 'string' && args.runner.trim() ? args.runner.trim().toLowerCase() : 'auto'
    if (!['auto', 'node_test', 'npm_test'].includes(runner)) {
      throw new WorkspaceSecurityError(`Runner de pruebas no autorizado: "${runner}"`, 'unsupported_test_runner', 400)
    }
    if (typeof args.path === 'string' && args.path.trim()) {
      resolveSafeWorkspacePath(workspaceRoot, args.path.trim(), { mustExist: true, allowRoot: true })
    }
    if (Array.isArray(args.files)) {
      for (const f of args.files) {
        const s = String(f || '').trim()
        if (!s) continue
        if (s.startsWith('-')) {
          throw new WorkspaceSecurityError(`Flag no permitido en files: "${s}"`, 'disallowed_test_flag', 403)
        }
        resolveSafeWorkspacePath(workspaceRoot, s, { mustExist: true, allowRoot: false })
      }
    }
    const needsApproval = approvalMode === 'strict' || Boolean(args.require_approval)
    return {
      category: 'testing',
      risk_level: needsApproval ? 'sensitive' : 'safe',
      requiresApproval: needsApproval,
      title: `Ejecutar pruebas (${runner})`,
      summary: `Ejecutar suite de pruebas autorizada dentro del workspace (${workspaceRoot})`,
    }
  }

  if (toolName === 'web_search') {
    const query = typeof args.query === 'string' ? args.query.trim() : ''
    if (!query || query.includes('\0')) {
      throw new WorkspaceSecurityError('La consulta "query" es requerida para web_search', 'invalid_search_query', 400)
    }
    const needsApproval = approvalMode === 'strict' || Boolean(args.require_approval)
    return {
      category: 'web',
      risk_level: needsApproval ? 'external' : 'safe',
      requiresApproval: needsApproval,
      title: `Búsqueda web: ${query.slice(0, 60)}`,
      summary: `Consultar proveedor de búsqueda web configurado para "${query.slice(0, 80)}"`,
    }
  }

  if (toolName === 'web_fetch') {
    const validated = validateAndNormalizeUrl(args.url)
    const needsApproval = approvalMode === 'strict' || Boolean(args.require_approval)
    return {
      category: 'web',
      risk_level: needsApproval ? 'external' : 'safe',
      requiresApproval: needsApproval,
      title: `Obtener URL: ${validated.hostname}`,
      summary: `Recuperar contenido externo validado de ${validated.href.slice(0, 100)}`,
    }
  }

  if (toolName === 'memory_save') {
    const title = typeof args.title === 'string' ? args.title.trim() : ''
    const content = typeof args.content === 'string' ? args.content.trim() : ''
    if (!title || !content) {
      throw new WorkspaceSecurityError('Se requiere "title" y "content" para guardar en memoria', 'invalid_memory_payload', 400)
    }
    const requestedScope = typeof args.scope === 'string' && args.scope.trim()
      ? args.scope.trim().toLowerCase()
      : (hasProject ? 'project' : (agent ? 'agent' : 'global'))
    if (!MEMORY_SCOPES.has(requestedScope)) {
      throw new WorkspaceSecurityError(`Scope de memoria inválido "${requestedScope}"`, 'invalid_memory_scope', 400)
    }
    const requestedLifecycle = typeof args.lifecycle === 'string' && args.lifecycle.trim()
      ? args.lifecycle.trim().toLowerCase()
      : 'working'
    if (!MEMORY_LIFECYCLES.has(requestedLifecycle) || requestedLifecycle === 'obsolete') {
      throw new WorkspaceSecurityError(`Ciclo de vida no permitido en memory_save: "${requestedLifecycle}"`, 'invalid_memory_lifecycle', 400)
    }
    if (agent) {
      const memScope = normalizeAgentMemoryScope(agent.memory_scope, agent.id)
      if (!memScope.write_scopes.includes(requestedScope)) {
        throw new WorkspaceSecurityError(
          `El agente "${agent.name}" no tiene permiso para escribir memoria en scope "${requestedScope}"`,
          'memory_scope_denied',
          403,
        )
      }
    }
    const needsApproval = approvalMode === 'strict'
      || Boolean(args.require_approval)
      || requestedScope === 'global'
      || requestedLifecycle === 'approved_decision'
      || (requestedLifecycle === 'permanent' && requestedScope === 'global')
    return {
      category: 'memory',
      risk_level: needsApproval ? 'sensitive' : 'safe',
      requiresApproval: needsApproval,
      title: `Guardar memoria (${requestedLifecycle}/${requestedScope}): ${title.slice(0, 60)}`,
      summary: needsApproval
        ? `Registrar decisión o conocimiento permanente global en memoria persistente: "${title.slice(0, 80)}"`
        : `Guardar memoria operativa (${requestedLifecycle}/${requestedScope}): "${title.slice(0, 80)}"`,
    }
  }

  return { category: def.category, risk_level: 'sensitive', requiresApproval: true, title: toolName, summary: toolName }
}

async function runToolRaw({ userId, project = null, taskId = null, executionId = null, agent = null, sourceAgentId = null, workspaceRoot, toolName, args, signal }) {
  switch (toolName) {
    case 'list_files': return { ok: true, data: listFiles(workspaceRoot, args) }
    case 'read_file': return { ok: true, data: readFile(workspaceRoot, args) }
    case 'search_files': return { ok: true, data: searchFiles(workspaceRoot, args) }
    case 'write_file': return { ok: true, data: writeFile(workspaceRoot, args) }
    case 'patch_file': return { ok: true, data: patchFile(workspaceRoot, args) }
    case 'delete_file': return { ok: true, data: deleteFile(workspaceRoot, args) }
    case 'git_status': return await gitStatus(workspaceRoot, { signal })
    case 'git_diff': return await gitDiff(workspaceRoot, args, { signal })
    case 'git_log': return await gitLog(workspaceRoot, args, { signal })
    case 'git_branches': return await gitBranches(workspaceRoot, { signal })
    case 'git_stage': return await gitStage(workspaceRoot, args, { signal })
    case 'git_commit': return await gitCommit(workspaceRoot, args, { signal })
    case 'run_command': return await runControlledCommand(workspaceRoot, { ...args, signal })
    case 'test_runner': return await runTestSuite(workspaceRoot, args, { signal })
    case 'web_search': return await webSearch(args, { signal })
    case 'web_fetch': return await webFetch(args, { signal })
    case 'memory_search': {
      const effectiveAgentId = agent?.id ?? sourceAgentId ?? null
      const agentScope = agent ? normalizeAgentMemoryScope(agent.memory_scope, agent.id) : null
      const entries = memoryEngine.searchMemories({
        userId,
        query: typeof args.query === 'string' ? args.query : '',
        projectId: project?.id ?? null,
        taskId,
        agentId: effectiveAgentId,
        agentScope,
        scope: typeof args.scope === 'string' && args.scope.trim() ? args.scope.trim().toLowerCase() : null,
        lifecycle: typeof args.lifecycle === 'string' && args.lifecycle.trim() ? args.lifecycle.trim().toLowerCase() : null,
        topK: Number(args.topK || agent?.max_memory_items || 6),
        trackAccess: true,
      })
      return { ok: true, data: { count: entries.length, entries } }
    }
    case 'memory_save': {
      const effectiveAgentId = agent?.id ?? sourceAgentId ?? null
      const scope = typeof args.scope === 'string' && args.scope.trim()
        ? args.scope.trim().toLowerCase()
        : (project?.id ? 'project' : (effectiveAgentId ? 'agent' : 'global'))
      const lifecycle = typeof args.lifecycle === 'string' && args.lifecycle.trim()
        ? args.lifecycle.trim().toLowerCase()
        : 'working'
      const entry = memoryEngine.createMemory({
        userId,
        title: args.title,
        content: args.content,
        scope,
        lifecycle,
        projectId: scope === 'project' || scope === 'task' ? (project?.id ?? args.project_id ?? null) : (args.project_id ?? project?.id ?? null),
        taskId: scope === 'task' ? (taskId ?? args.task_id ?? null) : (args.task_id ?? taskId ?? null),
        agentId: effectiveAgentId,
        executionId,
        tags: args.tags ?? [],
        sourceType: effectiveAgentId === 'coordinator' ? 'coordinator' : (effectiveAgentId ? 'agent' : 'user'),
        sourceRef: executionId ? `execution:${executionId}` : (taskId ? `task:${taskId}` : null),
        confidence: args.confidence ?? null,
        retentionPolicy: args.retention_policy ?? null,
        actorType: effectiveAgentId ? 'agent' : 'user',
        actorId: effectiveAgentId || String(userId),
        reason: args.reason ?? null,
      })
      return { ok: true, data: { entry } }
    }
    default:
      throw new WorkspaceSecurityError(`Herramienta desconocida "${toolName}"`, 'unknown_tool', 400)
  }
}

export function serializeToolExecution(row) {
  if (!row) return null
  return {
    ...row,
    args: safeJson(row.args_json, {}),
    output: safeJson(row.output_json, null),
  }
}

export function serializeApproval(row) {
  if (!row) return null
  return {
    ...row,
    payload: safeJson(row.payload_json, {}),
  }
}

export async function executeToolWithAudit({
  userId,
  project = null,
  workspacePath = null,
  taskId = null,
  executionId = null,
  stepId = null,
  agent = null,
  sourceAgentId = null,
  toolName,
  args = {},
  approvedApprovalId = null,
  existingToolExecutionId = null,
  signal = null,
}) {
  if (agent && agent.enabled === false) {
    throw new WorkspaceSecurityError(`El agente "${agent.name}" está deshabilitado y no puede ejecutar herramientas`, 'agent_disabled', 403)
  }
  if (agent && agent.tools_enabled === false) {
    throw new WorkspaceSecurityError(`El agente "${agent.name}" tiene las herramientas deshabilitadas`, 'tools_disabled', 403)
  }
  if (agent && Array.isArray(agent.allowed_tools) && !agent.allowed_tools.includes(toolName)) {
    throw new WorkspaceSecurityError(`El agente "${agent.name}" no tiene permiso para usar "${toolName}"`, 'tool_not_allowed', 403)
  }

  // Re-check collaboration authorization at the tool boundary, including tools
  // resumed later from a human approval, not only before/after the agent turn.
  assertCurrentCollaborationTaskScope({ projectId: project?.id ?? null, taskId })

  const workspaceRoot = workspacePath
    ? resolveProjectWorkspace({ id: project?.id ?? 'direct', workspace_path: workspacePath })
    : resolveProjectWorkspace(project ?? { id: `user_${userId}` })
  const projectPolicy = safeJson(project?.workspace_policy_json, {}) ?? {}

  const started = Date.now()
  const toolExecId = existingToolExecutionId || randomUUID()
  const cleanArgs = args && typeof args === 'object' ? args : {}
  const def = TOOL_BY_NAME.get(toolName)

  const recordToolOutcome = ({ status, riskLevel, category, data = null, stdout = null, stderr = null, exitCode = null, error = null, approvalId = approvedApprovalId ?? null, durationMs = null }) => {
    const now = Date.now()
    const elapsed = durationMs ?? (now - started)
    const outputStr = data !== null && data !== undefined ? JSON.stringify(data) : null
    if (existingToolExecutionId) {
      db.prepare(`
        UPDATE tool_executions
        SET status = ?, approval_id = COALESCE(?, approval_id), output_json = ?, stdout = ?, stderr = ?,
            exit_code = ?, error = ?, duration_ms = ?, updated_at = ?
        WHERE id = ? AND user_id = ?
      `).run(status, approvalId, outputStr, stdout, stderr, exitCode, error, elapsed, now, toolExecId, userId)
    } else {
      db.prepare(`
        INSERT INTO tool_executions (
          id, user_id, project_id, task_id, execution_id, step_id, agent_id,
          tool_name, category, args_json, workspace_path, risk_level, status,
          approval_id, output_json, stdout, stderr, exit_code, error, duration_ms,
          created_at, updated_at
        )
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        toolExecId,
        userId,
        project?.id ?? null,
        taskId,
        executionId,
        stepId,
        agent?.id ?? sourceAgentId ?? null,
        toolName,
        category,
        JSON.stringify(cleanArgs),
        workspaceRoot,
        riskLevel,
        status,
        approvalId,
        outputStr,
        stdout,
        stderr,
        exitCode,
        error,
        elapsed,
        now,
        now,
      )
    }
  }

  let risk
  try {
    risk = assessToolRisk({
      toolName,
      args: cleanArgs,
      workspaceRoot,
      projectPolicy,
      agent,
      hasProject: Boolean(project?.id),
    })
  } catch (err) {
    recordToolOutcome({
      status: 'blocked',
      riskLevel: 'blocked',
      category: def?.category ?? 'unknown',
      error: err.message,
    })
    throw err
  }

  // Human approval enforcement with atomic single-use token consumption
  let validApproval = null
  if (risk.requiresApproval) {
    if (approvedApprovalId) {
      db.exec('BEGIN IMMEDIATE')
      try {
        const candidateApproval = db.prepare(`
          SELECT * FROM approvals WHERE id = ? AND user_id = ?
        `).get(approvedApprovalId, userId)
        if (!candidateApproval || candidateApproval.status !== 'approved' || candidateApproval.consumed_at !== null) {
          throw new WorkspaceSecurityError(
            'Aprobación humana inválida, ya consumida o no autorizada',
            'invalid_approval',
            403,
          )
        }
        const apPayload = safeJson(candidateApproval.payload_json, {}) ?? {}
        const sameArgs = JSON.stringify(apPayload.args ?? {}) === JSON.stringify(cleanArgs)
        const sameWorkspace = !apPayload.workspace_path || resolve(apPayload.workspace_path) === resolve(workspaceRoot)
        const sameProject = (candidateApproval.project_id ?? null) === (project?.id ?? null)
        if (candidateApproval.tool_name !== toolName || !sameArgs || !sameWorkspace || !sameProject) {
          throw new WorkspaceSecurityError('La aprobación no coincide con la operación solicitada', 'approval_mismatch', 403)
        }
        const claim = db.prepare(`
          UPDATE approvals
          SET status = 'consumed', consumed_at = ?
          WHERE id = ? AND user_id = ? AND status = 'approved' AND consumed_at IS NULL
        `).run(Date.now(), approvedApprovalId, userId)
        if (claim.changes !== 1) {
          throw new WorkspaceSecurityError('La aprobación humana ya fue consumida', 'approval_already_consumed', 403)
        }
        validApproval = candidateApproval
        db.exec('COMMIT')
      } catch (err) {
        db.exec('ROLLBACK')
        throw err
      }
    }

    if (!validApproval) {
      const now = Date.now()
      const approvalId = randomUUID()
      recordToolOutcome({
        status: 'pending_approval',
        riskLevel: risk.risk_level,
        category: risk.category,
        approvalId,
        durationMs: 0,
      })

      db.prepare(`
        INSERT INTO approvals (
          id, user_id, project_id, task_id, execution_id, step_id, tool_execution_id,
          agent_id, tool_name, category, risk_level, title, summary, payload_json, status, created_at
        )
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?)
      `).run(
        approvalId,
        userId,
        project?.id ?? null,
        taskId,
        executionId,
        stepId,
        toolExecId,
        agent?.id ?? null,
        toolName,
        risk.category,
        risk.risk_level,
        risk.title || toolName,
        risk.summary || toolName,
        JSON.stringify({
          tool_name: toolName,
          args: cleanArgs,
          workspace_path: workspaceRoot,
          agent_id: agent?.id ?? null,
        }),
        now,
      )

      const approval = serializeApproval(db.prepare('SELECT * FROM approvals WHERE id = ?').get(approvalId))
      const toolExecution = serializeToolExecution(db.prepare('SELECT * FROM tool_executions WHERE id = ?').get(toolExecId))
      throw new ApprovalRequiredError({ approval, toolExecution })
    }
  }

  try {
    const rawResult = await runToolRaw({
      userId,
      project,
      taskId,
      executionId,
      agent,
      sourceAgentId,
      workspaceRoot,
      toolName,
      args: cleanArgs,
      signal,
    })
    const now = Date.now()
    const durationMs = rawResult.duration_ms ?? (now - started)
    const status = rawResult.timed_out ? 'timed_out' : (rawResult.ok === false ? 'failed' : 'completed')
    const errorMsg = status === 'completed'
      ? null
      : (rawResult.stderr?.trim()
          || rawResult.data?.failures?.[0]?.message
          || (rawResult.timed_out ? 'Tiempo de espera agotado' : `Código de salida ${rawResult.exit_code ?? 'error'}`))

    recordToolOutcome({
      status,
      riskLevel: risk.risk_level,
      category: risk.category,
      data: rawResult.data ?? null,
      stdout: rawResult.stdout ?? null,
      stderr: rawResult.stderr ?? null,
      exitCode: rawResult.exit_code ?? null,
      error: errorMsg,
      durationMs,
    })

    return {
      tool_execution_id: toolExecId,
      tool_name: toolName,
      category: risk.category,
      risk_level: risk.risk_level,
      status,
      ok: status === 'completed',
      data: rawResult.data ?? null,
      stdout: rawResult.stdout ?? '',
      stderr: rawResult.stderr ?? '',
      exit_code: rawResult.exit_code ?? null,
      error: errorMsg,
      duration_ms: durationMs,
    }
  } catch (err) {
    const status = err instanceof WorkspaceSecurityError && err.status === 403 ? 'blocked' : 'failed'
    recordToolOutcome({
      status,
      riskLevel: risk.risk_level,
      category: risk.category,
      error: err.message,
    })
    throw err
  }
}

export async function executeApprovedOperation({ userId, approvalId, agent = null, signal = null }) {
  const approval = db.prepare('SELECT * FROM approvals WHERE id = ? AND user_id = ?').get(approvalId, userId)
  if (!approval) return null
  if (approval.status !== 'approved' || approval.consumed_at !== null) {
    throw new WorkspaceSecurityError(
      `La aprobación está en estado "${approval.status}" y no puede ejecutarse nuevamente`,
      'invalid_approval_state',
      409,
    )
  }

  const payload = safeJson(approval.payload_json, {})
  const hasCollaborationTaskMapping = approval.task_id
    ? Boolean(db.prepare('SELECT 1 FROM department_collaboration_project_tasks WHERE task_id = ?').get(approval.task_id))
    : false
  // A supervised DGO execution can legitimately approve a tool for a project
  // originally created by a department director. Keep the owner-scoped lookup
  // for ordinary approvals; collaborative task scope is revalidated at the
  // executeToolWithAudit boundary before the operation can run.
  const project = approval.project_id
    ? (hasCollaborationTaskMapping
        ? db.prepare('SELECT * FROM projects WHERE id = ?').get(approval.project_id)
        : db.prepare('SELECT * FROM projects WHERE id = ? AND user_id = ?').get(approval.project_id, userId))
    : null

  return executeToolWithAudit({
    userId,
    project,
    // A project's current workspace is authoritative; never replay a stale path
    // captured when the approval was requested. Personal approvals retain their user sandbox.
    workspacePath: project ? null : payload.workspace_path,
    taskId: approval.task_id,
    executionId: approval.execution_id,
    stepId: approval.step_id,
    agent,
    sourceAgentId: approval.agent_id ?? payload.agent_id ?? null,
    toolName: approval.tool_name,
    args: payload.args ?? {},
    approvedApprovalId: approval.id,
    existingToolExecutionId: approval.tool_execution_id,
    signal,
  })
}
