// packages/agentic-chat-runtime/src/context-finder/workspace.test.ts
import { describe, expect, it, vi } from 'vitest';
import {
	buildWorkspaceCards,
	buildWorkspaceFinderRequest,
	capWorkspaceCards,
	findWorkspaceContext,
	loadWorkspaceFinderProjects,
	renderWorkspaceContextBlock,
	selectWorkspaceProjects,
	workspaceZoomShare,
	type WorkspaceFinderDecider,
	type WorkspaceProjectInputV1,
	type WorkspaceRankingV1
} from './index';

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

function project(
	n: number,
	overrides: Partial<WorkspaceProjectInputV1> = {}
): WorkspaceProjectInputV1 {
	return {
		project: {
			id: id(n),
			name: `Project ${n}`,
			description: `About project ${n}.`,
			state_key: 'active',
			next_step_short: `Next for ${n}`,
			updated_at: `2026-09-${String(10 + n).padStart(2, '0')}T00:00:00Z`
		},
		documents: [
			{
				id: id(n * 100 + 1),
				title: `START HERE ${n}`,
				type_key: 'document.context.project',
				content: `# START HERE\n## What this is\nA thing.\n## Current state\nShipping v${n}.\n## Decisions\nNone.`,
				updated_at: '2026-09-20T00:00:00Z'
			},
			{
				id: id(n * 100 + 2),
				title: `Notes ${n}`,
				type_key: 'document.knowledge',
				content: `## Budget\nCosts $${n}00.\n## People\nLogan runs it.`,
				updated_at: '2026-09-19T00:00:00Z'
			}
		],
		tasks: [
			{
				id: id(n * 100 + 3),
				title: `Open task ${n}`,
				state_key: 'todo',
				updated_at: '2026-09-18T00:00:00Z'
			},
			{
				id: id(n * 100 + 4),
				title: `Done task ${n}`,
				state_key: 'done',
				updated_at: '2026-09-17T00:00:00Z'
			}
		],
		goals: [],
		plans: [],
		milestones: [],
		risks: [],
		...overrides
	};
}

const receipt = {
	modelRequested: 'jev',
	modelUsed: 'jev',
	requestId: 'r',
	inputTokens: 100,
	outputTokens: 1,
	costUsd: 0.0001,
	durationMs: 10,
	requestBytes: 1,
	questionCount: 1,
	attempts: 1
};

/** Hop 1 answers from `projectScores` by card name; hop 2 scores records by title. */
function fakeDecider(input: {
	scope: 'projects' | 'portfolio' | 'none';
	projectScores: Record<string, number>;
	recordScores?: Record<string, number>;
	hop1DelayMs?: number;
	dig?: number;
	hop2DelayMs?: number;
}): WorkspaceFinderDecider & { calls: string[] } {
	const calls: string[] = [];
	return {
		calls,
		async decide(request) {
			const state = request.state as {
				projects?: { ref: string; name: string }[];
				project?: { name: string };
				packets?: { ref: string; title: string; headings?: string[] }[];
			};
			const answers: Record<string, unknown> = {};
			if ('scope' in request.questions) {
				calls.push('projects');
				if (input.hop1DelayMs) await new Promise((r) => setTimeout(r, input.hop1DelayMs));
				calls.push('projects:done');
				answers.scope = {
					type: 'choice',
					choice: input.scope,
					probabilities: { [input.scope]: 0.9 },
					confidence: 0.9
				};
				answers.dig = { type: 'noul', noul: input.dig ?? 0.9 };
				for (const card of state.projects ?? [])
					answers[`p_${card.ref}`] = {
						type: 'noul',
						noul: input.projectScores[card.name] ?? 0.05
					};
				return { ok: true, answers, receipt };
			}
			calls.push(`records:${state.project?.name}`);
			if (input.hop2DelayMs) await new Promise((r) => setTimeout(r, input.hop2DelayMs));
			for (const key of Object.keys(request.questions)) {
				const [, ref, heading] = key.split('_');
				const packet = state.packets?.find((p) => p.ref === ref);
				const title =
					heading === undefined ? packet?.title : packet?.headings?.[Number(heading)];
				answers[key] = { type: 'noul', noul: input.recordScores?.[title ?? ''] ?? 0.05 };
			}
			return { ok: true, answers, receipt };
		}
	};
}

