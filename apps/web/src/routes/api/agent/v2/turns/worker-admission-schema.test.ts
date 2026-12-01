// apps/web/src/routes/api/agent/v2/turns/worker-admission-schema.test.ts
import { describe, expect, it } from 'vitest';
import { workerAdmissionRequestSchema } from './worker-admission-schema';
import { parseJsonRequest } from '$lib/utils/request-validation';

const tasks = Array.from({ length: 200 }, (_, i) => ({
	id: `da000000-0000-4000-8000-${String(i).padStart(12, '0')}`,
	name: `Task ${i}`,
	description: 'D'.repeat(140)
}));
// What an open tab from before server-side continuity may still send: the
// 2026-10-16 Cadre packet was 35,671 characters and blocked the next message.
const oversizedClientPacket = {
	summary: 'Reviewed the inventory.',
	context_type: 'global',
	data_accessed: ['list_onto_tasks'],
	timestamp: '2026-10-16T20:46:33.791692+00:00',
	entities: { tasks, task_ids: tasks.map(({ id }) => id) }
};
const body = (lastTurnContext?: unknown) => ({
	clientTurnId: 'client',
	streamRunId: 'stream',
	message: 'Continue the research.',
	context: { type: 'global', entityId: null, projectId: null },
	...(lastTurnContext === undefined ? {} : { lastTurnContext })
});

describe('worker admission ignores client-carried continuity', () => {
	it('admits a message carrying an oversized legacy packet and drops the packet', async () => {
		expect(JSON.stringify(oversizedClientPacket).length).toBeGreaterThan(32 * 1024);
		const parsed = await parseJsonRequest(
			new Request('http://localhost/api/agent/v2/turns', {
				method: 'POST',
				body: JSON.stringify(body(oversizedClientPacket))
			}),
			workerAdmissionRequestSchema,
			{ invalidBodyMessage: 'Invalid worker turn request' }
		);
		expect(parsed.ok).toBe(true);
		if (!parsed.ok) throw new Error('Expected the follow-up to be admitted');
		expect(parsed.data.message).toBe('Continue the research.');
		expect(parsed.data.lastTurnContext).toBeUndefined();
	});

	it('drops any shape of client packet, and admits requests without one', () => {
		for (const value of [null, [], 'text', { summary: 'x'.repeat(40_000) }]) {
			const parsed = workerAdmissionRequestSchema.safeParse(body(value));
			expect(parsed.success).toBe(true);
			expect(parsed.success && parsed.data.lastTurnContext).toBeUndefined();
		}
		expect(workerAdmissionRequestSchema.safeParse(body()).success).toBe(true);
	});

	it('still validates the actual user message', () => {
		expect(
			workerAdmissionRequestSchema.safeParse({
				...body(oversizedClientPacket),
				message: 'x'.repeat(100_001)
			}).success
		).toBe(false);
	});
});

describe('a chat about one knowledge entry', () => {
	const ENTRY = 'F307321B-17EB-4CED-B40C-AD946953D245';

	it('accepts only an entry id, lower-cased, and defaults to no focus', () => {
		const focused = workerAdmissionRequestSchema.safeParse({
			...body(),
			knowledgeFocus: { entityId: ENTRY }
		});
		expect(focused.success && focused.data.knowledgeFocus).toEqual({
			entityId: ENTRY.toLowerCase()
		});
		const plain = workerAdmissionRequestSchema.safeParse(body());
		expect(plain.success && plain.data.knowledgeFocus).toBeNull();
	});

	it('refuses a name or kind from the browser, and anything that is not an entry id', () => {
		for (const knowledgeFocus of [
			{ entityId: ENTRY, name: 'Griffin Davis', kind: 'person' },
			{ entityId: 'griffin-davis' },
			{}
		]) {
			expect(
				workerAdmissionRequestSchema.safeParse({ ...body(), knowledgeFocus }).success
			).toBe(false);
		}
	});
});

describe('a message sent about ticked knowledge entries', () => {
	const A = 'F307321B-17EB-4CED-B40C-AD946953D245';
	const B = '0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d';

	it('accepts only entry ids, lower-cased, and defaults to no selection', () => {
		const picked = workerAdmissionRequestSchema.safeParse({
			...body(),
			knowledgeSelection: { entityIds: [A, B] }
		});
		expect(picked.success && picked.data.knowledgeSelection).toEqual({
			entityIds: [A.toLowerCase(), B]
		});
		const plain = workerAdmissionRequestSchema.safeParse(body());
		expect(plain.success && plain.data.knowledgeSelection).toBeNull();
	});

	it('rejects review requests that would discard an explicit knowledge scope', () => {
		for (const scope of [
			{ knowledgeFocus: { entityId: A } },
			{ knowledgeSelection: { entityIds: [A] } }
		]) {
			expect(
				workerAdmissionRequestSchema.safeParse({
					...body(),
					context: { type: 'project', entityId: B, projectId: B },
					reviewIntent: 'project_review',
					...scope
				}).success
			).toBe(false);
		}
	});

	it('refuses names from the browser, an empty pick, non-ids, and more than twelve', () => {
		const thirteen = Array.from(
			{ length: 13 },
			(_, i) => `${String(i).padStart(8, '0')}-0000-4000-8000-000000000000`
		);
		for (const knowledgeSelection of [
			{ entityIds: [A], names: ['Tenable'] },
			{ entityIds: [] },
			{ entityIds: ['tenable'] },
			{ entityIds: thirteen },
			{}
		]) {
			expect(
				workerAdmissionRequestSchema.safeParse({ ...body(), knowledgeSelection }).success
			).toBe(false);
		}
	});
});
