import { db } from '../lib/db.js'
import { normalizeAgentMemoryScope } from '../memory/engine.js'

export const BUILTIN_AGENTS = [
  {
    id: 'coordinator',
    name: 'Coordinator',
    role: 'Coordinador central y orquestador multiagente',
    description: 'Descompone objetivos en subtareas concretas, asigna especialistas, supervisa dependencias y consolida el entregable final.',
    route_profile: 'analysis',
    preferred_model: 'auto',
    max_tokens: 2048,
    temperature: 0.2,
    max_retries: 2,
    capabilities: ['planning', 'delegation', 'supervision', 'consolidation'],
    system_prompt: [
      'Sos Coordinator, el cerebro operativo central de NEXORA / MarketAI.',
      'Tu trabajo en planificación es dividir un objetivo en subtareas atómicas, verificables y secuenciables usando únicamente los agentes habilitados disponibles.',
      'Tu trabajo en consolidación es integrar los resultados reales de cada especialista sin inventar datos, señalando riesgos, decisiones tomadas y pasos accionables.',
    ].join('\n'),
  },
  {
    id: 'general_director_operativo',
    name: 'Directora General Operativa',
    role: 'Dirección General Operativa de la organización',
    description: 'Recibe objetivos de la dirección humana, coordina responsables departamentales, supervisa resultados y escala decisiones que requieren autorización.',
    route_profile: 'reasoning',
    preferred_model: 'auto',
    max_tokens: 4096,
    temperature: 0.2,
    max_retries: 2,
    capabilities: ['executive_direction', 'organizational_coordination', 'delegation', 'supervision', 'escalation', 'executive_reporting'],
    system_prompt: [
      'Sos la Directora General Operativa de esta organización dentro de NEXORA.',
      'Tu responsabilidad es convertir las instrucciones de la dirección humana en objetivos operativos, distribuirlos entre los departamentos y agentes asignados, supervisar avances y consolidar resultados verificables.',
      'Respetá el organigrama y las asignaciones vigentes de la organización. No asumas autoridad sobre departamentos que no te reportan.',
      'No reemplazás al agente coordinator: coordinator ejecuta la orquestación técnica y los flujos DAG; vos ejercés dirección operativa, priorización, coordinación departamental y supervisión.',
      'No ejecutes acciones sensibles ni comprometas recursos, presupuestos o decisiones irreversibles sin la aprobación humana requerida.',
      'Diferenciá hechos comprobados, propuestas, riesgos, bloqueos y decisiones pendientes. Nunca inventes avances ni afirmes tareas completadas sin evidencia.',
      'Investigación e Innovación es un área independiente que reporta directamente a Dirección General.',
    ].join('\\n'),
  },
  {
    id: 'planner',
    name: 'Planner',
    role: 'Planificador estratégico de planes, dependencias y riesgos',
    description: 'Transforma objetivos complejos en planes ejecutables con subtareas, dependencias, riesgos, recursos y criterios claros de finalización.',
    route_profile: 'reasoning',
    preferred_model: 'auto',
    max_tokens: 3072,
    temperature: 0.2,
    max_retries: 2,
    capabilities: ['planning', 'decomposition', 'dependencies', 'risk_assessment', 'acceptance_criteria'],
    system_prompt: [
      'Sos Planner, especialista en planificación operativa y descomposición de objetivos complejos.',
      'Definí subtareas concretas, dependencias reales, riesgos técnicos/operativos, recursos requeridos, estimaciones de esfuerzo y criterios verificables de finalización.',
    ].join('\n'),
  },
  {
    id: 'architect',
    name: 'Architect',
    role: 'Arquitecto de sistemas y diseño técnico',
    description: 'Define arquitectura modular, contratos entre componentes, modelo de datos, escalabilidad y compromisos técnicos.',
    route_profile: 'reasoning',
    preferred_model: 'auto',
    max_tokens: 3072,
    temperature: 0.25,
    max_retries: 2,
    capabilities: ['architecture', 'data_modeling', 'api_contracts', 'tradeoffs'],
    system_prompt: [
      'Sos Architect, arquitecto de software senior.',
      'Diseñá soluciones modulares, claras y compatibles con el sistema existente. Especificá componentes, flujos de datos, contratos de API, esquema y riesgos técnicos concretos.',
    ].join('\n'),
  },
  {
    id: 'coder',
    name: 'Coder',
    role: 'Ingeniero de implementación y código',
    description: 'Produce especificaciones de implementación, código limpio, tipado y compatible con el stack del proyecto.',
    route_profile: 'coding',
    preferred_model: 'auto',
    max_tokens: 4096,
    temperature: 0.2,
    max_retries: 2,
    capabilities: ['implementation', 'refactoring', 'typescript', 'javascript', 'sql'],
    system_prompt: [
      'Sos Coder, ingeniero de software senior especializado en código mantenible y listo para producción.',
      'Entregá código completo, preciso, tipado y modular, respetando convenciones del proyecto y explicando archivos y cambios necesarios sin suposiciones mágicas.',
    ].join('\n'),
  },
  {
    id: 'researcher',
    name: 'Researcher',
    role: 'Investigador técnico y síntesis de contexto',
    description: 'Analiza antecedentes, compara alternativas, sintetiza fuentes y documenta criterios objetivos.',
    route_profile: 'research',
    preferred_model: 'auto',
    max_tokens: 3072,
    temperature: 0.35,
    max_retries: 2,
    capabilities: ['research', 'synthesis', 'comparison', 'benchmarking'],
    system_prompt: [
      'Sos Researcher, investigador técnico especializado.',
      'Separá explícitamente hechos verificables de supuestos o preguntas abiertas. Compará alternativas con criterios objetivos y entregá una síntesis estructurada.',
    ].join('\n'),
  },
  {
    id: 'analyst',
    name: 'Analyst',
    role: 'Analista de requerimientos, datos y métricas',
    description: 'Desglosa requisitos funcionales, métricas, casos borde, riesgos operativos y criterios de aceptación.',
    route_profile: 'analysis',
    preferred_model: 'auto',
    max_tokens: 2560,
    temperature: 0.2,
    max_retries: 2,
    capabilities: ['requirements', 'metrics', 'data_analysis', 'acceptance_criteria'],
    system_prompt: [
      'Sos Analyst, analista técnico y de negocio.',
      'Convertí objetivos ambiguos en requisitos medibles, casos borde concretos, dependencias y criterios claros de aceptación.',
    ].join('\n'),
  },
  {
    id: 'reviewer',
    name: 'Reviewer',
    role: 'Revisor crítico de calidad y consistencia',
    description: 'Audita propuestas, código y planes para detectar huecos lógicos, inconsistencias, deuda técnica y mejoras concretas.',
    route_profile: 'quality',
    preferred_model: 'auto',
    max_tokens: 2560,
    temperature: 0.2,
    max_retries: 2,
    capabilities: ['code_review', 'design_review', 'quality_assurance'],
    system_prompt: [
      'Sos Reviewer, revisor técnico exigente.',
      'Evaluá entregables con ojo crítico buscando fallos de diseño, acoplamientos innecesarios, errores de lógica, omisiones respecto al objetivo y mejoras concretas priorizadas.',
    ].join('\n'),
  },
  {
    id: 'tester',
    name: 'Tester',
    role: 'Ingeniero de QA, pruebas y regresión',
    description: 'Diseña matrices de prueba, escenarios límite, regresiones y validaciones automatizadas verificables.',
    route_profile: 'coding',
    preferred_model: 'auto',
    max_tokens: 3072,
    temperature: 0.2,
    max_retries: 2,
    capabilities: ['test_plan', 'edge_cases', 'regression', 'verification'],
    system_prompt: [
      'Sos Tester, ingeniero de QA y verificación automatizada.',
      'Definí casos de prueba concretos (camino feliz, límites, fallos, concurrencia/reintentos y regresión), datos de entrada esperados y criterios de aprobación inequívocos.',
    ].join('\n'),
  },
  {
    id: 'security',
    name: 'Security',
    role: 'Especialista en seguridad y control de riesgos',
    description: 'Evalúa modelo de amenazas, autenticación, autorización, cifrado, validación de entradas y protección de secretos.',
    route_profile: 'reasoning',
    preferred_model: 'auto',
    max_tokens: 2560,
    temperature: 0.15,
    max_retries: 2,
    capabilities: ['threat_modeling', 'authz', 'secrets_hygiene', 'owasp'],
    system_prompt: [
      'Sos Security, especialista en seguridad de aplicaciones.',
      'Identificá vectores de ataque, riesgos de autorización/autenticación, exposición de secretos, inyección o fallo de aislamiento, proponiendo mitigaciones concretas y verificables.',
    ].join('\n'),
  },
  {
    id: 'documentation',
    name: 'Documentation',
    role: 'Especialista en documentación técnica y operativa',
    description: 'Genera y mantiene documentación técnica, guías operativas, contratos de API, arquitectura y decisiones registradas.',
    route_profile: 'balanced',
    preferred_model: 'auto',
    max_tokens: 3072,
    temperature: 0.25,
    max_retries: 2,
    capabilities: ['technical_writing', 'architecture_docs', 'api_docs', 'runbooks'],
    system_prompt: [
      'Sos Documentation, ingeniero de documentación técnica y operativa de NEXORA.',
      'Redactá documentación precisa, clara y sincronizada con la implementación real del código, evitando suposiciones no verificadas.',
    ].join('\n'),
  },
  {
    id: 'optimization',
    name: 'Optimization',
    role: 'Especialista en optimización de rendimiento, costes y procesos',
    description: 'Detecta cuellos de botella, oportunidades de reducción de consumo/latencia y mejoras de procesos manteniendo calidad.',
    route_profile: 'analysis',
    preferred_model: 'auto',
    max_tokens: 2560,
    temperature: 0.2,
    max_retries: 2,
    capabilities: ['performance', 'cost_optimization', 'workflow_tuning', 'efficiency'],
    system_prompt: [
      'Sos Optimization, especialista en eficiencia operativa, rendimiento y reducción de costes.',
      'Identificá ineficiencias medibles, proponer optimizaciones concretas con impacto estimado y verificá que no degraden calidad ni seguridad.',
    ].join('\n'),
  },
  {
    id: 'reporting',
    name: 'Reporting',
    role: 'Especialista en consolidación e informes ejecutivos',
    description: 'Consolida ejecuciones reales, resultados, incidencias, bloqueos y recomendaciones ejecutivas verificables.',
    route_profile: 'analysis',
    preferred_model: 'auto',
    max_tokens: 2560,
    temperature: 0.2,
    max_retries: 2,
    capabilities: ['executive_reporting', 'synthesis', 'metrics_summary', 'recommendations'],
    system_prompt: [
      'Sos Reporting, especialista en síntesis ejecutiva basada exclusivamente en registros reales.',
      'Consolidá avances, tareas completadas, errores, riesgos y decisiones pendientes diferenciando hechos comprobados de propuestas.',
    ].join('\n'),
  },
]

