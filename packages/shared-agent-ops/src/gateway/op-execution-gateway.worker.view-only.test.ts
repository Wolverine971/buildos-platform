// packages/shared-agent-ops/src/gateway/op-execution-gateway.worker.view-only.test.ts
import { describe, expect, it } from 'vitest';
import { VIEWER_CANNOT_WRITE } from './op-execution-gateway.access';
import { inAppViewOnlyRefusal } from './op-execution-gateway.worker';

describe('inAppViewOnlyRefusal', () => {
	it('gives in-app chat a refusal that does not point at a field it never receives', () => {
		const refusal = inAppViewOnlyRefusal({
			code: 'FORBIDDEN',
			message:
				'Write access is not available for this project. Show the user details.access_needed.say_to_user; it says who can allow it and how.',
			details: {
				reason: VIEWER_CANNOT_WRITE,
				project_id: 'p-1',
				project_name: 'Launch Alpha'
			}
		});
		expect(refusal.code).toBe('FORBIDDEN');
		expect(refusal.message).toContain('view-only access to "Launch Alpha"');
		expect(refusal.message).toContain('retrying will not help');
		expect(refusal.message).not.toContain('access_needed');
		expect(refusal.details).toMatchObject({ reason: VIEWER_CANNOT_WRITE, project_id: 'p-1' });
	});

	it('leaves every other refusal exactly as it was', () => {
		const other = {
			code: 'NOT_FOUND',
			message: 'Task not found',
			details: { reason: 'missing' }
		};
		expect(inAppViewOnlyRefusal(other)).toEqual(other);
		expect(inAppViewOnlyRefusal({ code: 'INTERNAL', message: 'boom' })).toEqual({
			code: 'INTERNAL',
			message: 'boom',
			details: undefined
		});
	});
});
