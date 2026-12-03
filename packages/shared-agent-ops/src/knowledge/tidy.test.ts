// packages/shared-agent-ops/src/knowledge/tidy.test.ts
//
// Tidy up around one entry (tasker 174). The model's judgement was measured on real families
// (see the header of tidy.ts); these pin what sits around the model:
//   - the free net gathers by filing, rare name words, shared records and shared people, and
//     common words ("Services") tie nothing together;
//   - a model answer can only point at numbers on the list it was shown;
//   - a "same" or "part" that never leads back to the entry is dropped;
//   - the proposal never files something where it already is, and never closes a loop;
//   - what the browser sends back is checked before any of it reaches the database.
import { describe, expect, it, vi } from 'vitest';
import {
	TidyInputError,
	buildTidyGraph,
	buildTidyProposal,
	castTidyNet,
	parseTidyApplyInput,
	pickTidyName,
	proposeTidy,
	rankTidyCandidates,
	readTidyGather,
	readTidyNames,
	readTidySort,
	tidyGatherPrompt,
	tidyNameIsUnclear,
	tidySortPrompt,
	type TidyGraphRows,
	type TidyStep
} from './tidy';

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const USMC = id(1);
const MARINE_CORPS = id(2);
const RECON = id(3);
const BRC = id(4);
const SOI = id(5);
const VERCEL = id(6);
const SEVENTH = id(7);
const STA = id(8);
const BATTALION = id(9);
const ACME_SERVICES = id(10);
const OTHER_SERVICES = id(11);
const PERSON = id(90);

function rows(extra: Partial<TidyGraphRows> = {}): TidyGraphRows {
	return {
		orgs: [
			{ id: USMC, name: 'USMC' },
			{ id: MARINE_CORPS, name: 'Marine Corps' },
			{ id: RECON, name: 'Recon' },
			{ id: BRC, name: 'BRC' },
			{ id: SOI, name: 'SOI' },
			{ id: VERCEL, name: 'Vercel' },
			{ id: SEVENTH, name: '7th Marines' },
			{ id: STA, name: '7th Marines STA Platoon' },
			{ id: BATTALION, name: 'Battalion' },
			{ id: ACME_SERVICES, name: 'Acme Services' },
			{ id: OTHER_SERVICES, name: 'Other Services' },
			...(extra.orgs ?? [])
		],
		facts: [
			{ entity_id: USMC, object_entity_id: null, predicate: 'alias', value_text: 'Marines' },
			{ entity_id: RECON, object_entity_id: USMC, predicate: 'part_of', value_text: null },
			{ entity_id: BRC, object_entity_id: RECON, predicate: 'part_of', value_text: null },
			{ entity_id: PERSON, object_entity_id: USMC, predicate: 'works_at', value_text: null },
			...(extra.facts ?? [])
		],
		links: [
			{
				entity_id: MARINE_CORPS,
				record_kind: 'document',
				record_id: id(50),
				quote: 'seven years in the Marine Corps, five in the sniper platoon'
			},
			{
				entity_id: SOI,
				record_kind: 'document',
				record_id: id(50),
				quote: 'SOI instructor orders, initially denied'
			},
			{ entity_id: VERCEL, record_kind: 'document', record_id: id(50), quote: 'Vercel' },
			{
				entity_id: BATTALION,
				record_kind: 'document',
				record_id: id(50),
				quote: 'his written bios say Battalion, his video says Company'
			},
			{
				entity_id: USMC,
				record_kind: 'document',
				record_id: id(51),
				quote: 'since we left the Marines in 2015'
			},
			...(extra.links ?? [])
		]
	};
}

const names = (graph: ReturnType<typeof buildTidyGraph>, found: Map<string, string[]>) =>
	[...found.keys()].map((key) => graph.byId.get(key)!.name).sort();

