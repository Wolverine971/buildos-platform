// apps/worker/tests/agenticChatWorkerSurfaceBudget.test.ts
//
// Worker-projected tool-surface budget (turn-executor audit 2026-09-02,
// Findings 2 and 9). The web budget test (prompt-size-budget.test.ts) measures
// the artifact as admitted; the worker re-projects it (drops omitted names,
// narrows mutation schemas, attaches scheduling sidecars on write passes) and
// that projection is what the acting model is billed for on every pass. Bytes
// here are `JSON.stringify(tools)` in UTF-8, the exact shape sent to the
// provider. If a cap fails, decide whether the growth is worth it, then bump it
// WITH a dated comment.
import { describe, expect, it } from 'vitest';
import { AGENTIC_CHAT_WORKER_OMITTED_TOOL_NAMES_V1 } from '@buildos/agentic-chat-runtime';
import { buildPendingTurnContractSystemMessage } from '@buildos/agentic-chat-runtime/loop';
import {
	AGENTIC_CHAT_TOTAL_TOOL_VOCABULARY,
	CANCEL_TURN_CONTRACT_TOOL_NAME,
	DECLARE_TURN_CONTRACT_TOOL_NAME,
	type GatewaySurfaceProfileName,
	getGatewaySurfaceForProfile
} from '@buildos/agentic-chat-runtime/catalog';
import type { AgenticChatWorkerExecutionInputV1 } from '../src/workers/agentic-chat/turn/execution-input';
import { ALL_AGENTIC_CHAT_MUTATION_CAPABILITIES_V1 } from '../src/workers/agentic-chat/mutations/tool-catalog';
import {
	buildWorkerToolSurfaceOverride,
	hasSchedulingSidecar,
	productionToolsFor
} from '../src/workers/agentic-chat/provider/tool-surface';

const WORKER_OMITTED = new Set<string>(AGENTIC_CHAT_WORKER_OMITTED_TOOL_NAMES_V1);
const RETIRED_CONTRACT_TOOL_NAMES = new Set([
	DECLARE_TURN_CONTRACT_TOOL_NAME,
	CANCEL_TURN_CONTRACT_TOOL_NAME
]);
const SIDECAR_PROPERTY_NAMES = ['call_ref', 'after'];

/**
 * Mirror web admission (`resolveWorkerPromptTools`): omitted discovery and the
 * retired read-only control never reach the artifact.
 */
function admittedExecutionInputFor(
	profile: GatewaySurfaceProfileName
): AgenticChatWorkerExecutionInputV1 {
	const definitions = getGatewaySurfaceForProfile(profile).filter(
		(tool) => !WORKER_OMITTED.has(tool.function.name)
	);
	return {
		artifact: {
			prepared: {
				toolSurface: {
					version: 1,
					surfaceProfile: profile,
					toolNames: definitions.map((tool) => tool.function.name),
					definitions
				}
			}
		}
	} as unknown as AgenticChatWorkerExecutionInputV1;
}

function bytesOf(tools: readonly unknown[]): number {
	return Buffer.byteLength(JSON.stringify(tools), 'utf8');
}

function measure(profile: GatewaySurfaceProfileName) {
	const input = admittedExecutionInputFor(profile);
	const admitted = productionToolsFor(input, ALL_AGENTIC_CHAT_MUTATION_CAPABILITIES_V1, true);
	// The opening pass sends the whole admitted surface (Jev narrows it at runtime).
	const opening = admitted;
	return {
		input,
		admitted,
		opening,
		admittedBytes: bytesOf(admitted),
		openingBytes: bytesOf(opening)
	};
}

function propertyNames(tool: { function: { parameters: Record<string, unknown> } }): string[] {
	const properties = tool.function.parameters.properties;
	return properties && typeof properties === 'object' ? Object.keys(properties) : [];
}

/** Every `description` string in a definition, including nested property schemas. */
function collectDescriptionText(value: unknown, key?: string): string[] {
	if (Array.isArray(value)) return value.flatMap((item) => collectDescriptionText(item));
	if (value && typeof value === 'object') {
		return Object.entries(value as Record<string, unknown>).flatMap(([childKey, child]) =>
			collectDescriptionText(child, childKey)
		);
	}
	return typeof value === 'string' && key === 'description' ? [value] : [];
}

