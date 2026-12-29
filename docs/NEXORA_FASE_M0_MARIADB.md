# NEXORA — Fase M0: Arquitectura de Persistencia y Gobernanza en MariaDB 10.11+

**Versión:** 4.0-audit-remediated  
**Fecha:** Diciembre de 2026  
**Estado de Validación:** TERMINADO CON LIMITACIONES OPERATIVAS (Implementado, probado mediante mocks y análisis estático; pendiente de validación física en VPS con daemon MariaDB 10.11+ real).

---

## 1. Clasificación y Estado Real de los Componentes

| Componente / Subsistema | Nivel de Validación | Entorno de Pruebas | Observaciones |
| :--- | :--- | :--- | :--- |
| **Esquema DDL (29 Tablas)** | Implementado y Probado Estructuralmente | Análisis DDL / Motor de pruebas | Sintaxis compatible con MariaDB 10.11+ / InnoDB / `utf8mb4_unicode_ci`. |
| **Triggers y Procedimientos (16 Triggers, 10 SPs)** | Implementado y Probado Estructuralmente | Análisis estricto SQL | Lógica transaccional, inmutabilidad y control presupuestario definidos. |
| **Adaptador Node.js (`MariaDbAdapter`)** | Implementado y Probado con Mocks | Node.js Test Runner (`node --test`) | Pruebas unitarias de query, run y transacciones anidadas con savepoints pasadas al 100%. |
| **Script ETL (`etl_sqlite_to_mariadb.mjs`)** | Implementado con Validación de Integridad | Script Node.js | Incluye migración en orden topológico, conteo de filas y comprobación de huérfanos post-migración. |
| **Seguridad H-01 (mTLS X.509 SYSTEM)** | Implementado en DDL / Documentado | Definición de usuarios SQL | Exigencia de certificado, emisor (`ISSUER`) y sujeto (`SUBJECT`) en DDL de creación de usuarios. |
| **Seguridad H-08 (Privilegios efi.)** | Implementado en DDL / Documentado | Matriz de GRANTs / REVOKE | Separación estricta de cuentas y prohibición de procedimientos SYSTEM para `nexora_app_m0`. |
| **Instancia MariaDB Real / VPS** | **Pendiente de Despliegue** | Futuro VPS / Antigravity | Requiere aprovisionamiento físico del servidor en la etapa posterior a M0. |

---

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
