# NEXORA — Fase 6: proyectos conjuntos interdepartamentales

## Objetivo
Convertir una colaboración autorizada por Dirección General y aceptada por el departamento receptor en un proyecto conjunto gobernado. La doble aceptación habilita preparar el proyecto, pero nunca autoriza por sí sola la ejecución.

## Precondiciones obligatorias
El servidor solo permite iniciar la preparación si: la solicitud pertenece a la organización autenticada; DGO la aprobó (status approved); el director receptor vigente respondió accepted; ambos departamentos siguen activos; ambas asignaciones de dirección siguen vigentes; y el usuario tiene rol owner u operator. Cualquier incumplimiento devuelve conflicto y no crea proyecto ni tareas.

## Ciclo de vida
authorized → draft → source_approved + target_approved → dgo_approved → ready → running → completed.
Estados alternativos: rejected, blocked, cancelled.

- Draft: objetivo, alcance, entregables, criterios de aceptación, hitos, riesgos, presupuesto estimado y límites de recursos.
- Aprobación de origen: el director solicitante valida alcance y compromisos de su área.
- Aprobación receptora: el director colaborador valida entregables, disponibilidad y límites.
- Aprobación DGO: revisa el plan consolidado y autoriza el inicio.
- Ready: solo se alcanza con las tres aprobaciones vigentes.
- Running: requiere acción explícita separada y revalidación de permisos/roster.

Cambiar alcance, presupuesto, responsables o entregables después de una aprobación invalida las aprobaciones afectadas y devuelve el plan a revisión.

## Responsabilidad y asignación
Cada tarea debe tener un departamento responsable y un director responsable, además del agente ejecutor.

- Tareas del área de origen: solo especialistas habilitados de ese departamento.
- Tareas del área receptora: solo especialistas habilitados del departamento receptor.
- La lista elegible se calcula en backend desde asignaciones activas. El frontend no puede enviar una lista confiable.
- Se excluyen coordinator, general_director_operativo y directores de área como ejecutores.
- Cada tarea tiene un único departamento accountable y un director accountable.
- En cada aprobación, inicio y reanudación se revalidan departamentos, directores y agentes.

## Persistencia propuesta
Mantener las solicitudes y respuestas actuales como autorización inicial. Agregar:

- department_collaboration_projects: vínculo único entre solicitud y proyecto, organización, ambos directores, estado, creador y fechas.
- department_collaboration_project_approvals: decisiones separadas de origen, receptor y DGO, actor, nota, versión del plan y fecha. Unicidad por proyecto/etapa/versión.
- department_collaboration_project_tasks: relación de cada tarea con departamento responsable y asignación vigente del director accountable.

Usar claves foráneas compuestas para impedir cruces entre organizaciones. Conservar referencias históricas de asignaciones y bloquear transiciones si dejan de estar vigentes.

## Contenido mínimo del plan
- Objetivo y justificación vinculados a la solicitud original.
- Alcance incluido y exclusiones.
- Entregables verificables y criterios de aceptación.
- Hitos con fechas objetivo o dependencias explícitas.
- Presupuesto estimado, moneda, supuestos y techo autorizado.
- Recursos/agentes permitidos por departamento.
- Riesgos, dependencias, responsables y escalamiento.
- Criterios de cierre y revisión posterior.

El presupuesto es una estimación/techo interno: no implica pagos, compras ni contratación automática.

## Seguridad y rutas
Las rutas generales de proyectos/tareas/ejecuciones no pueden modificar, aprobar, ejecutar, replanificar ni recuperar un proyecto conjunto. Solo las rutas específicas de colaboración pueden hacerlo y deben comprobar el vínculo persistido.

Aplicar aislamiento por organization_id, autorización owner/operator y validación de asignación vigente en cada transición. El frontend solo presenta el estado; nunca determina elegibilidad ni autorización.

## Secuencia de implementación y pruebas
1. Migración SQLite 014, DDL MariaDB y ETL con claves compuestas.
2. Helpers transaccionales para crear vínculo, leer alcance, registrar aprobaciones y versionar el plan.
3. Endpoint para preparar borrador tras doble aceptación.
4. Aprobaciones de origen, receptor y DGO; pruebas de orden, repetición y plan modificado.
5. Generación de tareas con mapeo de departamento accountable y validación de roster.
6. Aprobación final, inicio, pausa/reanudación y bloqueo de rutas generales.
7. UI de oficinas y DGO con estado, responsables, presupuesto, hitos, decisiones y seguimiento.
8. CI completo. Validación MariaDB real y E2E con proveedor LLM quedan pendientes hasta disponer del entorno.

## Regla no negociable
La colaboración autorizada no equivale a autorización de ejecución. Ninguna tarea conjunta se ejecuta sin plan versionado, aceptación de ambos directores, aprobación final de DGO y acción explícita de inicio por usuario autorizado.
