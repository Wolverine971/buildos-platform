// Builds the standup carousel from the original screenshots in ./sources.
// Each slide: the screenshot centered, DJ's comments underneath. Edit COPY and re-run:
//   node build-carousel.cjs
const fs = require('node:fs');
const path = require('node:path');
const {
	createCanvas,
	loadImage,
	GlobalFonts
} = require('/Users/djwayne/buildos-platform/node_modules/.pnpm/@napi-rs+canvas@1.2.1/node_modules/@napi-rs/canvas');

const SRC = path.join(__dirname, 'sources');
// `node build-carousel.cjs` makes the 3:4 feed-post set in slides/.
// `node build-carousel.cjs 9x16` makes a tall set in slides-9x16/ for posting through the Reels editor,
// which fills a 9:16 frame and would cut the sides off 3:4 slides.
const TALL = process.argv[2] === '9x16';
const OUT = path.join(__dirname, TALL ? 'slides-9x16' : 'slides');
const W = 1080,
	H = TALL ? 1920 : 1440;
const LIFT = TALL ? 130 : 0; // tall set sits a little high, clear of the caption and buttons at the bottom of a Reel
GlobalFonts.registerFromPath('/System/Library/Fonts/SFNS.ttf', 'SFPro');

const BG = '#151617';
const INK = '#ecebe7';
const RED = '#ff3b30'; // iOS Markup red
const FONT = '400 44px SFPro';
const LINE = 60; // line height
const PARA = 26; // extra space between comments
const TEXT_W = 920;
const GAP = 64; // screenshot to comments

// crop: [x, y, w, h] in source pixels; maxW/maxH: display box on the slide.
const SLIDES = [
	{
		name: '01-company-photo',
		src: 'phone',
		maxW: 560,
		maxH: 1100,
		arrow: true,
		comments: ["yeah, i'm with the big boys."]
	},
	{
		name: '02-app-store',
		src: 'phone',
		crop: [40, 212, 1126, 340],
		maxW: 980,
		maxH: 900,
		comments: ["no, i'm not on the app store yet.", 'coming soon. say mid-2027.']
	},
	{
		name: '03-commit-messages',
		src: 'commits',
		maxW: 980,
		maxH: 900,
		comments: ['ci kept failing, so i tried prompt engineering.', 'it worked.']
	},
	{
		name: '04-terminal',
		src: 'terminal',
		maxW: 1000,
		maxH: 900,
		comments: [
			'70 tests passing.',
			'now claude plants bugs on purpose to see if the tests catch them.',
			'attagirl... or boy... atta ai.'
		]
	},
	{
		name: '05-seven-signups',
		src: 'signups',
		maxW: 980,
		maxH: 900,
		comments: ['70 tests. 7 signups. 10 tests per signup.', 'finally, a metric i can optimize.']
	},
	{
		// Usage screenshot, comments, then the cans offset to the right underneath.
		name: '06-the-boys',
		stack: [
			{ src: 'usage', x: 40, w: 860 },
			{ src: 'cans-cutout.png', x: 150, w: 900, bare: true }
		],
		comments: ['okay. i got limit resets available.', 'time to start lining up the boys.']
	}
];

function wrap(ctx, text, maxW) {
	const words = text.split(' ');
	const lines = [];
	let cur = '';
	for (const w of words) {
		const t = cur ? cur + ' ' + w : w;
		if (ctx.measureText(t).width > maxW && cur) {
			lines.push(cur);
			cur = w;
		} else cur = t;
	}
	if (cur) lines.push(cur);
	return lines;
}

// A dragged-by-finger Markup line ending in an arrowhead at (tx, ty).
function arrow(ctx, pts, tx, ty) {
	ctx.save();
	ctx.strokeStyle = RED;
	ctx.lineWidth = 7;
	ctx.lineCap = ctx.lineJoin = 'round';
	ctx.beginPath();
	ctx.moveTo(...pts[0]);
	ctx.bezierCurveTo(...pts[1], ...pts[2], tx, ty);
	ctx.stroke();
	// arrowhead along the final tangent
	const [cx, cy] = pts[2];
	const a = Math.atan2(ty - cy, tx - cx);
	const L = 34;
	ctx.beginPath();
	ctx.moveTo(tx - L * Math.cos(a - 0.5), ty - L * Math.sin(a - 0.5));
	ctx.lineTo(tx, ty);
	ctx.lineTo(tx - L * Math.cos(a + 0.5), ty - L * Math.sin(a + 0.5));
	ctx.stroke();
	ctx.restore();
}

