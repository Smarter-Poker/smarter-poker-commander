import sys
import numpy as np
from PIL import Image
from scipy import ndimage as ndi
src, dst = sys.argv[1], sys.argv[2]
a = np.asarray(Image.open(src).convert('RGBA')).astype(np.float64)
r, g, b, al = a[...,0], a[...,1], a[...,2], a[...,3]
H, W = r.shape
yy, xx = np.mgrid[0:H, 0:W]; cx, cy = (W-1)/2, (H-1)/2
d = np.hypot(np.maximum(np.abs(xx-cx)-(cx-cy), 0), yy-cy)
Y = 0.299*r + 0.587*g + 0.114*b
# rail light: cyan-white (green close to blue, well above red), near the edge
ringw = np.clip((g - r - 14)/22, 0, 1) * np.clip((g - 0.72*b)/(0.1*b + 8), 0, 1)
bright = (Y > 150) & (d > 200) & (d < 250)
ringw = np.where(bright, 1.0, ringw)
ringw = np.where((d > 200) & (d < 256), ringw, 0)
ring = ringw > 0.35
ring = ndi.binary_closing(ring, iterations=2)
barrier = ndi.binary_dilation(ring, iterations=2)
# outside region = connected to the image border through non-barrier pixels
lab, n = ndi.label(~barrier)
border = set(np.unique(np.concatenate([lab[0], lab[-1], lab[:,0], lab[:,-1]]))) - {0}
outside = np.isin(lab, list(border))
rail = outside & (al > 0)
print('ring px', ring.sum(), 'rail px', rail.sum(), 'felt px', ((~outside) & ~barrier).sum())
def lerp(c0, c1, t): t = t[...,None]; return np.array(c0)*(1-t) + np.array(c1)*t
DEEP, FACE, HI = (0x10,0x1d,0x51), (0x2d,0x53,0xd3), (0x3b,0x71,0xe5)
t = Y/255
ringcol = np.where((t < 0.45)[...,None], lerp(DEEP, FACE, np.clip(t/0.45,0,1)), lerp(FACE, HI, np.clip((t-0.45)/0.55,0,1)))
BLACK, LEATHER_HI = (11,13,16), (58,62,70)
railcol = lerp(BLACK, LEATHER_HI, np.clip((Y-20)/90, 0, 1)**1.25)
rgb = a[...,:3].copy()
rgb = np.where(rail[...,None], railcol, rgb)
w = np.where(barrier, np.maximum(ringw, ring*1.0), 0)[...,None]
w = np.clip(w, 0, 1)
rgb = np.where(barrier[...,None], rgb*(1-w) + ringcol*w, rgb)
# barrier pixels that are not ring and lie outside -> rail colour already via rgb? ensure rail tone for non-ring barrier pixels on rail side
out = np.dstack([np.clip(np.round(rgb),0,255), al]).astype(np.uint8)
Image.fromarray(out, 'RGBA').save(dst, 'WEBP', quality=90, method=6)
