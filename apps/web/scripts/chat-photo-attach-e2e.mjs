// apps/web/scripts/chat-photo-attach-e2e.mjs
//
// Attaching photos in a project chat, on a phone (iPhone 14) or wide, as the test account,
// against a running web server and the database it points at.
//
//   node apps/web/scripts/chat-photo-attach-e2e.mjs --base http://localhost:5190 \
//     --out /abs/dir [--wide] [--keep]
//
// Free: no message is sent, and the step that starts reading a photo's text (a paid model
// call) is answered by the script instead of the server. Checks the problems found
// 2026-12-03: an old broken photo offered in "Photos in this project", the same photo twice
// leaving a card that blocks sending, removed or unsent photos staying in the project, and
// the panel having no way to upload a new photo or close it. Cleans up unless --keep.

import { mkdirSync } from 'node:fs';
import { createAdmin, readWebEnv, signInTestAccount } from './lib/test-accounts.mjs';

const env = readWebEnv();
const args = process.argv.slice(2);
const arg = (name, fallback) => (args.includes(name) ? args[args.indexOf(name) + 1] : fallback);
const base = arg('--base', 'http://localhost:5190');
const out = arg('--out', '/tmp/chat-photo-attach');
const wide = args.includes('--wide');
const keep = args.includes('--keep');
mkdirSync(out, { recursive: true });
const admin = createAdmin(env);
const owner = await signInTestAccount({ which: 'main', base, env, admin });
const NAME = 'CPA · Photo attach check';

