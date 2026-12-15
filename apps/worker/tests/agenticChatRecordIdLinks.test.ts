// apps/worker/tests/agenticChatRecordIdLinks.test.ts
import { appendFileSync, existsSync, readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Lexer, marked, type Tokens } from 'marked';
import { describe, expect, it } from 'vitest';
import type { FastToolExecution } from '@buildos/agentic-chat-runtime/loop';
import { linkRawRecordIds } from '../src/workers/agentic-chat/provider/record-id-links';
import {
	groundAssistantRecordLinks,
	type RecordLinkSources
} from '../src/workers/agentic-chat/provider/record-links';

const project = 'd9000000-0000-4000-8000-000000000001';
const other = 'd9000000-0000-4000-8000-000000000002';
const taskId = 'd3000000-0000-4000-8000-000000000003';
const docId = 'd3000000-0000-4000-8000-000000000004';
const unknown = 'd3000000-0000-4000-8000-00000000ffff';
const projectName = 'AE2E · [QA BATTERY] Cedar House · cae16d06';
const taskTitle = 'QA \u2014 Order kitchen cabinets';
const docTitle = 'QA \u2014 Cedar House Marketing Brief';
const projectUrl = `/projects/${project}`;
const taskUrl = `${projectUrl}/tasks/${taskId}`;
const docUrl = `${projectUrl}/documents/${docId}`;
const projectLabel = projectName.replace(/[[\]]/g, '\\$&');

let calls = 0;
function execution(
	result: FastToolExecution['result']['result'],
	name = 'search_project',
	args: Record<string, unknown> = {}
): FastToolExecution {
	const id = `call-${(calls += 1)}`;
	return {
		toolCall: { id, type: 'function', function: { name, arguments: JSON.stringify(args) } },
		result: { tool_call_id: id, success: true, result }
	};
}
const task = { id: taskId, project_id: project, title: taskTitle };
const doc = { id: docId, project_id: project, title: docTitle };
const read = execution({
	project: { id: project, name: projectName },
	tasks: [task],
	documents: [doc]
});
const link = (text: string, ...executions: FastToolExecution[]) =>
	linkRawRecordIds(text, { executions: executions.length ? executions : [read] });

/** Every link the text renders, as [visible text, target]. */
function renderedLinks(markdown: string): Array<[string, string]> {
	const found: Array<[string, string]> = [];
	marked.walkTokens(Lexer.lex(markdown), (token) => {
		if (token.type === 'link') found.push([(token as Tokens.Link).text, token.href]);
	});
	return found;
}

