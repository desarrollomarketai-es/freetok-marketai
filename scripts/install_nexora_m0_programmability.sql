-- ============================================================================
-- NEXORA — The Intelligence Behind MarketAI
-- Instalador y Configuración de Triggers, SPs y Privilegios (Fase M0)
-- Versión: 4.0-audit-remediated
-- ============================================================================

USE nexora;

DELIMITER $$

-- ----------------------------------------------------------------------------
-- 1. TRIGGERS DE INTEGRIDAD, INMUTABILIDAD Y RBAC
-- ----------------------------------------------------------------------------

-- 1.1 Users: protección del último owner activo por organización
DROP TRIGGER IF EXISTS trg_users_bu_last_owner_guard$$
CREATE TRIGGER trg_users_bu_last_owner_guard
BEFORE UPDATE ON users
FOR EACH ROW
BEGIN
  IF OLD.role = 'owner' AND OLD.status = 'active'
     AND (NEW.role <> 'owner' OR NEW.status <> 'active' OR NEW.organization_id <> OLD.organization_id) THEN
    IF (
      SELECT COUNT(*) FROM users
      WHERE organization_id = OLD.organization_id
        AND role = 'owner' AND status = 'active' AND id <> OLD.id
    ) = 0 THEN
      SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'No se puede degradar, mover ni desactivar al ultimo owner activo de la organizacion';
    END IF;
  END IF;
END$$

-- 1.2 Executions: linaje raíz inmutable e integridad multi-tenant
DROP TRIGGER IF EXISTS trg_executions_bi_root_lineage$$
CREATE TRIGGER trg_executions_bi_root_lineage
BEFORE INSERT ON executions
FOR EACH ROW
BEGIN
  DECLARE v_parent_root CHAR(36);
  DECLARE v_parent_org VARCHAR(64);
  DECLARE v_parent_proj CHAR(36);

  IF NEW.parent_execution_id IS NULL THEN
    SET NEW.root_execution_id = NEW.id;
    SET NEW.is_root = 1;
  ELSE
    SELECT root_execution_id, organization_id, project_id
      INTO v_parent_root, v_parent_org, v_parent_proj
      FROM executions WHERE id = NEW.parent_execution_id;
    IF v_parent_root IS NULL THEN
      SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'parent_execution_id inexistente';
    END IF;
    IF v_parent_org <> NEW.organization_id OR v_parent_proj <> NEW.project_id THEN
      SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Violacion multi-tenant: ejecucion hija fuera de organization_id o project_id del padre';
    END IF;
    SET NEW.root_execution_id = v_parent_root;
    SET NEW.is_root = 0;
  END IF;
END$$

DROP TRIGGER IF EXISTS trg_executions_bu_root_immutable$$
CREATE TRIGGER trg_executions_bu_root_immutable
BEFORE UPDATE ON executions
FOR EACH ROW
BEGIN
  IF NEW.id <> OLD.id
     OR NOT (NEW.parent_execution_id <=> OLD.parent_execution_id)
     OR NEW.root_execution_id <> OLD.root_execution_id
     OR NEW.is_root <> OLD.is_root
     OR NEW.organization_id <> OLD.organization_id
     OR NEW.project_id <> OLD.project_id THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Linaje raiz y pertenencia organizacional/proyecto en executions son inmutables';
  END IF;
END$$

-- 1.3 Execution_budgets: recálculo de invariantes contables y monotonicidad
DROP TRIGGER IF EXISTS trg_execution_budgets_bu_accounting$$
CREATE TRIGGER trg_execution_budgets_bu_accounting
BEFORE UPDATE ON execution_budgets
FOR EACH ROW
BEGIN
  IF NEW.organization_id <> OLD.organization_id
     OR NEW.project_id <> OLD.project_id
     OR NEW.root_execution_id <> OLD.root_execution_id THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Identidad organizacional y raiz de execution_budgets son inmutables';
  END IF;

  SET NEW.over_budget_tokens = IF(NEW.consumed_tokens > NEW.cap_tokens, NEW.consumed_tokens - NEW.cap_tokens, 0);
  SET NEW.over_budget_tool_calls = IF(NEW.consumed_tool_calls > NEW.cap_tool_calls, NEW.consumed_tool_calls - NEW.cap_tool_calls, 0);

  IF NEW.consumed_tokens < OLD.consumed_tokens OR NEW.consumed_tool_calls < OLD.consumed_tool_calls THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'consumed_tokens y consumed_tool_calls son monotonicos';
  END IF;

  IF (NEW.over_budget_tokens > 0 OR NEW.over_budget_tool_calls > 0) AND NEW.status IN ('planned','active') THEN
    SET NEW.status = 'exceeded';
  END IF;
END$$

-- 1.4 Budget_reservations: protección contra expiración prematura y mutación terminal
DROP TRIGGER IF EXISTS trg_budget_reservations_bu_guard$$
CREATE TRIGGER trg_budget_reservations_bu_guard
BEFORE UPDATE ON budget_reservations
FOR EACH ROW
BEGIN
  DECLARE v_now BIGINT UNSIGNED;
  SET v_now = FLOOR(UNIX_TIMESTAMP(NOW(3)) * 1000);

  IF NEW.organization_id <> OLD.organization_id
     OR NEW.budget_id <> OLD.budget_id
     OR NEW.root_execution_id <> OLD.root_execution_id
     OR NEW.execution_id <> OLD.execution_id
     OR NEW.worker_id <> OLD.worker_id
     OR NEW.lease_token <> OLD.lease_token THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Identidad y lease de budget_reservations son inmutables';
  END IF;

  IF OLD.status IN ('settled','settled_overrun','released','expired') THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Estado terminal inmutable en budget_reservations';
  END IF;

  IF NEW.status = 'expired' AND OLD.expires_at > v_now THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Prohibido marcar expired una reserva cuyo TTL no ha vencido segun reloj servidor';
  END IF;
END$$

-- 1.5 Budget_ledger: inmutabilidad y validación estricta de sesión/scope SYSTEM
DROP TRIGGER IF EXISTS trg_budget_ledger_bi_auth$$
CREATE TRIGGER trg_budget_ledger_bi_auth
BEFORE INSERT ON budget_ledger
FOR EACH ROW
BEGIN
  DECLARE v_now BIGINT UNSIGNED;
  DECLARE v_req_scope VARCHAR(64);
  SET v_now = FLOOR(UNIX_TIMESTAMP(NOW(3)) * 1000);

  IF NEW.actor_type = 'system' THEN
    SET v_req_scope = CASE NEW.entry_type
      WHEN 'expire' THEN 'budget:sweep_expired'
      ELSE '__invalid_system_scope__'
    END;

    IF NEW.system_principal_id IS NULL OR NOT EXISTS (
      SELECT 1
      FROM system_verified_sessions s
      JOIN service_principals p ON p.id = s.principal_id
      WHERE s.connection_id = CONNECTION_ID()
        AND s.db_user = CURRENT_USER()
        AND s.principal_id = NEW.system_principal_id
        AND s.status = 'active'
        AND s.revoked_at IS NULL
        AND s.expires_at > v_now
        AND s.granted_scope = v_req_scope
        AND p.status = 'active'
        AND (p.expires_at IS NULL OR p.expires_at > v_now)
        AND JSON_CONTAINS(p.allowed_scopes_json, JSON_QUOTE(v_req_scope))
        AND (p.is_platform_global = 1 OR p.organization_id = NEW.organization_id)
    ) THEN
      SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Suplantacion bloqueada en budget_ledger: sesion system invalida, expirada, revocada o sin scope';
    END IF;
    IF ABS(CAST(v_now AS SIGNED) - CAST(NEW.created_at AS SIGNED)) > 60000 THEN
      SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Timestamp created_at fuera de tolerancia respecto al reloj servidor';
    END IF;
  END IF;
END$$

DROP TRIGGER IF EXISTS trg_budget_ledger_bu_immutable$$
CREATE TRIGGER trg_budget_ledger_bu_immutable
BEFORE UPDATE ON budget_ledger
FOR EACH ROW
BEGIN
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'budget_ledger es inmutable (append-only)';
END$$

DROP TRIGGER IF EXISTS trg_budget_ledger_bd_immutable$$
CREATE TRIGGER trg_budget_ledger_bd_immutable
BEFORE DELETE ON budget_ledger
FOR EACH ROW
BEGIN
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'budget_ledger es inmutable (append-only)';
END$$

