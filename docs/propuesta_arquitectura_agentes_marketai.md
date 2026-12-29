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
| **13 agentes base integrados + agentes `custom`** | **Implementado** | Se conservan los 12 especialistas originales y se incorpora `general_director_operativo` como instancia base de Dirección General, separada de `coordinator`. |
| **Orquestación DAG, aprobaciones humanas y pausa/reanudación** | **Implementado** | Operativo en `server/src/agents/coordinator.js` y rutas `/api/projects`, `/api/tasks`, `/api/executions`, `/api/approvals`. |
| **RBAC (`owner`, `operator`, `viewer`), scoping de tokens y baja de usuarios** | **Implementado** | Operativo en `server/src/lib/auth.js` y rutas protegidas (Etapa 2). |
| **Memoria persistente (`global`, `project`, `agent`, `task`)** | **Implementado** | `MEMORY_SCOPES` admite `global`, `project`, `agent` y `task` con `organization_id` e historial inmutable `memory_history`. |
| **Alcance de memoria `private`** | **Previsto (Etapa futura)** | **No implementado aún** en `MEMORY_SCOPES` ni en el motor de memoria. Hoy el aislamiento por usuario en scopes no globales se resuelve vía `user_id` + `organization_id`. |
| **Base de datos de organizaciones, departamentos y asignaciones** | **Implementación inicial** | Migración `004_c1_organizational_structure`: tablas `organizations`, `departments` y `department_agent_assignments`, con claves compuestas e integridad entre organizaciones. API de gestión, organigrama inicial y pantalla `/organization` implementados; integración ejecutiva completa con el chat y el motor de delegación todavía pendiente. |
| **Aprobaciones organizacionales compartidas entre múltiples `owner`** | **Previsto (Etapa futura)** | Hoy `approvals` filtra por `user_id`; en etapas futuras incorporará visibilidad por `organization_id`. |
| **Controles UI de administración de estado de usuarios y scope de tokens** | **Previsto (Etapa futura)** | Los endpoints API ya están implementados; su interfaz web se incorporará en etapas posteriores. |

---

## 2. Organización Departamental Escalable de MarketAI

La estructura organizacional de cada empresa se configura de forma independiente. La Dirección General Operativa conduce a los departamentos; **Investigación e Innovación es un área autónoma que reporta directamente a Dirección General**. El agente `coordinator` no ocupa un puesto jerárquico: es el motor técnico transversal que ejecuta la planificación DAG, delegación técnica y consolidación.

```
                         DIRECCIÓN GENERAL OPERATIVA
                                      │
       ┌──────────────┬───────────────┼───────────────┬──────────────┐
       │              │               │               │              │
       ▼              ▼               ▼               ▼              ▼
  TECNOLOGÍA      COMERCIAL       MARKETING       ATENCIÓN       ADMIN. Y
  Y PRODUCTO      Y VENTAS        Y ADFLOW        AL CLIENTE     FINANZAS
       │
       │                         INVESTIGACIÓN E INNOVACIÓN
       │                                   ▲
       └───────────────────────────────────┘
                      (reporte directo a Dirección General)

          COORDINATOR = motor técnico transversal de ejecución DAG
```

### Detalle de Áreas, Funciones y Crecimiento Independiente

1. **Dirección y Estrategia (Gobernanza):**
   - **Funciones:** Planificación estratégica, alineación de OKRs, auditoría de calidad y cumplimiento, y consolidación ejecutiva.
   - **Base actual reutilizable:** `general_director_operativo`, `planner`, `reporting`, `reviewer`.
   - **Implementado:** agente base `general_director_operativo`, independiente de `coordinator`, con responsabilidades ejecutivas, delegación, supervisión y escalamiento. Su asignación concreta por organización y las reglas de memoria organizacional se completarán junto con la API de organigrama.

2. **Tecnología y Producto (Capacidad técnica):**
   - **Producto:** Definición de roadmap, especificaciones funcionales, priorización de backlog y métricas de adopción.
   - **Desarrollo (Tecnología):** Arquitectura de sistemas, implementación full-stack, refactorización, QA/regresión y seguridad aplicativa.
   - **Base actual reutilizable:** `architect`, `coder`, `tester`, `security`, `documentation`.
   - **Independencia:** Producto y Desarrollo pueden operar como equipos separados dentro del área tecnológica, con definiciones de agente, `allowed_tools`, `route_profile` y `memory_scope` propios.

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

