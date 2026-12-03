// apps/web/scripts/project-calendar-e2e.mjs
//
// Browser walk-through of the project calendar against a running web server and the database
// it points at. Free: no model calls; background work the fixture queues is dropped.
//
//   node apps/web/scripts/project-calendar-e2e.mjs [--base http://localhost:5173] [--keep]
//     --screenshot /abs/path/prefix
//
// As the test account (docs/testing/TEST_ACCOUNTS.md): a throwaway project with dated tasks
// and one class. Checks the header offers "Create project calendar", the setup flow opens
// (it never presses Create, so nothing is written to the account's Google Calendar), and the
// calendar zooms day → week → month → 3 months → 6 months → year, with due dates showing,
// and (with Google faked in the browser) only your own calendars show behind it by default.
// Cleans up unless --keep.

import {
	createAdmin,
	dropQueuedJobs,
	readWebEnv,
	signInTestAccount
} from './lib/test-accounts.mjs';

const env = readWebEnv();
const args = process.argv.slice(2);
const base = args.includes('--base') ? args[args.indexOf('--base') + 1] : 'http://localhost:5173';
const keep = args.includes('--keep');
const shotPrefix = args.includes('--screenshot')
	? args[args.indexOf('--screenshot') + 1]
	: '/tmp/project-calendar';
const admin = createAdmin(env);

let failures = 0;
function check(label, ok, detail) {
	console.log(
		`${ok ? '✓' : '✗'} ${label}${ok || detail === undefined ? '' : ` (${String(detail).slice(0, 300)})`}`
	);
	if (!ok) failures++;
}

const startedAt = new Date().toISOString();
const owner = await signInTestAccount({ which: 'main', base, env, admin });

await admin.from('onto_projects').delete().like('name', 'PCAL · %').eq('created_by', owner.actorId);

const { data: project, error: projectError } = await admin
	.from('onto_projects')
	.insert({
		name: 'PCAL · Precision classes',
		type_key: 'project.base',
		created_by: owner.actorId
	})
	.select('id')
	.single();
if (projectError) throw new Error(`project: ${projectError.message}`);
await admin
	.from('onto_project_members')
	.upsert(
		{ project_id: project.id, actor_id: owner.actorId, role_key: 'owner', access: 'admin' },
		{ onConflict: 'project_id,actor_id' }
	);

const now = new Date();
const at = (days, hour, minute = 0) => {
	const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() + days, hour, minute);
	return d.toISOString();
};
const tasks = [
	{ title: 'Get Phil’s OK on the teaser', due_at: at(4, 17) },
	{ title: 'Review the welcome emails', due_at: at(8, 17) },
	{ title: 'Deploy the built app work', due_at: at(13, 23, 59) },
	{ title: 'Open past class cohorts', due_at: at(13, 23, 59) },
	{ title: 'Decide on photo posts', due_at: at(13, 23, 59) },
	{ title: 'Send the past-student email', due_at: at(14, 12) },
	{ title: 'Build the weekend resend', start_at: at(9, 10), due_at: at(9, 13) },
	{ title: 'Update welcome email 3', due_at: at(90, 17) }
];
const { error: taskError } = await admin
	.from('onto_tasks')
	.insert(tasks.map((task) => ({ ...task, project_id: project.id, created_by: owner.actorId })));
check('fixture tasks', !taskError, taskError?.message);
const { error: eventError } = await admin.from('onto_events').insert({
	project_id: project.id,
	owner_entity_type: 'project',
	owner_entity_id: project.id,
	title: 'Foundation Precision class',
	start_at: at(-21, 9),
	end_at: at(-20, 17),
	type_key: 'event.general',
	created_by: owner.actorId
});
check('fixture class event', !eventError, eventError?.message);
await dropQueuedJobs(admin, owner.userId, startedAt);

const { chromium } = await import('@playwright/test');
// Dev builds load thousands of unbundled modules; give the renderer room so it isn't the
// thing that falls over, and use a fresh tab per step.
const browser = await chromium.launch({ args: ['--js-flags=--max-old-space-size=4096'] });
const shot = async (target, name) => {
	const path = `${shotPrefix}-${name}.png`;
	await target.screenshot({ path });
	console.log(`saved ${path}`);
};