describe('the free net', () => {
	it('gathers what is filed under the entry, rare shared name words, and nothing by a common word', () => {
		const graph = buildTidyGraph(rows());
		const found = new Map<string, string[]>();
		castTidyNet(graph, USMC, USMC, found);
		// "Marines" is the entry's other name: the two regiments carry it. Recon and BRC are filed
		// under it. Nothing shares a record with "USMC" itself.
		expect(names(graph, found)).toEqual([
			'7th Marines',
			'7th Marines STA Platoon',
			'BRC',
			'Recon'
		]);
		expect(found.get(BRC)).toContain('already filed under it');

		const services = new Map<string, string[]>();
		castTidyNet(graph, ACME_SERVICES, ACME_SERVICES, services);
		expect(names(graph, services)).toEqual([]);
	});

	it('a second cast around a look-alike reaches what shares its records', () => {
		const graph = buildTidyGraph(rows());
		const found = new Map<string, string[]>();
		castTidyNet(graph, USMC, MARINE_CORPS, found, 'via Marine Corps: ');
		expect(names(graph, found)).toEqual(['Battalion', 'Marine Corps', 'SOI', 'Vercel']);
		expect(found.get(SOI)![0]).toBe('via Marine Corps: same record x1');
		expect(found.has(USMC)).toBe(false);
	});

	it('ranks filing and name evidence above a single shared record, and caps the list', () => {
		const graph = buildTidyGraph(rows());
		const found = new Map<string, string[]>();
		castTidyNet(graph, USMC, USMC, found);
		castTidyNet(graph, USMC, MARINE_CORPS, found, 'via Marine Corps: ');
		const ranked = rankTidyCandidates(graph, found, 5);
		expect(ranked).toHaveLength(5);
		expect(ranked.map((c) => c.n)).toEqual([1, 2, 3, 4, 5]);
		expect(
			ranked
				.slice(0, 2)
				.map((c) => c.name)
				.sort()
		).toEqual(['BRC', 'Recon']);
		expect(ranked.find((c) => c.name === 'Vercel')).toBeUndefined();
	});
});

describe('the prompts', () => {
	it('number every organization for the gather read and every candidate for the sort', () => {
		const graph = buildTidyGraph(rows());
		const gather = tidyGatherPrompt(graph, USMC);
		expect(gather.user).toContain('ENTRY: USMC');
		expect(gather.user).toContain('Also known as: Marines');
		expect(gather.user).toContain(
			`${graph.orgs.findIndex((o) => o.id === MARINE_CORPS) + 1}. Marine Corps`
		);

		const found = new Map<string, string[]>();
		castTidyNet(graph, USMC, USMC, found);
		const candidates = rankTidyCandidates(graph, found);
		const sort = tidySortPrompt(graph, USMC, candidates);
		const brc = candidates.find((c) => c.name === 'BRC')!;
		const recon = candidates.find((c) => c.name === 'Recon')!;
		expect(sort.user).toContain(
			`${recon.n}. Recon | people 0, records 0 | already filed under 0`
		);
		expect(sort.user).toContain(
			`${brc.n}. BRC | people 0, records 0 | already filed under ${recon.n}`
		);
	});
});

