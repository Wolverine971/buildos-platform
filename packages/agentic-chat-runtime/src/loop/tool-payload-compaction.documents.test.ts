// packages/agentic-chat-runtime/src/loop/tool-payload-compaction.documents.test.ts
//
// What the model is shown for a document tree or a document list.
// The failure this guards against happened twice in production on 2026-12-02: the server
// returned a complete 42-document tree, the model was shown the first few branches, and it
// proposed a reorganization around "only two real folders" when there were four.
import { describe, expect, it } from 'vitest';
import type { ChatToolCall, ChatToolResult } from '@buildos/shared-types';
import { buildToolPayloadForModel } from './tool-payload-compaction';

const call = (name: string): ChatToolCall => ({
	id: `call:${name}`,
	type: 'function',
	function: { name, arguments: '{}' }
});
const result = (value: unknown): ChatToolResult => ({
	tool_call_id: 'call:test',
	success: true,
	result: value
});
const shown = (name: string, value: unknown) =>
	buildToolPayloadForModel(call(name), result(value), () => ({ args: {} })) as Record<
		string,
		any
	>;

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

type Spec = { title: string; children?: Spec[] };

/** Builds the bare payload the chat worker's get_document_tree returns. */
function treePayload(specs: Spec[], extra: Record<string, unknown> = {}) {
	let next = 0;
	const documents: Record<string, any> = {};
	const build = (list: Spec[]): any[] =>
		list.map((spec, order) => {
			const id = uuid((next += 1));
			documents[id] = {
				id,
				title: spec.title,
				type_key: 'document.default',
				state_key: 'ready',
				created_at: '2026-12-02T15:36:12-05:00',
				updated_at: '2026-12-02T15:36:12-05:00',
				description: `What ${spec.title} covers, in a sentence long enough to be realistic for a stored summary.`,
				has_content: true
			};
			const children = build(spec.children ?? []);
			return {
				id,
				order,
				title: spec.title,
				description: documents[id].description,
				is_public: false,
				public_slug: null,
				public_status: 'not_public',
				public_url_path: null,
				...(children.length ? { children } : {})
			};
		});
	const root = build(specs);
	return {
		payload: {
			message: `Document tree loaded with ${next} nodes. All documents are organized in the tree.`,
			unlinked: [],
			documents,
			structure: { root, version: 92 },
			...extra
		},
		documents,
		count: next
	};
}

// The shape of the project from the production chats: 42 documents, four folders, one nested.
const realisticProject = (): Spec[] => [
	{ title: 'Shared with sub-projects' },
	{ title: 'START HERE' },
	{
		title: 'Marketing & Email',
		children: [
			{ title: 'Launch emails' },
			{ title: 'Content strategy' },
			{ title: 'SEO tracker' }
		]
	},
	{
		title: 'Instructors',
		children: Array.from({ length: 17 }, (_, i) => ({ title: `Instructor document ${i + 1}` }))
	},
	{
		title: 'Content Brainstorm',
		children: [
			{ title: 'Site page outline' },
			{ title: 'Webinars' },
			{
				title: 'Instagram ideas',
				children: Array.from({ length: 7 }, (_, i) => ({ title: `Video idea ${i + 1}` }))
			}
		]
	},
	{ title: 'Course Schedule', children: [{ title: 'Course Closing Strategy' }] },
	{ title: 'Thinking log' },
	{ title: 'Gear order forms' },
	{ title: 'App features' },
	{ title: 'Work update' },
	{ title: '2027 Class Schedule' }
];

