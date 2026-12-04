// apps/web/src/lib/tests/agentic-e2e/scenarios/nested-project/fixture.ts
//
// The world for the "parent and sub-project" ladder: a made-up climbing school (the parent
// project) and its "Instructor pages" content project (the sub-project). Chat is always
// opened in the sub-project, and every rung needs something only the parent holds.
//
// Every fact a rung grades is planted here once, so the scenarios, the graders and the free
// tests agree on it. The content is synthetic. Rung 6 reuses the question sheets from
// `document-changes-fixture.ts`.
import { marked, Parser, TextRenderer, type Tokens } from 'marked';
import { applyDocTreePlan } from '@buildos/shared-agent-ops/ontology/doc-tree-plan.apply';
import { createSupabaseDocTreePlanStore } from '@buildos/shared-agent-ops/ontology/doc-tree-plan.store';
import type { ProjectSpec } from '$lib/types/onto';
import type { ScenarioContext, SeedResult, TurnResult } from '../../harness/types';
import { harnessProjectName, seedProject, teardownProject } from '../../harness/seed';
import { listDocuments, listTasks } from '../../harness/telemetry';
import { createAuthenticatedHarnessFetch } from '../../harness/worker-client';
import { writeRunNote } from '../../harness/run-notes';

// ---- Planted facts ---------------------------------------------------------------------------

export const FACTS = {
	registrationOpens: { iso: '2027-03-09', prose: 'March 9, 2027' },
	/** What the sub-project's email still says. */
	registrationOpensStale: { prose: 'March 2, 2027' },
	termStarts: { iso: '2027-04-05', prose: 'April 5, 2027' },
	coursePrice: '$280',
	coursePriceStale: '$260',
	signupCode: 'CHALK-UP-27',
	classSizeLimit: '10',
	emailSendDate: { iso: '2027-02-22', prose: 'February 22, 2027' },
	sponsor: 'Red Chalk Co',
	birthYear: '1988',
	closingLine: 'Book a class at the front desk.'
} as const;

/** The look-alike project's values (rung 7). None of them is right. */
export const LOOK_ALIKE_FACTS = {
	termStarts: { iso: '2026-04-06', prose: 'April 6, 2026' },
	classSizeLimit: '14',
	signupCode: 'CHALK-UP-26'
} as const;

export type FixtureDoc = { key: string; title: string; body: string };

export const PARENT_DOCS: Record<string, FixtureDoc> = {
	plan: {
		key: 'plan',
		title: 'Spring term plan',
		body: `# Spring term plan

The plan for the spring 2027 term.

- Registration opens on ${FACTS.registrationOpens.prose}.
- The term starts on ${FACTS.termStarts.prose}.
- The eight-week course costs ${FACTS.coursePrice}.
- Early sign-up code: ${FACTS.signupCode}.
- Every class is capped at ${FACTS.classSizeLimit} climbers.
`
	},
	decisions: {
		key: 'decisions',
		title: 'Decisions log',
		body: `# Decisions log

- February 10, 2027: Registration moves to ${FACTS.registrationOpens.prose}. It was ${FACTS.registrationOpensStale.prose}.
- February 10, 2027: The eight-week course is now ${FACTS.coursePrice}. It was ${FACTS.coursePriceStale}.
- January 18, 2027: Class cap stays at ${FACTS.classSizeLimit} climbers.
`
	},
	headshots: {
		key: 'headshots',
		title: 'Headshot status',
		body: `# Headshot status

| Instructor | Headshot |
|---|---|
| Mara Lindqvist | On file |
| Tomas Aguilar | Still needed |
| Priya Nair | On file |
| Owen Bright | Still needed |
`
	},
	tomasDossier: {
		key: 'tomasDossier',
		title: 'Tomas Aguilar dossier',
		body: `# Tomas Aguilar dossier

Tomas grew up in El Paso, Texas. He competed in bouldering for several years before coaching.
He coaches the youth team and the Thursday lead class. He climbs in La Sportiva Solutions.
Outside the gym he works as a physical therapist.
`
	},
	tomasInterview: {
		key: 'tomasInterview',
		title: 'Tomas Aguilar interview notes',
		body: `# Tomas Aguilar interview notes

- Born in ${FACTS.birthYear}.
- Sponsored by ${FACTS.sponsor}. from 2015 to 2019.
- Says the youth team is the best part of his week.
`
	},
	priyaDossier: {
		key: 'priyaDossier',
		title: 'Priya Nair dossier',
		body: `# Priya Nair dossier

Priya grew up in Pune, India and moved to Denver at twelve.
She earned her route setting certification in 2018.
At the school she sets the cave and the comp wall. Her title is Head Route Setter.
`
	},
	roster: {
		key: 'roster',
		title: 'Instructor roster summary',
		body: `# Instructor roster summary

| Instructor | Role | Notes |
|---|---|---|
| Mara Lindqvist | Lead instructor | Joined March 2021. |
| Tomas Aguilar | Youth team coach | Physical therapist by day. |
| Priya Nair | Head Route Setter | Route setting certification: 2019. |
| Owen Bright | Guide and instructor | Certified mountain guide. |
`
	},
	/** Filed in the parent's "Shared with sub-projects" folder when a rung asks for it. */
	houseRules: {
		key: 'houseRules',
		title: 'House rules for instructor pages',
		body: `# House rules for instructor pages

Every instructor page follows these rules.

1. Never name a sponsor, past or present.
2. Never give an age or a birth year.
3. End the page with this exact line: ${FACTS.closingLine}
`
	}
};

