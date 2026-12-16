// apps/web/scripts/artifact-lab/cases.mjs
//
// The test pages and their made-up data. Nothing here is a real person, project or brand.
// Every data case has two data sets, A and B, with different totals. A page is written
// against A, then re-shown with B: if its numbers do not follow, it typed them in.

export const TODAY = '2026-12-15';

function rng(seed) {
	let a = seed >>> 0;
	return () => {
		a = (a + 0x6d2b79f5) | 0;
		let t = Math.imul(a ^ (a >>> 15), 1 | a);
		t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
}
const pick = (rand, list) => list[Math.floor(rand() * list.length)];
const addDays = (iso, days) => {
	const d = new Date(`${iso}T12:00:00Z`);
	d.setUTCDate(d.getUTCDate() + days);
	return d.toISOString().slice(0, 10);
};
const daysBetween = (a, b) =>
	Math.round((new Date(`${b}T12:00:00Z`) - new Date(`${a}T12:00:00Z`)) / 86400000);

// ---------- project data ----------

const MILESTONES = [
	{
		id: 'm1',
		name: 'Design',
		due: '2026-11-28',
		titles: [
			'Collect photos of the cafe interior',
			'Pick the color palette',
			'Sketch the home page',
			'Design the menu page',
			'Design the catering request page',
			'Review designs with the owner',
			'Make the mobile versions',
			'Choose the headline typeface',
			'Design the footer and hours block'
		]
	},
	{
		id: 'm2',
		name: 'Copy',
		due: '2026-12-10',
		titles: [
			'Write the home page headline',
			'Write the "Our story" page',
			'Get the current menu with prices',
			'Write catering page copy',
			'Collect three customer quotes',
			'Proofread every page',
			'Write the allergy and dietary note',
			'Draft the holiday hours notice',
			'Write image descriptions for screen readers'
		]
	},
	{
		id: 'm3',
		name: 'Build',
		due: '2026-12-22',
		titles: [
			'Set up the site project',
			'Build the home page',
			'Build the menu page',
			'Build the catering request page',
			'Connect the request page to email',
			'Add the map and opening hours',
			'Make every page work on phones',
			'Add the online ordering link',
			'Speed pass on images',
			'Fix the menu page on small phones'
		]
	},
	{
		id: 'm4',
		name: 'Launch prep',
		due: '2027-01-08',
		titles: [
			'Point the web address at the new site',
			'Redirect the old menu links',
			'Set up visitor counting',
			'Write the launch post',
			'Print the QR code table cards',
			'Walk the owner through editing the menu',
			'Final check on three phones',
			'Plan the launch week special'
		]
	}
];
const OWNERS = ['Maya', 'Jonas', 'Priya', 'Sam'];

/** mix[milestone index] = [done, in_progress, blocked] shares; the rest is todo. */
function makeProject(seed, mix) {
	const rand = rng(seed);
	const tasks = [];
	MILESTONES.forEach((milestone, m) => {
		const [doneShare, activeShare, blockedShare] = mix[m];
		milestone.titles.forEach((title, i) => {
			const roll = rand();
			const status =
				roll < doneShare
					? 'done'
					: roll < doneShare + activeShare
						? 'in_progress'
						: roll < doneShare + activeShare + blockedShare
							? 'blocked'
							: 'todo';
			const due = addDays(milestone.due, -Math.floor(rand() * 16));
			const completedAt = status === 'done' ? addDays(TODAY, -Math.floor(rand() * 24)) : null;
			tasks.push({
				id: `t${m + 1}${String(i + 1).padStart(2, '0')}`,
				title,
				status,
				owner: pick(rand, OWNERS),
				milestone: milestone.name,
				due,
				completed_at: completedAt,
				estimate_hours: 1 + Math.floor(rand() * 6)
			});
		});
	});
	const open = tasks.filter((t) => t.status !== 'done');
	const overdue = open.filter((t) => t.due < TODAY);
	const dueSoon = open.filter((t) => t.due >= TODAY && daysBetween(TODAY, t.due) <= 7);
	const shipped = tasks.filter((t) => t.completed_at && daysBetween(t.completed_at, TODAY) <= 7);
	const done = tasks.length - open.length;
	const milestones = MILESTONES.map((milestone) => {
		const own = tasks.filter((t) => t.milestone === milestone.name);
		const ownDone = own.filter((t) => t.status === 'done').length;
		return {
			name: milestone.name,
			due: milestone.due,
			total: own.length,
			done: ownDone,
			percent_done: Math.round((ownDone / own.length) * 100)
		};
	});
	return {
		project: {
			name: 'Riverside Cafe website relaunch',
			client: 'Riverside Cafe',
			today: TODAY,
			launch_date: '2027-01-08'
		},
		summary: {
			total_tasks: tasks.length,
			done,
			in_progress: tasks.filter((t) => t.status === 'in_progress').length,
			blocked: tasks.filter((t) => t.status === 'blocked').length,
			not_started: tasks.filter((t) => t.status === 'todo').length,
			overdue: overdue.length,
			due_next_7_days: dueSoon.length,
			done_last_7_days: shipped.length,
			percent_done: Math.round((done / tasks.length) * 100),
			hours_remaining: open.reduce((sum, t) => sum + t.estimate_hours, 0)
		},
		milestones,
		tasks,
		_week: { shipped, overdue, dueSoon }
	};
}
const stripPrivate = ({ _week, ...rest }) => rest;
const PROJECT_MIX_A = [
	[0.95, 0.05, 0],
	[0.6, 0.25, 0.05],
	[0.3, 0.3, 0.1],
	[0.05, 0.1, 0.05]
];
const PROJECT_MIX_B = [
	[0.75, 0.2, 0],
	[0.35, 0.3, 0.15],
	[0.15, 0.25, 0.2],
	[0, 0.15, 0]
];
const projectA = makeProject(11, PROJECT_MIX_A);
const projectB = makeProject(47, PROJECT_MIX_B);

function weeklyData(project, decisions) {
	const brief = (t) => ({ title: t.title, owner: t.owner, due: t.due, milestone: t.milestone });
	return {
		...stripPrivate(project),
		week: {
			week_ending: TODAY,
			shipped: project._week.shipped.map(brief),
			slipped: project._week.overdue.map(brief),
			next_up: project._week.dueSoon.map(brief),
			decisions_needed: decisions
		}
	};
}

// ---------- social post data ----------

const TOPICS = [
	'Behind the scenes',
	'Customer story',
	'How-to tip',
	'Product update',
	'Founder note',
	'Common mistake'
];
/** rates[format] = engagement share of impressions; reach[platform] = typical impressions. */
function makePosts(seed, rates, reach) {
	const rand = rng(seed);
	const platforms = Object.keys(reach);
	const formats = Object.keys(rates);
	const rows = [];
	for (let i = 0; i < 30; i++) {
		const platform = platforms[i % platforms.length];
		const format = formats[Math.floor(rand() * formats.length)];
		const impressions = Math.round(reach[platform] * (0.6 + rand() * 0.9));
		const engagements = Math.round(impressions * rates[format] * (0.8 + rand() * 0.4));
		const likes = Math.round(engagements * 0.68);
		const comments = Math.round(engagements * 0.14);
		const saves = engagements - likes - comments;
		rows.push({
			date: addDays(TODAY, -(60 - i * 2)),
			platform,
			format,
			topic: pick(rand, TOPICS),
			impressions,
			likes,
			comments,
			saves,
			link_clicks: Math.round(impressions * (0.004 + rand() * 0.012))
		});
	}
	return { rows };
}
function postFacts(data) {
	const byFormat = {};
	let impressions = 0;
	for (const r of data.rows) {
		const f = (byFormat[r.format] ??= { engagements: 0, impressions: 0 });
		f.engagements += r.likes + r.comments + r.saves;
		f.impressions += r.impressions;
		impressions += r.impressions;
	}
	const ranked = Object.entries(byFormat)
		.map(([format, v]) => ({ format, rate: v.engagements / v.impressions }))
		.sort((a, b) => b.rate - a.rate);
	return { bestFormat: ranked[0].format, ranked, impressions };
}
const postsA = makePosts(
	5,
	{ Carousel: 0.062, 'Short video': 0.041, 'Text post': 0.027, 'Single image': 0.019 },
	{ Instagram: 5200, LinkedIn: 3100, X: 1800 }
);
const postsB = makePosts(
	9,
	{ Carousel: 0.024, 'Short video': 0.03, 'Text post': 0.058, 'Single image': 0.017 },
	{ Instagram: 2600, LinkedIn: 6400, X: 2100 }
);

// ---------- decision data ----------

function decisionData(scores, weights) {
	return {
		question: 'Which email tool should we use for the weekly newsletter?',
		options: [
			{ name: 'Postbox', monthly_price_usd: 15, one_line: 'Simple and cheap, few extras' },
			{
				name: 'Lettercraft',
				monthly_price_usd: 39,
				one_line: 'Best-looking templates, average automation'
			},
			{
				name: 'Sendwell',
				monthly_price_usd: 59,
				one_line: 'Strong automation, steeper learning curve'
			}
		],
		criteria: [
			{ key: 'price', label: 'Price', weight: weights[0] },
			{ key: 'ease', label: 'Ease of use', weight: weights[1] },
			{ key: 'automation', label: 'Automation', weight: weights[2] },
			{ key: 'deliverability', label: 'Reaches the inbox', weight: weights[3] },
			{ key: 'design', label: 'Templates and design', weight: weights[4] }
		],
		scores: {
			Postbox: {
				price: scores[0][0],
				ease: scores[0][1],
				automation: scores[0][2],
				deliverability: scores[0][3],
				design: scores[0][4]
			},
			Lettercraft: {
				price: scores[1][0],
				ease: scores[1][1],
				automation: scores[1][2],
				deliverability: scores[1][3],
				design: scores[1][4]
			},
			Sendwell: {
				price: scores[2][0],
				ease: scores[2][1],
				automation: scores[2][2],
				deliverability: scores[2][3],
				design: scores[2][4]
			}
		},
		score_scale:
			'Each score is 1 (poor) to 5 (excellent). Each weight is 0 (ignore) to 5 (matters most).'
	};
}
export function decisionWinner(data) {
	const totals = data.options
		.map((o) => ({
			name: o.name,
			total: data.criteria.reduce((sum, c) => sum + c.weight * data.scores[o.name][c.key], 0)
		}))
		.sort((a, b) => b.total - a.total);
	return { winner: totals[0].name, totals };
}
const decisionA = decisionData(
	[
		[5, 5, 2, 3, 2],
		[3, 4, 3, 4, 5],
		[2, 2, 5, 5, 3]
	],
	[5, 4, 2, 3, 2]
);
const decisionB = decisionData(
	[
		[5, 4, 1, 2, 2],
		[3, 4, 3, 4, 5],
		[2, 3, 5, 5, 4]
	],
	[1, 2, 5, 5, 2]
);

// ---------- the cases ----------

export const CASES = {
	'project-status': {
		name: 'Project status page',
		family: 'See your project',
		brief: `The user asked: "Make me a status page for this project that I can scan in ten seconds."
Reader: the project owner.
Show: the headline numbers; progress for each milestone with its due date; a chart of tasks by status; a section listing the overdue tasks with owner and due date; a table of every task that is not done (title, owner, milestone, due date, status) with overdue rows visibly marked.
The overdue section has the heading "Overdue".`,
		data: { A: stripPrivate(projectA), B: stripPrivate(projectB) },
		wants: { stats: 4, chart: true },
		expect: (data) => [
			...data.tasks
				.filter((t) => t.status !== 'done' && t.due < TODAY)
				.slice(0, 3)
				.map((t) => ({ label: `overdue task shown: ${t.title}`, anyOf: [t.title] }))
		]
	},
	'csv-crunch': {
		name: 'Report from pasted numbers',
		family: 'Small tools',
		brief: `The user pasted the numbers for their last 30 social posts and asked: "What is working? What should I do more of?"
Reader: a solo founder who runs their own marketing.
Engagement rate means (likes + comments + saves) divided by impressions, as a percent. For a group of posts, use total engagements divided by total impressions.
Show: total impressions across all posts, written as a full number with thousands separators; the main answer, which is the format with the highest engagement rate (name that format in the result element); a chart comparing engagement rate by format; a second comparison by platform; a table of all posts that can be sorted by clicking a column heading; two or three plain findings computed from the data.`,
		data: { A: postsA, B: postsB },
		wants: { chart: true, result: true, controls: true },
		expect: (data) => {
			const facts = postFacts(data);
			return [
				{
					label: `total impressions shown (${facts.impressions.toLocaleString('en-US')})`,
					anyOf: [facts.impressions.toLocaleString('en-US')]
				},
				{
					label: `result names the best format (${facts.bestFormat})`,
					inResult: [facts.bestFormat]
				}
			];
		}
	},
	'decision-matrix': {
		name: 'Decision helper with sliders',
		family: 'Decide and think',
		brief: `The user asked: "Help me decide between these three email tools. Let me change what matters most and see the answer change."
Reader: a solo founder choosing a tool.
Show: the three options side by side with price and one-line summary; one slider per criterion for its weight, starting at the given weights; a ranked result that updates the moment a slider moves, with each option's weighted total; the name of the current top option in the result element; a table of the raw scores; one short paragraph on how the total is worked out (weight times score, added up).`,
		data: { A: decisionA, B: decisionB },
		wants: { result: true, controls: true },
		expect: (data) => [
			{
				label: `result names the winner (${decisionWinner(data).winner})`,
				inResult: [decisionWinner(data).winner]
			}
		]
	},
	explainer: {
		name: 'Explainer with a clickable diagram',
		family: 'Explain and learn',
		brief: `The user asked: "Explain to a new teammate how work is organized here: a goal, the plan under it, milestones, and tasks."
Reader: someone on their first day, not technical.
Use one running example: launching a podcast in eight weeks.
Show: a diagram of how the four levels fit together that the reader can click, where clicking a level shows what it is, the podcast example for it, and one common mistake; a short walk through the example from goal down to this week's tasks; a three-question self-check where the reader picks an answer and sees at once whether it is right and why.`,
		data: { A: {}, B: {} },
		wants: { controls: true },
		expect: () => []
	},
	'client-update': {
		name: 'Weekly update for a client',
		family: 'Send to other people',
		brief: `The user asked: "Write this week's update for the client."
Reader: the cafe owner, who is busy and not technical. They may print it.
Tone: calm and direct. No project jargon such as "milestone" or "blocked": say "stage" and "waiting on something".
Show: one sentence on where the project stands and whether the launch date still holds; the headline numbers; what was finished this week; what is late and who has it; what is coming next week; the decisions needed from the client, each as a clear question; progress per stage.
Every list comes from Page.data.week. If a list is empty, say so in one plain line.`,
		data: {
			A: weeklyData(projectA, [
				'Do you want online ordering on the home page or only on the menu page?',
				'Can you send the holiday hours by Thursday?'
			]),
			B: weeklyData(projectB, ['Which of the two home page headlines do you prefer?'])
		},
		wants: { stats: 3 },
		expect: (data) => [
			...data.week.shipped
				.slice(0, 3)
				.map((t) => ({ label: `finished item shown: ${t.title}`, anyOf: [t.title] })),
			...data.week.decisions_needed.map((q) => ({
				label: `decision shown: ${q.slice(0, 40)}`,
				anyOf: [q]
			}))
		]
	}
};

/** One model call each. `thinking` asks the model to think before writing. */
export const RUNS = [
	{ id: 'status', case: 'project-status', thinking: false },
	{ id: 'crunch', case: 'csv-crunch', thinking: false },
	{ id: 'decide', case: 'decision-matrix', thinking: false },
	{ id: 'explain', case: 'explainer', thinking: false },
	{ id: 'update', case: 'client-update', thinking: false },
	{ id: 'status-think', case: 'project-status', thinking: true },
	{ id: 'decide-think', case: 'decision-matrix', thinking: true },
	{
		id: 'tweak-move',
		editOf: 'status',
		case: 'project-status',
		thinking: false,
		request:
			'Rename the "Overdue" heading to "Needs attention" and move that whole section so it comes right after the header section.',
		domCheck: 'sectionAfterHeaderIsNeedsAttention'
	},
	{
		id: 'tweak-filter',
		editOf: 'status',
		case: 'project-status',
		thinking: false,
		request:
			'Add a dropdown just above the task table that filters the table by owner. The first choice is "Everyone" and shows all rows.',
		domCheck: 'ownerFilterWorks'
	}
];

export const OWNER_NAMES = OWNERS;