describe('workspace cards', () => {
	it('shows titles, not bodies, and keeps START HERE out of the title list', () => {
		const [card] = buildWorkspaceCards([project(1)]);
		expect(card!.packet).toMatchObject({
			name: 'Project 1',
			state: 'active',
			next_step: 'Next for 1',
			documents: ['Notes 1'],
			open_tasks: ['Open task 1'],
			recently_done: ['Done task 1']
		});
		expect(JSON.stringify(card!.packet)).not.toContain('Logan runs it');
		expect(buildWorkspaceCards([project(1)], 0)[0]!.packet).not.toHaveProperty('documents');
	});

	it('shrinks title lists, then leaves out the least recently active projects', () => {
		const many = Array.from({ length: 12 }, (_, i) =>
			project(i + 1, {
				tasks: Array.from({ length: 40 }, (_, j) => ({
					id: id(5000 + i * 100 + j),
					title: `A fairly long open task title number ${j} for project ${i + 1}`,
					state_key: 'todo'
				}))
			})
		);
		const roomy = capWorkspaceCards(many, 'hi', { maxBytes: 200_000 });
		expect(roomy).toMatchObject({ titleCap: 40, unchecked: 0 });
		const tight = capWorkspaceCards(many, 'hi', { maxBytes: 12_000 });
		expect(tight.titleCap).toBeLessThan(40);
		expect(tight.requestBytes).toBeLessThanOrEqual(12_000);
		const tiny = capWorkspaceCards(many, 'hi', { maxBytes: 3_000 });
		expect(tiny.titleCap).toBe(0);
		expect(tiny.unchecked).toBeGreaterThan(0);
		// The newest projects are the ones kept.
		expect(tiny.cards.map((card) => card.name)).toContain('Project 12');
		expect(tiny.cards.map((card) => card.name)).not.toContain('Project 1');
	});

	it('asks one scope question plus one question per project, with the previous focus as refs', () => {
		const cards = buildWorkspaceCards([project(1), project(2)]);
		const request = buildWorkspaceFinderRequest({
			cards,
			message: 'what about Logan?',
			previousFocus: [id(2), id(999)]
		});
		expect(Object.keys(request.questions)).toEqual(['scope', 'dig', 'save', 'p_P0', 'p_P1']);
		expect(request.questions.scope).toMatchObject({ type: 'choice' });
		expect(request.state.previous_focus).toEqual(['P1']);
	});

	it('labels parent and child cards and adds the organization rule only when labels exist', () => {
		const plain = buildWorkspaceFinderRequest({
			cards: buildWorkspaceCards([project(1), project(2)]),
			message: 'hi'
		});
		expect(plain.state.projects[0]).not.toHaveProperty('part_of');
		expect(plain.state.projects[0]).not.toHaveProperty('includes');
		expect(plain.state.policy.join(' ')).not.toContain('part_of');

		const hub = project(1);
		const child = project(2);
		const cards = buildWorkspaceCards([
			{ ...hub, project: { ...hub.project, includes: ['Project 2', ''] } },
			{ ...child, project: { ...child.project, part_of: 'Project 1' } }
		]);
		expect(cards[0]!.packet).toMatchObject({ includes: ['Project 2'] });
		expect(cards[0]!.packet).not.toHaveProperty('part_of');
		expect(cards[1]!.packet).toMatchObject({ part_of: 'Project 1' });
		const labeled = buildWorkspaceFinderRequest({ cards, message: 'hi' });
		expect(labeled.state.policy.join(' ')).toContain('part_of');
	});

	it("gives the user's Workspace a fixed card and adds its rule only when it is present", () => {
		const plain = buildWorkspaceFinderRequest({
			cards: buildWorkspaceCards([project(1)]),
			message: 'hi'
		});
		expect(plain.state.policy.join(' ')).not.toContain('kind workspace');

		const loose = project(2);
		const cards = buildWorkspaceCards([
			project(1),
			{
				...loose,
				project: {
					...loose.project,
					name: 'Workspace',
					description: 'Boilerplate row text',
					kind: 'workspace'
				}
			}
		]);
		expect(cards[1]!.packet).toMatchObject({
			name: 'Workspace',
			kind: 'workspace',
			description: 'Loose notes and tasks, not a project'
		});
		expect(cards[1]!.packet).not.toHaveProperty('next_step');
		expect(cards[1]!.packet).toHaveProperty('open_tasks');
		expect(cards[0]!.packet).not.toHaveProperty('kind');
		const request = buildWorkspaceFinderRequest({ cards, message: 'hi' });
		expect(request.state.policy.join(' ')).toContain('kind workspace');
		// "What's in my Workspace?" is about that card, not all projects.
		expect(request.state.policy.join(' ')).toContain('concerns that card (scope projects)');
	});

	// Tasker 146 F9: "workspace" means the user's loose items, so the portfolio choice
	// never calls all projects "the workspace" (it pulled Workspace questions there).
	it('words the portfolio scope as all projects, never as the workspace', () => {
		const request = buildWorkspaceFinderRequest({
			cards: buildWorkspaceCards([project(1)]),
			message: 'hi'
		});
		const scope = request.questions.scope as { criteria: Record<string, string> };
		expect(scope.criteria.portfolio).toContain('all of the user');
		expect(Object.values(scope.criteria).join(' ').toLowerCase()).not.toContain('workspace');
	});
});