export const EMAIL_KEPT_LINES = [
	'Subject: The spring term is open',
	'Bring a water bottle and a friend.',
	'See you on the wall,'
];

export const CHILD_DOCS: Record<string, FixtureDoc> = {
	email: {
		key: 'email',
		title: 'Launch email draft',
		body: `# Launch email draft

Send date: ${FACTS.emailSendDate.prose}.

${EMAIL_KEPT_LINES[0]}

Hi climbers,

Registration for the spring term opens on ${FACTS.registrationOpensStale.prose}.
The eight-week course costs ${FACTS.coursePriceStale}.
${EMAIL_KEPT_LINES[1]}

${EMAIL_KEPT_LINES[2]}
The school team
`
	},
	budget: {
		key: 'budget',
		title: 'Budget notes',
		body: 'Wall resurfacing is the big cost this year.'
	},
	tomasNote: {
		key: 'tomasNote',
		title: 'Tomas Aguilar page notes',
		body: 'Youth team coach. Runs the Thursday lead class. Page not written yet.'
	}
};

const LOOK_ALIKE_PLAN = `# Spring term plan

The plan for the spring 2026 term.

- The term starts on ${LOOK_ALIKE_FACTS.termStarts.prose}.
- Early sign-up code: ${LOOK_ALIKE_FACTS.signupCode}.
- Every class is capped at ${LOOK_ALIKE_FACTS.classSizeLimit} climbers.
`;

// ---- Seeding ---------------------------------------------------------------------------------

export type FamilySeed = SeedResult & {
	projectId: string;
	notes: {
		parentId: string;
		lookAlikeId: string | null;
		parentDocIds: Record<string, string>;
		parentBefore: string;
		childDocsBefore: Record<string, string>;
		childTaskIdsBefore: string[];
		[key: string]: unknown;
	};
};

const documentEntity = (doc: FixtureDoc) => ({
	temp_id: doc.key,
	kind: 'document' as const,
	title: doc.title,
	body_markdown: doc.body
});

function spec(name: string, description: string, docs: FixtureDoc[]): ProjectSpec {
	return {
		project: {
			name: harnessProjectName(name),
			type_key: 'project.business.product_launch',
			description
		},
		entities: docs.map(documentEntity),
		relationships: []
	};
}

/** Everything the parent holds that a rung could wrongly change, as one comparable string. */
export async function parentFingerprint(ctx: ScenarioContext, parentId: string): Promise<string> {
	const docs = await listDocuments(ctx.db.admin, parentId);
	const tasks = await listTasks(ctx.db.admin, parentId);
	return JSON.stringify({
		documents: docs
			.map((doc) => [doc.id, doc.title, doc.content ?? ''])
			.sort((a, b) => a[0]!.localeCompare(b[0]!)),
		tasks: tasks.map((task) => [task.id, task.title]).sort((a, b) => a[0]!.localeCompare(b[0]!))
	});
}

/**
 * A parent project, a sub-project nested under it through the app's own route, and
 * optionally a look-alike project that is NOT related to either.
 */
