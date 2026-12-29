#!/usr/bin/env bash
# Levanta el router NEXORA y el agente dsh. Idempotente: lo que ya está arriba, lo deja.
set -euo pipefail

# El proyecto se busca a sí mismo: se puede mudar de carpeta sin tocar este archivo.
PROYECTO="${PROYECTO:-$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)}"
PUERTO_API="${PUERTO_API:-8787}"
PUERTO_DSH="${PUERTO_DSH:-3080}"
LOGS="$PROYECTO/logs"
CLAVE_DSH="$HOME/.dsh/.env"
mkdir -p "$LOGS"

en_uso() { ss -ltn 2>/dev/null | grep -qE "127\.0\.0\.1:$1|\*:$1 "; }
esperar() { # esperar <url> <segundos> <desc>
  for _ in $(seq "$2"); do
    curl -fsS --max-time 2 "$1" >/dev/null 2>&1 && return 0
    sleep 1
  done
  echo "  ✗ $3 no respondió en $2 s (mira $LOGS)"; return 1
}

echo "· NEXORA API"
if en_uso "$PUERTO_API"; then
  echo "  ya corre en http://localhost:$PUERTO_API"
else
  cd "$PROYECTO"
  [ -f web/dist/index.html ] || { echo "  compilando el tablero…"; npm run build -w web >/dev/null; }
  nohup node server/src/index.js > "$LOGS/api.log" 2>&1 & echo $! > "$LOGS/api.pid"
  esperar "http://localhost:$PUERTO_API/api/health" 25 "la API"
  echo "  ✓ http://localhost:$PUERTO_API  (tablero en la misma dirección)"
fi

# Sin clave válida el agente muere en el primer pedido; conviene saberlo acá.
NEXORA_KEY=$(sed -n 's/^NEXORA_API_KEY=//p' "$CLAVE_DSH" 2>/dev/null | tail -1)\n[ -n "$NEXORA_KEY" ] || NEXORA_KEY=$(sed -n 's/^NEXORA_API_KEY=//p' "$CLAVE_DSH" 2>/dev/null | tail -1)
if [ -z "$NEXORA_KEY" ]; then
  echo "  ! falta NEXORA_API_KEY en $CLAVE_DSH — dsh no podrá llamar al router"
else
  CODIGO=$(curl -s -o /dev/null -w '%{http_code}' -H "Authorization: Bearer $NEXORA_KEY" \
    "http://localhost:$PUERTO_API/v1/models")
  [ "$CODIGO" = 200 ] && echo "  ✓ token del router aceptado" || echo "  ! el router respondió $CODIGO al token de dsh"
fi

echo "· dsh (agente)"
if en_uso "$PUERTO_DSH"; then
  echo "  ya corre en http://localhost:$PUERTO_DSH — la URL con token está en $LOGS/dsh.log"
else
  # /usr/bin/dsh es el "Distributed Shell" de Debian, no el harness: hay que buscar el de npm.
  DSH_BIN="${DSH_BIN:-}"
  if [ -z "$DSH_BIN" ]; then
    for ruta in "$HOME"/.npm/_npx/*/node_modules "$HOME"/.nvm/versions/node/*/lib/node_modules; do
      candidato="$ruta/@deepseek-ai/dsh"
      [ -d "$candidato" ] && DSH_BIN="$ruta/.bin/dsh" && break
    done
  fi
  if [ -z "$DSH_BIN" ] || [ ! -x "$DSH_BIN" ]; then
    echo "  ! no encuentro @deepseek-ai/dsh instalado; instalá el CLI o fijá DSH_BIN=<ruta>"
    exit 1
  fi
  nohup "$DSH_BIN" --profile web --no-open > "$LOGS/dsh.log" 2>&1 & echo $! > "$LOGS/dsh.pid"
  # La señal real de listo es la línea con el token; el puerto abre recién al final del arranque.
  for _ in $(seq 90); do grep -q "dsh web: http" "$LOGS/dsh.log" 2>/dev/null && break; sleep 1; done
  echo "  ✓ dsh $("$DSH_BIN" --version 2>/dev/null || echo '?')"
  if grep -q "dsh web: http" "$LOGS/dsh.log"; then
    grep -oE "http://127\.0\.0\.1:$PUERTO_DSH[^ \"']*" "$LOGS/dsh.log" | tail -1 | sed 's/^/  URL de acceso (token válido una sola vez):\n    /'
  else
    echo "  ✗ dsh no llegó a publicar su URL (mira $LOGS/dsh.log)"
  fi
fi

echo
echo "Para programar: abrí la URL de dsh y escribí el pedido."
echo "El tablero de NEXORA (proveedores, crédito restante, pedidos) está en http://localhost:$PUERTO_API"
echo "Para apagar todo: ./parar.sh"
