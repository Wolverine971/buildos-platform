// apps/web/src/lib/services/agentic-chat-v2/tool-surface-size-report.test.ts
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
	TURN_CONTRACT_TOOL_DEFINITION,
	getGatewaySurfaceForContextType,
	getGatewaySurfaceForProfile
} from '@buildos/agentic-chat-runtime/catalog';
import {
	buildCanonicalToolSurfaceSizeReports,
	buildGatewayProfileToolSurfaceSizeReports,
	buildSkillToolBundleSizeReports,
	buildToolSurfaceSizeReport,
	formatToolSurfaceSizeMatrix,
	formatToolSurfaceSizeReport
} from './tool-surface-size-report';

afterEach(() => {
	vi.unstubAllEnvs();
});

describe('tool surface size report', () => {
	it('measures the current tool payload by tool and total provider definition size', () => {
		vi.stubEnv('LIBRI_INTEGRATION_ENABLED', 'false');

		const tools = getGatewaySurfaceForContextType('project');
		const report = buildToolSurfaceSizeReport({
			profile: 'current_request',
			contextType: 'project',
			tools
		});

		expect(report.profile).toBe('current_request');
		expect(report.contextType).toBe('project');
		expect(report.toolCount).toBe(tools.length);
		expect(report.totalChars).toBeGreaterThan(0);
		expect(report.estimatedTokens).toBeGreaterThan(0);
		expect(report.tools[0]?.chars).toBeGreaterThanOrEqual(report.tools.at(-1)?.chars ?? 0);
		expect(report.tools.map((tool) => tool.name)).not.toContain('declare_turn_contract');
		expect(report.tools.map((tool) => tool.name)).not.toContain('skill_load');
	});

	it('formats a context/profile matrix for comparing canonical surfaces', () => {
		vi.stubEnv('LIBRI_INTEGRATION_ENABLED', 'false');

		const reports = buildCanonicalToolSurfaceSizeReports([
			'global',
			'project',
			'project_create'
		]);
		const matrix = formatToolSurfaceSizeMatrix(reports).join('\n');
		const projectReport = reports.find((report) => report.contextType === 'project');

		expect(matrix).toContain('profile | context | tools | chars | est_tokens');
		expect(matrix).toContain('canonical_gateway | global |');
		expect(matrix).toContain('canonical_gateway | project |');
		expect(projectReport?.toolCount).toBeGreaterThan(0);
		expect(formatToolSurfaceSizeReport(projectReport!, { maxTools: 3 }).join('\n')).toContain(
			'... '
		);
	});

	it('keeps the largest preloaded provider tool definitions under budget', () => {
		vi.stubEnv('LIBRI_INTEGRATION_ENABLED', 'false');

		const projectCreate = buildToolSurfaceSizeReport({
			profile: 'project_create',
			contextType: 'project_create',
			tools: getGatewaySurfaceForProfile('project_create')
		});
		const project = buildToolSurfaceSizeReport({
			profile: 'project',
			contextType: 'project',
			tools: getGatewaySurfaceForProfile('project')
		});

		const createProject = projectCreate.tools.find(
			(tool) => tool.name === 'create_onto_project'
		);
		const createTask = project.tools.find((tool) => tool.name === 'create_onto_task');

		// 2026-04-18: budget bumped from 5000 → 5500 after adding `kind` enum
		// constraints to relationship endpoints (regression bc05e6ac fix).
		// 2026-06-26: budget bumped from 5500 → 6200. create_onto_project now spells
		// out the valid `state_key` values (planning/active/paused/completed/cancelled)
		// and the distinct `props.facets.stage` lifecycle values
		// (discovery/planning/execution/launch/maintenance/complete), plus explicit
		// guidance never to confuse the two. This is deliberate creation guidance for
		// weaker routed models, not description-bloat. Serializes to ~5772 chars; 6200
		// keeps ~428 chars of headroom.
		// 2026-11-29 (build requests): project.props gained build_request, the flag the
		// model sets when a signup asks BuildOS to make the thing itself, and the
		// description names it. Measured 6,360 chars; 6,500 keeps ~140 of headroom.
		expect(createProject?.chars).toBeLessThanOrEqual(6500);
		// 2026-09-08 (F28): declare_read_only_turn was retired from the acting
		// surface, leaving three controls plus the shell and its child creates.
		expect(projectCreate.toolCount).toBe(4);
		// 2026-09-04: budget bumped 2500 → 2750 (measured 2,671). create_onto_task
		// now names the five UI priority labels instead of "1 is highest, 5
		// lowest" (told only the endpoints, a model writes 1 for "high" and the
		// task renders as "P1 Critical"), points `props` at the
		// duration_minutes convention (the estimate was being written into the
		// description as prose), and says a prerequisite is a relationship rather
		// than description text. +426 chars of deliberate creation guidance for
		// weak routed models, same class as the create_onto_project bump above.
		// 2026-09-05: ef4ad9a10 added the typed, nonnegative duration_minutes
		// schema (+147 chars, 2,671 -> 2,818), not more description copy.
		// 2026-09-10: work-mode taxonomy and explicit calendar opt-in guidance
		// add 238 chars (2,818 -> 3,056). Keep 44 chars of headroom; the full
		// surface caps below still hold without increasing their budgets.
		// 2026-09-12: explicit task-creation evidence and recurrence guidance added
		// 156 chars (3,056 -> 3,212). Keep a tight 38-char attribution margin.
		// 2026-09-21 (3a407d688, tasker 92 change B, gated): one type_key policy
		// ("set it only when the user states or clearly implies the work mode")
		// added 119 chars (3,212 -> 3,331). Same tight margin.
		// 2026-10-06 (44b4325ba, Tables): the typed `table_row` parameter that
		// anchors a follow-up task to its table row added 226 chars (3,331 ->
		// 3,557). Schema for a new capability, not description copy; the full
		// surface caps still hold. Same 38-char margin.
		expect(createTask?.chars).toBeLessThanOrEqual(3595);
	});

	// 2026-12-05 (reach reads, behind AGENTIC_CHAT_REACH_TOOLS_ENABLED, default off): with the
	// flag on, a project chat carries three more schemas: open_item (506 chars), list_items
	// (699) and the cross-project search it did not have before. Each reach schema stays
	// under 700 chars. The flag-off surface, measured by every other test here, is unchanged.
	it('keeps the two reach schemas small and adds only them when the flag is on', () => {
		vi.stubEnv('LIBRI_INTEGRATION_ENABLED', 'false');

		for (const profile of ['global', 'project'] as const) {
			const off = buildToolSurfaceSizeReport({
				profile,
				contextType: profile,
				tools: getGatewaySurfaceForProfile(profile)
			});
			const on = buildToolSurfaceSizeReport({
				profile,
				contextType: profile,
				tools: getGatewaySurfaceForProfile(profile, { reachTools: true })
			});
			const offNames = new Set(off.tools.map((tool) => tool.name));
			const added = on.tools.filter((tool) => !offNames.has(tool.name));

			expect(off.tools.map((tool) => tool.name)).not.toContain('open_item');
			expect(off.tools.map((tool) => tool.name)).not.toContain('list_items');
			expect(added.map((tool) => tool.name).sort()).toEqual(
				profile === 'project'
					? ['list_items', 'open_item', 'search_all_projects']
					: ['list_items', 'open_item']
			);
			// Nothing else changed size, so the growth is exactly the added schemas
			// (plus one separating comma each in the serialized list).
			expect(on.totalChars - off.totalChars).toBe(
				added.reduce((sum, tool) => sum + tool.chars, 0) + added.length
			);
			expect(on.tools.find((tool) => tool.name === 'open_item')?.chars).toBeLessThanOrEqual(
				700
			);
			expect(on.tools.find((tool) => tool.name === 'list_items')?.chars).toBeLessThanOrEqual(
				700
			);
		}
	});

	it('retains the reviewed estimate and relationship capabilities behind the size budgets', () => {
		const tools = getGatewaySurfaceForProfile('project');
		const names = tools.map((tool) => tool.function?.name);
		expect(names).toContain('get_onto_document_details');
		expect(names).toContain('link_onto_entities');
		for (const name of ['create_onto_task', 'update_onto_task']) {
			const tool = tools.find((candidate) => candidate.function?.name === name);
			expect(tool?.function?.parameters.properties.props).toMatchObject({
				type: 'object',
				properties: { duration_minutes: { type: 'number', minimum: 0 } }
			});
			expect(tool?.function?.parameters.properties.calendar_sync).toMatchObject({
				default: 'none',
				enum: ['auto', 'none']
			});
		}
		// The batch reviewer's request_expectation reuses the contract outcome schema.
		expect(TURN_CONTRACT_TOOL_DEFINITION.function.parameters.properties.outcomes).toMatchObject(
			{
				type: 'array',
				items: {
					properties: {
						src_label: {
							type: ['string', 'null'],
							pattern: '^[a-z0-9][a-z0-9_-]{0,39}$'
						},
						dst_label: {
							type: ['string', 'null'],
							pattern: '^[a-z0-9][a-z0-9_-]{0,39}$'
						}
					}
				}
			}
		);
	});

	it('keeps deterministic preloaded profiles below target payload sizes', () => {
		vi.stubEnv('LIBRI_INTEGRATION_ENABLED', 'false');

		const reports = buildGatewayProfileToolSurfaceSizeReports([
			'global',
			'project',
			'project_create'
		]);
		const global = reports.find((report) => report.profile === 'global');
		const project = reports.find((report) => report.profile === 'project');
		const projectCreate = reports.find((report) => report.profile === 'project_create');

		// RE-BASELINED 2026-09-04 for the three stable surfaces (one-engine stage
		// S6). The nine profiles this replaces were partly selected by regex over
		// the user's message; a stable surface has to carry, on every turn, the
		// capabilities that used to be materialized only when a pattern matched.
		// Measured, caps at measured + ~5%:
		//   global         26 tools / 30,464 chars (was global_basic 15 / 11,760)
		//   project        33 tools / 37,331 chars (was project_write_document
		//                  20 / 21,030)
		//   project_create  7 tools / 14,516 chars (unchanged members; this is
		//                  the old project_create_minimal, renamed)
		// What global gained over global_basic: create/update/move_onto_task,
		// delegate_task (3,116), web_search + web_visit (2,873), and the five
		// calendar tools (6,373). What project gained over project_write_document:
		// the same, plus get_project_calendar / set_project_calendar, minus the
		// two cross-project searches. This is a deliberate token spend: the
		// alternative is a turn that cannot reach a capability, because the worker
		// surface is immutable once the turn is admitted.
		// Bumped 2026-09-04: 32,000 → 40,000. Measured 37,995 after mounting
		// create_onto_project on the global surface (+6,028 for the catalog
		// definition; the worker's reviewed rewrite the model actually sees is
		// ~2.2k) plus the control-tool and schedule-field description work. A
		// General Chat "create a project" turn was a dead turn before this.
		// RE-BASELINED 2026-09-18 (planning layer + Jev tool selection): 31 reviewed
		// tools joined both surfaces (goals, plans, milestones, risks, project edits,
		// tags, task docs, unlink, typed searches). Measured global 51 tools / 55,333,
		// project 62 / 63,047. This is now the catalog Jev chooses from, not what
		// every pass carries: the worker sends the opening pass only the schemas Jev
		// selects (~18.5k chars on average across the 90-run live eval in
		// docs/research/jev-tool-selection-2026-09-18). Caps at measured + ~5%.
		// RE-BASELINED 2026-10-04 (Tables tool suite): the two table reads
		// (get_onto_table_details, read_table_rows; 2,461 chars) joined global.
		// Measured 54 tools / 59,770 chars. Cap at measured + ~1%.
		// RE-BASELINED 2026-10-17 tasker 122: proposal tools. propose_project_parent
		// and propose_project_combine joined global only; each returns a card the
		// user clicks, and Jev mounts them only on nest/combine turns. Measured 54 →
		// 56 tools, 60,013 → 61,498 chars (+1,485). Cap at measured + ~1%.
		// RE-BASELINED 2026-10-17 (pipeline audit S8, one-call document reads):
		// read_document_section gained anchors[] + offset (+121); the
		// get_onto_document_details (-103) and get_document_outline (-108)
		// descriptions now point at the one-call path. Measured 56 tools, 61,498 →
		// 61,408 chars (-90). Cap at measured + ~0.2%.
		// RE-BASELINED 2026-10-23 (Workspace): create_onto_document joined global so a
		// save that fits no project can land in the user's Workspace (global chat
		// could not create a document at all), and the two create descriptions name
		// the Workspace. Measured 56 → 57 tools, 63,223 chars (the definition itself
		// is ~1.8k). Jev still mounts it only on document turns. Cap at measured +
		// ~0.3%.
		// RE-BASELINED 2026-10-23 (tasker 146, Workspace chat): list_workspace_suggestions,
		// propose_workspace_filing and propose_workspace_project joined global only (the
		// open suggestions for loose items and two cards; only the user's click files or
		// creates). get_workspace_overview's description now says the Workspace is listed
		// apart (-6). Measured 57 → 60 tools, 63,223 → 65,158 chars (+1,935). Jev mounts
		// the cards only on file/start-a-project turns. Cap at measured + ~0.3%.
		// RE-BASELINED 2026-11-16 (tasker 160, personal knowledge graph): search_knowledge,
		// get_knowledge_entity, query_knowledge, record_knowledge and enrich_knowledge joined
		// both surfaces; the kind/predicate enums carry the vocabulary (descriptions and
		// per-field limits trimmed first). Measured 60 -> 65 tools, 65,158 -> 71,619 chars
		// (+6,461). Jev mounts them only on people/company/channel/video turns. Cap at
		// measured + ~0.3%.
		// RE-BASELINED 2026-11-18 (tasker 168, knowledge in shared projects):
		// get_project_knowledge_lens and request_knowledge_access joined both surfaces
		// (other members' entries on a project's names, labelled by who shared them, and
		// the ask; agents never grant). Measured 65 -> 67 tools, 71,619 -> 73,098 chars
		// (+1,479). Jev mounts them only on such turns. Cap at measured + ~0.3%.
		// RE-BASELINED 2026-11-21 (tasker 166, find connections): query_knowledge gained
		// people filters (company, title, industry, place, in_records, related_to,
		// bridge_to) and group_by, so "who do I know at / in / doing …" is one structured
		// call instead of a guess; no new tool. Descriptions trimmed first (-442).
		// Measured 67 tools, 73,098 -> 74,506 chars (+1,408). Cap at measured + ~0.3%.
		// RE-BASELINED 2026-11-22 (guided search): find_in_knowledge (people in the graph
		// judged against each part of the ask, with what is missing) and explore_knowledge
		// (one hop of web search that saves what it finds and returns it to pick from)
		// joined. Descriptions trimmed first (-493). Measured 67 -> 69 tools, 74,506 ->
		// 78,087 chars (+3,581). Jev mounts them only on turns about finding people,
		// companies or places, or a message sent about selected entries. Cap at measured
		// + ~0.3%.
		// RE-BASELINED 2026-11-22 (guided search, any kind): find_in_knowledge takes kinds
		// (companies, channels, places…; people still the default) and four more details to
		// report; explore_knowledge can bring back channels and its query hint says how a
		// person search differs from a company one. Measured 78,087 -> 78,578 chars (+491).
		// Cap at measured + ~0.3%.
		// RE-BASELINED 2026-11-29 (build requests): create_onto_project's build_request
		// flag (see the per-tool note above). No new tool. Measured 78,578 -> 78,910
		// chars (+332). Cap at measured + ~0.3%.
		// RE-BASELINED 2026-12-02 (tasker 174, organizations filed under organizations):
		// query_knowledge gained where.connected_to (everyone tied to an organization or to
		// anything filed under it, by any tie), and the "was part of" link (member_of) joined
		// the three predicate lists (+197 chars together). No new tool. Measured 79,295 chars
		// global and 89,122 project; the rest of the move from 78,910 is drift since the last
		// note. Cap at measured + ~0.3%. The project cap below still holds.
		process.stderr.write(
			`WEB tool surface: global=${global?.totalChars} project=${project?.totalChars} project_create=${projectCreate?.totalChars}\n`
		);
		// RE-BASELINED 2026-12-03 (move to another project): propose_move_to_project joined
		// both surfaces. A project chat asked to move a folder into another project and had
		// only the in-project move (session 73d19f44); the card is the cross-project path.
		// Description trimmed first. Measured 80,233 chars. Cap at measured + ~0.3%.
		expect(global?.totalChars).toBeLessThanOrEqual(80_470);
		// Reviewed 2026-09-05 against the previous signed snapshot: +838 for
		// contract reference/null handling, +321 for typed task estimates, +396
		// for get_onto_document_details, +1,190 for link_onto_entities. These
		// committed capabilities explain all 2,745 chars (38,833 -> 41,578).
		// Do not remove capabilities to fit the old surface or relax other caps.
		// 2026-09-23: surgical document edits add edits and section_edits to
		// update_onto_document. Measured 67,096 chars; retain about 5% headroom.
		// RE-BASELINED 2026-10-04 (Tables tool suite): the five table tools (7,452
		// chars: two reads, create_onto_table, update_onto_table,
		// update_onto_table_rows) joined. Measured 72 tools / 75,937 chars. Cap at
		// measured + ~1%.
		// RE-BASELINED 2026-10-17 (pipeline audit S8): the same document-read
		// schema changes plus list_onto_documents (-94). Measured 72 tools, 76,180
		// → 75,996 chars (-184). Cap at measured + ~0.2%.
		// RE-BASELINED 2026-11-16 (tasker 160): the five knowledge graph tools joined the
		// project surface too (the graph is the user's own, not a project). Measured
		// 75,774 -> 82,235 chars (+6,461). Cap at measured + ~0.3%.
		// RE-BASELINED 2026-11-18 (tasker 168): get_project_knowledge_lens and
		// request_knowledge_access joined the project surface too. Measured 82,235 ->
		// 83,714 chars (+1,479). Cap at measured + ~0.3%.
		// RE-BASELINED 2026-11-21 (tasker 166): query_knowledge's people filters and
		// group_by (see the global note above). Measured 83,714 -> 85,122 chars (+1,408).
		// Cap at measured + ~0.3%.
		// RE-BASELINED 2026-11-22 (guided search): find_in_knowledge and explore_knowledge
		// joined the project surface too (see the global note above). Measured 85,122 ->
		// 88,703 chars (+3,581). Cap at measured + ~0.3%.
		// RE-BASELINED 2026-11-22 (guided search, any kind): see the global note above.
		// Measured 88,703 -> 89,194 chars (+491). Cap at measured + ~0.3%.
		// RE-BASELINED 2026-12-03 (rearrange documents): propose_document_tree joined the
		// project surface (one approve-first call for new folders plus every move, instead
		// of one move per document), and get_document_tree gained detail / document_ids /
		// root_document_id (headings without opening documents). Descriptions trimmed first.
		// Measured 89,194 -> 91,568 chars (+2,374). Cap at measured + ~0.3%.
		// RE-BASELINED 2026-12-03 (scheduled jobs): delegate_task's optional schedule
		// (once / daily / weekly). No new tool; descriptions trimmed first. Measured
		// 91,568 -> 92,238 chars (+670). Cap at measured + ~0.3%.
		// RE-BASELINED 2026-12-03 (changes to several documents): propose_document_changes
		// joined the project surface (one approve-first call that drafts each document on
		// its own, instead of the chat model reading and rewriting them all in one reply),
		// and update_onto_document's edits / section_edits now say how to cut a whole
		// section. Descriptions trimmed first. Measured 92,238 -> 94,646 chars (+2,408).
		// Cap at measured + ~0.3%.
		// RE-BASELINED 2026-12-03 (move to another project): propose_move_to_project, and
		// move_document_in_tree now says it cannot leave its project. Measured 94,646 ->
		// 95,763 chars (+1,117). Cap at measured + ~0.3%.
		// RE-BASELINED 2026-12-16 (artifacts): draft_artifact is always on the project surface
		// (DJ: on by default, no switch). Description trimmed first. Measured 95,763 ->
		// 97,467 chars (+1,704). Cap at measured + ~0.3%.
		expect(project?.totalChars).toBeLessThanOrEqual(97_760);
		// Bumped 2026-09-04: 15,250 → 15,700. Measured 15,458 — +426 from the
		// create_onto_task description work noted above, and +516 already present
		// on this branch from the control-tool descriptions (declare_turn_contract).
		// Same reviewed changes: +838 contract, +147 task = 16,443 chars;
		// the project-create surface still has exactly the same seven tools.
		expect(projectCreate?.totalChars).toBeLessThanOrEqual(16_600);
	});

	it('reports complete skill bundles and fails closed on unresolved related ops', () => {
		vi.stubEnv('LIBRI_INTEGRATION_ENABLED', 'false');

		const reports = buildSkillToolBundleSizeReports();
		const calendar = reports.find((report) => report.skillId === 'calendar_management');
		const plan = reports.find((report) => report.skillId === 'plan_management');

		expect(reports.flatMap((report) => report.unresolvedOps)).toEqual([]);
		expect(calendar).toMatchObject({
			relatedOpCount: 7,
			resolvedToolCount: 7
		});
		expect(calendar?.materializedToolNames).toContain('delete_calendar_event');
		// 2026-09-04: the project surface already carries the whole calendar
		// bundle, so loading the skill adds no schema at all; global is missing
		// only the two project-calendar binding tools.
		expect(calendar?.incrementalByProfile.project).toMatchObject({ toolCount: 0 });
		expect(calendar?.incrementalByProfile.global).toMatchObject({
			toolCount: 2,
			toolNames: ['get_project_calendar', 'set_project_calendar']
		});
		expect(calendar?.incrementalByProfile.project_create).toMatchObject({ toolCount: 7 });
		// 2026-09-12: the same reviewed task-schema guidance moves the complete
		// plan bundle to 4,577 estimated tokens. Retain 23 tokens of headroom.
		// 2026-09-21: the tasker 92 type_key policy moves it to 4,620.
		// 2026-09-30: archived:true on update_onto_task/update_onto_goal (archive
		// without completing) moves it to 4,678.
		expect(plan?.estimatedTokens).toBeLessThanOrEqual(4_700);
		expect(Math.max(...reports.map((report) => report.estimatedTokens))).toBeLessThanOrEqual(
			4_700
		);
	});
});