describe('reading the model', () => {
	const graph = buildTidyGraph(rows());
	const n = (orgId: string) => graph.orgs.findIndex((o) => o.id === orgId) + 1;

	it('the gather answer keeps only numbers on the list, once, and never the entry itself', () => {
		const gathered = readTidyGather(
			{
				related: [
					{ n: n(MARINE_CORPS), relation: 'same' },
					{ n: n(MARINE_CORPS), relation: 'part' },
					{ n: n(USMC), relation: 'same' },
					{ n: 9999, relation: 'same' },
					{ n: 'two', relation: 'same' },
					{ n: n(SOI), relation: 'part' }
				]
			},
			graph,
			USMC
		);
		expect(gathered.same).toEqual([MARINE_CORPS]);
		expect(gathered.related.map((r) => r.id)).toEqual([MARINE_CORPS, SOI]);
		expect(readTidyGather('nonsense', graph, USMC)).toEqual({ same: [], related: [] });
	});

	const candidates = rankTidyCandidates(
		graph,
		new Map([
			[MARINE_CORPS, ['a']],
			[SOI, ['a']],
			[VERCEL, ['a']],
			[SEVENTH, ['a']],
			[STA, ['a']],
			[BATTALION, ['a']]
		])
	);
	const c = (orgId: string) => candidates.find((x) => x.id === orgId)!.n;

	it('the sort answer is validated item by item', () => {
		const items = readTidySort(
			{
				items: [
					{ n: c(MARINE_CORPS), verdict: 'same', target: 0, why: 'full name' },
					{ n: c(SOI), verdict: 'part' }, // no target: cannot be applied
					{ n: c(VERCEL), verdict: 'explode', target: 0 }, // unknown verdict: skipped
					{ n: c(SEVENTH), verdict: 'part', target: 0 },
					{ n: c(STA), verdict: 'part', target: c(SEVENTH) },
					{ n: 99, verdict: 'same', target: 0 }
					// Battalion is not answered at all
				]
			},
			candidates
		);
		const of = (orgId: string) => items[c(orgId) - 1]!;
		expect(of(MARINE_CORPS)).toMatchObject({ verdict: 'same', target: 0, why: 'full name' });
		expect(of(SOI).verdict).toBe('unsure');
		expect(of(VERCEL).verdict).toBe('unsure');
		expect(of(STA)).toMatchObject({ verdict: 'part', target: c(SEVENTH) });
		expect(of(BATTALION).verdict).toBe('unsure');
		expect(items).toHaveLength(candidates.length);
	});

	it('a "not_org" the model itself calls a product, place, website or company is left alone', () => {
		const graph = buildTidyGraph(rows());
		const candidates = rankTidyCandidates(
			graph,
			new Map(graph.orgs.slice(0, 6).map((o) => [o.id, ['x']]))
		);
		const items = readTidySort(
			{
				items: [
					{
						n: 1,
						verdict: 'not_org',
						what: 'product',
						why: 'product name, not organization'
					},
					{ n: 2, verdict: 'not_org', what: 'place', why: 'place name' },
					{ n: 3, verdict: 'not_org', what: 'word', why: 'common word' },
					{ n: 4, verdict: 'not_org', what: 'fragment', why: 'part of a longer name' },
					{ n: 5, verdict: 'not_org', why: 'older answer without what' },
					{ n: 6, verdict: 'not_org', what: 'other' }
				]
			},
			candidates
		);
		expect(items.map((item) => item.verdict)).toEqual([
			'unrelated',
			'unrelated',
			'not_org',
			'not_org',
			'not_org',
			'unrelated'
		]);
		expect(items[0]!.why).toBeNull();
	});

	it('a match between two candidates that never leads back to the entry is left alone', () => {
		const items = readTidySort(
			{
				items: [
					{ n: c(VERCEL), verdict: 'same', target: c(BATTALION), why: 'x' },
					{ n: c(BATTALION), verdict: 'unrelated' },
					{ n: c(SEVENTH), verdict: 'part', target: c(STA) },
					{ n: c(STA), verdict: 'part', target: c(SEVENTH) }
				]
			},
			candidates
		);
		expect(items[c(VERCEL) - 1]).toMatchObject({
			verdict: 'unrelated',
			target: null,
			why: null
		});
		// Two entries that only point at each other never reach the entry either.
		expect(items[c(SEVENTH) - 1]!.verdict).toBe('unrelated');
		expect(items[c(STA) - 1]!.verdict).toBe('unrelated');
	});

	it('names: only abbreviations and ALL CAPITALS are asked about, and a non-change is dropped', () => {
		expect(tidyNameIsUnclear('SOI')).toBe(true);
		expect(tidyNameIsUnclear('USMC FIRE SUPPORT BATTALION')).toBe(true);
		expect(tidyNameIsUnclear('Recon')).toBe(false);
		expect(tidyNameIsUnclear('7th Marines')).toBe(false);
		const soi = candidates.find((x) => x.id === SOI)!;
		const seventh = candidates.find((x) => x.id === SEVENTH)!;
		const read = readTidyNames(
			{
				names: [
					{ n: soi.n, new_name: 'School of Infantry (SOI)' },
					{ n: seventh.n, new_name: '7th Marines' },
					{ n: 99, new_name: 'Nobody' }
				]
			},
			[soi, seventh]
		);
		expect([...read.entries()]).toEqual([[SOI, 'School of Infantry (SOI)']]);
	});
});

