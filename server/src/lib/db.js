import { DatabaseSync } from 'node:sqlite'
import { config } from '../config.js'
import { createSqliteAdapterFromDb } from '../persistence/adapter.js'
import { C1_MIGRATIONS, runMigrations } from '../persistence/migrations.js'

export const db = new DatabaseSync(config.dbFile)

db.exec('PRAGMA journal_mode = WAL')
db.exec('PRAGMA foreign_keys = ON')
// WAL permite leer mientras se escribe, pero un solo escritor a la vez: el
// servidor registra cada pedido y cualquier script que toque la misma base
// chocaba contra el candado y moría con "database is locked".
db.exec('PRAGMA busy_timeout = 5000')

db.exec(`
CREATE TABLE IF NOT EXISTS users (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  email         TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  created_at    INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS sessions (
  id         TEXT PRIMARY KEY,
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS providers (
  id          TEXT PRIMARY KEY,
  name        TEXT NOT NULL,
  base_url    TEXT NOT NULL,
  signup_url  TEXT,
  docs_url    TEXT,
  style       TEXT NOT NULL DEFAULT 'openai',
  needs_key   INTEGER NOT NULL DEFAULT 1,
  auth_header TEXT NOT NULL DEFAULT 'bearer',
  notes       TEXT,
  enabled     INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE IF NOT EXISTS models (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  provider_id     TEXT NOT NULL REFERENCES providers(id) ON DELETE CASCADE,
  model_id        TEXT NOT NULL,
  label           TEXT,
  context_length  INTEGER,
  rpm             INTEGER,
  requests_per_day INTEGER,
  tokens_per_day  INTEGER,
  requires_signup INTEGER NOT NULL DEFAULT 1,
  free_tier       INTEGER,
  verified_at     INTEGER,
  UNIQUE (provider_id, model_id)
);

CREATE TABLE IF NOT EXISTS provider_keys (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  provider_id TEXT NOT NULL REFERENCES providers(id) ON DELETE CASCADE,
  secret_enc TEXT NOT NULL,
  secret_iv  TEXT NOT NULL,
  secret_tag TEXT NOT NULL,
  label      TEXT,
  created_at INTEGER NOT NULL,
  UNIQUE (user_id, provider_id)
);

CREATE TABLE IF NOT EXISTS api_tokens (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE,
  prefix     TEXT NOT NULL,
  name       TEXT,
  created_at INTEGER NOT NULL,
  last_used_at INTEGER
);

CREATE TABLE IF NOT EXISTS request_log (
  id                INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id           INTEGER REFERENCES users(id) ON DELETE SET NULL,
  provider_id       TEXT,
  model             TEXT,
  status            TEXT NOT NULL,
  http_status       INTEGER,
  latency_ms        INTEGER,
  prompt_tokens     INTEGER,
  completion_tokens INTEGER,
  error             TEXT,
  created_at        INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS conversations (
  id         TEXT PRIMARY KEY,
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title      TEXT,
  model      TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS messages (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  role            TEXT NOT NULL,
  content         TEXT NOT NULL,
  created_at      INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_log_user_time ON request_log (user_id, created_at);
CREATE INDEX IF NOT EXISTS idx_log_provider  ON request_log (provider_id, created_at);
CREATE INDEX IF NOT EXISTS idx_msg_conv      ON messages (conversation_id);

CREATE TABLE IF NOT EXISTS agents (
  id                TEXT PRIMARY KEY,
  user_id           INTEGER REFERENCES users(id) ON DELETE CASCADE,
  name              TEXT NOT NULL,
  role              TEXT NOT NULL,
  description       TEXT,
  system_prompt     TEXT NOT NULL,
  route_profile     TEXT NOT NULL DEFAULT 'balanced',
  preferred_model   TEXT NOT NULL DEFAULT 'auto',
  max_tokens        INTEGER NOT NULL DEFAULT 2048,
  temperature       REAL NOT NULL DEFAULT 0.3,
  max_retries       INTEGER NOT NULL DEFAULT 2,
  capabilities_json TEXT,
  enabled           INTEGER NOT NULL DEFAULT 1,
  source            TEXT NOT NULL DEFAULT 'builtin',
  customized        INTEGER NOT NULL DEFAULT 0,
  created_at        INTEGER NOT NULL,
  updated_at        INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS projects (
  id              TEXT PRIMARY KEY,
  user_id         INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name            TEXT NOT NULL,
  objective       TEXT NOT NULL,
  context_text    TEXT,
  status          TEXT NOT NULL DEFAULT 'active',
  default_model   TEXT,
  default_profile TEXT,
  created_at      INTEGER NOT NULL,
  updated_at      INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS tasks (
  id                TEXT PRIMARY KEY,
  project_id        TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  user_id           INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  parent_task_id    TEXT REFERENCES tasks(id) ON DELETE CASCADE,
  seq               INTEGER NOT NULL DEFAULT 0,
  title             TEXT NOT NULL,
  description       TEXT NOT NULL,
  assigned_agent_id TEXT REFERENCES agents(id) ON DELETE SET NULL,
  depends_on_json   TEXT,
  priority          TEXT NOT NULL DEFAULT 'normal',
  status            TEXT NOT NULL DEFAULT 'pending',
  route_profile     TEXT,
  model             TEXT,
  max_retries       INTEGER NOT NULL DEFAULT 2,
  result_summary    TEXT,
  error             TEXT,
  created_at        INTEGER NOT NULL,
  updated_at        INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS executions (
  id                   TEXT PRIMARY KEY,
  project_id           TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  task_id              TEXT REFERENCES tasks(id) ON DELETE SET NULL,
  user_id              INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  coordinator_agent_id TEXT NOT NULL DEFAULT 'coordinator',
  mode                 TEXT NOT NULL DEFAULT 'orchestrated',
  status               TEXT NOT NULL DEFAULT 'queued',
  plan_json            TEXT,
  final_output         TEXT,
  error                TEXT,
  attempts             INTEGER NOT NULL DEFAULT 0,
  total_steps          INTEGER NOT NULL DEFAULT 0,
  completed_steps      INTEGER NOT NULL DEFAULT 0,
  failed_steps         INTEGER NOT NULL DEFAULT 0,
  started_at           INTEGER,
  finished_at          INTEGER,
  created_at           INTEGER NOT NULL,
  updated_at           INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS execution_steps (
  id                TEXT PRIMARY KEY,
  execution_id      TEXT NOT NULL REFERENCES executions(id) ON DELETE CASCADE,
  task_id           TEXT REFERENCES tasks(id) ON DELETE SET NULL,
  step_index        INTEGER NOT NULL,
  phase             TEXT NOT NULL,
  agent_id          TEXT NOT NULL,
  status            TEXT NOT NULL DEFAULT 'pending',
  attempt           INTEGER NOT NULL DEFAULT 0,
  max_attempts      INTEGER NOT NULL DEFAULT 1,
  input_json        TEXT,
  output_text       TEXT,
  reasoning         TEXT,
  provider_id       TEXT,
  model_id          TEXT,
  route_profile     TEXT,
  route_reason      TEXT,
  cost_tier         TEXT,
  latency_ms        INTEGER,
  prompt_tokens     INTEGER,
  completion_tokens INTEGER,
  attempts_json     TEXT,
  error             TEXT,
  started_at        INTEGER,
  finished_at       INTEGER,
  created_at        INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS artifacts (
  id            TEXT PRIMARY KEY,
  project_id    TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  task_id       TEXT REFERENCES tasks(id) ON DELETE CASCADE,
  execution_id  TEXT REFERENCES executions(id) ON DELETE CASCADE,
  step_id       TEXT REFERENCES execution_steps(id) ON DELETE CASCADE,
  agent_id      TEXT,
  kind          TEXT NOT NULL,
  title         TEXT NOT NULL,
  mime_type     TEXT NOT NULL DEFAULT 'text/markdown',
  content       TEXT NOT NULL,
  metadata_json TEXT,
  created_at    INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_projects_user ON projects (user_id, updated_at);
CREATE INDEX IF NOT EXISTS idx_tasks_project ON tasks (project_id, seq, created_at);
CREATE INDEX IF NOT EXISTS idx_tasks_parent  ON tasks (parent_task_id, seq);
CREATE INDEX IF NOT EXISTS idx_exec_task     ON executions (task_id, created_at);
CREATE INDEX IF NOT EXISTS idx_exec_project  ON executions (project_id, created_at);
CREATE INDEX IF NOT EXISTS idx_steps_exec    ON execution_steps (execution_id, step_index);
CREATE INDEX IF NOT EXISTS idx_artifacts_exec ON artifacts (execution_id, created_at);

CREATE TABLE IF NOT EXISTS tool_executions (
  id             TEXT PRIMARY KEY,
  user_id        INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  project_id     TEXT REFERENCES projects(id) ON DELETE CASCADE,
  task_id        TEXT REFERENCES tasks(id) ON DELETE SET NULL,
  execution_id   TEXT REFERENCES executions(id) ON DELETE CASCADE,
  step_id        TEXT REFERENCES execution_steps(id) ON DELETE CASCADE,
  agent_id       TEXT,
  tool_name      TEXT NOT NULL,
  category       TEXT NOT NULL,
  args_json      TEXT,
  workspace_path TEXT,
  risk_level     TEXT NOT NULL DEFAULT 'safe',
  status         TEXT NOT NULL DEFAULT 'completed',
  approval_id    TEXT,
  output_json    TEXT,
  stdout         TEXT,
  stderr         TEXT,
  exit_code      INTEGER,
  error          TEXT,
  duration_ms    INTEGER,
  created_at     INTEGER NOT NULL,
  updated_at     INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS approvals (
  id                TEXT PRIMARY KEY,
  user_id           INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  project_id        TEXT REFERENCES projects(id) ON DELETE CASCADE,
  task_id           TEXT REFERENCES tasks(id) ON DELETE SET NULL,
  execution_id      TEXT REFERENCES executions(id) ON DELETE CASCADE,
  step_id           TEXT REFERENCES execution_steps(id) ON DELETE CASCADE,
  tool_execution_id TEXT,
  agent_id          TEXT,
  tool_name         TEXT NOT NULL,
  category          TEXT NOT NULL,
  risk_level        TEXT NOT NULL DEFAULT 'sensitive',
  title             TEXT NOT NULL,
  summary           TEXT NOT NULL,
  payload_json      TEXT NOT NULL,
  status            TEXT NOT NULL DEFAULT 'pending',
  decision_note     TEXT,
  decided_by        INTEGER REFERENCES users(id) ON DELETE SET NULL,
  decided_at        INTEGER,
  consumed_at       INTEGER,
  created_at        INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS integrations_state (
  id            TEXT PRIMARY KEY,
  user_id       INTEGER REFERENCES users(id) ON DELETE CASCADE,
  kind          TEXT NOT NULL,
  name          TEXT NOT NULL,
  source        TEXT NOT NULL DEFAULT 'imported',
  source_path   TEXT,
  description   TEXT,
  content       TEXT,
  metadata_json TEXT,
  enabled       INTEGER NOT NULL DEFAULT 1,
  created_at    INTEGER NOT NULL,
  updated_at    INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_tool_exec_user ON tool_executions (user_id, created_at);
CREATE INDEX IF NOT EXISTS idx_tool_exec_run  ON tool_executions (execution_id, created_at);
CREATE INDEX IF NOT EXISTS idx_approvals_user ON approvals (user_id, status, created_at);
CREATE INDEX IF NOT EXISTS idx_approvals_exec ON approvals (execution_id, status);
CREATE INDEX IF NOT EXISTS idx_integrations_kind ON integrations_state (kind, user_id);
`)