describe('Agentic Chat worker-projected surface budget', () => {
	it.each(['global', 'project_create'] as const)(
		'keeps the build-request flag available on the %s project creation surface',
		(profile) => {
			const tool = measure(profile).opening.find(
				(tool) => tool.function.name === 'create_onto_project'
			);
			expect(tool?.function.parameters.properties).toMatchObject({
				project: {
					properties: { props: { properties: { build_request: { type: 'boolean' } } } }
				}
			});
		}
	);
	it('keeps the structured source-preservation signal on both document write tools', () => {
		for (const name of ['create_onto_document', 'update_onto_document']) {
			const tool = measure('project').admitted.find((tool) => tool.function.name === name);
			expect(tool?.function.parameters.properties).toMatchObject({
				content_source: { type: 'string', enum: ['user_verbatim'] }
			});
			expect(tool?.function.parameters.required).not.toContain('content_source');
		}
	});
	it('keeps the production opening-pass surfaces under budget', () => {
		const global = measure('global');
		const project = measure('project');
		const projectCreate = measure('project_create');
		process.stderr.write(
			`WORKER global: opening tools=${global.opening.length} bytes=${global.openingBytes} (all passes ${global.admitted.length}/${global.admittedBytes})\n` +
				`WORKER project: opening tools=${project.opening.length} bytes=${project.openingBytes} (all passes ${project.admitted.length}/${project.admittedBytes})\n` +
				`WORKER project_create: opening tools=${projectCreate.opening.length} bytes=${projectCreate.openingBytes} (all passes ${projectCreate.admitted.length}/${projectCreate.admittedBytes})\n`
		);

		// RE-BASELINED 2026-09-04 for the three stable surfaces (one-engine stage
		// S6). The nine profiles this replaces were partly chosen by regex over
		// the user's message; a stable surface carries on every turn what those
		// patterns used to materialize. The growth here is delegate_task, the web
		// pair, move_onto_task and the calendar tools on both surfaces.
		// Previous ratchets, for reference: global_basic 7,810 B opening,
		// project_write_document 18,470 B opening / 21,680 B all passes.
		// Measured on this branch, caps at measured + ~5%:
		//   global         23 tools / 27,317 B (opening == all passes)
		//   project        30 tools / 34,269 B
		//   project_create  6 tools / 11,465 B (members unchanged from the old
		//                  project_create_minimal, which had no cap here)
		// Ratcheted 2026-09-04 (retest remediation): global 28,700 → 32,700.
		// Measured 31,085 B: create_onto_project now rides the global surface
		// (~2.2k B after its dead entities item schema was dropped; a General
		// Chat "create a project" turn was a dead turn before), plus the priority
		// label vocabulary and duration_minutes descriptions on the task tools.
		// 2026-09-10 (harness audit): delegate_task moved from global to project,
		// and the batch lane removed the contract DSL from acting surfaces. Measured
		// after provider projection: global 26,698 B, project 34,502 B and
		// project_create 7,800 B. Caps retain about five percent headroom.
		// 2026-09-12 (workflow prototype): project_create measured 8,212 B after
		// the shared contract additions; retain a tight eight-byte ratchet margin.
		// 2026-09-18 (planning layer + Jev tool selection): 31 reviewed tools
		// joined (goals, plans, milestones, risks, project edits, tags, task docs,
		// unlink, typed searches). Measured global 49 tools / 48,704 B, project
		// 60 tools / 58,212 B. These caps now bound what Jev chooses from and what
		// a Jev fallback or surface repair pays, not the typical pass: on the live
		// eval (docs/research/jev-tool-selection-2026-09-18, 90 runs, 0 misses) the
		// opening pass carried ~18.5k chars on average. Caps keep ~5% headroom.
		// 2026-09-22: the project image tools (update_onto_asset plus the
		// search_onto_assets/get_onto_asset reads) fit under the existing cap
		// after trimming their descriptions: project 64 tools / 61,194 B. No
		// headroom is left; the next project-surface addition must re-baseline.
		// 2026-09-23 (tasker 98 surgical document edits): update_onto_document
		// gained edits/section_edits/allow_large_deletion and get_document_outline
		// gained find, so a one-line change no longer resends a whole document
		// (p02 resent 11K chars and failed). Descriptions trimmed first; measured
		// project 64 tools / 62,523 B. Only passes that select update_onto_document
		// pay it. Re-baselined with a small margin.
		// 2026-09-29 (tasker 112): get_project_cleanup joined the project surface so a
		// "what's out of date?" turn starts from the nightly Project cleanup set (09-29
		// prod: ~18 reads, $0.13, ~40% missed without it). Its description carries the
		// start-here and apply-from-the-card guidance. Measured project 65 tools /
		// 63,134 B (+611 B); Jev mounts it only on turns that need it.
		// 2026-09-30: chat archiving (archived:true on update_onto_task and
		// update_onto_goal, archive_mode on update_onto_document), the shared-document
		// confirm card rule on update_onto_document (project hierarchy: a child chat's
		// edit to a parent's shared doc becomes a card, never a write) and the task
		// mover's dated-task/asset transfer text. Measured project 65 tools /
		// 64,863 B (+1,729 B); only passes that select those tools pay it.
		// 2026-10-04 (Tables tool suite): get_onto_table_details and read_table_rows
		// joined both surfaces; create_onto_table, update_onto_table and
		// update_onto_table_rows joined project (two cell-value/source descriptions
		// trimmed first). Every count and total now comes from read_table_rows, not
		// model arithmetic. Measured global 52 tools / 53,357 B, project 70 tools /
		// 72,326 B (opening == all passes). Jev mounts the table tools only on turns
		// that need them. Caps at measured + ~0.5%.
		// 2026-10-06: create_onto_task gained table_row { table_id, row } so a task
		// made from a row is anchored to it in the same call (it was create + a
		// separate link that never reached the row). Global 53,583 B and project
		// 72,552 B still fit; project_create mounts create_onto_task too and
		// measured 8,426 B (+206 B), re-baselined.
		// 2026-10-17 (tasker 122): update_onto_project says "Not the parent project."
		// and get_field_info is a "curated guide … not a full schema". Global
		// 53,600 B and project 72,569 B still fit; global has ~20 B left.
		// 2026-10-17 tasker 122: proposal tools. propose_project_parent and
		// propose_project_combine joined the global surface only (project chats
		// can't look up the other project). Each returns a card the user clicks;
		// nothing writes in the worker. Measured global 54 tools / 55,085 B
		// (+1,485 B); project unchanged at 72,569 B. Jev mounts them only on
		// nest/combine turns. Cap at measured + ~0.1%.
		// RE-BASELINED 2026-10-17 (pipeline audit S8, one-call document reads):
		// read_document_section gained anchors[] + offset (+121 B); the
		// get_onto_document_details (-103 B), get_document_outline (-108 B) and
		// list_onto_documents (-94 B, project only) descriptions now point at the
		// one-call path instead of outline-then-section. Measured global 54 tools /
		// 54,993 B (-92), project 70 tools / 72,383 B (-186). Caps at measured +
		// ~0.1%; the space given back is not banked for later additions.
		// RE-BASELINED 2026-10-23 (Workspace): create_onto_document joined the global
		// surface so a save that fits no project lands in the user's Workspace
		// (global chat could not create a document at all), and create_onto_document
		// / create_onto_task name the Workspace (+40 B on both surfaces). Measured
		// global 55 tools / 56,764 B; project 70 tools / 72,481 B (+21 B over the old
		// cap, which other description work since 10-17 had already used ~58 B of).
		// Caps at measured + ~0.1%.
		// RE-BASELINED 2026-10-23 (tasker 146, Workspace chat): list_workspace_suggestions,
		// propose_workspace_filing and propose_workspace_project joined the global surface
		// only (suggestions for loose Workspace items, and two cards the user clicks; the
		// worker writes nothing). get_workspace_overview's description got 6 B shorter on
		// both surfaces. Measured global 58 tools / 58,699 B (+1,935); project unchanged
		// in tools, -6 B. Cap at measured + ~0.1%.
		// RE-BASELINED 2026-11-07 (tasker 155, source-quote highlights): the worker
		// adds optional from_quote to each reviewed write so the UI can connect a
		// change to the user's words. Its schema adds 250 B per write: global +4,500 B,
		// project +7,000 B, project_create +750 B. Tool counts are unchanged. Measured
		// global 58 tools / 63,199 B, project 70 / 79,475 B, project_create 4 / 9,203 B.
		// Jev-selected passes pay only for their mounted writes; these caps bound the
		// full fallback surface with ~0.1% headroom (rounded up to the next 10 B).
		// RE-BASELINED 2026-11-13 (chat audit fixes): get_document_outline gained an offset
		// so long outlines can be paged (+~90 B global and project), and the clarification
		// tool's description now says never to ask where a new note, doc or task should live
		// (+~110 B on every surface). Tool counts are unchanged. Measured global 63,412 B,
		// project 79,688 B, project_create 9,327 B. Caps at measured + ~0.1%.
		// RE-BASELINED 2026-11-13 (tool audit): goal and milestone dates now state the
		// task date rule (a bare YYYY-MM-DD is the user's own day), since the worker no
		// longer pre-converts them to UTC (+~200 B global and project, +~40 B
		// project_create); tag_onto_entity names people in mentioned_handles and drops
		// the always-"ping" mode argument (+~90 B); two field notes that contradicted
		// their own schema were corrected (+~30 B). Tool counts are unchanged. Measured
		// global 63,730 B, project 80,006 B, project_create 9,367 B. Caps at measured
		// + ~0.1%.
		// RE-BASELINED 2026-11-16 (tasker 160, personal knowledge graph): search_knowledge,
		// get_knowledge_entity, query_knowledge, record_knowledge and enrich_knowledge
		// joined both surfaces (the graph is the user's own, not a project). The kind and
		// predicate enums carry the vocabulary so no describe tool is needed; descriptions
		// and per-field limits were trimmed first (7.6 KB -> 6.3 KB of definitions). Jev
		// mounts them only on turns about people, companies, channels or videos. Measured
		// global 63 tools / 70,266 B (+6,536), project 75 tools / 86,542 B (+6,536),
		// project_create unchanged. Caps at measured + ~0.1%.
		// RE-BASELINED 2026-11-18 (tasker 168, knowledge in shared projects):
		// get_project_knowledge_lens (what other members' entries hold about a project's names,
		// labelled by who shared it) and request_knowledge_access (ask the owner; never grants)
		// joined both surfaces. Jev mounts them only on such turns. Measured global 65 tools /
		// 71,997 B (+1,731), project 77 tools / 88,273 B (+1,731), project_create unchanged.
		// Caps at measured + ~0.1%.
		// RE-BASELINED 2026-11-21 (tasker 166, find connections): query_knowledge gained
		// people filters (company, title, industry, place, in_records, related_to,
		// bridge_to) and group_by, so "who do I know at / in / doing …" is one structured
		// call; no new tool, descriptions trimmed first. Measured global 73,407 B (+1,410),
		// project 89,683 B (+1,410), project_create unchanged. Caps at measured + ~0.1%.
		// RE-BASELINED 2026-11-22 (guided search): find_in_knowledge (people in the graph
		// judged against the ask's parts, with what is missing) and explore_knowledge (one
		// hop of web search that saves what it finds and returns it to pick from) joined
		// both surfaces; descriptions trimmed first (4.0 KB -> 3.6 KB). Jev mounts them only
		// on turns about finding people, companies or places, or when the user sends a
		// message about entries they selected. Measured global 67 tools / 76,988 B (+3,581),
		// project 79 tools / 93,264 B (+3,581), project_create unchanged. Caps at measured
		// + ~0.1%.
		// RE-BASELINED 2026-11-22 (guided search, any kind): find_in_knowledge takes kinds
		// (companies, channels, places…, people still the default) and four more details to
		// report (website, social, people, industry); explore_knowledge can bring back
		// channels and its query hint says how a person search differs from a company one.
		// Measured global 77,479 B (+491), project 93,755 B (+491). Caps at measured + ~0.1%.
		// RE-BASELINED 2026-11-29 (build requests): create_onto_project's project.props
		// gained build_request (BUILD_REQUEST_FLAG_DESCRIPTION), the flag the model sets
		// when a signup asks BuildOS to make the thing itself, so the reply, reviewer and
		// onboarding receipt can say what BuildOS does instead. No new tool. Measured
		// global 77,829 B (+350), project_create 9,717 B (+~350), project unchanged
		// (create_onto_project is not on it). Caps at measured + ~0.1%.
		// RE-BASELINED 2026-11-29 (PDFs kept as project files): read_onto_asset_pages joined,
		// and search_onto_assets / get_onto_asset now cover PDFs (search gained asset_id to
		// search inside one file). All three moved from the project surface to both
		// surfaces, because a PDF dropped into a chat with no project is kept in the
		// Workspace and a global turn has to read it. Descriptions trimmed first. Measured
		// global 70 tools / 79,355 B (+1,526), project 80 tools / 94,499 B (+744),
		// project_create unchanged. Jev mounts them only on turns about files. Caps at
		// measured + ~0.1%.
		// RE-BASELINED 2026-12-03 (rearrange documents): propose_document_tree joined the
		// project surface (new folders plus every move in one approve-first call), and
		// get_document_tree gained detail / document_ids / root_document_id. Descriptions
		// trimmed first. Measured project 81 tools / 96,058 B (+1,559); global unchanged.
		// Jev mounts the proposal only on turns about organizing or moving documents. Caps
		// at measured + ~0.1%.
		// RE-BASELINED 2026-12-03 (scheduled jobs): delegate_task gained an optional
		// schedule (once / daily / weekly) so chat can save "check this site every Monday
		// and update the doc" or "check back Friday" as a job instead of starting it now.
		// No new tool. Descriptions trimmed first. Measured project 96,930 B (+872);
		// global unchanged (delegate_task is project-only). Caps at measured + ~0.1%.
		// RE-BASELINED 2026-12-03 (changes to several documents): propose_document_changes
		// joined the project surface. One approve-first call names the documents and what
		// each is checked against; each is then drafted in its own small call, instead of
		// the chat model reading and rewriting all of them inside one reply (which saved 3
		// of 12 in session c1f7a305). update_onto_document's edits / section_edits also say
		// how to cut a whole section. Descriptions trimmed first. Measured project 82 tools
		// / 99,442 B (+2,512); global unchanged. Jev mounts it only on turns about document
		// text. Caps at measured + ~0.1%.
		// RE-BASELINED 2026-12-03 (move to another project): propose_move_to_project joined
		// the project surface (session 73d19f44: a project chat had only the in-project move),
		// and move_document_in_tree now says it cannot leave its project. Global stays under
		// its cap. Project measured 100,657 bytes. Cap at measured + ~0.1%.
		expect(global.openingBytes).toBeLessThanOrEqual(79_440);
		expect(project.openingBytes).toBeLessThanOrEqual(100_760);
		expect(project.admittedBytes).toBeLessThanOrEqual(100_760);
		expect(projectCreate.admittedBytes).toBeLessThanOrEqual(9_730);
	});

	it('mounts document reads on the global worker surface', () => {
		const names = measure('global').opening.map((tool) => tool.function.name);
		expect(names).toEqual(
			expect.arrayContaining([
				'get_document_outline',
				'read_document_section',
				'get_onto_document_details'
			])
		);
		expect(names).not.toContain('change_chat_context');
	});
	it('never mounts the contract controls on an ordinary turn while admitting project dependencies', () => {
		for (const profile of ['global', 'project', 'project_create'] as const) {
			const surface = measure(profile);
			for (const name of RETIRED_CONTRACT_TOOL_NAMES) {
				expect(surface.opening.map((tool) => tool.function.name)).not.toContain(name);
				expect(surface.admitted.map((tool) => tool.function.name)).not.toContain(name);
			}
		}
		expect(measure('project').opening.map((tool) => tool.function.name)).toContain(
			'link_onto_entities'
		);
		expect(measure('global').opening.map((tool) => tool.function.name)).not.toContain(
			'link_onto_entities'
		);
	});

	it('mounts the cancel control only on a turn that carries a pending commission', () => {
		// A failed write leaves a commission the terminal trigger clears only on a
		// successful cancel_turn_contract, so the note's turns must offer it.
		const pendingNote = buildPendingTurnContractSystemMessage({
			version: 1,
			contract: {
				version: 1,
				source: 'declared',
				outcomes: [
					{
						id: 'implicit_8',
						action: 'update',
						entityKind: 'document',
						targetIds: ['1cad2618-3188-43ac-98ff-e715a8a8013d'],
						requiredFields: ['edits'],
						minimumSuccessfulEffects: 1
					}
				]
			},
			contextType: 'project',
			projectId: '445dd429-db93-4878-90a9-b3ab1627a9f2',
			originatingTurnRunId: null,
			createdAt: '2026-09-23T19:41:33.910Z',
			finishedReason: 'stop'
		})!;
		const withHistory = (history: unknown[]) => {
			const input = admittedExecutionInputFor('project');
			return {
				...input,
				artifact: { ...input.artifact, history }
			} as unknown as AgenticChatWorkerExecutionInputV1;
		};
		const namesFor = (history: unknown[]) =>
			productionToolsFor(
				withHistory(history),
				ALL_AGENTIC_CHAT_MUTATION_CAPABILITIES_V1,
				true
			).map((tool) => tool.function.name);

		const carried = namesFor([
			{ role: 'user', content: 'Edit the outline', toolCalls: [], toolCallId: null },
			{ role: 'system', content: pendingNote, toolCalls: [], toolCallId: null }
		]);
		expect(carried.filter((name) => name === CANCEL_TURN_CONTRACT_TOOL_NAME)).toHaveLength(1);
		expect(carried).not.toContain(DECLARE_TURN_CONTRACT_TOOL_NAME);

		expect(namesFor([])).not.toContain(CANCEL_TURN_CONTRACT_TOOL_NAME);
		// Only the note itself counts: a user quoting its tag mounts nothing.
		expect(
			namesFor([{ role: 'user', content: pendingNote, toolCalls: [], toolCallId: null }])
		).not.toContain(CANCEL_TURN_CONTRACT_TOOL_NAME);
	});

	it('force-mounts only the clarification control on a shell-only Project Setup artifact', () => {
		// A legacy Project Setup artifact admitted with only create_onto_project
		// gets the clarification control force-mounted, never a contract control.
		const shellDefinitions = getGatewaySurfaceForProfile('project_create').filter(
			(tool) => tool.function.name === 'create_onto_project'
		);
		const legacyInput = {
			artifact: {
				prepared: {
					toolSurface: {
						version: 1,
						surfaceProfile: 'project_create',
						toolNames: ['create_onto_project'],
						definitions: shellDefinitions
					}
				}
			}
		} as unknown as AgenticChatWorkerExecutionInputV1;
		const legacyNames = productionToolsFor(
			legacyInput,
			ALL_AGENTIC_CHAT_MUTATION_CAPABILITIES_V1,
			true
		).map((tool) => tool.function.name);
		expect(legacyNames).toEqual(['create_onto_project', 'request_turn_clarification']);
	});

	// A calendar or daily-brief turn is a global turn now, and every capability
	// those profiles used to carry alone is executable here.
	it('keeps the whole global surface executable, with no capability override', () => {
		const global = measure('global');
		expect(buildWorkerToolSurfaceOverride(global.input, global.opening)).toBeNull();
		const names = global.opening.map((tool) => tool.function.name);
		for (const name of [
			'list_calendar_events',
			'get_calendar_event_details',
			'create_calendar_event',
			'update_calendar_event',
			'delete_calendar_event',
			'web_search',
			'web_visit',
			'move_onto_task'
		]) {
			expect(names, name).toContain(name);
		}
		// AGENTIC_CHAT_HARNESS_AUDIT_2026-09-08 F25: delegate_task needs a focused
		// project, so it rides the project surface only.
		expect(names).not.toContain('delegate_task');
		expect(measure('project').opening.map((tool) => tool.function.name)).toContain(
			'delegate_task'
		);
	});

	it('never attaches scheduling sidecars to the admitted surface', () => {
		const { admitted } = measure('project');
		for (const tool of admitted) {
			expect(propertyNames(tool), tool.function.name).not.toEqual(
				expect.arrayContaining(SIDECAR_PROPERTY_NAMES)
			);
		}
		expect(hasSchedulingSidecar(admitted)).toBe(false);
	});
	it('renders the surface override only for a genuine capability gap', () => {
		// The happy-path opening pass carries every artifact tool, so it has no override.
		const project = measure('project');
		expect(buildWorkerToolSurfaceOverride(project.input, project.opening)).toBeNull();
		const projectCreate = measure('project_create');
		expect(
			buildWorkerToolSurfaceOverride(projectCreate.input, projectCreate.opening)
		).toBeNull();
	});

	it('never lets a worker-projected description advertise a tool outside the same surface', () => {
		const vocabulary = new Set(
			AGENTIC_CHAT_TOTAL_TOOL_VOCABULARY.map((definition) => definition.function.name)
		);
		const violations: string[] = [];
		for (const profile of ['global', 'project', 'project_create'] as const) {
			const { admitted } = measure(profile);
			const mounted = new Set(admitted.map((tool) => tool.function.name));
			for (const tool of admitted) {
				const text = collectDescriptionText(tool).join('\n');
				for (const token of text.match(/[a-z][a-z0-9]*(?:_[a-z0-9]+)+/g) ?? []) {
					if (vocabulary.has(token) && !mounted.has(token)) {
						violations.push(`${profile}: ${tool.function.name} mentions ${token}`);
					}
				}
			}
		}
		expect(violations).toEqual([]);
	});
});