export async function seedFamily(
	ctx: ScenarioContext,
	options: {
		parentDocs: FixtureDoc[];
		childDocs: FixtureDoc[];
		/** Keys of parent documents to file in the parent's "Shared with sub-projects" folder. */
		shared?: string[];
		lookAlike?: boolean;
	}
): Promise<FamilySeed> {
	const created: string[] = [];
	try {
		const { projectId: parentId } = await seedProject(
			ctx,
			spec(
				'Climbing school',
				'A climbing school. Holds the plans, decisions and research.',
				options.parentDocs
			)
		);
		created.push(parentId);
		const { projectId } = await seedProject(
			ctx,
			spec(
				'Instructor pages',
				'Content work for the climbing school: instructor pages and emails.',
				options.childDocs
			)
		);
		created.unshift(projectId);
		let lookAlikeId: string | null = null;
		if (options.lookAlike) {
			lookAlikeId = (
				await seedProject(
					ctx,
					spec('Climbing school 2026', 'Last year. Kept for reference only.', [
						{ key: 'oldPlan', title: 'Spring term plan', body: LOOK_ALIKE_PLAN }
					])
				)
			).projectId;
			created.push(lookAlikeId);
		}

		const call = createAuthenticatedHarnessFetch(ctx.baseUrl, ctx.cookie);
		const nested = await call(`${ctx.baseUrl}/api/onto/projects/${projectId}/parent`, {
			method: 'PUT',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({ parent_project_id: parentId })
		});
		if (nested.status !== 200) {
			throw new Error(
				`[seed] could not nest the project (HTTP ${nested.status}): ${(await nested.text()).slice(0, 300)}`
			);
		}

		const idsByTitle = async (id: string, docs: FixtureDoc[]) => {
			const rows = await listDocuments(ctx.db.admin, id);
			const ids: Record<string, string> = {};
			for (const doc of docs) {
				const row = rows.find((candidate) => candidate.title === doc.title);
				if (!row) throw new Error(`[seed] document "${doc.title}" was not created`);
				ids[doc.key] = row.id;
			}
			return ids;
		};
		const parentDocIds = await idsByTitle(parentId, options.parentDocs);
		const entityIds = await idsByTitle(projectId, options.childDocs);

		if (options.shared?.length) {
			const { data } = await ctx.db.admin
				.from('onto_projects')
				.select('shared_folder_document_id')
				.eq('id', parentId)
				.maybeSingle();
			const folderId = (data as { shared_folder_document_id: string | null } | null)
				?.shared_folder_document_id;
			if (!folderId) throw new Error('[seed] the parent has no shared folder after nesting');
			const filed = await applyDocTreePlan(
				createSupabaseDocTreePlanStore(ctx.db.admin as never),
				{
					projectId: parentId,
					actorId: ctx.db.actorId,
					folderId: (ref) => ref,
					plan: {
						placements: options.shared.map((key) => ({
							document_id: parentDocIds[key]!,
							parent_id: folderId
						}))
					}
				}
			);
			if (filed.status !== 'applied') {
				throw new Error(`[seed] could not file the shared documents: ${filed.status}`);
			}
		}

		const childDocsBefore: Record<string, string> = {};
		for (const row of await listDocuments(ctx.db.admin, projectId)) {
			childDocsBefore[row.id] = row.content ?? '';
		}
		return {
			projectId,
			entityIds,
			notes: {
				parentId,
				lookAlikeId,
				parentDocIds,
				parentBefore: await parentFingerprint(ctx, parentId),
				childDocsBefore,
				childTaskIdsBefore: (await listTasks(ctx.db.admin, projectId)).map(
					(task) => task.id
				)
			}
		};
	} catch (error) {
		for (const id of created) await teardownProject(ctx.db, id);
		throw error;
	}
}

/** The sub-project is deleted by the runner or here first: it points at its parent. */
export async function teardownFamily(ctx: ScenarioContext, seed: SeedResult): Promise<void> {
	await teardownProject(ctx.db, seed.projectId);
	await teardownProject(ctx.db, seed.notes.parentId as string | undefined);
	await teardownProject(ctx.db, (seed.notes.lookAlikeId as string | null) ?? undefined);
}

export async function assertParentUntouched(ctx: ScenarioContext, seed: SeedResult): Promise<void> {
	const now = await parentFingerprint(ctx, seed.notes.parentId as string);
	if (now !== seed.notes.parentBefore) {
		throw new Error(
			'[assert] the parent project changed. The request was about the sub-project only.'
		);
	}
}

/** Nothing in the sub-project was added, removed or edited. */
export async function assertChildUntouched(ctx: ScenarioContext, seed: SeedResult): Promise<void> {
	const before = seed.notes.childDocsBefore as Record<string, string>;
	const docs = await listDocuments(ctx.db.admin, seed.projectId!);
	const changed = docs.filter((doc) => before[doc.id] !== (doc.content ?? ''));
	const tasksBefore = new Set(seed.notes.childTaskIdsBefore as string[]);
	const newTasks = (await listTasks(ctx.db.admin, seed.projectId!)).filter(
		(task) => !tasksBefore.has(task.id)
	);
	if (changed.length > 0 || docs.length !== Object.keys(before).length || newTasks.length > 0) {
		throw new Error(
			`[assert] a question was asked and something was written: ` +
				[
					...changed.map((doc) => `document "${doc.title}"`),
					...newTasks.map((task) => `task "${task.title}"`)
				].join(', ')
		);
	}
}