const failures = [];
const check = (ok, label) => {
	console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}`);
	if (!ok) failures.push(label);
};

async function cleanup() {
	const { data: projects } = await admin
		.from('onto_projects')
		.select('id')
		.eq('name', NAME)
		.eq('created_by', owner.actorId);
	for (const { id } of projects ?? []) {
		const { data: assets } = await admin
			.from('onto_assets')
			.select('storage_bucket, storage_path')
			.eq('project_id', id);
		const paths = (assets ?? []).map((a) => a.storage_path).filter(Boolean);
		if (paths.length) await admin.storage.from('onto-assets').remove(paths);
		await admin.from('onto_asset_links').delete().eq('project_id', id);
		await admin.from('onto_assets').delete().eq('project_id', id);
		await admin.from('agent_chat_media_events').delete().eq('project_id', id);
		await admin.from('onto_projects').delete().eq('id', id);
	}
}
await cleanup();

const { data: project, error: projectError } = await admin
	.from('onto_projects')
	.insert({ name: NAME, type_key: 'project.base', created_by: owner.actorId })
	.select('id')
	.single();
if (projectError) throw new Error(projectError.message);
await admin
	.from('onto_project_members')
	.upsert(
		{ project_id: project.id, actor_id: owner.actorId, role_key: 'owner', access: 'admin' },
		{ onConflict: 'project_id,actor_id' }
	);

// An old photo whose upload died part way: a row with no file behind it.
const brokenId = crypto.randomUUID();
await admin.from('onto_assets').insert({
	id: brokenId,
	project_id: project.id,
	storage_project_id: project.id,
	kind: 'image',
	storage_bucket: 'onto-assets',
	storage_path: `projects/${project.id}/assets/${brokenId}/original.jpg`,
	original_filename: 'IMG_0412.jpg',
	content_type: 'image/jpeg',
	file_size_bytes: 2_000_000,
	checksum_sha256: 'a'.repeat(64),
	ocr_status: 'pending',
	created_by: owner.actorId,
	metadata: { source_component: 'agent_chat_composer' }
});

const liveAssets = async () => {
	const { data } = await admin
		.from('onto_assets')
		.select('id, original_filename')
		.eq('project_id', project.id)
		.is('deleted_at', null);
	return (data ?? []).map((a) => a.original_filename).sort();
};

const { chromium, devices } = await import('@playwright/test');
const browser = await chromium.launch({ args: ['--js-flags=--max-old-space-size=4096'] });
const context = await browser.newContext(
	wide ? { viewport: { width: 1280, height: 900 } } : { ...devices['iPhone 14'] }
);
await context.addCookies(
	owner.cookie.split('; ').map((pair) => {
		const i = pair.indexOf('=');
		return { name: pair.slice(0, i), value: pair.slice(i + 1), url: base };
	})
);

// Two distinct photos.
const maker = await context.newPage();
for (const [name, color] of [
	['photo-a', '#e33'],
	['photo-b', '#36c']
]) {
	await maker.setContent(
		`<div style="width:300px;height:200px;background:${color};font:40px sans-serif;color:#fff">${name}</div>`
	);
	await maker.locator('div').screenshot({ path: `${out}/${name}.png` });
}
await maker.close();

const page = await context.newPage();
page.on('pageerror', (error) => console.log(`page error: ${error.message}`));
// Reading a photo's text is a paid model call: answer "saved" without queueing it.
await page.route('**/api/onto/assets/*/complete', (route) =>
	route.fulfill({
		status: 200,
		contentType: 'application/json',
		body: JSON.stringify({ success: true, data: {} })
	})
);
const tray = page.locator('[aria-label="Attached images"]');
const trayText = async () =>
	(await tray.innerText({ timeout: 1500 }).catch(() => '')).replace(/\s+/g, ' ');
const attach = async (file) => {
	const [chooser] = await Promise.all([
		page.waitForEvent('filechooser'),
		page.getByRole('button', { name: 'Attach a file' }).click()
	]);
	await chooser.setFiles(`${out}/${file}.png`);
};
const openChat = async () => {
	await page.getByRole('button', { name: 'Talk it through instead' }).click({ timeout: 60000 });
	await page.getByRole('button', { name: 'Attach a file' }).waitFor({ timeout: 60000 });
};

try {
	await page.goto(`${base}/projects/${project.id}`, {
		waitUntil: 'domcontentloaded',
		timeout: 120000
	});
	await page
		.getByRole('button', { name: 'Necessary only' })
		.click({ timeout: 30000 })
		.catch(() => {});
	await openChat();

	// 1. The photos button opens the project's photos with a way to upload a new one.
	await page.getByRole('button', { name: 'Photos in this project' }).first().click();
	const panel = page.getByRole('region', { name: 'Photos in this project' });
	await panel.waitFor();
	await page.waitForTimeout(2500);
	await page.screenshot({ path: `${out}/1-photos-panel.png` });
	check(!(await panel.getByText('IMG_0412.jpg').count()), 'broken old photo is not offered');
	check(
		await panel.getByRole('button', { name: 'Upload new' }).isVisible(),
		'panel offers Upload new'
	);
	const [chooser] = await Promise.all([
		page.waitForEvent('filechooser', { timeout: 5000 }).catch(() => null),
		panel.getByRole('button', { name: 'Upload new' }).click()
	]);
	check(Boolean(chooser), 'Upload new opens the device picker');
	if (chooser) await chooser.setFiles(`${out}/photo-a.png`);
	check(!(await panel.isVisible()), 'panel closes after Upload new');
	await page.waitForTimeout(4000);
	check(/photo-a\.png.*Ready/.test(await trayText()), 'uploaded photo shows Ready');

	// 2. The same photo again is dropped, not left as a failed card.
	await attach('photo-a');
	await page.waitForTimeout(3500);
	const afterDup = await trayText();
	check((afterDup.match(/photo-a\.png/g) ?? []).length === 1, 'same photo twice keeps one');
	check(!/failed|Duplicate/i.test(afterDup), 'no failed card after a duplicate');
	await page.screenshot({ path: `${out}/2-one-photo.png` });

	// 3. Removing a photo that was never sent takes it out of the project too.
	const removeButton = page.getByRole('button', { name: 'Remove photo-a.png' });
	const box = await removeButton.boundingBox();
	check(
		Boolean(box && box.width >= 32 && box.height >= 32),
		`remove button is tappable (${box?.width}x${box?.height})`
	);
	await removeButton.click();
	await page.waitForTimeout(2500);
	check(!(await liveAssets()).includes('photo-a.png'), 'removed photo is gone from the project');

	// 4. Closing the chat without sending removes its photos from the project.
	await attach('photo-b');
	await page.waitForTimeout(4000);
	check((await liveAssets()).includes('photo-b.png'), 'draft photo saved while drafting');
	await page
		.getByRole('button', { name: /^Close/ })
		.first()
		.click();
	await page.waitForTimeout(3000);
	check(
		!(await liveAssets()).includes('photo-b.png'),
		'unsent photo removed when the chat closes'
	);

	// 5. Reopened: nothing carried over, and a fresh upload works.
	await openChat();
	check((await trayText()) === '', 'reopened chat starts with no photos');
	await attach('photo-b');
	await page.waitForTimeout(4000);
	check(/photo-b\.png.*Ready/.test(await trayText()), 'fresh upload after reopening works');
	await page.screenshot({ path: `${out}/5-reopened.png` });
} finally {
	await browser.close();
	if (!keep) await cleanup();
}

console.log(failures.length ? `\n${failures.length} failed` : '\nall passed');
process.exit(failures.length ? 1 : 0);
