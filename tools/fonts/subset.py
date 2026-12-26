"""Makes the interface font from Encode Sans: python subset.py <EncodeSans.ttf> <out.woff2>

"Encode Sans" is a reserved font name, so the modified font carries its own name.
"""
import io
import sys

from fontTools import subset
from fontTools.ttLib import TTFont
from fontTools.varLib import instancer

src, dst = sys.argv[1], sys.argv[2]
font = TTFont(src)
font = instancer.instantiateVariableFont(font, {"wdth": (75, 100), "wght": (400, 800)})
buf = io.BytesIO()
font.save(buf)
buf.seek(0)
font = TTFont(buf)
opts = subset.Options()
opts.flavor = "woff2"
opts.layout_features = ["kern", "liga", "tnum", "ccmp", "locl", "mark", "mkmk", "case"]
opts.name_IDs = ["*"]
opts.notdef_outline = True
s = subset.Subsetter(opts)
codes = list(range(0x20, 0x7F)) + list(range(0xA0, 0x180))
codes += [0x2013, 0x2014, 0x2018, 0x2019, 0x201A, 0x201C, 0x201D, 0x201E, 0x2026, 0x2030, 0x2032, 0x2033, 0x2212, 0x2009, 0x202F, 0x2248, 0x2264, 0x2265]
s.populate(unicodes=codes)
s.subset(font)
# tabular figures must not widen the slash of "km/h"
slash = font.getBestCmap()[ord("/")]
gsub = font["GSUB"].table
for rec in gsub.FeatureList.FeatureRecord:
    if rec.FeatureTag == "tnum":
        for i in rec.Feature.LookupListIndex:
            for st in gsub.LookupList.Lookup[i].SubTable:
                getattr(st, "ExtSubTable", st).mapping.pop(slash, None)
for rec in font["name"].names:
    if rec.nameID in (1, 3, 4, 6, 16, 18, 25):
        rec.string = rec.toUnicode().replace("Encode Sans", "Zjazd Sans").replace("EncodeSans", "ZjazdSans")
subset.save_font(font, dst, opts)
print("names:", {(r.nameID, r.toUnicode()[:60]) for r in font["name"].names if r.nameID < 26})
print("slash:", slash, "advance", font["hmtx"][slash])
cmap = font.getBestCmap()
need = "áäčďéíĺľňóôŕšťúýžÁÄČĎÉÍĹĽŇÓÔŔŠŤÚÝŽüößàèêç°©−–„“×·"
print("missing:", [c for c in need if ord(c) not in cmap])
print("features:", sorted({f.FeatureTag for f in font["GSUB"].table.FeatureList.FeatureRecord}))
print("axes:", [(a.axisTag, a.minValue, a.maxValue) for a in font["fvar"].axes])