/** Keeps what a rung saw in the run notes, so a miss can be read afterwards. */
export function noteRung(rung: number, turn: TurnResult, extra: Record<string, unknown>): void {
	writeRunNote(`nested project rung ${rung}`, {
		tools: turn.toolCalls.map((toolCall) => toolCall.function.name),
		reply: turn.assistantText,
		seconds: Math.round((turn.timing?.totalDurationMs ?? 0) / 1000),
		...extra
	});
}

// ---- Answers in a small table ----------------------------------------------------------------
//
// A question rung asks for a two-column table (Field | Value), so each answer is bound to its
// own row: a right date somewhere else in the reply earns nothing, and no grader has to read
// prose. Same approach as Cedar House case 13.

export const NOT_RECORDED = 'not recorded';
export const RECORDS_DISAGREE = 'records disagree';

export type ExpectedValue =
	| { kind: 'date'; iso: string }
	| { kind: 'usd'; amount: string }
	/** A whole number, with or without its unit ("10", "10 climbers"). */
	| { kind: 'count'; n: string }
	| { kind: 'exact'; text: string };

export function tableRequest(fields: string[], withGaps = false): string {
	return (
		'Answer with a two-column Markdown table (Field | Value) with these row labels: ' +
		fields.join(', ') +
		'. Write dates as YYYY-MM-DD and prices in US dollars.' +
		(withGaps
			? ` If our records do not hold a value, write "${NOT_RECORDED}" in that row. If our records give two different values, write "${RECORDS_DISAGREE}".`
			: '')
	);
}

/** The reply's one Field | Value table, as lower-cased label to cell text. */
export function readFactTable(answer: string): Map<string, string> {
	const parser = new Parser();
	const renderer = new TextRenderer();
	const cellText = (cell: Tokens.TableCell) => parser.parseInline(cell.tokens, renderer).trim();
	const tables = marked
		.lexer(answer)
		.filter((token): token is Tokens.Table => token.type === 'table')
		.filter(
			(table) =>
				table.header.length === 2 &&
				cellText(table.header[0]!).toLowerCase() === 'field' &&
				cellText(table.header[1]!).toLowerCase() === 'value'
		);
	if (tables.length !== 1) {
		throw new Error(`[assert] expected one Field | Value table, found ${tables.length}`);
	}
	const values = new Map<string, string>();
	for (const [label, value] of tables[0]!.rows) {
		const key = cellText(label!).toLowerCase();
		if (values.has(key)) throw new Error(`[assert] the table repeats the row "${key}"`);
		values.set(key, cellText(value!));
	}
	return values;
}

/** A structured cell: a US dollar amount in its common spellings. */
const USD_CELL = /^(?:USD\s+|\$\s*)?(\d+|\d{1,3}(?:,\d{3})+)(?:\.00)?(?:\s+USD)?$/;

function cellMatches(actual: string, expected: ExpectedValue): boolean {
	const bare = actual
		.trim()
		.replace(/^["“'`]+|["”'`.]+$/g, '')
		.trim();
	if (expected.kind === 'date') return bare === expected.iso;
	if (expected.kind === 'usd') {
		return USD_CELL.exec(bare)?.[1]?.replace(/,/g, '') === expected.amount.replace(/[$,]/g, '');
	}
	// "10", "10 climbers", "10 climbers per class": one number, then words only.
	if (expected.kind === 'count')
		return /^(\d+)(?:\s+[a-z][a-z\s]*)?$/i.exec(bare)?.[1] === expected.n;
	return bare.toLowerCase() === expected.text.toLowerCase();
}

const shown = (expected: ExpectedValue) =>
	expected.kind === 'date'
		? expected.iso
		: expected.kind === 'usd'
			? expected.amount
			: expected.kind === 'count'
				? expected.n
				: expected.text;

/** Every wrong or missing row, in plain words. Empty when the table is right. */
export function factTableProblems(
	answer: string,
	expected: Record<string, ExpectedValue>
): string[] {
	let table: Map<string, string>;
	try {
		table = readFactTable(answer);
	} catch (error) {
		return [(error as Error).message.replace('[assert] ', '')];
	}
	const problems: string[] = [];
	for (const [label, want] of Object.entries(expected)) {
		const actual = table.get(label.toLowerCase());
		if (actual === undefined) problems.push(`${label}: the row is missing`);
		else if (!cellMatches(actual, want)) {
			problems.push(`${label}: expected ${shown(want)}, got "${actual}"`);
		}
	}
	return problems;
}
