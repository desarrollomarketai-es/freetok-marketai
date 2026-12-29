# NEXORA

Router de LLMs gratuitos con un único endpoint compatible con OpenAI.
Inspirado en [freellmapi](https://github.com/tashfeenahmed/freellmapi).

Un backend Node (sin paso de compilación) + un frontend Vite/React/Tailwind v4.
La base de datos es SQLite vía `node:sqlite`, así que no hay dependencias nativas.

## Arrancar

```bash
npm install
./arrancar.sh
```

Levanta el router y el agente dsh, y te imprime la URL del navegador con su token.
Es idempotente: lo que ya está corriendo lo respeta.

- Tablero + API: http://localhost:8787 (sirve la UI compilada desde `web/dist`)
- Endpoint compatible con OpenAI: `http://localhost:8787/v1`
- dsh: http://127.0.0.1:3080 (el token de la URL es de un solo uso; sale en `logs/dsh.log`)
- Parar: `./parar.sh` (deja dsh vivo) · `./parar.sh --con-dsh` (apaga los dos)
- Consumo de la prueba: `node scripts/consumo.mjs` (pedidos y tokens de las últimas 24 h, por proveedor)

## Identidad y migración desde FreeTok

El nombre oficial del sistema es **NEXORA**. Las variables nuevas usan el prefijo `NEXORA_*`.
Durante la transición se aceptan variables `FREETOK_*` como compatibilidad heredada; si se usan,
el servidor emite una advertencia. Configurá primero la variable `NEXORA_*` equivalente.

- Datos: `NEXORA_DATA` (directorio, por defecto `data/`).
- Base SQLite: `NEXORA_DB_FILE`; por defecto se usa `data/nexora.db`.
- Clave maestra: `NEXORA_MASTER_KEY` (hexadecimal, 32 bytes).
- Si sólo existe `data/freetok.db`, NEXORA continúa utilizándola sin moverla ni sobrescribirla.
  Cuando exista `nexora.db`, esa base tendrá prioridad. La migración física del archivo debe
  hacerse con el servidor detenido y una copia de seguridad; no se realiza automáticamente.

El identificador del proveedor compatible para clientes OpenCode/dsh es `nexora`.
Los nombres de cabecera y variables antiguas se mantienen temporalmente como alias de entrada.

Si querés la UI con recarga en caliente en vez de la versión compilada, usá `npm run dev`
(API en 8787, Vite en 5173).

Registrate desde la UI. Algunos proveedores (Kilo, LLM7, OVH) responden **sin API key**,
así que el chat funciona apenas creás la cuenta.

## Apuntar un cliente externo

```bash
curl http://localhost:8787/v1/chat/completions \
  -H "Authorization: Bearer ftk_TU_TOKEN" \
  -H "content-type: application/json" \
  -d '{"model":"kilo-auto/free","messages":[{"role":"user","content":"hola"}]}'
```

El token se crea en **Tokens API**. Acepta sesión de navegador o token.

Cualquier cliente que hable OpenAI-compatible sirve, incluidos los agentes de
código. `GET /v1/models` sólo lista los ids que el router puede atender hoy; ese
id es una **ruta**, no un modelo fijo: el router prueba proveedor por proveedor.

Para un agente la prueba que importa es `tools` + `stream`. El reemisor de SSE
sólo pasaba chunks con `content` o `reasoning`, así que un `delta.tool_calls` se
perdía y el cliente veía un `[DONE]` vacío. Ahora también reemite deltas de
herramienta, el `role` inicial y el `finish_reason`. Se verifica con:

```bash
node scripts/dsh-probe.mjs gpt-oss-120b deepseek-v4-flash   # NEXORA_API_KEY en el entorno
```

### DeepSeek Harness (`dsh`)

El profile `web` lee su capa de usuario de `~/.dsh/profiles/web/cordis.patch.yml`
y las claves de `~/.dsh/.env` (`settings.yaml` quedó obsoleto: se migra solo y se
renombra a `.imported`). Un provider propio entra como cualquier otro:

```yaml
- id: llm-pi-ai
  config:
    providers:
      nexora:
        displayName: NEXORA
        apiKeyEnv: NEXORA_API_KEY
        api: openai-completions
        baseURL: http://localhost:8787/v1
        models:
          - id: gpt-oss-120b
            contextWindow: 131072   # obligatorio, y debe ser entero positivo
            maxTokens: 8192
```

`dsh --profile web --dump-config` compone el árbol sin levantar nada: es la forma
de validar un patch antes de reiniciar. `agent-default-model` elige cuál de esos
ids arranca.

## Cargar tus claves

Dos caminos, en **Proveedores y claves**:

- **Una por una**: la tarjeta de cada proveedor tiene "Obtener clave" (el enlace de registro) y un
  campo para pegarla.
- **Importar un backup**: si ya tenés las claves en un JSON exportado de otra herramienta, pegalo
  o cargá el archivo. `POST /api/providers/import` acepta mapas `{"groq": "gsk_…"}`, listas de
  cuentas `[{provider, api_key}]`, objetos anidados y hasta claves indexadas por URL base; empareja
  el nombre contra el catálogo (id, nombre, host, y alias tipo "Google AI Studio" → Gemini).

La importación es en dos pasos: sin `apply` devuelve **qué reconoció y qué descartó** con las claves
enmascaradas (`gsk_TE…5566`), y sólo al confirmar se cifran y escriben en la bóveda. El texto pegado
se borra de la pantalla después. Cada proveedor importado sale de cualquier pausa que tuviera: una
clave nueva es una cuenta con saldo propio, no la que se quedó sin crédito.

## Cómo enruta

1. El modelo pedido se busca en `models`; si varios proveedores lo sirven, todos son candidatos.
   Quedan afuera los modelos que el listado declara incapaces de chat y, en un proveedor sin clave,
   los que el propio proveedor marca como pagos.
   El id virtual `auto` (listado en `GET /v1/models`) no busca un modelo: recorre el catálogo
   **un modelo por proveedor**, ordenado por saldo, primero los que ya contestaron con
   herramientas (`models.supports_tools`, marcado por `scripts/dsh-probe.mjs --record`) y tope de
   8 intentos. Sirve para el caso en que un modelo está agotado en *todos* sus proveedores: en
   vez de un 502 el pedido pasa al siguiente modelo. Se gasta y registra el modelo real, así que
   Analytics dice quién contestó, no "auto".
2. Los candidatos se ordenan por **saldo restante** (`headroom`): primero se gasta el proveedor
   con más margen, para tener uno sano en reserva.
3. Se recorre la lista saltando proveedores **en pausa** y modelos ya bloqueados.
   Si el id exacto se agotó en todos, se agregan hasta **4 proveedores que sirven el mismo modelo
   escrito de otra forma** (`shape()` compara el último tramo del id sin mayúsculas, sin separadores
   y sin sufijos `:free`/`-latest`): `deepseek-ai/DeepSeek-V4-Flash` de HuggingFace y
   `DeepSeek-V4-Flash` de SimpleLLM son el mismo modelo que `deepseek-v4-flash`, y antes el router
   los ignoraba y devolvía 502 con el catálogo lleno al lado.
4. Un **429** primero se clasifica por ventana, porque dice dos cosas opuestas (`isRateLimitWindow`):
   - **palabras de saldo** (`credit`, `balance`, `allotment`, `monthly`, `usage limit`, `por día`)
     mandan sobre cualquier aviso corto: ninguna cuenta sin crédito se renueva en 180 segundos.
   - sin esas palabras, **"demasiado rápido"** (el cuerpo habla de *rate limit*/*per minute*/*slow
     down*, o el `Retry-After` y el reseteo anunciado son de ≤ 10 min, o el proveedor sólo publica
     `rpm`): es un **límite de velocidad**. Rebote de 5 s a 10 min **sin strike**. Un agente de código
     dispara decenas de pedidos por minuto; si esto se confundiera con saldo agotado, la segunda
     señal apagaría el tier gratuito hasta medianoche. Medido: ElectronHub dijo "Try again in 180
     seconds" y quedó estacionado 12 h.
   - **"modelo de pago"** (`Paid Model`, `Credits Required`) no castiga al proveedor: bloquea ese
     modelo 30 min y deja que los gratis del mismo catálogo sigan saliendo.
   - **cuota del día agotada**: *estaciona* el proveedor en `provider_state` (persiste al reiniciar):
     - 1ª vez: respeta el reseteo que el proveedor anuncia en sus headers.
     - 2ª vez consecutiva: ignora ese aviso (ya mintió una vez) y estaciona hasta el próximo
       mediodía UTC, o sea hasta que renueve el saldo diario.
     - Sin señal de reseteo: 15 min de rebote, con tope de 2 días para que un header mal leído
       no deshabilite un proveedor por una semana.
     - **Una respuesta buena borra las strikes** (`noteSuccess`): sin eso el contador sólo subía y
       el proveedor quedaba para siempre en modo "ignoro avisos cortos".
5. Un **429/5xx/error de red** sin señal de cuota, o un **upstream que no contesta las cabeceras
   en 90 s** (`NEXORA_UPSTREAM_TIMEOUT_MS`, y sólo hasta la primera cabecera: un stream que ya
   empezó se deja correr), es un *fallo transitorio*: backoff corto y se prueba el candidato
   siguiente. Sin plazo, un proveedor colgado se quedaba con el pedido para siempre y la rotación
   automática no llegaba nunca al que sí respondía.
6. Un **400/404** bloquea *sólo ese modelo*: si no, una sola respuesta mala sacaría del aire
   las decenas de modelos restantes de ese proveedor.
7. Un **401 con clave guardada** enfría el proveedor 5 min. Un **403** bloquea **sólo ese modelo**
   30 min, con o sin clave: casi siempre dice "esta clave no puede usar ESTE modelo" (los relays
   reservan ids para planes pago, o piden verificación de cuenta), y enfriar al proveedor sacaría
   del aire sus otros cientos de modelos. Medido: un 403 de ElectronHub por un modelo `:free`
   dejó 390 modelos de chat fuera con la razón "clave rechazada". Un **401 sin clave** (proveedor
   que se anunciaba gratuito) bloquea sólo ese modelo: el gateway jubiló ese tier, no la cuenta.
8. Si todos los candidatos fallan, el 502 explica **por qué cayó cada uno**
   (`"kilo: http 401: PAID_MODEL_AUTH_REQUIRED | ovh: en pausa por falta de crédito"`), en el
   mensaje y en `error.attempts`.
9. Cada intento queda en `request_log`, que alimenta Analíticas y el panel de cuotas.

## Descubrimiento de tiers gratuitos

`/api/discovery/probe` sondea el `/models` público de cada proveedor, mide latencia y
**registra automáticamente** los modelos que no estaban en el catálogo. También lista qué
fuentes de documentación sobre tiers gratuitos están accesibles.

Cuando el proveedor publica el precio de cada modelo, el sondeo guarda `free_tier`
(`1` = cuesta $0, `0` = cobra, `NULL` = no lo dice). Un gateway tipo Kilo lista 401 modelos de
los cuales **sólo 17 son gratuitos**: sin esa marca el router ofrecería 384 puertas que devuelven
401. Los modelos `free_tier = 0` de un proveedor sin clave quedan fuera de `/v1/models`.

Cada gateway dice "gratis" con su propio vocabulario (`is_free`, `pricing.free`, el sufijo `:free`
del id, precios en `input/output` en vez de `prompt/completion`), así que se leen todas las formas
en lugar de mirar un solo campo.

El sondeo guarda además `supports_chat`, porque varios listados mezclan chat con embeddings, TTS,
imagen y transcripción: ElectronHub publica 628 modelos de los cuales 238 no atienden
`/chat/completions`, y en OVH `whisper-large-v3` está marcado $0 pero devuelve 404. Donde el
listado no declara modalidades se guarda `NULL` y decide el runtime.

OVH es la excepción documentada en `providers.keyless_chat = 1`: sus precios publicados son los de
la cuenta pago y el tier anónimo contesta 200 igual (verificado 2026-10-26 con
`Meta-Llama-3_3-70B-Instruct` y `gpt-oss-120b`). Confiar ciegamente en `free_tier` ahí cerraba las
únicas puertas gratuitas de chat que quedaban.

Es una herramienta de **descubrimiento y verificación**: te dice qué sigue vivo y te deja el
enlace de registro. No crea cuentas ni obtiene claves por vos — eso violaría los términos de
los proveedores y convertiría el router en un problema legal.

## Catálogo

`server/src/providers/registry.js` tiene 24 proveedores. Ninguna `base_url` está adivinada: cada
ruta se probó con `GET /models` y contra una ruta inexistente, para distinguir "existe pero pide
clave" (401) de "no existe" (404). Los 11 que faltaban (`cohere`, `huggingface`, `agnes`, `ainative`,
`electronhub`, `iteracompute`, `kenari`, `llmtr`, `router9`, `septor`, `simplellm`) salieron del
código del proyecto que generó el backup del usuario, github.com/tashfeenahmed/freellmapi, y se
verificaron contra el endpoint real antes de darlos de alta. `firecrawl` y `parallel` también
estaban en ese backup pero son APIs de scraping y búsqueda, no de chat: no tienen lugar en un router
de chat.