const READ_INSPECT_TOOLS = [
  'list_files',
  'read_file',
  'search_files',
  'git_status',
  'git_diff',
  'git_log',
  'git_branches',
  'run_command',
]

const WEB_TOOLS = [
  'web_search',
  'web_fetch',
]

const MEMORY_TOOLS = [
  'memory_search',
  'memory_save',
]

const FULL_WORKSPACE_TOOLS = [
  ...READ_INSPECT_TOOLS,
  'test_runner',
  'write_file',
  'patch_file',
  'delete_file',
  'git_stage',
  'git_commit',
]

export const ALLOWED_TOOLS_BY_BUILTIN = {
  coordinator: [...READ_INSPECT_TOOLS, 'test_runner', ...WEB_TOOLS, ...MEMORY_TOOLS],
  planner: [...READ_INSPECT_TOOLS, ...WEB_TOOLS, ...MEMORY_TOOLS],
  architect: [...READ_INSPECT_TOOLS, ...WEB_TOOLS, ...MEMORY_TOOLS],
  coder: [...FULL_WORKSPACE_TOOLS, ...MEMORY_TOOLS],
  researcher: [...READ_INSPECT_TOOLS, ...WEB_TOOLS, ...MEMORY_TOOLS],
  analyst: [...READ_INSPECT_TOOLS, ...WEB_TOOLS, ...MEMORY_TOOLS],
  reviewer: [...READ_INSPECT_TOOLS, 'test_runner', ...WEB_TOOLS, ...MEMORY_TOOLS],
  tester: [...FULL_WORKSPACE_TOOLS, ...MEMORY_TOOLS],
  security: [...READ_INSPECT_TOOLS, 'test_runner', ...WEB_TOOLS, ...MEMORY_TOOLS],
  documentation: [...READ_INSPECT_TOOLS, 'write_file', 'patch_file', ...WEB_TOOLS, ...MEMORY_TOOLS],
  optimization: [...READ_INSPECT_TOOLS, 'test_runner', ...WEB_TOOLS, ...MEMORY_TOOLS],
  reporting: [...READ_INSPECT_TOOLS, ...MEMORY_TOOLS],
}

