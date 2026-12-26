"""Builds the conifer atlas from the CC0 twig scan (Poly Haven fir_tree_01).

Usage: atlas.py <folder of the scan> <output folder> <overview picture>

tree_c: rgb needle and bark colour, a needle coverage
tree_n: rg normal xy, b depth of the snow lying on top, a ambient occlusion
"""
# /// script
# dependencies = ["pillow", "numpy", "scipy"]
# ///
import math
import sys
import numpy as np
from PIL import Image
from scipy import ndimage

SRC, OUT, SHOT = sys.argv[1:4]
rng = np.random.default_rng(7)
SS = 2
SIZE = 1024


def load(name):
    return np.asarray(Image.open(f'{SRC}/fir_tree_01_{name}').convert('RGB'), np.float32) / 255


diff, nor = load('twig_diff_2k.png'), load('twig_nor_gl_2k.png')
alpha = np.asarray(Image.open(f'{SRC}/fir_tree_01_twig_alpha_2k.png').convert('L'), np.float32) / 255
# x0, y0, x1, y1 and the stem foot of every usable twig
BOX = {2: (1333, 79, 1924, 759, 1656), 3: (384, 92, 881, 641, 626), 5: (1007, 529, 1295, 822, 1108),
       7: (622, 816, 1323, 1592, 990), 8: (1295, 923, 1964, 1703, 1616), 4: (1100, 199, 1210, 471, 1145)}
TW = {}
lab, _ = ndimage.label(ndimage.binary_dilation(alpha > 0.35, iterations=3))
for k, (x0, y0, x1, y1, fx) in BOX.items():
    a = alpha[y0:y1, x0:x1].copy()
    l = lab[y0:y1, x0:x1]
    a[l != np.bincount(l[l > 0]).argmax()] = 0
    TW[k] = (np.dstack([diff[y0:y1, x0:x1], nor[y0:y1, x0:x1], a]), fx - x0, y1 - y0)


def canvas(w, h):
    c = np.zeros((h * SS, w * SS, 7), np.float32)
    c[..., 3:6] = (0.5, 0.5, 1)
    return c


def stamp(c, k, x, y, ang, length, shade=1.0, flip=False):
    """Places twig k with its foot at x, y (final pixels); ang = 0 points up, clockwise."""
    img, fx, h = TW[k]
    s = length * SS / h
    ca, sa = math.cos(ang), math.sin(ang)
    H, W = c.shape[:2]
    r = int(length * SS * 1.15) + 3
    cx, cy = x * SS, y * SS
    X0, X1, Y0, Y1 = max(0, int(cx - r)), min(W, int(cx + r)), max(0, int(cy - r)), min(H, int(cy + r))
    if X1 <= X0 or Y1 <= Y0:
        return
    yy, xx = np.mgrid[Y0:Y1, X0:X1].astype(np.float32)
    dx, dy = xx + 0.5 - cx, yy + 0.5 - cy
    u, v = (dx * ca + dy * sa) / s, (-dx * sa + dy * ca) / s
    if flip:
        u = -u
    co = np.array([v + h, u + fx])
    sig = max(0.0, 0.5 / s - 0.5)
    lay = [ndimage.map_coordinates(ndimage.gaussian_filter(img[..., i], sig) if sig > 0.3 else img[..., i], co, order=1, cval=0.0) for i in range(7)]
    a = np.clip(lay[6] * 1.25, 0, 1)
    p = np.maximum(lay[6], 1e-3)
    col = np.clip(np.dstack(lay[:3]) * shade, 0, 1)
    nx, ny = lay[3] * 2 - 1, lay[4] * 2 - 1
    if flip:
        nx = -nx
    n = np.dstack([(nx * ca + ny * sa) * 0.5 + 0.5, (-nx * sa + ny * ca) * 0.5 + 0.5, lay[5]])
    d = c[Y0:Y1, X0:X1]
    a3 = a[..., None]
    d[..., :3] = d[..., :3] * (1 - a3) + col * a3
    d[..., 3:6] = d[..., 3:6] * (1 - a3) + n * a3
    d[..., 6] = 1 - (1 - d[..., 6]) * (1 - a)


def stem(c, pts, r0, r1, col=(0.21, 0.15, 0.1)):
    H, W = c.shape[:2]
    yy, xx = np.mgrid[0:H, 0:W].astype(np.float32)
    best = np.full((H, W), 1e9, np.float32)
    for (ax, ay), (bx, by), t0, t1 in pts:
        ax, ay, bx, by = ax * SS, ay * SS, bx * SS, by * SS
        L = max(1e-3, math.hypot(bx - ax, by - ay))
        t = np.clip(((xx - ax) * (bx - ax) + (yy - ay) * (by - ay)) / L ** 2, 0, 1)
        d = np.hypot(xx - ax - t * (bx - ax), yy - ay - t * (by - ay)) - SS * (r0 + (r1 - r0) * (t0 + (t1 - t0) * t))
        best = np.minimum(best, d)
    a = np.clip(0.5 - best, 0, 1)[..., None]
    c[..., :3] = c[..., :3] * (1 - a) + np.array(col) * a
    c[..., 6] = np.maximum(c[..., 6], a[..., 0])


