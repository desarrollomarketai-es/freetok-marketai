# NEXORA — Fase M0: Arquitectura de Persistencia y Gobernanza en MariaDB 10.11+

**Versión:** 4.0-audit-remediated  
**Fecha:** Diciembre de 2026  
**Estado de Validación:** M0 (DDL, seguridad, adaptador y ETL) implementada con pruebas estructurales/mocks. **Integración del runtime Express: PENDIENTE; MariaDB no es todavía un backend operativo de NEXORA.** La validación física en un VPS también está pendiente.

---

## 1. Clasificación y Estado Real de los Componentes

| Componente / Subsistema | Nivel de Validación | Entorno de Pruebas | Observaciones |
| :--- | :--- | :--- | :--- |
| **Esquema DDL (45 Tablas)** | Implementado y Probado Estructuralmente | Análisis DDL / Motor de pruebas | Sintaxis diseñada para MariaDB 10.11+ / InnoDB / `utf8mb4_unicode_ci`; aún requiere ejecución contra un daemon real. |
| **Triggers y Procedimientos (16 Triggers, 10 SPs)** | Implementado y Probado Estructuralmente | Análisis estricto SQL | Lógica transaccional, inmutabilidad y control presupuestario definidos. |
| **Adaptador Node.js (`MariaDbAdapter`)** | Implementado y Probado con Mocks | Node.js Test Runner (`node --test`) | Adaptador asíncrono aislado; no está conectado al runtime Express actual. |
| **Script ETL (`etl_sqlite_to_mariadb.mjs`)** | Implementado con Validación de Integridad | Script Node.js | Incluye migración en orden topológico, conteo de filas y comprobación de huérfanos post-migración. |
| **Seguridad H-01 (mTLS X.509 SYSTEM)** | Implementado en DDL / Documentado | Definición de usuarios SQL | Exigencia de certificado, emisor (`ISSUER`) y sujeto (`SUBJECT`) en DDL de creación de usuarios. |
| **Seguridad H-08 (Privilegios efi.)** | Implementado en DDL / Documentado | Matriz de GRANTs / REVOKE | Separación estricta de cuentas y prohibición de procedimientos SYSTEM para `nexora_app_m0`. |
| **Instancia MariaDB Real / VPS** | **Pendiente de Despliegue** | Futuro VPS / Antigravity | Requiere aprovisionamiento físico del servidor en la etapa posterior a M0. |

---

## 1.1 Bloqueo explícito de integración del runtime

La auditoría del código ejecutable en la rama confirmó que **el servidor sigue usando SQLite**:

- `server/src/config.js` configura `NEXORA_DB_FILE`, pero no activa un backend MariaDB.
- `server/src/lib/db.js` crea directamente una conexión `DatabaseSync` de `node:sqlite` y ejecuta DDL/PRAGMA SQLite durante el arranque.
- Las rutas y servicios operativos (`auth`, `providers`, `projects`, `executive`, `organization`, `coordinator`, entre otros) siguen realizando consultas síncronas mediante `db.prepare(...)` y `db.exec(...)`.
- `MariaDbAdapter` expone métodos asíncronos (`query/get/run/exec/transaction`). No es intercambiable con el contrato síncrono que hoy consumen esas rutas.
- `server/src/persistence/migrations.js` también contiene operaciones específicas de SQLite, como `PRAGMA table_info` y comprobaciones FTS5.

Por lo tanto, el DDL de M0, el adaptador probado con mocks y el ETL **no demuestran que el servidor pueda operar sobre MariaDB**. No se debe configurar producción con MariaDB ni afirmar que la migración de runtime está terminada.

Como protección, el arranque ahora rechaza explícitamente `NEXORA_DB_DRIVER=mariadb` hasta que la portabilidad completa esté implementada y probada. El backend operativo sigue siendo SQLite mientras no se cierre esa migración.

**Criterio para declarar MariaDB operativo:** repositorios/servicios y rutas portados al contrato asíncrono; bootstrap, seeds y migraciones compatibles con MariaDB; pruebas de integración contra MariaDB real; ETL verificado con conteos, claves foráneas y datos de negocio; y CI completo.

## 2. Autenticación Criptográfica SYSTEM (H-01) y mTLS X.509

Para garantizar que los daemon de fondo (sweepers, schedulers, etl) acrediten una identidad criptográfica inquebrantable ante MariaDB, la Fase M0 implementa la creación de usuarios con exigencia de certificado X.509 mTLS:

```sql
CREATE USER IF NOT EXISTS 'nexora_sys_worker_m0'@'%' IDENTIFIED BY 'CHANGE_ME_SYS_WORKER_PASSWORD'
  REQUIRE ISSUER '/C=US/ST=State/L=City/O=MarketAI/CN=NexoraEnterpriseCA'
  SUBJECT '/C=US/ST=State/L=City/O=MarketAI/CN=nexora-sys-worker-daemon';
```