-- 1.6 Security_audit_log: inmutabilidad y validación system
DROP TRIGGER IF EXISTS trg_security_audit_bi_auth$$
CREATE TRIGGER trg_security_audit_bi_auth
BEFORE INSERT ON security_audit_log
FOR EACH ROW
BEGIN
  DECLARE v_now BIGINT UNSIGNED;
  SET v_now = FLOOR(UNIX_TIMESTAMP(NOW(3)) * 1000);

  IF NEW.actor_type = 'system' THEN
    IF NEW.system_principal_id IS NULL OR NOT EXISTS (
      SELECT 1
      FROM system_verified_sessions s
      JOIN service_principals p ON p.id = s.principal_id
      WHERE s.connection_id = CONNECTION_ID()
        AND s.db_user = CURRENT_USER()
        AND s.principal_id = NEW.system_principal_id
        AND s.status = 'active'
        AND s.revoked_at IS NULL
        AND s.expires_at > v_now
        AND p.status = 'active'
        AND (p.expires_at IS NULL OR p.expires_at > v_now)
        AND (p.is_platform_global = 1 OR p.organization_id = NEW.organization_id)
    ) THEN
      SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'security_audit_log: actor system sin sesion verificada vigente';
    END IF;
  END IF;
END$$

DROP TRIGGER IF EXISTS trg_security_audit_bu_immutable$$
CREATE TRIGGER trg_security_audit_bu_immutable
BEFORE UPDATE ON security_audit_log
FOR EACH ROW
BEGIN
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'security_audit_log es inmutable';
END$$

DROP TRIGGER IF EXISTS trg_security_audit_bd_immutable$$
CREATE TRIGGER trg_security_audit_bd_immutable
BEFORE DELETE ON security_audit_log
FOR EACH ROW
BEGIN
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'security_audit_log es inmutable';
END$$

-- 1.7 Approvals: owner obligatorio para approved/rejected y máquina de estados
DROP TRIGGER IF EXISTS trg_approvals_bi_guard$$
CREATE TRIGGER trg_approvals_bi_guard
BEFORE INSERT ON approvals
FOR EACH ROW
BEGIN
  IF NEW.status NOT IN ('pending','legacy_unverified') THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'approvals solo puede insertarse en pending';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM users u WHERE u.id = NEW.user_id AND u.organization_id = NEW.organization_id
  ) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'approvals.user_id debe pertenecer a organization_id';
  END IF;
END$$

DROP TRIGGER IF EXISTS trg_approvals_bu_owner_guard$$
CREATE TRIGGER trg_approvals_bu_owner_guard
BEFORE UPDATE ON approvals
FOR EACH ROW
BEGIN
  IF NEW.organization_id <> OLD.organization_id OR NEW.payload_sha256 <> OLD.payload_sha256 THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'organization_id y payload_sha256 en approvals son inmutables';
  END IF;
  IF OLD.status IN ('rejected','consumed','cancelled','expired','legacy_unverified') THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Estado terminal inmutable en approvals';
  END IF;

  IF NEW.status IN ('approved','rejected') THEN
    IF OLD.status <> 'pending' OR NEW.decided_by IS NULL OR NEW.decided_at IS NULL THEN
      SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'approved/rejected requiere pending, decided_by y decided_at';
    END IF;
    IF NOT EXISTS (
      SELECT 1 FROM users u
      WHERE u.id = NEW.decided_by
        AND u.organization_id = NEW.organization_id
        AND u.role = 'owner'
        AND u.status = 'active'
    ) THEN
      SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Solo un owner activo de la misma organizacion puede aprobar o rechazar';
    END IF;
    SET NEW.decided_by_role = 'owner';
  ELSEIF NEW.status = 'consumed' THEN
    IF OLD.status <> 'approved' OR OLD.consumed_at IS NOT NULL OR NEW.consumed_at IS NULL THEN
      SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Transicion invalida hacia consumed';
    END IF;
    IF NEW.decided_by <> OLD.decided_by OR NEW.decided_by_role <> 'owner' THEN
      SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'No se permite alterar autoria owner al consumir';
    END IF;
  ELSEIF NEW.status = 'cancelled' THEN
    IF OLD.status <> 'pending' THEN
      SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Solo pending puede cancelarse';
    END IF;
    IF NEW.decided_by IS NOT NULL AND NOT EXISTS (
      SELECT 1 FROM users u
      WHERE u.id = NEW.decided_by
        AND u.organization_id = NEW.organization_id
        AND u.status = 'active'
        AND (u.role = 'owner' OR (u.role = 'operator' AND u.id = OLD.user_id))
    ) THEN
      SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Actor no autorizado para cancelar';
    END IF;
    SET NEW.decided_by_role = NULL;
  ELSEIF NEW.status = 'expired' THEN
    IF OLD.status <> 'pending' THEN
      SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Solo pending puede expirar';
    END IF;
    SET NEW.decided_by = NULL;
    SET NEW.decided_by_role = NULL;
  END IF;
END$$

-- 1.8 Memory_history: inmutabilidad y validación de sesión/scope SYSTEM
DROP TRIGGER IF EXISTS trg_memory_history_bi_strict$$
CREATE TRIGGER trg_memory_history_bi_strict
BEFORE INSERT ON memory_history
FOR EACH ROW
BEGIN
  DECLARE v_now BIGINT UNSIGNED;
  DECLARE v_req_scope VARCHAR(64);
  SET v_now = FLOOR(UNIX_TIMESTAMP(NOW(3)) * 1000);

  IF NEW.classification_status <> 'classified' THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Eventos operativos en memory_history exigen classification_status = classified';
  ELSE
    IF NEW.memory_id IS NULL OR NEW.original_memory_id <> NEW.memory_id OR TRIM(COALESCE(NEW.organization_id,'')) = '' OR TRIM(COALESCE(NEW.actor_id,'')) = '' THEN
      SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Campos obligatorios faltantes en memory_history';
    END IF;
    IF NOT EXISTS (
      SELECT 1 FROM memory_entries m WHERE m.id = NEW.memory_id AND m.organization_id = NEW.organization_id
    ) THEN
      SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'memory_history debe referenciar memory_entries de la misma organizacion';
    END IF;

    IF NEW.actor_type = 'user' THEN
      IF NEW.user_id IS NULL OR NOT EXISTS (
        SELECT 1 FROM users u WHERE u.id = NEW.user_id AND u.organization_id = NEW.organization_id AND u.status = 'active'
      ) THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Evento user requiere usuario activo en la organizacion';
      END IF;
    ELSEIF NEW.actor_type IN ('agent','coordinator') THEN
      IF NEW.user_id IS NULL OR NOT EXISTS (
        SELECT 1 FROM users u WHERE u.id = NEW.user_id AND u.organization_id = NEW.organization_id
      ) THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Evento agent/coordinator requiere usuario en la organizacion';
      END IF;
    ELSEIF NEW.actor_type = 'system' THEN
      SET v_req_scope = CASE NEW.action
        WHEN 'expire' THEN 'memory:expire'
        ELSE '__invalid_memory_system_scope__'
      END;
      IF NEW.system_principal_id IS NULL OR NOT EXISTS (
        SELECT 1
        FROM system_verified_sessions s
        JOIN service_principals p ON p.id = s.principal_id
        WHERE s.connection_id = CONNECTION_ID()
          AND s.db_user = CURRENT_USER()
          AND s.principal_id = NEW.system_principal_id
          AND s.status = 'active'
          AND s.revoked_at IS NULL
          AND s.expires_at > v_now
          AND s.granted_scope = v_req_scope
          AND p.status = 'active'
          AND (p.expires_at IS NULL OR p.expires_at > v_now)
          AND JSON_CONTAINS(p.allowed_scopes_json, JSON_QUOTE(v_req_scope))
          AND (p.is_platform_global = 1 OR p.organization_id = NEW.organization_id)
      ) THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Suplantacion bloqueada en memory_history: sesion system invalida, expirada, revocada o sin scope';
      END IF;
      IF ABS(CAST(v_now AS SIGNED) - CAST(NEW.created_at AS SIGNED)) > 60000 THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Timestamp created_at fuera de tolerancia respecto al reloj servidor';
      END IF;
    END IF;
  END IF;
END$$

DROP TRIGGER IF EXISTS trg_memory_history_bu_immutable$$
CREATE TRIGGER trg_memory_history_bu_immutable
BEFORE UPDATE ON memory_history
FOR EACH ROW
BEGIN
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'memory_history es inmutable';
END$$

DROP TRIGGER IF EXISTS trg_memory_history_bd_immutable$$
CREATE TRIGGER trg_memory_history_bd_immutable
BEFORE DELETE ON memory_history
FOR EACH ROW
BEGIN
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'memory_history es inmutable';
END$$

-- ----------------------------------------------------------------------------
-- 2. PROCEDIMIENTOS ALMACENADOS TRANSACCIONALES
-- ----------------------------------------------------------------------------