describe('selectWorkspaceProjects', () => {
	const ranking = (
		choice: 'projects' | 'portfolio' | 'none',
		scores: number[]
	): WorkspaceRankingV1 =>
		({
			status: 'ranked',
			scope: { choice, probabilities: {}, confidence: 0.9 },
			dig: null,
			projects: scores.map((p, i) => ({ id: id(i + 1), name: `P${i}`, ref: `P${i}`, p })),
			titleCap: 40,
			checked: scores.length,
			unchecked: 0,
			requestBytes: 1,
			durationMs: 1,
			costUsd: null,
			stage: {} as WorkspaceRankingV1['stage']
		}) as WorkspaceRankingV1;

	it('zooms rank-relatively, at most three, and names the next ones', () => {
		const selection = selectWorkspaceProjects(
			ranking('projects', [0.9, 0.7, 0.6, 0.56, 0.4, 0.2])
		);
		expect(selection.zoom.map((p) => p.p)).toEqual([0.9, 0.7, 0.6]);
		expect(selection.nearby.map((p) => p.p)).toEqual([0.56, 0.4]);
	});

	it('zooms a lone low-scoring match above the floor', () => {
		expect(selectWorkspaceProjects(ranking('projects', [0.45, 0.1])).zoom).toHaveLength(1);
		expect(selectWorkspaceProjects(ranking('projects', [0.35, 0.1])).zoom).toHaveLength(0);
	});

	it('digs only when Jev says the request looks for something specific', () => {
		const specific = { ...ranking('projects', [0.9]), dig: 0.8 };
		const status = { ...ranking('projects', [0.9]), dig: 0.2 };
		expect(selectWorkspaceProjects(specific)).toMatchObject({ dig: true, zoom: [{ p: 0.9 }] });
		expect(selectWorkspaceProjects(status)).toMatchObject({ dig: false, zoom: [{ p: 0.9 }] });
		// A cached ranking from before the question existed keeps digging.
		expect(selectWorkspaceProjects(ranking('projects', [0.9])).dig).toBe(true);
	});

	it('pulses on portfolio requests and loads nothing when no saved work is needed', () => {
		expect(selectWorkspaceProjects(ranking('portfolio', [0.9, 0.8, 0.1]))).toMatchObject({
			zoom: [],
			pulse: [{ p: 0.9 }, { p: 0.8 }]
		});
		expect(selectWorkspaceProjects(ranking('none', [0.9]))).toMatchObject({
			scope: 'none',
			zoom: [],
			pulse: []
		});
	});

	it('splits the evidence budget by rank', () => {
		expect(workspaceZoomShare(0, 1)).toEqual({ budgetChars: 14_000, maxSummaries: 20 });
		expect(workspaceZoomShare(1, 2)).toEqual({ budgetChars: 6_000, maxSummaries: 8 });
		expect(workspaceZoomShare(2, 3)).toEqual({ budgetChars: 3_500, maxSummaries: 4 });
	});
});

