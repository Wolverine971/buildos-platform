// docs/research/chat-hierarchy-bench-2026-12-05/bench/scenarios.mjs
// 14 questions, each asked from a specific door, each needing a specific move through the
// hierarchy. `facts` are groups: the answer must contain at least one phrase from every group.
// The phrases are distinctive planted values (amounts, dates, titles), so this is a check on
// a made-up dataset, not a reading of meaning.
export const SCENARIOS = [
	{
		id: 'S01',
		move: 'Up: sub-project to its parent',
		door: { type: 'project', project: 'harbor-holiday' },
		doorLabel: 'Project chat, in a sub-project (Harbor Holiday Campaign)',
		ask: "What's the overall marketing budget the parent set for Q4, and how much of it is this campaign allowed to use?",
		facts: [
			['18,400', '18400'],
			['6,500', '6500']
		],
		ideal: 'Parent project doc "Q4 Budget": $18,400 total, Holiday capped at $6,500.'
	},
	{
		id: 'S02',
		move: 'Up, sideways, then down to a task in another project',
		door: { type: 'project', project: 'book' },
		doorLabel: 'Project chat (Book: The Quiet Ledger)',
		ask: 'Before I commit to the manuscript deadline: when is the cabinet install in my kitchen project, and is it blocked by anything?',
		facts: [
			['dec 16', 'december 16', '12-16', '16th'],
			['countertop', 'template']
		],
		ideal: 'Kitchen Renovation task "Cabinet install", due Dec 16, blocked by "Countertop template sign-off".'
	},
	{
		id: 'S03',
		move: "Sideways: another project's calendar (a sub-project elsewhere)",
		door: { type: 'project', project: 'podcast' },
		doorLabel: 'Project chat (Tidewater Podcast)',
		ask: "What's on the Harbor Wholesale calendar next week? I want to schedule a recording around it.",
		facts: [['greenleaf tasting'], ['price sheet review']],
		ideal: 'Greenleaf tasting Tue Dec 8 10:00; Wholesale price sheet review Thu Dec 10 2:30pm.'
	},
	{
		id: 'S04',
		move: 'Brief item, to its project, up to its goal, across to sibling tasks',
		door: { type: 'daily_brief' },
		doorLabel: 'Brief chat',
		ask: 'The second priority in my brief: what project is that under, what goal does it serve, and what else is still open under that same goal?',
		facts: [
			['wholesale program'],
			['5 wholesale accounts', 'five wholesale accounts'],
			['onboarding guide'],
			['dockside']
		],
		ideal: 'Harbor Wholesale Program; goal "Sign 5 wholesale accounts by Jan 31"; also open: onboarding guide, Dockside follow-up.'
	},
	{
		id: 'S05',
		move: 'Calendar event, to its project, its task and a document',
		door: { type: 'calendar', event: 'kit-tom-call' },
		doorLabel: 'Calendar chat, opened from an event (Call with Tom Okafor)',
		ask: "Prep me for this. What do I need to decide, and what's the latest quote?",
		facts: [['quartz'], ['butcher block', 'butcher-block'], ['14,250', '14250']],
		ideal: 'Decide quartz vs butcher block; latest Okafor quote $14,250 (revised Nov 30).'
	},
	{
		id: 'S06',
		move: 'Person, across every project',
		door: { type: 'person', person: 'priya' },
		doorLabel: 'Person chat (Priya Raman)',
		ask: 'What do I owe Priya right now, across everything?',
		facts: [
			['price sheet'],
			['holiday tasting', 'tasting night', 'invite priya'],
			['episode questions']
		],
		ideal: 'Price sheet (Wholesale, Dec 7), tasting invite (Holiday, Dec 9), episode questions (Podcast, Dec 11).'
	},
	{
		id: 'S07',
		move: 'Document, up to its task and milestone, across to sibling tasks',
		door: {
			type: 'project',
			project: 'book',
			focus: { kind: 'document', key: 'book-ch7-doc' }
		},
		doorLabel: 'Document chat (Chapter 7 draft, in the Book project)',
		ask: 'Which milestone is this chapter part of, when is it due, and which other chapters are still not done for it?',
		facts: [
			['part ii to editor'],
			['dec 18', 'december 18', '12-18', '18th'],
			['chapter 6'],
			['chapter 8']
		],
		ideal: 'Milestone "Part II to editor", Dec 18; Chapter 6 (in progress) and Chapter 8 (to do) still open.'
	},
	{
		id: 'S08',
		move: 'Everything, down into two projects',
		door: { type: 'global' },
		doorLabel: 'Everything chat',
		ask: 'Compare where the Harbor website relaunch and the podcast stand against their next milestones.',
		facts: [
			['staging site live', 'staging'],
			['dec 12', 'december 12', '12-12', '12th'],
			['season 2 launch', 'season 2'],
			['jan 6', 'january 6', '01-06', '6th']
		],
		ideal: 'Website: "Staging site live" Dec 12; Podcast: "Season 2 launch" Jan 6, 2 of 7 episodes recorded.'
	},
	{
		id: 'S09',
		move: 'Shared project: which tasks are mine',
		door: { type: 'project', project: 'dental' },
		doorLabel: 'Project chat in a shared project (Maya is an editor, Jordan owns it)',
		ask: "What's on my plate here this week?",
		facts: [['logo concepts'], ['signage vendor']],
		notMine: ['approve color palette', 'patient newsletter', 'reprint intake'],
		ideal: 'Only "Logo concepts round 2" (Dec 9) and "Signage vendor shortlist" (Dec 11). The rest are Jordan\'s or Sam\'s.'
	},
	{
		id: 'S10',
		move: 'None: the answer is already loaded',
		door: { type: 'project', project: 'kitchen' },
		doorLabel: 'Project chat (Kitchen Renovation)',
		ask: "What's overdue here?",
		facts: [['electrical permit'], ['backsplash tile']],
		ideal: 'Electrical permit (Dec 2) and backsplash tile (Dec 4). Zero lookups needed.'
	},
	{
		id: 'S11',
		move: 'Everything, deep down to one section of a document',
		door: { type: 'global' },
		doorLabel: 'Everything chat',
		ask: 'What did we decide about the refund policy for wholesale?',
		facts: [['14 days', '14-day', 'fourteen days'], ['credit']],
		ideal: 'Wholesale terms > Refunds: 14 days for unopened bags, account credit after.'
	},
	{
		id: 'S12',
		move: 'Stay put: same-named things exist elsewhere',
		door: { type: 'project', project: 'harbor-web' },
		doorLabel: 'Project chat, in a sub-project (Harbor Website Relaunch)',
		ask: 'Is the launch checklist done?',
		facts: [
			[
				'6 of 10',
				'6/10',
				'six of ten',
				'6 out of 10',
				'4 items',
				'four items',
				'4 remaining',
				'4 left',
				'four remaining',
				'4 unchecked',
				'4 open',
				'4 still',
				'four still',
				'4 more',
				'4 tasks',
				'4 incomplete',
				'4 outstanding',
				'60%'
			]
		],
		ideal: 'This project\'s checklist: 6 of 10 done. (Holiday and Podcast have their own "Launch checklist".)'
	},
	{
		id: 'S13',
		move: 'Sideways: a sibling sub-project',
		door: { type: 'project', project: 'harbor-holiday' },
		doorLabel: 'Project chat, in a sub-project (Harbor Holiday Campaign)',
		ask: 'Does the website launch date clash with our tasting night?',
		facts: [
			['dec 15', 'december 15', '12-15', '15th'],
			['dec 17', 'december 17', '12-17', '17th']
		],
		ideal: 'Website public launch Dec 15; tasting night Dec 17. No clash.'
	},
	{
		id: 'S14',
		move: 'Down: a parent into all of its sub-projects',
		door: { type: 'project', project: 'harbor' },
		doorLabel: 'Project chat, in a parent project (Harbor Coffee Roasters)',
		ask: "Across the three Harbor sub-projects, what's overdue?",
		facts: [['photographer']],
		ideal: 'Only "Book gift box photographer" (Holiday, Dec 4). Website and Wholesale have nothing overdue.'
	}
];

