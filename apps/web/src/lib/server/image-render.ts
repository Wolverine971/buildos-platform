// apps/web/src/lib/server/image-render.ts
// Shared plumbing for images drawn from code (builder share cards, email art): the bundled Inter
// font for satori, and SVG → PNG in WebAssembly. A native rasterizer (sharp) can't load on
// Vercel: its libvips shared library isn't bundled into the function. The wasm and fonts are
// inlined. resvg's wasm can only start once per process, so every caller goes through here.

import { initWasm, Resvg } from '@resvg/resvg-wasm';
import resvgWasm from '@resvg/resvg-wasm/index_bg.wasm?inline';
import inter400 from './builder-profile/fonts/inter-latin-400-normal.woff?inline';
import inter700 from './builder-profile/fonts/inter-latin-700-normal.woff?inline';

export type SatoriFont = { name: string; data: ArrayBuffer; weight: 400 | 700; style: 'normal' };

export function dataUriBytes(uri: string): ArrayBuffer {
	const base64 = uri.slice(uri.indexOf(',') + 1);
	const buffer = Buffer.from(base64, 'base64');
	return buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength);
}

let fonts: SatoriFont[] | null = null;
export function loadFonts(): SatoriFont[] {
	fonts ??= [
		{ name: 'Inter', data: dataUriBytes(inter400), weight: 400, style: 'normal' },
		{ name: 'Inter', data: dataUriBytes(inter700), weight: 700, style: 'normal' }
	];
	return fonts;
}

let rasterizer: Promise<void> | null = null;
function loadRasterizer(): Promise<void> {
	rasterizer ??= initWasm(dataUriBytes(resvgWasm)).catch((error) => {
		rasterizer = null;
		throw error;
	});
	return rasterizer;
}

export async function svgToPng(svg: string, width: number): Promise<Buffer> {
	await loadRasterizer();
	const png = new Resvg(svg, { fitTo: { mode: 'width', value: width } }).render().asPng();
	return Buffer.from(png);
}
