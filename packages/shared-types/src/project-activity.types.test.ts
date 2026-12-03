// packages/shared-types/src/project-activity.types.test.ts
import { describe, expect, it } from 'vitest';
import { archiveChangeBetween, projectLogChange } from './project-activity.types';

describe('archiveChangeBetween', () => {
	it('names an archive and a restore from archived_at flipping', () => {
		expect(archiveChangeBetween({ archived_at: null }, { archived_at: '2026-12-03' })).toBe(
			'archived'
		);
		expect(archiveChangeBetween({ archived_at: '2026-12-03' }, { archived_at: null })).toBe(
			'restored'
		);
	});

	it('says nothing when archived_at did not change or was not recorded', () => {
		expect(archiveChangeBetween({ archived_at: null }, { archived_at: null })).toBeNull();
		expect(archiveChangeBetween({ title: 'a' }, { title: 'b' })).toBeNull();
		expect(archiveChangeBetween(null, { archived_at: '2026-12-03' })).toBeNull();
	});
});

describe('projectLogChange', () => {
	it('reads the archive marker, whatever the row action', () => {
		expect(
			projectLogChange({ action: 'updated', after_data: { archive_change: 'archived' } })
		).toBe('archived');
		expect(
			projectLogChange({ action: 'deleted', after_data: { archive_change: 'archived' } })
		).toBe('archived');
		expect(
			projectLogChange({ action: 'updated', after_data: { archive_change: 'restored' } })
		).toBe('restored');
	});

	it('falls back to the row action', () => {
		expect(projectLogChange({ action: 'deleted', after_data: null })).toBe('deleted');
		expect(
			projectLogChange({ action: 'updated', after_data: { archive_change: 'oops' } })
		).toBe('updated');
		expect(projectLogChange({ action: 'created' })).toBe('created');
	});
});