DROP PROCEDURE IF EXISTS sp_system_authenticate$$
CREATE PROCEDURE sp_system_authenticate(
  IN p_principal_id VARCHAR(64),
  IN p_scope VARCHAR(64),
  IN p_nonce CHAR(64),
  IN p_client_ts_ms BIGINT UNSIGNED
)
SQL SECURITY DEFINER
BEGIN
  DECLARE v_now_ms BIGINT UNSIGNED;
  DECLARE v_db_user VARCHAR(64);
  DECLARE v_scopes JSON;
  DECLARE v_status VARCHAR(16);
  DECLARE v_exp BIGINT UNSIGNED;
  DECLARE v_ssl_cipher VARCHAR(128);
  DECLARE v_sess_id CHAR(36);

  SET v_now_ms = FLOOR(UNIX_TIMESTAMP(NOW(3)) * 1000);

  IF SUBSTRING_INDEX(USER(), '@', 1) = 'nexora_app' THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'El usuario de aplicacion nexora_app no puede autenticar identidades system';
  END IF;

  SELECT VARIABLE_VALUE INTO v_ssl_cipher
    FROM information_schema.SESSION_STATUS
    WHERE VARIABLE_NAME = 'Ssl_cipher';
  IF v_ssl_cipher IS NULL OR TRIM(v_ssl_cipher) = '' THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Conexion TLS obligatoria para autenticacion de principal system';
  END IF;

  IF p_client_ts_ms IS NULL OR ABS(CAST(v_now_ms AS SIGNED) - CAST(p_client_ts_ms AS SIGNED)) > 30000 THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Timestamp fuera de ventana anti-replay (+/-30s)';
  END IF;

  IF p_nonce IS NULL OR CHAR_LENGTH(p_nonce) <> 64 THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Nonce criptografico de 64 caracteres hex requerido';
  END IF;

  START TRANSACTION;
  SELECT db_username, allowed_scopes_json, status, expires_at
    INTO v_db_user, v_scopes, v_status, v_exp
    FROM service_principals
    WHERE id = p_principal_id
    FOR UPDATE;

  IF v_status IS NULL OR v_status <> 'active' OR (v_exp IS NOT NULL AND v_exp <= v_now_ms) THEN
    ROLLBACK;
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Principal system inexistente, revocado o expirado';
  END IF;

  IF SUBSTRING_INDEX(USER(), '@', 1) <> v_db_user OR SUBSTRING_INDEX(CURRENT_USER(), '@', 1) <> v_db_user THEN
    ROLLBACK;
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Cuenta SQL conectada no coincide con la identidad criptografica del principal';
  END IF;

  IF NOT JSON_CONTAINS(v_scopes, JSON_QUOTE(p_scope)) THEN
    ROLLBACK;
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Scope solicitado no autorizado en allowed_scopes_json';
  END IF;

  INSERT INTO system_auth_nonces (principal_id, nonce, issued_at, expires_at)
  VALUES (p_principal_id, p_nonce, v_now_ms, v_now_ms + 300000);

  SET v_sess_id = UUID();
  INSERT INTO system_verified_sessions (
    session_id, connection_id, principal_id, granted_scope, db_user, status, verified_at, expires_at, revoked_at, revoked_reason
  ) VALUES (
    v_sess_id, CONNECTION_ID(), p_principal_id, p_scope, CURRENT_USER(), 'active', v_now_ms, v_now_ms + 300000, NULL, NULL
  )
  ON DUPLICATE KEY UPDATE
    session_id = VALUES(session_id),
    db_user = VALUES(db_user),
    status = 'active',
    verified_at = VALUES(verified_at),
    expires_at = VALUES(expires_at),
    revoked_at = NULL,
    revoked_reason = NULL;
  COMMIT;

  SELECT v_sess_id AS session_id, p_principal_id AS principal_id, p_scope AS granted_scope, (v_now_ms + 300000) AS expires_at;
END$$

DROP PROCEDURE IF EXISTS sp_assert_system_session$$
CREATE PROCEDURE sp_assert_system_session(
  IN p_principal_id VARCHAR(64),
  IN p_required_scope VARCHAR(64),
  IN p_org_id VARCHAR(64),
  IN p_require_global TINYINT(1),
  OUT p_server_now_ms BIGINT UNSIGNED
)
BEGIN
  DECLARE v_sess_status VARCHAR(16);
  DECLARE v_sess_exp BIGINT UNSIGNED;
  DECLARE v_sess_revoked BIGINT UNSIGNED;
  DECLARE v_p_status VARCHAR(16);
  DECLARE v_p_exp BIGINT UNSIGNED;
  DECLARE v_p_org VARCHAR(64);
  DECLARE v_p_global TINYINT(1);
  DECLARE v_p_scopes JSON;

  SET p_server_now_ms = FLOOR(UNIX_TIMESTAMP(NOW(3)) * 1000);

  IF SUBSTRING_INDEX(USER(), '@', 1) = 'nexora_app' THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'nexora_app no puede operar bajo sesion system';
  END IF;

  SELECT s.status, s.expires_at, s.revoked_at,
         p.status, p.expires_at, p.organization_id, p.is_platform_global, p.allowed_scopes_json
    INTO v_sess_status, v_sess_exp, v_sess_revoked,
         v_p_status, v_p_exp, v_p_org, v_p_global, v_p_scopes
    FROM system_verified_sessions s
    JOIN service_principals p ON p.id = s.principal_id
    WHERE s.connection_id = CONNECTION_ID()
      AND s.db_user = CURRENT_USER()
      AND s.principal_id = p_principal_id
      AND s.granted_scope = p_required_scope
    LIMIT 1;

  IF v_sess_status IS NULL OR v_sess_status <> 'active' OR v_sess_revoked IS NOT NULL THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Sesion system ausente o revocada para el principal y scope requeridos';
  END IF;

  IF v_sess_exp <= p_server_now_ms THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Sesion system expirada segun reloj servidor';
  END IF;

  IF v_p_status <> 'active' OR (v_p_exp IS NOT NULL AND v_p_exp <= p_server_now_ms) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Principal system revocado o expirado';
  END IF;

  IF NOT JSON_CONTAINS(v_p_scopes, JSON_QUOTE(p_required_scope)) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Scope revocado en service_principals';
  END IF;

  IF p_require_global = 1 THEN
    IF v_p_global <> 1 THEN
      SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Operacion global requiere principal platform_global';
    END IF;
  ELSEIF v_p_global = 0 AND v_p_org <> p_org_id THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Principal system no autorizado para la organizacion destino';
  END IF;
END$$