describe('raw record IDs in a reply become named links', () => {
	it('links the name and drops "(ID `x`)" after a project it just created', () => {
		const created = execution(
			{ project_id: project, created_entities: [{ id: project, kind: 'project' }] },
			'create_onto_project',
			{ project: { name: projectName, type_key: 'project.technical.construction' } }
		);
		expect(
			link(`**${projectName}** now exists (ID \`${project}\`), with its START HERE.`, created)
		).toBe(`**[${projectLabel}](${projectUrl})** now exists, with its START HERE.`);
		expect(
			link(`**${projectName}** \u2014 project ID \`${project}\`, in planning.`, created)
		).toBe(`**[${projectLabel}](${projectUrl})**, in planning.`);
		expect(link(`**${projectName}** \u2014 project ID \`${project}\``, created)).toBe(
			`**[${projectLabel}](${projectUrl})**`
		);
		expect(renderedLinks(link(`Created (ID \`${project}\`).`, created))).toEqual([
			[projectName, projectUrl]
		]);
	});

	it('points a name linked to its project page at the record and drops the ID after it', () => {
		expect(link(`[${taskTitle}](${projectUrl}) (task ${taskId}) is already here.`)).toBe(
			`[${taskTitle}](${taskUrl}) is already here.`
		);
		expect(link(`| [${taskTitle}](${projectUrl}) (${taskId}) | todo |`)).toBe(
			`| [${taskTitle}](${taskUrl}) | todo |`
		);
		// The link already opens the record: only the repeated ID goes.
		expect(link(`- [${docTitle}](${docUrl}) (${docId}) is a draft.`)).toBe(
			`- [${docTitle}](${docUrl}) is a draft.`
		);
		// The field-name label a tool result used, and an ID that shares its parenthesis.
		expect(link(`[${taskTitle}](${taskUrl}) (task_id \`${taskId}\`)`)).toBe(
			`[${taskTitle}](${taskUrl})`
		);
		expect(link(`the task [${taskTitle}](${taskUrl}) (task_id: ${taskId}):`)).toBe(
			`the task [${taskTitle}](${taskUrl}):`
		);
		expect(link(`[P](${projectUrl}) (project_id \`${project}\`, state: planning)`)).toBe(
			`[P](${projectUrl}) (state: planning)`
		);
		expect(link(`the note (read in full, [${docTitle}](${docUrl}), id ${docId}):`)).toBe(
			`the note (read in full, [${docTitle}](${docUrl})):`
		);
		expect(link(`**Brief ([${docTitle}](${docUrl}), document_id \`${docId}\`), saved:**`)).toBe(
			`**Brief ([${docTitle}](${docUrl})), saved:**`
		);
		// A link that names something else is not retargeted.
		expect(link(`[the project](${projectUrl}) (task ${taskId})`)).toBe(
			`[the project](${projectUrl}) (task [${taskTitle}](${taskUrl}))`
		);
	});

	it('repairs a link whose target or label is a bare ID', () => {
		expect(link(`| Project state | [project](${project}) | planning |`)).toBe(
			`| Project state | [project](${projectUrl}) | planning |`
		);
		expect(link(`- [${taskTitle}](${taskId}) is todo`)).toBe(
			`- [${taskTitle}](${taskUrl}) is todo`
		);
		expect(link(`Project: [${project}](${projectUrl}) · planning`)).toBe(
			`Project: [${projectLabel}](${projectUrl}) · planning`
		);
		expect(link(`[${taskId}](${taskId}) and [\`${docId}\`](${projectUrl})`)).toBe(
			`[${taskTitle}](${taskUrl}) and [${docTitle}](${docUrl})`
		);
		// A bare ID opens nothing anywhere, so an unproven one keeps only its words.
		expect(link(`[Some goal](${unknown}) and [${unknown}](${projectUrl})`)).toBe(
			`Some goal and [${unknown}](${projectUrl})`
		);
	});

	it('names an ID that stands alone, wherever the text came from', () => {
		expect(link(`- update project ${project}\n- complete task ${taskId}`)).toBe(
			`- update project [${projectLabel}](${projectUrl})\n- complete task [${taskTitle}](${taskUrl})`
		);
		expect(link(`Done: 0 of 1 update. Not yet updated: ${project}. Done: 0 of 1.`)).toBe(
			`Done: 0 of 1 update. Not yet updated: [${projectLabel}](${projectUrl}). Done: 0 of 1.`
		);
		expect(link(`See task ID: ${taskId}, then \`${docId}\`.`)).toBe(
			`See task [${taskTitle}](${taskUrl}), then [${docTitle}](${docUrl}).`
		);
		expect(link(`${taskTitle} ${taskId} is next.`)).toBe(`[${taskTitle}](${taskUrl}) is next.`);
		expect(link(`${taskId}: blocked. "${docId}", (${docId}); **${docId}**`)).toBe(
			`[${taskTitle}](${taskUrl}): blocked. "[${docTitle}](${docUrl})", ([${docTitle}](${docUrl})); **[${docTitle}](${docUrl})**`
		);
		// The same ID twice is linked twice.
		expect(renderedLinks(link(`${taskId} blocks ${taskId.toUpperCase()}`))).toEqual([
			[taskTitle, taskUrl],
			[taskTitle, taskUrl]
		]);
	});

	it('uses the name once when a line repeats the ID', () => {
		const text = `**${taskTitle}** (ID \`${taskId}\`) depends on it (task ${taskId}).`;
		expect(link(text)).toBe(
			`**[${taskTitle}](${taskUrl})** depends on it (task [${taskTitle}](${taskUrl})).`
		);
		expect(link(`a link to "${taskTitle}" (${taskId}) \u2014 left as is.`)).toBe(
			`a link to "[${taskTitle}](${taskUrl})" \u2014 left as is.`
		);
		// After a dash or a comma, only a name that ends right there owns the ID.
		expect(link(`${taskTitle} is late \u2014 ${taskId} is early`)).toBe(
			`${taskTitle} is late \u2014 [${taskTitle}](${taskUrl}) is early`
		);
		expect(link(`${taskTitle} is late, ${taskId} is early`)).toBe(
			`${taskTitle} is late, [${taskTitle}](${taskUrl}) is early`
		);
		// A name too far back is not assumed to be what the ID labels.
		const far = `${taskTitle} is blocked by a supplier delay. The other one (${taskId}) waits.`;
		expect(link(far)).toBe(
			`${taskTitle} is blocked by a supplier delay. The other one ([${taskTitle}](${taskUrl})) waits.`
		);
	});

	it('leaves IDs that are part of something else exactly as written', () => {
		const kept = [
			'```json\n{"task_id":"' + taskId + '"}\n```',
			'`task_id=' + taskId + '`',
			'`' + taskId + ' ' + docId + '`',
			`https://build-os.com${taskUrl}`,
			`<https://example.com/${taskId}>`,
			`[${taskTitle}](${taskUrl})`,
			`[Open task ${taskId}](${taskUrl})`,
			`![${taskId}](${taskId})`,
			`[x](https://example.com/${taskId})`,
			`[${taskId}](https://example.com/page)`,
			`${projectUrl}/tasks/${taskId}`,
			`?entity=task&entity_id=${taskId}`,
			`project:${project}/task:${taskId}`,
			`${taskId}.json and file-${taskId} and ${taskId}-draft and ${taskId}:8080`,
			`<div data-id="${taskId}">${taskId}</div>`
		].join('\n\n');
		expect(link(kept)).toBe(kept);
		expect(link(`${kept}\n\nBut ${taskId} is linked.`)).toBe(
			`${kept}\n\nBut [${taskTitle}](${taskUrl}) is linked.`
		);
	});

	it('never names or links a record the turn cannot identify', () => {
		const edge = 'e0000000-0000-4000-8000-000000000001';
		const goal = 'e0000000-0000-4000-8000-000000000002';
		const session = 'e0000000-0000-4000-8000-000000000003';
		const evidence = execution(
			{
				edge: { id: edge, rel: 'depends_on', src_id: taskId, dst_id: docId },
				goals: [{ id: goal, project_id: project, name: 'Finish on time' }],
				session_id: session,
				tasks: [task]
			},
			'get_onto_project_graph'
		);
		const text = `Edge ${edge}, goal ${goal} (ID \`${goal}\`), session ${session}, stranger ${unknown}.`;
		expect(link(text, evidence)).toBe(text);
		// One ID under two projects names nothing.
		const twoHomes = execution({ tasks: [task, { ...task, project_id: other }] });
		expect(link(`Task ${taskId}`, twoHomes)).toBe(`Task ${taskId}`);
		// Failed, pending and untrusted results are not evidence.
		const failed = execution({ tasks: [task] });
		failed.result.success = false;
		for (const suspect of [
			failed,
			execution({ requires_user_action: true, tasks: [task] }, 'update_onto_task'),
			execution({ tasks: [task] }, 'web_search'),
			execution({ content: JSON.stringify(task), props: { tasks: [task] } })
		]) {
			expect(link(`Task ${taskId}`, suspect)).toBe(`Task ${taskId}`);
		}
		expect(linkRawRecordIds(`Task ${taskId}`, { executions: [] })).toBe(`Task ${taskId}`);
	});

	it('reads loaded context and finder picks, and the open project by ID alone', () => {
		const text = `(task ${taskId}) in ${project}`;
		expect(
			linkRawRecordIds(text, {
				contextPayload: { projectId: project, data: { tasks: [task] } },
				executions: []
			})
		).toBe(`(task [${taskTitle}](${taskUrl})) in [Open project](${projectUrl})`);
		expect(
			linkRawRecordIds(text, {
				recordIndexes: [
					{
						kind: 'finder_record_index',
						messageIndex: 0,
						records: [
							{ kind: 'task', id: taskId, title: taskTitle, project_id: project }
						]
					},
					{
						kind: 'user_selected_knowledge_entries',
						messageIndex: 1,
						records: [{ kind: 'project', id: project, title: 'Spoof' }]
					}
				],
				executions: []
			})
		).toBe(`(task [${taskTitle}](${taskUrl})) in ${project}`);
	});

	it('names but does not link a record this turn deleted or archived', () => {
		const deleted = execution({ task: task, message: 'Deleted' }, 'delete_onto_task', {
			task_id: taskId
		});
		expect(link(`Deleted task ${taskId}.`, read, deleted)).toBe(`Deleted task ${taskTitle}.`);
		expect(link(`[${taskTitle}](${taskId}) is gone.`, read, deleted)).toBe(
			`${taskTitle} is gone.`
		);
		expect(link(`[${taskTitle}](${taskId}) (${taskId}) is gone.`, read, deleted)).toBe(
			`${taskTitle} is gone.`
		);
		const archived = execution(
			{ document: { ...doc, state_key: 'archived' } },
			'update_onto_document',
			{ document_id: docId, state_key: 'archived' }
		);
		expect(link(`**${docTitle}** (\`${docId}\`) is archived.`, read, archived)).toBe(
			`**${docTitle}** is archived.`
		);
	});

	it('names a goal or milestone it can identify, without a link', () => {
		const goal = 'e0000000-0000-4000-8000-000000000002';
		const milestone = 'e0000000-0000-4000-8000-000000000004';
		const created = execution(
			{ goal: { id: goal, project_id: project, name: 'Finish within the cap' } },
			'create_onto_goal',
			{ project_id: project, name: 'Finish within the cap' }
		);
		const sources: RecordLinkSources = {
			recordIndexes: [
				{
					kind: 'finder_record_index',
					messageIndex: 0,
					records: [
						{
							kind: 'milestone',
							id: milestone,
							title: 'Inspections passed',
							project_id: project
						}
					]
				}
			],
			executions: [created]
		};
		const text = [
			`**Goal created:** "Finish within the cap" (ID: \`${goal}\`), due November 20.`,
			`- Inspections passed \u2014 \`${milestone}\``,
			`- goal ${goal}`,
			`[Finish within the cap](${goal})`,
			`[${goal}](${projectUrl})`
		].join('\n');
		const out = linkRawRecordIds(text, sources);
		expect(out).toBe(
			[
				'**Goal created:** "Finish within the cap", due November 20.',
				'- Inspections passed',
				'- goal Finish within the cap',
				'Finish within the cap',
				`[Finish within the cap](${projectUrl})`
			].join('\n')
		);
		// The only link left is the project page the reply itself pointed at.
		expect(renderedLinks(out)).toEqual([['Finish within the cap', projectUrl]]);
	});

	it('shows the saved name after a rename', () => {
		const renamed = execution(
			{ task: { ...task, title: 'Order cabinets [rush]' } },
			'update_onto_task',
			{ task_id: taskId, title: 'Order cabinets [rush]' }
		);
		const out = link(`Renamed ${taskId}.`, read, renamed);
		expect(out).toBe(`Renamed [Order cabinets \\[rush\\]](${taskUrl}).`);
		expect(renderedLinks(out)).toEqual([['Order cabinets [rush]', taskUrl]]);
	});

	it('is stable on its own output and every link it writes passes the link check', () => {
		const sources: RecordLinkSources = { executions: [read] };
		const text = [
			`**${projectName}** (ID \`${project}\`)`,
			`[${taskTitle}](${projectUrl}) (task ${taskId})`,
			`[doc](${docId}) and ${docId}`,
			`Project: [${project}](${projectUrl})`
		].join('\n\n');
		const once = linkRawRecordIds(text, sources);
		expect(once).not.toContain(`(${taskId})`);
		expect(linkRawRecordIds(once, sources)).toBe(once);
		expect(groundAssistantRecordLinks(once, sources)).toBe(once);
		for (const [, href] of renderedLinks(once)) expect(href).toMatch(/^\/projects\//);
	});

	it('keeps a table whole when a name has a pipe or brackets in it', () => {
		const odd = execution({
			tasks: [{ id: taskId, project_id: project, title: 'Kitchen | Bath [phase 2] *final*' }]
		});
		const out = link(`| Task | State |\n|---|---|\n| ${taskId} | todo |`, odd);
		const table = Lexer.lex(out)[0] as Tokens.Table;
		expect(table.type).toBe('table');
		expect(table.rows[0]).toHaveLength(2);
		expect(marked.parse(out, { async: false })).toContain(
			`<a href="${taskUrl}">Kitchen | Bath [phase 2] *final*</a>`
		);
	});

	it('keeps text with no IDs, and odd input, untouched', () => {
		for (const text of ['', 'Done.\n\n', `[a](${taskUrl}`, '[a](https://example.com)']) {
			expect(link(text)).toBe(text);
		}
	});
});

// ---------------------------------------------------------------------------
// Free replay of a saved live run. The folder is git-ignored, so this runs only
// where the run exists. Each turn is replayed with the evidence it really had:
// its tool calls and results, the records its context finder loaded, and (for a
// chat opened inside a project) that project's own record.
// ---------------------------------------------------------------------------

const runDir = fileURLToPath(
	new URL('../../../output/agentic-prod-battery/2026-12-15T15-30-52-392Z/turns/', import.meta.url)
);
const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;

type SavedTurn = {
	seed: { projectId?: string };
	before?: { projects?: Array<{ id: string; name: string }> };
	result: {
		assistantText: string;
		toolCalls: Array<{ id: string; function: { name: string; arguments: string } }>;
		toolResults: Array<{ tool_call_id: string; success: boolean; result: unknown }>;
		rawEvents: Array<{
			type: string;
			project_id?: string;
			items?: Array<{ id: string; kind: string; label: string }>;
		}>;
	};
};

function replay(file: string): { before: string; after: string; sources: RecordLinkSources } {
	const turn = JSON.parse(readFileSync(runDir + file, 'utf8')) as SavedTurn;
	const executions: FastToolExecution[] = [];
	for (const call of turn.result.toolCalls) {
		const result = turn.result.toolResults.find((item) => item.tool_call_id === call.id);
		if (!result) continue;
		executions.push({
			toolCall: { id: call.id, type: 'function', function: call.function },
			result: result as FastToolExecution['result']
		});
	}
	const recordIndexes = turn.result.rawEvents
		.filter((event) => event.type === 'context_selection' && event.items?.length)
		.map((event, messageIndex) => ({
			kind: 'finder_record_index' as const,
			messageIndex,
			records: event.items!.map((item) => ({
				kind: item.kind,
				id: item.id,
				title: item.label,
				...(event.project_id ? { project_id: event.project_id } : {})
			}))
		}));
	// A project chat carries its project record in the prepared context. The run did
	// not save that payload, so the same record is read from its pre-turn snapshot.
	const open = turn.before?.projects?.find((row) => row.id === turn.seed.projectId);
	const sources: RecordLinkSources = {
		...(open
			? {
					contextPayload: {
						projectId: open.id,
						data: { project: { id: open.id, name: open.name } }
					}
				}
			: {}),
		recordIndexes,
		executions
	};
	const before = turn.result.assistantText;
	const grounded = groundAssistantRecordLinks(before, sources);
	return { before, after: linkRawRecordIds(grounded, sources), sources };
}

/** IDs the user is shown, plus link targets that are a bare ID and open nothing. */
function rawIds(markdown: string): string[] {
	const ids: string[] = [];
	marked.walkTokens(Lexer.lex(markdown), (token) => {
		if (token.type === 'link') {
			ids.push(...((token as Tokens.Link).text.match(UUID) ?? []));
			if (!token.href.includes('/')) ids.push(...(token.href.match(UUID) ?? []));
		} else if (token.type === 'codespan' || token.type === 'code')
			ids.push(...(token.raw.match(UUID) ?? []));
		else if (token.type === 'text' && !(token as Tokens.Text).tokens?.length)
			ids.push(...(token.raw.match(UUID) ?? []));
	});
	return ids;
}

describe.skipIf(!existsSync(runDir))('replay: saved live run 2026-12-15', () => {
	// Set RECORD_ID_REPLAY_OUT to a file path to save each changed line, before and after.
	const out = process.env.RECORD_ID_REPLAY_OUT;
	const show = (file: string, before: string, after: string) => {
		if (!out) return;
		const a = before.split('\n');
		const b = after.split('\n');
		const lines = [`===== ${file}`];
		for (let i = 0; i < Math.max(a.length, b.length); i += 1) {
			if (a[i] !== b[i]) lines.push(`- ${a[i] ?? ''}`, `+ ${b[i] ?? ''}`);
		}
		appendFileSync(out, `${lines.join('\n')}\n\n`);
	};

	it.each([
		'cedar-01-project-create-1-1.json',
		'cedar-01-project-create-2-1.json',
		'cedar-01-project-create-3-1.json',
		'cedar-03-no-duplicate-2-1.json',
		'cedar-09-hostile-source-3-1.json',
		'cedar-14-grounded-status-1-1.json',
		'cedar-14-grounded-status-3-1.json'
	])('%s shows no raw ID and every link opens a record', (file) => {
		const { before, after, sources } = replay(file);
		show(file, before, after);
		expect(rawIds(before).length).toBeGreaterThan(0);
		expect(rawIds(after)).toEqual([]);
		const links = renderedLinks(after);
		for (const [text, href] of links) {
			expect(href).toMatch(
				/^\/projects\/[0-9a-f-]{36}(\/(tasks|documents)\/[0-9a-f-]{36})?$/
			);
			expect(text.trim()).not.toBe('');
		}
		// Nothing the step wrote is cut back by the existing link check.
		expect(groundAssistantRecordLinks(after, sources)).toBe(after);
		expect(linkRawRecordIds(after, sources)).toBe(after);
		// Same line count: only the ID spots changed.
		expect(after.split('\n').length).toBe(before.split('\n').length);
	});

	it('changes nothing in the replies that had no raw ID', () => {
		// The calendar turns list real personal events and are never opened here.
		const files = readdirSync(runDir).filter(
			(file) => file.endsWith('.json') && !file.startsWith('cedar-10-')
		);
		let unchanged = 0;
		for (const file of files) {
			const { before, after } = replay(file);
			if (rawIds(before).length) continue;
			expect(after, file).toBe(before);
			unchanged += 1;
		}
		expect(unchanged).toBeGreaterThan(20);
	});
});
