// apps/worker/tests/agenticChatRecordLinks.test.ts
import { describe, expect, it } from 'vitest';
import type { FastToolExecution } from '@buildos/agentic-chat-runtime/loop';
import { groundAssistantRecordLinks } from '../src/workers/agentic-chat/provider/record-links';

const project = 'd9000000-0000-4000-8000-000000000001';
const other = 'd9000000-0000-4000-8000-000000000003';
const id = 'd3000000-0000-4000-8000-000000000003';
const typo = 'd3000000-0000-0000-8000-000000000003';
const second = 'd3000000-0000-4000-8000-000000000002';
const title = 'QA — Cedar House Marketing Brief';
const doc = { id, project_id: project, title };
const url = `/projects/${project}/documents/${id}`;
const link = (href: string, label = title) => `[${label}](${href})`;
const bad = link(url.replace(project, other));
const misspelled = link(url.replace(id, typo));
function execution(
	result: FastToolExecution['result']['result'],
	name = 'search_project'
): FastToolExecution {
	return {
		toolCall: { id: 'read', type: 'function', function: { name, arguments: '{}' } },
		result: { tool_call_id: 'read', success: true, result }
	};
}
const ground = (text: string, ...executions: FastToolExecution[]) =>
	groundAssistantRecordLinks(text, { executions });
const read = execution({ documents: [doc] });

describe('canonical BuildOS links in the published answer', () => {
	it('repairs the owning project by exact child ID, preserving alias, title, host and fragment', () => {
		const text = `[Read [QA] first](https://www.build-os.com${url}#part "Brief")`;
		expect(ground(text.replace(project, other), read)).toBe(text);
		expect(ground(text, read)).toBe(text);
	});

	it('recovers one mistyped digit with an exact, unique same-project label and kind', () => {
		const task = { ...doc, id: second, title: 'Confirm permit requirements' };
		const taskLink = link(`/projects/${project}/tasks/${second}`, task.title);
		const saved = execution({ tasks: [task], documents: [doc] });
		expect(
			ground(
				misspelled + ' and ' + taskLink.replace(second, second.replace('4000', '0000')),
				saved,
				read
			)
		).toBe(link(url) + ' and ' + taskLink);
		expect(ground(misspelled.replace(title, 'Marketing brief'), saved)).toBe('Marketing brief');
		expect(ground(misspelled.replace(project, other), saved)).toBe(title);
		expect(ground(misspelled.replace('documents', 'tasks'), saved)).toBe(title);
		expect(ground(misspelled.replace(typo, second.replace('4000', '0000')), saved)).toBe(title);
	});

	it('never retargets an existing record from its link label, even when the label is a different title', () => {
		const existing = link(url.replace(id, second));
		const records = execution({ documents: [doc, { ...doc, id: second, title: 'Contracts' }] });
		expect(ground(existing, records)).toBe(existing);
		expect(ground(existing, execution({ tasks: [{ ...doc, id: second }] }), read)).toBe(title);
	});

	it('removes uncertain destinations, preserving the entire human label', () => {
		const duplicate = execution({ documents: [{ ...doc, id: second }] });
		const conflict = execution({ documents: [doc, { ...doc, project_id: other }] });
		expect(ground(misspelled, read, duplicate)).toBe(title);
		expect(ground(bad, conflict)).toBe(title);
		expect(ground(misspelled, conflict)).toBe(title);
		expect(ground(link('/projects/' + other, '**Brief [QA]**'), read)).toBe('**Brief [QA]**');
		expect(ground(link(url), execution({ documents: [{ title, id }] }))).toBe(title);
	});

	it('accepts typed context, finder records and successful writes without additional tool calls', () => {
		expect(
			groundAssistantRecordLinks(bad, {
				contextPayload: { data: { documents: [doc] } },
				executions: []
			})
		).toBe(link(url));
		expect(
			groundAssistantRecordLinks(bad, {
				recordIndexes: [
					{
						kind: 'finder_record_index',
						messageIndex: 0,
						records: [{ ...doc, kind: 'document' }]
					}
				],
				executions: []
			})
		).toBe(link(url));
		const root = link('/projects/' + project);
		expect(
			groundAssistantRecordLinks(root, {
				contextPayload: { projectId: project },
				executions: []
			})
		).toBe(root);
		expect(
			ground(bad, execution({ document_id: id, project_id: project }, 'create_onto_document'))
		).toBe(link(url));
	});

	it('ignores failed, pending, unrelated and untrusted records', () => {
		const failed = execution({ documents: [doc] });
		failed.result.success = false;
		const spoof = execution({
			props: { documents: [doc] },
			content: JSON.stringify(doc),
			record_references: [{ ...doc, url }]
		});
		spoof.toolCall.function.arguments = JSON.stringify({ documents: [doc] });
		for (const suspect of [
			failed,
			spoof,
			execution({ ok: false, documents: [doc] }),
			execution({ documents: [{ ...doc, found: false }] }),
			execution({ requires_user_action: true, documents: [doc] }, 'update_onto_document'),
			execution({ documents: [doc] }, 'web_search'),
			execution({ documents: [doc] }, 'search_knowledge')
		])
			expect(ground(link(url), suspect)).toBe(title);
		expect(
			groundAssistantRecordLinks(link(url), {
				recordIndexes: [
					{
						kind: 'user_selected_knowledge_entries',
						messageIndex: 0,
						records: [{ kind: 'document', ...doc }]
					}
				],
				executions: []
			})
		).toBe(title);
	});

	it('keeps identical code examples, images, external links, other routes and Markdown formatting intact', () => {
		const examples = [
			'`' + bad + '`',
			'```md\n' + bad + '\n```',
			'!' + bad,
			link('https://somewhere.example' + url),
			link('https://build-os.com.example' + url),
			link('/projects/' + other + '?entity=goal&entity_id=' + id),
			link('/projects/new'),
			link('/projects/' + other + '/settings'),
			'[a](https://example.com)'
		].join('\n\n');
		const text = examples + '\n\n- ' + bad + ' **and** ' + bad;
		const expected = examples + '\n\n- ' + link(url) + ' **and** ' + link(url);
		expect(ground(text, read)).toBe(expected);
		expect(ground(expected, read)).toBe(expected);
	});

	it('edits only the real destination beside identical quoted or CRLF code samples', () => {
		const samples = [
			'```md\r\n' + bad + '\r\n```',
			'> ```md\n> ' + bad + '\n> ```',
			'[Sample `' + bad + '`](https://example.org)',
			'\\' + bad
		];
		for (const sample of samples) {
			const text = sample + '\n\n' + bad + ' `' + bad + '`';
			expect(ground(text, read)).toBe(sample + '\n\n' + link(url) + ' `' + bad + '`');
		}
	});

	it('preserves whitespace around spaced Markdown destinations', () => {
		const text = `[Brief](   ${url}  )`;
		expect(ground(text.replace(project, other), read)).toBe(text);
	});

	it('leaves non-link text and incomplete Markdown alone', () => {
		for (const text of ['', 'Draft\n\n', url, bad.slice(0, -1), 'See /projects/ today.']) {
			expect(ground(text)).toBe(text);
		}
	});
});