DROP PROCEDURE IF EXISTS sp_budget_plan_initialize$$
CREATE PROCEDURE sp_budget_plan_initialize(
  IN p_budget_id CHAR(36),
  IN p_organization_id VARCHAR(64),
  IN p_root_execution_id CHAR(36),
  IN p_project_id CHAR(36),
  IN p_cap_tokens BIGINT UNSIGNED,
  IN p_cap_tool_calls INT UNSIGNED,
  IN p_max_grace_tokens BIGINT UNSIGNED,
  IN p_enforcement_mode VARCHAR(20),
  IN p_auth_kind VARCHAR(16),
  IN p_auth_credential_id VARCHAR(128),
  IN p_actor_user_id BIGINT UNSIGNED
)
BEGIN
  DECLARE v_now_ms BIGINT UNSIGNED;
  DECLARE v_user_org VARCHAR(64);
  DECLARE v_user_role VARCHAR(16);
  DECLARE v_user_status VARCHAR(16);
  DECLARE v_sess_valid BIGINT UNSIGNED;
  DECLARE v_tok_scopes JSON;
  DECLARE v_exec_org VARCHAR(64);
  DECLARE v_exec_proj CHAR(36);
  DECLARE v_exec_user BIGINT UNSIGNED;
  DECLARE v_exec_is_root TINYINT(1);

  SET v_now_ms = FLOOR(UNIX_TIMESTAMP(NOW(3)) * 1000);

  IF p_auth_kind NOT IN ('session','api_token') OR TRIM(COALESCE(p_auth_credential_id,'')) = '' OR p_actor_user_id IS NULL THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Contexto de autenticacion de usuario obligatorio';
  END IF;

  START TRANSACTION;
  IF p_auth_kind = 'session' THEN
    SELECT COUNT(*) INTO v_sess_valid
      FROM sessions
      WHERE id = p_auth_credential_id AND user_id = p_actor_user_id AND expires_at > v_now_ms;
    IF v_sess_valid <> 1 THEN
      ROLLBACK;
      SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Sesion de usuario invalida o expirada';
    END IF;
  ELSE
    SELECT scopes_json INTO v_tok_scopes
      FROM api_tokens
      WHERE id = CAST(p_auth_credential_id AS UNSIGNED) AND user_id = p_actor_user_id;
    IF NOT EXISTS (
      SELECT 1 FROM api_tokens WHERE id = CAST(p_auth_credential_id AS UNSIGNED) AND user_id = p_actor_user_id
    ) THEN
      ROLLBACK;
      SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Token API invalido para actor';
    END IF;
    IF v_tok_scopes IS NOT NULL AND (JSON_CONTAINS(v_tok_scopes, '"read_only"') OR NOT JSON_CONTAINS(v_tok_scopes, '"full"')) THEN
      ROLLBACK;
      SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Token API sin permiso full para inicializar presupuesto';
    END IF;
  END IF;

  SELECT organization_id, role, status
    INTO v_user_org, v_user_role, v_user_status
    FROM users WHERE id = p_actor_user_id FOR SHARE;

  IF v_user_status IS NULL OR v_user_status <> 'active' OR v_user_org <> p_organization_id THEN
    ROLLBACK;
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Usuario inexistente, desactivado o fuera de la organizacion';
  END IF;

  IF v_user_role NOT IN ('owner','operator') THEN
    ROLLBACK;
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Rol viewer no autorizado para inicializar presupuestos';
  END IF;

  SELECT organization_id, project_id, user_id, is_root
    INTO v_exec_org, v_exec_proj, v_exec_user, v_exec_is_root
    FROM executions WHERE id = p_root_execution_id FOR UPDATE;

  IF v_exec_is_root IS NULL OR v_exec_is_root <> 1 OR v_exec_org <> p_organization_id OR v_exec_proj <> p_project_id THEN
    ROLLBACK;
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Ejecucion raiz invalida o discrepancia de organizacion/proyecto';
  END IF;

  IF v_user_role = 'operator' AND v_exec_user <> p_actor_user_id THEN
    ROLLBACK;
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Un operator solo puede inicializar el plan presupuestario de sus propias ejecuciones';
  END IF;

  INSERT INTO execution_budgets (
    id, organization_id, project_id, root_execution_id, budget_is_root,
    cap_tokens, cap_tool_calls, max_grace_tokens, enforcement_mode,
    status, created_by_user_id, created_by_role, created_at, updated_at
  ) VALUES (
    p_budget_id, p_organization_id, p_project_id, p_root_execution_id, 1,
    p_cap_tokens, p_cap_tool_calls, p_max_grace_tokens, p_enforcement_mode,
    'planned', p_actor_user_id, v_user_role, v_now_ms, v_now_ms
  );

  INSERT INTO budget_ledger (
    id, organization_id, budget_id, root_execution_id, execution_id,
    actor_type, actor_id, entry_type, metadata_json, created_at
  ) VALUES (
    UUID(), p_organization_id, p_budget_id, p_root_execution_id, p_root_execution_id,
    'user', CAST(p_actor_user_id AS CHAR), 'plan_init',
    JSON_OBJECT('auth_kind', p_auth_kind, 'role', v_user_role, 'cap_tokens', p_cap_tokens, 'cap_tool_calls', p_cap_tool_calls),
    v_now_ms
  );
  COMMIT;

  SELECT * FROM execution_budgets WHERE id = p_budget_id;
END$$

DROP PROCEDURE IF EXISTS sp_budget_reserve$$
CREATE PROCEDURE sp_budget_reserve(
  IN p_reservation_id CHAR(36),
  IN p_organization_id VARCHAR(64),
  IN p_execution_id CHAR(36),
  IN p_step_id CHAR(36),
  IN p_worker_id VARCHAR(128),
  IN p_reservation_kind VARCHAR(20),
  IN p_lease_token CHAR(64),
  IN p_idempotency_key VARCHAR(128),
  IN p_reserve_tokens BIGINT UNSIGNED,
  IN p_reserve_tool_calls INT UNSIGNED,
  IN p_lease_ttl_ms BIGINT UNSIGNED
)
BEGIN
  DECLARE v_now_ms BIGINT UNSIGNED;
  DECLARE v_root_id CHAR(36);
  DECLARE v_budget_id CHAR(36);
  DECLARE v_req_hash CHAR(64);
  DECLARE v_existing_id CHAR(36);
  DECLARE v_existing_hash CHAR(64);
  DECLARE v_cap_tok, v_res_tok, v_cons_tok, v_over_tok BIGINT UNSIGNED;
  DECLARE v_cap_tool, v_res_tool, v_cons_tool, v_over_tool INT UNSIGNED;
  DECLARE v_halt TINYINT(1);
  DECLARE v_status VARCHAR(20);
  DECLARE v_dup TINYINT(1) DEFAULT 0;

  DECLARE CONTINUE HANDLER FOR 1062 SET v_dup = 1;

  SET v_now_ms = FLOOR(UNIX_TIMESTAMP(NOW(3)) * 1000);
  SET v_req_hash = SHA2(CONCAT_WS('|',
    p_organization_id, p_execution_id, COALESCE(p_step_id,''),
    p_worker_id, p_reservation_kind, p_reserve_tokens, p_reserve_tool_calls
  ), 256);

  IF p_lease_ttl_ms IS NULL OR p_lease_ttl_ms < 1000 OR p_lease_ttl_ms > 600000 THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'TTL de reserva fuera de rango permitido (1s - 600s)';
  END IF;

  START TRANSACTION;
  SELECT root_execution_id INTO v_root_id
    FROM executions WHERE id = p_execution_id AND organization_id = p_organization_id;
  IF v_root_id IS NULL THEN
    ROLLBACK;
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Ejecucion no pertenece a la organizacion';
  END IF;

  IF p_step_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM execution_steps
    WHERE id = p_step_id AND execution_id = p_execution_id AND organization_id = p_organization_id
  ) THEN
    ROLLBACK;
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'step_id no corresponde a la ejecucion/organizacion';
  END IF;

  SELECT id, cap_tokens, reserved_tokens_active, consumed_tokens, over_budget_tokens,
         cap_tool_calls, reserved_tool_calls_active, consumed_tool_calls, over_budget_tool_calls,
         halt_required, status
    INTO v_budget_id, v_cap_tok, v_res_tok, v_cons_tok, v_over_tok,
         v_cap_tool, v_res_tool, v_cons_tool, v_over_tool,
         v_halt, v_status
    FROM execution_budgets
    WHERE organization_id = p_organization_id AND root_execution_id = v_root_id
    FOR UPDATE;

  IF v_budget_id IS NULL THEN
    ROLLBACK;
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Presupuesto no inicializado para la ejecucion raiz';
  END IF;

  SELECT id, request_hash INTO v_existing_id, v_existing_hash
    FROM budget_reservations
    WHERE organization_id = p_organization_id AND root_execution_id = v_root_id AND idempotency_key = p_idempotency_key
    FOR UPDATE;

  IF v_existing_id IS NOT NULL THEN
    IF v_existing_hash <> v_req_hash THEN
      ROLLBACK;
      SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'IDEMPOTENCY_PARAMETER_CONFLICT: idempotency_key reutilizada con parametros incompatibles';
    END IF;
    COMMIT;
    SELECT r.*, 1 AS idempotent_replay FROM budget_reservations r WHERE r.id = v_existing_id;
  ELSE
    IF v_halt = 1 OR v_status NOT IN ('planned','active') OR v_over_tok > 0 OR v_over_tool > 0 THEN
      ROLLBACK;
      SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Presupuesto cerrado, agotado o bloqueado por halt_required';
    END IF;

    IF (v_cons_tok + v_res_tok + p_reserve_tokens) > v_cap_tok
       OR (v_cons_tool + v_res_tool + p_reserve_tool_calls) > v_cap_tool THEN
      ROLLBACK;
      SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Capacidad presupuestaria global insuficiente para nueva reserva';
    END IF;

    INSERT INTO budget_reservations (
      id, organization_id, budget_id, root_execution_id, execution_id, step_id,
      worker_id, reservation_kind, lease_token, idempotency_key, request_hash,
      reserved_tokens, reserved_tool_calls, status, expires_at, created_at
    ) VALUES (
      p_reservation_id, p_organization_id, v_budget_id, v_root_id, p_execution_id, p_step_id,
      p_worker_id, p_reservation_kind, p_lease_token, p_idempotency_key, v_req_hash,
      p_reserve_tokens, p_reserve_tool_calls, 'held', v_now_ms + p_lease_ttl_ms, v_now_ms
    );

    IF v_dup = 1 THEN
      ROLLBACK;
      SELECT id, request_hash INTO v_existing_id, v_existing_hash
        FROM budget_reservations
        WHERE organization_id = p_organization_id AND root_execution_id = v_root_id AND idempotency_key = p_idempotency_key;
      IF v_existing_id IS NOT NULL AND v_existing_hash = v_req_hash THEN
        SELECT r.*, 1 AS idempotent_replay FROM budget_reservations r WHERE r.id = v_existing_id;
      ELSE
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'IDEMPOTENCY_PARAMETER_CONFLICT: colision con parametros incompatibles';
      END IF;
    ELSE
      UPDATE execution_budgets
        SET reserved_tokens_active = reserved_tokens_active + p_reserve_tokens,
            reserved_tool_calls_active = reserved_tool_calls_active + p_reserve_tool_calls,
            status = 'active',
            updated_at = v_now_ms
        WHERE id = v_budget_id;

      INSERT INTO budget_ledger (
        id, organization_id, budget_id, root_execution_id, execution_id, step_id, reservation_id,
        actor_type, actor_id, entry_type, delta_reserved_tokens, delta_reserved_tools,
        over_budget_tokens_after, over_budget_tools_after, created_at
      ) VALUES (
        UUID(), p_organization_id, v_budget_id, v_root_id, p_execution_id, p_step_id, p_reservation_id,
        'worker', p_worker_id, 'reserve', CAST(p_reserve_tokens AS SIGNED), CAST(p_reserve_tool_calls AS SIGNED),
        v_over_tok, v_over_tool, v_now_ms
      );
      COMMIT;
      SELECT r.*, 0 AS idempotent_replay FROM budget_reservations r WHERE r.id = p_reservation_id;
    END IF;
  END IF;