describe('the proposal', () => {
	const graph = buildTidyGraph(rows());
	const candidates = rankTidyCandidates(
		graph,
		new Map(
			[MARINE_CORPS, RECON, BRC, SOI, VERCEL, SEVENTH, STA, BATTALION].map((orgId) => [
				orgId,
				['a']
			])
		)
	);
	const c = (orgId: string) => candidates.find((x) => x.id === orgId)!.n;

	it('merges, files one level deeper, skips what is already filed, hides and leaves alone', () => {
		const items = readTidySort(
			{
				items: [
					{ n: c(MARINE_CORPS), verdict: 'same', target: 0, why: 'full name' },
					{ n: c(RECON), verdict: 'part', target: 0 },
					{ n: c(BRC), verdict: 'part', target: 0 }, // already under Recon, which is under it
					// The model points at the look-alike, which is about to be the entry itself.
					{ n: c(SOI), verdict: 'part', target: c(MARINE_CORPS), why: 'school' },
					{ n: c(SEVENTH), verdict: 'part', target: 0 },
					{ n: c(STA), verdict: 'part', target: c(SEVENTH) },
					{ n: c(BATTALION), verdict: 'not_org', why: 'generic word' },
					{ n: c(VERCEL), verdict: 'unrelated' }
				]
			},
			candidates
		);
		const proposal = buildTidyProposal({
			graph,
			seedId: USMC,
			candidates,
			items,
			names: new Map([[SOI, 'School of Infantry (SOI)']])
		});
		expect(proposal.merges).toHaveLength(1);
		expect(proposal.merges[0]!.keep.id).toBe(USMC);
		expect(proposal.merges[0]!.entries.map((e) => e.id)).toEqual([MARINE_CORPS]);
		// "Marine Corps" is the name the records use; "USMC" is a bare abbreviation.
		expect(proposal.merges[0]!.suggested_name).toBe('Marine Corps');
		expect(proposal.file.map((row) => [row.name, row.parent_name]).sort()).toEqual([
			['7th Marines STA Platoon', '7th Marines'],
			['7th Marines', 'USMC'],
			['SOI', 'USMC']
		]);
		expect(proposal.already_filed).toBe(2);
		expect(proposal.rename).toEqual([
			{ id: SOI, name: 'SOI', new_name: 'School of Infantry (SOI)' }
		]);
		expect(proposal.hide.map((row) => row.name)).toEqual(['Battalion']);
		expect(proposal.left_alone).toBe(1);
		expect(proposal.left_alone_sample).toEqual(['Vercel']);
		expect(proposal.entity).toMatchObject({ id: USMC, name: 'USMC', people: 1, records: 1 });
	});

	it('never proposes a filing that would close a loop', () => {
		// Asked from Recon: the model says the thing Recon sits under is a part of Recon.
		const fromRecon = rankTidyCandidates(graph, new Map([[USMC, ['a']]]));
		const proposal = buildTidyProposal({
			graph,
			seedId: RECON,
			candidates: fromRecon,
			items: readTidySort({ items: [{ n: 1, verdict: 'part', target: 0 }] }, fromRecon)
		});
		expect(proposal.file).toEqual([]);
		expect(proposal.unsure.map((row) => row.id)).toEqual([USMC]);
	});

	it('picks the name the records use most, and a web address or abbreviation last', () => {
		expect(
			pickTidyName([
				{ name: 'laindustrialservices.com', records: 9 },
				{ name: 'LA Industrial', records: 7 },
				{ name: 'LA Industrial Services', records: 2 }
			])
		).toBe('LA Industrial');
		expect(
			pickTidyName([
				{ name: 'Cadre', records: 3 },
				{ name: 'The Cadre Group', records: 3 }
			])
		).toBe('The Cadre Group');
		expect(pickTidyName([{ name: 'USMC', records: 5 }])).toBe('USMC');
	});
});

