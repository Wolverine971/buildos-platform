// apps/web/src/routes/api/onto/comments/project-update-notify.test.ts
import { describe, expect, it } from 'vitest';
import { memberWantsProjectActivity, updatePreview } from './project-update-notify';

describe('memberWantsProjectActivity', () => {
	it('defaults on for shared projects and off for solo ones', () => {
		expect(memberWantsProjectActivity({}, 'a1', true)).toBe(true);
		expect(memberWantsProjectActivity(null, 'a1', false)).toBe(false);
	});

	it('honors the project default and a member opt-out', () => {
		const props = {
			notifications: {
				shared_project_activity: {
					enabled_by_default: true,
					member_overrides: { a2: false }
				}
			}
		};
		expect(memberWantsProjectActivity(props, 'a1', true)).toBe(true);
		expect(memberWantsProjectActivity(props, 'a2', true)).toBe(false);
	});
});

describe('updatePreview', () => {
	it('flattens whitespace and trims long updates', () => {
		expect(updatePreview('  Shoot moved\n\nto Friday ')).toBe('Shoot moved to Friday');
		const long = updatePreview('x'.repeat(300));
		expect(long.length).toBe(140);
		expect(long.endsWith('…')).toBe(true);
	});

	it('shows mentions as @names, not markup', () => {
		expect(updatePreview('[[user:2f3a-11|Ana]] can you send the list?')).toBe(
			'@Ana can you send the list?'
		);
	});
});