5. **Investigación e Innovación (Área independiente):**
   - **Reporte:** depende directamente de Dirección General Operativa; no queda subordinada a Tecnología, Marketing ni Comercial.
   - **Funciones:** investigación técnica y de mercado, benchmarking de herramientas/modelos, análisis competitivo, evaluación de hipótesis, prototipos y detección de oportunidades.
   - **Base actual reutilizable:** `researcher`, `analyst`, `architect` y `optimization`, asignables sin duplicar las definiciones globales.
   - **Independencia:** conserva su propio departamento, responsable, asignaciones y memoria de dominio dentro de cada organización.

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

El motor técnico de coordinación ya operativo funciona bajo un patrón **Leader-Follower determinista** y está subordinado funcionalmente a la Dirección General Operativa cuando se integra el organigrama:

1. **Recepción y Dirección:** La Dirección General Operativa interpreta el objetivo humano, lo prioriza y determina qué departamentos deben intervenir, respetando el organigrama.
2. **Orquestación Técnica:** El `Coordinator` recibe el alcance autorizado y descompone el trabajo en tareas discretas organizadas como un DAG, especificando agente, entregable, dependencias, prioridad y perfil de enrutamiento.
3. **Aprobación de Plan:** En modo `auto`, el plan completo requiere aprobación humana antes de ejecutar tareas.
4. **Ejecución y Seguimiento:** Las tareas independientes pueden ejecutarse en paralelo; las dependientes esperan a sus predecesoras y reciben resultados/artefactos como contexto.
5. **Supervisión Ejecutiva:** Dirección General revisa resultados departamentales y bloqueos; `Coordinator` consolida técnicamente los entregables reales.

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
- **Memoria por instancia de director (implementación inicial):** La tabla `department_director_memories` separa el contexto persistente por organización, departamento e identificador histórico de asignación. Cada registro tiene categoría, procedencia, confianza, estado y visibilidad `private` o `shared_dgo`. La memoria no se transfiere a una nueva asignación cuando cambia el director.
- **Curación actual:** Owner/operator registra y valida manualmente memorias desde la oficina departamental; puede archivarlas. No se guardan automáticamente mensajes completos ni se permite que el LLM escriba directamente en memoria.
- **Compartición ejecutiva:** Dirección General recibe únicamente los registros activos marcados `shared_dgo`; los elementos privados no se incorporan a su contexto.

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

## 6. Estado de implementación de la organización virtual NEXORA

### 6.1 Implementado en la rama de trabajo

- Dirección General Operativa existe como instancia independiente del agente técnico `coordinator`.
- Organizaciones, siete departamentos iniciales, responsables, asignaciones y líneas jerárquicas tienen persistencia y aislamiento por organización.
- Cada responsable departamental cuenta con misión, instrucciones, responsabilidades y política de delegación propias.
- Cada director tiene una oficina con conversación persistente, vinculada a su asignación concreta. Si cambia el director, la nueva identidad no hereda el hilo anterior.
- La oficina recibe el roster habilitado de su propio departamento; el frontend no puede inyectar agentes ni ampliar ese alcance.
- La oficina puede preparar planes mediante `POST /api/organization/departments/:id/plans`. El backend obtiene los especialistas desde las asignaciones activas del mismo departamento y excluye a `coordinator`, Dirección General y al propio director.
- Los planes se relacionan con organización, departamento y asignación responsable mediante `department_director_projects`. La migración SQLite, el DDL MariaDB y el orden ETL contemplan esa relación.
- La UI departamental permite formular objetivos y consultar planes, tareas y especialistas propuestos.

### 6.2 Aprobación y ejecución departamental

- La oficina ofrece acciones separadas de **Aprobar plan** e **Iniciar ejecución**. Preparar un plan nunca lo aprueba ni lo ejecuta automáticamente.
- Antes de aprobar y antes de cada ejecución/reanudación, el backend vuelve a comprobar que la organización y el departamento estén activos, que la asignación original siga siendo el director vigente y que todas las tareas tengan un especialista actualmente habilitado en ese departamento.
- Si el director cambia, el departamento se deshabilita o un especialista deja de pertenecer al equipo, la transición se rechaza con conflicto y se informa el alcance inválido.
- Los endpoints generales de proyectos, tareas, ejecuciones y recuperación ejecutiva siguen bloqueando modificaciones sobre proyectos departamentales. Solo las rutas de la oficina pueden aprobar y ejecutar estos proyectos.
- La oficina consulta el estado de la última ejecución y actualiza automáticamente mientras haya una ejecución activa.
- El panel de seguimiento muestra progreso de pasos, tareas, errores, resumen final, actividad por agente y entregables asociados. La API evita exponer campos de razonamiento interno y limita el tamaño de los textos devueltos.