def frond(w, h, n, spread, seed):
    """Spruce branch seen from above: foot at the bottom centre."""
    r = np.random.default_rng(seed)
    c = canvas(w, h)
    cx = w / 2
    bend = r.uniform(-0.04, 0.04) * w
    ax = lambda t: cx + bend * math.sin(t * 3.0)
    ay = lambda t: h * (1 - 0.94 * t) - 2
    items = []
    for i in range(n):
        t = 0.05 + 0.87 * (i / (n - 1)) ** 0.92
        for side in (-1, 1):
            env = (min(1, t / 0.16) ** 0.7) * (1 - t) ** 0.72 * 1.28
            L = w * 0.60 * env * spread * r.uniform(0.78, 1.12) + w * 0.09
            ang = side * (1.12 - 0.42 * t + r.uniform(-0.13, 0.13))
            items.append((t + r.uniform(-0.015, 0.015), ang, L, int(r.choice([2, 3, 7, 7, 8]))))
    items.sort(key=lambda q: q[0])
    for t, ang, L, k in items:
        stamp(c, k, ax(t), ay(t), ang, L, r.uniform(0.75, 1.12), r.random() < 0.5)
    stem(c, [((ax(a), ay(a)), (ax(a + 0.1), ay(a + 0.1)), a, a + 0.1) for a in np.arange(0, 0.95, 0.1)], h * 0.0075, 1.0)
    for i in range(7):
        t = 0.2 + 0.75 * i / 6
        stamp(c, 4, ax(t), ay(t), r.uniform(-0.3, 0.3), h * 0.13, 0.95, r.random() < 0.5)
    stamp(c, 7, ax(0.86), ay(0.86), 0.0, h * 0.15, 1.0)
    # Snow settles where twigs are dense: widest over the axis, thin towards the tips.
    cov = ndimage.gaussian_filter(c[..., 6], w * 0.035 * SS)
    nz = ndimage.gaussian_filter(r.standard_normal(cov.shape), w * 0.018 * SS)
    nz /= nz.std()
    lump = ndimage.gaussian_filter(r.standard_normal(cov.shape), w * 0.05 * SS)
    lump /= lump.std()
    yy = np.linspace(0, 1, cov.shape[0])[:, None]
    tip = np.clip(yy / 0.10, 0, 1) * np.clip((1 - yy) / 0.05, 0, 1)
    snow = np.clip((cov - 0.24) * 1.75 + 0.075 * nz + 0.09 * lump, 0, 1) * tip
    # Occlusion grows towards the trunk.
    ao = np.broadcast_to(1 - 0.55 * np.clip((yy - 0.45) / 0.55, 0, 1) ** 1.3, cov.shape)
    return c, snow, ao


def curtain(w, h):
    """Side twigs that hang below a branch; the branch runs along the top edge."""
    r = np.random.default_rng(21)
    c = canvas(w, h)
    for i in range(30):
        x = w * (0.03 + 0.94 * (i + r.uniform(-0.3, 0.3)) / 29)
        env = 0.55 + 0.45 * math.sin(math.pi * min(1, max(0, x / w)) ** 0.8)
        stamp(c, int(r.choice([2, 3, 7, 8, 4])), x, 3, math.pi + r.uniform(-0.22, 0.22), h * env * r.uniform(0.6, 0.95), r.uniform(0.55, 0.95), r.random() < 0.5)
    snow = np.zeros(c.shape[:2], np.float32)
    yy = np.linspace(0, 1, c.shape[0])[:, None]
    return c, snow, np.broadcast_to(0.55 + 0.35 * yy, snow.shape)


def larch(w, h):
    """Bare winter branch with short shoots."""
    r = np.random.default_rng(5)
    c = canvas(w, h)
    seg = []
    for i in range(9):
        seg.append(((w / 2 + 3 * math.sin(i), h * (1 - i * 0.108) - 1), (w / 2 + 3 * math.sin(i + 1), h * (1 - (i + 1) * 0.108) - 1), i / 9, (i + 1) / 9))
    for i in range(17):
        t = 0.08 + 0.85 * i / 16
        side = 1 if i % 2 else -1
        L = w * 0.62 * (1 - t) ** 0.6 * r.uniform(0.7, 1.05)
        a = side * r.uniform(0.75, 1.05)
        x, y = w / 2, h * (1 - 0.97 * t)
        for j in range(3):
            nx, ny = x + math.sin(a) * L / 3, y - math.cos(a) * L / 3
            seg.append(((x, y), (nx, ny), 0.55 + 0.13 * j, 0.68 + 0.13 * j))
            for s2 in (-1, 1):
                b = a + s2 * 0.8
                seg.append(((nx, ny), (nx + math.sin(b) * L * 0.2, ny - math.cos(b) * L * 0.2), 0.9, 1.0))
            x, y, a = nx, ny, a - side * 0.12
    stem(c, seg, 3.2, 0.55, (0.34, 0.25, 0.16))
    cov = ndimage.gaussian_filter(c[..., 6], 2.2 * SS)
    nz = ndimage.gaussian_filter(r.standard_normal(cov.shape), 3 * SS)
    nz /= nz.std()
    return c, np.clip((cov - 0.22) * 1.5 + 0.12 * nz, 0, 1), np.ones_like(cov)