describe('get_document_tree, as the model sees it', () => {
	it('shows every one of 42 documents with its id, nested under its folder', () => {
		const { payload, documents, count } = treePayload(realisticProject());
		expect(count).toBe(42);
		expect(JSON.stringify(payload).length).toBeGreaterThan(15000); // far over the old 6K cut

		const view = shown('get_document_tree', payload);
		const outline: string = view.outline;

		for (const doc of Object.values(documents)) {
			expect(outline, doc.title).toContain(`- ${doc.title} [${doc.id}]`);
		}
		expect(view.counts).toEqual({ documents: 42, top_level: 11, unlinked: 0 });
		expect(view.tree_version).toBe(92);
		expect(view.notes).toBeUndefined(); // nothing was hidden or collapsed
		expect(JSON.stringify(view).length).toBeLessThanOrEqual(24000);
	});

	it('makes folders readable: children are indented under their parent, deepest included', () => {
		const { payload } = treePayload(realisticProject());
		const lines: string[] = shown('get_document_tree', payload).outline.split('\n');
		const at = (title: string) => lines.findIndex((line) => line.includes(`- ${title} [`));
		const indent = (title: string) => lines[at(title)]?.search(/\S/);

		expect(indent('Content Brainstorm')).toBe(0);
		expect(indent('Webinars')).toBe(2);
		expect(indent('Instagram ideas')).toBe(2);
		expect(indent('Video idea 7')).toBe(4);
		expect(indent('Course Closing Strategy')).toBe(2);
		// Order is the tree's order: the four real folders are all there, in place.
		expect(at('Marketing & Email')).toBeLessThan(at('Instructors'));
		expect(at('Instructors')).toBeLessThan(at('Content Brainstorm'));
		expect(at('Content Brainstorm')).toBeLessThan(at('Course Schedule'));
	});

	it('reads the wrapped gateway shape the same way', () => {
		const { payload, documents } = treePayload(realisticProject());
		const view = shown('get_document_tree', {
			op: 'onto.document.tree.get',
			ok: true,
			result: payload,
			meta: { request_id: 'r1' }
		});
		expect(view.op).toBe('onto.document.tree.get');
		for (const doc of Object.values(documents)) {
			expect(view.result.outline).toContain(`[${doc.id}]`);
		}
	});

	it('includes descriptions when asked and there is room', () => {
		const { payload } = treePayload(realisticProject());
		const outline: string = shown('get_document_tree', payload).outline;
		expect(outline).toContain('about: What Webinars covers');
	});

	it('shows non-default types, and leaves the default type off', () => {
		const { payload, documents } = treePayload([
			{ title: 'Call notes' },
			{ title: 'Plain doc' }
		]);
		Object.values(documents)[0].type_key = 'document.notes.meeting_notes';
		const outline: string = shown('get_document_tree', payload).outline;
		expect(outline).toContain(`- Call notes [${uuid(1)}] (notes.meeting_notes)`);
		expect(outline).toContain(`- Plain doc [${uuid(2)}]\n`);
	});

	it("skeleton detail shows each document's headings and section sizes", () => {
		const { payload } = treePayload([{ title: 'Portraits guide' }, { title: 'SEO tracker' }]);
		const view = shown('get_document_tree', {
			...payload,
			detail: 'skeleton',
			skeletons: {
				[uuid(1)]: [
					[2, 'Published portraits', 64],
					[2, 'Photographing a new instructor', 11],
					[3, 'When', 141],
					[3, 'Who shoots it', 130]
				],
				[uuid(2)]: [[2, 'Follow-up rhythm', 103]]
			}
		});
		expect(view.detail).toBe('skeleton');
		expect(view.outline).toContain('## Photographing a new instructor (11w)');
		expect(view.outline).toContain('### Who shoots it (130w)');
		expect(view.outline).toContain('## Follow-up rhythm (103w)');
	});

	it('gives up headings, then descriptions, before it hides a single document', () => {
		// 150 documents with long skeletons cannot fit with headings.
		const specs: Spec[] = Array.from({ length: 10 }, (_, f) => ({
			title: `Folder ${f + 1}`,
			children: Array.from({ length: 14 }, (_, d) => ({
				title: `Document ${f + 1}.${d + 1} with a fairly long title`
			}))
		}));
		const { payload, documents } = treePayload(specs);
		const skeletons = Object.fromEntries(
			Object.keys(documents).map((id) => [
				id,
				Array.from({ length: 12 }, (_, h) => [2, `Section ${h + 1} of this document`, 120])
			])
		);
		const view = shown('get_document_tree', { ...payload, detail: 'skeleton', skeletons });

		for (const doc of Object.values(documents)) expect(view.outline).toContain(`[${doc.id}]`);
		expect(view.outline).not.toContain('not listed');
		expect(JSON.stringify(view).length).toBeLessThanOrEqual(24000);
		expect(view.detail).toBe('titles');
		expect(view.notes?.[0]).toContain('Headings were left out to fit');
	});

	it('a tree too big for titles collapses the deepest folders to a count and says how to read them', () => {
		const specs: Spec[] = Array.from({ length: 12 }, (_, f) => ({
			title: `Area ${f + 1}`,
			children: Array.from({ length: 6 }, (_, g) => ({
				title: `Group ${f + 1}.${g + 1}`,
				children: Array.from({ length: 8 }, (_, d) => ({
					title: `Document ${f + 1}.${g + 1}.${d + 1}`
				}))
			}))
		}));
		const { payload, count } = treePayload(specs);
		expect(count).toBe(12 + 72 + 576);
		const view = shown('get_document_tree', payload);

		expect(JSON.stringify(view).length).toBeLessThanOrEqual(24000);
		expect(view.counts.documents).toBe(660); // the true total is always stated
		expect(view.outline).toContain('- Area 12 [');
		expect(view.outline).toContain('- Group 12.6 [');
		expect(view.outline).toContain('(folder: 8 inside, not listed)');
		expect(view.notes?.join(' ')).toContain(
			'576 documents sit inside folders marked "not listed"'
		);
		expect(view.notes?.join(' ')).toContain('root_document_id');
	});

	it('lists unlinked documents by id and title', () => {
		const { payload } = treePayload([{ title: 'Only doc' }]);
		const view = shown('get_document_tree', {
			...payload,
			unlinked: [{ id: uuid(99), title: 'Loose draft' }]
		});
		expect(view.unlinked).toEqual([{ id: uuid(99), title: 'Loose draft' }]);
		expect(view.counts.unlinked).toBe(1);
	});
});