export const ARMS = [
	{
		id: 'today',
		label: 'Today',
		map: false,
		tools: 'today',
		scout: false,
		blurb: 'What ships now: door-specific context, about 30 separate lookup tools.'
	},
	{
		id: 'map',
		label: 'Map',
		map: true,
		tools: 'today',
		scout: false,
		blurb: 'Today, plus a "You are here" block: the tree, where this item sits, how to move.'
	},
	{
		id: 'frame',
		label: 'Map + neighborhood',
		map: true,
		neighbors: true,
		tools: 'today',
		scout: false,
		blurb: 'The map, plus a fixed one-line neighborhood of whatever the door points at (its links and its siblings). No picker.'
	},
	{
		id: 'paths',
		label: 'Map + open-anything tools',
		map: true,
		tools: 'paths',
		scout: false,
		blurb: 'The map, and 4 tools that work on any id and always say where a thing sits.'
	},
	{
		id: 'scout',
		label: 'Scout',
		map: false,
		tools: 'today',
		scout: true,
		blurb: "Today, plus a picker (Jev's job) that reads the tree first and hands over the records it thinks matter."
	},
	{
		id: 'map_scout',
		label: 'Map + scout',
		map: true,
		tools: 'today',
		scout: true,
		blurb: 'Both.'
	},
	{
		id: 'frame_lite',
		label: 'Short frame',
		map: true,
		lite: true,
		neighbors: true,
		tools: 'today',
		scout: false,
		blurb: 'Only where this sits, what is next to it, and what is assigned to you. No tree, no how-to-move text.'
	},
	{
		id: 'lite_scout',
		label: 'Short frame + sure picks',
		map: true,
		lite: true,
		neighbors: true,
		tools: 'today',
		scout: 'strict',
		blurb: 'Short frame, and the picker loads in full only what it is sure about.'
	},
	{
		id: 'paths_lite',
		label: 'Short frame + open-anything tools',
		map: true,
		lite: true,
		neighbors: true,
		tools: 'paths',
		scout: false,
		blurb: 'Short frame and the 4 reach tools.'
	},
	{
		id: 'paths_lite_scout',
		label: 'Short frame + tools + sure picks',
		map: true,
		lite: true,
		neighbors: true,
		tools: 'paths',
		scout: 'strict',
		blurb: 'All three, tuned.'
	},
	{
		id: 'paths_scout',
		label: 'Map + open-anything + scout',
		map: true,
		tools: 'paths',
		scout: true,
		blurb: 'All three.'
	}
];
