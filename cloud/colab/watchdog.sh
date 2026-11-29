#!/usr/bin/env bash
# Ponto de entrada estável do watchdog (chamado pelo bootstrap.sh e pelo keeper.py).
# Uso: watchdog.sh [minutos_de_ociosidade]   (padrão: CODEBIT_IDLE_MINUTES ou 60; 0 desativa)
# A lógica fica em watchdog.py: relógio de ociosidade, supervisão do keeper e do
# codebit-server, sync com o Drive e diário da VM.
exec python3 "$(dirname "$0")/watchdog.py" "$@"