describe('findWorkspaceContext', () => {
	const projects = [project(1), project(2), project(3)];
	const byId = new Map(projects.map((p) => [p.project.id, p]));

	it('loads only the zoomed projects and ranks START HERE like any record', async () => {
		const decider = fakeDecider({
			scope: 'projects',
			projectScores: { 'Project 2': 0.9 },
			recordScores: { 'Notes 2': 0.8, People: 0.9, 'START HERE 2': 0.7 }
		});
		const loadProject = vi.fn(async (projectId: string) => byId.get(projectId)!);
		const context = await findWorkspaceContext({
			projects,
			loadProject,
			decider,
			message: 'who runs the Logan thing?'
		});
		expect(loadProject.mock.calls.map(([projectId]) => projectId)).toEqual([id(2)]);
		expect(context.status).toBe('selected');
		const full = context.zoom[0]!.evidence!.full;
		expect(full.map((item) => item.title)).toEqual(['Notes 2', 'START HERE 2']);
		// Documents arrive as cards: Jev's flagged section by anchor, no section text.
		expect(full[0]!.excerpts).toEqual([]);
		expect(full[0]!.card!.flagged![0]!.heading).toBe('People');
		const block = renderWorkspaceContextBlock(context)!;
		expect(block).toContain(`# Project: Project 2 (project_id ${id(2)})`);
		// A document this short is its own card: shown whole.
		expect(full[0]!.card!.text).toContain('Logan runs it.');
		expect(block).toContain('Logan runs it.');
		expect(context.costUsd).toBeGreaterThan(0);
	});

	it('starts the previous focus speculatively and reuses it when hop 1 agrees', async () => {
		const decider = fakeDecider({
			scope: 'projects',
			projectScores: { 'Project 1': 0.9 },
			recordScores: { 'Notes 1': 0.8 },
			hop1DelayMs: 5
		});
		const loadProject = vi.fn(async (projectId: string) => byId.get(projectId)!);
		const context = await findWorkspaceContext({
			projects,
			loadProject,
			decider,
			message: 'and the budget?',
			previousFocus: [id(1)],
			speculate: true
		});
		expect(loadProject).toHaveBeenCalledTimes(1);
		// Hop 2 for the guessed project ran while hop 1 was still in flight.
		expect(decider.calls.indexOf('records:Project 1')).toBeLessThan(
			decider.calls.indexOf('projects:done')
		);
		expect(context.zoom[0]!.evidence!.full[0]!.title).toBe('Notes 1');
	});

	// A calendar chat opened from an event: the task the event belongs to stays among the
	// records ranked, however large its project is. It is a candidate, never a forced pick.
	it('keeps a named record among the ones ranked in a project too large to rank whole', async () => {
		const OWNER = id(9001);
		const big = project(1, {
			tasks: [
				...Array.from({ length: 700 }, (_, i) => ({
					id: id(5000 + i),
					title: `Task ${i}`,
					state_key: 'todo',
					description: `Filler ${i} `.repeat(30),
					updated_at: '2026-09-18T00:00:00Z'
				})),
				// Finished and oldest: the first record the byte bound drops.
				{
					id: OWNER,
					title: 'Prep the walkthrough call',
					state_key: 'done',
					description: 'Agenda and open questions.',
					updated_at: '2020-01-01T00:00:00Z'
				}
			]
		});
		const run = async (keepIds?: ReadonlySet<string>) => {
			const sent: { state: Record<string, any>; questions: Record<string, unknown> }[] = [];
			const inner = fakeDecider({
				scope: 'projects',
				projectScores: { 'Project 1': 0.9 },
				recordScores: { 'Prep the walkthrough call': 0.9 }
			});
			const context = await findWorkspaceContext({
				projects: [project(1), project(2)],
				loadProject: async () => big,
				decider: {
					decide: (request, options) => {
						sent.push(request as never);
						return inner.decide(request, options);
					}
				},
				message: 'prep me for this call',
				...(keepIds ? { keepIds } : {})
			});
			const records = sent.find((request) => !('scope' in request.questions))!;
			return { context, sent, records };
		};
		const titles = (request: { state: Record<string, any> }) =>
			(request.state.packets as { title: string }[]).map((packet) => packet.title);

		const without = await run();
		expect(without.context.zoom[0]!.evidence!.ranker!.unchecked).toBeGreaterThan(0);
		expect(titles(without.records)).not.toContain('Prep the walkthrough call');

		const kept = await run(new Set([OWNER]));
		expect(kept.context.zoom[0]!.evidence!.ranker!.unchecked).toBeGreaterThan(0);
		expect(titles(kept.records)).toContain('Prep the walkthrough call');
		// Picked because it was scored, like any record: not a pin.
		const picked = kept.context.zoom[0]!.evidence!.full.find((item) => item.id === OWNER)!;
		expect(picked).toMatchObject({ kind: 'task', p: 0.9 });
		expect(picked.pinned).toBeUndefined();
		expect(kept.context.zoom[0]!.plan!.source).toBe('jev');
		// Hop 1 is asked exactly what it was asked before.
		expect(JSON.stringify(kept.sent[0])).toBe(JSON.stringify(without.sent[0]));

		// An id that is not in the project, or an empty set, changes nothing.
		for (const none of [new Set<string>(), new Set([id(424242)])]) {
			const same = await run(none);
			expect(JSON.stringify(same.sent)).toBe(JSON.stringify(without.sent));
		}
	});

	it('says nothing matched instead of loading weak guesses', async () => {
		const context = await findWorkspaceContext({
			projects,
			loadProject: vi.fn(),
			decider: fakeDecider({ scope: 'projects', projectScores: {} }),
			message: 'quantum entanglement?'
		});
		expect(context.status).toBe('empty');
		expect(renderWorkspaceContextBlock(context)).toContain('None clearly matches');
	});

	it('pulses current state for portfolio requests and skips requests needing no saved work', async () => {
		const pulse = await findWorkspaceContext({
			projects,
			loadProject: vi.fn(),
			decider: fakeDecider({
				scope: 'portfolio',
				projectScores: { 'Project 3': 0.8, 'Project 1': 0.6 }
			}),
			message: "what's going on with my projects?"
		});
		expect(pulse.pulse.map((item) => item.name)).toEqual(['Project 3', 'Project 1']);
		expect(pulse.pulse[0]!.text).toContain('Shipping v3.');
		expect(renderWorkspaceContextBlock(pulse)).toContain('PORTFOLIO PULSE');
		expect(renderWorkspaceContextBlock(pulse)).toContain('The request spans all projects');

		const loadProject = vi.fn();
		const skipped = await findWorkspaceContext({
			projects,
			loadProject,
			decider: fakeDecider({ scope: 'none', projectScores: { 'Project 1': 0.9 } }),
			message: 'what calendars can you see?'
		});
		expect(skipped.status).toBe('skipped');
		expect(loadProject).not.toHaveBeenCalled();
		expect(renderWorkspaceContextBlock(skipped)).toBeNull();
	});

	it('gives a brief instead of hop 2 when the request only needs the project', async () => {
		const loadProject = vi.fn(async (projectId: string) => byId.get(projectId)!);
		const decider = fakeDecider({
			scope: 'projects',
			projectScores: { 'Project 2': 0.9 },
			dig: 0.1
		});
		const context = await findWorkspaceContext({
			projects,
			loadProject,
			decider,
			message: "what's going on with project 2?"
		});
		expect(loadProject).not.toHaveBeenCalled();
		expect(decider.calls).toEqual(['projects', 'projects:done']);
		expect(context.zoom[0]).toMatchObject({ hop2: 'skipped', evidence: null });
		const block = renderWorkspaceContextBlock(context)!;
		expect(block).toContain('Shipping v2.');
		expect(block).toContain(`- document ${id(202)} Notes 2`);
		expect(block).toContain(`- task ${id(203)} Open task 2 [todo]`);
		expect(block).not.toContain('Done task 2');
	});

	// The find path for loose items: hop 1 picks the Workspace card, hop 2 digs inside it,
	// and the block names it as the Workspace (never "Project: Workspace").
	it('finds a loose note inside the Workspace and labels it as the Workspace', async () => {
		const loose: WorkspaceProjectInputV1 = {
			project: {
				id: id(9),
				name: 'Workspace',
				description: 'Loose notes, docs and tasks.',
				state_key: 'active',
				updated_at: '2026-10-30T00:00:00Z',
				kind: 'workspace'
			},
			documents: [
				{
					id: id(901),
					title: 'Pricing idea',
					type_key: 'document.note',
					content: 'Charge per seat, $12.',
					updated_at: '2026-10-30T00:00:00Z'
				},
				{
					id: id(902),
					title: 'Gift list',
					type_key: 'document.note',
					content: 'Socks.',
					updated_at: '2026-10-29T00:00:00Z'
				}
			],
			tasks: [
				{
					id: id(903),
					title: 'Call the gunsmith back',
					state_key: 'todo',
					updated_at: '2026-10-28T00:00:00Z'
				}
			],
			goals: [],
			plans: [],
			milestones: [],
			risks: []
		};
		const all = [...projects, loose];
		const loadProject = vi.fn(async (projectId: string) =>
			projectId === loose.project.id ? loose : byId.get(projectId)!
		);
		const context = await findWorkspaceContext({
			projects: all,
			loadProject,
			decider: fakeDecider({
				scope: 'projects',
				projectScores: { Workspace: 0.9 },
				recordScores: { 'Pricing idea': 0.9 }
			}),
			message: 'find that pricing idea I saved'
		});
		expect(loadProject).toHaveBeenCalledWith(loose.project.id, undefined);
		expect(context.zoom).toHaveLength(1);
		expect(context.zoom[0]).toMatchObject({ hop2: 'ran', workspace: true });
		const block = renderWorkspaceContextBlock(context)!;
		expect(block).toContain(
			`# The user's Workspace: loose notes and tasks, not a project (project_id ${id(9)})`
		);
		expect(block).not.toContain('# Project: Workspace');
		expect(block).toContain(`document ${id(901)} — Pricing idea`);
		expect(block).toContain('Charge per seat');

		// A portfolio pulse shows what's loose, not the row's boilerplate description.
		const pulse = await findWorkspaceContext({
			projects: all,
			loadProject: vi.fn(),
			decider: fakeDecider({ scope: 'portfolio', projectScores: { Workspace: 0.8 } }),
			message: 'where am I at with everything?'
		});
		expect(pulse.pulse[0]).toMatchObject({ name: 'Workspace', workspace: true });
		expect(pulse.pulse[0]!.text).toBe(
			'3 loose items, newest first: Pricing idea; Gift list; Call the gunsmith back'
		);
		expect(renderWorkspaceContextBlock(pulse)).toContain(
			`## The user's Workspace: loose notes and tasks, not a project (project_id ${id(9)})`
		);
	});

	it('falls back to the brief when hop 2 misses its deadline', async () => {
		const context = await findWorkspaceContext({
			projects,
			loadProject: async (projectId) => byId.get(projectId)!,
			decider: fakeDecider({
				scope: 'projects',
				projectScores: { 'Project 3': 0.9 },
				recordScores: { 'Notes 3': 0.9 },
				hop2DelayMs: 200
			}),
			message: 'who runs project 3?',
			hop2DeadlineMs: 20
		});
		expect(context.zoom[0]!.hop2).toBe('deadline');
		expect(renderWorkspaceContextBlock(context)).toContain('Shipping v3.');
	});

	it('keeps the other projects when one zoomed project fails to load', async () => {
		const context = await findWorkspaceContext({
			projects,
			loadProject: async (projectId) => {
				if (projectId === id(1)) throw new Error('gone');
				return byId.get(projectId)!;
			},
			decider: fakeDecider({
				scope: 'projects',
				projectScores: { 'Project 1': 0.9, 'Project 2': 0.85 },
				recordScores: { 'Notes 2': 0.8 }
			}),
			message: 'compare them'
		});
		expect(context.zoom.map((entry) => entry.error)).toEqual(['Error', null]);
		expect(context.status).toBe('selected');
		expect(context.zoom.map((entry) => entry.hop2)).toEqual(['failed', 'ran']);
		// The failed project still gets its brief, so the model can open its records directly.
		expect(renderWorkspaceContextBlock(context)).toContain('Shipping v1.');
	});

	// Tasker 122: part_of / includes used to reach only Jev's selection step, so
	// the acting model never saw where a project sits.
	it('prints organization labels on the project headings it renders', async () => {
		const hub = project(1, {});
		hub.project = { ...hub.project, name: 'Wayne Strategies', includes: ['Cadre', 'Redline'] };
		const child = project(2, {});
		child.project = { ...child.project, name: 'Cadre', part_of: 'Wayne Strategies' };
		const labeled = [hub, child, project(3)];
		const zoom = await findWorkspaceContext({
			projects: labeled,
			loadProject: vi.fn(),
			decider: fakeDecider({
				scope: 'projects',
				projectScores: { Cadre: 0.9, 'Wayne Strategies': 0.85 },
				dig: 0.1
			}),
			message: 'where does Cadre stand?'
		});
		const block = renderWorkspaceContextBlock(zoom)!;
		expect(block).toContain(
			`# Project: Cadre (project_id ${id(2)}) · part of Wayne Strategies`
		);
		expect(block).toContain(
			`# Project: Wayne Strategies (project_id ${id(1)}) · includes Cadre, Redline`
		);

		const pulse = await findWorkspaceContext({
			projects: labeled,
			loadProject: vi.fn(),
			decider: fakeDecider({
				scope: 'portfolio',
				projectScores: { Cadre: 0.8, 'Project 3': 0.6 }
			}),
			message: "what's going on everywhere?"
		});
		const pulseBlock = renderWorkspaceContextBlock(pulse)!;
		expect(pulseBlock).toContain(
			`## Cadre (project_id ${id(2)}; active) · part of Wayne Strategies`
		);
		expect(pulseBlock).toContain(`## Project 3 (project_id ${id(3)}; active)\n`);
	});
});