- **Validación del Servidor MariaDB:** El servidor MariaDB configurado con CA raíz (`ssl-ca`, `ssl-cert`, `ssl-key`) rechaza automáticamente cualquier intento de conexión por parte de `nexora_sys_worker_m0` que no presente un certificado de cliente válido firmado por la autoridad `NexoraEnterpriseCA` y con el `SUBJECT` exacto.
- **Aislamiento de la Aplicación:** La cuenta `nexora_app_m0` (usada por Express) solo exige `REQUIRE SSL` y tiene estrictamente prohibido ejecutar procedimientos almacenados de control SYSTEM gracias a la guarda `SUBSTRING_INDEX(USER(), '@', 1) = 'nexora_app_m0'` dentro de dichos procedimientos.

---

## 3. Matriz de Privilegios Efectivos y Definers (H-08)

| Cuenta SQL | Ámbito / Host | Privilegios sobre Tablas | Permisos de Procedimientos Almacenados |
| :--- | :--- | :--- | :--- |
| `nexora_app_m0` | `%` | SELECT, INSERT, UPDATE, DELETE (tablas de dominio y usuario) | `sp_approval_decide`, `sp_approval_consume`, `sp_budget_plan_initialize`, `sp_budget_reserve`, `sp_budget_reservation_expand`, `sp_budget_consume`, `sp_budget_release` |
| `nexora_sys_worker_m0` | `%` | SELECT (`budget_reservations`), SELECT, INSERT (`security_audit_log`, `memory_history`) | `sp_system_authenticate`, `sp_budget_sweep_expired` (la revocación dedicada de sesiones queda pendiente de implementar) |
| `nexora_etl_migrator_m0` | `LOCALHOST` | ALL PRIVILEGES (durante ETL sobre `nexora`) | Ninguno (migración de datos puros) |
| `nexora_sec_admin_m0` | `LOCALHOST` | SELECT, UPDATE (tablas de seguridad y principales) | Gestión de principales de seguridad |

---

## 4. Comprobación de Integridad en ETL

El script ETL (`/scripts/etl_sqlite_to_mariadb.mjs`) opera bajo el siguiente protocolo seguro:
1. **Orden Topológico Estricto:** Inserta primero las tablas principales independientes (`organizations`, `users`, `providers`) antes de migrar tablas hijas y dependientes (`projects`, `tasks`, `executions`, `budget_ledger`, etc.).
2. **Desactivación Temporal Segura:** `SET FOREIGN_KEY_CHECKS = 0;` durante la inserción masiva para evitar bloqueos por orden de clave extranjera.
3. **Restauración Obligatoria:** `SET FOREIGN_KEY_CHECKS = 1;` inmediato al concluir la migración de tablas.
4. **Validación Post-Migración de Conteos y Huérfanos:** Compara conteos fila por fila entre SQLite y MariaDB, y ejecuta consultas de integridad referencial para detectar registros huérfanos (ej. usuarios sin organización válida). Si detecta cualquier discrepancia, la migración aborta automáticamente con `INTEGRITY_CHECK_FAILED`.

**Alcance adicional del runtime pendiente:** el dominio de memoria no está concentrado en `MemoryRepository`. `MemoryEngine`/`MemoryRepository` siguen siendo síncronos y `server/src/memory/director.js` y `server/src/memory/collaboration-projects.js` también acceden directamente a `DatabaseSync` mediante `db.prepare()`/`db.exec()`. La migración a MariaDB debe portar estos tres subsistemas y sus rutas/servicios como una unidad; el guard de `NEXORA_DB_DRIVER` impide activarlos parcialmente.


## 1.2 Inventario ampliado: la migración es de runtime completo, no solo de memoria

La inspección de los módulos ejecutables amplió el alcance. Los accesos síncronos a SQLite no están aislados en el dominio de memoria:

- **Bootstrap y datos iniciales:** `server/src/lib/db.js` instancia `DatabaseSync`, crea/actualiza tablas con SQL SQLite y ejecuta PRAGMA; `server/src/lib/seed.js` realiza upserts, lecturas y transacciones síncronas.
- **Orquestación y ejecución:** `server/src/agents/coordinator.js` contiene operaciones `db.prepare()`/`db.exec()` a lo largo del ciclo de ejecución, planificación, aprobaciones y recuperación.
- **Ruteo de modelos y proveedores:** `server/src/router/engine.js` consulta claves, modelos y estado de proveedores directamente mediante SQLite.
- **API y operaciones de negocio:** `server/src/routes/agents.js`, `approvals.js`, `chat.js`, `executive.js`, `organization.js`, `projects.js`, `providers.js`, `tools.js` y `v1.js` contienen consultas síncronas y, en varios casos, transacciones explícitas.
- **Memoria y colaboración:** `memory/engine.js` usa el repositorio síncrono; `memory/director.js` y `memory/collaboration-projects.js` importan la base SQLite directamente. Las rutas de memoria y organización consumen esos servicios.

