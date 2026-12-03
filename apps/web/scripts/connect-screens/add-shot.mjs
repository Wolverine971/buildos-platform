// apps/web/scripts/connect-screens/add-shot.mjs
//
// Turns one browser screenshot into a step picture for the "Connect your AI" walkthrough
// (/integrations). Crops it, saves a WebP under static/integrations/screens/, and records in
// connect-screens.json when it was taken, which page it shows, and where the click ring goes.
//
//   node apps/web/scripts/connect-screens/add-shot.mjs --key chatgpt-plugins \
//     --in /abs/screenshot.png --viewport 1440 --crop 0,0,1200,750 --hot 1100,20,40,36 \
//     --page https://chatgpt.com/plugins
//
// --viewport is the page's CSS width (window.innerWidth) when the screenshot was taken; the
// script works out the pixel scale from the image itself. --crop and --hot are CSS pixels
// (x,y,width,height) from getBoundingClientRect. --hot is optional (no ring when omitted).
// --remove <key> deletes a shot so the walkthrough falls back to its drawing.

import { readFileSync, writeFileSync, mkdirSync, rmSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';

const here = dirname(fileURLToPath(import.meta.url));
const web = join(here, '..', '..');
const MANIFEST = join(web, 'src/lib/components/agent-setup/connect/connect-screens.json');
const OUT_DIR = join(web, 'static/integrations/screens');
const MAX_WIDTH = 1400;

const args = process.argv.slice(2);
const arg = (name) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);
const rect = (value, name) => {
	const parts = String(value ?? '')
		.split(',')
		.map(Number);
	if (
		parts.length !== 4 ||
		parts.some((n) => !Number.isFinite(n)) ||
		parts[2] <= 0 ||
		parts[3] <= 0
	)
		throw new Error(`${name} must be x,y,width,height in CSS pixels`);
	return { x: parts[0], y: parts[1], w: parts[2], h: parts[3] };
};

const manifest = existsSync(MANIFEST) ? JSON.parse(readFileSync(MANIFEST, 'utf8')) : {};
const save = () => {
	const sorted = Object.fromEntries(
		Object.entries(manifest).sort(([a], [b]) => a.localeCompare(b))
	);
	writeFileSync(MANIFEST, JSON.stringify(sorted, null, '\t') + '\n');
};

const removeKey = arg('--remove');
if (removeKey) {
	rmSync(join(OUT_DIR, `${removeKey}.webp`), { force: true });
	delete manifest[removeKey];
	save();
	console.log(`removed ${removeKey}; the walkthrough will show its drawing`);
	process.exit(0);
}

const key = arg('--key');
const input = arg('--in');
const page = arg('--page');
const viewport = Number(arg('--viewport'));
if (!key || !/^[a-z0-9-]+$/.test(key))
	throw new Error('--key must be lowercase letters, digits and hyphens');
if (!input || !existsSync(input)) throw new Error('--in must be an existing image file');
if (!page || !/^https:\/\//.test(page))
	throw new Error('--page must be the https address the shot shows');
if (!Number.isFinite(viewport) || viewport <= 0)
	throw new Error('--viewport must be window.innerWidth');
const crop = rect(arg('--crop'), '--crop');
const hot = arg('--hot') ? rect(arg('--hot'), '--hot') : null;

const meta = await sharp(input).metadata();
const scale = meta.width / viewport;
const px = (n) => Math.round(n * scale);
const left = Math.max(0, px(crop.x));
const top = Math.max(0, px(crop.y));
const width = Math.min(meta.width - left, px(crop.w));
const height = Math.min(meta.height - top, px(crop.h));
if (width < 200 || height < 120)
	throw new Error('crop is too small or falls outside the screenshot');

mkdirSync(OUT_DIR, { recursive: true });
const pipeline = sharp(input).extract({ left, top, width, height });
if (width > MAX_WIDTH) pipeline.resize({ width: MAX_WIDTH });
const info = await pipeline.webp({ quality: 84 }).toFile(join(OUT_DIR, `${key}.webp`));

// Local calendar date, so the "last checked" label matches the day it was taken.
const now = new Date();
const capturedAt = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
const frac = (n, total) => Math.round((n / total) * 10000) / 10000;
manifest[key] = {
	src: `/integrations/screens/${key}.webp?v=${capturedAt.replaceAll('-', '')}`,
	capturedAt,
	page,
	width: info.width,
	height: info.height,
	...(hot
		? {
				hot: {
					x: frac(hot.x - crop.x, crop.w),
					y: frac(hot.y - crop.y, crop.h),
					w: frac(hot.w, crop.w),
					h: frac(hot.h, crop.h)
				}
			}
		: {})
};
save();
console.log(`${key}: ${info.width}x${info.height} saved, checked ${capturedAt}`);