describe('the whole run', () => {
	it('casts again around what the name read called the same, then sorts, then asks for names', async () => {
		const graph = buildTidyGraph(rows());
		const n = (orgId: string) => graph.orgs.findIndex((o) => o.id === orgId) + 1;
		const steps: TidyStep[] = [];
		const ask = vi.fn(async (step: TidyStep, prompt: { user: string }) => {
			steps.push(step);
			if (step === 'gather') return { related: [{ n: n(MARINE_CORPS), relation: 'same' }] };
			if (step === 'sort') {
				const number = (name: string) =>
					Number(
						prompt.user
							.split('\n')
							.find((line) => line.includes(`. ${name} |`))!
							.split('.')[0]
					);
				return {
					items: [
						{ n: number('Marine Corps'), verdict: 'same', target: 0 },
						{ n: number('SOI'), verdict: 'part', target: 0 },
						{ n: number('Vercel'), verdict: 'unrelated' }
					]
				};
			}
			return {
				names: [
					{
						n: Number(prompt.user.match(/(\d+)\. SOI/)![1]),
						new_name: 'School of Infantry (SOI)'
					}
				]
			};
		});
		const proposal = await proposeTidy(graph, USMC, ask);
		expect(steps).toEqual(['gather', 'sort', 'names']);
		// SOI only shares a record with "Marine Corps": the second cast is what found it.
		expect(proposal.file.map((row) => row.name)).toContain('SOI');
		expect(proposal.merges[0]!.entries.map((e) => e.name)).toEqual(['Marine Corps']);
		expect(proposal.rename).toHaveLength(1);
	});

	it('skips the names read when nothing in the family has an unclear name, and survives its failure', async () => {
		const graph = buildTidyGraph(rows());
		const quiet = vi.fn(async (step: TidyStep, prompt: { user: string }) =>
			step === 'gather'
				? { related: [] }
				: {
						items: [
							{
								n: Number(prompt.user.match(/(\d+)\. 7th Marines \|/)![1]),
								verdict: 'part',
								target: 0
							}
						]
					}
		);
		await proposeTidy(graph, USMC, quiet);
		expect(quiet.mock.calls.map((call) => call[0])).toEqual(['gather', 'sort']);

		const failing = vi.fn(async (step: TidyStep, prompt: { user: string }) => {
			if (step === 'gather')
				return {
					related: [
						{
							n: graph.orgs.findIndex((o) => o.id === MARINE_CORPS) + 1,
							relation: 'same'
						}
					]
				};
			if (step === 'names') throw new Error('timeout');
			const soi = Number(prompt.user.match(/(\d+)\. SOI/)![1]);
			return { items: [{ n: soi, verdict: 'part', target: 0 }] };
		});
		const proposal = await proposeTidy(graph, USMC, failing);
		expect(proposal.file.map((row) => row.name)).toEqual(['SOI']);
		expect(proposal.rename).toEqual([]);
	});

	it('tells whoever is watching each step as it happens, and never fails because of them', async () => {
		const graph = buildTidyGraph(rows());
		const n = (orgId: string) => graph.orgs.findIndex((o) => o.id === orgId) + 1;
		const seen: Array<Record<string, unknown>> = [];
		const ask = async (step: TidyStep, prompt: { user: string }) => {
			// Each read starts only after its "start" was reported.
			expect(seen.at(-1)).toMatchObject({ step, state: 'start' });
			if (step === 'gather') return { related: [{ n: n(MARINE_CORPS), relation: 'same' }] };
			if (step === 'names') return { names: [] };
			return {
				items: [
					{
						n: Number(prompt.user.match(/(\d+)\. Marine Corps \|/)![1]),
						verdict: 'same',
						target: 0
					},
					{
						n: Number(prompt.user.match(/(\d+)\. SOI \|/)![1]),
						verdict: 'part',
						target: 0
					}
				]
			};
		};
		await proposeTidy(graph, USMC, ask, (progress) => {
			seen.push(progress);
			throw new Error('a broken listener');
		});
		expect(seen.map((p) => `${p.step}${p.state ? `:${p.state}` : ''}`)).toEqual([
			'scan',
			'gather:start',
			'gather:done',
			'widen',
			'sort:start',
			'sort:done',
			'names:start',
			'names:done'
		]);
		expect(seen[0]).toMatchObject({ organizations: 11, found: 4, by_name: 2, by_filing: 2 });
		expect(seen[2]).toMatchObject({
			picked: [{ name: 'Marine Corps', relation: 'same' }],
			added: 1
		});
		expect(seen[3]).toMatchObject({ around: ['Marine Corps'] });
		expect(seen[5]).toMatchObject({ same: 1, part: 1 });
		expect((seen[4] as { names: string[] }).names).toContain('SOI');
	});

	it('shows the task a bare-word entry came from, and asks for a clearer name only while it is unfiled', async () => {
		const CADRE = id(20);
		const ADVANCED = id(21);
		const FOUNDATION = id(22);
		const TEAM = id(23);
		const TASK = id(60);
		const graph = buildTidyGraph({
			orgs: [
				{ id: CADRE, name: 'The Cadre' },
				{ id: ADVANCED, name: 'Advanced' },
				{ id: FOUNDATION, name: 'Foundation' },
				{ id: TEAM, name: 'Instructors' }
			],
			facts: [
				{ entity_id: TEAM, object_entity_id: CADRE, predicate: 'part_of', value_text: null }
			],
			links: [
				{ entity_id: CADRE, record_kind: 'task', record_id: TASK, quote: 'The Cadre' },
				{ entity_id: ADVANCED, record_kind: 'task', record_id: TASK, quote: 'Advanced' },
				{
					entity_id: FOUNDATION,
					record_kind: 'task',
					record_id: TASK,
					quote: 'Foundation'
				},
				{
					entity_id: FOUNDATION,
					record_kind: 'document',
					record_id: id(61),
					quote: 'Holland Foundation ; Live ; South Africa ; a range in the hills'
				},
				{
					entity_id: TEAM,
					record_kind: 'chat_session',
					record_id: id(62),
					quote: 'Instructors'
				}
			]
		});
		const describe = vi.fn(async (keys: string[]) => {
			// A few records of every entry; the chat a team came from has no title to read.
			expect(keys.sort()).toEqual([`document:${id(61)}`, `task:${TASK}`].sort());
			return new Map([
				[
					`task:${TASK}`,
					{
						kind: 'task',
						title: 'Shoot footage for every course page (Foundation, Advanced, Performance)',
						project: 'The Cadre'
					}
				]
			]);
		});
		const prompts: Partial<Record<TidyStep, string>> = {};
		const ask = vi.fn(async (step: TidyStep, prompt: { user: string }) => {
			prompts[step] = prompt.user;
			if (step === 'gather') return { related: [] };
			if (step === 'names') return { names: [] };
			const n = (name: string) =>
				Number(prompt.user.match(new RegExp(`(\\d+)\\. ${name} \\|`))![1]);
			return {
				items: ['Advanced', 'Foundation', 'Instructors'].map((name) => ({
					n: n(name),
					verdict: 'part',
					target: 0
				}))
			};
		});
		const proposal = await proposeTidy(graph, CADRE, ask, undefined, describe);
		// The entry and Advanced only repeat their names; Foundation's own line says more; the
		// chat a team came from is not a record with a title.
		expect(describe).toHaveBeenCalledTimes(1);
		expect(prompts.sort).toContain(
			'Advanced | people 0, records 1 | context: "Task in The Cadre: Shoot footage for every course page (Foundation, Advanced, Performance)"'
		);
		// Foundation's own saved line says more, so it stays; the task it came from is added.
		expect(prompts.sort).toContain(
			'Foundation | people 0, records 2 | context: "Holland Foundation ; Live ; South Africa ; a range in the hills" | from: "Task in The Cadre: Shoot footage'
		);
		expect(proposal.file.find((row) => row.name === 'Advanced')!.context).toBe(
			'Task in The Cadre: Shoot footage for every course page (Foundation, Advanced, Performance)'
		);
		// One-word parts not filed anywhere yet get a clearer-name question; the filed team does not.
		expect(prompts.names).toContain('Advanced');
		expect(prompts.names).toContain('Foundation');
		expect(prompts.names).not.toContain('Instructors');
	});

	it("never offers for hiding an entry only ever named inside the entry's own project", async () => {
		const CADRE = id(20);
		const ADVANCED = id(21);
		const EMAIL = id(24);
		const graph = buildTidyGraph({
			orgs: [
				{ id: CADRE, name: 'The Cadre' },
				{ id: ADVANCED, name: 'Advanced' },
				{ id: EMAIL, name: 'Email' }
			],
			facts: [],
			links: [
				{ entity_id: CADRE, record_kind: 'task', record_id: id(60), quote: 'The Cadre' },
				{ entity_id: ADVANCED, record_kind: 'task', record_id: id(60), quote: 'Advanced' },
				{ entity_id: EMAIL, record_kind: 'task', record_id: id(60), quote: 'Email' },
				{ entity_id: EMAIL, record_kind: 'document', record_id: id(61), quote: 'Email' }
			]
		});
		const describe = async () =>
			new Map([
				[`task:${id(60)}`, { kind: 'task', title: 'Course pages', project: 'the cadre' }],
				[
					`document:${id(61)}`,
					{ kind: 'document', title: 'Job tracker', project: 'Job hunt' }
				]
			]);
		// The weak model calls both a common word, as it did on the real Cadre run.
		const ask = async (step: TidyStep, prompt: { user: string }) =>
			step === 'gather'
				? { related: [] }
				: {
						items: ['Advanced', 'Email'].map((name) => ({
							n: Number(prompt.user.match(new RegExp(`(\\d+)\\. ${name} \\|`))![1]),
							verdict: 'not_org',
							why: 'common word, not an organization'
						}))
					};
		const proposal = await proposeTidy(graph, CADRE, ask, undefined, describe);
		expect(proposal.unsure.map((row) => row.name)).toEqual(['Advanced']);
		// Email was also named in a document of another project: still offered for hiding.
		expect(proposal.hide.map((row) => row.name)).toEqual(['Email']);
	});

	it('runs without titles when they cannot be read', async () => {
		const graph = buildTidyGraph(
			rows({
				links: [
					{ entity_id: RECON, record_kind: 'task', record_id: id(63), quote: 'Recon' }
				]
			})
		);
		const ask = vi.fn(async (step: TidyStep) =>
			step === 'gather' ? { related: [] } : { items: [] }
		);
		const describe = vi.fn(async () => {
			throw new Error('no access');
		});
		const proposal = await proposeTidy(graph, USMC, ask, undefined, describe);
		expect(describe).toHaveBeenCalled();
		expect(proposal.looked_at).toBeGreaterThan(0);
	});

	it('refuses an entry that is not one of the organizations', async () => {
		await expect(proposeTidy(buildTidyGraph(rows()), id(999), vi.fn())).rejects.toThrow();
	});
});

