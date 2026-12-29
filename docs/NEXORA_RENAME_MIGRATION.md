# Renombrado de identidad: FreeTok → NEXORA

## Estado

La identidad oficial del producto y del runtime es **NEXORA**. El historial Git se conserva:
este cambio no reescribe commits ni borra archivos históricos.

## Compatibilidad de configuración

Las variables nuevas usan `NEXORA_*`. Durante la transición, el runtime acepta las
variables `FREETOK_*` equivalentes como fallback y emite una advertencia. Si ambas están
definidas, gana `NEXORA_*`.

Variables migradas en la configuración principal:

- `FREETOK_DATA` → `NEXORA_DATA`
- `FREETOK_MASTER_KEY` → `NEXORA_MASTER_KEY`
- `FREETOK_REGISTRATION_MODE` → `NEXORA_REGISTRATION_MODE`
- `FREETOK_DEFAULT_ROLE` → `NEXORA_DEFAULT_ROLE`
- `FREETOK_DEFAULT_ORGANIZATION_ID` → `NEXORA_DEFAULT_ORGANIZATION_ID`
- `FREETOK_INVITE_CODE` → `NEXORA_INVITE_CODE`
- `FREETOK_CORS_ORIGINS` → `NEXORA_CORS_ORIGINS`
- `FREETOK_WORKSPACE_ROOT` → `NEXORA_WORKSPACE_ROOT`
- `FREETOK_ALLOW_SELF_WORKSPACE` → `NEXORA_ALLOW_SELF_WORKSPACE`
- `FREETOK_WEB_SEARCH_PROVIDER` → `NEXORA_WEB_SEARCH_PROVIDER`
- `FREETOK_WEB_SEARCH_BASE_URL` → `NEXORA_WEB_SEARCH_BASE_URL`
- `FREETOK_WEB_SEARCH_API_KEY` → `NEXORA_WEB_SEARCH_API_KEY`
- `FREETOK_UPSTREAM_TIMEOUT_MS` → `NEXORA_UPSTREAM_TIMEOUT_MS`
- `FREETOK_RATE_LIMIT_*` → `NEXORA_RATE_LIMIT_*`

El script de arranque y la sonda dsh priorizan `NEXORA_API_KEY` y conservan
`FREETOK_API_KEY` como fallback para instalaciones existentes.

## Base SQLite: preservación de datos

- Nueva ubicación predeterminada: `data/nexora.db`.
- Si `NEXORA_DB_FILE` está definido, se respeta exactamente.
- Si existen ambas bases, se elige `nexora.db`.
- Si sólo existe `freetok.db`, se continúa usando esa base, sin copiarla, moverla,
  recrearla ni sobrescribirla.
- Si se usa explícitamente `FREETOK_DATA` sin `NEXORA_DATA`, se conserva el nombre
  histórico `freetok.db` para no romper scripts y pruebas de instalaciones anteriores.

La migración física de la base es una operación separada y debe hacerse con el proceso
detenido, backup verificado y validación posterior. Este cambio de identidad no migra
ni elimina datos.

## Identidad de aplicación

- Workspace npm: `nexora`, `@nexora/server`, `@nexora/web`.
- UI y título: NEXORA.
- Tema: `nexora.theme`, leyendo la clave antigua como fallback para conservar preferencias.
- Proveedor OpenAI-compatible de ejemplo: `nexora`.
- Cookie de sesión nueva: `nexora_session`; las sesiones `ftk_session` existentes siguen aceptándose y el logout elimina ambas.
- Los tokens API nuevos usan el prefijo `nxr_`; los tokens anteriores `ftk_` siguen funcionando porque la autenticación valida su hash, no el prefijo.
- Cabecera de perfil nueva: `x-nexora-profile`; se acepta `x-freetok-profile` como alias
  temporal de entrada.

## Pendientes explícitos

1. Ejecutar la suite completa y build en un entorno Node compatible con `node:sqlite`.
2. Reauditar las referencias históricas y los identificadores externos antes de retirar
   cualquier alias `FREETOK_*`.
3. No renombrar el repositorio remoto hasta que el cambio de código esté revisado y el
   PR integrado con autorización del propietario.
4. No conectar todavía el adaptador MariaDB al runtime: es una etapa técnica distinta.
