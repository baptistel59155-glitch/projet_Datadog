#!/bin/sh

PORTS="3001 3002 3003"
TEMP=20.0
ETAT="true"

while true; do
  for port in $PORTS; do
    # 1. Consultation de la page /thermostat
    curl -s "http://localhost:${port}/thermostat" > /dev/null

    # 2. Choix aléatoire d'une maison (1 à 5) et d'une action (0, 1 ou 2)
    MAISON=$(awk 'BEGIN{srand(); print int(rand()*5)+1}')
    ACTION=$(awk 'BEGIN{srand(); print int(rand()*3)}')

    if [ "$ACTION" -eq 0 ]; then
      # Action 0 : Augmenter la température (+0.5 °C)
      TEMP=$(awk "BEGIN { t = $TEMP + 0.5; if (t > 25.0) t = 25.0; printf \"%.1f\", t }")
    elif [ "$ACTION" -eq 1 ]; then
      # Action 1 : Baisser la température (-0.5 °C)
      TEMP=$(awk "BEGIN { t = $TEMP - 0.5; if (t < 15.0) t = 15.0; printf \"%.1f\", t }")
    else
      # Action 2 : Basculer Marche (true) / Arrêt (false)
      if [ "$ETAT" = "true" ]; then
        ETAT="false"
      else
        ETAT="true"
      fi
    fi

    # 3. Envoi de la modification au serveur
    curl -s -X POST "http://localhost:${port}/thermostat/update" \
      -H "Content-Type: application/json" \
      -d "{\"id\":${MAISON},\"targetTemp\":${TEMP},\"isOn\":${ETAT}}" > /dev/null
  done

  sleep 2
done