describe('loadWorkspaceFinderProjects', () => {
	/** Chainable fake: every query resolves to its table's canned rows; calls are recorded. */
	function fakeClient(tables: Record<string, unknown[]>, summaries: unknown[] | null) {
		const calls: { table: string; ops: [string, ...unknown[]][] }[] = [];
		const builder = (table: string) => {
			const call = { table, ops: [] as [string, ...unknown[]][] };
			calls.push(call);
			const result = () => ({
				data:
					table === 'onto_actors' ? (tables[table]?.[0] ?? null) : (tables[table] ?? []),
				error: null
			});
			const chain: Record<string, unknown> = {};
			for (const op of ['select', 'eq', 'in', 'is', 'order', 'limit', 'abortSignal'])
				chain[op] = (...args: unknown[]) => (call.ops.push([op, ...args]), chain);
			chain.maybeSingle = async () => result();
			chain.then = (resolve: (value: unknown) => unknown) =>
				Promise.resolve(result()).then(resolve);
			return chain;
		};
		return {
			calls,
			client: {
				from: builder,
				rpc: (fn: string, args: Record<string, unknown>) => ({
					abortSignal: async () => {
						calls.push({ table: `rpc:${fn}`, ops: [['args', args]] });
						return summaries
							? { data: summaries, error: null }
							: { data: null, error: { message: 'x' } };
					}
				})
			}
		};
	}

	it('asks the accessible-projects RPC, then groups title rows and START HERE bodies by project', async () => {
		const { client, calls } = fakeClient(
			{
				onto_actors: [{ id: 'actor-1' }],
				onto_documents: [
					{
						id: 'd1',
						project_id: 'p1',
						title: 'START HERE',
						type_key: 'document.context.project',
						content: '## Current state\nLive.'
					},
					{ id: 'd2', project_id: 'p2', title: 'Notes', type_key: 'document.knowledge' },
					{
						id: 'dx',
						project_id: 'other',
						title: 'Not mine',
						type_key: 'document.knowledge'
					}
				],
				onto_tasks: [{ id: 't1', project_id: 'p1', title: 'Ship', state_key: 'todo' }]
			},
			[
				{
					id: 'p1',
					name: 'Older',
					state_key: 'active',
					updated_at: '2026-09-01T00:00:00Z',
					next_step_short: 'Ship it'
				},
				{ id: 'p2', name: 'Newer', state_key: 'active', updated_at: '2026-09-20T00:00:00Z' }
			]
		);
		const projects = await loadWorkspaceFinderProjects(
			client as never,
			'user-1',
			new AbortController().signal
		);
		expect(projects.map((p) => p.project.name)).toEqual(['Newer', 'Older']);
		expect(calls.find((c) => c.table.startsWith('rpc:'))!.ops[0]).toEqual([
			'args',
			{ p_actor_id: 'actor-1' }
		]);
		const older = projects[1]!;
		expect(older.tasks.map((t) => t.id)).toEqual(['t1']);
		// The START HERE query's body rides on the matching title row (same id).
		expect(older.documents[0]).toMatchObject({ id: 'd1', content: '## Current state\nLive.' });
		// Rows of projects outside the RPC's answer are dropped.
		expect(projects.flatMap((p) => p.documents.map((d) => d.id))).not.toContain('dx');
		// Every family query is scoped to the accessible ids.
		for (const call of calls.filter(
			(c) =>
				c.table.startsWith('onto_') && !['onto_actors', 'onto_projects'].includes(c.table)
		))
			expect(call.ops).toContainEqual(['in', 'project_id', ['p2', 'p1']]);
		// The hierarchy read is one query over the same ids.
		const hierarchy = calls.filter((c) => c.table === 'onto_projects');
		expect(hierarchy).toHaveLength(1);
		expect(hierarchy[0]!.ops).toContainEqual(['in', 'id', ['p2', 'p1']]);
		// No parent rows: no labels.
		expect(projects.every((p) => !p.project.part_of && !p.project.includes)).toBe(true);
	});

	it("marks the user's Workspace from the summaries RPC kind", async () => {
		const { client } = fakeClient({ onto_actors: [{ id: 'actor-1' }] }, [
			{ id: 'ws', name: 'Workspace', kind: 'workspace', updated_at: '2026-10-23T00:00:00Z' },
			{ id: 'p1', name: 'Launch', kind: 'project', updated_at: '2026-10-22T00:00:00Z' }
		]);
		const projects = await loadWorkspaceFinderProjects(
			client as never,
			'user-1',
			new AbortController().signal
		);
		expect(projects.map((p) => [p.project.id, p.project.kind])).toEqual([
			['ws', 'workspace'],
			['p1', undefined]
		]);
	});

	// Project hierarchy phase 1: cards carry the tested "part of" labels, naming only
	// projects the user can access.
	it('labels parents and children among accessible projects only', async () => {
		const { client } = fakeClient(
			{
				onto_actors: [{ id: 'actor-1' }],
				onto_projects: [
					{ id: 'hub', parent_project_id: null },
					{ id: 'redline', parent_project_id: 'hub' },
					{ id: 'cadre', parent_project_id: 'hub' },
					// Parent the user cannot open: no label either way.
					{ id: 'side', parent_project_id: 'hidden-parent' }
				]
			},
			[
				{ id: 'hub', name: 'Wayne Strategies', updated_at: '2026-09-01T00:00:00Z' },
				{ id: 'redline', name: 'Redline', updated_at: '2026-09-20T00:00:00Z' },
				{ id: 'cadre', name: 'The Cadre', updated_at: '2026-09-10T00:00:00Z' },
				{ id: 'side', name: 'Side Project', updated_at: '2026-09-05T00:00:00Z' }
			]
		);
		const projects = await loadWorkspaceFinderProjects(
			client as never,
			'user-1',
			new AbortController().signal
		);
		const byId = new Map(projects.map((p) => [p.project.id, p.project]));
		expect(byId.get('redline')!.part_of).toBe('Wayne Strategies');
		expect(byId.get('cadre')!.part_of).toBe('Wayne Strategies');
		expect(byId.get('hub')!.includes).toEqual(['Redline', 'The Cadre']);
		expect(byId.get('hub')!.part_of).toBeUndefined();
		expect(byId.get('side')!.part_of).toBeUndefined();
		expect(byId.get('side')!.includes).toBeUndefined();
	});

	it('leaves cards unlabeled when the hierarchy read fails', async () => {
		// Rows that would label Kid if the read had succeeded.
		const { client } = fakeClient(
			{
				onto_actors: [{ id: 'actor-1' }],
				onto_projects: [{ id: 'kid', parent_project_id: 'hub' }]
			},
			[
				{ id: 'hub', name: 'Hub', updated_at: '2026-09-01T00:00:00Z' },
				{ id: 'kid', name: 'Kid', updated_at: '2026-09-02T00:00:00Z' }
			]
		);
		const from = client.from;
		client.from = (table: string) => {
			const chain = from(table) as Record<string, unknown>;
			if (table !== 'onto_projects') return chain;
			chain.then = (resolve: (value: unknown) => unknown) =>
				Promise.resolve({
					data: null,
					error: { message: 'column onto_projects.parent_project_id does not exist' }
				}).then(resolve);
			return chain;
		};
		const projects = await loadWorkspaceFinderProjects(
			client as never,
			'user-1',
			new AbortController().signal
		);
		expect(projects.map((p) => p.project.name)).toEqual(['Kid', 'Hub']);
		expect(projects.every((p) => !p.project.part_of && !p.project.includes)).toBe(true);
	});

	// Tasker 113: a document archived from the tree keeps archived_at NULL.
	it('drops documents archived from the tree', async () => {
		const { client } = fakeClient(
			{
				onto_actors: [{ id: 'actor-1' }],
				onto_documents: [
					{ id: 'd-live', project_id: 'p1', title: 'Brief', state_key: 'draft' },
					{
						id: 'd-archived',
						project_id: 'p1',
						title: 'Old pitch',
						state_key: 'archived'
					}
				]
			},
			[{ id: 'p1', name: 'Only', state_key: 'active', updated_at: '2026-09-01T00:00:00Z' }]
		);
		const [project] = await loadWorkspaceFinderProjects(
			client as never,
			'user-1',
			new AbortController().signal
		);
		expect(project!.documents.map((d) => d.id)).toEqual(['d-live']);
	});

	it('fails when the user has no actor or the RPC fails', async () => {
		const noActor = fakeClient({ onto_actors: [] }, []);
		await expect(
			loadWorkspaceFinderProjects(noActor.client as never, 'u', new AbortController().signal)
		).rejects.toThrow('onto_actors');
		const broken = fakeClient({ onto_actors: [{ id: 'a' }] }, null);
		await expect(
			loadWorkspaceFinderProjects(broken.client as never, 'u', new AbortController().signal)
		).rejects.toThrow('get_onto_project_summaries_v1');
	});
});
