#!/usr/bin/env bash
# Apaga sólo lo que levantó arrancar.sh (usa los pid de logs/; no mata por nombre).
set -euo pipefail

# El proyecto se busca a sí mismo: se puede mudar de carpeta sin tocar este archivo.
PROYECTO="${PROYECTO:-$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)}"
LOGS="$PROYECTO/logs"

apagar() { # apagar <nombre> <patron-de-cmdline>
  local pid_file="$LOGS/$1.pid" pid patron
  patron="$2"
  [ -f "$pid_file" ] || { echo "  $1: no hay registro, nada que apagar"; return; }
  pid=$(cat "$pid_file")
  if [ -n "$pid" ] && kill -0 "$pid" 2>/dev/null; then
    # Verifico que el PID siga siendo el proceso nuestro: un PID reciclado no debe morir.
    if tr '\0' ' ' < "/proc/$pid/cmdline" | grep -qE "$patron"; then
      kill "$pid" && echo "  $1 (pid $pid) detenido" && rm -f "$pid_file"
    else
      echo "  $1: el pid $pid ya no es $1, dejo el registro por las dudas"
    fi
  else
    echo "  $1: no corre"
    rm -f "$pid_file"
  fi
}

if [[ "${1:-}" == "--con-dsh" ]]; then
  apagar dsh '/dsh(\s|$)|@deepseek-ai/dsh'
fi
apagar api 'server/src/index\.js'
