// apps/web/scripts/connect-screens/capture-buildos.mjs
//
// Real screenshots of BuildOS's own screens for the "Connect your AI" walkthrough, taken as the
// test account against a running web server. Free and read-only: it opens the Generate a key
// form and the connector approval page but never submits either.
//
//   node apps/web/scripts/connect-screens/capture-buildos.mjs --base http://localhost:5190
//
// Saves through add-shot.mjs, so each picture gets today's "checked" date in the manifest.

import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createHash, randomBytes } from 'node:crypto';
const { chromium } = await import('@playwright/test');
import { createAdmin, readWebEnv, signInTestAccount } from '../lib/test-accounts.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const base = args.includes('--base') ? args[args.indexOf('--base') + 1] : 'http://localhost:5190';
const env = readWebEnv();
const admin = createAdmin(env);
const owner = await signInTestAccount({ which: 'main', base, env, admin });
const out = mkdtempSync(join(tmpdir(), 'connect-screens-'));
const WIDTH = 1280;

const host = new URL(base).hostname;
const cookies = owner.cookie.split('; ').map((pair) => {
	const at = pair.indexOf('=');
	return { name: pair.slice(0, at), value: pair.slice(at + 1), domain: host, path: '/' };
});

// One browser per screen: the unbundled dev build can crash a tab that navigates twice.
async function openPage(height = 860) {
	const browser = await chromium.launch({ args: ['--js-flags=--max-old-space-size=4096'] });
	const context = await browser.newContext({
		viewport: { width: WIDTH, height },
		deviceScaleFactor: 2,
		colorScheme: 'light'
	});
	await context.addCookies(cookies);
	const page = await context.newPage();
	page.done = () => browser.close();
	return page;
}

const rect = async (locator) => {
	const box = await locator.boundingBox();
	if (!box) throw new Error('element not visible');
	return box;
};
const pad = (box, x, y, maxW = WIDTH) => {
	const left = Math.max(0, box.x - x);
	return {
		x: left,
		y: Math.max(0, box.y - y),
		w: Math.min(maxW - left, box.width + 2 * x),
		h: box.height + 2 * y
	};
};
const csv = (r) => [r.x, r.y, r.w, r.h].map((n) => Math.round(n)).join(',');

// Show a neutral person instead of the test account's own name and address.
async function neutralize(page) {
	await page.evaluate(
		([email, name]) => {
			const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
			for (let node = walker.nextNode(); node; node = walker.nextNode())
				node.nodeValue = node.nodeValue
					.replaceAll(email, 'you@example.com')
					.replaceAll(name, 'Your name');
			for (const input of document.querySelectorAll('input'))
				if (input.placeholder.includes(name))
					input.placeholder = input.placeholder.replaceAll(name, 'Your name');
		},
		[owner.email, owner.name]
	);
}

async function shoot(page, key, crop, hot, pageUrl) {
	await neutralize(page);
	const file = join(out, `${key}.png`);
	await page.screenshot({ path: file });
	execFileSync(
		'node',
		[
			join(here, 'add-shot.mjs'),
			'--key',
			key,
			'--in',
			file,
			'--viewport',
			String(WIDTH),
			'--crop',
			csv(crop),
			...(hot ? ['--hot', csv(hot)] : []),
			'--page',
			pageUrl
		],
		{ stdio: 'inherit' }
	);
}

async function settle(page) {
	await page.waitForLoadState('networkidle').catch(() => {});
	await page.waitForTimeout(800);
	// The cookie bar would sit over the corner of every shot; answer it the private way.
	const necessary = page.getByRole('button', { name: 'Necessary only' }).first();
	if (await necessary.isVisible().catch(() => false)) {
		await necessary.click();
		await page.waitForTimeout(300);
	}
}