END$$

DROP PROCEDURE IF EXISTS sp_budget_reservation_expand$$
CREATE PROCEDURE sp_budget_reservation_expand(
  IN p_reservation_id CHAR(36),
  IN p_organization_id VARCHAR(64),
  IN p_execution_id CHAR(36),
  IN p_worker_id VARCHAR(128),
  IN p_lease_token CHAR(64),
  IN p_extra_tokens BIGINT UNSIGNED,
  IN p_extra_tool_calls INT UNSIGNED,
  IN p_reason VARCHAR(255)
)
BEGIN
  DECLARE v_now_ms BIGINT UNSIGNED;
  DECLARE v_budget_id, v_root_id, v_step_id CHAR(36);
  DECLARE v_res_status, v_res_worker VARCHAR(128);
  DECLARE v_res_lease CHAR(64);
  DECLARE v_res_exp BIGINT UNSIGNED;
  DECLARE v_cap_tok, v_res_tok, v_cons_tok, v_over_tok BIGINT UNSIGNED;
  DECLARE v_cap_tool, v_res_tool, v_cons_tool, v_over_tool INT UNSIGNED;
  DECLARE v_halt TINYINT(1);
  DECLARE v_b_status VARCHAR(20);

  SET v_now_ms = FLOOR(UNIX_TIMESTAMP(NOW(3)) * 1000);

  IF (p_extra_tokens = 0 AND p_extra_tool_calls = 0) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'La ampliacion debe incrementar tokens o tool_calls';
  END IF;

  START TRANSACTION;
  SELECT budget_id, root_execution_id INTO v_budget_id, v_root_id
    FROM budget_reservations
    WHERE id = p_reservation_id AND organization_id = p_organization_id AND execution_id = p_execution_id;
  IF v_budget_id IS NULL THEN
    ROLLBACK;
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Reserva no encontrada en la organizacion/ejecucion';
  END IF;

  SELECT cap_tokens, reserved_tokens_active, consumed_tokens, over_budget_tokens,
         cap_tool_calls, reserved_tool_calls_active, consumed_tool_calls, over_budget_tool_calls,
         halt_required, status
    INTO v_cap_tok, v_res_tok, v_cons_tok, v_over_tok,
         v_cap_tool, v_res_tool, v_cons_tool, v_over_tool,
         v_halt, v_b_status
    FROM execution_budgets WHERE id = v_budget_id FOR UPDATE;

  SELECT step_id, status, worker_id, lease_token, expires_at
    INTO v_step_id, v_res_status, v_res_worker, v_res_lease, v_res_exp
    FROM budget_reservations WHERE id = p_reservation_id FOR UPDATE;

  IF v_res_status <> 'held' OR v_res_exp <= v_now_ms OR v_res_worker <> p_worker_id OR v_res_lease <> p_lease_token THEN
    ROLLBACK;
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Reserva no activa, expirada o credencial de worker/lease invalida';
  END IF;

  IF v_halt = 1 OR v_b_status NOT IN ('planned','active') OR v_over_tok > 0 OR v_over_tool > 0 THEN
    ROLLBACK;
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Presupuesto bloqueado para ampliaciones';
  END IF;

  IF (v_cons_tok + v_res_tok + p_extra_tokens) > v_cap_tok
     OR (v_cons_tool + v_res_tool + p_extra_tool_calls) > v_cap_tool THEN
    ROLLBACK;
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Capacidad global insuficiente para ampliar reserva';
  END IF;

  UPDATE budget_reservations
    SET reserved_tokens = reserved_tokens + p_extra_tokens,
        reserved_tool_calls = reserved_tool_calls + p_extra_tool_calls
    WHERE id = p_reservation_id;

  UPDATE execution_budgets
    SET reserved_tokens_active = reserved_tokens_active + p_extra_tokens,
        reserved_tool_calls_active = reserved_tool_calls_active + p_extra_tool_calls,
        updated_at = v_now_ms
    WHERE id = v_budget_id;

  INSERT INTO budget_ledger (
    id, organization_id, budget_id, root_execution_id, execution_id, step_id, reservation_id,
    actor_type, actor_id, entry_type, delta_reserved_tokens, delta_reserved_tools,
    over_budget_tokens_after, over_budget_tools_after, metadata_json, created_at
  ) VALUES (
    UUID(), p_organization_id, v_budget_id, v_root_id, p_execution_id, v_step_id, p_reservation_id,
    'worker', p_worker_id, 'reserve_expand',
    CAST(p_extra_tokens AS SIGNED), CAST(p_extra_tool_calls AS SIGNED),
    v_over_tok, v_over_tool, JSON_OBJECT('reason', p_reason), v_now_ms
  );
  COMMIT;

  SELECT * FROM budget_reservations WHERE id = p_reservation_id;
END$$

