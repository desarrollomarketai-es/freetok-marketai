// Free-tier provider catalogue.
//
// Rate limits here are what each provider published at the time of writing; they
// drift. `server/src/lib/discovery.js` re-probes the /models endpoints and stamps
// `verified_at`, so the UI can show how stale a row is instead of trusting this file.
//
// needs_key: 0 means the endpoint answers without any credential, so the router
// works out of the box before the user registers a single key.
export const PROVIDERS = [
  {
    id: 'kilo', name: 'Kilo Code', base_url: 'https://api.kilo.ai/api/gateway',
    signup_url: null, docs_url: 'https://kilo.ai/docs',
    needs_key: 0, rpm: 200, requests_per_day: null,
    notes: 'Sin API key ni registro, pero sólo para los modelos que el propio gateway marca como gratuitos (los terminados en :free y kilo-auto/free). El resto del catálogo pide sesión.',
    models: [],
  },
  {
    id: 'llm7', name: 'LLM7.io', base_url: 'https://api.llm7.io/v1',
    signup_url: 'https://api.llm7.io', docs_url: 'https://llm7.io',
    needs_key: 1, rpm: 60, requests_per_day: 250,
    notes: 'El listado de modelos es público, pero /chat/completions responde 401 sin clave.',
    models: [
      { model_id: 'gpt-oss-120b', label: 'GPT-OSS 120B', context_length: 131072 },
      { model_id: 'deepseek-r1', label: 'DeepSeek R1', context_length: 65536 },
    ],
  },
  {
    id: 'ovh', name: 'OVHcloud AI Endpoints', base_url: 'https://oai.endpoints.kepler.ai.cloud.ovh.net/v1',
    signup_url: null, docs_url: 'https://docs.ovhcloud.com/en/guides/ai/ai-endpoints',
    needs_key: 0, keyless_chat: 1, rpm: 2, requests_per_day: null,
    notes: 'Anónimo, muy restringido (2 RPM). Sirve como respaldo de emergencia. Su listado publica precios por token que corresponden a la cuenta pago: el tier anónimo igual contesta 200 a los modelos de chat. Los que no son chat (whisper, TTS, Stable Diffusion) devuelven 404 en /chat/completions.',
    models: [
      { model_id: 'Meta-Llama-3_3-70B-Instruct', label: 'Llama 3.3 70B', context_length: 131072 },
      { model_id: 'gpt-oss-120b', label: 'GPT-OSS 120B', context_length: 131072 },
    ],
  },
  {
    id: 'groq', name: 'Groq', base_url: 'https://api.groq.com/openai/v1',
    signup_url: 'https://console.groq.com/keys', docs_url: 'https://console.groq.com/docs/rate-limits',
    needs_key: 1, rpm: 30, requests_per_day: 1000, tokens_per_day: 100000,
    notes: 'Inferencia muy rápida. El techo diario llega antes de lo que parece.',
    models: [
      { model_id: 'llama-3.3-70b-versatile', label: 'Llama 3.3 70B', context_length: 131072 },
      { model_id: 'openai/gpt-oss-120b', label: 'GPT-OSS 120B', context_length: 131072 },
    ],
  },
  {
    id: 'openrouter', name: 'OpenRouter', base_url: 'https://openrouter.ai/api/v1',
    signup_url: 'https://openrouter.ai/settings/keys', docs_url: 'https://openrouter.ai/docs/api-reference/limits',
    needs_key: 1, rpm: 20, requests_per_day: 50,
    notes: 'Modelos con sufijo :free. Techo diario bajo pero cobertura enorme.',
    models: [
      { model_id: 'meta-llama/llama-3.3-70b-instruct:free', label: 'Llama 3.3 70B (free)', context_length: 131072 },
      { model_id: 'deepseek/deepseek-chat-v3-0324:free', label: 'DeepSeek V3 (free)', context_length: 163840 },
    ],
  },
  {
    id: 'gemini', name: 'Google Gemini', base_url: 'https://generativelanguage.googleapis.com/v1beta/openai',
    signup_url: 'https://aistudio.google.com/apikey', docs_url: 'https://ai.google.dev/gemini-api/docs/rate-limits',
    needs_key: 1, rpm: 10, requests_per_day: 250,
    notes: 'En el tier free Google usa tus prompts para mejorar el producto. Ojo: el tier free NO está disponible para todo proyecto — con la clave del backup Google respondió 403 "The Gemini API free tier is not available for this project" en todos los modelos (2026-10-26); pide subir billing.',
    models: [
      { model_id: 'gemini-3.8-flash', label: 'Gemini 3.8 Flash', context_length: 1048576 },
      { model_id: 'gemini-3.5-flash', label: 'Gemini 3.5 Flash', context_length: 1048576 },
    ],
  },
  {
    id: 'mistral', name: 'Mistral AI', base_url: 'https://api.mistral.ai/v1',
    signup_url: 'https://console.mistral.ai/api-keys', docs_url: 'https://docs.mistral.ai/getting-started/limits',
    needs_key: 1, rpm: 1, requests_per_day: null,
    notes: 'Mistral ya no publica números fijos: mirá tus límites en el panel.',
    models: [
      { model_id: 'mistral-small-latest', label: 'Mistral Small', context_length: 32768 },
      { model_id: 'open-mistral-nemo', label: 'Mistral Nemo', context_length: 131072 },
    ],
  },
  {
    id: 'nvidia', name: 'NVIDIA NIM', base_url: 'https://integrate.api.nvidia.com/v1',
    signup_url: 'https://build.nvidia.com', docs_url: 'https://docs.nvidia.com/nim',
    needs_key: 1, rpm: 40, requests_per_day: 10000,
    notes: 'Requiere cuenta de NVIDIA Developer Program.',
    models: [
      { model_id: 'meta/llama-3.3-70b-instruct', label: 'Llama 3.3 70B (NIM)', context_length: 131072 },
      { model_id: 'deepseek-ai/deepseek-r1', label: 'DeepSeek R1 (NIM)', context_length: 65536 },
    ],
  },
  {
    id: 'cerebras', name: 'Cerebras', base_url: 'https://api.cerebras.ai/v1',
    signup_url: 'https://cloud.cerebras.ai', docs_url: 'https://inference-docs.cerebras.ai/rate-limits',
    needs_key: 1, rpm: 30, requests_per_day: null,
    notes: 'Muy rápido en Qwen/Llama destilados.',
    models: [
      { model_id: 'llama-3.1-8b', label: 'Llama 3.1 8B', context_length: 131072 },
      { model_id: 'qwen-3-32b', label: 'Qwen 3 32B', context_length: 131072 },
    ],
  },
  {
    id: 'aionlabs', name: 'Aion Labs', base_url: 'https://api.aionlabs.ai/v1',
    signup_url: 'https://api.aionlabs.ai', docs_url: 'https://www.aionlabs.ai/docs',
    needs_key: 1, rpm: 15, requests_per_day: 20000,
    notes: 'Techo expresado en tokens por día.',
    models: [
      { model_id: 'aion-labs/aion-1.0', label: 'Aion 1.0', context_length: 131072 },
    ],
  },
  {
    id: 'zai', name: 'Z AI (GLM)', base_url: 'https://open.bigmodel.cn/api/paas/v4',
    signup_url: 'https://open.bigmodel.cn/usercenter/apikeys', docs_url: 'https://docs.z.ai',
    needs_key: 1, rpm: 1, requests_per_day: null,
    notes: 'Una sola petición concurrente en el tier free.',
    models: [
      { model_id: 'glm-4-flash', label: 'GLM-4 Flash', context_length: 128000 },
    ],
  },
  {
    id: 'siliconflow', name: 'SiliconFlow', base_url: 'https://api.siliconflow.cn/v1',
    signup_url: 'https://cloud.siliconflow.cn/account/ak', docs_url: 'https://docs.siliconflow.cn',
    needs_key: 1, rpm: null, requests_per_day: null,
    notes: 'Pide verificación de identidad china.',
    models: [
      { model_id: 'Qwen/Qwen3-32B', label: 'Qwen3 32B', context_length: 32768 },
    ],
  },
  {
    id: 'ollama', name: 'Ollama Cloud', base_url: 'https://ollama.com/v1',
    signup_url: 'https://ollama.com/settings/keys', docs_url: 'https://docs.ollama.com/api',
    needs_key: 1, rpm: null, requests_per_day: null, cost_tier: 'credits',
    notes: 'Créditos mensuales de arranque, una petición concurrente.',
    models: [
      { model_id: 'deepseek-r1:70b', label: 'DeepSeek R1 70B', context_length: 131072 },
    ],
  },

  // Base urls verificados el 2026-10-26: cada uno se pidió con GET /models y
  // contra una ruta inexistente, para distinguir "existe pero pide clave" (401)
  // de "no existe" (404). Los ids de los modelos salen del listado público de
  // cada gateway, no de suposiciones. rpm/rpd quedan en null donde el proveedor
  // no publica número: inventarlo es peor que no tenerlo, porque el router lo
  // usaría para ordenar candidatos.
  {
    id: 'cohere', name: 'Cohere', base_url: 'https://api.cohere.ai/compatibility/v1',
    signup_url: 'https://dashboard.cohere.com/api-keys', docs_url: 'https://docs.cohere.com',
    needs_key: 1, rpm: null, requests_per_day: null,
    notes: 'La capa compatible con OpenAI de Cohere. Sin clave responde 401 hasta a las rutas inventadas, así que el catálogo recién se puede leer con una cuenta cargada.',
    models: [],
  },
  {
    id: 'huggingface', name: 'HuggingFace Router', base_url: 'https://router.huggingface.co/v1',
    signup_url: 'https://huggingface.co/settings/tokens', docs_url: 'https://huggingface.co/docs/inference-providers',
    needs_key: 1, rpm: null, requests_per_day: null, cost_tier: 'credits',
    notes: 'Meta-router sobre varios backends. /models es público (133 modelos) pero ninguno viene con is_free: todos descuentan del crédito mensual de la cuenta gratuita.',
    models: [],
  },
  {
    id: 'agnes', name: 'Agnes AI', base_url: 'https://apihub.agnes-ai.com/v1',
    signup_url: 'https://platform.agnes-ai.com', docs_url: null,
    needs_key: 1, rpm: null, requests_per_day: null,
    notes: 'Clave gratuita sin tarjeta. El listado mezcla chat con endpoints de imagen y video que el router no puede usar como chat.',
    models: [
      { model_id: 'agnes-3.0-flash', label: 'Agnes 3.0 Flash', context_length: null },
      { model_id: 'agnes-2.5-pro-alpha', label: 'Agnes 2.5 Pro Alpha', context_length: null },
    ],
  },
  {
    id: 'ainative', name: 'AINative Studio', base_url: 'https://api.ainative.studio/api/v1',
    signup_url: 'https://ainative.studio', docs_url: null,
    needs_key: 1, rpm: null, requests_per_day: null,
    notes: '91 modelos públicos, ninguno marcado como free en /models. Varios ids imitan nombres de pago (claude-opus, gpt), así que el catálogo dice menos de lo que parece.',
    models: [],
  },
  {
    id: 'electronhub', name: 'ElectronHub', base_url: 'https://api.electronhub.ai/v1',
    signup_url: 'https://www.electronhub.ai', docs_url: null,
    needs_key: 1, rpm: null, requests_per_day: null,
    notes: 'Catálogo público enorme (628 modelos, 6 con is_free y 21 con sufijo :free). Los modelos :free exigen verificación telefónica de la cuenta: sin verificar responden 403 "phone verification is required" (probado 2026-10-26).',
    models: [],
  },
  {
    id: 'iteracompute', name: 'IteraCompute', base_url: 'https://api.iteracompute.com/v1',
    signup_url: 'https://iteracompute.com', docs_url: null,
    needs_key: 1, rpm: null, requests_per_day: null, cost_tier: 'credits',
    notes: 'Tier free de 30 días, sin acumulo ni sobrecosto. De 28 modelos públicos uno solo trae is_free: qwen/qwen3.8-27b.',
    models: [
      { model_id: 'qwen/qwen3.8-27b', label: 'Qwen 3.8 27B (free)', context_length: null },
    ],
  },
  {
    id: 'kenari', name: 'Kenari', base_url: 'https://kenari.id/v1',
    signup_url: 'https://kenari.id/en/docs', docs_url: 'https://kenari.id/en/docs',
    needs_key: 1, rpm: null, requests_per_day: null,
    notes: 'Catálogo indonesio: 109 rutas, 42 marcadas free. Exige el sufijo :free en el id; un modelo sin sufijo se cobra aunque exista el mismo con :free.',
    models: [
      { model_id: 'agnes-2-5-flash:free', label: 'Agnes 2.5 Flash (free)', context_length: null },
      { model_id: 'beam-1-0:free', label: 'Beam 1.0 (free)', context_length: null },
    ],
  },
  {
    id: 'llmtr', name: 'LLMTR', base_url: 'https://llmtr.com/v1',
    signup_url: 'https://llmtr.com', docs_url: null,
    needs_key: 1, rpm: null, requests_per_day: null,
    notes: '383 modelos públicos, 27 marcados free. No publica límites en /models. La clave puede venir scopeada a una lista de modelos (el 403 dice cuál), y los modelos dentro del scope igual pueden pedir credits: la clave del backup devolvió 402 "Insufficient credits".',
    models: [],
  },
  {
    id: 'router9', name: 'Router9', base_url: 'https://api.router9.com/v1',
    signup_url: 'https://api.router9.com', docs_url: null,
    needs_key: 1, rpm: null, requests_per_day: null,
    notes: '/models responde 200 incluso con clave inválida, así que un intento de listado no prueba nada sobre la credencial. 10 modelos públicos.',
    models: [],
  },
  {
    id: 'septor', name: 'Septor Labs', base_url: 'https://api.septorlabs.com/v1',
    signup_url: null, docs_url: null,
    needs_key: 1, rpm: null, requests_per_day: null,
    notes: '/models pide clave (401). Cloudflare bloquea el User-Agent por defecto de Node desde IPs de datacenter con un 403 HTML que se leería como clave rechazada. Hace auto-routing y puede devolver un modelo distinto al pedido.',
    models: [],
  },
  {
    id: 'simplellm', name: 'SimpleLLM', base_url: 'https://api.simplellm.eu/v1',
    signup_url: 'https://simplellm.eu', docs_url: null,
    needs_key: 1, rpm: null, requests_per_day: null,
    notes: '/models pide clave (401). Las rutas gratuitas llevan prefijo free- y el backend devuelve el id sin ese prefijo.',
    models: [
      { model_id: 'free-gemma-4-E4B', label: 'Gemma 4 E4B (free)', context_length: null },
      { model_id: 'free-Llama-3.1-8B-Instruct', label: 'Llama 3.1 8B (free)', context_length: null },
    ],
  },
]

export function providerById(id) {
  return PROVIDERS.find((p) => p.id === id)
}
