#!/usr/bin/env python3
# docs/marketing/social-media/publish-kits/2026-12-03-buildos-standup/carousel-v2/tools/cans-cutout.py
"""Cuts the six cans out of DJ's lineup photo with a white outline around each, on a transparent background.

usage: python3 cans-cutout.py <photo.jpg|heic> <out.png>
Uses Apple Vision (cutout.swift, on-device) for the subject mask, then splits it into one region per can.
The split lines and the Diet Coke / box cut are tuned to IMG_3861 at 2400px wide.
"""
import subprocess, sys, tempfile
from pathlib import Path
from PIL import Image, ImageDraw, ImageFilter
import numpy as np

src, out = sys.argv[1], sys.argv[2]
COKE_BOX = (1890, 440, 2400, 1320)  # Diet Coke only: left of it is the Bum can, above it the box
here = Path(__file__).resolve().parent
with tempfile.TemporaryDirectory() as T:
    photo = f'{T}/p.jpg'
    subprocess.run(['sips', '-s', 'format', 'jpeg', '-Z', '2400', src, '--out', photo], check=True, capture_output=True)
    subprocess.run(['swift', str(here / 'cutout.swift'), photo, f'{T}/m_'], check=True, capture_output=True)
    img = Image.open(photo).convert('RGB')
    m = np.array(Image.open(f'{T}/m_1.png').convert('L')) > 127
    # The Diet Coke sits in front of the Bum can and a box, so the whole-photo mask can't tell them apart.
    # Cutting out a crop of just the Diet Coke gives its own clean silhouette.
    img.crop(COKE_BOX).save(f'{T}/coke.jpg')
    subprocess.run(['swift', str(here / 'cutout.swift'), f'{T}/coke.jpg', f'{T}/c_'], check=True, capture_output=True)
    coke_crop = np.array(Image.open(f'{T}/c_1.png').convert('L')) > 127

H, W = m.shape
yy, xx = np.mgrid[0:H, 0:W]
F = lambda a, f, n: np.array(Image.fromarray((a * 255).astype('uint8')).filter(f(n))) > 127
m = F(F(m, ImageFilter.MinFilter, 9), ImageFilter.MaxFilter, 9)            # drop specks
inv = Image.fromarray(((~m) * 255).astype('uint8')).copy()
ImageDraw.floodfill(inv, (0, 0), 128)
m = np.array(inv) != 128                                                     # fill holes
coke = np.zeros_like(m)
x0, y0, x1, y1 = COKE_BOX
coke[y0:y1, x0:x1] = coke_crop
coke = F(F(coke, ImageFilter.MinFilter, 5), ImageFilter.MaxFilter, 5)
# Smooth the edge (a can's outline has no bumps): blur the mask and re-threshold.
coke = np.array(Image.fromarray((coke * 255).astype('uint8')).filter(ImageFilter.GaussianBlur(9))) > 127
regions = [m & (xx < 350), m & (xx >= 350) & (xx < 793), m & (xx >= 793) & (xx < 1172),
           m & (xx >= 1172) & (xx < 1580),
           m & (xx >= 1580) & (xx < 1965) & ~coke,                            # Bum, minus the Diet Coke in front
           coke]
cans = np.zeros_like(m)
band = np.zeros_like(m)
for r in regions:
    cans |= r
    band |= F(r, ImageFilter.MaxFilter, 11) & ~F(r, ImageFilter.MinFilter, 3)
rgba = np.dstack([np.array(img), np.zeros((H, W), 'uint8')])
rgba[cans, 3] = 255
rgba[band] = (255, 255, 255, 255)
ys, xs = np.where(rgba[:, :, 3] > 0)
pad = 4
Image.fromarray(rgba).crop((max(xs.min() - pad, 0), max(ys.min() - pad, 0),
                            min(xs.max() + pad, W), min(ys.max() + pad, H))).save(out)
print('wrote', out)