DROP PROCEDURE IF EXISTS sp_budget_consume$$
CREATE PROCEDURE sp_budget_consume(
  IN p_reservation_id CHAR(36),
  IN p_organization_id VARCHAR(64),
  IN p_execution_id CHAR(36),
  IN p_lease_token CHAR(64),
  IN p_worker_id VARCHAR(128),
  IN p_consume_idempotency_key VARCHAR(128),
  IN p_actual_tokens BIGINT UNSIGNED,
  IN p_actual_tool_calls INT UNSIGNED,
  IN p_provider_id VARCHAR(64),
  IN p_model_id VARCHAR(128)
)
BEGIN
  DECLARE v_now_ms BIGINT UNSIGNED;
  DECLARE v_budget_id, v_root_id, v_step_id CHAR(36);
  DECLARE v_res_tok BIGINT UNSIGNED;
  DECLARE v_res_tool INT UNSIGNED;
  DECLARE v_res_status, v_res_kind VARCHAR(20);
  DECLARE v_res_worker VARCHAR(128);
  DECLARE v_res_lease CHAR(64);
  DECLARE v_prev_c_key VARCHAR(128);
  DECLARE v_prev_c_hash, v_c_hash CHAR(64);
  DECLARE v_cap_tok, v_cons_tok, v_grace_tok, v_new_cons_tok, v_new_over_tok BIGINT UNSIGNED;
  DECLARE v_cap_tool, v_cons_tool, v_new_cons_tool, v_new_over_tool INT UNSIGNED;
  DECLARE v_mode VARCHAR(20);
  DECLARE v_halt, v_grace_breached TINYINT(1) DEFAULT 0;
  DECLARE v_within_grace TINYINT(1) DEFAULT 0;
  DECLARE v_action VARCHAR(40) DEFAULT 'CONTINUE';
  DECLARE v_entry_type VARCHAR(32) DEFAULT 'consume';
  DECLARE v_next_budget_status VARCHAR(20);
  DECLARE v_next_res_status VARCHAR(20);

  SET v_now_ms = FLOOR(UNIX_TIMESTAMP(NOW(3)) * 1000);
  SET v_c_hash = SHA2(CONCAT_WS('|',
    p_reservation_id, p_organization_id, p_execution_id, p_worker_id, p_lease_token,
    p_actual_tokens, p_actual_tool_calls
  ), 256);

  START TRANSACTION;
  SELECT budget_id, root_execution_id INTO v_budget_id, v_root_id
    FROM budget_reservations
    WHERE id = p_reservation_id AND organization_id = p_organization_id AND execution_id = p_execution_id;

  IF v_budget_id IS NULL THEN
    ROLLBACK;
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Reserva no encontrada en la organizacion/ejecucion';
  END IF;

  SELECT cap_tokens, consumed_tokens, max_grace_tokens, cap_tool_calls, consumed_tool_calls, enforcement_mode, halt_required, grace_breached
    INTO v_cap_tok, v_cons_tok, v_grace_tok, v_cap_tool, v_cons_tool, v_mode, v_halt, v_grace_breached
    FROM execution_budgets WHERE id = v_budget_id FOR UPDATE;

  SELECT step_id, reservation_kind, reserved_tokens, reserved_tool_calls,
         status, worker_id, lease_token, consume_idempotency_key, consume_request_hash
    INTO v_step_id, v_res_kind, v_res_tok, v_res_tool,
         v_res_status, v_res_worker, v_res_lease, v_prev_c_key, v_prev_c_hash
    FROM budget_reservations WHERE id = p_reservation_id FOR UPDATE;

  IF v_res_worker <> p_worker_id OR v_res_lease <> p_lease_token THEN
    ROLLBACK;
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Worker o lease_token no autorizado para consumir esta reserva';
  END IF;

  IF v_res_status IN ('settled','settled_overrun') THEN
    IF v_prev_c_key = p_consume_idempotency_key AND v_prev_c_hash = v_c_hash THEN
      COMMIT;
      SELECT r.*, 1 AS idempotent_replay, 'ALREADY_SETTLED' AS action_required
        FROM budget_reservations r WHERE r.id = p_reservation_id;
    ELSE
      ROLLBACK;
      SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'CONSUME_CONFLICT: la reserva ya fue liquidada con otra clave o parametros';
    END IF;
  ELSEIF v_res_status <> 'held' THEN
    ROLLBACK;
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'No se puede consumir una reserva liberada o expirada';
  ELSE
    IF p_actual_tool_calls > v_res_tool THEN
      ROLLBACK;
      SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Consumo de tool_calls excede la reserva individual autorizada';
    END IF;

    IF (v_cons_tool + p_actual_tool_calls) > v_cap_tool THEN
      ROLLBACK;
      SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Consumo de tool_calls excede el techo global autorizado';
    END IF;

    SET v_new_cons_tok = v_cons_tok + p_actual_tokens;
    SET v_new_cons_tool = v_cons_tool + p_actual_tool_calls;
    SET v_new_over_tok = IF(v_new_cons_tok > v_cap_tok, v_new_cons_tok - v_cap_tok, 0);
    SET v_new_over_tool = IF(v_new_cons_tool > v_cap_tool, v_new_cons_tool - v_cap_tool, 0);

    IF v_new_over_tok > 0 THEN
      SET v_halt = 1;
      IF v_res_kind = 'tool_call' OR v_mode = 'hard_stop' THEN
        SET v_within_grace = 0;
        SET v_grace_breached = 1;
        SET v_action = 'ABORT_EXECUTION_HARD_STOP';
        SET v_entry_type = 'overrun_recorded';
      ELSEIF v_new_over_tok <= v_grace_tok THEN
        SET v_within_grace = 1;
        SET v_action = 'FINISH_CURRENT_TURN_ONLY';
        SET v_entry_type = 'overrun_recorded';
      ELSE
        SET v_within_grace = 0;
        SET v_grace_breached = 1;
        SET v_action = 'ABORT_GRACE_EXCEEDED';
        SET v_entry_type = 'grace_limit_breached';
      END IF;
    ELSEIF v_new_cons_tok >= v_cap_tok OR v_new_cons_tool >= v_cap_tool THEN
      SET v_halt = 1;
      SET v_action = 'BUDGET_EXHAUSTED_STOP';
    END IF;

    SET v_next_res_status = IF(p_actual_tokens > v_res_tok, 'settled_overrun', 'settled');
    SET v_next_budget_status = CASE
      WHEN v_new_over_tok > 0 OR v_new_over_tool > 0 THEN 'exceeded'
      WHEN v_new_cons_tok >= v_cap_tok OR v_new_cons_tool >= v_cap_tool THEN 'exhausted'
      ELSE 'active'
    END;

    UPDATE budget_reservations
      SET actual_tokens = p_actual_tokens,
          actual_tool_calls = p_actual_tool_calls,
          consume_idempotency_key = p_consume_idempotency_key,
          consume_request_hash = v_c_hash,
          status = v_next_res_status,
          settled_at = v_now_ms
      WHERE id = p_reservation_id;

    UPDATE execution_budgets
      SET reserved_tokens_active = reserved_tokens_active - v_res_tok,
          reserved_tool_calls_active = reserved_tool_calls_active - v_res_tool,
          consumed_tokens = v_new_cons_tok,
          consumed_tool_calls = v_new_cons_tool,
          over_budget_tokens = v_new_over_tok,
          over_budget_tool_calls = v_new_over_tool,
          halt_required = v_halt,
          grace_breached = v_grace_breached,
          status = v_next_budget_status,
          updated_at = v_now_ms
      WHERE id = v_budget_id;

    INSERT INTO budget_ledger (
      id, organization_id, budget_id, root_execution_id, execution_id, step_id, reservation_id,
      actor_type, actor_id, entry_type,
      delta_reserved_tokens, delta_reserved_tools, delta_consumed_tokens, delta_consumed_tools,
      over_budget_tokens_after, over_budget_tools_after, provider_id, model_id, metadata_json, created_at
    ) VALUES (
      UUID(), p_organization_id, v_budget_id, v_root_id, p_execution_id, v_step_id, p_reservation_id,
      'worker', p_worker_id, v_entry_type,
      -CAST(v_res_tok AS SIGNED), -CAST(v_res_tool AS SIGNED),
      CAST(p_actual_tokens AS SIGNED), CAST(p_actual_tool_calls AS SIGNED),
      v_new_over_tok, v_new_over_tool, p_provider_id, p_model_id,
      JSON_OBJECT(
        'enforcement_mode', v_mode,
        'max_grace_tokens', v_grace_tok,
        'within_grace', v_within_grace,
        'grace_breached', v_grace_breached,
        'action_required', v_action
      ),
      v_now_ms
    );
    COMMIT;

    SELECT r.*, 0 AS idempotent_replay, v_action AS action_required,
           IF(v_grace_tok > v_new_over_tok, v_grace_tok - v_new_over_tok, 0) AS remaining_grace_tokens
      FROM budget_reservations r WHERE r.id = p_reservation_id;
  END IF;
END$$