// 1-2: People & agents and the Generate a key button.
{
	const page = await openPage();
	await page.goto(`${base}/profile?tab=people`);
	await settle(page);
	const nav = page.getByRole('link', { name: /People & agents/ }).first();
	const navBox = await rect(nav);
	await shoot(
		page,
		'buildos-people',
		{ x: 0, y: 0, w: WIDTH, h: Math.min(780, navBox.y + 340) },
		pad(navBox, 4, 4),
		'https://build-os.com/profile?tab=people'
	);

	const agentsHeading = page.getByRole('heading', { name: 'Agents', exact: true }).first();
	const generate = page.getByRole('button', { name: 'Generate a key' }).first();
	await agentsHeading.scrollIntoViewIfNeeded();
	await page.evaluate(() => window.scrollBy(0, -200));
	await page.waitForTimeout(300);
	const genBox = await rect(generate);
	const headBox = await rect(agentsHeading);
	const left = Math.max(0, headBox.x - 40);
	await shoot(
		page,
		'buildos-agents',
		{
			x: left,
			y: Math.max(0, headBox.y - 28),
			w: Math.min(WIDTH - left, genBox.x + genBox.width + 260 - left),
			h: 250
		},
		pad(genBox, 4, 4),
		'https://build-os.com/profile?tab=people'
	);
	await page.done();
}

// 3: the key form filled in. A short window keeps the dialog compact; never submitted.
{
	const page = await openPage(700);
	await page.goto(`${base}/profile?tab=people`);
	await settle(page);
	await page.getByRole('button', { name: 'Generate a key' }).first().click();
	const dialog = page.getByRole('dialog').last();
	await dialog.waitFor();
	await page.locator('#agent-provider-mode').selectOption({ label: 'Claude Code' });
	await page.locator('#agent-installation-name').fill('Claude Code on my laptop');
	await page.waitForTimeout(400);
	const submit = dialog.getByRole('button', { name: 'Generate key' });
	const dialogBox = await rect(dialog);
	const submitBox = await rect(submit);
	await shoot(
		page,
		'buildos-key-form',
		pad(dialogBox, 0, 0),
		pad(submitBox, 4, 4),
		'https://build-os.com/profile?tab=people'
	);
	await page.done();
}

// 4: the approval page a connector opens. Uses an existing registered connector client so
// nothing new is created; the page is only viewed.
{
	const { data: client } = await admin
		.from('agent_oauth_clients')
		.select('client_id, redirect_uris')
		.ilike('client_name', '%claude%')
		.limit(1)
		.maybeSingle();
	if (!client) {
		console.log('buildos-approve: no registered connector client found, keeping the drawing');
	} else {
		const verifier = randomBytes(32).toString('base64url');
		const challenge = createHash('sha256').update(verifier).digest('base64url');
		const url = new URL(`${base}/oauth/authorize`);
		url.search = new URLSearchParams({
			client_id: client.client_id,
			redirect_uri: client.redirect_uris[0],
			response_type: 'code',
			scope: 'buildos.read buildos.write offline_access',
			state: 'screenshot',
			code_challenge: challenge,
			code_challenge_method: 'S256',
			resource: `${base}/mcp/buildos`
		}).toString();
		const page = await openPage();
		await page.goto(url.href);
		await settle(page);
		const level = page.getByRole('heading', { name: 'Permission level' }).first();
		const readWrite = page.getByText('Read and write', { exact: true }).first();
		await readWrite.click();
		await level.scrollIntoViewIfNeeded();
		await page.evaluate(() => window.scrollBy(0, -40));
		await page.waitForTimeout(300);
		const levelBox = await rect(level);
		const rwBox = await rect(readWrite.locator('xpath=ancestor::label[1]'));
		const approveButton = page.getByRole('button', { name: /^(Approve|Connect|Allow)/ }).last();
		const approveBox = await approveButton.boundingBox();
		// Start below the heading: its subtitle names the requesting app, and this one picture
		// stands in for every app's approval step.
		const readOnlyBox = await rect(
			page.getByText('Read only', { exact: true }).first().locator('xpath=ancestor::label[1]')
		);
		const top = Math.max(0, readOnlyBox.y - 16);
		const bottom =
			approveBox && approveBox.y + approveBox.height < 840
				? approveBox.y + approveBox.height + 24
				: rwBox.y + rwBox.height + 120;
		await shoot(
			page,
			'buildos-approve',
			{
				x: Math.max(0, levelBox.x - 40),
				y: top,
				w: Math.min(760, WIDTH - Math.max(0, levelBox.x - 40)),
				h: bottom - top
			},
			pad(rwBox, 2, 2),
			'https://build-os.com/oauth/authorize'
		);
		if (!approveBox)
			console.log('buildos-approve: approve button not in view; ring is on "Read and write"');
		await page.done();
	}
}

console.log('done; screenshots saved through add-shot.mjs');
