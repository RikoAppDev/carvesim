# CarveSim

Realistický lyžiarsky simulátor v prehliadači. Skutočné hory z výškových meraní, skutočné zjazdovky a lanovky z OpenStreetMap, lyže a sneh počítané fyzikou.

[English](README.md)

## Spustenie

Potrebuješ Node.js 22 alebo novší a pnpm.

```
pnpm install
pnpm build
pnpm preview
```

Na Macu stačí po `pnpm install` dvakrát kliknúť na `Hraj.command`. Okno terminálu nechaj počas hrania otvorené. Pri vývoji použi `pnpm dev`. Na počítači beží najlepšie v Chrome. Na telefóne a tablete sa hrá [dotykom](#dotyk).

## Čo v hre je

| Režim | Obsah |
|---|---|
| Voľná jazda | celé stredisko, lanovky a vleky, voľný terén, ostatní lyžiari |
| Preteky | zjazd, obrovský slalom a slalom proti najviac piatim súperom alebo proti času, medzičasy |
| Lyžiarska škola | osem lekcií od postoja po skok, živé rady k technike |

Strediská: Jasná, Wengen (Lauberhorn), Kitzbühel (Streif), Verbier (Bec des Rosses), St. Moritz (Corviglia).

## Ovládanie

| Akcia | Klávesnica | Gamepad |
|---|---|---|
| Zatáčanie | ← → alebo A D | ľavá páčka |
| Odrážanie a korčuľovanie, potom zjazdový postoj; do kopca výstup stromčekom | ↑ alebo W | pravá spúšť |
| Brzdenie šmykom, s klávesom zatáčania na tú stranu; v stoji úkroky do svahu | ↓ alebo S | ľavá spúšť |
| Pluh; v stoji naprieč svahom zošuchnutie | Shift alebo Q | ľavé tlačidlo |
| Skok (podrž a pusti) | medzerník | A |
| Postaviť sa do radu na lanovku; znova: preskočiť čakanie alebo jazdu | E | X |
| Posun v rade, výstup pri červenej čiare | ↑ alebo W | pravá spúšť |
| Zložiť alebo nasadiť lyže | F | B |
| Dôjsť pešo na zjazdovku | podržať F | podržať B |
| Mapa, pohľad, reštart, pauza | M, C, R, Esc | View, Y, podrž RB, Menu |

### Dotyk

Stačí jeden palec. Druhým sa môžeš popritom rozhliadať.

| Akcia | Prsty |
|---|---|
| Zatáčanie | polož palec kamkoľvek do dolnej časti obrazu a potiahni ho do strany; keď ho zdvihneš, lyže idú rovno |
| Odpich, potom zjazdový postoj; posun v rade a výstup z lanovky | potiahni hore |
| Brzdenie; úplne dole zastavenie naprieč svahom | potiahni nadol |
| Skok | podrž a pusti tlačidlo Skok, potiahnutím na ňom zatáčaš |
| Rozhliadnutie | potiahni prstom v hornej časti obrazu alebo na polovici s tlačidlom, na lanovke kdekoľvek |
| Lanovka, lyže, cesta na zjazdovku, pluh, mapa, pohľad, reštart | tlačidlá, ktoré sa ukážu, keď sa dajú použiť |

Na notebooku s dotykovou obrazovkou sa ovládanie ukáže pri prvom dotyku v hre a zmizne pri prvom klávese. Zatiaľ je vyskúšané so simulovanými prstami v prehliadačoch Chromium a WebKit a v Safari v simulátore iPhonu, na skutočných telefónoch ešte nie.

### Jazda s webkamerou

Na počítači otvor *Jazda s kamerou*, vyber jazdu a choď na miesto. Notebook polož na stôl vysoký 70 až 80 cm, obrazovku nastav zvislo a postav sa 2,5 až 3 m od nej, aby ťa kamera videla od hlavy po nohy. Hra ti povie, čo opraviť, skalibruje sa sama, keď stojíš rovno, nechá ťa vyskúšať pohyby a odpočíta štart. Potom už nepotrebuješ klávesy ani myš.

| Pohyb | Čo urobí |
|---|---|
| Náklon do strany | zatáčanie |
| Podrep a predklon | zjazdový postoj |
| Nohy široko, päty von | pluh |
| Celé telo bokom | zastavenie smykom |
| Rozpažené ruky | úplné zastavenie |
| Švih oboma rukami dole | odpich palicami |
| Výskok | skok |
| Ruka hore na sekundu | pauza; v ponuke pravá potvrdí a ľavá odíde |
| Odchod zo záberu | pauza; po návrate ideš ďalej |

Ak máš menej miesta, asi od 1,5 m sa dá lyžovať aj bez nôh v zábere. Zatáčaš trupom a zastavíš rozpažením; pluh, smyk a skok vtedy nejdú. Obraz spracúva len tvoj počítač, nikam sa neposiela.

## Ako hra vznikla

Hra vznikla s pomocou AI: kód napísal Claude Opus 5.6, Claude Sonnet 5.6 pomohol nájsť výškové dáta a skontroloval repozitár.

## Licencie

Copyright © 2026 RikoAppDev. Kód a vlastná grafika sú open source pod licenciou [GNU Affero General Public License, verzia 3](LICENSE). Môžeš ich používať, študovať, meniť aj šíriť. Ak hru šíriš ďalej alebo umožníš iným hrať upravenú verziu cez sieť, musíš im ponúknuť celý zdrojový kód pod rovnakou licenciou. Iné podmienky sa dajú dohodnúť na hello@rikoapp.dev.

Hlásenia chýb a nápady sú vítané v Issues. Pred prípravou pull requestu sa, prosím, najprv ozvi.

Licencia sa nevzťahuje na dáta a diela iných autorov: dáta stredísk v `public/resorts` majú [vlastné podmienky](public/resorts/LICENSE.md) a všetky zdroje sú v [`public/CREDITS.md`](public/CREDITS.md).

Neoficiálny projekt, nie je spojený so žiadnym strediskom, usporiadateľom pretekov ani zväzom. Názvy len opisujú skutočné miesta. Hra je na zábavu a inštruktora nenahradí.
