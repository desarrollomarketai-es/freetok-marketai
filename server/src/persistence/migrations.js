function addColumnIfMissing(adapter, table, column, declaration) {
  const cols = adapter.query(`PRAGMA table_info(${table})`)
  if (cols.some((c) => c.name === column)) return false
  adapter.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${declaration}`)
  return true
}

export const C1_MIGRATIONS = [
  {
    version: '001_c1_roles_and_agent_memory',
    name: 'Operational user roles and agent memory scope configuration',
    up(adapter) {
      addColumnIfMissing(adapter, 'users', 'role', "TEXT NOT NULL DEFAULT 'owner'")
      addColumnIfMissing(adapter, 'agents', 'memory_scope_json', 'TEXT')
      addColumnIfMissing(adapter, 'agents', 'max_memory_items', 'INTEGER NOT NULL DEFAULT 6')
    },
  },
  {
    version: '002_c1_memory_engine',
    name: 'Central persistent memory engine with provenance, confidence, retention, history and FTS5',
    up(adapter) {
      adapter.exec(`
        CREATE TABLE IF NOT EXISTS memory_entries (
          id                   TEXT PRIMARY KEY,
          user_id              INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          project_id           TEXT REFERENCES projects(id) ON DELETE SET NULL,
          task_id              TEXT REFERENCES tasks(id) ON DELETE SET NULL,
          agent_id             TEXT,
          execution_id         TEXT REFERENCES executions(id) ON DELETE SET NULL,
          scope                TEXT NOT NULL DEFAULT 'global',
          lifecycle            TEXT NOT NULL DEFAULT 'working',
          title                TEXT NOT NULL,
          content              TEXT NOT NULL,
          tags_json            TEXT,
          source_type          TEXT NOT NULL DEFAULT 'user',
          source_ref           TEXT,
          confidence           REAL NOT NULL DEFAULT 0.85,
          retention_policy     TEXT NOT NULL DEFAULT 'indefinite',
          expires_at           INTEGER,
          superseded_by        TEXT REFERENCES memory_entries(id) ON DELETE SET NULL,
          metadata_json        TEXT,
          created_by_user_id   INTEGER REFERENCES users(id) ON DELETE SET NULL,
          created_by_agent_id  TEXT,
          updated_by_user_id   INTEGER REFERENCES users(id) ON DELETE SET NULL,
          updated_by_agent_id  TEXT,
          access_count         INTEGER NOT NULL DEFAULT 0,
          last_accessed_at     INTEGER,
          created_at           INTEGER NOT NULL,
          updated_at           INTEGER NOT NULL
        );

        CREATE INDEX IF NOT EXISTS idx_memory_user_life_scope
          ON memory_entries (user_id, lifecycle, scope, updated_at DESC);
        CREATE INDEX IF NOT EXISTS idx_memory_project
          ON memory_entries (user_id, project_id, lifecycle, updated_at DESC);
        CREATE INDEX IF NOT EXISTS idx_memory_agent
          ON memory_entries (user_id, agent_id, lifecycle, updated_at DESC);
        CREATE INDEX IF NOT EXISTS idx_memory_expires
          ON memory_entries (expires_at);

        CREATE TABLE IF NOT EXISTS memory_history (
          id             TEXT PRIMARY KEY,
          memory_id      TEXT NOT NULL REFERENCES memory_entries(id) ON DELETE CASCADE,
          user_id        INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          action         TEXT NOT NULL,
          actor_type     TEXT NOT NULL,
          actor_id       TEXT,
          reason         TEXT,
          previous_json  TEXT,
          next_json      TEXT,
          created_at     INTEGER NOT NULL
        );

        CREATE INDEX IF NOT EXISTS idx_memory_history_mem
          ON memory_history (memory_id, created_at DESC);
      `)

      if (adapter.supportsFts5()) {
        adapter.exec(`
          CREATE VIRTUAL TABLE IF NOT EXISTS memory_fts USING fts5(
            memory_id UNINDEXED,
            title,
            content,
            tags_text
          );
        `)
      }
    },
  },
  {
    version: '003_c1_audit_and_org_isolation',
    name: 'Audit immutability, traceable soft-delete, orphan history preservation, and organizational isolation',
    up(adapter) {
      // 1. Organizational isolation + soft-deactivation columns on users (accounts are deactivated, never physically purged)
      addColumnIfMissing(adapter, 'users', 'organization_id', "TEXT NOT NULL DEFAULT 'marketai'")
      addColumnIfMissing(adapter, 'users', 'status', "TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'disabled'))")
      addColumnIfMissing(adapter, 'users', 'disabled_at', 'INTEGER')
      addColumnIfMissing(adapter, 'users', 'disabled_by_user_id', 'INTEGER')

      // 2. Token scope preparation for API tokens (consumed in Etapa 2)
      addColumnIfMissing(adapter, 'api_tokens', 'scopes_json', 'TEXT')

      // 3. Organizational ownership and traceable soft-delete columns on memory_entries
      addColumnIfMissing(adapter, 'memory_entries', 'organization_id', "TEXT NOT NULL DEFAULT 'marketai'")
      addColumnIfMissing(adapter, 'memory_entries', 'deleted_at', 'INTEGER')
      addColumnIfMissing(adapter, 'memory_entries', 'deleted_by_user_id', 'INTEGER')

      adapter.exec(`
        UPDATE memory_entries
        SET organization_id = COALESCE(
          (SELECT u.organization_id FROM users u WHERE u.id = memory_entries.user_id),
          organization_id
        )
        WHERE EXISTS (SELECT 1 FROM users u WHERE u.id = memory_entries.user_id);

        CREATE INDEX IF NOT EXISTS idx_memory_org_scope
          ON memory_entries (organization_id, deleted_at, scope, lifecycle, updated_at DESC);
      `)

      // 4. Rebuild memory_history cleanly with PRAGMA foreign_keys = ON intact.
      // NOTE: Rebuilding memory_history is strictly an exceptional DDL schema-migration operation
      // to evolve constraints/columns, never a normal mechanism to alter or purge audit logs.
      // user_id is stored as an immutable historical attribute (no ON DELETE SET NULL / CASCADE FK),
      // so account deactivation or external SQL user removal never mutates historical audit rows;
      // referential integrity for all new events is enforced at INSERT time by trg_memory_history_strict_insert
      // and MemoryRepository.insertHistory.
      adapter.exec(`
        CREATE TABLE memory_history_v3 (
          id                    TEXT PRIMARY KEY,
          memory_id             TEXT REFERENCES memory_entries(id) ON DELETE RESTRICT,
          original_memory_id    TEXT NOT NULL,
          user_id               INTEGER,
          organization_id       TEXT,
          classification_status TEXT NOT NULL DEFAULT 'classified'
                                  CHECK (classification_status IN ('classified', 'pending_classification')),
          action                TEXT NOT NULL,
          actor_type            TEXT NOT NULL
                                  CHECK (actor_type IN ('user', 'agent', 'coordinator', 'system')),
          actor_id              TEXT,
          actor_email           TEXT,
          reason                TEXT,
          previous_json         TEXT,
          next_json             TEXT,
          created_at            INTEGER NOT NULL,
          CHECK (
            (
              classification_status = 'classified'
              AND memory_id IS NOT NULL
              AND original_memory_id = memory_id
              AND organization_id IS NOT NULL
              AND TRIM(organization_id) <> ''
            )
            OR classification_status = 'pending_classification'
          )
        );

        INSERT INTO memory_history_v3 (
          id, memory_id, original_memory_id, user_id, organization_id,
          classification_status, action, actor_type, actor_id, actor_email,
          reason, previous_json, next_json, created_at
        )
        SELECT
          h.id,
          CASE WHEN m.id IS NOT NULL THEN h.memory_id ELSE NULL END,
          h.memory_id,
          h.user_id,
          COALESCE(NULLIF(TRIM(m.organization_id), ''), NULLIF(TRIM(u.organization_id), '')),
          CASE
            WHEN m.id IS NOT NULL AND COALESCE(NULLIF(TRIM(m.organization_id), ''), NULLIF(TRIM(u.organization_id), '')) IS NOT NULL
              THEN 'classified'
            ELSE 'pending_classification'
          END,
          h.action,
          CASE
            WHEN LOWER(TRIM(COALESCE(h.actor_type, ''))) IN ('user', 'agent', 'coordinator', 'system')
              THEN LOWER(TRIM(h.actor_type))
            ELSE 'system'
          END,
          h.actor_id,
          u.email,
          h.reason,
          h.previous_json,
          h.next_json,
          h.created_at
        FROM memory_history h
        LEFT JOIN memory_entries m ON m.id = h.memory_id
        LEFT JOIN users u ON u.id = h.user_id;

        DROP TABLE memory_history;
        ALTER TABLE memory_history_v3 RENAME TO memory_history;

        CREATE INDEX IF NOT EXISTS idx_memory_history_mem
          ON memory_history (memory_id, created_at DESC);
        CREATE INDEX IF NOT EXISTS idx_memory_history_org
          ON memory_history (organization_id, classification_status, created_at DESC);
        CREATE INDEX IF NOT EXISTS idx_memory_history_orig_mem
          ON memory_history (original_memory_id, created_at DESC);

        CREATE TRIGGER trg_memory_history_strict_insert
        BEFORE INSERT ON memory_history
        BEGIN
          SELECT CASE
            WHEN NEW.classification_status <> 'classified'
              THEN RAISE(ABORT, 'New memory_history events must be classified')
            WHEN NEW.memory_id IS NULL OR NEW.original_memory_id <> NEW.memory_id
              THEN RAISE(ABORT, 'New memory_history events require a valid matching memory_id')
            WHEN NEW.organization_id IS NULL OR TRIM(NEW.organization_id) = ''
              THEN RAISE(ABORT, 'New memory_history events require organization_id')
            WHEN NEW.actor_type NOT IN ('user', 'agent', 'coordinator', 'system')
              THEN RAISE(ABORT, 'Invalid memory_history actor_type')
            WHEN NEW.actor_id IS NULL OR TRIM(NEW.actor_id) = ''
              THEN RAISE(ABORT, 'New memory_history events require actor_id')
            WHEN NOT EXISTS (
              SELECT 1 FROM memory_entries m
              WHERE m.id = NEW.memory_id
                AND m.organization_id = NEW.organization_id
            )
              THEN RAISE(ABORT, 'memory_history entry must reference an existing memory_entries row in the same organization')
            WHEN NEW.actor_type = 'user' AND (
              NEW.user_id IS NULL
              OR NOT EXISTS (
                SELECT 1 FROM users u
                WHERE u.id = NEW.user_id
                  AND u.organization_id = NEW.organization_id
                  AND u.status = 'active'
              )
            )
              THEN RAISE(ABORT, 'memory_history user event user_id must belong to an active user in the same organization')
            WHEN NEW.actor_type IN ('agent', 'coordinator') AND (
              NEW.user_id IS NULL
              OR NOT EXISTS (
                SELECT 1 FROM users u
                WHERE u.id = NEW.user_id
                  AND u.organization_id = NEW.organization_id
              )
            )
              THEN RAISE(ABORT, 'memory_history event user_id must belong to an existing user in the same organization')
            WHEN NEW.actor_type = 'system' AND NEW.user_id IS NOT NULL AND NOT EXISTS (
              SELECT 1 FROM users u
              WHERE u.id = NEW.user_id
                AND u.organization_id = NEW.organization_id
            )
              THEN RAISE(ABORT, 'memory_history system event user_id must belong to the same organization')
          END;
        END;

        CREATE TRIGGER trg_memory_history_no_update
        BEFORE UPDATE ON memory_history
        BEGIN
          SELECT RAISE(ABORT, 'memory_history is immutable and cannot be updated');
        END;

        CREATE TRIGGER trg_memory_history_no_delete
        BEFORE DELETE ON memory_history
        BEGIN
          SELECT RAISE(ABORT, 'memory_history is immutable and cannot be deleted');
        END;
      `)
    },
  },
  {
    version: '004_c1_organizational_structure',
    name: 'Organizations, departments and organization-scoped agent assignments',
    up(adapter) {
      adapter.exec(`
        CREATE TABLE IF NOT EXISTS organizations (
          id TEXT PRIMARY KEY,
          name TEXT NOT NULL,
          status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'disabled')),
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL
        );

        INSERT OR IGNORE INTO organizations (id, name, status, created_at, updated_at)
        VALUES ('marketai', 'MarketAI', 'active', 0, 0);

        INSERT OR IGNORE INTO organizations (id, name, status, created_at, updated_at)
        SELECT DISTINCT organization_id, organization_id, 'active', 0, 0
        FROM users
        WHERE organization_id IS NOT NULL AND TRIM(organization_id) <> '';

        CREATE TABLE IF NOT EXISTS departments (
          id TEXT PRIMARY KEY,
          organization_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
          parent_department_id TEXT REFERENCES departments(id) ON DELETE RESTRICT,
          code TEXT NOT NULL,
          name TEXT NOT NULL,
          description TEXT NOT NULL DEFAULT '',
          status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'disabled')),
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL,
          UNIQUE (organization_id, code),
          UNIQUE (organization_id, id)
        );

        CREATE INDEX IF NOT EXISTS idx_departments_org_parent
          ON departments (organization_id, parent_department_id, status);

        CREATE TABLE IF NOT EXISTS department_agent_assignments (
          id TEXT PRIMARY KEY,
          organization_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
          department_id TEXT NOT NULL,
          agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE RESTRICT,
          assignment_title TEXT NOT NULL,
          is_department_head INTEGER NOT NULL DEFAULT 0 CHECK (is_department_head IN (0, 1)),
          reports_to_assignment_id TEXT REFERENCES department_agent_assignments(id) ON DELETE RESTRICT,
          enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL,
          UNIQUE (organization_id, id),
          UNIQUE (organization_id, department_id, agent_id),
          FOREIGN KEY (organization_id, department_id)
            REFERENCES departments (organization_id, id) ON DELETE CASCADE,
          FOREIGN KEY (organization_id, reports_to_assignment_id)
            REFERENCES department_agent_assignments (organization_id, id) ON DELETE RESTRICT
        );

        CREATE UNIQUE INDEX IF NOT EXISTS idx_department_one_head
          ON department_agent_assignments (organization_id, department_id)
          WHERE is_department_head = 1;

        CREATE INDEX IF NOT EXISTS idx_department_assignments_agent
          ON department_agent_assignments (organization_id, agent_id, enabled);

        CREATE UNIQUE INDEX IF NOT EXISTS idx_org_general_director
          ON department_agent_assignments (organization_id)
          WHERE agent_id = 'general_director_operativo';

        CREATE TRIGGER IF NOT EXISTS trg_departments_parent_same_org_insert
        BEFORE INSERT ON departments
        WHEN NEW.parent_department_id IS NOT NULL
          AND NOT EXISTS (
            SELECT 1 FROM departments p
            WHERE p.id = NEW.parent_department_id
              AND p.organization_id = NEW.organization_id
          )
        BEGIN
          SELECT RAISE(ABORT, 'Parent department must belong to the same organization');
        END;

        CREATE TRIGGER IF NOT EXISTS trg_departments_parent_same_org_update
        BEFORE UPDATE OF organization_id, parent_department_id ON departments
        WHEN NEW.parent_department_id IS NOT NULL
          AND NOT EXISTS (
            SELECT 1 FROM departments p
            WHERE p.id = NEW.parent_department_id
              AND p.organization_id = NEW.organization_id
          )
        BEGIN
          SELECT RAISE(ABORT, 'Parent department must belong to the same organization');
        END;
      `);
    },
  },

  {
    version: '005_c1_task_recovery_proposals',
    name: 'Human-approved, auditable task recovery proposals',
    up(adapter) {
      adapter.exec(`
        CREATE TABLE IF NOT EXISTS task_recovery_proposals (
          id TEXT PRIMARY KEY,
          organization_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
          project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
          task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
          user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
          status TEXT NOT NULL DEFAULT 'pending_approval'
            CHECK (status IN ('pending_approval', 'applied', 'rejected')),
          diagnosis TEXT NOT NULL,
          acceptance_criteria TEXT NOT NULL,
          original_json TEXT NOT NULL,
          proposed_json TEXT NOT NULL,
          decision_reason TEXT,
          reviewed_by_user_id INTEGER REFERENCES users(id) ON DELETE RESTRICT,
          created_at INTEGER NOT NULL,
          reviewed_at INTEGER,
          applied_at INTEGER
        );

        CREATE INDEX IF NOT EXISTS idx_recovery_proposals_project
          ON task_recovery_proposals (organization_id, project_id, status, created_at DESC);
        CREATE INDEX IF NOT EXISTS idx_recovery_proposals_task
          ON task_recovery_proposals (organization_id, task_id, status);
      `);
    },
  },
  {
    version: '006_c1_department_director_profiles',
    name: 'Department director identity, mission, responsibilities and delegation policy',
    up(adapter) {
      addColumnIfMissing(adapter, 'department_agent_assignments', 'mission', 'TEXT')
      addColumnIfMissing(adapter, 'department_agent_assignments', 'instructions', 'TEXT')
      addColumnIfMissing(adapter, 'department_agent_assignments', 'responsibilities_json', 'TEXT')
      addColumnIfMissing(adapter, 'department_agent_assignments', 'delegation_policy_json', 'TEXT')
    },
  },
  {
    version: '007_c1_department_director_offices',
    name: 'Persistent tenant-scoped conversations for department directors',
    up(adapter) {
      adapter.exec(`
        CREATE TABLE IF NOT EXISTS department_director_conversations (
          id                       TEXT PRIMARY KEY,
          organization_id          TEXT NOT NULL,
          department_id            TEXT NOT NULL,
          director_assignment_id   TEXT NOT NULL,
          user_id                  INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          conversation_id          TEXT NOT NULL UNIQUE REFERENCES conversations(id) ON DELETE CASCADE,
          created_at               INTEGER NOT NULL,
          updated_at               INTEGER NOT NULL,
          UNIQUE (organization_id, department_id, director_assignment_id, user_id),
          FOREIGN KEY (organization_id, department_id)
            REFERENCES departments(organization_id, id) ON DELETE CASCADE,
          FOREIGN KEY (organization_id, director_assignment_id)
            REFERENCES department_agent_assignments(organization_id, id) ON DELETE CASCADE
        );
        CREATE INDEX IF NOT EXISTS idx_department_director_office
          ON department_director_conversations (organization_id, department_id, updated_at DESC);
      `)
    },
  },
  {
    version: '008_c1_department_director_projects',
    name: 'Department-scoped draft projects owned by the current director assignment',
    up(adapter) {
      // Projects predate the organizational model; add and backfill their tenant key
      // before enforcing a composite department-project relationship.
      addColumnIfMissing(adapter, 'projects', 'organization_id', "TEXT NOT NULL DEFAULT 'marketai'")
      adapter.exec(`
        UPDATE projects
        SET organization_id = COALESCE(
          (SELECT u.organization_id FROM users u WHERE u.id = projects.user_id),
          organization_id
        );
        CREATE UNIQUE INDEX IF NOT EXISTS idx_projects_org_id
          ON projects (organization_id, id);

        CREATE TABLE IF NOT EXISTS department_director_projects (
          id                       TEXT PRIMARY KEY,
          organization_id          TEXT NOT NULL,
          department_id            TEXT NOT NULL,
          director_assignment_id   TEXT NOT NULL,
          project_id               TEXT NOT NULL UNIQUE,
          created_by_user_id       INTEGER NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
          created_at               INTEGER NOT NULL,
          updated_at               INTEGER NOT NULL,
          FOREIGN KEY (organization_id, department_id)
            REFERENCES departments(organization_id, id) ON DELETE CASCADE,
          FOREIGN KEY (organization_id, department_id, director_assignment_id)
            REFERENCES department_agent_assignments(organization_id, department_id, id) ON DELETE RESTRICT,
          FOREIGN KEY (organization_id, project_id)
            REFERENCES projects(organization_id, id) ON DELETE CASCADE
        );
        CREATE INDEX IF NOT EXISTS idx_department_director_projects_scope
          ON department_director_projects (organization_id, department_id, created_at DESC);
      `)
    },
  },

  {
    version: '009_c1_department_director_memory',
    name: 'Assignment-scoped director memory with explicit DGO sharing',
    up(adapter) {
      adapter.exec(`
        CREATE TABLE IF NOT EXISTS department_director_memories (
          id TEXT PRIMARY KEY,
          organization_id TEXT NOT NULL,
          department_id TEXT NOT NULL,
          director_assignment_id TEXT NOT NULL,
          category TEXT NOT NULL CHECK (category IN ('decision','strategy','project','lesson','context','pending')),
          visibility TEXT NOT NULL DEFAULT 'private' CHECK (visibility IN ('private','shared_dgo')),
          title TEXT NOT NULL,
          content TEXT NOT NULL,
          source_ref TEXT,
          confidence REAL NOT NULL DEFAULT 0.9 CHECK (confidence >= 0 AND confidence <= 1),
          status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','archived')),
          created_by_user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
          approved_by_user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL,
          archived_at INTEGER,
          FOREIGN KEY (organization_id, department_id)
            REFERENCES departments(organization_id, id) ON DELETE RESTRICT
        );
        CREATE INDEX IF NOT EXISTS idx_director_memory_instance
          ON department_director_memories(organization_id, department_id, director_assignment_id, status, updated_at DESC);
        CREATE INDEX IF NOT EXISTS idx_director_memory_dgo
          ON department_director_memories(organization_id, visibility, status, updated_at DESC);
      `)
    },
  },
  {
    version: '010_c1_director_memory_proposals',
    name: 'Reviewable proposals extracted from director conversations',
    up(adapter) {
      adapter.exec(`
        CREATE TABLE IF NOT EXISTS department_director_memory_proposals (
          id TEXT PRIMARY KEY,
          organization_id TEXT NOT NULL,
          department_id TEXT NOT NULL,
          director_assignment_id TEXT NOT NULL,
          conversation_id TEXT,
          source_ref TEXT,
          category TEXT NOT NULL CHECK (category IN ('decision','strategy','project','lesson','context','pending')),
          visibility TEXT NOT NULL DEFAULT 'private' CHECK (visibility IN ('private','shared_dgo')),
          title TEXT NOT NULL,
          content TEXT NOT NULL,
          confidence REAL NOT NULL DEFAULT 0.7 CHECK (confidence >= 0 AND confidence <= 1),
          status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected')),
          review_reason TEXT,
          proposed_by_user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
          reviewed_by_user_id INTEGER REFERENCES users(id) ON DELETE RESTRICT,
          created_at INTEGER NOT NULL,
          reviewed_at INTEGER,
          applied_memory_id TEXT REFERENCES department_director_memories(id) ON DELETE RESTRICT,
          FOREIGN KEY (organization_id, department_id)
            REFERENCES departments(organization_id, id) ON DELETE RESTRICT,
          FOREIGN KEY (organization_id, director_assignment_id)
            REFERENCES department_agent_assignments(organization_id, id) ON DELETE RESTRICT
        );
        CREATE INDEX IF NOT EXISTS idx_director_memory_proposals_scope
          ON department_director_memory_proposals
            (organization_id, department_id, director_assignment_id, status, created_at DESC);
      `)
    },
  },

  {
    version: '011_c1_department_reports',
    name: 'Department reports published to General Operations Director',
    up(adapter) {
      adapter.exec(`
        CREATE UNIQUE INDEX IF NOT EXISTS uq_department_assignment_scope
          ON department_agent_assignments(organization_id, department_id, id);
        CREATE TABLE IF NOT EXISTS department_reports (
          id TEXT PRIMARY KEY,
          organization_id TEXT NOT NULL,
          department_id TEXT NOT NULL,
          director_assignment_id TEXT NOT NULL,
          source_project_id TEXT,
          source_execution_id TEXT,
          category TEXT NOT NULL CHECK (category IN ('summary','progress','decision','risk','need')),
          priority TEXT NOT NULL DEFAULT 'normal' CHECK (priority IN ('low','normal','high','critical')),
          title TEXT NOT NULL,
          summary TEXT NOT NULL,
          details TEXT NOT NULL DEFAULT '',
          status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','published','archived')),
          created_by_user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
          published_by_user_id INTEGER REFERENCES users(id) ON DELETE RESTRICT,
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL,
          published_at INTEGER,
          FOREIGN KEY (organization_id, department_id)
            REFERENCES departments(organization_id, id) ON DELETE RESTRICT,
          FOREIGN KEY (organization_id, department_id, director_assignment_id)
            REFERENCES department_agent_assignments(organization_id, department_id, id) ON DELETE RESTRICT,
          FOREIGN KEY (organization_id, source_project_id)
            REFERENCES projects(organization_id, id) ON DELETE RESTRICT
        );
        CREATE INDEX IF NOT EXISTS idx_department_reports_dgo
          ON department_reports(organization_id, status, published_at DESC);
        CREATE INDEX IF NOT EXISTS idx_department_reports_department
          ON department_reports(organization_id, department_id, director_assignment_id, status, created_at DESC);
      `)
    },
  },

  {
    version: '012_c1_interdepartmental_collaboration',
    name: 'Supervised interdepartmental collaboration requests',
    up(adapter) {
      adapter.exec(`
        CREATE TABLE IF NOT EXISTS department_collaboration_requests (
          id TEXT PRIMARY KEY,
          organization_id TEXT NOT NULL,
          source_department_id TEXT NOT NULL,
          source_director_assignment_id TEXT NOT NULL,
          target_department_id TEXT NOT NULL,
          title TEXT NOT NULL,
          justification TEXT NOT NULL,
          requested_scope TEXT NOT NULL,
          status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected','cancelled')),
          decision_note TEXT NOT NULL DEFAULT '',
          created_by_user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
          reviewed_by_user_id INTEGER REFERENCES users(id) ON DELETE RESTRICT,
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL,
          reviewed_at INTEGER,
          FOREIGN KEY (organization_id, source_department_id)
            REFERENCES departments(organization_id, id) ON DELETE RESTRICT,
          FOREIGN KEY (organization_id, target_department_id)
            REFERENCES departments(organization_id, id) ON DELETE RESTRICT,
          FOREIGN KEY (organization_id, source_department_id, source_director_assignment_id)
            REFERENCES department_agent_assignments(organization_id, department_id, id) ON DELETE RESTRICT,
          CHECK (source_department_id <> target_department_id)
        );
        CREATE INDEX IF NOT EXISTS idx_department_collaboration_dgo
          ON department_collaboration_requests(organization_id, status, created_at DESC);
        CREATE INDEX IF NOT EXISTS idx_department_collaboration_source
          ON department_collaboration_requests(organization_id, source_department_id, source_director_assignment_id, status, created_at DESC);
        CREATE INDEX IF NOT EXISTS idx_department_collaboration_target
          ON department_collaboration_requests(organization_id, target_department_id, status, created_at DESC);
      `)
    },
  },

  {
    version: '013_c1_collaboration_receiver_response',
    name: 'Receiving department acceptance for authorized collaboration',
    up(adapter) {
      adapter.exec(`
        CREATE UNIQUE INDEX IF NOT EXISTS uq_department_collaboration_org_id
          ON department_collaboration_requests(organization_id, id);
        CREATE TABLE IF NOT EXISTS department_collaboration_responses (
          id TEXT PRIMARY KEY,
          organization_id TEXT NOT NULL,
          request_id TEXT NOT NULL,
          target_department_id TEXT NOT NULL,
          receiver_director_assignment_id TEXT NOT NULL,
          decision TEXT NOT NULL CHECK (decision IN ('accepted','rejected')),
          note TEXT NOT NULL DEFAULT '',
          created_by_user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
          created_at INTEGER NOT NULL,
          UNIQUE (organization_id, request_id),
          FOREIGN KEY (organization_id, request_id)
            REFERENCES department_collaboration_requests(organization_id, id) ON DELETE RESTRICT,
          FOREIGN KEY (organization_id, target_department_id)
            REFERENCES departments(organization_id, id) ON DELETE RESTRICT,
          FOREIGN KEY (organization_id, target_department_id, receiver_director_assignment_id)
            REFERENCES department_agent_assignments(organization_id, department_id, id) ON DELETE RESTRICT
        );
        CREATE INDEX IF NOT EXISTS idx_department_collaboration_responses_target
          ON department_collaboration_responses(organization_id, target_department_id, created_at DESC);
      `)
    },
  },

  {
    version: '014_c1_interdepartmental_projects',
    name: 'Governed interdepartmental project lifecycle and versioned approvals',
    up(adapter) {
      adapter.exec(`
        CREATE TABLE IF NOT EXISTS department_collaboration_projects (
          id TEXT PRIMARY KEY,
          organization_id TEXT NOT NULL,
          request_id TEXT NOT NULL,
          project_id TEXT NOT NULL,
          source_department_id TEXT NOT NULL,
          source_director_assignment_id TEXT NOT NULL,
          target_department_id TEXT NOT NULL,
          target_director_assignment_id TEXT NOT NULL,
          status TEXT NOT NULL DEFAULT 'draft'
            CHECK (status IN ('draft','source_approved','target_approved','dgo_approved','ready','running','completed','rejected','blocked','cancelled')),
          plan_version INTEGER NOT NULL DEFAULT 1 CHECK (plan_version >= 1),
          plan_json TEXT NOT NULL DEFAULT '{}',
          created_by_user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL,
          UNIQUE (organization_id, request_id),
          UNIQUE (organization_id, project_id),
          FOREIGN KEY (organization_id, request_id)
            REFERENCES department_collaboration_requests(organization_id, id) ON DELETE RESTRICT,
          FOREIGN KEY (organization_id, project_id)
            REFERENCES projects(organization_id, id) ON DELETE RESTRICT,
          FOREIGN KEY (organization_id, source_department_id)
            REFERENCES departments(organization_id, id) ON DELETE RESTRICT,
          FOREIGN KEY (organization_id, source_department_id, source_director_assignment_id)
            REFERENCES department_agent_assignments(organization_id, department_id, id) ON DELETE RESTRICT,
          FOREIGN KEY (organization_id, target_department_id)
            REFERENCES departments(organization_id, id) ON DELETE RESTRICT,
          FOREIGN KEY (organization_id, target_department_id, target_director_assignment_id)
            REFERENCES department_agent_assignments(organization_id, department_id, id) ON DELETE RESTRICT
        );
        CREATE UNIQUE INDEX IF NOT EXISTS uq_collaboration_projects_org_id
          ON department_collaboration_projects(organization_id, id);
        CREATE INDEX IF NOT EXISTS idx_collaboration_projects_status
          ON department_collaboration_projects(organization_id, status, updated_at DESC);

        CREATE TABLE IF NOT EXISTS department_collaboration_project_approvals (
          id TEXT PRIMARY KEY,
          organization_id TEXT NOT NULL,
          collaboration_project_id TEXT NOT NULL,
          stage TEXT NOT NULL CHECK (stage IN ('source','target','dgo')),
          plan_version INTEGER NOT NULL CHECK (plan_version >= 1),
          decision TEXT NOT NULL CHECK (decision IN ('approved','rejected')),
          actor_user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
          note TEXT NOT NULL DEFAULT '',
          created_at INTEGER NOT NULL,
          UNIQUE (organization_id, collaboration_project_id, stage, plan_version),
          FOREIGN KEY (organization_id, collaboration_project_id)
            REFERENCES department_collaboration_projects(organization_id, id) ON DELETE RESTRICT
        );
        CREATE INDEX IF NOT EXISTS idx_collaboration_project_approvals
          ON department_collaboration_project_approvals(organization_id, collaboration_project_id, plan_version);

        CREATE TABLE IF NOT EXISTS department_collaboration_project_tasks (
          id TEXT PRIMARY KEY,
          organization_id TEXT NOT NULL,
          collaboration_project_id TEXT NOT NULL,
          task_id TEXT NOT NULL,
          department_id TEXT NOT NULL,
          director_assignment_id TEXT NOT NULL,
          created_at INTEGER NOT NULL,
          UNIQUE (organization_id, task_id),
          FOREIGN KEY (organization_id, collaboration_project_id)
            REFERENCES department_collaboration_projects(organization_id, id) ON DELETE RESTRICT,
          FOREIGN KEY (organization_id, department_id)
            REFERENCES departments(organization_id, id) ON DELETE RESTRICT,
          FOREIGN KEY (organization_id, department_id, director_assignment_id)
            REFERENCES department_agent_assignments(organization_id, department_id, id) ON DELETE RESTRICT,
          FOREIGN KEY (task_id) REFERENCES tasks(id) ON DELETE RESTRICT
        );
        CREATE INDEX IF NOT EXISTS idx_collaboration_project_tasks_scope
          ON department_collaboration_project_tasks(organization_id, collaboration_project_id, department_id);
      `)
    },
  },

  {
    version: '016_c1_collaboration_task_plan_version',
    name: 'Bind collaboration tasks to the exact approved plan version',
    up(adapter) {
      adapter.exec(`
        ALTER TABLE department_collaboration_project_tasks
          ADD COLUMN plan_version INTEGER NOT NULL DEFAULT 0 CHECK (plan_version >= 0);
        CREATE INDEX IF NOT EXISTS idx_collaboration_tasks_plan_version
          ON department_collaboration_project_tasks(organization_id, collaboration_project_id, plan_version);
      `);
    },
  },

  {
    version: '015_c1_collaboration_project_composite_key',
    name: 'Ensure organization-scoped composite key for collaboration project references',
    up(adapter) {
      adapter.exec(`
        CREATE UNIQUE INDEX IF NOT EXISTS uq_collaboration_projects_org_id
          ON department_collaboration_projects(organization_id, id);
      `)
    },
  },

]

export function runMigrations(adapter, migrations = C1_MIGRATIONS) {
  adapter.exec(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version    TEXT PRIMARY KEY,
      name       TEXT NOT NULL,
      applied_at INTEGER NOT NULL
    );
  `)

  const appliedRows = adapter.query('SELECT version FROM schema_migrations')
  const applied = new Set(appliedRows.map((r) => r.version))
  const newlyApplied = []

  for (const m of migrations) {
    if (applied.has(m.version)) continue
    adapter.transaction((tx) => {
      m.up(tx)
      tx.run(
        'INSERT INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?)',
        [m.version, m.name ?? m.description ?? m.version, Date.now()],
      )
    })
    newlyApplied.push(m.version)
  }

  return {
    applied: newlyApplied,
    total_applied: applied.size + newlyApplied.length,
  }
}

export function listAppliedMigrations(adapter) {
  return adapter.query('SELECT version, name, applied_at FROM schema_migrations ORDER BY version ASC')
}