(async () => {
	fs.mkdirSync(OUT, { recursive: true });
	// Only clear our own images: slides/07-more-to-come.mp4 comes from ../reel-more-to-come/build-reel.py.
	for (const f of fs.readdirSync(OUT)) if (f.endsWith('.jpg')) fs.unlinkSync(path.join(OUT, f));
	const files = [];
	const save = (name, c) => {
		const out = path.join(OUT, name + '.jpg');
		fs.writeFileSync(out, c.toBuffer('image/jpeg', 95));
		files.push(out);
	};
	const drawShot = (ctx, im, x, y, w, h, bare = false) => {
		const scaled = createCanvas(w, h);
		const sc = scaled.getContext('2d');
		sc.imageSmoothingQuality = 'high';
		sc.drawImage(im, 0, 0, w, h);
		ctx.drawImage(scaled, x, y);
		if (bare) return;
		ctx.strokeStyle = '#2e3135';
		ctx.lineWidth = 2;
		ctx.strokeRect(x - 1, y - 1, w + 2, h + 2);
	};
	for (const s of SLIDES) {
		if (s.stack) {
			const c = createCanvas(W, H);
			const ctx = c.getContext('2d');
			ctx.fillStyle = BG;
			ctx.fillRect(0, 0, W, H);
			ctx.font = FONT;
			const [top, bottom] = await Promise.all(
				s.stack.map(async (it) => {
					const im = await loadImage(
						path.join(SRC, it.src.includes('.') ? it.src : it.src + '.png')
					);
					return { ...it, im, h: Math.round((it.w * im.height) / im.width) };
				})
			);
			const lines = s.comments.map((t) => wrap(ctx, t, TEXT_W));
			const textH =
				lines.reduce((n, b) => n + b.length * LINE, 0) + PARA * (lines.length - 1);
			const gap2 = 52;
			let y = Math.round((H - (top.h + GAP + textH + gap2 + bottom.h)) / 2) - LIFT;
			drawShot(ctx, top.im, top.x, y, top.w, top.h);
			let ty = y + top.h + GAP + 44;
			ctx.fillStyle = INK;
			for (const b of lines) {
				for (const line of b) {
					ctx.fillText(line, top.x, ty);
					ty += LINE;
				}
				ty += PARA;
			}
			drawShot(
				ctx,
				bottom.im,
				bottom.x,
				y + top.h + GAP + textH + gap2,
				bottom.w,
				bottom.h,
				bottom.bare
			);
			save(s.name, c);
			continue;
		}
		const im = await loadImage(path.join(SRC, s.src.includes('.') ? s.src : s.src + '.png'));
		const [cx, cy, cw, ch] = s.crop || [0, 0, im.width, im.height];
		const scale = Math.min(s.maxW / cw, s.maxH / ch);
		const w = Math.round(cw * scale),
			h = Math.round(ch * scale);

		const c = createCanvas(W, H);
		const ctx = c.getContext('2d');
		ctx.fillStyle = BG;
		ctx.fillRect(0, 0, W, H);
		ctx.font = FONT;
		const blocks = s.comments.map((t) => wrap(ctx, t, TEXT_W));
		const textH = blocks.reduce((n, b) => n + b.length * LINE, 0) + PARA * (blocks.length - 1);
		const top = Math.round((H - (h + GAP + textH)) / 2) - LIFT;
		const x = Math.round((W - w) / 2);

		const scaled = createCanvas(w, h);
		const sc = scaled.getContext('2d');
		sc.imageSmoothingQuality = 'high';
		sc.drawImage(im, cx, cy, cw, ch, 0, 0, w, h);
		ctx.drawImage(scaled, x, top);
		ctx.strokeStyle = '#2e3135';
		ctx.lineWidth = 2;
		ctx.strokeRect(x - 1, top - 1, w + 2, h + 2);

		// Comments, left-aligned to the screenshot's left edge (or the margin for narrow shots).
		const tx = w >= TEXT_W ? x : Math.round((W - TEXT_W) / 2);
		let ty = top + h + GAP + 44;
		ctx.fillStyle = INK;
		ctx.textBaseline = 'alphabetic';
		for (const b of blocks) {
			for (const line of b) {
				ctx.fillText(line, tx, ty);
				ty += LINE;
			}
			ty += PARA;
		}

		if (s.arrow) {
			// BuildOS icon, top-right of row 1 in the phone screenshot (source px).
			const iconRight = x + 1112 * scale,
				iconMidY = top + 362 * scale;
			const startY = top + h + GAP + 22;
			const textEnd = tx + ctx.measureText(s.comments[0]).width;
			arrow(
				ctx,
				[
					[textEnd + 24, startY],
					[W - 40, startY + 10],
					[W - 30, iconMidY + 180]
				],
				iconRight + 16,
				iconMidY
			);
		}

		const out = path.join(OUT, s.name + '.jpg');
		fs.writeFileSync(out, c.toBuffer('image/jpeg', 95));
		files.push(out);
	}

	// Review sheet. The carousel's video slide shows as a frame with a play mark.
	const video = path.join(OUT, '07-more-to-come.mp4');
	if (fs.existsSync(video)) {
		const thumb = path.join(require('node:os').tmpdir(), 'carousel-video-thumb.jpg');
		require('node:child_process').execFileSync('ffmpeg', [
			'-v',
			'error',
			'-y',
			'-ss',
			'6',
			'-i',
			video,
			'-frames:v',
			'1',
			thumb
		]);
		const t = await loadImage(thumb);
		const c = createCanvas(W, H);
		const ctx = c.getContext('2d');
		ctx.drawImage(t, 0, 0, W, H);
		ctx.fillStyle = 'rgba(0,0,0,0.45)';
		ctx.beginPath();
		ctx.arc(W / 2, H / 2, 110, 0, Math.PI * 2);
		ctx.fill();
		ctx.fillStyle = '#fff';
		ctx.beginPath();
		ctx.moveTo(W / 2 - 35, H / 2 - 55);
		ctx.lineTo(W / 2 + 60, H / 2);
		ctx.lineTo(W / 2 - 35, H / 2 + 55);
		ctx.fill();
		fs.writeFileSync(thumb, c.toBuffer('image/jpeg', 90));
		files.push(thumb);
	}
	const tw = 300,
		th = TALL ? 533 : 400,
		g = 16;
	const sheet = createCanvas(g + files.length * (tw + g), th + 2 * g);
	const shc = sheet.getContext('2d');
	shc.fillStyle = '#0b0b0c';
	shc.fillRect(0, 0, sheet.width, sheet.height);
	for (let i = 0; i < files.length; i++)
		shc.drawImage(await loadImage(files[i]), g + i * (tw + g), g, tw, th);
	fs.writeFileSync(path.join(__dirname, TALL ? 'preview-9x16.jpg' : 'preview.jpg'), sheet.toBuffer('image/jpeg', 90));
	console.log('wrote', files.length, 'slides');
})().catch((e) => {
	console.error(e);
	process.exitCode = 1;
});
