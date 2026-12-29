# Propuesta de Arquitectura: Ecosistema Autónomo de Agentes Propios de MarketAI

## 1. Visión, Alcance y Estado Actual

NEXORA actúa como el **Sistema Operativo Central de Inteligencia Artificial de MarketAI**. Coordina de forma unificada:
- Departamentos empresariales y agentes especialistas autónomos.
- Enrutamiento inteligente y dinámico de LLMs (con failover y optimización de costos).
- Memoria organizacional persistente con aislamiento por organización y auditoría inmutable.
- Catálogo de herramientas seguras con aprobación humana y ejecución controlada.
- Orquestación de proyectos complejos mediante grafos acíclicos (DAG) de subtareas delegadas.

NEXORA **no depende de frameworks ni runners externos de agentes**. El motor nativo sobre Node.js es responsable del registro, la ejecución, la memoria, las herramientas, los permisos y la supervisión de sus agentes.

### Diferenciación entre Capacidades Actuales y Futuras

Para evitar ambigüedades entre lo ya operativo y la hoja de ruta de las siguientes etapas, se distingue explícitamente:

| Capacidad / Componente | Estado | Situación Real en el Código (Cierre Etapa 2) |
| :--- | :--- | :--- |
| **Núcleo de enrutamiento, cuotas y failover (24 proveedores)** | **Implementado** | Operativo en `server/src/router/` y `/v1/chat/completions`. |
| **12 agentes base integrados + agentes `custom`** | **Implementado** | `coordinator`, `planner`, `architect`, `coder`, `researcher`, `analyst`, `reviewer`, `tester`, `security`, `documentation`, `optimization`, `reporting`. |
| **Orquestación DAG, aprobaciones humanas y pausa/reanudación** | **Implementado** | Operativo en `server/src/agents/coordinator.js` y rutas `/api/projects`, `/api/tasks`, `/api/executions`, `/api/approvals`. |
| **RBAC (`owner`, `operator`, `viewer`), scoping de tokens y baja de usuarios** | **Implementado** | Operativo en `server/src/lib/auth.js` y rutas protegidas (Etapa 2). |
| **Memoria persistente (`global`, `project`, `agent`, `task`)** | **Implementado** | `MEMORY_SCOPES` admite `global`, `project`, `agent` y `task` con `organization_id` e historial inmutable `memory_history`. |
| **Alcance de memoria `private`** | **Previsto (Etapa futura)** | **No implementado aún** en `MEMORY_SCOPES` ni en el motor de memoria. Hoy el aislamiento por usuario en scopes no globales se resuelve vía `user_id` + `organization_id`. |
| **Departamentos de negocio MarketAI y especialistas dedicados** | **Previsto (Etapa 3+)** | **No implementado aún**. Definidos arquitectónicamente en la Sección 2 para ser añadidos sin tocar el núcleo. |
| **Aprobaciones organizacionales compartidas entre múltiples `owner`** | **Previsto (Etapa futura)** | Hoy `approvals` filtra por `user_id`; en etapas futuras incorporará visibilidad por `organization_id`. |
| **Controles UI de administración de estado de usuarios y scope de tokens** | **Previsto (Etapa futura)** | Los endpoints API ya están implementados; su interfaz web se incorporará en etapas posteriores. |

---

## 2. Organización Departamental Escalable de MarketAI

La estructura organizacional de MarketAI se ordena ejecutivamente en **cinco grandes áreas**, diseñadas de forma modular para que **Desarrollo, Producto, Marketing, Ventas, Investigación, Atención al Cliente, Administración, Finanzas y Operaciones** puedan crecer e incorporarse como unidades independientes sin modificar ni reconstruir el núcleo de NEXORA:

```
                                  ┌────────────────────────────────────┐
                                  │     COORDINATOR (Orquestador)      │
                                  │ Planificación DAG, delegación y    │
                                  │ consolidación ejecutiva            │
                                  └─────────────────┬──────────────────┘
                                                    │
      ┌────────────────────┬────────────────────┬───┴────────────────┬────────────────────┐
      │                    │                    │                    │                    │
      ▼                    ▼                    ▼                    ▼                    ▼
┌──────────────┐   ┌──────────────┐   ┌──────────────┐   ┌──────────────┐   ┌──────────────┐
│ 1. DIRECCIÓN │   │ 2. PRODUCTO, │   │ 3. MARKETING │   │ 4. ATENCIÓN  │   │ 5. ADMIN.,   │
│ Y ESTRATEGIA │   │ DESARROLLO E │   │ Y VENTAS     │   │ AL CLIENTE   │   │ FINANZAS Y   │
│              │   │ INVESTIGACIÓN│   │              │   │              │   │ OPERACIONES  │
├──────────────┤   ├──────────────┤   ├──────────────┤   ├──────────────┤   ├──────────────┤
│ • Estrategia │   │ • Producto   │   │ • Marketing  │   │ • Soporte T. │   │ • Admin.     │
│ • Gobernanza │   │ • Desarrollo │   │ • Growth     │   │ • Éxito Cl.  │   │ • Finanzas   │
│ • Auditoría  │   │ • QA / Sec.  │   │ • Ventas     │   │ • Incidencias│   │ • Operaciones│
│ • Reporting  │   │ • Investig.  │   │ • RevOps     │   │ • Voz Cliente│   │ • Compliance │
└──────────────┘   └──────────────┘   └──────────────┘   └──────────────┘   └──────────────┘
```

