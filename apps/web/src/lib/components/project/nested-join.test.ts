// apps/web/src/lib/components/project/nested-join.test.ts
import { describe, expect, it } from 'vitest';
import { joinRequestOutcome, lockedRowStatus, readNestedJoinState } from './nested-join';

describe('nested join words (tasker 177)', () => {
	it('tells the person what happened for each answer', () => {
		expect(joinRequestOutcome('sent', 'DJ')).toEqual({
			request: 'pending',
			tone: 'success',
			message: 'Request sent to DJ. You’ll get an email when they let you in.'
		});
		expect(joinRequestOutcome('already_pending', 'DJ').request).toBe('pending');
		expect(joinRequestOutcome('declined_recently', null)).toMatchObject({
			request: 'declined',
			message: 'The owner said no for now. You can ask again in a week.'
		});
		expect(joinRequestOutcome('rate_limited', 'DJ').request).toBeNull();
		expect(joinRequestOutcome('not_found', 'DJ').tone).toBe('error');
	});

	it('says where a locked row stands', () => {
		expect(lockedRowStatus(null, 'DJ')).toBe('You’re not in this one');
		expect(lockedRowStatus('pending', 'DJ')).toBe('Requested. Waiting on DJ.');
		expect(lockedRowStatus('declined', 'DJ')).toBe('DJ said no for now');
	});

	it('reads a locked state and treats anything else as nothing to offer', () => {
		expect(
			readNestedJoinState({
				status: 'locked',
				project_id: 'ops',
				project_name: 'Content Ops',
				parent_id: 'hub',
				parent_name: 'The Cadre',
				owner_name: 'DJ',
				request: null
			})
		).toEqual({
			status: 'locked',
			project_id: 'ops',
			project_name: 'Content Ops',
			parent_id: 'hub',
			parent_name: 'The Cadre',
			owner_name: 'DJ',
			request: null
		});
		expect(readNestedJoinState({ status: 'none' })).toEqual({ status: 'none' });
		expect(readNestedJoinState({ status: 'locked', project_id: 'ops' })).toEqual({
			status: 'none'
		});
		expect(readNestedJoinState(null)).toEqual({ status: 'none' });
	});
});