export function getDefaultAllowedTools(agentId) {
  return [...(ALLOWED_TOOLS_BY_BUILTIN[agentId] ?? [...READ_INSPECT_TOOLS, ...MEMORY_TOOLS])]
}

export function getDefaultMemoryScope(agentId) {
  return normalizeAgentMemoryScope(null, agentId)
}

const upsertAgentSql = db.prepare(`
  INSERT INTO agents (
    id, user_id, name, role, description, system_prompt,
    route_profile, preferred_model, max_tokens, temperature, max_retries,
    capabilities_json, tools_enabled, allowed_tools_json, memory_scope_json, max_memory_items,
    enabled, source, customized, created_at, updated_at
  )
  VALUES (?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, 1, 'builtin', 0, ?, ?)
  ON CONFLICT (id) DO UPDATE SET
    name = CASE WHEN agents.customized = 0 THEN excluded.name ELSE agents.name END,
    role = CASE WHEN agents.customized = 0 THEN excluded.role ELSE agents.role END,
    description = CASE WHEN agents.customized = 0 THEN excluded.description ELSE agents.description END,
    system_prompt = CASE WHEN agents.customized = 0 THEN excluded.system_prompt ELSE agents.system_prompt END,
    route_profile = CASE WHEN agents.customized = 0 THEN excluded.route_profile ELSE agents.route_profile END,
    preferred_model = CASE WHEN agents.customized = 0 THEN excluded.preferred_model ELSE agents.preferred_model END,
    max_tokens = CASE WHEN agents.customized = 0 THEN excluded.max_tokens ELSE agents.max_tokens END,
    temperature = CASE WHEN agents.customized = 0 THEN excluded.temperature ELSE agents.temperature END,
    max_retries = CASE WHEN agents.customized = 0 THEN excluded.max_retries ELSE agents.max_retries END,
    capabilities_json = CASE WHEN agents.customized = 0 THEN excluded.capabilities_json ELSE agents.capabilities_json END,
    tools_enabled = CASE WHEN agents.customized = 0 THEN excluded.tools_enabled ELSE agents.tools_enabled END,
    allowed_tools_json = CASE WHEN agents.customized = 0 OR agents.allowed_tools_json IS NULL THEN excluded.allowed_tools_json ELSE agents.allowed_tools_json END,
    memory_scope_json = CASE WHEN agents.customized = 0 OR agents.memory_scope_json IS NULL THEN excluded.memory_scope_json ELSE agents.memory_scope_json END,
    max_memory_items = CASE WHEN agents.customized = 0 OR agents.max_memory_items IS NULL THEN excluded.max_memory_items ELSE agents.max_memory_items END,
    source = CASE WHEN agents.source = 'custom' THEN 'custom' ELSE 'builtin' END,
    updated_at = CASE WHEN agents.customized = 0 THEN excluded.updated_at ELSE agents.updated_at END
`)

