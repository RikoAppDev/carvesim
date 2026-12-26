#!/bin/zsh -l
# Double-click to play. The game runs only on this computer; closing this window stops it.
export PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"
cd "${0:A:h}" || exit 1
address="http://127.0.0.1:5180/"

if curl -s -o /dev/null --max-time 2 "$address"; then
  open "$address"
  echo "Hra už beží: $address"
  exit 0
fi
if [[ ! -x node_modules/.bin/vite ]]; then
  echo "Chýbajú súčasti hry. Spusti v tomto priečinku: pnpm install"
  read -k 1 "?Stlač ľubovoľný kláves."
  exit 1
fi
if [[ ! -d dist ]]; then
  echo "Pripravujem hru, chvíľu to potrvá."
  node_modules/.bin/vite build || exit 1
fi
echo "Hra sa otvorí v prehliadači. Kým hráš, nechaj toto okno otvorené."
exec node_modules/.bin/vite preview --port 5180 --strictPort --host 127.0.0.1 --open
