// docs/research/chat-hierarchy-bench-2026-12-05/bench/world.mjs
// A made-up but realistic BuildOS account, used to test how a chat AI finds its way
// around the hierarchy. Nothing here is real user data. Deterministic: same world every run.
import { createHash } from 'node:crypto';

export const TODAY = '2026-12-05'; // Saturday
export const TZ = 'America/New_York';
export const USER = { id: uid('user:maya'), name: 'Maya Chen' };

export function uid(key) {
	const h = createHash('sha1').update(key).digest('hex');
	return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-a${h.slice(17, 20)}-${h.slice(20, 32)}`;
}
const d = (day, time = '17:00') => `2026-12-${String(day).padStart(2, '0')}T${time}:00-05:00`;
const jan = (day, time = '17:00') => `2027-01-${String(day).padStart(2, '0')}T${time}:00-05:00`;
const nov = (day, time = '17:00') => `2026-11-${String(day).padStart(2, '0')}T${time}:00-05:00`;

export function buildWorld() {
	const w = {
		user: USER,
		today: TODAY,
		projects: [],
		goals: [],
		plans: [],
		milestones: [],
		tasks: [],
		documents: [],
		events: [],
		people: [],
		brief: null
	};
	const P = (key, name, description, extra = {}) => {
		const p = {
			id: uid('project:' + key),
			key,
			name,
			description,
			state: 'active',
			parent_id: null,
			owner: USER.name,
			my_role: 'owner',
			shared_with_me: false,
			members: [{ name: USER.name, role: 'owner', is_me: true }],
			...extra
		};
		w.projects.push(p);
		return p;
	};
	const G = (p, key, name, target, state = 'active') => {
		const g = {
			id: uid('goal:' + key),
			key,
			project_id: p.id,
			name,
			state,
			target_date: target
		};
		w.goals.push(g);
		return g;
	};
	const PL = (p, g, key, name, state = 'active') => {
		const pl = {
			id: uid('plan:' + key),
			key,
			project_id: p.id,
			goal_id: g?.id ?? null,
			name,
			state
		};
		w.plans.push(pl);
		return pl;
	};
	const M = (p, g, key, title, due, state = 'pending') => {
		const m = {
			id: uid('ms:' + key),
			key,
			project_id: p.id,
			goal_id: g?.id ?? null,
			title,
			due_at: due,
			state
		};
		w.milestones.push(m);
		return m;
	};
	const T = (p, key, title, o = {}) => {
		const t = {
			id: uid('task:' + key),
			key,
			project_id: p.id,
			title,
			state: 'todo',
			due_at: null,
			priority: 3,
			goal_id: null,
			plan_id: null,
			milestone_id: null,
			assignees: [],
			description: '',
			blocked_by: [],
			people: [],
			...o
		};
		w.tasks.push(t);
		return t;
	};
	const D = (p, key, title, o = {}) => {
		const doc = {
			id: uid('doc:' + key),
			key,
			project_id: p.id,
			title,
			parent_id: null,
			is_folder: false,
			content: '',
			links: [],
			updated_at: nov(28),
			...o
		};
		w.documents.push(doc);
		return doc;
	};
	const E = (p, key, title, start, end, o = {}) => {
		const e = {
			id: uid('event:' + key),
			key,
			project_id: p?.id ?? null,
			task_id: null,
			title,
			start_at: start,
			end_at: end,
			location: null,
			description: null,
			...o
		};
		w.events.push(e);
		return e;
	};
	const PERSON = (key, name, summary, o = {}) => {
		const k = {
			id: uid('person:' + key),
			key,
			kind: 'person',
			name,
			summary,
			org: null,
			links: [],
			notes: '',
			...o
		};
		w.people.push(k);
		return k;
	};

	const ws = P('workspace', 'Workspace', "Maya's loose notes and tasks, not a project.", {
		is_workspace: true
	});

	// ---------- Harbor Coffee Roasters (parent) + three sub-projects ----------
	const harbor = P(
		'harbor',
		'Harbor Coffee Roasters',
		'Run and grow the roastery: brand, wholesale, online store.'
	);
	const web = P(
		'harbor-web',
		'Harbor Website Relaunch',
		'Rebuild the online store and move it to the new theme.',
		{ parent_id: harbor.id }
	);
	const whole = P(
		'harbor-wholesale',
		'Harbor Wholesale Program',
		'Sell beans to grocers and cafes on standing orders.',
		{ parent_id: harbor.id }
	);
	const holiday = P(
		'harbor-holiday',
		'Harbor Holiday Campaign',
		'December gift boxes, tasting night, and email pushes.',
		{ parent_id: harbor.id }
	);

	const gHarbor = G(
		harbor,
		'harbor-rev',
		'Reach $40k monthly revenue by end of Q1',
		'2027-03-31'
	);
	const plHarborOps = PL(harbor, gHarbor, 'harbor-ops', 'Roastery operations cadence');
	const fFin = D(harbor, 'harbor-fin', 'Finance', { is_folder: true });
	D(harbor, 'harbor-q4-budget', 'Q4 Budget', {
		parent_id: fFin.id,
		updated_at: nov(18),
		content:
			'# Q4 Budget\n\n## Summary\nTotal Q4 spend approved on Oct 2.\n\n## Marketing\nQ4 marketing budget: $18,400 across all Harbor work.\n- Holiday Campaign: capped at $6,500 (gift box photography, tasting night, paid email list rental).\n- Website Relaunch: $7,900 (theme, product photos, copy).\n- Wholesale Program: $4,000 (sample kits, printed price sheets).\n\n## Equipment\nNew grinder lease: $310 per month starting November.\n\n## Rule\nAny sub-project that goes over its cap needs sign-off before spending.'
	});
	D(harbor, 'harbor-pnl', 'Monthly P&L notes', {
		parent_id: fFin.id,
		content:
			'# Monthly P&L notes\n\n## October\nRevenue $27,300. Wholesale was 22% of it.\n\n## November\nRevenue $29,850. Gift boxes started Nov 20.'
	});
	const fBrand = D(harbor, 'harbor-brand', 'Brand', { is_folder: true });
	D(harbor, 'harbor-voice', 'Brand voice guide', {
		parent_id: fBrand.id,
		content:
			'# Brand voice guide\n\nWarm, plain, a little dry. No coffee snobbery.\n\n## Words we use\nRoasted this week. Small batch. Dockside.\n\n## Words we avoid\nArtisanal. Curated. Elevated.'
	});
	D(harbor, 'harbor-start', 'START HERE', {
		content:
			'# START HERE\n\nHarbor is the umbrella. Website, Wholesale and Holiday each have their own project underneath.\n\n## Decisions\n- Oct 2: Q4 budget approved (see Finance > Q4 Budget).\n- Nov 9: Wholesale gets its own price sheet, separate from retail.'
	});
	T(harbor, 'harbor-grinder', 'Sign the grinder lease renewal', {
		due_at: d(15),
		plan_id: plHarborOps.id,
		goal_id: gHarbor.id
	});
	T(harbor, 'harbor-roast-sched', 'Set the January roast schedule', {
		due_at: d(22),
		plan_id: plHarborOps.id,
		goal_id: gHarbor.id
	});
	T(harbor, 'harbor-insurance', 'Renew business insurance', {
		due_at: d(3),
		state: 'todo',
		priority: 1
	});
	E(harbor, 'harbor-ops-review', 'Monthly ops review', d(14, '09:00'), d(14, '10:00'));

	// Website Relaunch
	const gWeb = G(web, 'web-launch', 'New store live before the holiday rush', '2026-12-15');
	const plWeb = PL(web, gWeb, 'web-build', 'Build and migrate');
	const mWebStaging = M(web, gWeb, 'web-staging', 'Staging site live', d(12));
	const mWebLaunch = M(web, gWeb, 'web-live', 'Public launch', d(15));
	const webTasks = [
		['Pick the new theme', 'done'],
		['Export products from the old store', 'done'],
		['Rewrite product descriptions', 'done'],
		['Shoot new product photos', 'done'],
		['Set up shipping rates', 'in_progress'],
		['Connect payment processor', 'todo'],
		['Import products to staging', 'todo'],
		['Redirect old URLs', 'todo'],
		['Test checkout on phones', 'todo']
	];
	webTasks.forEach(([title, state], i) =>
		T(web, 'web-t' + i, title, {
			state,
			due_at: d(8 + (i % 4)),
			plan_id: plWeb.id,
			goal_id: gWeb.id,
			milestone_id: mWebStaging.id
		})
	);
	T(web, 'web-announce', 'Write the launch announcement email', {
		due_at: d(14),
		milestone_id: mWebLaunch.id,
		goal_id: gWeb.id
	});
	D(web, 'web-checklist', 'Launch checklist', {
		content:
			'# Launch checklist (Website Relaunch)\n\n6 of 10 done.\n\n- [x] Theme chosen\n- [x] Products exported\n- [x] Descriptions rewritten\n- [x] Photos shot\n- [x] Domain DNS lowered to 5 minutes\n- [x] Analytics tag installed\n- [ ] Shipping rates set\n- [ ] Payment processor connected\n- [ ] Old URLs redirected\n- [ ] Checkout tested on phones'
	});
	D(web, 'web-sitemap', 'Sitemap and page list', {
		content:
			'# Sitemap\n\nHome, Shop, Subscriptions, Wholesale (links to form), Our Story, Brew Guides, Contact.'
	});
	D(web, 'web-start', 'START HERE', {
		content:
			'# START HERE\n\nMoving the store to the new theme. Staging first (Dec 12), public launch Dec 15.'
	});
	E(web, 'web-qa', 'Staging walkthrough with Dev', d(11, '15:00'), d(11, '16:00'));

	// Wholesale Program
	const gWhole = G(whole, 'whole-5', 'Sign 5 wholesale accounts by Jan 31', '2027-01-31');
	const gWholeOps = G(
		whole,
		'whole-ops',
		'Fulfil standing orders without stockouts',
		'2027-02-28'
	);
	const plWholeSales = PL(whole, gWhole, 'whole-sales', 'Outreach and tastings');
	const mWholeFirst = M(whole, gWhole, 'whole-first', 'First signed account', d(18));
	const tPrice = T(whole, 'whole-price', 'Send revised price sheet to Greenleaf', {
		due_at: d(7),
		priority: 1,
		goal_id: gWhole.id,
		plan_id: plWholeSales.id,
		milestone_id: mWholeFirst.id,
		description:
			'Priya asked for the 5 lb bag pricing and the standing-order discount. Use the Dec price sheet.',
		assignees: [USER.name]
	});
	T(whole, 'whole-guide', 'Draft wholesale onboarding guide', {
		due_at: d(16),
		goal_id: gWhole.id,
		plan_id: plWholeSales.id,
		assignees: [USER.name]
	});
	T(whole, 'whole-dockside', 'Follow up with Dockside Grocer', {
		due_at: d(10),
		goal_id: gWhole.id,
		plan_id: plWholeSales.id,
		assignees: [USER.name]
	});
	T(whole, 'whole-samples', 'Mail sample kits to the cafe list', {
		state: 'done',
		goal_id: gWhole.id,
		plan_id: plWholeSales.id
	});
	T(whole, 'whole-forecast', 'Build the standing-order forecast sheet', {
		due_at: d(19),
		goal_id: gWholeOps.id
	});
	T(whole, 'whole-bags', 'Order 5 lb bags and labels', { due_at: d(12), goal_id: gWholeOps.id });
	const fPol = D(whole, 'whole-policies', 'Policies', { is_folder: true });
	D(whole, 'whole-terms', 'Wholesale terms', {
		parent_id: fPol.id,
		updated_at: nov(24),
		content:
			'# Wholesale terms\n\n## Minimums\nMinimum first order 20 lb. Standing orders from 10 lb per week.\n\n## Payment\nNet 15. Card on file for the first two orders.\n\n## Refunds\nDecided Nov 24: refunds within 14 days of delivery for unopened bags. After 14 days, account credit only. Opened bags are never refunded, but we replace a bad roast.\n\n## Delivery\nTuesdays and Fridays inside the county. Shipped elsewhere.'
	});
	D(whole, 'whole-pricesheet', 'December price sheet', {
		parent_id: fPol.id,
		content:
			'# December price sheet\n\n12 oz retail bag: $9.50 wholesale.\n5 lb bag: $58.\nStanding-order discount: 6% from the third month.'
	});
	D(whole, 'whole-leads', 'Lead list', {
		content:
			'# Lead list\n\n- Greenleaf Market (Priya Raman): tasting Dec 8, wants 5 lb pricing.\n- Dockside Grocer (Len): asked for samples, quiet since Nov 20.\n- Cafe Minuet: interested for spring.'
	});
	D(whole, 'whole-start', 'START HERE', {
		content: '# START HERE\n\nGoal: 5 signed accounts by Jan 31. Greenleaf is the closest.'
	});
	const eTasting = E(whole, 'whole-tasting', 'Greenleaf tasting', d(8, '10:00'), d(8, '11:00'), {
		location: 'Greenleaf Market, back office',
		task_id: tPrice.id
	});
	E(whole, 'whole-pricereview', 'Wholesale price sheet review', d(10, '14:30'), d(10, '15:15'));
	E(
		whole,
		'whole-delivery',
		'First county delivery run (dry run)',
		d(18, '08:00'),
		d(18, '10:00')
	);

	// Holiday Campaign
	const gHol = G(holiday, 'hol-boxes', 'Sell 300 gift boxes in December', '2026-12-24');
	const plHol = PL(holiday, gHol, 'hol-plan', 'Gift boxes and tasting night');
	const tInvite = T(holiday, 'hol-invite', 'Invite Priya to holiday tasting', {
		due_at: d(9),
		goal_id: gHol.id,
		plan_id: plHol.id,
		assignees: [USER.name]
	});
	T(holiday, 'hol-photos', 'Book gift box photographer', {
		due_at: d(4),
		priority: 1,
		goal_id: gHol.id,
		plan_id: plHol.id
	});
	T(holiday, 'hol-email1', 'Write gift guide email', {
		due_at: d(8),
		goal_id: gHol.id,
		plan_id: plHol.id
	});
	T(holiday, 'hol-inserts', 'Print box inserts', {
		due_at: d(10),
		goal_id: gHol.id,
		plan_id: plHol.id
	});
	T(holiday, 'hol-venue', 'Confirm tasting night venue', {
		state: 'done',
		goal_id: gHol.id,
		plan_id: plHol.id
	});
	D(holiday, 'hol-checklist', 'Launch checklist', {
		content:
			'# Launch checklist (Holiday Campaign)\n\n2 of 7 done.\n\n- [x] Venue confirmed\n- [x] Box sizes chosen\n- [ ] Photographer booked\n- [ ] Inserts printed\n- [ ] Gift guide email\n- [ ] Tasting invites\n- [ ] Paid list rental'
	});
	D(holiday, 'hol-spend', 'Campaign spend so far', {
		content:
			'# Campaign spend so far\n\nSpent to date: $2,140 (venue deposit $600, box stock $1,540).\nPlanned: photographer $900, inserts $350, list rental $1,200.'
	});
	D(holiday, 'hol-start', 'START HERE', {
		content:
			'# START HERE\n\nThree pushes: gift guide email, tasting night Dec 17, last-ship reminder Dec 19. Budget is set by the parent project.'
	});
	E(holiday, 'hol-tasting', 'Holiday tasting night', d(17, '18:30'), d(17, '21:00'), {
		location: 'The roastery'
	});

	// ---------- Tidewater Podcast ----------
	const pod = P('podcast', 'Tidewater Podcast', 'Interview show about small coastal businesses.');
	const gPod = G(pod, 'pod-s2', 'Launch season 2 with 7 episodes banked', '2027-01-06');
	const plPod = PL(pod, gPod, 'pod-prod', 'Season 2 production');
	const mPod = M(pod, gPod, 'pod-launch', 'Season 2 launch', jan(6));
	['Ep 1: The oyster farmer', 'Ep 2: The ferry captain'].forEach((t, i) =>
		T(pod, 'pod-ep' + i, `Record ${t}`, {
			state: 'done',
			goal_id: gPod.id,
			plan_id: plPod.id,
			milestone_id: mPod.id
		})
	);
	[
		'Ep 3: The grocer',
		'Ep 4: The boat builder',
		'Ep 5: The lighthouse keeper',
		'Ep 6: The baker',
		'Ep 7: The harbor master'
	].forEach((t, i) =>
		T(pod, 'pod-ep' + (i + 2), `Record ${t}`, {
			due_at: d(12 + i * 3),
			goal_id: gPod.id,
			plan_id: plPod.id,
			milestone_id: mPod.id
		})
	);
	const tPodPriya = T(pod, 'pod-priya-q', 'Send Priya the episode questions', {
		due_at: d(11),
		goal_id: gPod.id,
		plan_id: plPod.id,
		description: 'Priya is the guest for Ep 3: The grocer.',
		assignees: [USER.name]
	});
	T(pod, 'pod-art', 'Commission season 2 cover art', { due_at: d(20), goal_id: gPod.id });
	D(pod, 'pod-checklist', 'Launch checklist', {
		content:
			'# Launch checklist (Season 2)\n\n1 of 6 done.\n\n- [x] Guest list final\n- [ ] 7 episodes recorded\n- [ ] Cover art\n- [ ] Trailer\n- [ ] Feed description\n- [ ] Launch email'
	});
	D(pod, 'pod-guests', 'Guest list and notes', {
		content:
			'# Guests\n\nEp 3: Priya Raman, buyer at Greenleaf Market. Likes to talk about shelf placement.\nEp 4: Arne, boat builder.'
	});
	D(pod, 'pod-start', 'START HERE', {
		content: '# START HERE\n\n2 of 7 episodes recorded. Launch Jan 6.'
	});
	E(pod, 'pod-rec3', 'Record Ep 3 with Priya', d(12, '13:00'), d(12, '14:30'), {
		location: 'Studio B'
	});

	// ---------- Book ----------
	const book = P(
		'book',
		'Book: The Quiet Ledger',
		'A practical book on small business money. Manuscript due to the editor in parts.'
	);
	const gBook = G(book, 'book-ms', 'Full manuscript to the editor by Feb 26', '2027-02-26');
	const plBook = PL(book, gBook, 'book-part2', 'Part II drafting');
	const mPart2 = M(book, gBook, 'book-part2-ms', 'Part II to editor', d(18));
	M(book, gBook, 'book-part3-ms', 'Part III to editor', jan(29));
	T(book, 'book-ch5', 'Revise Chapter 5', {
		state: 'done',
		milestone_id: mPart2.id,
		plan_id: plBook.id,
		goal_id: gBook.id
	});
	T(book, 'book-ch6', 'Revise Chapter 6', {
		state: 'in_progress',
		due_at: d(9),
		milestone_id: mPart2.id,
		plan_id: plBook.id,
		goal_id: gBook.id
	});
	const tCh7 = T(book, 'book-ch7', 'Finish Chapter 7 draft', {
		state: 'in_progress',
		due_at: d(13),
		milestone_id: mPart2.id,
		plan_id: plBook.id,
		goal_id: gBook.id
	});
	T(book, 'book-ch8', 'Draft Chapter 8', {
		due_at: d(16),
		milestone_id: mPart2.id,
		plan_id: plBook.id,
		goal_id: gBook.id
	});
	T(book, 'book-permissions', 'Clear permissions for the bakery case study', {
		due_at: d(21),
		goal_id: gBook.id
	});
	const fMs = D(book, 'book-manuscript', 'Manuscript', { is_folder: true });
	const fP2 = D(book, 'book-p2', 'Part II', { is_folder: true, parent_id: fMs.id });
	D(book, 'book-ch6-doc', 'Chapter 6 draft', {
		parent_id: fP2.id,
		content: '# Chapter 6: Paying yourself\n\nDraft, second pass under way.'
	});
	const dCh7 = D(book, 'book-ch7-doc', 'Chapter 7 draft', {
		parent_id: fP2.id,
		links: [{ kind: 'task', id: tCh7.id }],
		content:
			'# Chapter 7: The tax drawer\n\n## Opening\nEvery shoebox has a story.\n\n## The quarterly habit\nSet aside a fixed share on the day money lands.\n\n## Still to write\nThe closing case study.'
	});
	D(book, 'book-outline', 'Book outline', {
		parent_id: fMs.id,
		content: '# Outline\n\nPart I: ch 1 to 4. Part II: ch 5 to 8. Part III: ch 9 to 12.'
	});
	D(book, 'book-start', 'START HERE', {
		content: '# START HERE\n\nPart II (chapters 5 to 8) goes to the editor Dec 18.'
	});
	E(book, 'book-editor', 'Editor check-in', d(15, '11:00'), d(15, '11:30'));

	// ---------- Kitchen Renovation ----------
	const kit = P(
		'kitchen',
		'Kitchen Renovation',
		'Gut and rebuild the kitchen at home. Contractor: Okafor Builders.'
	);
	const gKit = G(kit, 'kit-done', 'Working kitchen by Jan 15', '2027-01-15');
	const plKit = PL(kit, gKit, 'kit-build', 'Build sequence');
	const mKit = M(kit, gKit, 'kit-cab', 'Cabinets in', d(16));
	const tTemplate = T(kit, 'kit-template', 'Countertop template sign-off', {
		state: 'blocked',
		due_at: d(9),
		priority: 1,
		goal_id: gKit.id,
		plan_id: plKit.id,
		description:
			'Waiting on Tom Okafor. Maya has to choose between quartz and butcher block before Tom can template. Butcher block is $1,900 cheaper but needs oiling.'
	});
	T(kit, 'kit-cabinet', 'Cabinet install', {
		due_at: d(16),
		goal_id: gKit.id,
		plan_id: plKit.id,
		milestone_id: mKit.id,
		blocked_by: [tTemplate.id],
		description: 'Two days on site. Cannot start until the countertop template is signed off.'
	});
	T(kit, 'kit-permit', 'Pick up the electrical permit', {
		due_at: d(2),
		priority: 1,
		goal_id: gKit.id,
		plan_id: plKit.id
	});
	T(kit, 'kit-tile', 'Choose backsplash tile', {
		due_at: d(4),
		goal_id: gKit.id,
		plan_id: plKit.id
	});
	T(kit, 'kit-fridge', 'Order the fridge', {
		due_at: d(11),
		goal_id: gKit.id,
		plan_id: plKit.id
	});
	T(kit, 'kit-demo', 'Demolition', { state: 'done', goal_id: gKit.id, plan_id: plKit.id });
	D(kit, 'kit-quotes', 'Contractor quotes', {
		updated_at: nov(30),
		content:
			'# Contractor quotes\n\n## Okafor Builders\nOriginal quote Oct 12: $13,600.\nRevised Nov 30: $14,250 (adds under-cabinet lighting).\n\n## Bayline Remodel\n$15,900, six week wait. Not chosen.'
	});
	D(kit, 'kit-materials', 'Materials and finishes', {
		content:
			'# Materials\n\nCabinets: shaker, painted. Counter: undecided, quartz or butcher block. Tile: undecided.'
	});
	D(kit, 'kit-start', 'START HERE', {
		content:
			'# START HERE\n\nContractor is Tom Okafor. Cabinets Dec 16 if the counter decision is made.'
	});
	const eTom = E(kit, 'kit-tom-call', 'Call with Tom Okafor', d(7, '09:00'), d(7, '09:30'), {
		task_id: tTemplate.id,
		description: 'Counter decision and schedule.'
	});
	E(kit, 'kit-delivery', 'Cabinet delivery window', d(15, '08:00'), d(15, '12:00'));

	// ---------- Taxes ----------
	const tax = P('taxes', 'Annual Taxes 2026', 'Get the year-end paperwork done early.');
	const gTax = G(tax, 'tax-file', 'File by March 1', '2027-03-01');
	T(tax, 'tax-q4', 'Pay Q4 estimated tax', { due_at: jan(15), goal_id: gTax.id });
	T(tax, 'tax-1099', 'Collect 1099s from podcast sponsors', {
		due_at: jan(31),
		goal_id: gTax.id
	});
	T(tax, 'tax-mileage', 'Total the mileage log', { due_at: d(30), goal_id: gTax.id });
	D(tax, 'tax-docs', 'What the accountant needs', {
		content: '# What the accountant needs\n\nP&L, mileage, 1099s, home office square footage.'
	});

	// ---------- Running ----------
	const run = P('run', 'Riverside 10K Training', 'Train for the Riverside 10K on Jan 24.');
	const gRun = G(run, 'run-10k', 'Finish under 55 minutes', '2027-01-24');
	T(run, 'run-long', 'Long run: 8 km', { due_at: d(6), goal_id: gRun.id });
	T(run, 'run-shoes', 'Replace running shoes', { due_at: d(13), goal_id: gRun.id });
	E(run, 'run-club', 'Run club', d(6, '07:30'), d(6, '08:30'));
	E(run, 'run-club2', 'Run club', d(13, '07:30'), d(13, '08:30'));

	// ---------- Newsletter ----------
	const news = P(
		'newsletter',
		'Newsletter: Slow Money',
		'Fortnightly email on small business money.'
	);
	const gNews = G(news, 'news-2k', 'Reach 2,000 subscribers', '2027-03-31');
	T(news, 'news-41', 'Write issue 41', { due_at: d(10), goal_id: gNews.id });
	T(news, 'news-swap', 'Arrange a newsletter swap', { due_at: d(17), goal_id: gNews.id });
	D(news, 'news-ideas', 'Issue ideas', {
		content:
			'# Issue ideas\n\nThe tax drawer (ties to the book). Paying yourself. Wholesale math.'
	});

	// ---------- Shared: Dental Practice Rebrand (Jordan owns it) ----------
	const dental = P(
		'dental',
		'Dental Practice Rebrand',
		'New name, logo and signage for Blake Family Dental.',
		{
			owner: 'Jordan Blake',
			my_role: 'editor',
			shared_with_me: true,
			members: [
				{ name: 'Jordan Blake', role: 'owner', is_me: false },
				{ name: USER.name, role: 'editor', is_me: true },
				{ name: 'Sam Ortiz', role: 'editor', is_me: false }
			]
		}
	);
	const gDen = G(dental, 'den-launch', 'New brand on the door by Feb 1', '2027-02-01');
	const plDen = PL(dental, gDen, 'den-identity', 'Identity and signage');
	T(dental, 'den-logo2', 'Logo concepts round 2', {
		due_at: d(9),
		goal_id: gDen.id,
		plan_id: plDen.id,
		assignees: [USER.name]
	});
	T(dental, 'den-signage', 'Signage vendor shortlist', {
		due_at: d(11),
		goal_id: gDen.id,
		plan_id: plDen.id,
		assignees: [USER.name]
	});
	T(dental, 'den-palette', 'Approve color palette', {
		due_at: d(8),
		priority: 1,
		goal_id: gDen.id,
		plan_id: plDen.id,
		assignees: ['Jordan Blake']
	});
	T(dental, 'den-newsletter', 'Patient newsletter copy', {
		due_at: d(10),
		goal_id: gDen.id,
		plan_id: plDen.id,
		assignees: ['Sam Ortiz']
	});
	T(dental, 'den-forms', 'Reprint intake forms', {
		due_at: d(12),
		goal_id: gDen.id,
		plan_id: plDen.id,
		assignees: ['Sam Ortiz']
	});
	T(dental, 'den-domain', 'Buy the new domain', {
		due_at: d(18),
		goal_id: gDen.id,
		assignees: []
	});
	D(dental, 'den-brief', 'Creative brief', {
		content: '# Creative brief\n\nFriendly, calm, not clinical. Blues and a warm sand.'
	});
	D(dental, 'den-start', 'START HERE', {
		content:
			'# START HERE\n\nJordan owns the decisions. Maya does identity, Sam does patient comms.'
	});
	E(dental, 'den-review', 'Logo review with Jordan', d(9, '16:00'), d(9, '16:45'));

	// ---------- Workspace shelf ----------
	T(ws, 'ws-dentist', 'Book my own dentist appointment', {});
	D(ws, 'ws-note1', 'Idea: coffee and books bundle', {
		content:
			'Sell a signed copy of the book with a bag of beans. Ask the editor about bulk copies.'
	});
	D(ws, 'ws-note2', 'Gift ideas for mum', {
		content: 'Scarf, the good olive oil, a framed photo.'
	});

	// ---------- No-project events ----------
	E(null, 'np-dinner', 'Dinner with Alex', d(8, '19:00'), d(8, '21:00'));
	E(null, 'np-vet', 'Vet appointment', d(10, '08:30'), d(10, '09:00'));

	// ---------- Filler, so lists are not trivially short ----------
	const filler = {
		[harbor.key]: [
			'Reorder kraft bags',
			'Clean the roaster chaff collector',
			'Update the staff rota',
			'Renew the food handler permit',
			'Review the green coffee contract',
			'Fix the label printer',
			'Pay the landlord for Q1 parking',
			'Plan the cupping for new origins'
		],
		[web.key]: [
			'Add the brew guide pages',
			'Write the returns page',
			'Compress hero images',
			'Set up abandoned cart email',
			'Check alt text on product photos'
		],
		[whole.key]: [
			'Print 50 price sheets',
			'Add wholesale form to the site',
			'Call Cafe Minuet in January',
			'Draft the standing-order contract',
			'Price out delivery crates'
		],
		[holiday.key]: [
			'Order ribbon',
			'Schedule last-ship reminder email',
			'Count box stock',
			'Post the tasting night on Instagram'
		],
		[pod.key]: [
			'Edit Ep 1',
			'Edit Ep 2',
			'Write the season trailer script',
			'Renew the hosting plan',
			'Pitch two sponsors'
		],
		[book.key]: [
			'Check the figures in Chapter 3',
			'Collect endorsements',
			'Write the acknowledgements',
			'Send the author photo',
			'Draft the back cover copy'
		],
		[kit.key]: [
			'Pick cabinet handles',
			'Schedule the plumber',
			'Choose the sink',
			'Paint samples on the wall',
			'Book the final inspection'
		],
		[dental.key]: ['Photograph the waiting room', 'Collect patient testimonials']
	};
	for (const p of w.projects) {
		(filler[p.key] ?? []).forEach((title, i) =>
			T(p, `${p.key}-fill${i}`, title, {
				due_at: i % 3 === 0 ? null : i % 2 ? d(20 + i) : jan(4 + i),
				assignees: p.key === 'dental' ? ['Sam Ortiz'] : []
			})
		);
	}
	const fillerDocs = {
		[harbor.key]: ['Supplier contacts', 'Roast log', 'Staff handbook', 'Cupping notes'],
		[web.key]: ['Product copy drafts', 'Theme settings notes', 'Shipping zones'],
		[whole.key]: ['Sample kit contents', 'Standing-order contract draft'],
		[pod.key]: ['Season 1 retro', 'Sponsor pitch', 'Recording setup'],
		[book.key]: ['Research notes', 'Editor feedback round 1', 'Title ideas'],
		[kit.key]: ['Measurements', 'Appliance specs', 'Permit paperwork']
	};
	for (const p of w.projects)
		(fillerDocs[p.key] ?? []).forEach((title, i) =>
			D(p, `${p.key}-fdoc${i}`, title, {
				content: `# ${title}\n\nWorking notes for ${p.name}.`
			})
		);

	// Finished work and old notes, so a project is the size a real active one is (reading a
	// whole project at once should cost what it really costs).
	const history = {
		[harbor.key]: [
			'supplier invoice',
			'roast profile',
			'staff schedule',
			'equipment log',
			'green coffee order'
		],
		[web.key]: [
			'homepage copy',
			'product page',
			'checkout flow',
			'theme setting',
			'image batch'
		],
		[whole.key]: ['sample kit', 'cafe lead', 'price quote', 'delivery route', 'order form'],
		[holiday.key]: [
			'gift box mockup',
			'email draft',
			'venue quote',
			'social post',
			'insert design'
		],
		[pod.key]: ['guest pitch', 'episode outline', 'audio edit', 'show notes', 'sponsor read'],
		[book.key]: ['chapter outline', 'case study', 'editor note', 'research source', 'figure'],
		[kit.key]: [
			'contractor quote',
			'material sample',
			'permit form',
			'floor plan',
			'appliance spec'
		],
		[dental.key]: [
			'logo sketch',
			'color test',
			'signage quote',
			'patient survey',
			'letterhead proof'
		]
	};
	const verbs = ['Review', 'Update', 'Send', 'Draft', 'File', 'Confirm'];
	for (const p of w.projects) {
		const nouns = history[p.key] ?? [];
		nouns.forEach((noun, i) =>
			verbs.forEach((verb, j) => {
				T(p, `${p.key}-hist${i}-${j}`, `${verb} the ${noun}`, {
					state: 'done',
					due_at: nov(1 + ((i * 6 + j) % 27)),
					assignees:
						p.key === 'dental' ? [['Sam Ortiz', 'Jordan Blake', USER.name][j % 3]] : []
				});
			})
		);
		nouns.forEach((noun, i) => {
			D(p, `${p.key}-hdoc${i}`, `Notes: ${noun}`, {
				updated_at: nov(3 + i * 4),
				content: `# Notes: ${noun}\n\n## What happened\nWorked through the ${noun} for ${p.name}.\n\n## Follow-ups\nNone open.`
			});
			D(p, `${p.key}-hdoc${i}b`, `${noun[0].toUpperCase()}${noun.slice(1)} archive`, {
				updated_at: nov(2 + i * 3),
				content: `# ${noun} archive\n\nOlder versions kept for reference.`
			});
		});
	}

	// ---------- People ----------
	PERSON('priya', 'Priya Raman', 'Buyer at Greenleaf Market. Wholesale lead and podcast guest.', {
		org: 'Greenleaf Market',
		notes: 'Prefers email before 9am. Wants 5 lb bag pricing. Guest on Ep 3.',
		links: [
			{ kind: 'project', id: whole.id },
			{ kind: 'task', id: tPrice.id },
			{ kind: 'task', id: tInvite.id },
			{ kind: 'task', id: tPodPriya.id },
			{ kind: 'event', id: eTasting.id }
		]
	});
	PERSON('tom', 'Tom Okafor', 'Contractor, Okafor Builders. Running the kitchen job.', {
		org: 'Okafor Builders',
		notes: 'Calls, does not email. Needs the counter decision to template.',
		links: [
			{ kind: 'project', id: kit.id },
			{ kind: 'task', id: tTemplate.id },
			{ kind: 'event', id: eTom.id }
		]
	});
	PERSON('jordan', 'Jordan Blake', 'Dentist. Owns the Dental Practice Rebrand project.', {
		org: 'Blake Family Dental',
		links: [{ kind: 'project', id: dental.id }]
	});
	PERSON('sam', 'Sam Ortiz', 'Office manager at Blake Family Dental.', {
		org: 'Blake Family Dental',
		links: [{ kind: 'project', id: dental.id }]
	});
	PERSON('len', 'Len Castellano', 'Owner of Dockside Grocer.', {
		org: 'Dockside Grocer',
		links: [{ kind: 'project', id: whole.id }]
	});
	PERSON('ines', 'Ines Abara', 'Editor at Saltmarsh Press.', {
		org: 'Saltmarsh Press',
		links: [{ kind: 'project', id: book.id }]
	});
	PERSON('dev', 'Dev Patel', 'Freelance web developer.', {
		links: [{ kind: 'project', id: web.id }]
	});
	PERSON('alex', 'Alex Chen', "Maya's brother.", {});

	// ---------- Daily brief ----------
	const prio = [
		{
			t: w.tasks.find((t) => t.key === 'kit-template'),
			why: 'Blocks the cabinet install on Dec 16.'
		},
		{ t: tPrice, why: 'Due Monday, the Greenleaf tasting is Tuesday.' },
		{ t: w.tasks.find((t) => t.key === 'book-ch6'), why: 'Part II goes to the editor Dec 18.' },
		{ t: w.tasks.find((t) => t.key === 'hol-photos'), why: 'Overdue since Friday.' }
	];
	w.brief = {
		id: uid('brief:' + TODAY),
		date: TODAY,
		executive:
			'Two decisions are holding work up: the kitchen counter, and Greenleaf pricing. The book is on pace. Holiday photos slipped.',
		priorities: prio.map((p, i) => ({
			rank: i + 1,
			kind: 'task',
			id: p.t.id,
			title: p.t.title,
			project_id: p.t.project_id,
			why: p.why
		})),
		attention: [
			'Renew business insurance is 2 days overdue (Harbor Coffee Roasters).',
			'Pick up the electrical permit is 3 days overdue (Kitchen Renovation).'
		]
	};
	return w;
}

// ---------- Small lookups every arm shares ----------
export function indexWorld(w) {
	const byId = new Map();
	const put = (kind, rows) => rows.forEach((r) => byId.set(r.id, { kind, row: r }));
	put('project', w.projects);
	put('goal', w.goals);
	put('plan', w.plans);
	put('milestone', w.milestones);
	put('task', w.tasks);
	put('document', w.documents);
	put('event', w.events);
	put('person', w.people);
	byId.set(w.brief.id, { kind: 'brief', row: w.brief });
	const project = (id) => w.projects.find((p) => p.id === id) ?? null;
	const isOpen = (t) => t.state !== 'done';
	const isOverdue = (t) => isOpen(t) && t.due_at && t.due_at.slice(0, 10) < w.today;
	const k = (key) => {
		for (const { row } of byId.values()) if (row.key === key) return row;
		throw new Error('no row with key ' + key);
	};
	return { byId, project, isOpen, isOverdue, k };
}