try {
	const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
	await context.addCookies(
		owner.cookie.split('; ').map((pair) => {
			const i = pair.indexOf('=');
			return { name: pair.slice(0, i), value: pair.slice(i + 1), url: base };
		})
	);
	const page = await context.newPage();
	const errors = [];
	page.on('pageerror', (error) => errors.push(error.message));

	await page.goto(`${base}/projects/${project.id}`, {
		waitUntil: 'domcontentloaded',
		timeout: 90000
	});
	const create = page.getByRole('button', { name: 'Create project calendar' }).first();
	await create.waitFor({ timeout: 30000 });
	check('header offers Create project calendar', await create.isVisible());
	await shot(page, 'header');

	await create.click();
	const setup = page.getByRole('dialog', { name: 'Create project calendar' });
	await setup.waitFor({ timeout: 15000 });
	await page.waitForTimeout(1500);
	const setupText = await setup.innerText();
	check(
		'setup opens on connect or on where-to-put-it',
		/Continue with Google|Where should/.test(setupText),
		setupText
	);
	await shot(page, 'setup');
	await page.close();

	const calendarPage = await context.newPage();
	calendarPage.on('pageerror', (error) => errors.push(error.message));
	await calendarPage.goto(`${base}/projects/${project.id}?calendar=open`, {
		waitUntil: 'domcontentloaded',
		timeout: 90000
	});
	const zoomOut = calendarPage.getByRole('button', { name: 'Zoom out' });
	await zoomOut.waitFor({ timeout: 30000 });
	check('address bar tidied', !calendarPage.url().includes('calendar='), calendarPage.url());
	await calendarPage.waitForTimeout(2500);
	const monthText = await calendarPage.locator('body').innerText();
	check('due dates show in month view', monthText.includes('Deploy the built app work'), '');
	check('summary line counts what is in view', /In view: .*due date/.test(monthText), '');
	await shot(calendarPage, 'month');

	for (const [label, title] of [
		['quarter', /– /],
		['half', /– /],
		['year', /– /]
	]) {
		await zoomOut.click();
		await calendarPage.waitForTimeout(1200);
		const heading = await calendarPage.locator('h2[aria-live="polite"]').first().innerText();
		check(`zoomed out to ${label}`, title.test(heading), heading);
		await shot(calendarPage, label);
	}
	check('zoom out stops at a year', await zoomOut.isDisabled());

	// Click a day in the year view: it opens that week.
	await calendarPage
		.getByRole('button', { name: /Deploy the built app work/ })
		.first()
		.click();
	await calendarPage.waitForTimeout(1000);
	const weekPressed = await calendarPage
		.getByRole('button', { name: 'Week', exact: true })
		.getAttribute('aria-pressed');
	check('clicking a day in the year opens its week', weekPressed === 'true', weekPressed);
	await shot(calendarPage, 'week');

	await calendarPage.getByRole('tab', { name: /settings/i }).click();
	await calendarPage.waitForTimeout(1200);
	await shot(calendarPage, 'settings-empty');

	check('no page errors', errors.length === 0, errors.join(' | '));
	await context.close();

	// With a linked calendar: the header says "Calendar" and Settings speaks plain words. The
	// row is a stand-in (no Google call reads it on this screen) and goes with the project.
	const { error: linkError } = await admin.from('project_calendars').insert({
		project_id: project.id,
		user_id: owner.userId,
		calendar_id: 'pcal-fixture@group.calendar.google.com',
		calendar_name: 'Precision classes',
		color_id: '4',
		hex_color: '#fa573c',
		// A calendar the person already had (BuildOS-made ones need a real Google source).
		provider_resource_managed: false,
		sync_enabled: true
	});
	check('fixture linked calendar', !linkError, linkError?.message);
	const linkedContext = await browser.newContext({ viewport: { width: 1280, height: 900 } });
	await linkedContext.addCookies(
		owner.cookie.split('; ').map((pair) => {
			const i = pair.indexOf('=');
			return { name: pair.slice(0, i), value: pair.slice(i + 1), url: base };
		})
	);
	const linkedPage = await linkedContext.newPage();
	await linkedPage.goto(`${base}/projects/${project.id}`, {
		waitUntil: 'domcontentloaded',
		timeout: 90000
	});
	const openCalendar = linkedPage.getByTitle('Open Precision classes');
	await openCalendar.waitFor({ timeout: 30000 });
	check(
		'header says Calendar once one is linked',
		(await linkedPage.getByRole('button', { name: 'Create project calendar' }).count()) === 0
	);
	// Let the page finish starting up so the click has a handler behind it.
	await linkedPage.waitForLoadState('load');
	await linkedPage.waitForTimeout(2500);
	await openCalendar.click();
	await linkedPage.getByRole('tab', { name: /settings/i }).click();
	await linkedPage.getByText('Who gets it on their calendar').waitFor({ timeout: 20000 });
	await linkedPage.waitForTimeout(1200);
	const settingsText = await linkedPage.locator('body').innerText();
	check(
		'settings use plain words',
		!/member fanout|actor projection|sync health/i.test(settingsText),
		''
	);
	await shot(linkedPage, 'settings-linked');
	await linkedContext.close();

	// Which Google calendars show: your Gmail on, this project's calendar never doubled,
	// other projects' calendars off until you turn them on. Google is faked in the browser.
	const overlayContext = await browser.newContext({ viewport: { width: 1280, height: 900 } });
	await overlayContext.addCookies(
		owner.cookie.split('; ').map((pair) => {
			const i = pair.indexOf('=');
			return { name: pair.slice(0, i), value: pair.slice(i + 1), url: base };
		})
	);
	const overlayPage = await overlayContext.newPage();
	overlayPage.on('pageerror', (error) => errors.push(error.message));
	const fakeSource = (id, summary, extra = {}) => ({
		id,
		providerCalendarId: `${id}@example.com`,
		summary,
		summaryOverride: null,
		timezone: null,
		colorId: null,
		backgroundColor: '#7986cb',
		foregroundColor: null,
		accessRole: 'owner',
		isPrimary: false,
		isHidden: false,
		isSelectedInGoogle: true,
		readEnabled: true,
		availabilityEnabled: true,
		analysisEnabled: true,
		syncEnabled: true,
		providerDeletedAt: null,
		lastSeenAt: '',
		isDefaultWriteSource: false,
		projectId: null,
		...extra
	});
	await overlayPage.route('**/api/integrations/google-calendar/connections', (route) =>
		route.fulfill({
			json: {
				success: true,
				data: {
					available: true,
					maxConnections: 5,
					defaultWriteCalendarSourceId: null,
					connections: [
						{
							id: 'fake-connection',
							emailAddress: 'me@example.com',
							displayName: null,
							accountLabel: 'Me',
							status: 'active',
							connectedAt: '',
							lastVerifiedAt: null,
							lastUsedAt: null,
							sources: [
								fakeSource('fake-gmail', 'me@example.com', { isPrimary: true }),
								fakeSource('fake-family', 'Family'),
								fakeSource('fake-this', 'This project - Tasks', {
									projectId: project.id
								}),
								fakeSource('fake-other', 'Other project - Tasks', {
									projectId: '00000000-0000-4000-8000-000000000000'
								})
							]
						}
					]
				}
			}
		})
	);
	const today = new Date();
	const at = (hour) =>
		new Date(today.getFullYear(), today.getMonth(), today.getDate(), hour).toISOString();
	const fakeEvent = (sourceId, summary, hour) => ({
		id: `${sourceId}-event`,
		providerEventId: `${sourceId}-event`,
		calendarSourceId: sourceId,
		contributingCalendarSourceIds: [],
		connectionId: 'fake-connection',
		connectionLabel: 'Me',
		calendarSummary: sourceId,
		providerCalendarId: `${sourceId}@example.com`,
		summary,
		status: 'confirmed',
		start: { dateTime: at(hour) },
		end: { dateTime: at(hour + 1) }
	});
	await overlayPage.route('**/api/calendar/events?*', (route) =>
		route.fulfill({
			json: {
				success: true,
				data: {
					event_count: 3,
					time_range: { start: at(0), end: at(23) },
					events: [
						fakeEvent('fake-gmail', 'Gmail dentist', 9),
						fakeEvent('fake-this', 'This project standup', 11),
						fakeEvent('fake-other', 'Other project review', 14)
					],
					partial: false,
					warnings: []
				}
			}
		})
	);
	await overlayPage.addInitScript(() =>
		localStorage.removeItem('buildos:project-calendar-view:v1')
	);
	await overlayPage.goto(`${base}/projects/${project.id}?calendar=open`, {
		waitUntil: 'domcontentloaded',
		timeout: 90000
	});
	const otherProjects = overlayPage.getByRole('button', { name: /^Other projects/ });
	await otherProjects.waitFor({ timeout: 30000 });
	// Week view so every event is written out (a month cell folds extras into "+1 more").
	await overlayPage.getByRole('button', { name: 'Week', exact: true }).click();
	await overlayPage.waitForTimeout(1500);
	const overlayText = await overlayPage.locator('body').innerText();
	check('your Gmail events show by default', overlayText.includes('Gmail dentist'), '');
	check('other projects stay off by default', !overlayText.includes('Other project review'), '');
	check(
		"this project's own Google calendar is not listed as one of yours",
		!overlayText.includes('This project - Tasks'),
		''
	);
	check(
		"this project's own Google events are not drawn a second time",
		!overlayText.includes('This project standup'),
		''
	);
	await shot(overlayPage, 'overlay-default');

	await otherProjects.click();
	await overlayPage.getByRole('button', { name: 'Other project - Tasks' }).click();
	await overlayPage.waitForTimeout(600);
	check(
		'turning on another project shows its events',
		(await overlayPage.locator('body').innerText()).includes('Other project review'),
		''
	);
	await shot(overlayPage, 'overlay-other-on');

	await overlayPage.getByRole('button', { name: 'Hide all' }).click();
	await overlayPage.waitForTimeout(600);
	const hiddenText = await overlayPage.locator('body').innerText();
	check(
		'Hide all hides every calendar',
		!hiddenText.includes('Gmail dentist') && !hiddenText.includes('Other project review'),
		''
	);
	await overlayPage.getByRole('button', { name: 'Show all' }).click();
	await overlayPage.waitForTimeout(600);
	const shownText = await overlayPage.locator('body').innerText();
	check(
		'Show all shows every calendar',
		shownText.includes('Gmail dentist') && shownText.includes('Other project review'),
		''
	);
	await shot(overlayPage, 'overlay-show-all');
	check('no page errors while choosing calendars', errors.length === 0, errors.join(' | '));
	await overlayContext.close();

	// Phone: year view still fits.
	const phone = await browser.newContext({
		viewport: { width: 390, height: 844 },
		isMobile: true
	});
	await phone.addCookies(
		owner.cookie.split('; ').map((pair) => {
			const i = pair.indexOf('=');
			return { name: pair.slice(0, i), value: pair.slice(i + 1), url: base };
		})
	);
	const phonePage = await phone.newPage();
	await phonePage.goto(`${base}/projects/${project.id}?calendar=open`, {
		waitUntil: 'domcontentloaded',
		timeout: 90000
	});
	await phonePage.getByRole('button', { name: 'Year', exact: true }).click({ timeout: 30000 });
	await phonePage.waitForTimeout(1500);
	const overflow = await phonePage.evaluate(
		() => document.documentElement.scrollWidth - document.documentElement.clientWidth
	);
	check('year view does not widen a phone screen', overflow <= 1, overflow);
	await shot(phonePage, 'phone-year');
	await phone.close();
} finally {
	await browser.close();
	if (!keep) {
		await admin.from('project_calendars').delete().eq('project_id', project.id);
		await admin.from('onto_projects').delete().eq('id', project.id);
		await dropQueuedJobs(admin, owner.userId, startedAt);
		console.log('cleaned up');
	}
}

console.log(failures === 0 ? '\nALL CHECKS PASSED' : `\n${failures} CHECK(S) FAILED`);
process.exit(failures === 0 ? 0 : 1);
