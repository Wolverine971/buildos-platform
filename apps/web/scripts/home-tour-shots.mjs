// apps/web/scripts/home-tour-shots.mjs
//
// Takes the homepage walkthrough's pictures (static/home/tour/*.webp) from the capture page
// /design-system/home-shots/tour, which draws the real home screen, project card and chat with
// sample data. No sign-in, no database, no model calls: free.
//
//   node apps/web/scripts/home-tour-shots.mjs --base http://localhost:5173
//   node apps/web/scripts/home-tour-shots.mjs --base http://localhost:5173 --only today,workspace
//   node apps/web/scripts/home-tour-shots.mjs --base ... --out /abs/dir   (look before replacing)
//
// For each screen it writes four pictures: laptop and phone, light and dark, at 2x
// (1920x1200 and 780x1440). It also prints where each screen's click target sits, as
// fractions of the picture: paste that into TARGETS in
// src/lib/components/landing/HomeSoloTour.svelte when a layout moved.
//
// The clock is set to 10:12 on a weekday morning so "Now" and the day's meetings read well
// whenever this runs.

import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';
import sharp from 'sharp';

const args = process.argv.slice(2);
const arg = (name, fallback) => {
	const index = args.indexOf(name);
	return index === -1 ? fallback : args[index + 1];
};
const here = path.dirname(fileURLToPath(import.meta.url));
const base = arg('--base', 'http://localhost:5173');
const out = arg('--out', path.resolve(here, '../static/home/tour'));
const ALL = ['today', 'workspace', 'project', 'ask', 'change', 'changed'];
const only = arg('--only', '');
const frames = only ? only.split(',').filter((name) => ALL.includes(name)) : ALL;
mkdirSync(out, { recursive: true });

/** 10:12 this morning, or Monday's when today is a weekend (a workday reads better). */
function morning() {
	const date = new Date();
	date.setHours(10, 12, 0, 0);
	while (date.getDay() === 0 || date.getDay() === 6) date.setDate(date.getDate() + 1);
	return date;
}

/** Screens whose click target must be on the page before the picture is taken. */
const NEEDS_TARGET = {
	desktop: new Set(['workspace', 'project', 'ask', 'changed']),
	phone: new Set(['today', 'workspace', 'project', 'ask', 'changed'])
};

const browser = await chromium.launch();
const targets = { desktop: {}, phone: {} };
const problems = [];

try {
	for (const device of ['desktop', 'phone']) {
		for (const theme of ['light', 'dark']) {
			for (const frame of frames) {
				const phone = device === 'phone';
				const context = await browser.newContext({
					viewport: phone ? { width: 390, height: 720 } : { width: 1280, height: 800 },
					deviceScaleFactor: 2,
					isMobile: phone,
					hasTouch: phone,
					colorScheme: theme,
					reducedMotion: 'reduce'
				});
				await context.addInitScript((mode) => {
					localStorage.setItem('mode-watcher-mode', mode);
				}, theme);
				const page = await context.newPage();
				const errors = [];
				page.on('pageerror', (error) => errors.push(error.message));
				await page.clock.setFixedTime(morning());
				await page.goto(
					`${base}/design-system/home-shots/tour?frame=${frame}${phone ? '&phone=1' : ''}`,
					{ waitUntil: 'domcontentloaded', timeout: 90000 }
				);
				// The site's own cookie notice floats over everything: keep it out of the picture.
				await page.addStyleTag({
					content: 'aside[aria-label="Privacy choices"]{display:none!important}'
				});
				const shot = page.locator('[data-shot="tour"]');
				await shot.waitFor({ state: 'visible', timeout: 60000 });
				if (NEEDS_TARGET[device].has(frame)) {
					await page
						.locator('[data-tour-target]')
						.first()
						.waitFor({ state: 'attached', timeout: 30000 })
						.catch(() => problems.push(`${frame} ${device}: no click target`));
				}
				// Sample data lands, cards open, fonts and pictures settle.
				await page
					.waitForLoadState('networkidle', { timeout: 20000 })
					.catch(() => undefined);
				await page.evaluate(() => document.fonts.ready);
				await page.waitForTimeout(2500);
				const box = await shot.boundingBox();
				const spot = await page.evaluate(() => {
					const shotEl = document.querySelector('[data-shot="tour"]');
					const el = document.querySelector('[data-tour-target]');
					if (!shotEl || !el) return null;
					const frameBox = shotEl.getBoundingClientRect();
					const b = el.getBoundingClientRect();
					const round = (n) => Math.round(n * 10000) / 10000;
					return {
						x: round((b.left - frameBox.left) / frameBox.width),
						y: round((b.top - frameBox.top) / frameBox.height),
						w: round(b.width / frameBox.width),
						h: round(b.height / frameBox.height)
					};
				});
				if (spot && theme === 'light') targets[device][frame] = spot;

				const png = await page.screenshot({ type: 'png', clip: box });
				const name = `${frame}${phone ? '-phone' : ''}-${theme}.webp`;
				await sharp(png).webp({ quality: 86 }).toFile(path.join(out, name));
				console.log(
					`saved ${name}${errors.length ? `  (page errors: ${errors.join(' | ')})` : ''}`
				);
				if (errors.length) problems.push(`${name}: ${errors.join(' | ')}`);
				await context.close();
			}
		}
	}
} finally {
	await browser.close();
}

console.log('\nTARGETS (paste into HomeSoloTour.svelte):');
console.log(JSON.stringify(targets, null, 2));
if (problems.length) {
	console.log(`\n${problems.length} problem(s):`);
	for (const problem of problems) console.log(`  ${problem}`);
	process.exitCode = 1;
}
