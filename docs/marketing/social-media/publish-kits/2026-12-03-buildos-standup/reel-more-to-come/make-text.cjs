// Renders the two text cards as transparent 1080x1920 PNGs (plain lowercase, iPhone font).
const fs = require('node:fs');
const {
	createCanvas,
	GlobalFonts
} = require('/Users/djwayne/buildos-platform/node_modules/.pnpm/@napi-rs+canvas@1.2.1/node_modules/@napi-rs/canvas');
GlobalFonts.registerFromPath('/System/Library/Fonts/SFNS.ttf', 'SFPro');
function card(file, text, y) {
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
card(__dirname + '/text-reset.png', 'weekly limit reset.', 420);
card(__dirname + '/text-more.png', 'more to come.', 960);