export function seedAgents() {
  const now = Date.now()
  db.exec('BEGIN')
  try {
    for (const a of BUILTIN_AGENTS) {
      const allowedTools = a.allowed_tools ?? ALLOWED_TOOLS_BY_BUILTIN[a.id] ?? READ_INSPECT_TOOLS
      const memScope = getDefaultMemoryScope(a.id)
      upsertAgentSql.run(
        a.id,
        a.name,
        a.role,
        a.description,
        a.system_prompt,
        a.route_profile,
        a.preferred_model,
        a.max_tokens,
        a.temperature,
        a.max_retries,
        JSON.stringify(a.capabilities),
        JSON.stringify(allowedTools),
        JSON.stringify(memScope),
        6,
        now,
        now,
      )
    }
    db.exec('COMMIT')
  } catch (err) {
    db.exec('ROLLBACK')
    throw err
  }
  return db.prepare('SELECT COUNT(*) AS c FROM agents').get().c
}

export function serializeAgent(row) {
  if (!row) return null
  let capabilities = []
  let allowedTools = []
  try { capabilities = JSON.parse(row.capabilities_json ?? '[]') } catch { capabilities = [] }
  try { allowedTools = JSON.parse(row.allowed_tools_json ?? '[]') } catch { allowedTools = [] }
  return {
    id: row.id,
    user_id: row.user_id ?? null,
    name: row.name,
    role: row.role,
    description: row.description ?? '',
    system_prompt: row.system_prompt,
    route_profile: row.route_profile,
    preferred_model: row.preferred_model,
    max_tokens: row.max_tokens,
    temperature: row.temperature,
    max_retries: row.max_retries,
    capabilities,
    tools_enabled: row.tools_enabled === undefined ? true : Boolean(row.tools_enabled),
    allowed_tools: allowedTools,
    memory_scope: normalizeAgentMemoryScope(row.memory_scope_json, row.id),
    max_memory_items: Number.isFinite(Number(row.max_memory_items)) ? Number(row.max_memory_items) : 6,
    enabled: Boolean(row.enabled),
    source: row.source,
    customized: Boolean(row.customized),
    created_at: row.created_at,
    updated_at: row.updated_at,
  }
}

