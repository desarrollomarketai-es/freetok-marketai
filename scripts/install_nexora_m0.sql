-- ============================================================================
-- NEXORA — The Intelligence Behind MarketAI
-- Instalador y Schema Maestro MariaDB (Fase M0)
-- Versión: 4.0-audit-remediated
-- Motor: MariaDB 10.11 LTS o superior | InnoDB | utf8mb4_unicode_ci
-- ============================================================================

CREATE DATABASE IF NOT EXISTS nexora
  CHARACTER SET utf8mb4
  COLLATE utf8mb4_unicode_ci;

USE nexora;

-- ----------------------------------------------------------------------------
-- 1. ORGANIZACIONES, USUARIOS, SESIONES, TOKENS Y PRINCIPALS SYSTEM
-- ----------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS organizations (
  id          VARCHAR(64) NOT NULL,
  name        VARCHAR(120) NOT NULL,
  status      ENUM('active','disabled') NOT NULL DEFAULT 'active',
  created_at  BIGINT UNSIGNED NOT NULL,
  updated_at  BIGINT UNSIGNED NOT NULL,
  PRIMARY KEY (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS users (
  id                   BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  organization_id      VARCHAR(64) NOT NULL DEFAULT 'marketai',
  email                VARCHAR(255) NOT NULL,
  password_hash        VARCHAR(255) NOT NULL,
  role                 ENUM('owner','operator','viewer') NOT NULL DEFAULT 'operator',
  status               ENUM('active','disabled') NOT NULL DEFAULT 'active',
  disabled_at          BIGINT UNSIGNED NULL,
  disabled_by_user_id  BIGINT UNSIGNED NULL,
  created_at           BIGINT UNSIGNED NOT NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uq_users_email (email),
  KEY idx_users_org_role_status (organization_id, role, status),
  CONSTRAINT fk_users_org FOREIGN KEY (organization_id) REFERENCES organizations(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT fk_users_disabled_by FOREIGN KEY (disabled_by_user_id) REFERENCES users(id) ON DELETE RESTRICT ON UPDATE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS sessions (
  id          VARCHAR(128) NOT NULL,
  user_id     BIGINT UNSIGNED NOT NULL,
  expires_at  BIGINT UNSIGNED NOT NULL,
  PRIMARY KEY (id),
  KEY idx_sessions_user_exp (user_id, expires_at),
  CONSTRAINT fk_sessions_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE ON UPDATE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS api_tokens (
  id            BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  user_id       BIGINT UNSIGNED NOT NULL,
  token_hash    CHAR(64) NOT NULL,
  prefix        VARCHAR(24) NOT NULL,
  name          VARCHAR(120) NULL,
  scopes_json   JSON NULL,
  created_at    BIGINT UNSIGNED NOT NULL,
  last_used_at  BIGINT UNSIGNED NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uq_api_tokens_hash (token_hash),
  KEY idx_api_tokens_user (user_id),
  CONSTRAINT fk_api_tokens_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE ON UPDATE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS service_principals (
  id                      VARCHAR(64) NOT NULL,
  organization_id         VARCHAR(64) NOT NULL,
  is_platform_global      TINYINT(1) NOT NULL DEFAULT 0,
  principal_type          ENUM('scheduler','sweeper','coordinator','etl','audit') NOT NULL,
  db_username             VARCHAR(64) NOT NULL,
  auth_method             ENUM('mtls_x509','mariadb_auth_ed25519') NOT NULL,
  x509_subject            VARCHAR(255) NULL,
  x509_issuer             VARCHAR(255) NULL,
  ed25519_public_key_b64  VARCHAR(128) NULL,
  credential_spki_sha256  CHAR(64) NOT NULL,
  allowed_scopes_json     JSON NOT NULL,
  key_version             INT UNSIGNED NOT NULL DEFAULT 1,
  status                  ENUM('active','rotated','revoked') NOT NULL DEFAULT 'active',
  expires_at              BIGINT UNSIGNED NULL,
  created_at              BIGINT UNSIGNED NOT NULL,
  revoked_at              BIGINT UNSIGNED NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uq_sp_db_user (db_username),
  KEY idx_sp_status_org (status, organization_id),
  CONSTRAINT chk_sp_not_app_user CHECK (db_username <> 'nexora_app'),
  CONSTRAINT chk_sp_global_scope CHECK (
    (is_platform_global = 1 AND organization_id = '*')
    OR (is_platform_global = 0 AND organization_id <> '*')
  ),
  CONSTRAINT chk_sp_auth_material CHECK (
    (auth_method = 'mtls_x509' AND x509_subject IS NOT NULL AND x509_issuer IS NOT NULL)
    OR (auth_method = 'mariadb_auth_ed25519' AND ed25519_public_key_b64 IS NOT NULL)
  )
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS system_auth_nonces (
  principal_id  VARCHAR(64) NOT NULL,
  nonce         CHAR(64) NOT NULL,
  issued_at     BIGINT UNSIGNED NOT NULL,
  expires_at    BIGINT UNSIGNED NOT NULL,
  PRIMARY KEY (principal_id, nonce),
  KEY idx_nonces_exp (expires_at),
  CONSTRAINT fk_nonce_principal FOREIGN KEY (principal_id) REFERENCES service_principals(id) ON DELETE RESTRICT ON UPDATE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS system_verified_sessions (
  session_id     CHAR(36) NOT NULL,
  connection_id  BIGINT UNSIGNED NOT NULL,
  principal_id   VARCHAR(64) NOT NULL,
  granted_scope  VARCHAR(64) NOT NULL,
  db_user        VARCHAR(128) NOT NULL,
  status         ENUM('active','revoked') NOT NULL DEFAULT 'active',
  verified_at    BIGINT UNSIGNED NOT NULL,
  expires_at     BIGINT UNSIGNED NOT NULL,
  revoked_at     BIGINT UNSIGNED NULL,
  revoked_reason VARCHAR(255) NULL,
  PRIMARY KEY (connection_id, principal_id, granted_scope),
  UNIQUE KEY uq_sys_sess_id (session_id),
  KEY idx_sys_sess_exp (status, expires_at),
  CONSTRAINT fk_syssess_principal FOREIGN KEY (principal_id) REFERENCES service_principals(id) ON DELETE RESTRICT ON UPDATE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS security_audit_log (
  id                   CHAR(36) NOT NULL,
  organization_id      VARCHAR(64) NOT NULL,
  actor_type           ENUM('user','system') NOT NULL,
  actor_id             VARCHAR(128) NOT NULL,
  system_principal_id  VARCHAR(64) NULL,
  event_type           VARCHAR(80) NOT NULL,
  target_table         VARCHAR(64) NULL,
  target_id            VARCHAR(64) NULL,
  details_json         JSON NULL,
  created_at           BIGINT UNSIGNED NOT NULL,
  PRIMARY KEY (id),
  KEY idx_sec_audit_org_time (organization_id, created_at),
  KEY idx_sec_audit_event (event_type, created_at),
  CONSTRAINT fk_sec_audit_org FOREIGN KEY (organization_id) REFERENCES organizations(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT fk_sec_audit_sys_principal FOREIGN KEY (system_principal_id) REFERENCES service_principals(id) ON DELETE RESTRICT ON UPDATE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ----------------------------------------------------------------------------
-- 2. PROVEEDORES, MODELOS, CLAVES, LOGS Y CONVERSACIONES
-- ----------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS providers (
  id                VARCHAR(64) NOT NULL,
  name              VARCHAR(120) NOT NULL,
  base_url          VARCHAR(512) NOT NULL,
  signup_url        VARCHAR(512) NULL,
  docs_url          VARCHAR(512) NULL,
  style             VARCHAR(32) NOT NULL DEFAULT 'openai',
  needs_key         TINYINT(1) NOT NULL DEFAULT 1,
  auth_header       VARCHAR(32) NOT NULL DEFAULT 'bearer',
  notes             TEXT NULL,
  enabled           TINYINT(1) NOT NULL DEFAULT 1,
  keyless_chat      TINYINT(1) NOT NULL DEFAULT 0,
  source            VARCHAR(32) NOT NULL DEFAULT 'builtin',
  cost_tier         VARCHAR(32) NOT NULL DEFAULT 'unknown',
  rpm               INT UNSIGNED NULL,
  requests_per_day  INT UNSIGNED NULL,
  tokens_per_day    BIGINT UNSIGNED NULL,
  PRIMARY KEY (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Estado de disponibilidad y cuotas separado por credencial.
-- 'shared' conserva el tier anónimo; 'user:<id>' aísla claves personales.
CREATE TABLE IF NOT EXISTS provider_state (
  scope_id      VARCHAR(96) NOT NULL,
  provider_id   VARCHAR(64) NOT NULL,
  status        VARCHAR(16) NOT NULL DEFAULT 'active',
  parked_until  BIGINT UNSIGNED NULL,
  reason        VARCHAR(255) NULL,
  strikes       INT UNSIGNED NOT NULL DEFAULT 0,
  parked_at     BIGINT UNSIGNED NULL,
  updated_at    BIGINT UNSIGNED NOT NULL,
  PRIMARY KEY (scope_id, provider_id),
  KEY idx_provider_state_provider_status (provider_id, status, parked_until),
  CONSTRAINT fk_provider_state_provider FOREIGN KEY (provider_id)
    REFERENCES providers(id) ON DELETE CASCADE ON UPDATE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS quota_state (
  scope_id           VARCHAR(96) NOT NULL,
  provider_id        VARCHAR(64) NOT NULL,
  requests_remaining BIGINT NULL,
  requests_total     BIGINT NULL,
  tokens_remaining   BIGINT NULL,
  tokens_total       BIGINT NULL,
  resets_at          BIGINT UNSIGNED NULL,
  source             VARCHAR(64) NULL,
  detail             TEXT NULL,
  observed_at        BIGINT UNSIGNED NOT NULL,
  PRIMARY KEY (scope_id, provider_id),
  KEY idx_quota_state_provider (provider_id),
  CONSTRAINT fk_quota_state_provider FOREIGN KEY (provider_id)
    REFERENCES providers(id) ON DELETE CASCADE ON UPDATE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Historial de comprobaciones del descubrimiento de proveedores/modelos.
-- La tabla se crea en server/src/lib/discovery.js en el runtime SQLite.
CREATE TABLE IF NOT EXISTS probes (
  id           BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  provider_id  VARCHAR(64) NOT NULL,
  ok           TINYINT(1) NOT NULL,
  http_status  SMALLINT UNSIGNED NULL,
  latency_ms   INT UNSIGNED NULL,
  models_seen  INT UNSIGNED NULL,
  new_models   LONGTEXT NULL,
  error        TEXT NULL,
  checked_at   BIGINT UNSIGNED NOT NULL,
  PRIMARY KEY (id),
  KEY idx_probe_provider (provider_id, checked_at),
  CONSTRAINT fk_probes_provider FOREIGN KEY (provider_id)
    REFERENCES providers(id) ON DELETE CASCADE ON UPDATE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS models (
  id                  BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  provider_id         VARCHAR(64) NOT NULL,
  model_id            VARCHAR(191) NOT NULL,
  label               VARCHAR(191) NULL,
  context_length      INT UNSIGNED NULL,
  rpm                 INT UNSIGNED NULL,
  requests_per_day    INT UNSIGNED NULL,
  tokens_per_day      BIGINT UNSIGNED NULL,
  requires_signup     TINYINT(1) NOT NULL DEFAULT 1,
  free_tier           TINYINT(1) NULL,
  verified_at         BIGINT UNSIGNED NULL,
  supports_chat       TINYINT(1) NULL,
  supports_tools      TINYINT(1) NULL,
  supports_reasoning  TINYINT(1) NULL,
  supports_vision     TINYINT(1) NULL,
  supports_json       TINYINT(1) NULL,
  source              VARCHAR(32) NOT NULL DEFAULT 'builtin',
  cost_tier           VARCHAR(32) NULL,
  quality_tier        TINYINT UNSIGNED NULL,
  input_modalities    JSON NULL,
  output_modalities   JSON NULL,
  pricing_json        JSON NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uq_models_provider_model (provider_id, model_id),
  CONSTRAINT fk_models_provider FOREIGN KEY (provider_id) REFERENCES providers(id) ON DELETE CASCADE ON UPDATE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS provider_keys (
  id           BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  user_id      BIGINT UNSIGNED NOT NULL,
  provider_id  VARCHAR(64) NOT NULL,
  secret_enc   TEXT NOT NULL,
  secret_iv    VARCHAR(64) NOT NULL,
  secret_tag   VARCHAR(64) NOT NULL,
  label        VARCHAR(120) NULL,
  created_at   BIGINT UNSIGNED NOT NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uq_provider_keys_user_prov (user_id, provider_id),
  CONSTRAINT fk_prov_keys_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE ON UPDATE RESTRICT,
  CONSTRAINT fk_prov_keys_prov FOREIGN KEY (provider_id) REFERENCES providers(id) ON DELETE CASCADE ON UPDATE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS request_log (
  id                 BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  user_id            BIGINT UNSIGNED NULL,
  provider_id        VARCHAR(64) NULL,
  model              VARCHAR(191) NULL,
  status             VARCHAR(32) NOT NULL,
  http_status        SMALLINT UNSIGNED NULL,
  latency_ms         INT UNSIGNED NULL,
  prompt_tokens      INT UNSIGNED NULL,
  completion_tokens  INT UNSIGNED NULL,
  error              TEXT NULL,
  created_at         BIGINT UNSIGNED NOT NULL,
  PRIMARY KEY (id),
  KEY idx_log_user_time (user_id, created_at),
  KEY idx_log_provider (provider_id, created_at),
  CONSTRAINT fk_reqlog_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE SET NULL ON UPDATE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS conversations (
  id             CHAR(36) NOT NULL,
  user_id        BIGINT UNSIGNED NOT NULL,
  title          VARCHAR(255) NULL,
  model          VARCHAR(191) NULL,
  system_prompt  MEDIUMTEXT NULL,
  route_profile  VARCHAR(64) NULL,
  max_tokens     INT UNSIGNED NULL,
  created_at     BIGINT UNSIGNED NOT NULL,
  updated_at     BIGINT UNSIGNED NOT NULL,
  PRIMARY KEY (id),
  KEY idx_conv_user_upd (user_id, updated_at),
  CONSTRAINT fk_conv_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE ON UPDATE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS messages (
  id               BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  conversation_id  CHAR(36) NOT NULL,
  role             VARCHAR(32) NOT NULL,
  content          MEDIUMTEXT NOT NULL,
  reasoning        MEDIUMTEXT NULL,
  provider_id      VARCHAR(64) NULL,
  model_id         VARCHAR(191) NULL,
  metadata_json    JSON NULL,
  created_at       BIGINT UNSIGNED NOT NULL,
  PRIMARY KEY (id),
  KEY idx_msg_conv (conversation_id, created_at),
  CONSTRAINT fk_msg_conv FOREIGN KEY (conversation_id) REFERENCES conversations(id) ON DELETE CASCADE ON UPDATE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ----------------------------------------------------------------------------
-- 3. AGENTES, PROYECTOS, TAREAS, EJECUCIONES MULTI-TENANT Y ARTEFACTOS
-- ----------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS agents (
  id                  VARCHAR(64) NOT NULL,
  user_id             BIGINT UNSIGNED NULL,
  organization_id     VARCHAR(64) NULL,
  name                VARCHAR(120) NOT NULL,
  role                VARCHAR(120) NOT NULL,
  description         TEXT NULL,
  system_prompt       MEDIUMTEXT NOT NULL,
  route_profile       VARCHAR(64) NOT NULL DEFAULT 'balanced',
  preferred_model     VARCHAR(191) NOT NULL DEFAULT 'auto',
  max_tokens          INT UNSIGNED NOT NULL DEFAULT 2048,
  temperature         DECIMAL(4,2) NOT NULL DEFAULT 0.30,
  max_retries         TINYINT UNSIGNED NOT NULL DEFAULT 2,
  capabilities_json   JSON NULL,
  tools_enabled       TINYINT(1) NOT NULL DEFAULT 1,
  allowed_tools_json  JSON NULL,
  memory_scope_json   JSON NULL,
  max_memory_items    INT UNSIGNED NOT NULL DEFAULT 6,
  enabled             TINYINT(1) NOT NULL DEFAULT 1,
  source              VARCHAR(32) NOT NULL DEFAULT 'builtin',
  customized          TINYINT(1) NOT NULL DEFAULT 0,
  created_at          BIGINT UNSIGNED NOT NULL,
  updated_at          BIGINT UNSIGNED NOT NULL,
  PRIMARY KEY (id),
  KEY idx_agents_org_user (organization_id, user_id, enabled),
  CONSTRAINT fk_agents_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE ON UPDATE RESTRICT,
  CONSTRAINT fk_agents_org FOREIGN KEY (organization_id) REFERENCES organizations(id) ON DELETE RESTRICT ON UPDATE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS departments (
  id                    CHAR(36) NOT NULL,
  organization_id       VARCHAR(64) NOT NULL,
  parent_department_id  CHAR(36) NULL,
  code                  VARCHAR(64) NOT NULL,
  name                  VARCHAR(120) NOT NULL,
  description           TEXT NULL,
  status                ENUM('active','disabled') NOT NULL DEFAULT 'active',
  created_at            BIGINT UNSIGNED NOT NULL,
  updated_at            BIGINT UNSIGNED NOT NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uq_departments_org_id (organization_id, id),
  UNIQUE KEY uq_departments_org_code (organization_id, code),
  KEY idx_departments_org_parent (organization_id, parent_department_id, status),
  CONSTRAINT fk_departments_org FOREIGN KEY (organization_id) REFERENCES organizations(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT fk_departments_parent FOREIGN KEY (organization_id, parent_department_id)
    REFERENCES departments(organization_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS department_agent_assignments (
  id                       CHAR(36) NOT NULL,
  organization_id          VARCHAR(64) NOT NULL,
  department_id            CHAR(36) NOT NULL,
  agent_id                 VARCHAR(64) NOT NULL,
  assignment_title         VARCHAR(120) NOT NULL,
  mission                  TEXT NULL,
  instructions             MEDIUMTEXT NULL,
  responsibilities_json    JSON NULL,
  delegation_policy_json    JSON NULL,
  is_department_head       TINYINT(1) NOT NULL DEFAULT 0,
  head_department_id       CHAR(36) GENERATED ALWAYS AS (CASE WHEN is_department_head = 1 THEN department_id ELSE NULL END) STORED,
  director_organization_id VARCHAR(64) GENERATED ALWAYS AS (CASE WHEN agent_id = 'general_director_operativo' THEN organization_id ELSE NULL END) STORED,
  reports_to_assignment_id CHAR(36) NULL,
  enabled                  TINYINT(1) NOT NULL DEFAULT 1,
  created_at               BIGINT UNSIGNED NOT NULL,
  updated_at               BIGINT UNSIGNED NOT NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uq_department_assignments_org_id (organization_id, id),
  UNIQUE KEY uq_department_assignment_scope (organization_id, department_id, id),
  UNIQUE KEY uq_department_agent (organization_id, department_id, agent_id),
  UNIQUE KEY uq_department_head (organization_id, head_department_id),
  UNIQUE KEY uq_organization_general_director (director_organization_id),
  KEY idx_department_assignments_agent (organization_id, agent_id, enabled),
  KEY idx_department_assignments_reports_to (organization_id, reports_to_assignment_id),
  CONSTRAINT fk_department_assignments_org FOREIGN KEY (organization_id) REFERENCES organizations(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT fk_department_assignments_department FOREIGN KEY (organization_id, department_id)
    REFERENCES departments(organization_id, id) ON DELETE CASCADE ON UPDATE RESTRICT,
  CONSTRAINT fk_department_assignments_agent FOREIGN KEY (agent_id) REFERENCES agents(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT fk_department_assignments_manager FOREIGN KEY (organization_id, reports_to_assignment_id)
    REFERENCES department_agent_assignments(organization_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT chk_department_assignment_head CHECK (is_department_head IN (0,1)),
  CONSTRAINT chk_department_assignment_enabled CHECK (enabled IN (0,1))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS department_director_conversations (
  id                       CHAR(36) NOT NULL,
  organization_id          VARCHAR(64) NOT NULL,
  department_id            CHAR(36) NOT NULL,
  director_assignment_id   CHAR(36) NOT NULL,
  user_id                  BIGINT UNSIGNED NOT NULL,
  conversation_id          CHAR(36) NOT NULL,
  created_at               BIGINT UNSIGNED NOT NULL,
  updated_at               BIGINT UNSIGNED NOT NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uq_department_director_office_scope (organization_id, department_id, director_assignment_id, user_id),
  UNIQUE KEY uq_department_director_conversation (conversation_id),
  KEY idx_department_director_office_updated (organization_id, department_id, updated_at),
  CONSTRAINT fk_department_director_office_department
    FOREIGN KEY (organization_id, department_id)
    REFERENCES departments(organization_id, id) ON DELETE CASCADE ON UPDATE RESTRICT,
  CONSTRAINT fk_department_director_office_assignment
    FOREIGN KEY (organization_id, director_assignment_id)
    REFERENCES department_agent_assignments(organization_id, id) ON DELETE CASCADE ON UPDATE RESTRICT,
  CONSTRAINT fk_department_director_office_user
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE ON UPDATE RESTRICT,
  CONSTRAINT fk_department_director_office_conversation
    FOREIGN KEY (conversation_id) REFERENCES conversations(id) ON DELETE CASCADE ON UPDATE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS projects (
  id                     CHAR(36) NOT NULL,
  organization_id        VARCHAR(64) NOT NULL,
  user_id                BIGINT UNSIGNED NOT NULL,
  name                   VARCHAR(160) NOT NULL,
  objective              TEXT NOT NULL,
  context_text           MEDIUMTEXT NULL,
  status                 VARCHAR(32) NOT NULL DEFAULT 'active',
  mode                   ENUM('auto','manual') NOT NULL DEFAULT 'auto',
  plan_status            VARCHAR(32) NOT NULL DEFAULT 'none',
  plan_summary           TEXT NULL,
  plan_scope             TEXT NULL,
  plan_decisions_json    JSON NULL,
  approved_at            BIGINT UNSIGNED NULL,
  workspace_path         VARCHAR(512) NULL,
  workspace_policy_json  JSON NULL,
  default_model          VARCHAR(191) NULL,
  default_profile        VARCHAR(64) NULL,
  created_at             BIGINT UNSIGNED NOT NULL,
  updated_at             BIGINT UNSIGNED NOT NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uq_projects_org_id (organization_id, id),
  KEY idx_projects_org_user (organization_id, user_id, updated_at),
  CONSTRAINT fk_projects_org FOREIGN KEY (organization_id) REFERENCES organizations(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT fk_projects_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE RESTRICT ON UPDATE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS department_director_projects (
  id                       CHAR(36) NOT NULL,
  organization_id          VARCHAR(64) NOT NULL,
  department_id            CHAR(36) NOT NULL,
  director_assignment_id   CHAR(36) NOT NULL,
  project_id               CHAR(36) NOT NULL,
  created_by_user_id       BIGINT UNSIGNED NOT NULL,
  created_at               BIGINT UNSIGNED NOT NULL,
  updated_at               BIGINT UNSIGNED NOT NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uq_department_director_project (project_id),
  KEY idx_department_director_projects_scope (organization_id, department_id, created_at),
  CONSTRAINT fk_department_director_projects_department
    FOREIGN KEY (organization_id, department_id)
    REFERENCES departments(organization_id, id) ON DELETE CASCADE ON UPDATE RESTRICT,
  CONSTRAINT fk_department_director_projects_assignment
    FOREIGN KEY (organization_id, director_assignment_id)
    REFERENCES department_agent_assignments(organization_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT fk_department_director_projects_project
    FOREIGN KEY (organization_id, project_id)
    REFERENCES projects(organization_id, id) ON DELETE CASCADE ON UPDATE RESTRICT,
  CONSTRAINT fk_department_director_projects_user
    FOREIGN KEY (created_by_user_id) REFERENCES users(id) ON DELETE RESTRICT ON UPDATE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS tasks (
  id                     CHAR(36) NOT NULL,
  organization_id        VARCHAR(64) NOT NULL,
  project_id             CHAR(36) NOT NULL,
  user_id                BIGINT UNSIGNED NOT NULL,
  parent_task_id         CHAR(36) NULL,
  seq                    INT NOT NULL DEFAULT 0,
  title                  VARCHAR(180) NOT NULL,
  description            MEDIUMTEXT NOT NULL,
  assigned_agent_id      VARCHAR(64) NULL,
  depends_on_json        JSON NULL,
  priority               ENUM('low','normal','high','critical') NOT NULL DEFAULT 'normal',
  status                 VARCHAR(32) NOT NULL DEFAULT 'pending',
  route_profile          VARCHAR(64) NULL,
  model                  VARCHAR(191) NULL,
  max_retries            TINYINT UNSIGNED NOT NULL DEFAULT 2,
  routing_decision_json  JSON NULL,
  result_summary         TEXT NULL,
  error                  TEXT NULL,
  created_at             BIGINT UNSIGNED NOT NULL,
  updated_at             BIGINT UNSIGNED NOT NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uq_tasks_org_proj_id (organization_id, project_id, id),
  KEY idx_tasks_project (project_id, seq, created_at),
  KEY idx_tasks_parent (parent_task_id, seq),
  CONSTRAINT fk_tasks_org_project FOREIGN KEY (organization_id, project_id) REFERENCES projects(organization_id, id) ON DELETE CASCADE ON UPDATE RESTRICT,
  CONSTRAINT fk_tasks_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT fk_tasks_parent FOREIGN KEY (organization_id, project_id, parent_task_id) REFERENCES tasks(organization_id, project_id, id) ON DELETE CASCADE ON UPDATE RESTRICT,
  CONSTRAINT fk_tasks_agent FOREIGN KEY (assigned_agent_id) REFERENCES agents(id) ON DELETE SET NULL ON UPDATE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS task_recovery_proposals (
  id                    CHAR(36) NOT NULL,
  organization_id       VARCHAR(64) NOT NULL,
  project_id            CHAR(36) NOT NULL,
  task_id               CHAR(36) NOT NULL,
  user_id                BIGINT UNSIGNED NOT NULL,
  status                 ENUM('pending_approval','applied','rejected') NOT NULL DEFAULT 'pending_approval',
  diagnosis              MEDIUMTEXT NOT NULL,
  acceptance_criteria    MEDIUMTEXT NOT NULL,
  original_json          JSON NOT NULL,
  proposed_json          JSON NOT NULL,
  decision_reason        TEXT NULL,
  reviewed_by_user_id    BIGINT UNSIGNED NULL,
  created_at             BIGINT UNSIGNED NOT NULL,
  reviewed_at            BIGINT UNSIGNED NULL,
  applied_at             BIGINT UNSIGNED NULL,
  PRIMARY KEY (id),
  KEY idx_recovery_proposals_project (organization_id, project_id, status, created_at),
  KEY idx_recovery_proposals_task (organization_id, task_id, status),
  CONSTRAINT fk_recovery_proposals_project FOREIGN KEY (organization_id, project_id)
    REFERENCES projects(organization_id, id) ON DELETE CASCADE ON UPDATE RESTRICT,
  CONSTRAINT fk_recovery_proposals_task FOREIGN KEY (organization_id, project_id, task_id)
    REFERENCES tasks(organization_id, project_id, id) ON DELETE CASCADE ON UPDATE RESTRICT,
  CONSTRAINT fk_recovery_proposals_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT fk_recovery_proposals_reviewer FOREIGN KEY (reviewed_by_user_id) REFERENCES users(id) ON DELETE RESTRICT ON UPDATE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS executions (
  id                    CHAR(36) NOT NULL,
  organization_id       VARCHAR(64) NOT NULL,
  project_id            CHAR(36) NOT NULL,
  task_id               CHAR(36) NULL,
  user_id               BIGINT UNSIGNED NOT NULL,
  parent_execution_id   CHAR(36) NULL,
  root_execution_id     CHAR(36) NOT NULL,
  is_root               TINYINT(1) NOT NULL DEFAULT 1,
  coordinator_agent_id  VARCHAR(64) NOT NULL DEFAULT 'coordinator',
  mode                  VARCHAR(32) NOT NULL DEFAULT 'orchestrated',
  status                VARCHAR(32) NOT NULL DEFAULT 'queued',
  plan_json             JSON NULL,
  final_output          MEDIUMTEXT NULL,
  error                 TEXT NULL,
  attempts              INT UNSIGNED NOT NULL DEFAULT 0,
  total_steps           INT UNSIGNED NOT NULL DEFAULT 0,
  completed_steps       INT UNSIGNED NOT NULL DEFAULT 0,
  failed_steps          INT UNSIGNED NOT NULL DEFAULT 0,
  started_at            BIGINT UNSIGNED NULL,
  finished_at           BIGINT UNSIGNED NULL,
  created_at            BIGINT UNSIGNED NOT NULL,
  updated_at            BIGINT UNSIGNED NOT NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uq_exec_org_id (organization_id, id),
  UNIQUE KEY uq_exec_org_root_id (organization_id, root_execution_id, id),
  UNIQUE KEY uq_exec_org_proj_root_id (organization_id, project_id, root_execution_id, id),
  UNIQUE KEY uq_exec_org_proj_id_rootflag (organization_id, project_id, id, is_root),
  KEY idx_exec_task (task_id, created_at),
  KEY idx_exec_project (project_id, created_at),
  KEY idx_exec_org_status (organization_id, status, created_at),
  CONSTRAINT chk_exec_root_identity CHECK (
    (is_root = 1 AND parent_execution_id IS NULL AND root_execution_id = id)
    OR
    (is_root = 0 AND parent_execution_id IS NOT NULL AND root_execution_id <> id)
  ),
  CONSTRAINT fk_exec_org_project FOREIGN KEY (organization_id, project_id) REFERENCES projects(organization_id, id) ON DELETE CASCADE ON UPDATE RESTRICT,
  CONSTRAINT fk_exec_org_proj_task FOREIGN KEY (organization_id, project_id, task_id) REFERENCES tasks(organization_id, project_id, id) ON DELETE SET NULL ON UPDATE RESTRICT,
  CONSTRAINT fk_exec_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT fk_exec_parent_lineage FOREIGN KEY (organization_id, project_id, root_execution_id, parent_execution_id)
    REFERENCES executions(organization_id, project_id, root_execution_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT fk_exec_root_lineage FOREIGN KEY (organization_id, project_id, root_execution_id)
    REFERENCES executions(organization_id, project_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS execution_steps (
  id                 CHAR(36) NOT NULL,
  organization_id    VARCHAR(64) NOT NULL,
  execution_id       CHAR(36) NOT NULL,
  task_id            CHAR(36) NULL,
  step_index         INT NOT NULL,
  phase              VARCHAR(32) NOT NULL,
  agent_id           VARCHAR(64) NOT NULL,
  status             VARCHAR(32) NOT NULL DEFAULT 'pending',
  attempt            INT UNSIGNED NOT NULL DEFAULT 0,
  max_attempts       INT UNSIGNED NOT NULL DEFAULT 1,
  input_json         LONGTEXT NULL,
  output_text        MEDIUMTEXT NULL,
  reasoning          MEDIUMTEXT NULL,
  provider_id        VARCHAR(64) NULL,
  model_id           VARCHAR(191) NULL,
  route_profile      VARCHAR(64) NULL,
  route_reason       VARCHAR(255) NULL,
  cost_tier          VARCHAR(32) NULL,
  latency_ms         INT UNSIGNED NULL,
  prompt_tokens      INT UNSIGNED NULL,
  completion_tokens  INT UNSIGNED NULL,
  attempts_json      JSON NULL,
  tool_calls_json    JSON NULL,
  error              TEXT NULL,
  started_at         BIGINT UNSIGNED NULL,
  finished_at        BIGINT UNSIGNED NULL,
  created_at         BIGINT UNSIGNED NOT NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uq_steps_org_exec_id (organization_id, execution_id, id),
  KEY idx_steps_exec (execution_id, step_index),
  CONSTRAINT fk_steps_org_exec FOREIGN KEY (organization_id, execution_id) REFERENCES executions(organization_id, id) ON DELETE CASCADE ON UPDATE RESTRICT,
  CONSTRAINT fk_steps_task FOREIGN KEY (task_id) REFERENCES tasks(id) ON DELETE SET NULL ON UPDATE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS artifacts (
  id             CHAR(36) NOT NULL,
  project_id     CHAR(36) NOT NULL,
  task_id        CHAR(36) NULL,
  execution_id   CHAR(36) NULL,
  step_id        CHAR(36) NULL,
  agent_id       VARCHAR(64) NULL,
  kind           VARCHAR(64) NOT NULL,
  title          VARCHAR(255) NOT NULL,
  mime_type      VARCHAR(120) NOT NULL DEFAULT 'text/markdown',
  content        MEDIUMTEXT NOT NULL,
  metadata_json  JSON NULL,
  created_at     BIGINT UNSIGNED NOT NULL,
  PRIMARY KEY (id),
  KEY idx_artifacts_exec (execution_id, created_at),
  CONSTRAINT fk_art_project FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE ON UPDATE RESTRICT,
  CONSTRAINT fk_art_task FOREIGN KEY (task_id) REFERENCES tasks(id) ON DELETE CASCADE ON UPDATE RESTRICT,
  CONSTRAINT fk_art_exec FOREIGN KEY (execution_id) REFERENCES executions(id) ON DELETE CASCADE ON UPDATE RESTRICT,
  CONSTRAINT fk_art_step FOREIGN KEY (step_id) REFERENCES execution_steps(id) ON DELETE CASCADE ON UPDATE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ----------------------------------------------------------------------------
-- 4. PRESUPUESTOS, RESERVAS IDEMPOTENTES, LEDGER, TOOLS Y APROBACIONES
-- ----------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS execution_budgets (
  id                          CHAR(36) NOT NULL,
  organization_id             VARCHAR(64) NOT NULL,
  project_id                  CHAR(36) NOT NULL,
  root_execution_id           CHAR(36) NOT NULL,
  budget_is_root              TINYINT(1) NOT NULL DEFAULT 1,
  cap_tokens                  BIGINT UNSIGNED NOT NULL,
  cap_tool_calls              INT UNSIGNED NOT NULL,
  max_grace_tokens            BIGINT UNSIGNED NOT NULL DEFAULT 0,
  enforcement_mode            ENUM('hard_stop','finish_turn_only') NOT NULL DEFAULT 'hard_stop',
  reserved_tokens_active      BIGINT UNSIGNED NOT NULL DEFAULT 0,
  reserved_tool_calls_active  INT UNSIGNED NOT NULL DEFAULT 0,
  consumed_tokens             BIGINT UNSIGNED NOT NULL DEFAULT 0,
  consumed_tool_calls         INT UNSIGNED NOT NULL DEFAULT 0,
  over_budget_tokens          BIGINT UNSIGNED NOT NULL DEFAULT 0,
  over_budget_tool_calls      INT UNSIGNED NOT NULL DEFAULT 0,
  halt_required               TINYINT(1) NOT NULL DEFAULT 0,
  grace_breached              TINYINT(1) NOT NULL DEFAULT 0,
  status                      ENUM('planned','active','exhausted','exceeded','closed') NOT NULL DEFAULT 'planned',
  created_by_user_id          BIGINT UNSIGNED NULL,
  created_by_role             ENUM('owner','operator') NULL,
  created_at                  BIGINT UNSIGNED NOT NULL,
  updated_at                  BIGINT UNSIGNED NOT NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uq_budget_root_exec (root_execution_id),
  UNIQUE KEY uq_budgets_org_root_id (organization_id, root_execution_id, id),
  KEY idx_budget_org_status (organization_id, status, updated_at),
  CONSTRAINT chk_budget_must_be_root CHECK (budget_is_root = 1),
  CONSTRAINT chk_over_budget_tokens_formula CHECK (
    over_budget_tokens = IF(consumed_tokens > cap_tokens, consumed_tokens - cap_tokens, 0)
  ),
  CONSTRAINT chk_over_budget_tools_formula CHECK (
    over_budget_tool_calls = IF(consumed_tool_calls > cap_tool_calls, consumed_tool_calls - cap_tool_calls, 0)
  ),
  CONSTRAINT chk_grace_mode_consistency CHECK (
    (enforcement_mode = 'hard_stop' AND max_grace_tokens = 0)
    OR (enforcement_mode = 'finish_turn_only' AND max_grace_tokens > 0)
  ),
  CONSTRAINT fk_budget_creator FOREIGN KEY (created_by_user_id) REFERENCES users(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT fk_budget_root_tenant_safe
    FOREIGN KEY (organization_id, project_id, root_execution_id, budget_is_root)
    REFERENCES executions(organization_id, project_id, id, is_root)
    ON DELETE RESTRICT ON UPDATE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS budget_reservations (
  id                       CHAR(36) NOT NULL,
  organization_id          VARCHAR(64) NOT NULL,
  budget_id                CHAR(36) NOT NULL,
  root_execution_id        CHAR(36) NOT NULL,
  execution_id             CHAR(36) NOT NULL,
  step_id                  CHAR(36) NULL,
  worker_id                VARCHAR(128) NOT NULL,
  reservation_kind         ENUM('plan_turn','llm_turn','tool_call') NOT NULL,
  lease_token              CHAR(64) NOT NULL,
  idempotency_key          VARCHAR(128) NOT NULL,
  request_hash             CHAR(64) NOT NULL,
  consume_idempotency_key  VARCHAR(128) NULL,
  consume_request_hash     CHAR(64) NULL,
  release_idempotency_key  VARCHAR(128) NULL,
  reserved_tokens          BIGINT UNSIGNED NOT NULL DEFAULT 0,
  reserved_tool_calls      INT UNSIGNED NOT NULL DEFAULT 0,
  actual_tokens            BIGINT UNSIGNED NULL,
  actual_tool_calls        INT UNSIGNED NULL,
  status                   ENUM('held','settled','settled_overrun','released','expired') NOT NULL DEFAULT 'held',
  expires_at               BIGINT UNSIGNED NOT NULL,
  created_at               BIGINT UNSIGNED NOT NULL,
  settled_at               BIGINT UNSIGNED NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uq_res_idempotency (organization_id, root_execution_id, idempotency_key),
  UNIQUE KEY uq_res_consume_idem (organization_id, root_execution_id, consume_idempotency_key),
  UNIQUE KEY uq_res_release_idem (organization_id, root_execution_id, release_idempotency_key),
  UNIQUE KEY uq_res_lease (lease_token),
  KEY idx_res_budget_status_exp (budget_id, status, expires_at),
  KEY idx_res_exec_step (execution_id, step_id, status),
  CONSTRAINT fk_res_org_budget FOREIGN KEY (organization_id, root_execution_id, budget_id)
    REFERENCES execution_budgets(organization_id, root_execution_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT fk_res_org_exec FOREIGN KEY (organization_id, root_execution_id, execution_id)
    REFERENCES executions(organization_id, root_execution_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT fk_res_org_step FOREIGN KEY (organization_id, execution_id, step_id)
    REFERENCES execution_steps(organization_id, execution_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS budget_ledger (
  id                        CHAR(36) NOT NULL,
  organization_id           VARCHAR(64) NOT NULL,
  budget_id                 CHAR(36) NOT NULL,
  root_execution_id         CHAR(36) NOT NULL,
  execution_id              CHAR(36) NOT NULL,
  step_id                   CHAR(36) NULL,
  reservation_id            CHAR(36) NULL,
  actor_type                ENUM('user','agent','coordinator','worker','system') NOT NULL,
  actor_id                  VARCHAR(128) NOT NULL,
  system_principal_id       VARCHAR(64) NULL,
  entry_type                ENUM('plan_init','reserve','reserve_expand','consume','release','expire','overrun_recorded','grace_limit_breached','cap_adjust') NOT NULL,
  delta_reserved_tokens     BIGINT NOT NULL DEFAULT 0,
  delta_reserved_tools      INT NOT NULL DEFAULT 0,
  delta_consumed_tokens     BIGINT NOT NULL DEFAULT 0,
  delta_consumed_tools      INT NOT NULL DEFAULT 0,
  over_budget_tokens_after  BIGINT UNSIGNED NOT NULL DEFAULT 0,
  over_budget_tools_after   INT UNSIGNED NOT NULL DEFAULT 0,
  provider_id               VARCHAR(64) NULL,
  model_id                  VARCHAR(128) NULL,
  metadata_json             JSON NULL,
  created_at                BIGINT UNSIGNED NOT NULL,
  PRIMARY KEY (id),
  KEY idx_ledger_root_time (root_execution_id, created_at),
  KEY idx_ledger_budget_type (budget_id, entry_type, created_at),
  CONSTRAINT fk_ledger_org_budget FOREIGN KEY (organization_id, root_execution_id, budget_id)
    REFERENCES execution_budgets(organization_id, root_execution_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT fk_ledger_org_exec FOREIGN KEY (organization_id, root_execution_id, execution_id)
    REFERENCES executions(organization_id, root_execution_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT fk_ledger_res FOREIGN KEY (reservation_id) REFERENCES budget_reservations(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT fk_ledger_sys_principal FOREIGN KEY (system_principal_id) REFERENCES service_principals(id) ON DELETE RESTRICT ON UPDATE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS tool_executions (
  id                 CHAR(36) NOT NULL,
  organization_id    VARCHAR(64) NOT NULL,
  user_id            BIGINT UNSIGNED NOT NULL,
  project_id         CHAR(36) NULL,
  task_id            CHAR(36) NULL,
  execution_id       CHAR(36) NULL,
  root_execution_id  CHAR(36) NULL,
  step_id            CHAR(36) NULL,
  agent_id           VARCHAR(64) NULL,
  tool_name          VARCHAR(100) NOT NULL,
  category           VARCHAR(50) NOT NULL,
  args_json          JSON NULL,
  workspace_path     VARCHAR(512) NULL,
  risk_level         VARCHAR(32) NOT NULL DEFAULT 'safe',
  status             VARCHAR(32) NOT NULL DEFAULT 'completed',
  approval_id        CHAR(36) NULL,
  output_json        LONGTEXT NULL,
  stdout             MEDIUMTEXT NULL,
  stderr             MEDIUMTEXT NULL,
  exit_code          INT NULL,
  error              TEXT NULL,
  duration_ms        INT UNSIGNED NULL,
  created_at         BIGINT UNSIGNED NOT NULL,
  updated_at         BIGINT UNSIGNED NOT NULL,
  PRIMARY KEY (id),
  KEY idx_tool_exec_user (user_id, created_at),
  KEY idx_tool_exec_run (execution_id, created_at),
  KEY idx_tool_exec_root (root_execution_id, status),
  CONSTRAINT fk_toolexec_org_proj FOREIGN KEY (organization_id, project_id) REFERENCES projects(organization_id, id) ON DELETE CASCADE ON UPDATE RESTRICT,
  CONSTRAINT fk_toolexec_org_exec FOREIGN KEY (organization_id, root_execution_id, execution_id) REFERENCES executions(organization_id, root_execution_id, id) ON DELETE CASCADE ON UPDATE RESTRICT,
  CONSTRAINT fk_toolexec_org_step FOREIGN KEY (organization_id, execution_id, step_id) REFERENCES execution_steps(organization_id, execution_id, id) ON DELETE CASCADE ON UPDATE RESTRICT,
  CONSTRAINT fk_toolexec_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE RESTRICT ON UPDATE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS approvals (
  id                 CHAR(36) NOT NULL,
  organization_id    VARCHAR(64) NOT NULL,
  user_id            BIGINT UNSIGNED NOT NULL,
  project_id         CHAR(36) NULL,
  task_id            CHAR(36) NULL,
  execution_id       CHAR(36) NULL,
  root_execution_id  CHAR(36) NULL,
  step_id            CHAR(36) NULL,
  tool_execution_id  CHAR(36) NULL,
  agent_id           VARCHAR(64) NULL,
  tool_name          VARCHAR(100) NOT NULL,
  category           VARCHAR(50) NOT NULL,
  risk_level         ENUM('safe','sensitive','destructive','external') NOT NULL DEFAULT 'sensitive',
  title              VARCHAR(255) NOT NULL,
  summary            TEXT NOT NULL,
  payload_json       JSON NOT NULL,
  payload_sha256     CHAR(64) NOT NULL,
  status             ENUM('pending','approved','rejected','consumed','cancelled','expired','legacy_unverified') NOT NULL DEFAULT 'pending',
  decision_note      TEXT NULL,
  decided_by         BIGINT UNSIGNED NULL,
  decided_by_role    ENUM('owner') NULL,
  decided_at         BIGINT UNSIGNED NULL,
  consumed_at        BIGINT UNSIGNED NULL,
  expires_at         BIGINT UNSIGNED NULL,
  created_at         BIGINT UNSIGNED NOT NULL,
  PRIMARY KEY (id),
  KEY idx_approvals_org_status (organization_id, status, created_at),
  KEY idx_approvals_exec_status (execution_id, status),
  KEY idx_approvals_root_exec (root_execution_id, status),
  CONSTRAINT chk_approvals_owner_decision CHECK (
    (status IN ('approved','rejected','consumed') AND decided_by IS NOT NULL AND decided_by_role = 'owner' AND decided_at IS NOT NULL)
    OR (status IN ('pending','cancelled','expired','legacy_unverified'))
  ),
  CONSTRAINT chk_approvals_consumed_ts CHECK (
    (status = 'consumed' AND consumed_at IS NOT NULL)
    OR (status <> 'consumed' AND consumed_at IS NULL)
  ),
  CONSTRAINT fk_approvals_org FOREIGN KEY (organization_id) REFERENCES organizations(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT fk_approvals_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT fk_approvals_org_proj FOREIGN KEY (organization_id, project_id) REFERENCES projects(organization_id, id) ON DELETE CASCADE ON UPDATE RESTRICT,
  CONSTRAINT fk_approvals_org_exec FOREIGN KEY (organization_id, root_execution_id, execution_id) REFERENCES executions(organization_id, root_execution_id, id) ON DELETE CASCADE ON UPDATE RESTRICT,
  CONSTRAINT fk_approvals_org_step FOREIGN KEY (organization_id, execution_id, step_id) REFERENCES execution_steps(organization_id, execution_id, id) ON DELETE CASCADE ON UPDATE RESTRICT,
  CONSTRAINT fk_approvals_decider FOREIGN KEY (decided_by) REFERENCES users(id) ON DELETE RESTRICT ON UPDATE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS integrations_state (
  id             VARCHAR(128) NOT NULL,
  user_id        BIGINT UNSIGNED NULL,
  kind           VARCHAR(64) NOT NULL,
  name           VARCHAR(191) NOT NULL,
  source         VARCHAR(32) NOT NULL DEFAULT 'imported',
  source_path    VARCHAR(512) NULL,
  description    TEXT NULL,
  content        MEDIUMTEXT NULL,
  metadata_json  JSON NULL,
  enabled        TINYINT(1) NOT NULL DEFAULT 1,
  created_at     BIGINT UNSIGNED NOT NULL,
  updated_at     BIGINT UNSIGNED NOT NULL,
  PRIMARY KEY (id),
  KEY idx_integrations_kind (kind, user_id),
  CONSTRAINT fk_int_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE ON UPDATE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ----------------------------------------------------------------------------
-- 5. MEMORIA ORGANIZACIONAL PERSISTENTE, FULLTEXT E HISTORIAL INMUTABLE
-- ----------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS memory_entries (
  id                   CHAR(36) NOT NULL,
  user_id              BIGINT UNSIGNED NOT NULL,
  organization_id      VARCHAR(64) NOT NULL DEFAULT 'marketai',
  project_id           CHAR(36) NULL,
  task_id              CHAR(36) NULL,
  agent_id             VARCHAR(64) NULL,
  execution_id         CHAR(36) NULL,
  scope                ENUM('global','project','agent','task') NOT NULL DEFAULT 'global',
  lifecycle            ENUM('ephemeral','working','operational','permanent','approved_decision','obsolete') NOT NULL DEFAULT 'working',
  title                VARCHAR(255) NOT NULL,
  content              MEDIUMTEXT NOT NULL,
  tags_json            JSON NULL,
  tags_text            TEXT NULL,
  source_type          ENUM('user','agent','coordinator','system','tool','import') NOT NULL DEFAULT 'user',
  source_ref           VARCHAR(320) NULL,
  confidence           DECIMAL(4,3) NOT NULL DEFAULT 0.850,
  retention_policy     ENUM('session','days_7','days_30','days_90','indefinite') NOT NULL DEFAULT 'indefinite',
  expires_at           BIGINT UNSIGNED NULL,
  superseded_by        CHAR(36) NULL,
  metadata_json        JSON NULL,
  created_by_user_id   BIGINT UNSIGNED NULL,
  created_by_agent_id  VARCHAR(64) NULL,
  updated_by_user_id   BIGINT UNSIGNED NULL,
  updated_by_agent_id  VARCHAR(64) NULL,
  deleted_at           BIGINT UNSIGNED NULL,
  deleted_by_user_id   BIGINT UNSIGNED NULL,
  access_count         INT UNSIGNED NOT NULL DEFAULT 0,
  last_accessed_at     BIGINT UNSIGNED NULL,
  created_at           BIGINT UNSIGNED NOT NULL,
  updated_at           BIGINT UNSIGNED NOT NULL,
  PRIMARY KEY (id),
  KEY idx_memory_org_scope (organization_id, deleted_at, scope, lifecycle, updated_at),
  KEY idx_memory_user_life (user_id, lifecycle, scope, updated_at),
  KEY idx_memory_expires (expires_at),
  FULLTEXT KEY ftx_memory_search (title, content, tags_text),
  CONSTRAINT fk_mem_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT fk_mem_org FOREIGN KEY (organization_id) REFERENCES organizations(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT fk_mem_org_proj FOREIGN KEY (organization_id, project_id) REFERENCES projects(organization_id, id) ON DELETE SET NULL ON UPDATE RESTRICT,
  CONSTRAINT fk_mem_org_exec FOREIGN KEY (organization_id, execution_id) REFERENCES executions(organization_id, id) ON DELETE SET NULL ON UPDATE RESTRICT,
  CONSTRAINT fk_mem_superseded FOREIGN KEY (superseded_by) REFERENCES memory_entries(id) ON DELETE SET NULL ON UPDATE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS memory_history (
  id                     CHAR(36) NOT NULL,
  memory_id              CHAR(36) NULL,
  original_memory_id     CHAR(36) NOT NULL,
  user_id                BIGINT UNSIGNED NULL,
  organization_id        VARCHAR(64) NULL,
  classification_status  ENUM('classified','pending_classification','legacy_pre_v3_system') NOT NULL DEFAULT 'classified',
  action                 VARCHAR(40) NOT NULL,
  actor_type             ENUM('user','agent','coordinator','system') NOT NULL,
  actor_id               VARCHAR(128) NOT NULL,
  system_principal_id    VARCHAR(64) NULL,
  actor_email            VARCHAR(255) NULL,
  reason                 TEXT NULL,
  previous_json          JSON NULL,
  next_json              JSON NULL,
  created_at             BIGINT UNSIGNED NOT NULL,
  PRIMARY KEY (id),
  KEY idx_memory_history_mem (memory_id, created_at),
  KEY idx_memory_history_org (organization_id, classification_status, created_at),
  KEY idx_memory_history_orig (original_memory_id, created_at),
  CONSTRAINT chk_mem_hist_classified CHECK (
    (
      classification_status = 'classified'
      AND memory_id IS NOT NULL
      AND original_memory_id = memory_id
      AND organization_id IS NOT NULL
      AND TRIM(organization_id) <> ''
    )
    OR classification_status IN ('pending_classification','legacy_pre_v3_system')
  ),
  CONSTRAINT fk_mem_hist_entry FOREIGN KEY (memory_id) REFERENCES memory_entries(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT fk_mem_hist_sys_principal FOREIGN KEY (system_principal_id) REFERENCES service_principals(id) ON DELETE RESTRICT ON UPDATE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS department_director_memories (
  id                     CHAR(36) NOT NULL,
  organization_id        VARCHAR(64) NOT NULL,
  department_id          CHAR(36) NOT NULL,
  director_assignment_id CHAR(36) NOT NULL,
  category               ENUM('decision','strategy','project','lesson','context','pending') NOT NULL,
  visibility             ENUM('private','shared_dgo') NOT NULL DEFAULT 'private',
  title                  VARCHAR(180) NOT NULL,
  content                TEXT NOT NULL,
  source_ref             VARCHAR(320) NULL,
  confidence             DECIMAL(4,3) NOT NULL DEFAULT 0.900,
  status                 ENUM('active','archived') NOT NULL DEFAULT 'active',
  created_by_user_id     BIGINT UNSIGNED NOT NULL,
  approved_by_user_id    BIGINT UNSIGNED NOT NULL,
  created_at             BIGINT UNSIGNED NOT NULL,
  updated_at             BIGINT UNSIGNED NOT NULL,
  archived_at            BIGINT UNSIGNED NULL,
  PRIMARY KEY (id),
  KEY idx_director_memory_instance (organization_id, department_id, director_assignment_id, status, updated_at),
  KEY idx_director_memory_dgo (organization_id, visibility, status, updated_at),
  CONSTRAINT fk_director_memory_department FOREIGN KEY (organization_id, department_id)
    REFERENCES departments(organization_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT fk_director_memory_creator FOREIGN KEY (created_by_user_id) REFERENCES users(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT fk_director_memory_approver FOREIGN KEY (approved_by_user_id) REFERENCES users(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT chk_director_memory_confidence CHECK (confidence >= 0 AND confidence <= 1)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS department_director_memory_proposals (
  id                     CHAR(36) NOT NULL,
  organization_id        VARCHAR(64) NOT NULL,
  department_id          CHAR(36) NOT NULL,
  director_assignment_id CHAR(36) NOT NULL,
  conversation_id        CHAR(36) NULL,
  source_ref             VARCHAR(320) NULL,
  category               ENUM('decision','strategy','project','lesson','context','pending') NOT NULL,
  visibility             ENUM('private','shared_dgo') NOT NULL DEFAULT 'private',
  title                  VARCHAR(180) NOT NULL,
  content                TEXT NOT NULL,
  confidence             DECIMAL(4,3) NOT NULL DEFAULT 0.700,
  status                 ENUM('pending','approved','rejected') NOT NULL DEFAULT 'pending',
  review_reason          TEXT NULL,
  proposed_by_user_id    BIGINT UNSIGNED NOT NULL,
  reviewed_by_user_id    BIGINT UNSIGNED NULL,
  created_at             BIGINT UNSIGNED NOT NULL,
  reviewed_at            BIGINT UNSIGNED NULL,
  applied_memory_id      CHAR(36) NULL,
  PRIMARY KEY (id),
  KEY idx_director_memory_proposals_scope
    (organization_id, department_id, director_assignment_id, status, created_at),
  CONSTRAINT fk_director_proposal_department FOREIGN KEY (organization_id, department_id)
    REFERENCES departments(organization_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT fk_director_proposal_assignment FOREIGN KEY (organization_id, director_assignment_id)
    REFERENCES department_agent_assignments(organization_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT fk_director_proposal_creator FOREIGN KEY (proposed_by_user_id)
    REFERENCES users(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT fk_director_proposal_reviewer FOREIGN KEY (reviewed_by_user_id)
    REFERENCES users(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT fk_director_proposal_applied_memory FOREIGN KEY (applied_memory_id)
    REFERENCES department_director_memories(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT chk_director_proposal_confidence CHECK (confidence >= 0 AND confidence <= 1)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS department_reports (
  id                     CHAR(36) NOT NULL,
  organization_id        VARCHAR(64) NOT NULL,
  department_id          CHAR(36) NOT NULL,
  director_assignment_id CHAR(36) NOT NULL,
  source_project_id      CHAR(36) NULL,
  source_execution_id    CHAR(36) NULL,
  category               ENUM('summary','progress','decision','risk','need') NOT NULL,
  priority               ENUM('low','normal','high','critical') NOT NULL DEFAULT 'normal',
  title                  VARCHAR(180) NOT NULL,
  summary                VARCHAR(2000) NOT NULL,
  details                MEDIUMTEXT NOT NULL,
  status                 ENUM('draft','published','archived') NOT NULL DEFAULT 'draft',
  created_by_user_id     BIGINT UNSIGNED NOT NULL,
  published_by_user_id   BIGINT UNSIGNED NULL,
  created_at             BIGINT UNSIGNED NOT NULL,
  updated_at             BIGINT UNSIGNED NOT NULL,
  published_at           BIGINT UNSIGNED NULL,
  PRIMARY KEY (id),
  KEY idx_department_reports_dgo (organization_id, status, published_at),
  KEY idx_department_reports_department (organization_id, department_id, director_assignment_id, status, created_at),
  CONSTRAINT fk_department_report_department FOREIGN KEY (organization_id, department_id)
    REFERENCES departments(organization_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT fk_department_report_assignment FOREIGN KEY (organization_id, department_id, director_assignment_id)
    REFERENCES department_agent_assignments(organization_id, department_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT fk_department_report_project FOREIGN KEY (organization_id, source_project_id)
    REFERENCES projects(organization_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT fk_department_report_creator FOREIGN KEY (created_by_user_id)
    REFERENCES users(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT fk_department_report_publisher FOREIGN KEY (published_by_user_id)
    REFERENCES users(id) ON DELETE RESTRICT ON UPDATE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS department_collaboration_requests (
  id                            CHAR(36) NOT NULL,
  organization_id               VARCHAR(64) NOT NULL,
  source_department_id          CHAR(36) NOT NULL,
  source_director_assignment_id CHAR(36) NOT NULL,
  target_department_id          CHAR(36) NOT NULL,
  title                         VARCHAR(180) NOT NULL,
  justification                 VARCHAR(3000) NOT NULL,
  requested_scope               VARCHAR(5000) NOT NULL,
  status                        ENUM('pending','approved','rejected','cancelled') NOT NULL DEFAULT 'pending',
  decision_note                 VARCHAR(3000) NOT NULL DEFAULT '',
  created_by_user_id            BIGINT UNSIGNED NOT NULL,
  reviewed_by_user_id           BIGINT UNSIGNED NULL,
  created_at                    BIGINT UNSIGNED NOT NULL,
  updated_at                    BIGINT UNSIGNED NOT NULL,
  reviewed_at                   BIGINT UNSIGNED NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uq_department_collaboration_org_id (organization_id, id),
  KEY idx_department_collaboration_dgo (organization_id, status, created_at),
  KEY idx_department_collaboration_source (organization_id, source_department_id, source_director_assignment_id, status, created_at),
  KEY idx_department_collaboration_target (organization_id, target_department_id, status, created_at),
  CONSTRAINT fk_collaboration_source_department FOREIGN KEY (organization_id, source_department_id)
    REFERENCES departments(organization_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT fk_collaboration_target_department FOREIGN KEY (organization_id, target_department_id)
    REFERENCES departments(organization_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT fk_collaboration_source_director FOREIGN KEY (organization_id, source_department_id, source_director_assignment_id)
    REFERENCES department_agent_assignments(organization_id, department_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT fk_collaboration_creator FOREIGN KEY (created_by_user_id)
    REFERENCES users(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT fk_collaboration_reviewer FOREIGN KEY (reviewed_by_user_id)
    REFERENCES users(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT chk_collaboration_distinct_departments CHECK (source_department_id <> target_department_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS department_collaboration_responses (
  id                            CHAR(36) NOT NULL,
  organization_id               VARCHAR(64) NOT NULL,
  request_id                    CHAR(36) NOT NULL,
  target_department_id          CHAR(36) NOT NULL,
  receiver_director_assignment_id CHAR(36) NOT NULL,
  decision                      ENUM('accepted','rejected') NOT NULL,
  note                          VARCHAR(3000) NOT NULL DEFAULT '',
  created_by_user_id            BIGINT UNSIGNED NOT NULL,
  created_at                    BIGINT UNSIGNED NOT NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uq_department_collaboration_response_request (organization_id, request_id),
  KEY idx_department_collaboration_responses_target (organization_id, target_department_id, created_at),
  CONSTRAINT fk_collaboration_response_request FOREIGN KEY (organization_id, request_id)
    REFERENCES department_collaboration_requests(organization_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT fk_collaboration_response_target FOREIGN KEY (organization_id, target_department_id)
    REFERENCES departments(organization_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT fk_collaboration_response_director FOREIGN KEY (organization_id, target_department_id, receiver_director_assignment_id)
    REFERENCES department_agent_assignments(organization_id, department_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT fk_collaboration_response_creator FOREIGN KEY (created_by_user_id)
    REFERENCES users(id) ON DELETE RESTRICT ON UPDATE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;


-- Proyectos conjuntos interdepartamentales: ciclo gobernado y aprobaciones versionadas.
CREATE TABLE IF NOT EXISTS department_collaboration_projects (
  id CHAR(36) NOT NULL,
  organization_id VARCHAR(64) NOT NULL,
  request_id CHAR(36) NOT NULL,
  project_id CHAR(36) NOT NULL,
  source_department_id CHAR(36) NOT NULL,
  source_director_assignment_id CHAR(36) NOT NULL,
  target_department_id CHAR(36) NOT NULL,
  target_director_assignment_id CHAR(36) NOT NULL,
  status ENUM('draft','source_approved','target_approved','dgo_approved','ready','running','completed','rejected','blocked','cancelled') NOT NULL DEFAULT 'draft',
  plan_version INT UNSIGNED NOT NULL DEFAULT 1,
  plan_json JSON NOT NULL,
  created_by_user_id BIGINT UNSIGNED NOT NULL,
  created_at BIGINT UNSIGNED NOT NULL,
  updated_at BIGINT UNSIGNED NOT NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uq_collab_project_request (organization_id, request_id),
  UNIQUE KEY uq_collab_project_project (organization_id, project_id),
  UNIQUE KEY uq_collaboration_projects_org_id (organization_id, id),
  KEY idx_collab_projects_status (organization_id, status, updated_at),
  CONSTRAINT fk_collab_project_request FOREIGN KEY (organization_id, request_id)
    REFERENCES department_collaboration_requests(organization_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT fk_collab_project_project FOREIGN KEY (organization_id, project_id)
    REFERENCES projects(organization_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT fk_collab_project_source_dept FOREIGN KEY (organization_id, source_department_id)
    REFERENCES departments(organization_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT fk_collab_project_source_head FOREIGN KEY (organization_id, source_department_id, source_director_assignment_id)
    REFERENCES department_agent_assignments(organization_id, department_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT fk_collab_project_target_dept FOREIGN KEY (organization_id, target_department_id)
    REFERENCES departments(organization_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT fk_collab_project_target_head FOREIGN KEY (organization_id, target_department_id, target_director_assignment_id)
    REFERENCES department_agent_assignments(organization_id, department_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT fk_collab_project_creator FOREIGN KEY (created_by_user_id)
    REFERENCES users(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT chk_collab_project_version CHECK (plan_version >= 1)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS department_collaboration_project_approvals (
  id CHAR(36) NOT NULL,
  organization_id VARCHAR(64) NOT NULL,
  collaboration_project_id CHAR(36) NOT NULL,
  stage ENUM('source','target','dgo') NOT NULL,
  plan_version INT UNSIGNED NOT NULL,
  decision ENUM('approved','rejected') NOT NULL,
  actor_user_id BIGINT UNSIGNED NOT NULL,
  note VARCHAR(3000) NOT NULL DEFAULT '',
  created_at BIGINT UNSIGNED NOT NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uq_collab_project_approval (organization_id, collaboration_project_id, stage, plan_version),
  KEY idx_collab_project_approvals (organization_id, collaboration_project_id, plan_version),
  CONSTRAINT fk_collab_approval_project FOREIGN KEY (organization_id, collaboration_project_id)
    REFERENCES department_collaboration_projects(organization_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT fk_collab_approval_actor FOREIGN KEY (actor_user_id)
    REFERENCES users(id) ON DELETE RESTRICT ON UPDATE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS department_collaboration_project_tasks (
  id CHAR(36) NOT NULL,
  organization_id VARCHAR(64) NOT NULL,
  collaboration_project_id CHAR(36) NOT NULL,
  task_id CHAR(36) NOT NULL,
  department_id CHAR(36) NOT NULL,
  director_assignment_id CHAR(36) NOT NULL,
  created_at BIGINT UNSIGNED NOT NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uq_collab_project_task (organization_id, task_id),
  KEY idx_collab_project_task_scope (organization_id, collaboration_project_id, department_id),
  CONSTRAINT fk_collab_task_project FOREIGN KEY (organization_id, collaboration_project_id)
    REFERENCES department_collaboration_projects(organization_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT fk_collab_task_department FOREIGN KEY (organization_id, department_id)
    REFERENCES departments(organization_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT fk_collab_task_director FOREIGN KEY (organization_id, department_id, director_assignment_id)
    REFERENCES department_agent_assignments(organization_id, department_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT fk_collab_task_task FOREIGN KEY (task_id) REFERENCES tasks(id) ON DELETE RESTRICT ON UPDATE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS schema_migrations (
  version          VARCHAR(120) NOT NULL,
  name             VARCHAR(255) NOT NULL,
  checksum_sha256  CHAR(64) NOT NULL,
  applied_at       BIGINT UNSIGNED NOT NULL,
  PRIMARY KEY (version)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ============================================================================
-- 6. PROVISIONAMIENTO DE CUENTAS MARIADB CON EXIGENCIA M_TLS / X.509 (H-01 / H-08)
-- ============================================================================

-- Provisionamiento de cuentas y saneamiento de privilegios.
-- 1. nexora_app_m0: Aplicación web Express (sin acceso a procedimientos SYSTEM)
CREATE USER IF NOT EXISTS 'nexora_app_m0'@'%' IDENTIFIED BY 'CHANGE_ME_SECURE_APP_PASSWORD'
  REQUIRE SSL;

-- 2. nexora_sys_worker_m0: Daemon system con exigencia estricta de certificado X.509 mTLS
CREATE USER IF NOT EXISTS 'nexora_sys_worker_m0'@'%' IDENTIFIED BY 'CHANGE_ME_SYS_WORKER_PASSWORD'
  REQUIRE ISSUER '/C=US/ST=State/L=City/O=MarketAI/CN=NexoraEnterpriseCA'
  AND SUBJECT '/C=US/ST=State/L=City/O=MarketAI/CN=nexora-sys-worker-daemon';

-- 3. nexora_etl_migrator_m0: Cuenta exclusiva para migración ETL desde SQLite
CREATE USER IF NOT EXISTS 'nexora_etl_migrator_m0'@'LOCALHOST' IDENTIFIED BY 'CHANGE_ME_ETL_PASSWORD'
  REQUIRE SSL;

-- 4. nexora_sec_admin_m0: Administración de seguridad y auditoría
CREATE USER IF NOT EXISTS 'nexora_sec_admin_m0'@'LOCALHOST' IDENTIFIED BY 'CHANGE_ME_SEC_ADMIN_PASSWORD'
  REQUIRE SSL;


-- Revocar privilegios globales después de garantizar que las cuentas existan.
REVOKE ALL PRIVILEGES, GRANT OPTION FROM 'nexora_app_m0'@'%';
REVOKE ALL PRIVILEGES, GRANT OPTION FROM 'nexora_sys_worker_m0'@'%';
REVOKE ALL PRIVILEGES, GRANT OPTION FROM 'nexora_etl_migrator_m0'@'LOCALHOST';
REVOKE ALL PRIVILEGES, GRANT OPTION FROM 'nexora_sec_admin_m0'@'LOCALHOST';

-- Consultas de verificación de privilegios efectivos (SHOW GRANTS)
-- SHOW GRANTS FOR 'nexora_app_m0'@'%';
-- SHOW GRANTS FOR 'nexora_sys_worker_m0'@'%';