def pillow(w, h):
    """Snow cushion: solid, with a crumbled outline."""
    c = canvas(w, h)
    H, W = c.shape[:2]
    yy, xx = np.mgrid[0:H, 0:W].astype(np.float32)
    x, y = (xx / W) * 2 - 1, (yy / H) * 2 - 1
    r = np.random.default_rng(3)
    nz = ndimage.gaussian_filter(r.standard_normal((H, W)), 7 * SS)
    nz = nz / nz.std() + 0.6 * (lambda q: q / q.std())(ndimage.gaussian_filter(r.standard_normal((H, W)), 3 * SS))
    s = np.clip((1 - np.abs(x) ** 3 - np.abs(y) ** 6) * 1.6 + 0.16 * nz, 0, 1)
    g = ndimage.gaussian_filter(nz, 2 * SS)
    gy, gx = np.gradient(g)
    c[..., 3] = np.clip(0.5 - gx * 3, 0, 1)
    c[..., 4] = np.clip(0.5 + gy * 3, 0, 1)
    c[..., :3] = 0.2
    return c, s, np.ones_like(s)


def bark(w, h):
    d = Image.open(f'{SRC}/fir_tree_01_bark_diff_1k.jpg').convert('RGB').resize((w * SS, h * SS), Image.LANCZOS)
    n = Image.open(f'{SRC}/fir_tree_01_bark_nor_gl_1k.jpg').convert('RGB').resize((w * SS, h * SS), Image.LANCZOS)
    c = np.dstack([np.asarray(d, np.float32) / 255, np.asarray(n, np.float32) / 255, np.ones((h * SS, w * SS), np.float32)])
    z = np.zeros((h * SS, w * SS), np.float32)
    return c, z, z + 1


col = np.zeros((SIZE, SIZE, 4), np.float32)
aux = np.zeros((SIZE, SIZE, 4), np.float32)
aux[..., :2] = 0.5
aux[..., 3] = 1


def put(x, y, w, h, tile, pad=4):
    c, snow, ao = tile
    f = lambda q: q.reshape(h, SS, w, SS, -1).mean((1, 3)).squeeze()
    a = f(c[..., 6])
    rgb = f(c[..., :3] * c[..., 6:7]) / np.maximum(a, 1e-3)[..., None]
    nn = f(c[..., 3:6])
    sn = f(snow)
    edge = np.ones((h, w), np.float32)
    edge[:, :pad] = edge[:, -pad:] = 0
    edge[:pad] = 0
    # Colour is spread outwards so that filtering never picks up black.
    m = a > 0.25
    if m.any() and not m.all():
        idx = ndimage.distance_transform_edt(~m, return_distances=False, return_indices=True)
        rgb = np.where(m[..., None], rgb, rgb[idx[0], idx[1]])
    col[y:y + h, x:x + w, :3] = rgb
    col[y:y + h, x:x + w, 3] = a * (edge if h != 320 else 1)
    aux[y:y + h, x:x + w, :2] = nn[..., :2]
    aux[y:y + h, x:x + w, 2] = sn * (edge if h != 320 else 1)
    aux[y:y + h, x:x + w, 3] = f(np.array(ao, np.float32)[..., None])


put(0, 0, 448, 1024, frond(448, 1024, 15, 1.0, 11))
put(448, 0, 384, 768, frond(384, 768, 12, 1.0, 12))
put(448, 768, 512, 256, curtain(512, 256))
put(832, 0, 192, 512, larch(192, 512))
put(832, 512, 192, 192, pillow(192, 192))
put(960, 704, 64, 320, bark(64, 320))
save = lambda a, p: Image.fromarray((np.clip(a, 0, 1) * 255 + 0.5).astype(np.uint8), 'RGBA').save(p, quality=86, method=6, exact=True, alpha_quality=90)
save(col, f'{OUT}/tree_c.webp')
save(aux, f'{OUT}/tree_n.webp')
bg = np.array([0.45, 0.55, 0.7])
sa = np.clip((aux[..., 2:3] - 0.18) / 0.12, 0, 1)
view = bg * (1 - col[..., 3:]) + col[..., :3] * col[..., 3:]
view = view * (1 - sa) + 0.95 * sa
Image.fromarray((np.hstack([bg * (1 - col[..., 3:]) + col[..., :3] * col[..., 3:], view]) * 255).clip(0, 255).astype(np.uint8)).save(SHOT, quality=88)