DROP PROCEDURE IF EXISTS sp_budget_release$$
CREATE PROCEDURE sp_budget_release(
  IN p_reservation_id CHAR(36),
  IN p_organization_id VARCHAR(64),
  IN p_actor_kind VARCHAR(20),
  IN p_worker_id VARCHAR(128),
  IN p_lease_token CHAR(64),
  IN p_actor_user_id BIGINT UNSIGNED,
  IN p_auth_kind VARCHAR(16),
  IN p_auth_credential_id VARCHAR(128),
  IN p_system_principal_id VARCHAR(64),
  IN p_release_idempotency_key VARCHAR(128)
)
BEGIN
  DECLARE v_now_ms BIGINT UNSIGNED;
  DECLARE v_budget_id, v_root_id, v_exec_id, v_step_id CHAR(36);
  DECLARE v_res_worker VARCHAR(128);
  DECLARE v_res_lease CHAR(64);
  DECLARE v_res_status VARCHAR(20);
  DECLARE v_res_exp BIGINT UNSIGNED;
  DECLARE v_res_tok, v_over_tok BIGINT UNSIGNED;
  DECLARE v_res_tool, v_over_tool INT UNSIGNED;
  DECLARE v_prev_rel_key VARCHAR(128);
  DECLARE v_target_status VARCHAR(20);
  DECLARE v_ledger_actor_type VARCHAR(20);
  DECLARE v_ledger_actor_id VARCHAR(128);
  DECLARE v_u_role, v_u_status, v_u_org VARCHAR(64);
  DECLARE v_sess_cnt INT;
  DECLARE v_tok_scopes JSON;

  SET v_now_ms = FLOOR(UNIX_TIMESTAMP(NOW(3)) * 1000);

  IF p_actor_kind NOT IN ('worker_lease','owner_user','system_sweeper') THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'actor_kind invalido en sp_budget_release';
  END IF;

  START TRANSACTION;
  SELECT budget_id, root_execution_id, execution_id
    INTO v_budget_id, v_root_id, v_exec_id
    FROM budget_reservations
    WHERE id = p_reservation_id AND organization_id = p_organization_id;

  IF v_budget_id IS NULL THEN
    ROLLBACK;
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Reserva no encontrada en la organizacion';
  END IF;

  SELECT over_budget_tokens, over_budget_tool_calls
    INTO v_over_tok, v_over_tool
    FROM execution_budgets WHERE id = v_budget_id FOR UPDATE;

  SELECT step_id, worker_id, lease_token, status, expires_at, reserved_tokens, reserved_tool_calls, release_idempotency_key
    INTO v_step_id, v_res_worker, v_res_lease, v_res_status, v_res_exp, v_res_tok, v_res_tool, v_prev_rel_key
    FROM budget_reservations WHERE id = p_reservation_id FOR UPDATE;

  IF p_actor_kind = 'worker_lease' THEN
    IF p_worker_id IS NULL || p_lease_token IS NULL || v_res_worker <> p_worker_id || v_res_lease <> p_lease_token THEN
      ROLLBACK;
      SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Worker/lease no propietario de la reserva';
    END IF;
    SET v_target_status = 'released';
    SET v_ledger_actor_type = 'worker';
    SET v_ledger_actor_id = p_worker_id;
    SET p_system_principal_id = NULL;

  ELSEIF p_actor_kind = 'owner_user' THEN
    IF p_auth_kind = 'session' THEN
      SELECT COUNT(*) INTO v_sess_cnt FROM sessions WHERE id = p_auth_credential_id AND user_id = p_actor_user_id AND expires_at > v_now_ms;
      IF v_sess_cnt <> 1 THEN
        ROLLBACK; SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Sesion owner invalida o expirada';
      END IF;
    ELSEIF p_auth_kind = 'api_token' THEN
      SELECT scopes_json INTO v_tok_scopes FROM api_tokens WHERE id = CAST(p_auth_credential_id AS UNSIGNED) AND user_id = p_actor_user_id;
      IF v_tok_scopes IS NOT NULL AND JSON_CONTAINS(v_tok_scopes, '"read_only"') THEN
        ROLLBACK; SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Token read_only no puede liberar reservas';
      END IF;
    ELSE
      ROLLBACK; SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'auth_kind invalido';
    END IF;

    SELECT role, status, organization_id INTO v_u_role, v_u_status, v_u_org FROM users WHERE id = p_actor_user_id;
    IF v_u_role <> 'owner' OR v_u_status <> 'active' OR v_u_org <> p_organization_id THEN
      ROLLBACK; SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Solo un owner activo de la organizacion puede liberar reservas manualmente';
    END IF;
    SET v_target_status = 'released';
    SET v_ledger_actor_type = 'user';
    SET v_ledger_actor_id = CAST(p_actor_user_id AS CHAR);
    SET p_system_principal_id = NULL;

  ELSE
    CALL sp_assert_system_session(p_system_principal_id, 'budget:sweep_expired', p_organization_id, 1, v_now_ms);
    IF v_res_exp > v_now_ms THEN
      ROLLBACK;
      SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'No se puede expirar una reserva que aun no vence segun reloj servidor';
    END IF;
    SET v_target_status = 'expired';
    SET v_ledger_actor_type = 'system';
    SET v_ledger_actor_id = p_system_principal_id;
  END IF;

  IF v_res_status IN ('released','expired') AND v_prev_rel_key = p_release_idempotency_key THEN
    COMMIT;
    SELECT r.*, 1 AS idempotent_replay FROM budget_reservations r WHERE r.id = p_reservation_id;
  ELSEIF v_res_status <> 'held' THEN
    ROLLBACK;
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Reserva ya liquidada o en estado incompatible para liberacion';
  ELSE
    UPDATE budget_reservations
      SET status = v_target_status,
          release_idempotency_key = p_release_idempotency_key,
          settled_at = v_now_ms
      WHERE id = p_reservation_id;

    UPDATE execution_budgets
      SET reserved_tokens_active = reserved_tokens_active - v_res_tok,
          reserved_tool_calls_active = reserved_tool_calls_active - v_res_tool,
          updated_at = v_now_ms
      WHERE id = v_budget_id;

    INSERT INTO budget_ledger (
      id, organization_id, budget_id, root_execution_id, execution_id, step_id, reservation_id,
      actor_type, actor_id, system_principal_id, entry_type,
      delta_reserved_tokens, delta_reserved_tools,
      over_budget_tokens_after, over_budget_tools_after, created_at
    ) VALUES (
      UUID(), p_organization_id, v_budget_id, v_root_id, v_exec_id, v_step_id, p_reservation_id,
      v_ledger_actor_type, v_ledger_actor_id, IF(v_target_status = 'expired', 'expire', 'release'),
      -CAST(v_res_tok AS SIGNED), -CAST(v_res_tool AS SIGNED),
      v_over_tok, v_over_tool, v_now_ms
    );
    COMMIT;

    SELECT r.*, 0 AS idempotent_replay FROM budget_reservations r WHERE r.id = p_reservation_id;
  END IF;
END$$

DROP PROCEDURE IF EXISTS sp_budget_sweep_expired$$
CREATE PROCEDURE sp_budget_sweep_expired(IN p_principal_id VARCHAR(64))
BEGIN
  DECLARE v_now_ms BIGINT UNSIGNED;
  DECLARE v_done INT DEFAULT 0;
  DECLARE v_res_id CHAR(36);
  DECLARE v_org VARCHAR(64);
  DECLARE cur_exp CURSOR FOR
    SELECT id, organization_id FROM budget_reservations
    WHERE status = 'held' AND expires_at <= FLOOR(UNIX_TIMESTAMP(NOW(3)) * 1000)
    LIMIT 200;
  DECLARE CONTINUE HANDLER FOR NOT FOUND SET v_done = 1;

  CALL sp_assert_system_session(p_principal_id, 'budget:sweep_expired', '*', 1, v_now_ms);

  OPEN cur_exp;
  sweep_loop: LOOP
    FETCH cur_exp INTO v_res_id, v_org;
    IF v_done = 1 THEN LEAVE sweep_loop; END IF;
    CALL sp_budget_release(
      v_res_id, v_org, 'system_sweeper',
      NULL, NULL, NULL, NULL, NULL,
      p_principal_id, CONCAT('sweep_exp_', v_res_id)
    );
  END LOOP;
  CLOSE cur_exp;
END$$

DROP PROCEDURE IF EXISTS sp_approval_decide$$
CREATE PROCEDURE sp_approval_decide(
  IN p_approval_id CHAR(36),
  IN p_organization_id VARCHAR(64),
  IN p_auth_kind VARCHAR(16),
  IN p_auth_credential_id VARCHAR(128),
  IN p_actor_user_id BIGINT UNSIGNED,
  IN p_decision VARCHAR(16),
  IN p_note TEXT
)
BEGIN
  DECLARE v_now_ms BIGINT UNSIGNED;
  DECLARE v_role, v_status, v_user_org VARCHAR(64);
  DECLARE v_app_status VARCHAR(24);
  DECLARE v_norm_decision VARCHAR(16);
  DECLARE v_sess_cnt INT;
  DECLARE v_tok_scopes JSON;

  SET v_now_ms = FLOOR(UNIX_TIMESTAMP(NOW(3)) * 1000);
  SET v_norm_decision = CASE LOWER(TRIM(p_decision))
    WHEN 'approve' THEN 'approved'
    WHEN 'approved' THEN 'approved'
    WHEN 'reject' THEN 'rejected'
    WHEN 'rejected' THEN 'rejected'
    ELSE NULL
  END;

  IF v_norm_decision IS NULL THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Decision invalida';
  END IF;

  START TRANSACTION;
  IF p_auth_kind = 'session' THEN
    SELECT COUNT(*) INTO v_sess_cnt FROM sessions WHERE id = p_auth_credential_id AND user_id = p_actor_user_id AND expires_at > v_now_ms;
    IF v_sess_cnt <> 1 THEN
      ROLLBACK; SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Sesion invalida o expirada';
    END IF;
  ELSEIF p_auth_kind = 'api_token' THEN
    SELECT scopes_json INTO v_tok_scopes FROM api_tokens WHERE id = CAST(p_auth_credential_id AS UNSIGNED) AND user_id = p_actor_user_id;
    IF v_tok_scopes IS NOT NULL AND JSON_CONTAINS(v_tok_scopes, '"read_only"') THEN
      ROLLBACK; SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Token read_only no autorizado';
    END IF;
  ELSE
    ROLLBACK; SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'auth_kind invalido';
  END IF;

  SELECT role, status, organization_id INTO v_role, v_status, v_user_org
    FROM users WHERE id = p_actor_user_id FOR SHARE;
  IF v_role <> 'owner' OR v_status <> 'active' OR v_user_org <> p_organization_id THEN
    ROLLBACK; SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Prohibido: solo owner activo de la organizacion puede aprobar o rechazar';
  END IF;

  SELECT status INTO v_app_status FROM approvals WHERE id = p_approval_id AND organization_id = p_organization_id FOR UPDATE;
  IF v_app_status IS NULL OR v_app_status <> 'pending' THEN
    ROLLBACK; SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Aprobacion inexistente o no pending';
  END IF;

  UPDATE approvals
    SET status = v_norm_decision,
        decided_by = p_actor_user_id,
        decided_by_role = 'owner',
        decided_at = v_now_ms,
        decision_note = p_note
    WHERE id = p_approval_id AND status = 'pending';

  INSERT INTO security_audit_log (
    id, organization_id, actor_type, actor_id, event_type, target_table, target_id, details_json, created_at
  ) VALUES (
    UUID(), p_organization_id, 'user', CAST(p_actor_user_id AS CHAR),
    CONCAT('approval_', v_norm_decision), 'approvals', p_approval_id,
    JSON_OBJECT('decided_by_role', 'owner', 'auth_kind', p_auth_kind, 'note', p_note), v_now_ms
  );
  COMMIT;

  SELECT * FROM approvals WHERE id = p_approval_id;
