"""Lists the separate twigs of the fir atlas (bounding boxes in pixels) and writes an overview picture."""
# /// script
# dependencies = ["pillow", "numpy", "scipy"]
# ///
import sys
import numpy as np
from PIL import Image, ImageDraw
from scipy import ndimage

src, out = sys.argv[1], sys.argv[2]
d = Image.open(f'{src}/fir_tree_01_twig_diff_2k.png').convert('RGB')
a = Image.open(f'{src}/fir_tree_01_twig_alpha_2k.png').convert('L')
A = np.asarray(a) > 90
lab, n = ndimage.label(ndimage.binary_dilation(A, iterations=3))
img = Image.composite(d, Image.new('RGB', d.size, (255, 0, 255)), a)
dr = ImageDraw.Draw(img)
for k, s in enumerate(ndimage.find_objects(lab)):
    h, w = s[0].stop - s[0].start, s[1].stop - s[1].start
    if h * w < 20000:
        continue
    print(k + 1, 'x', s[1].start, s[1].stop, 'y', s[0].start, s[0].stop, 'fill', round(float((lab[s] == k + 1).mean()), 2))
    dr.rectangle([s[1].start, s[0].start, s[1].stop, s[0].stop], outline=(0, 255, 0), width=4)
    dr.text((s[1].start + 10, s[0].start + 10), str(k + 1), fill=(255, 255, 0), font_size=60)
img.resize((1024, 1024)).save(out, quality=88)