Este inventario es evidencia de dependencias directas, no una declaración de que cada archivo esté completamente auditado línea por línea. La búsqueda debe continuar sobre todos los módulos del servidor y los scripts de mantenimiento antes de cerrar el alcance.

### Consecuencia técnica

No alcanza con sustituir `db.js`, cambiar el driver o adaptar `MemoryRepository`. El contrato de persistencia actual está distribuido por rutas, servicios, coordinador, router, bootstrap y seeds. Además, las transacciones síncronas actuales no pueden envolverse mecánicamente en promesas: hay que preservar atomicidad y orden de ejecución al portar cada flujo.

### Orden de migración exigido

1. Completar el inventario de consumidores directos e indirectos de SQLite, sentencias específicas del dialecto, migraciones, seeds y tareas auxiliares.
2. Definir un contrato asíncrono de persistencia y una estrategia transaccional explícita para SQLite y MariaDB; no fingir compatibilidad síncrona.
3. Migrar verticalmente cada flujo completo (servicio, rutas, coordinador/router y pruebas), manteniendo SQLite operativo mientras MariaDB siga bloqueada.
4. Añadir pruebas de integración reproducibles contra MariaDB real y validar los flujos de negocio, permisos, concurrencia, rollback y recuperación.
5. Habilitar selección MariaDB solo cuando todo el runtime y CI demuestren compatibilidad; hasta entonces, el guard fail-closed permanece obligatorio.


### Evidencia concreta del inventario de consumidores

La revisión adicional de los archivos de la rama identificó estos consumidores y patrones:

| Área | Archivos confirmados | Dependencia observada |
|---|---|---|
| Identidad y sesiones | `lib/auth.js`, `routes/auth.js` | Consultas síncronas y transacciones explícitas para registro, sesiones y cambios de roles/estado. |
| Proveedores, cuotas y descubrimiento | `lib/discovery.js`, `lib/providerState.js`, `lib/quota.js`, `routes/providers.js` | `db.prepare()`, inicialización de tablas, `PRAGMA`, `BEGIN IMMEDIATE`, `INSERT OR IGNORE` y upserts. |
| Catálogo y enrutamiento | `router/engine.js`, `routes/v1.js` | Lecturas síncronas de claves/modelos y escrituras de telemetría. |
| Agentes y ejecución | `agents/coordinator.js`, `routes/agents.js`, `routes/approvals.js`, `routes/tools.js` | Transacciones y múltiples lecturas/escrituras acopladas al ciclo de ejecución. |
| Proyectos y conversaciones | `routes/projects.js`, `routes/chat.js`, `routes/executive.js` | Operaciones síncronas y transacciones que agrupan varios cambios. |
| Organización y dirección | `routes/organization.js`, `routes/executive.js`, `memory/director.js`, `memory/collaboration-projects.js` | Consultas directas, cambios coordinados y transacciones de aprobación/colaboración. |
| Memoria | `memory/engine.js`, `memory/repository.js` | Motor/repositorio síncronos; el repositorio ya rechaza el adaptador MariaDB asíncrono. |
| Bootstrap y mantenimiento | `lib/db.js`, `lib/seed.js`, `scripts/audit-providers.mjs`, `scripts/import-preview.mjs`, `scripts/live-test.mjs`, `scripts/consumo.mjs` | Inicialización, seeds y scripts que abren SQLite o consumen directamente su API síncrona. |
| Migración | `scripts/etl_sqlite_to_mariadb.mjs` | Es el puente ETL SQLite→MariaDB; no sustituye al runtime ni convierte sus consumidores. |

La lista anterior refleja los consumidores encontrados en la inspección dirigida de los módulos y scripts indicados. No se debe interpretar como prueba de que no existan otros consumidores: el cierre del inventario requiere una búsqueda exhaustiva de imports, aliases, acceso indirecto y SQL específico en todo el repositorio.

**Implicación adicional:** la migración debe contemplar también las herramientas de operación y mantenimiento. Aunque Express llegara a usar MariaDB, dejar scripts de diagnóstico o mantenimiento acoplados al archivo SQLite podría provocar lecturas obsoletas o escrituras en una base distinta de la activa. Cada script deberá clasificarse como SQLite-only (por ejemplo, origen del ETL), portable o MariaDB-native, y fallar con un mensaje explícito si se ejecuta contra un backend no compatible.
