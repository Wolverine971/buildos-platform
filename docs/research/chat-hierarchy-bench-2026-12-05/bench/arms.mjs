// docs/research/chat-hierarchy-bench-2026-12-05/bench/arms.mjs
// The tool sets being compared.
//  - "today": the real chat's read tools, by their real names, returning what the real ones
//    return about hierarchy (per the 2026-12-05 tools map): task lists carry project only,
//    no parents, no assignees; documents carry no folder path; no tool takes an id of
//    unknown kind; project chat has no search across projects.
//  - "paths": four tools that work at any place in the tree and always say where a thing sits.
import { indexWorld } from './world.mjs';
import { ancestors, pathLine } from './context.mjs';

const S = (properties, required = []) => ({
	type: 'object',
	properties,
	required,
	additionalProperties: false
});
const str = (description) => ({ type: 'string', description });
const day = (iso) => (iso ? iso.slice(0, 10) : null);
const words = (q) =>
	String(q ?? '')
		.toLowerCase()
		.split(/[^a-z0-9$]+/)
		.filter((x) => x.length > 2);
const score = (q, text) => {
	const t = String(text).toLowerCase();
	return words(q).reduce((n, word) => n + (t.includes(word) ? 1 : 0), 0);
};

export function armTools(arm, w, opts = {}) {
	const ix = indexWorld(w);
	const profile = opts.profile ?? process.env.BENCH_PROFILE ?? 'global';
	const hereProject = opts.project ?? process.env.BENCH_PROJECT ?? null;
	const pname = (id) => ix.project(id)?.name ?? null;
	const need = (id, kind) => {
		const hit = ix.byId.get(id);
		if (!hit || (kind && hit.kind !== kind))
			throw new Error(`No ${kind ?? 'item'} with id ${id}`);
		return hit.row;
	};
	const titleOf = (row) => row.title ?? row.name;
	const kidsOf = (p) => w.projects.filter((c) => c.parent_id === p.id);
	const taskRow = (t) => ({
		id: t.id,
		title: t.title,
		state_key: t.state,
		priority: t.priority,
		due_at: day(t.due_at),
		project_id: t.project_id,
		project_name: pname(t.project_id)
	});
	const docText = (d) => `${d.title}\n${d.content}`;

	if (arm === 'paths') return pathsTools();
	return todayTools();

	// ------------------------------------------------------------------ today
	function todayTools() {
		const inScope = (rows, project_id) =>
			project_id ? rows.filter((r) => r.project_id === need(project_id, 'project').id) : rows;
		const simpleKind = (kind, plural, rows, row, detail) => [
			{
				name: `list_onto_${plural}`,
				description: `List ${plural}. Pass project_id to list one project's ${plural}; without it, lists across every project the user can open.`,
				inputSchema: S({ project_id: str('Project UUID'), limit: { type: 'number' } }),
				run: (a) => ({
					[plural]: inScope(rows, a.project_id)
						.slice(0, a.limit ?? 50)
						.map(row)
				})
			},
			{
				name: `search_onto_${plural}`,
				description: `Search ${plural} by keyword in the title. Pass project_id to search one project.`,
				inputSchema: S({ query: str('Keywords'), project_id: str('Project UUID') }, [
					'query'
				]),
				run: (a) => ({
					[plural]: inScope(rows, a.project_id)
						.map((r) => [score(a.query, titleOf(r)), r])
						.filter(([n]) => n > 0)
						.sort((x, y) => y[0] - x[0])
						.slice(0, 10)
						.map(([, r]) => row(r))
				})
			},
			{
				name: `get_onto_${kind}_details`,
				description: `Get one ${kind} by id, with its full fields.`,
				inputSchema: S({ [`${kind}_id`]: str(`${kind} UUID`) }, [`${kind}_id`]),
				run: (a) => detail(need(a[`${kind}_id`], kind))
			}
		];
		const tools = [
			{
				name: 'get_workspace_overview',
				description:
					"Status across all of the user's projects: one row per project with open and overdue task counts, its parent project if it has one, and how many sub-projects it has.",
				inputSchema: S({}),
				run: () => ({
					projects: w.projects
						.filter((p) => !p.is_workspace)
						.map((p) => {
							const open = w.tasks.filter(
								(t) => t.project_id === p.id && ix.isOpen(t)
							);
							return {
								id: p.id,
								name: p.name,
								state_key: p.state,
								open_tasks: open.length,
								overdue_tasks: open.filter(ix.isOverdue).length,
								parent: p.parent_id
									? { id: p.parent_id, name: pname(p.parent_id) }
									: null,
								sub_project_count: kidsOf(p).length,
								shared_with_me: p.shared_with_me,
								my_role: p.my_role
							};
						})
				})
			},
			{
				name: 'get_project_overview',
				description:
					'Status of ONE project: summary, counts, overdue and due-soon tasks, goals, next milestones, its parent and its sub-projects. Pass project_id, or a project name in query when you do not have the id.',
				inputSchema: S({
					project_id: str('Project UUID'),
					query: str('Project name to look up')
				}),
				run: (a) => {
					let p = a.project_id ? need(a.project_id, 'project') : null;
					if (!p && a.query)
						p =
							w.projects
								.map((x) => [score(a.query, x.name), x])
								.sort((x, y) => y[0] - x[0])
								.filter(([n]) => n > 0)[0]?.[1] ?? null;
					if (!p)
						throw new Error(
							'No matching project. Pass project_id or a project name in query.'
						);
					const open = w.tasks.filter((t) => t.project_id === p.id && ix.isOpen(t));
					const done = w.tasks.filter(
						(t) => t.project_id === p.id && !ix.isOpen(t)
					).length;
					return {
						project: {
							id: p.id,
							name: p.name,
							description: p.description,
							state_key: p.state,
							parent: p.parent_id
								? { id: p.parent_id, name: pname(p.parent_id) }
								: null,
							sub_projects: kidsOf(p).map((c) => ({ id: c.id, name: c.name }))
						},
						counts: {
							open_tasks: open.length,
							done_tasks: done,
							overdue_tasks: open.filter(ix.isOverdue).length
						},
						overdue: open.filter(ix.isOverdue).map(taskRow),
						due_soon: open
							.filter(
								(t) => t.due_at && !ix.isOverdue(t) && day(t.due_at) <= '2026-12-12'
							)
							.map(taskRow),
						goals: w.goals
							.filter((g) => g.project_id === p.id)
							.map((g) => ({
								id: g.id,
								name: g.name,
								state_key: g.state,
								target_date: g.target_date
							})),
						milestones: w.milestones
							.filter((m) => m.project_id === p.id)
							.map((m) => ({
								id: m.id,
								title: m.title,
								due_at: day(m.due_at),
								state_key: m.state
							}))
					};
				}
			},
			...simpleKind('task', 'tasks', w.tasks, taskRow, (t) => ({
				task: { ...taskRow(t), description: t.description, assignees: t.assignees },
				linked: {
					goals: t.goal_id ? [{ id: t.goal_id, name: need(t.goal_id).name }] : [],
					plans: t.plan_id ? [{ id: t.plan_id, name: need(t.plan_id).name }] : [],
					milestones: t.milestone_id
						? [
								{
									id: t.milestone_id,
									title: need(t.milestone_id).title,
									due_at: day(need(t.milestone_id).due_at)
								}
							]
						: [],
					documents: w.documents
						.filter((d) => d.links.some((l) => l.id === t.id))
						.map((d) => ({ id: d.id, title: d.title })),
					blocked_by_tasks: t.blocked_by.map((id) => ({
						id,
						title: need(id).title,
						state_key: need(id).state
					}))
				}
			})),
			...simpleKind(
				'goal',
				'goals',
				w.goals,
				(g) => ({
					id: g.id,
					name: g.name,
					state_key: g.state,
					target_date: g.target_date,
					project_id: g.project_id
				}),
				(g) => ({
					goal: {
						id: g.id,
						name: g.name,
						state_key: g.state,
						target_date: g.target_date,
						project_id: g.project_id
					}
				})
			),
			...simpleKind(
				'plan',
				'plans',
				w.plans,
				(x) => ({ id: x.id, name: x.name, state_key: x.state, project_id: x.project_id }),
				(x) => ({
					plan: { id: x.id, name: x.name, state_key: x.state, project_id: x.project_id }
				})
			),
			...simpleKind(
				'milestone',
				'milestones',
				w.milestones,
				(m) => ({
					id: m.id,
					title: m.title,
					state_key: m.state,
					due_at: day(m.due_at),
					project_id: m.project_id
				}),
				(m) => ({
					milestone: {
						id: m.id,
						title: m.title,
						state_key: m.state,
						due_at: day(m.due_at),
						project_id: m.project_id,
						project_name: pname(m.project_id),
						goal_id: m.goal_id
					}
				})
			),
			{
				name: 'search_onto_documents',
				description:
					'Search documents by keyword in title and body. Pass project_id to search one project; without it, searches every project the user can open.',
				inputSchema: S({ query: str('Keywords'), project_id: str('Project UUID') }, [
					'query'
				]),
				run: (a) => ({
					documents: inScope(
						w.documents.filter((d) => !d.is_folder),
						a.project_id
					)
						.map((d) => [score(a.query, docText(d)), d])
						.filter(([n]) => n > 0)
						.sort((x, y) => y[0] - x[0])
						.slice(0, 8)
						.map(([, d]) => ({
							id: d.id,
							title: d.title,
							project_id: d.project_id,
							snippet: d.content.slice(0, 160)
						}))
				})
			},
			{
				name: 'get_onto_document_details',
				description: 'Get one document by id, with its full content.',
				inputSchema: S({ document_id: str('Document UUID') }, ['document_id']),
				run: (a) => {
					const d = need(a.document_id, 'document');
					return {
						document: {
							id: d.id,
							title: d.title,
							project_id: d.project_id,
							updated_at: day(d.updated_at),
							content: d.content
						}
					};
				}
			},
			{
				name: 'get_document_outline',
				description: "Get one document's headings, to pick a section to read.",
				inputSchema: S({ document_id: str('Document UUID') }, ['document_id']),
				run: (a) => ({
					headings: need(a.document_id, 'document')
						.content.split('\n')
						.filter((l) => l.startsWith('#'))
				})
			},
			{
				name: 'read_document_section',
				description: 'Read one section of a document by its heading text.',
				inputSchema: S(
					{ document_id: str('Document UUID'), heading: str('Heading text') },
					['document_id', 'heading']
				),
				run: (a) => {
					const d = need(a.document_id, 'document');
					const parts = d.content.split(/\n(?=## )/);
					const hit = parts.find((p) =>
						p.toLowerCase().includes(
							String(a.heading)
								.toLowerCase()
								.replace(/^#+\s*/, '')
						)
					);
					return {
						section: hit ?? null,
						note: hit ? undefined : 'No section with that heading.'
					};
				}
			},
			{
				name: 'get_onto_project_graph',
				description:
					"One project's whole graph: every goal, milestone, plan, task and document as a node, and the links between them (has_task, has_plan, has_milestone, uses_document, comes_before).",
				inputSchema: S({ project_id: str('Project UUID') }, ['project_id']),
				run: (a) => {
					const p = need(a.project_id, 'project');
					const nodes = [
						...w.goals
							.filter((g) => g.project_id === p.id)
							.map((g) => ({ id: g.id, type: 'goal', title: g.name })),
						...w.milestones
							.filter((m) => m.project_id === p.id)
							.map((m) => ({ id: m.id, type: 'milestone', title: m.title })),
						...w.plans
							.filter((x) => x.project_id === p.id)
							.map((x) => ({ id: x.id, type: 'plan', title: x.name })),
						...w.tasks
							.filter((t) => t.project_id === p.id)
							.map((t) => ({
								id: t.id,
								type: 'task',
								title: t.title,
								state_key: t.state
							})),
						...w.documents
							.filter((d) => d.project_id === p.id && !d.is_folder)
							.map((d) => ({ id: d.id, type: 'document', title: d.title }))
					];
					const edges = [];
					for (const t of w.tasks.filter((x) => x.project_id === p.id)) {
						if (t.plan_id) edges.push({ src: t.plan_id, rel: 'has_task', dst: t.id });
						else if (t.milestone_id)
							edges.push({ src: t.milestone_id, rel: 'has_task', dst: t.id });
						else if (t.goal_id)
							edges.push({ src: t.goal_id, rel: 'has_task', dst: t.id });
						if (t.plan_id && t.milestone_id)
							edges.push({ src: t.milestone_id, rel: 'has_task', dst: t.id });
						for (const b of t.blocked_by)
							edges.push({ src: b, rel: 'comes_before', dst: t.id });
					}
					for (const x of w.plans.filter((y) => y.project_id === p.id))
						if (x.goal_id) edges.push({ src: x.goal_id, rel: 'has_plan', dst: x.id });
					for (const m of w.milestones.filter((y) => y.project_id === p.id))
						if (m.goal_id)
							edges.push({ src: m.goal_id, rel: 'has_milestone', dst: m.id });
					for (const d of w.documents.filter((y) => y.project_id === p.id))
						for (const l of d.links)
							edges.push({ src: l.id, rel: 'uses_document', dst: d.id });
					return { project_id: p.id, nodes, edges };
				}
			},
			{
				name: 'list_calendar_events',
				description:
					"List calendar events in a time range (ISO dates). Pass project_id to list one project's events; without it, lists the user's whole calendar.",
				inputSchema: S(
					{
						time_min: str('Start, ISO date or datetime'),
						time_max: str('End, ISO date or datetime'),
						project_id: str('Project UUID')
					},
					['time_min', 'time_max']
				),
				run: (a) => ({
					query_scope: a.project_id ? 'project' : 'user',
					events: w.events
						.filter(
							(e) =>
								(!a.project_id ||
									e.project_id === need(a.project_id, 'project').id) &&
								day(e.start_at) >= day(a.time_min) &&
								day(e.start_at) <= day(a.time_max)
						)
						.sort((x, y) => x.start_at.localeCompare(y.start_at))
						.map((e) => ({
							id: e.id,
							title: e.title,
							start_at: e.start_at,
							end_at: e.end_at,
							project_id: e.project_id,
							owner_entity_type: e.task_id ? 'task' : null,
							owner_entity_id: e.task_id
						}))
				})
			},
			{
				name: 'get_calendar_event_details',
				description:
					'Get one calendar event by id: time, place, notes, its project and its linked task.',
				inputSchema: S({ event_id: str('Event UUID') }, ['event_id']),
				run: (a) => {
					const e = need(a.event_id, 'event');
					return {
						event: {
							id: e.id,
							title: e.title,
							start_at: e.start_at,
							end_at: e.end_at,
							location: e.location,
							description: e.description,
							project_id: e.project_id,
							project_name: pname(e.project_id),
							task_link: e.task_id
								? { task_id: e.task_id, title: need(e.task_id).title }
								: null
						}
					};
				}
			},
			{
				name: 'search_knowledge',
				description:
					"Search the user's knowledge graph (people and organizations) by name.",
				inputSchema: S({ query: str('Name or keywords') }, ['query']),
				run: (a) => ({
					entries: w.people
						.map((k) => [score(a.query, `${k.name} ${k.org ?? ''} ${k.summary}`), k])
						.filter(([n]) => n > 0)
						.sort((x, y) => y[0] - x[0])
						.map(([, k]) => ({
							id: k.id,
							kind: k.kind,
							name: k.name,
							summary: k.summary
						}))
				})
			},
			{
				name: 'get_knowledge_entity',
				description:
					'Get one knowledge entry (a person or organization) by id: its facts, and the tasks, documents, events and projects linked to it.',
				inputSchema: S({ entity_id: str('Entry UUID') }, ['entity_id']),
				run: (a) => {
					const k = need(a.entity_id, 'person');
					return {
						entry: {
							id: k.id,
							kind: k.kind,
							name: k.name,
							summary: k.summary,
							works_at: k.org,
							notes: k.notes
						},
						linked_records: k.links.map((l) => ({
							kind: l.kind,
							id: l.id,
							title: titleOf(need(l.id)),
							project_id:
								need(l.id).project_id ?? (l.kind === 'project' ? l.id : null)
						}))
					};
				}
			}
		];
		const hits = (q, rows) =>
			rows
				.map((r) => [score(q, r.text), r])
				.filter(([n]) => n > 0)
				.sort((x, y) => y[0] - x[0])
				.slice(0, 10)
				.map(([, r]) => ({
					type: r.type,
					id: r.id,
					title: r.title,
					project_id: r.project_id,
					project_name: pname(r.project_id),
					path: `project:${r.project_id}/${r.type}:${r.id}`,
					snippet: r.snippet
				}));
		const searchable = (projectIds) => [
			...w.tasks
				.filter((t) => projectIds.includes(t.project_id))
				.map((t) => ({
					type: 'task',
					id: t.id,
					title: t.title,
					project_id: t.project_id,
					text: `${t.title} ${t.description}`,
					snippet: t.description.slice(0, 120)
				})),
			...w.documents
				.filter((d) => projectIds.includes(d.project_id) && !d.is_folder)
				.map((d) => ({
					type: 'document',
					id: d.id,
					title: d.title,
					project_id: d.project_id,
					text: docText(d),
					snippet: d.content.slice(0, 120)
				})),
			...w.goals
				.filter((g) => projectIds.includes(g.project_id))
				.map((g) => ({
					type: 'goal',
					id: g.id,
					title: g.name,
					project_id: g.project_id,
					text: g.name,
					snippet: ''
				})),
			...w.milestones
				.filter((m) => projectIds.includes(m.project_id))
				.map((m) => ({
					type: 'milestone',
					id: m.id,
					title: m.title,
					project_id: m.project_id,
					text: m.title,
					snippet: ''
				}))
		];
		if (profile === 'global') {
			tools.push(
				{
					name: 'search_all_projects',
					description:
						'Search every project at once (tasks, documents, goals, milestones). Each hit names its project.',
					inputSchema: S({ query: str('Keywords') }, ['query']),
					run: (a) => ({
						results: hits(a.query, searchable(w.projects.map((p) => p.id)))
					})
				},
				{
					name: 'list_onto_projects',
					description:
						"List the user's projects, each with its parent project (if any) and its sub-project count.",
					inputSchema: S({}),
					run: () => ({
						projects: w.projects
							.filter((p) => !p.is_workspace)
							.map((p) => ({
								id: p.id,
								name: p.name,
								state_key: p.state,
								parent: p.parent_id
									? { id: p.parent_id, name: pname(p.parent_id) }
									: null,
								sub_project_count: kidsOf(p).length
							}))
					})
				},
				{
					name: 'search_onto_projects',
					description: 'Search projects by name.',
					inputSchema: S({ query: str('Keywords') }, ['query']),
					run: (a) => ({
						projects: w.projects
							.map((p) => [score(a.query, p.name), p])
							.filter(([n]) => n > 0)
							.sort((x, y) => y[0] - x[0])
							.map(([, p]) => ({
								id: p.id,
								name: p.name,
								parent: p.parent_id
									? { id: p.parent_id, name: pname(p.parent_id) }
									: null,
								sub_project_count: kidsOf(p).length
							}))
					})
				}
			);
		} else {
			tools.push(
				{
					name: 'search_project',
					description:
						"Search inside one project (tasks, documents, goals, milestones). Defaults to this chat's project; pass project_id for another. In a sub-project it also returns the parent project's top matches.",
					inputSchema: S({ query: str('Keywords'), project_id: str('Project UUID') }, [
						'query'
					]),
					run: (a) => {
						const p = need(a.project_id ?? hereProject, 'project');
						const out = { results: hits(a.query, searchable([p.id])) };
						if (p.parent_id)
							out.parent_project_matches = hits(
								a.query,
								searchable([p.parent_id])
							).slice(0, 5);
						return out;
					}
				},
				{
					name: 'get_onto_project_details',
					description:
						'Get one project by id: its fields, its parent project and its sub-projects.',
					inputSchema: S({ project_id: str('Project UUID') }, ['project_id']),
					run: (a) => {
						const p = need(a.project_id, 'project');
						return {
							project: {
								id: p.id,
								name: p.name,
								description: p.description,
								state_key: p.state,
								parent: p.parent_id
									? { id: p.parent_id, name: pname(p.parent_id) }
									: null,
								sub_projects: kidsOf(p).map((c) => ({ id: c.id, name: c.name })),
								members: p.members.map((m) => ({ name: m.name, role: m.role }))
							}
						};
					}
				},
				{
					name: 'list_onto_documents',
					description:
						"List one project's documents (titles and ids, no content, no folder path).",
					inputSchema: S({ project_id: str('Project UUID') }),
					run: (a) => ({
						documents: w.documents
							.filter(
								(d) =>
									d.project_id ===
										need(a.project_id ?? hereProject, 'project').id &&
									!d.is_folder
							)
							.map((d) => ({
								id: d.id,
								title: d.title,
								project_id: d.project_id,
								updated_at: day(d.updated_at)
							}))
					})
				},
				{
					name: 'get_document_tree',
					description: "One project's document folders and documents as a nested tree.",
					inputSchema: S({ project_id: str('Project UUID') }),
					run: (a) => {
						const p = need(a.project_id ?? hereProject, 'project');
						const node = (d) => ({
							id: d.id,
							title: d.title,
							...(d.is_folder
								? {
										children: w.documents
											.filter((c) => c.parent_id === d.id)
											.map(node)
									}
								: {})
						});
						return {
							project_id: p.id,
							root: w.documents
								.filter((d) => d.project_id === p.id && !d.parent_id)
								.map(node)
						};
					}
				},
				{
					name: 'get_document_path',
					description: "One document's folder chain inside its project.",
					inputSchema: S({ document_id: str('Document UUID') }, ['document_id']),
					run: (a) => ({
						path: ancestors(w, ix, 'document', need(a.document_id, 'document'))
							.filter((c) => c.kind === 'folder')
							.map((c) => ({ id: c.id, title: c.title }))
					})
				},
				{
					name: 'list_task_documents',
					description: 'List the documents linked to one task.',
					inputSchema: S({ task_id: str('Task UUID') }, ['task_id']),
					run: (a) => ({
						documents: w.documents
							.filter((d) => d.links.some((l) => l.id === need(a.task_id, 'task').id))
							.map((d) => ({ id: d.id, title: d.title }))
					})
				},
				{
					name: 'get_project_calendar',
					description:
						'Which Google calendar this project is mapped to (the mapping, not the events).',
					inputSchema: S({ project_id: str('Project UUID') }),
					run: (a) => ({
						project_id: need(a.project_id ?? hereProject, 'project').id,
						google_calendar: null,
						note: 'No Google calendar is mapped. BuildOS events are read with list_calendar_events.'
					})
				}
			);
		}
		return tools;
	}

	// ------------------------------------------------------------------ paths
	function pathsTools() {
		const where = (kind, row) => pathLine(ancestors(w, ix, kind, row)) || 'Everything';
		const line = (kind, row) => ({
			kind,
			id: row.id,
			title: titleOf(row),
			...(row.state && kind !== 'project' ? { state: row.state } : {}),
			...(row.due_at ? { due: day(row.due_at) } : {}),
			...(row.target_date ? { target: row.target_date } : {}),
			...(kind === 'task' && row.assignees.length ? { assigned_to: row.assignees } : {}),
			...(kind === 'event' ? { start: row.start_at, end: row.end_at } : {}),
			where: where(kind, row)
		});
		/** Everything that lives under a place, as [kind, row] pairs. */
		const under = (ref) => {
			if (!ref || ref === 'everything')
				return {
					kind: 'everything',
					projectIds: w.projects.map((p) => p.id),
					filter: () => true
				};
			const hit = ix.byId.get(ref);
			if (!hit)
				throw new Error(
					`Nothing with id ${ref}. Use an id from the context or from a tool result, or "everything".`
				);
			const { kind, row } = hit;
			if (kind === 'project')
				return {
					kind,
					row,
					projectIds: [row.id, ...kidsOf(row).map((c) => c.id)],
					filter: () => true
				};
			if (kind === 'goal')
				return {
					kind,
					row,
					projectIds: [row.project_id],
					filter: (k, r) => r.goal_id === row.id
				};
			if (kind === 'plan')
				return {
					kind,
					row,
					projectIds: [row.project_id],
					filter: (k, r) => r.plan_id === row.id
				};
			if (kind === 'milestone')
				return {
					kind,
					row,
					projectIds: [row.project_id],
					filter: (k, r) => r.milestone_id === row.id
				};
			if (kind === 'document' && row.is_folder) {
				const inside = new Set();
				const walk = (id) =>
					w.documents
						.filter((d) => d.parent_id === id)
						.forEach((d) => (inside.add(d.id), walk(d.id)));
				walk(row.id);
				return {
					kind: 'folder',
					row,
					projectIds: [row.project_id],
					filter: (k, r) => inside.has(r.id)
				};
			}
			if (kind === 'person') {
				const ids = new Set(row.links.map((l) => l.id));
				return {
					kind,
					row,
					projectIds: w.projects.map((p) => p.id),
					filter: (k, r) => ids.has(r.id)
				};
			}
			throw new Error(`A ${kind} has nothing under it. Use open for a single item.`);
		};
		const all = (scope) =>
			[
				...w.goals.map((r) => ['goal', r]),
				...w.milestones.map((r) => ['milestone', r]),
				...w.plans.map((r) => ['plan', r]),
				...w.tasks.map((r) => ['task', r]),
				...w.documents.filter((d) => !d.is_folder).map((r) => ['document', r]),
				...w.events.map((r) => ['event', r])
			].filter(
				([k, r]) =>
					(scope.kind === 'person' || scope.projectIds.includes(r.project_id)) &&
					scope.filter(k, r)
			);
		return [
			{
				name: 'open',
				description:
					'Open ANY one thing by its id: a project, sub-project, goal, plan, milestone, task, document, folder, event, person, or the daily brief. Returns the item in full, where it sits (its chain of parents up to Everything), what is inside it (counts and the first items of each kind), and what is linked to it (assignees, blockers, linked documents, tasks and events). Use the ids it returns to go up, down or sideways.',
				inputSchema: S(
					{ id: str('The id of the thing to open, or "everything" for the top') },
					['id']
				),
				run: (a) => {
					if (a.id === 'everything')
						return {
							kind: 'everything',
							inside: {
								projects: w.projects
									.filter((p) => !p.is_workspace && !p.parent_id)
									.map((p) => ({
										id: p.id,
										title: p.name,
										sub_projects: kidsOf(p).map((c) => ({
											id: c.id,
											title: c.name
										}))
									}))
							}
						};
					const hit = ix.byId.get(a.id);
					if (!hit) throw new Error(`Nothing with id ${a.id}.`);
					const { kind, row } = hit;
					const out = {
						kind: kind === 'document' && row.is_folder ? 'folder' : kind,
						id: row.id,
						title: titleOf(row),
						where_it_sits: ancestors(w, ix, kind, row).map((c) => ({
							kind: c.kind,
							id: c.id,
							title: c.title
						}))
					};
					if (kind === 'project') {
						const open = w.tasks.filter((t) => t.project_id === row.id && ix.isOpen(t));
						Object.assign(out, {
							description: row.description,
							owner: row.owner,
							your_role: row.my_role,
							members: row.members.map((m) => `${m.name} (${m.role})`),
							inside: {
								sub_projects: kidsOf(row).map((c) => ({ id: c.id, title: c.name })),
								goals: w.goals
									.filter((g) => g.project_id === row.id)
									.map((g) => ({
										id: g.id,
										title: g.name,
										target: g.target_date
									})),
								milestones: w.milestones
									.filter((m) => m.project_id === row.id)
									.map((m) => ({
										id: m.id,
										title: m.title,
										due: day(m.due_at),
										state: m.state
									})),
								tasks: {
									open: open.length,
									done: w.tasks.filter(
										(t) => t.project_id === row.id && !ix.isOpen(t)
									).length,
									overdue: open
										.filter(ix.isOverdue)
										.map((t) => ({
											id: t.id,
											title: t.title,
											due: day(t.due_at)
										})),
									next_due: open
										.filter((t) => t.due_at && !ix.isOverdue(t))
										.sort((x, y) => x.due_at.localeCompare(y.due_at))
										.slice(0, 6)
										.map((t) => ({
											id: t.id,
											title: t.title,
											due: day(t.due_at),
											...(t.assignees.length
												? { assigned_to: t.assignees }
												: {})
										}))
								},
								documents: w.documents
									.filter((d) => d.project_id === row.id && !d.parent_id)
									.map((d) => ({
										id: d.id,
										title: d.title,
										...(d.is_folder
											? {
													folder: true,
													holds: w.documents
														.filter((c) => c.parent_id === d.id)
														.map((c) => ({
															id: c.id,
															title: c.title,
															...(c.is_folder ? { folder: true } : {})
														}))
												}
											: {})
									})),
								events_next_14_days: w.events
									.filter(
										(e) =>
											e.project_id === row.id &&
											day(e.start_at) <= '2026-12-19'
									)
									.map((e) => ({ id: e.id, title: e.title, start: e.start_at }))
							}
						});
					} else if (kind === 'task') {
						Object.assign(out, {
							state: row.state,
							due: day(row.due_at),
							priority: row.priority,
							description: row.description,
							assigned_to: row.assignees,
							linked: {
								blocked_by: row.blocked_by.map((id) => line('task', need(id))),
								blocks: w.tasks
									.filter((t) => t.blocked_by.includes(row.id))
									.map((t) => line('task', t)),
								documents: w.documents
									.filter((d) => d.links.some((l) => l.id === row.id))
									.map((d) => ({ id: d.id, title: d.title })),
								events: w.events
									.filter((e) => e.task_id === row.id)
									.map((e) => ({ id: e.id, title: e.title, start: e.start_at })),
								people: w.people
									.filter((k) => k.links.some((l) => l.id === row.id))
									.map((k) => ({ id: k.id, title: k.name }))
							}
						});
					} else if (kind === 'goal' || kind === 'plan' || kind === 'milestone') {
						const scope = under(row.id);
						const rows = all(scope);
						Object.assign(out, {
							state: row.state,
							...(row.target_date ? { target: row.target_date } : {}),
							...(row.due_at ? { due: day(row.due_at) } : {}),
							inside: {
								tasks: rows
									.filter(([k]) => k === 'task')
									.map(([k, r]) => ({
										id: r.id,
										title: r.title,
										state: r.state,
										due: day(r.due_at)
									})),
								plans: rows
									.filter(([k]) => k === 'plan')
									.map(([k, r]) => ({ id: r.id, title: r.name })),
								milestones: rows
									.filter(([k]) => k === 'milestone')
									.map(([k, r]) => ({
										id: r.id,
										title: r.title,
										due: day(r.due_at)
									}))
							}
						});
					} else if (kind === 'document') {
						if (row.is_folder)
							Object.assign(out, {
								inside: {
									documents: w.documents
										.filter((d) => d.parent_id === row.id)
										.map((d) => ({
											id: d.id,
											title: d.title,
											...(d.is_folder ? { folder: true } : {})
										}))
								}
							});
						else
							Object.assign(out, {
								updated: day(row.updated_at),
								content: row.content,
								linked: row.links.map((l) => line(l.kind, need(l.id)))
							});
					} else if (kind === 'event') {
						Object.assign(out, {
							start: row.start_at,
							end: row.end_at,
							location: row.location,
							notes: row.description,
							linked: {
								task: row.task_id ? line('task', need(row.task_id)) : null,
								people: w.people
									.filter((k) => k.links.some((l) => l.id === row.id))
									.map((k) => ({ id: k.id, title: k.name }))
							}
						});
					} else if (kind === 'person') {
						Object.assign(out, {
							summary: row.summary,
							works_at: row.org,
							notes: row.notes,
							linked: row.links.map((l) => line(l.kind, need(l.id)))
						});
					} else if (kind === 'brief') {
						Object.assign(out, {
							date: row.date,
							executive: row.executive,
							priorities: row.priorities.map((pr) => ({
								rank: pr.rank,
								why: pr.why,
								...line('task', need(pr.id))
							})),
							attention: row.attention
						});
					}
					return out;
				}
			},
			{
				name: 'list',
				description:
					'List items of one kind under ANY place: "everything", a project (its sub-projects are included), a goal, a plan, a milestone, a folder, or a person (items linked to them). Every row says where it sits. Filters are optional.',
				inputSchema: S(
					{
						under: str('Id of the place, or "everything"'),
						kind: {
							type: 'string',
							enum: ['task', 'document', 'goal', 'plan', 'milestone', 'event'],
							description: 'What to list'
						},
						state: {
							type: 'string',
							enum: ['open', 'done', 'overdue', 'any'],
							description: 'Tasks only. Default open.'
						},
						assigned_to: str('Tasks only: a person\'s name, or "me"'),
						due_before: str('ISO date'),
						due_after: str('ISO date')
					},
					['under', 'kind']
				),
				run: (a) => {
					const scope = under(a.under);
					let rows = all(scope).filter(([k]) => k === a.kind);
					if (a.kind === 'task') {
						const st = a.state ?? 'open';
						rows = rows.filter(([, r]) =>
							st === 'any'
								? true
								: st === 'done'
									? !ix.isOpen(r)
									: st === 'overdue'
										? ix.isOverdue(r)
										: ix.isOpen(r)
						);
						if (a.assigned_to) {
							const who = a.assigned_to === 'me' ? w.user.name : a.assigned_to;
							rows = rows.filter(([, r]) =>
								r.assignees.some((n) => n.toLowerCase().includes(who.toLowerCase()))
							);
						}
					}
					const dateOf = (r) => day(r.due_at ?? r.start_at ?? r.target_date);
					if (a.due_before)
						rows = rows.filter(([, r]) => dateOf(r) && dateOf(r) <= a.due_before);
					if (a.due_after)
						rows = rows.filter(([, r]) => dateOf(r) && dateOf(r) >= a.due_after);
					rows.sort((x, y) =>
						String(dateOf(x[1]) ?? '9').localeCompare(String(dateOf(y[1]) ?? '9'))
					);
					return {
						under: scope.kind === 'everything' ? 'everything' : titleOf(scope.row),
						kind: a.kind,
						total: rows.length,
						items: rows.slice(0, 40).map(([k, r]) => line(k, r))
					};
				}
			},
			{
				name: 'find',
				description:
					'Search by words under ANY place: "everything" (default), a project (its sub-projects are included), a folder, a goal. Searches titles and document text, plus project and people names. Every hit says what kind it is and where it sits.',
				inputSchema: S(
					{
						query: str('Keywords'),
						under: str('Id of the place to search under. Default "everything".')
					},
					['query']
				),
				run: (a) => {
					const scope = under(a.under ?? 'everything');
					const pool = all(scope).map(([k, r]) => [
						k,
						r,
						k === 'document' ? docText(r) : `${titleOf(r)} ${r.description ?? ''}`
					]);
					if (scope.kind === 'everything') {
						for (const p of w.projects)
							pool.push(['project', p, `${p.name} ${p.description}`]);
						for (const k of w.people)
							pool.push(['person', k, `${k.name} ${k.org ?? ''} ${k.summary}`]);
					}
					const out = pool
						.map(([k, r, text]) => [
							score(a.query, text) + score(a.query, titleOf(r)),
							k,
							r
						])
						.filter(([n]) => n > 0)
						.sort((x, y) => y[0] - x[0])
						.slice(0, 10);
					return {
						under: scope.kind === 'everything' ? 'everything' : titleOf(scope.row),
						hits: out.map(([, k, r]) => ({
							...line(k, r),
							...(k === 'document' ? { snippet: r.content.slice(0, 160) } : {})
						}))
					};
				}
			},
			{
				name: 'calendar',
				description:
					'Events in a date range for ANY place: "everything" (the whole calendar, default), a project (its sub-projects are included), or a person. Each event says its project and linked task.',
				inputSchema: S(
					{
						from: str('ISO date'),
						to: str('ISO date'),
						under: str('Id of the place. Default "everything".')
					},
					['from', 'to']
				),
				run: (a) => {
					const scope = under(a.under ?? 'everything');
					const rows = w.events
						.filter(
							(e) => day(e.start_at) >= day(a.from) && day(e.start_at) <= day(a.to)
						)
						.filter((e) =>
							scope.kind === 'everything'
								? true
								: scope.kind === 'person'
									? scope.filter('event', e)
									: scope.projectIds.includes(e.project_id)
						);
					return {
						under: scope.kind === 'everything' ? 'everything' : titleOf(scope.row),
						events: rows
							.sort((x, y) => x.start_at.localeCompare(y.start_at))
							.map((e) => ({
								...line('event', e),
								...(e.location ? { location: e.location } : {})
							}))
					};
				}
			}
		];
	}
}
