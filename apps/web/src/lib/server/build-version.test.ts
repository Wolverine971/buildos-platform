// apps/web/src/lib/server/build-version.test.ts
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { BUILD_VERSION_MARKER, stampBuildVersion } from './build-version';

describe('stampBuildVersion', () => {
	it('app.html carries the marker on <html>, where the browser build reads it', () => {
		const appHtml = readFileSync(new URL('../../app.html', import.meta.url), 'utf8');
		expect(appHtml).toContain(`<html lang="en" data-build-version="${BUILD_VERSION_MARKER}">`);
	});

	it('fills the marker with the version', () => {
		expect(
			stampBuildVersion(
				`<html data-build-version="${BUILD_VERSION_MARKER}">`,
				'1796872615333'
			)
		).toBe('<html data-build-version="1796872615333">');
	});

	it('keeps a strange version from breaking out of the attribute', () => {
		expect(stampBuildVersion(BUILD_VERSION_MARKER, 'v1"><script>')).toBe('v1script');
	});

	it('leaves chunks without the marker alone', () => {
		expect(stampBuildVersion('<main>hi</main>', '1')).toBe('<main>hi</main>');
	});
});