END$$

DROP PROCEDURE IF EXISTS sp_approval_consume$$
CREATE PROCEDURE sp_approval_consume(
  IN p_approval_id CHAR(36),
  IN p_organization_id VARCHAR(64),
  IN p_expected_tool VARCHAR(100),
  IN p_expected_payload_sha256 CHAR(64)
)
BEGIN
  DECLARE v_now_ms BIGINT UNSIGNED;
  DECLARE v_status, v_role VARCHAR(24);
  DECLARE v_tool VARCHAR(100);
  DECLARE v_sha CHAR(64);
  DECLARE v_exp, v_consumed BIGINT UNSIGNED;

  SET v_now_ms = FLOOR(UNIX_TIMESTAMP(NOW(3)) * 1000);
  START TRANSACTION;
  SELECT status, decided_by_role, tool_name, payload_sha256, expires_at, consumed_at
    INTO v_status, v_role, v_tool, v_sha, v_exp, v_consumed
    FROM approvals WHERE id = p_approval_id AND organization_id = p_organization_id FOR UPDATE;

  IF v_status IS NULL OR v_status <> 'approved' OR v_role <> 'owner' OR v_consumed IS NOT NULL THEN
    ROLLBACK; SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Aprobacion invalida, ya consumida o sin firma owner';
  END IF;
  IF v_exp IS NOT NULL AND v_exp <= v_now_ms THEN
    ROLLBACK; SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Aprobacion expirada';
  END IF;
  IF v_tool <> p_expected_tool OR v_sha <> p_expected_payload_sha256 THEN
    ROLLBACK; SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Payload o herramienta no coincide';
  END IF;

  UPDATE approvals SET status = 'consumed', consumed_at = v_now_ms
    WHERE id = p_approval_id AND status = 'approved' AND consumed_at IS NULL;
  COMMIT;
END$$

-- ----------------------------------------------------------------------------
-- 3. GRANTS Y PRIVILEGIOS EXPLÍCITOS (M0 AISLADA)
-- ----------------------------------------------------------------------------

-- nexora_app_m0: privilegios acotados exclusivamente a nexora_m0_test (sin acceso a procedures SYSTEM)
GRANT SELECT, INSERT, UPDATE, DELETE ON nexora_m0_test.users TO 'nexora_app_m0'@'%';
GRANT SELECT, INSERT, UPDATE, DELETE ON nexora_m0_test.sessions TO 'nexora_app_m0'@'%';
GRANT SELECT, INSERT, UPDATE, DELETE ON nexora_m0_test.api_tokens TO 'nexora_app_m0'@'%';
GRANT SELECT, INSERT, UPDATE, DELETE ON nexora_m0_test.provider_keys TO 'nexora_app_m0'@'%';
GRANT SELECT, INSERT, UPDATE, DELETE ON nexora_m0_test.conversations TO 'nexora_app_m0'@'%';
GRANT SELECT, INSERT, UPDATE, DELETE ON nexora_m0_test.messages TO 'nexora_app_m0'@'%';
GRANT SELECT, INSERT, UPDATE ON nexora_m0_test.providers TO 'nexora_app_m0'@'%';
GRANT SELECT, INSERT, UPDATE ON nexora_m0_test.models TO 'nexora_app_m0'@'%';
GRANT SELECT, INSERT ON nexora_m0_test.request_log TO 'nexora_app_m0'@'%';
GRANT SELECT, INSERT, UPDATE, DELETE ON nexora_m0_test.agents TO 'nexora_app_m0'@'%';
GRANT SELECT, INSERT, UPDATE, DELETE ON nexora_m0_test.projects TO 'nexora_app_m0'@'%';
GRANT SELECT, INSERT, UPDATE, DELETE ON nexora_m0_test.tasks TO 'nexora_app_m0'@'%';
GRANT SELECT, INSERT, UPDATE ON nexora_m0_test.executions TO 'nexora_app_m0'@'%';
GRANT SELECT, INSERT, UPDATE ON nexora_m0_test.execution_steps TO 'nexora_app_m0'@'%';
GRANT SELECT, INSERT ON nexora_m0_test.artifacts TO 'nexora_app_m0'@'%';
GRANT SELECT, INSERT, UPDATE ON nexora_m0_test.tool_executions TO 'nexora_app_m0'@'%';
GRANT SELECT, INSERT, UPDATE ON nexora_m0_test.approvals TO 'nexora_app_m0'@'%';
GRANT SELECT, INSERT, UPDATE, DELETE ON nexora_m0_test.integrations_state TO 'nexora_app_m0'@'%';
GRANT SELECT, INSERT, UPDATE ON nexora_m0_test.memory_entries TO 'nexora_app_m0'@'%';
GRANT SELECT, INSERT ON nexora_m0_test.memory_history TO 'nexora_app_m0'@'%';
GRANT SELECT ON nexora_m0_test.execution_budgets TO 'nexora_app_m0'@'%';
GRANT SELECT ON nexora_m0_test.budget_reservations TO 'nexora_m0_test'@'%';
GRANT SELECT ON nexora_m0_test.budget_ledger TO 'nexora_app_m0'@'%';
GRANT SELECT, INSERT ON nexora_m0_test.security_audit_log TO 'nexora_app_m0'@'%';

GRANT EXECUTE ON PROCEDURE nexora_m0_test.sp_approval_decide TO 'nexora_app_m0'@'%';
GRANT EXECUTE ON PROCEDURE nexora_m0_test.sp_approval_consume TO 'nexora_app_m0'@'%';
GRANT EXECUTE ON PROCEDURE nexora_m0_test.sp_budget_plan_initialize TO 'nexora_app_m0'@'%';
GRANT EXECUTE ON PROCEDURE nexora_m0_test.sp_budget_reserve TO 'nexora_app_m0'@'%';
GRANT EXECUTE ON PROCEDURE nexora_m0_test.sp_budget_reservation_expand TO 'nexora_app_m0'@'%';
GRANT EXECUTE ON PROCEDURE nexora_m0_test.sp_budget_consume TO 'nexora_app_m0'@'%';
GRANT EXECUTE ON PROCEDURE nexora_m0_test.sp_budget_release TO 'nexora_app_m0'@'%';

-- nexora_sys_worker_m0: privilegios para daemons system en nexora_m0_test
GRANT EXECUTE ON PROCEDURE nexora_m0_test.sp_system_authenticate TO 'nexora_sys_worker_m0'@'%';
GRANT EXECUTE ON PROCEDURE nexora_m0_test.sp_system_revoke_session TO 'nexora_sys_worker_m0'@'%';
GRANT EXECUTE ON PROCEDURE nexora_m0_test.sp_budget_sweep_expired TO 'nexora_sys_worker_m0'@'%';
GRANT SELECT ON nexora_m0_test.budget_reservations TO 'nexora_sys_worker_m0'@'%';
GRANT SELECT, INSERT ON nexora_m0_test.security_audit_log TO 'nexora_sys_worker_m0'@'%';
GRANT SELECT, INSERT ON nexora_m0_test.memory_history TO 'nexora_sys_worker_m0'@'%';

DELIMITER ;