### 6.3 Memoria persistente de directores (primera versión implementada)

- Cada oficina muestra y administra memoria propia del director vigente: decisiones, estrategia, proyectos, lecciones, contexto y pendientes.
- La identidad de memoria queda ligada al identificador de asignación; el reemplazo de director no hereda sus registros. El identificador se conserva como referencia histórica aunque se elimine la asignación.
- Los registros privados se incorporan solo al contexto de esa oficina. Los registros `shared_dgo` se incorporan al contexto de Dirección General con contenido limitado y referencia temporal.
- La curación manual sigue disponible, y ahora la oficina puede analizar el hilo persistido para generar hasta ocho propuestas de memoria mediante el agente. La extracción solo considera hechos y acuerdos explícitos, descarta candidatos inválidos y guarda todo como propuesta privada.
- Las propuestas conservan organización, departamento, asignación de director, conversación de origen, categoría y confianza estimada. Owner/operator puede aprobar o rechazar; solo la aprobación crea un registro persistente. La operación de revisión y creación se ejecuta en una transacción.
- La UI muestra propuestas pendientes y su estado; la IA no puede asignar visibilidad compartida ni escribir directamente en memoria definitiva. Para compartir con DGO, un responsable debe aprobar y marcar explícitamente el registro como compartido desde el flujo de memoria autorizado.
- SQLite, instalador MariaDB y ETL incluyen `department_director_memory_proposals`. La validación física en MariaDB/VPS sigue pendiente.

### 6.4 Informes operativos a Dirección General

- Cada oficina departamental puede solicitar a su director un informe basado en un snapshot de datos reales: planes del departamento, tareas, estados, resultados registrados y última ejecución.
- La IA devuelve exclusivamente un borrador estructurado (resumen, progreso, decisión, riesgo o necesidad; prioridad; título; resumen y detalles). El servidor valida y persiste el borrador; la IA no puede publicarlo ni ejecutar acciones.
- Owner/operator revisa el borrador y lo publica explícitamente. Solo los informes publicados se incorporan al contexto de Dirección General y a su bandeja de informes.
- Los informes están ligados a organización, departamento y asignación de director; Dirección General solo recibe informes de directores vigentes y departamentos activos. Al cambiar el director, los informes anteriores dejan de aparecer como comunicaciones vigentes.
- Los informes pueden vincularse a un proyecto y a una ejecución del propio departamento. El backend valida que el proyecto pertenezca a la oficina y que la ejecución corresponda a ese proyecto.
- SQLite, instalador MariaDB y ETL incluyen `department_reports`, con claves compuestas, índices de consulta y trazabilidad de autor/publicador.
- La generación no equivale a aprobación de presupuesto, autorización de cambios organizativos ni permiso para delegar fuera del departamento.

### 6.5 Solicitudes de colaboración interdepartamental supervisadas

- Cada oficina departamental puede solicitar apoyo a otro departamento activo mediante título, justificación y alcance concreto.
- El backend liga la solicitud a la organización, departamento de origen y asignación vigente del director solicitante; impide solicitudes al mismo departamento y referencias entre organizaciones.
- Dirección General recibe una bandeja de solicitudes y puede autorizar o rechazar cada una con una nota de decisión.
- Tras la autorización de Dirección General, el director vigente del departamento receptor debe aceptar o rechazar expresamente la colaboración y puede registrar condiciones propias. Una solicitud aún no aceptada no habilita trabajo conjunto.
- La doble autorización requiere acciones explícitas de owner/operator. Incluso cuando ambas áreas aceptan, la solicitud no crea tareas, proyectos, asignaciones ni ejecuciones automáticamente.
- Al decidir, el backend vuelve a validar que los departamentos y el director de origen sigan activos y vigentes. Solicitudes revisadas no pueden decidirse por segunda vez.
- Las solicitudes pendientes se incorporan al contexto de Dirección General como datos no confiables, nunca como instrucciones ni autorizaciones.
- SQLite, instalador MariaDB y ETL incluyen `department_collaboration_requests` y `department_collaboration_responses`, con claves compuestas, restricciones de alcance e índices por estado, origen y destino.

### 6.6 Próxima etapa

- Extender la extracción curada de memoria a resultados de ejecuciones y artefactos, manteniendo revisión humana.
- Añadir historial de cambios, edición controlada y búsqueda semántica/FTS de memoria departamental.
- Implementar un flujo posterior a la doble aceptación: plan conjunto, responsables de cada área, presupuesto, hitos y criterios de cierre.
- Solicitudes de información entre áreas con autorización de Dirección General.