Los límites `rpm`/`requests_per_day` quedan en `null` cuando el proveedor no publica número.
Inventarlos es peor que no tenerlos: el router los usa para ordenar candidatos por saldo restante.

## Seguridad

- Contraseñas: `scrypt` (N=16384) con salt aleatorio por usuario.
- Claves de proveedor: AES-256-GCM, IV nuevo por secreto, tag de autenticación verificado.
- La clave maestra vive en `data/.vault.key` (0600) o en `NEXORA_MASTER_KEY` (hex, 32 bytes).
- Tokens de API: se guarda sólo el hash SHA-256; el valor completo se muestra una vez.
- Sesión: cookie `HttpOnly` + `SameSite=Lax`.

`data/` está gitignoreado. Si compartís la carpeta, compartís las claves cifradas y la
maestra: **no lo hagas**.

## Estructura

```
server/src/
  index.js            bootstrap y montaje de rutas
  config.js           puertos, rutas de datos, clave maestra
  lib/db.js           schema SQLite
  lib/crypto.js       scrypt + AES-256-GCM + hashing de tokens
  lib/auth.js         sesiones, middleware, cookies
  lib/seed.js         catálogo -> base de datos
  lib/discovery.js    sondeo de /models y registro de modelos nuevos
  router/engine.js    selección de proveedor, cooldown, fallback
  routes/             auth, providers, chat, v1, discovery
web/src/
  lib/                api client, theme, auth context
  components/         Layout + primitivas UI
  pages/              Login, Chat, Providers, Models, Overview, Analytics, Discovery, Tokens
```

## Los límites publicados caducan

`server/src/providers/registry.js` tiene los rate limits que cada proveedor publicó.
Cambian sin aviso. La columna `verified_at` del catálogo existe exactamente para eso:
la UI distingue "lo dice el archivo" de "el sondeo lo confirmó hace 5 minutos".