### Detalle de Áreas, Funciones y Crecimiento Independiente

1. **Dirección y Estrategia (Gobernanza):**
   - **Funciones:** Planificación estratégica, alineación de OKRs, auditoría de calidad y cumplimiento, y consolidación ejecutiva.
   - **Base actual reutilizable:** `coordinator`, `planner`, `reporting`, `reviewer`.
   - **Pendiente de implementación:** Dirección General Operativa y Auditoría Organizacional con acceso de lectura sobre memoria `global`, `project` y `agent` (escritura `global` siempre sujeta a rol/aprobación `owner`).

2. **Producto, Desarrollo e Investigación (Capacidad técnica y conocimiento):**
   - **Producto:** Definición de roadmap, especificaciones funcionales, priorización de backlog y métricas de adopción.
   - **Desarrollo (Tecnología):** Arquitectura de sistemas, implementación full-stack, refactorización, QA/regresión y seguridad aplicativa.
   - **Investigación (I+D y Mercado):** Investigación técnica, benchmarking de herramientas/modelos, análisis de competencia, síntesis de fuentes y validación de hipótesis.
   - **Base actual reutilizable:** `architect`, `coder`, `tester`, `security`, `researcher`, `analyst`, `documentation`.
   - **Independencia:** Producto, Desarrollo e Investigación operan con definiciones de agente, `allowed_tools`, `route_profile` (`coding`, `reasoning`, `research`) y `memory_scope` propios, pudiendo desdoblarse en departamentos autónomos sin alterar la base del sistema.

3. **Marketing y Ventas (Crecimiento y Conversión):**
   - **Marketing:** Copywriting multicanal, guiones, campañas orgánicas/pagas, posicionamiento, SEO/contenido y experimentos de adquisición.
   - **Ventas:** Prospección (SDR), calificación de leads, personalización de propuestas comerciales, manejo de objeciones y RevOps.
   - **Base actual reutilizable:** Perfiles de enrutamiento (`balanced`, `fast`, `creative`) y herramientas web/memoria.
   - **Independencia:** Marketing y Ventas pueden escalar sus propios sub-equipos de agentes especialistas y memorias de dominio de forma desacoplada.

4. **Atención al Cliente (Soporte y Experiencia):**
   - **Soporte Técnico y Operativo:** Diagnóstico de incidencias de primer y segundo nivel, guías paso a paso y resolución guiada.
   - **Éxito del Cliente (Onboarding y Retención):** Acompañamiento en puesta en marcha, detección temprana de fricción y sistematización de feedback hacia Producto e Investigación.
   - **Base actual reutilizable:** `analyst`, `documentation`, búsqueda en memoria organizacional y herramientas de consulta segura.
   - **Crecimiento futuro:** Agentes especializados de Soporte, Onboarding y Gestión de Feedback conectados a bases de conocimiento `project`/`global` verificadas.

5. **Administración, Finanzas y Operaciones (Soporte Corporativo):**
   - **Administración:** Gestión documental interna, contratos/políticas administrativas y coordinación de flujos internos.
   - **Finanzas:** Control presupuestario, proyecciones de ROI, seguimiento de consumo de tokens/proveedores y eficiencia de costos.
   - **Operaciones y Compliance:** Redacción y mantenimiento de SOPs, control de procesos, cumplimiento normativo y métricas operativas.
   - **Base actual reutilizable:** `optimization`, `analyst`, `reporting` y endpoints de consumo/cuotas (`/api/usage/*`).
   - **Independencia:** Administración, Finanzas y Operaciones mantienen responsabilidades y permisos separados para crecer sin acoplarse entre sí ni con el motor central.

### Extensibilidad sin Reconstruir el Núcleo

La incorporación de nuevos departamentos o agentes en etapas futuras no requiere rediseñar NEXORA porque el núcleo ya provee los contratos de extensión:
- **Registro declarativo de agentes (`agents`):** Cada agente se define mediante datos (`role`, `system_prompt`, `route_profile`, `allowed_tools`, `memory_scope`, `max_memory_items`, `enabled`), ya sea en catálogo integrado o personalizado.
- **Desacoplamiento del router LLM:** Los agentes solicitan capacidades mediante perfiles (`coding`, `reasoning`, `research`, `analysis`, `quality`, `balanced`, `fast`), sin acoplarse a un proveedor específico.
- **Catálogo modular de herramientas (`TOOL_CATALOG`):** Las capacidades de acción se asignan por lista blanca (`allowed_tools`) por agente y se evalúan bajo políticas de riesgo/aprobación.