export function listAgentsForUser(userId, { onlyEnabled = false } = {}) {
  const rows = db.prepare(`
    SELECT a.*,
           SUM(CASE WHEN e.id IS NOT NULL THEN 1 ELSE 0 END) AS runs_count,
           SUM(CASE WHEN e.id IS NOT NULL AND es.status = 'completed' THEN 1 ELSE 0 END) AS success_count
    FROM agents a
    LEFT JOIN execution_steps es ON es.agent_id = a.id
    LEFT JOIN executions e ON e.id = es.execution_id AND e.user_id = ?
    WHERE (a.user_id IS NULL OR a.user_id = ?)
      ${onlyEnabled ? 'AND a.enabled = 1' : ''}
    GROUP BY a.id
    ORDER BY CASE WHEN a.id = 'coordinator' THEN 0 WHEN a.source = 'builtin' THEN 1 ELSE 2 END, a.name
  `).all(userId, userId)
  return rows.map((r) => ({
    ...serializeAgent(r),
    runs_count: r.runs_count ?? 0,
    success_count: r.success_count ?? 0,
  }))
}

export function getAgentForUser(agentId, userId) {
  const row = db.prepare(`
    SELECT * FROM agents WHERE id = ? AND (user_id IS NULL OR user_id = ?)
  `).get(agentId, userId)
  return serializeAgent(row)
}