describe('list_onto_documents and search_onto_documents, as the model sees them', () => {
	const listPayload = (count: number) => ({
		total: count + 10,
		message: `Found ${count} ontology documents.`,
		documents: Array.from({ length: count }, (_, i) => ({
			id: uuid(i + 1),
			project_id: uuid(900),
			title: `Document ${i + 1}`,
			type_key: 'document.default',
			state_key: i % 2 ? 'ready' : 'draft',
			created_at: '2026-12-02T15:36:12-05:00',
			updated_at: '2026-12-02T15:36:12-05:00',
			description: `A stored summary for document ${i + 1} that runs to roughly two hundred characters, which is what the real ones look like when an agent wrote them after reading the body of the document in full.`,
			content_length: null,
			markdown_outline: null
		}))
	});

	it('shows all 50 rows of a full page instead of the first handful', () => {
		const view = shown('list_onto_documents', listPayload(50));
		expect(view.documents).toHaveLength(50);
		expect(view.documents.map((doc: any) => doc.id)).toEqual(
			Array.from({ length: 50 }, (_, i) => uuid(i + 1))
		);
		expect(view.total).toBe(60);
		expect(view.documents_truncated).toBeUndefined();
		// record_references is navigation metadata the wrapper adds outside the content budget.
		const { record_references: _references, ...content } = view;
		expect(JSON.stringify(content).length).toBeLessThanOrEqual(12000);
	});

	it('keeps a description on every row when the page is small', () => {
		const view = shown('search_onto_documents', listPayload(12));
		expect(view.documents).toHaveLength(12);
		expect(view.documents[0].description_preview).toContain('A stored summary for document 1');
	});

	it('does not send empty outline and length slots', () => {
		// The model receives JSON, so compare what survives serialization.
		const view = JSON.parse(JSON.stringify(shown('list_onto_documents', listPayload(3))));
		expect(view.documents[0]).not.toHaveProperty('markdown_outline');
		expect(view.documents[0]).not.toHaveProperty('content_length');
	});

	it('reads the wrapped gateway shape the same way', () => {
		const view = shown('list_onto_documents', {
			op: 'onto.document.list',
			ok: true,
			result: listPayload(50)
		});
		expect(view.result.documents).toHaveLength(50);
	});
});
