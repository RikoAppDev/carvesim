"""Resort definitions. Coordinates are WGS84; the local frame is centred on (lat, lon)."""
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
SRC = ROOT / "data-src"
WORK = SRC / "work"
OUT = ROOT / "public" / "resorts"

CELL = 2.0
FAR_CELL = 40.0
FAR_HALF = 20000.0

RESORTS = {
    "wengen": dict(
        name="Wengen", country="CH", region="Berner Oberland, Jungfrau Region",
        lat=46.5960, lon=7.9440, half=(3200.0, 3200.0), h0=1900.0,
        dem="swiss",
    ),
    "kitzbuhel": dict(
        name="Kitzbühel", country="AT", region="Tirol, Kitzbüheler Alpen",
        lat=47.4260, lon=12.3700, half=(3200.0, 3200.0), h0=1300.0,
        dem="tirol",
    ),
    "verbier": dict(
        name="Verbier", country="CH", region="Valais, 4 Vallées",
        lat=46.0800, lon=7.2792, half=(3240.0, 3240.0), h0=2300.0,
        dem="swiss",
    ),
    "stmoritz": dict(
        name="St. Moritz", country="CH", region="Engadin, Corviglia",
        lat=46.5057, lon=9.8150, half=(3240.0, 3240.0), h0=2300.0,
        dem="swiss",
    ),
    "jasna": dict(
        name="Jasná", country="SK", region="Nízke Tatry, Chopok",
        lat=48.9550, lon=19.5900, half=(3200.0, 3200.0), h0=1400.0,
        dem="slovakia",
    ),
}