describe('parseTidyApplyInput', () => {
	const ok = {
		entity_id: USMC,
		merges: [
			{ keep_id: USMC, ids: [MARINE_CORPS, MARINE_CORPS, USMC], name: '  Marine   Corps ' }
		],
		file: [{ id: SOI, parent_id: USMC }],
		rename: [{ id: SOI, name: 'School of Infantry (SOI)' }],
		hide: [BATTALION, BATTALION]
	};

	it('cleans a good request', () => {
		expect(parseTidyApplyInput(ok)).toEqual({
			entity_id: USMC,
			merges: [{ keep_id: USMC, ids: [MARINE_CORPS], name: 'Marine Corps' }],
			file: [{ id: SOI, parent_id: USMC }],
			rename: [{ id: SOI, name: 'School of Infantry (SOI)' }],
			hide: [BATTALION]
		});
	});

	it.each([
		['a bad id', { ...ok, entity_id: 'usmc' }],
		['a filing under itself', { ...ok, file: [{ id: SOI, parent_id: SOI }] }],
		[
			'an entry both kept and merged away',
			{ ...ok, merges: [...ok.merges, { keep_id: MARINE_CORPS, ids: [SOI] }] }
		],
		['an entry merged and hidden', { ...ok, hide: [MARINE_CORPS] }],
		['hiding the entry itself', { ...ok, hide: [USMC] }],
		['an empty name', { ...ok, rename: [{ id: SOI, name: '   ' }] }],
		['a merge with nobody to merge', { ...ok, merges: [{ keep_id: USMC, ids: [USMC] }] }],
		['nothing at all', { entity_id: USMC }],
		[
			'too many filings',
			{
				...ok,
				file: Array.from({ length: 121 }, (_, i) => ({ id: id(1000 + i), parent_id: USMC }))
			}
		]
	])('refuses %s', (_label, body) => {
		expect(() => parseTidyApplyInput(body)).toThrow(TidyInputError);
	});
});