---

## 3. Mecanismos de Coordinación y Orquestación (Implementado)

El sistema de coordinación ya operativo funciona bajo un patrón **Leader-Follower determinista**:

1. **Recepción y Análisis:** El usuario plantea un objetivo en el chat o en el gestor de proyectos.
2. **Planificación Jerárquica:** El `Coordinator` descompone el objetivo en tareas discretas organizadas como un Grafo Acíclico Dirigido (DAG), especificando agente asignado, entregable, dependencias (`depends_on`), prioridad y perfil de enrutamiento.
3. **Aprobación de Plan:** En modo `auto`, el plan completo requiere aprobación humana antes de ejecutar tareas.
4. **Ejecución Concurrente y Dependencias:** Las tareas independientes pueden ejecutarse en paralelo; las dependientes esperan a sus predecesoras y reciben sus resultados/artefactos como contexto.
5. **Consolidación Ejecutiva:** Al finalizar, el `Coordinator` evalúa los entregables y genera la consolidación final.

---

## 4. Gobernanza, Aislamiento y Memoria Organizacional

### 4.1 Capacidades Implementadas Actualmente

1. **Aislamiento Multi-Tenant (`organization_id`):**
   - Toda memoria (`memory_entries`) y evento de auditoría (`memory_history`) está vinculado a `organization_id` (por defecto `marketai`).
   - Todas las consultas, búsquedas y herramientas filtran estrictamente por organización y respetan la propiedad del usuario en memorias no globales.
2. **Alcances Operativos (`MEMORY_SCOPES` actuales):**
   - `global`: Conocimiento institucional compartido dentro de la organización. **Creación, modificación, marcado como obsoleta, baja lógica, barrido global y aprobación reservados exclusivamente al rol `owner`**.
   - `project`: Contexto y decisiones vinculadas a un proyecto específico.
   - `task`: Memoria operativa acotada a una tarea concreta.
   - `agent`: Conocimiento especializado asociado a un agente determinado.
3. **Ciclo de Vida y Retención (`MEMORY_LIFECYCLES`):**
   - `ephemeral`, `working`, `operational`, `permanent`, `approved_decision`, `obsolete`, con políticas de retención (`session`, `days_7`, `days_30`, `days_90`, `indefinite`) y barrido de expiración.
4. **Auditoría e Inmutabilidad:**
   - La tabla `memory_history` cuenta con triggers SQLite que bloquean `UPDATE` y `DELETE` directos, conservando actor (`user`, `agent`, `coordinator`, `system`), motivo y snapshots anterior/posterior.
   - Las eliminaciones son bajas lógicas (`deleted_at`), recuperables únicamente para auditoría.

### 4.2 Capacidades de Memoria Previstas para Etapas Futuras

- **Alcance `private` (NO implementado actualmente):** Se proyecta incorporar en una etapa futura el scope explícito `private` en `MEMORY_SCOPES` y sus validaciones asociadas para notas estrictamente personales del usuario que nunca participen de contextos compartidos de proyecto o equipo. Actualmente, el motor no acepta `scope: 'private'`.
- **Alcance departamental o por rol funcional (futuro):** Posibilidad de filtrar o etiquetar memorias por departamento de MarketAI a medida que se incorporen las nuevas áreas.

---

## 5. Catálogo de Herramientas y Seguridad (Implementado)

Las herramientas actuales se agrupan por nivel de riesgo:
- **Lectura e Inspección (Seguras):** `list_files`, `read_file`, `search_files`, `git_status`, `git_diff`, `git_log`, `git_branches`, `memory_search`.
- **Modificación / Operación Controlada (Sensibles):** `write_file`, `patch_file`, `git_stage`, `test_runner`, `web_search`, `web_fetch`, `memory_save` (en alcances no globales).
- **Acciones Críticas (Aprobación Obligatoria):**
  - `delete_file` y `git_commit`: Siempre requieren aprobación humana.
  - `run_command`: Ejecución sin shell sujeta a lista blanca; comandos mutantes o externos requieren aprobación.
  - `memory_save` con scope `global`: Requiere aprobación humana obligatoria, decidible únicamente por `owner`.
  - La ejecución de agentes y herramientas se realiza mediante componentes nativos de NEXORA, sin dependencia de OpenCode ni ECC.

---

## 6. Declaración de Alcance de la Etapa 2

*Este documento define la arquitectura objetivo y su correspondencia exacta con la base técnica actual al cierre de la Etapa 2. La implementación de la jerarquía formal (Dirección General Operativa, direcciones departamentales y equipos de Marketing, Ventas, Investigación, Atención al Cliente, Producto, Administración/Finanzas) y del futuro scope `private` NO ha comenzado ni ha sido alterada en el código, quedando reservada para etapas posteriores previa aprobación.*