// Columnas agregadas después del esquema original: sqlite no tiene
// "ADD COLUMN IF NOT EXISTS", así que se prueba y se ignora el error.
for (const [table, column, decl] of [
  ['models', 'free_tier', 'INTEGER'],
  ['models', 'supports_chat', 'INTEGER'],
  ['models', 'supports_tools', 'INTEGER'],
  ['models', 'supports_reasoning', 'INTEGER'],
  ['models', 'supports_vision', 'INTEGER'],
  ['models', 'supports_json', 'INTEGER'],
  ['models', 'source', "TEXT NOT NULL DEFAULT 'builtin'"],
  ['models', 'cost_tier', 'TEXT'],
  ['models', 'quality_tier', 'INTEGER'],
  ['models', 'input_modalities', 'TEXT'],
  ['models', 'output_modalities', 'TEXT'],
  ['models', 'pricing_json', 'TEXT'],
  ['providers', 'keyless_chat', 'INTEGER NOT NULL DEFAULT 0'],
  ['providers', 'source', "TEXT NOT NULL DEFAULT 'builtin'"],
  ['providers', 'cost_tier', "TEXT NOT NULL DEFAULT 'unknown'"],
  ['providers', 'rpm', 'INTEGER'],
  ['providers', 'requests_per_day', 'INTEGER'],
  ['providers', 'tokens_per_day', 'INTEGER'],
  ['conversations', 'system_prompt', 'TEXT'],
  ['conversations', 'route_profile', 'TEXT'],
  ['conversations', 'max_tokens', 'INTEGER'],
  ['messages', 'reasoning', 'TEXT'],
  ['messages', 'provider_id', 'TEXT'],
  ['messages', 'model_id', 'TEXT'],
  ['messages', 'metadata_json', 'TEXT'],
  ['projects', 'mode', "TEXT NOT NULL DEFAULT 'auto'"],
  ['projects', 'plan_status', "TEXT NOT NULL DEFAULT 'none'"],
  ['projects', 'plan_summary', 'TEXT'],
  ['projects', 'plan_scope', 'TEXT'],
  ['projects', 'plan_decisions_json', 'TEXT'],
  ['projects', 'approved_at', 'INTEGER'],
  ['projects', 'workspace_path', 'TEXT'],
  ['projects', 'workspace_policy_json', 'TEXT'],
  ['tasks', 'routing_decision_json', 'TEXT'],
  ['executions', 'parent_execution_id', 'TEXT'],
  ['agents', 'tools_enabled', 'INTEGER NOT NULL DEFAULT 1'],
  ['agents', 'allowed_tools_json', 'TEXT'],
  ['execution_steps', 'tool_calls_json', 'TEXT'],
  ['approvals', 'consumed_at', 'INTEGER'],
]) {
  try { db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${decl}`) }
  catch (err) { if (!/duplicate column/i.test(err.message)) throw err }
}

// Migrate legacy executions table where task_id was NOT NULL so project-level executions can use NULL task_id
const execTaskCol = db.prepare("PRAGMA table_info(executions)").all().find((c) => c.name === 'task_id')
if (execTaskCol && execTaskCol.notnull === 1) {
  db.exec('PRAGMA foreign_keys = OFF')
  db.exec('BEGIN')
  try {
    db.exec(`
      CREATE TABLE executions_migrated (
        id                   TEXT PRIMARY KEY,
        project_id           TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        task_id              TEXT REFERENCES tasks(id) ON DELETE SET NULL,
        user_id              INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        coordinator_agent_id TEXT NOT NULL DEFAULT 'coordinator',
        mode                 TEXT NOT NULL DEFAULT 'orchestrated',
        status               TEXT NOT NULL DEFAULT 'queued',
        plan_json            TEXT,
        final_output         TEXT,
        error                TEXT,
        attempts             INTEGER NOT NULL DEFAULT 0,
        total_steps          INTEGER NOT NULL DEFAULT 0,
        completed_steps      INTEGER NOT NULL DEFAULT 0,
        failed_steps         INTEGER NOT NULL DEFAULT 0,
        started_at           INTEGER,
        finished_at          INTEGER,
        created_at           INTEGER NOT NULL,
        updated_at           INTEGER NOT NULL,
        parent_execution_id  TEXT
      );
      INSERT INTO executions_migrated (
        id, project_id, task_id, user_id, coordinator_agent_id, mode, status,
        plan_json, final_output, error, attempts, total_steps, completed_steps, failed_steps,
        started_at, finished_at, created_at, updated_at, parent_execution_id
      )
      SELECT id, project_id, task_id, user_id, coordinator_agent_id, mode, status,
        plan_json, final_output, error, attempts, total_steps, completed_steps, failed_steps,
        started_at, finished_at, created_at, updated_at, parent_execution_id
      FROM executions;
      DROP TABLE executions;
      ALTER TABLE executions_migrated RENAME TO executions;
      CREATE INDEX IF NOT EXISTS idx_exec_task ON executions (task_id, created_at);
      CREATE INDEX IF NOT EXISTS idx_exec_project ON executions (project_id, created_at);
    `)
    db.exec('COMMIT')
  } catch (err) {
    db.exec('ROLLBACK')
    throw err
  } finally {
    db.exec('PRAGMA foreign_keys = ON')
  }
}

export const dbAdapter = createSqliteAdapterFromDb(db)
runMigrations(dbAdapter, C1_MIGRATIONS)
