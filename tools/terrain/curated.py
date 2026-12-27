"""Hand-checked additions per resort: race courses, spawn points, lifts that OSM tags cannot describe, credits.
Positions are metres in the local frame (x east, z south)."""
import numpy as np

OSM = "Pistes, lifts, buildings, forests: © OpenStreetMap contributors, Open Database License (ODbL), https://www.openstreetmap.org/copyright"
COPERNICUS = (
    "Horizon: produced using Copernicus WorldDEM-30 © DLR e.V. 2010-2014 and © Airbus Defence and Space GmbH 2014-2018 "
    "provided under COPERNICUS by the European Union and ESA; all rights reserved. The organisations in charge of the "
    "Copernicus programme by law or by delegation do not incur any liability for any use of the Copernicus WorldDEM-30."
)
SWISSTOPO = "Terrain and surface model: ©swisstopo (swissALTI3D, swissSURFACE3D Raster), modified"
TIROL = "Terrain and surface model: Datenquelle: Land Tirol - data.tirol.gv.at, CC BY 4.0, modified"
SLOVAKIA = "Terrain and surface model: ÚGKK SR, DMR 5.0 and DMP 1.0, CC BY 4.0, cropped and resampled. Zdroj produktov LLS: ÚGKK SR."

CURATED = {
    "wengen": dict(
        attribution=[SWISSTOPO, OSM, COPERNICUS],
        drop_lifts=[25076446],
        # The start house stands on the race line; the game draws its own start gate.
        drop_buildings=[(207, 1120)],
        drop_ways=[373695816],
        lift_overrides={"Wengen LWM": dict(name="Wengen - Männlichen")},
        # No longer marked or groomed; kept as the off-piste classic it is known for.
        way_tags={372108313: dict(name="Oh God", diff="freeride", groomed=False)},
        # Fallboden is still standing and mapped with pylons; its replacement is only planned in OSM.
        extra_lifts=[dict(way=30080743, name="Fallboden", type="chair_lift", seats=2, speed=2.5)],
        rail_lifts=[
            dict(name="Wengernalpbahn", start=(-1773, -1002), end=(1295, 1212), gauge="800", seats=200, speed=6.0),
            dict(name="Jungfraubahn", start=(1300, 1215), end=(2370, 2385), gauge="1000", seats=230, speed=7.0),
        ],
        courses=[
            dict(
                id="lauberhorn-dh", name="Lauberhorn", discipline="DH", half=15.0, smooth=8.0,
                path=[52331677, 670568315, 670568314], **{"from": (209, 1119), "to": (-1466, 252)},
                sections=[
                    ("Start", "start"), ("Russisprung", 2180), ("Traversenschuss", 2120), ("Panoramakurve", 2000), ("Hundschopf", 1974), ("Minschkante", 1915),
                    ("Canadian Corner", 1890), ("Alpweg", 1860), ("Kernen-S", 1825), ("Wasserstation", -838, 1860), ("Langentrejen", 1735),
                    ("Haneggschuss", 1590), ("Seilersboden", 1470), ("Silberhornsprung", 1450), ("Wegscheide", 1420), ("Österreicherloch", 1390), ("Ziel-S", 1379),
                    ("Zielschuss", 1325), ("Finish", "finish"),
                ],
                # Hundschopf: the gap between the rocks is about 10 m wide. Wasserstation: 9 m tunnel under the railway,
                # which the elevation model already shows as an open cut.
                tight=[(-408, 1982, 26, 5.5, 2.4, 1.6), (-838, 1860, 34, 6.0, 3.0, 4.0)],
                jumps_at=[(-476, 2091, 30), (97, 1432, 26), (-1290, 780, 26)],
                reference=dict(time=142.58, note="course record, 18 January 2025 (Wikipedia: Lauberhorn ski races)."),
            ),
            dict(
                id="wengen-sl", name="Lauberhorn Slalom", discipline="SL", half=16.0, smooth=8.0,
                path=[52331694], **{"from": (-1046, 229), "to": (-1470, 247)},
                sections=[("Start", "start"), ("Finish", "finish")],
            ),
            dict(
                id="wengen-gs", name="Stöcki Riesenslalom", discipline="GS", half=16.0, smooth=10.0,
                path=[52331684], **{"from": (355, 640), "to": (1240, 1040)},
                sections=[("Start", "start"), ("Finish", "finish")],
            ),
        ],
        spawn_lifts=["Lauberhorn", "Wixi", "Eigernordwand", "Fallboden", "Honegg", "Läger", "Sesselbahn Männlichen", "Männlichenbahn", "Innerwengen"],
        spawns=[
            ("Lauberhorn summit", 318.0, 402.0, "freeride"),
            ("Oh God", 1866.0, 2330.0, "freeride"),
            ("Tschuggen east face", 470.0, -455.0, "freeride"),
            ("Figeler, Wengen", -1470.0, -1262.0, "school"),
        ],
        hut_min_altitude=1450,
    ),
    "kitzbuhel": dict(
        attribution=[TIROL, OSM, COPERNICUS],
        # The start house stands on the race line; the game draws its own start gate.
        drop_buildings=[(55, -27)],
        # Two mapped runs meet in front of a house wall.
        shortcuts=[((131, -121.5), (131, -152))],
        courses=[
            dict(
                id="streif-dh", name="Streif", discipline="DH", half=14.0, smooth=7.0,
                path=[1037424943, 229220048, 956695993, 229220044, 229220049, 183009202, 1472105874, 956695997, 320430167, 547439924], to=(1090, -1899),
                sections=[
                    ("Start", "start"), ("Mausefalle", 17, -200), ("Kompression", -45, -238), ("Karussell", -172, -243), ("Steilhang", -191, -334), ("Brückenschuss", -116, -474),
                    ("Gschöss", 40, -751), ("Alte Schneise", 61, -1059), ("Seidlalm", 139, -1261), ("Lärchenschuss", 296, -1517), ("Oberhausberg", 584, -1485),
                    ("Hausbergkante", 681, -1532), ("Querfahrt", 800, -1545), ("Zielschuss", 879, -1737), ("Zielsprung", 1006, -1833), ("Finish", "finish"),
                ],
                jumps_at=[(24, -192, 40), (118, -1246, 34), (683, -1531, 34), (995, -1826, 34)],
                reference=dict(time=111.58, note="course record, 25 January 1997 (Wikipedia: Streif)."),
            ),
            dict(
                id="ganslern-sl", name="Ganslernhang", discipline="SL", half=15.0, smooth=8.0,
                path=[30860855, 547439925, 547439924], **{"from": (472, -1801), "to": (1061, -1876)},
                sections=[("Start", "start"), ("Finish", "finish")],
            ),
            dict(
                id="direttissima-gs", name="Direttissima", discipline="GS", half=15.0, smooth=10.0,
                path=[30900309, 30900310], to=(-502, 1964),
                sections=[("Start", "start"), ("Finish", "finish")],
            ),
        ],
        spawn_lifts=["Hahnenkammbahn", "Steinbergkogel", "Fleckalmbahn", "Ochsalm", "Ehrenbachhöhe", "Sonnenrast", "Jufen", "Walde", "Brunn", "Ganslern", "Maierlbahn"],
        spawns=[
            ("Steinbergkogel summit", -205.0, 2655.0, "freeride"),
            ("Hahnenkamm summit", -383.0, 250.0, "freeride"),
            ("Jufen, east bowl", -400.0, 2860.0, "freeride"),
            ("Mini Streif", 1084.0, -2052.0, "school"),
        ],
        hut_min_altitude=1000,
    ),
    "verbier": dict(
        attribution=[SWISSTOPO, OSM, COPERNICUS],
        # Mostly outside the core, or a private cableway in the valley.
        drop_lifts=[1284777345, 23153650, 117860919, 1357862813],
        drop_ways=[27356178, 924811703, 924811704],
        lift_overrides={"Rouge": dict(name="Le Rouge")},
        courses=[
            dict(
                id="verbier-gs", name="Piste FIS", discipline="GS", half=15.0, smooth=10.0,
                path=[256281779],
                sections=[("Start", "start"), ("Finish", "finish")],
            ),
        ],
        spawn_lifts=["Jumbo", "Gentianes", "Attelas", "Funispace", "Lac des Vaux 1", "Lac des Vaux 2", "Chaux 2", "Chaux Express", "Mayentzet", "Médran 4"],
        spawns=[
            ("Bec des Rosses", 1610.0, 889.0, "freeride", 0.0),
            ("Mont-Fort", 3008.0, 39.0, "piste", 4.0),
            ("Mont Gelé", 114.0, -1907.0, "freeride"),
            ("Col de la Chaux", 2187.0, 585.0, "freeride"),
            ("La Chaux", -800.0, -150.0, "school"),
        ],
        # The summit lies 100 m east of the point in OpenStreetMap.
        extra_places=[("Bec des Rosses", 1610.0, 894.0, "peak")],
        hut_min_altitude=1800,
        tree_top=2300,
    ),
    "stmoritz": dict(
        attribution=[SWISSTOPO, OSM, COPERNICUS],
        # Samedan, outside the core.
        drop_lifts=[32339154, 1321449030],
        # The end of the run from the other side of the valley, whose start lies outside the core.
        drop_ways=[29183933, 223124837, 889318867, 889318868, 889318869, 918370816, 918377267, 45779505],
        way_tags={469481005: dict(name="Free Fall"), 698803262: dict(name="Engiadina")},
        lift_overrides={
            "Corviglia-Piz Nair": dict(name="Corviglia - Piz Nair"),
            "Marguns-Corviglia": dict(name="Marguns - Corviglia"),
            "Randolins-Munt da San Murezzan": dict(name="Randolins - Munt da San Murezzan"),
        },
        rail_lifts=[
            # The lower section from the village runs in a tunnel and ends below the runs.
            dict(name="Chantarella - Corviglia", start=(1561, 438), end=(327, -220), gauge="1435", seats=130, speed=8.0, bed=True),
        ],
        courses=[
            dict(
                id="corviglia-dh", name="Corviglia", discipline="DH", half=15.0, smooth=8.0,
                # Down the Free Fall, round the top stations of two chairlifts, then beside the towers of one of them down
                # the Corviglia Run. The finish lies above the flat ground where people queue for that lift.
                path=[(469481005, 0, 13), [-1112, 80], [-1060, 72], (158408892, 0, 2), [-918, 140], [-764, 205], [-519, 309], [-300, 402], (158408892, 5, 29)],
                to=(925, 934),
                sections=[("Free Fall", "start"), ("Alp Giop", 406, 1071), ("Finish", "finish")],
            ),
            dict(
                id="salastrains-gs", name="Salastrains", discipline="GS", half=15.0, smooth=10.0,
                path=[158408892], **{"from": (-72, 504), "to": (925, 934)},
                sections=[("Start", "start"), ("Finish", "finish")],
            ),
        ],
        spawn_lifts=[
            "Corviglia - Piz Nair", "Plateau Nair", "Trais Fluors", "Glüna", "Fuorcla Grischa", "Lej da la Pêsch", "Marguns - Corviglia", "Alp Giop",
            "Salastrains", "Signalbahn", "Suvretta - Randolins", "Tschainas",
        ],
        spawns=[
            ("Piz Nair summit", -2110.0, -40.0, "freeride"),
            ("Piz Grisch", -2271.0, -1360.0, "freeride"),
            ("Trais Fluors summit", 422.0, -2832.0, "freeride"),
            ("Marguns", 636.4, -1163.0, "school"),
        ],
        hut_min_altitude=1950,
        # Larch and stone pine reach higher here than spruce does elsewhere.
        tree_top=2350,
    ),
    "jasna": dict(
        attribution=[SLOVAKIA, OSM, COPERNICUS],
        courses=[
            dict(
                id="jasna-gs", name="FIS Konský Grúň", discipline="GS", half=16.0, smooth=10.0,
                path=[202740591],
                sections=[("Start", "start"), ("Finish", "finish")],
            ),
            dict(
                id="jasna-sl", name="Slalomák", discipline="SL", half=15.0, smooth=8.0,
                path=[202740828],
                sections=[("Start", "start"), ("Finish", "finish")],
            ),
        ],
        spawn_lifts=[
            "Funitel Priehyba - Chopok", "Kosodrevina - Chopok", "Rovná Hoľa - Konský Grúň", "Záhradky - Rovná Hoľa", "Otupné - Luková", "Záhradky - Priehyba",
            "Biela Púť - Koliesko", "Lúčky - Vyhliadka", "Grand - Brhliská",
        ],
        spawns=[
            ("Zadné Dereše", -1118.0, 1698.0, "piste", 1.57),
            ("Chopok, north face", 199.0, 1326.0, "freeride", 0.0),
            ("Dereše", -1260.0, 1600.0, "freeride", 0.0),
            ("Konské", 1161.0, 1500.0, "freeride", 0.0),
            ("Maxiland, Biela Púť", -484.0, -1701.0, "school"),
        ],
        hut_min_altitude=1150,
        # Spruce ends near 1550 m; dwarf pine above it lies under the snow.
        tree_top=1680,
    ),
}
