# Identidad única del sistema: NEXORA

## Norma

El nombre **NEXORA** es la única identidad admitida en el código, configuración,
documentación operativa, interfaz, integraciones, scripts y pruebas.

- Variables de entorno: exclusivamente `NEXORA_*`.
- Base SQLite: exclusivamente `data/nexora.db` (o la ruta explícita `NEXORA_DB_FILE`).
- Cookie de sesión: exclusivamente `nexora_session`.
- Prefijo de tokens API: exclusivamente `nxr_`.
- Claves de tema del navegador: exclusivamente `nexora.theme`.
- Cabeceras de integración: exclusivamente `x-nexora-*`.
- Paquetes: `nexora`, `@nexora/server`, `@nexora/web`.

No se mantienen alias, fallback, nombres alternativos ni compatibilidad de identidad
con productos o runtimes anteriores. Las instalaciones deben configurarse directamente
con los identificadores NEXORA.

## Datos

La aplicación utiliza `data/nexora.db` como única base SQLite predeterminada.
No realiza búsquedas automáticas de otras bases ni abre archivos con nombres alternativos.
Cualquier migración de datos debe ser explícita, revisada y ejecutada como una operación
independiente antes de iniciar NEXORA.

## Historial de versiones

El historial Git conserva los commits anteriores como trazabilidad técnica. La identidad
vigente del árbol de código y de las versiones nuevas es exclusivamente NEXORA.
