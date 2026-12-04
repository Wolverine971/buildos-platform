// Renders the reel's text overlays (transparent 1080x1920 PNGs) and the standalone reel's opening card
// (the Claude usage screenshot with DJ's comment, same look as the carousel slides).
const fs = require('node:fs');
const path = require('node:path');
const {
	createCanvas,
	loadImage,
	GlobalFonts
} = require('/Users/djwayne/buildos-platform/node_modules/.pnpm/@napi-rs+canvas@1.2.1/node_modules/@napi-rs/canvas');
GlobalFonts.registerFromPath('/System/Library/Fonts/SFNS.ttf', 'SFPro');

function overlay(file, text, y) {
	const c = createCanvas(1080, 1920);
	const ctx = c.getContext('2d');
	ctx.font = '500 78px SFPro';
	ctx.textAlign = 'center';
	ctx.shadowColor = 'rgba(0,0,0,0.75)';
	ctx.shadowBlur = 18;
	ctx.shadowOffsetY = 3;
	ctx.fillStyle = '#ffffff';
	ctx.fillText(text, 540, y);
	fs.writeFileSync(file, c.toBuffer('image/png'));
}

async function limitsCard(file) {
	const W = 1080,
		H = 1920,
		X = 40;
	const c = createCanvas(W, H);
	const ctx = c.getContext('2d');
	ctx.fillStyle = '#151617';
	ctx.fillRect(0, 0, W, H);
	const im = await loadImage(path.join(__dirname, '../carousel-v2/sources/usage.png'));
	const w = W - 2 * X,
		h = Math.round((w * im.height) / im.width);
	const lines = ['okay. i got limit', 'resets available.'];
	const LINE = 80,
		GAP = 80,
		textH = lines.length * LINE;
	const top = Math.round((H - (h + GAP + textH)) / 2) - 60; // a little above center, clear of the Reels UI
	const scaled = createCanvas(w, h);
	const sc = scaled.getContext('2d');
	sc.imageSmoothingQuality = 'high';
	sc.drawImage(im, 0, 0, w, h);
	ctx.drawImage(scaled, X, top);
	ctx.strokeStyle = '#2e3135';
	ctx.lineWidth = 2;
	ctx.strokeRect(X - 1, top - 1, w + 2, h + 2);
	ctx.font = '400 64px SFPro';
	ctx.fillStyle = '#ecebe7';
	lines.forEach((l, i) => ctx.fillText(l, X, top + h + GAP + 50 + i * LINE));
	fs.writeFileSync(file, c.toBuffer('image/png'));
}

// A Claude-style usage bar (one PNG per throw) that climbs as the cans go in.
function meter(file, pct) {
	const c = createCanvas(1080, 1920);
	const ctx = c.getContext('2d');
	const x = 90,
		y = 250,
		w = 900,
		h = 150;
	ctx.fillStyle = 'rgba(30,30,30,0.92)';
	ctx.beginPath();
	ctx.roundRect(x, y, w, h, 22);
	ctx.fill();
	ctx.strokeStyle = 'rgba(255,255,255,0.10)';
	ctx.lineWidth = 2;
	ctx.stroke();
	ctx.font = '500 40px SFPro';
	ctx.fillStyle = '#f2f2f2';
	ctx.textAlign = 'left';
	ctx.fillText('this week', x + 36, y + 62);
	ctx.font = '400 38px SFPro';
	ctx.fillStyle = pct >= 100 ? '#ff6b5e' : '#b8b8b8';
	ctx.textAlign = 'right';
	ctx.fillText(pct >= 100 ? 'limit reached' : `${pct}% used`, x + w - 36, y + 62);
	const bx = x + 36,
		by = y + 96,
		bw = w - 72,
		bh = 14;
	ctx.fillStyle = '#2f3440';
	ctx.beginPath();
	ctx.roundRect(bx, by, bw, bh, 7);
	ctx.fill();
	ctx.fillStyle = pct >= 100 ? '#ff6b5e' : '#5b9cf0';
	ctx.beginPath();
	ctx.roundRect(bx, by, Math.max(bh, (bw * pct) / 100), bh, 7);
	ctx.fill();
	fs.writeFileSync(file, c.toBuffer('image/png'));
}

(async () => {
	[26, 34, 43, 51, 59, 67, 75, 84, 92, 100].forEach((p, k) =>
		meter(path.join(__dirname, `meter-${k}.png`), p)
	);
	overlay(path.join(__dirname, 'text-reset.png'), 'weekly limit reset.', 420);
	overlay(path.join(__dirname, 'text-more.png'), 'more to come.', 960);
	await limitsCard(path.join(__dirname, 'card-limits.png'));
})();
