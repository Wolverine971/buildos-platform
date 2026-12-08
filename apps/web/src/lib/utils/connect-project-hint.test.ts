// apps/web/src/lib/utils/connect-project-hint.test.ts
// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import {
	initialProjectSelection,
	readConnectProjectHint,
	writeConnectProjectHint
} from './connect-project-hint';

const ws = { id: 'ws', is_shared: false, is_restricted: false, kind: 'workspace' };
const mine = { id: 'mine', is_shared: false, is_restricted: false };
const theirs = { id: 'theirs', is_shared: true, is_restricted: false };
const other = { id: 'other', is_shared: true, is_restricted: false };

afterEach(() => localStorage.clear());

describe('connect project hint', () => {
	it('round-trips and expires after half an hour', () => {
		writeConnectProjectHint('theirs');
		expect(readConnectProjectHint()).toBe('theirs');
		expect(readConnectProjectHint(Date.now() + 31 * 60 * 1000)).toBeNull();
	});
	it('adds the just-joined project to everything they own', () => {
		expect(initialProjectSelection([ws, mine, theirs, other], 'theirs')).toEqual({
			scope: 'selected',
			ids: ['ws', 'mine', 'theirs'],
			hinted: 'theirs'
		});
	});
	it('starts someone with only shared projects on all of them', () => {
		expect(initialProjectSelection([ws, theirs, other], null)).toEqual({
			scope: 'selected',
			ids: ['ws', 'theirs', 'other'],
			hinted: null
		});
	});
	it('leaves restricted owned and shared projects unchecked, including the hinted project', () => {
		const locked = { ...mine, is_restricted: true };
		const lockedShared = { ...theirs, is_restricted: true };
		expect(initialProjectSelection([ws, locked, theirs], 'theirs').ids).toEqual([
			'ws',
			'theirs'
		]);
		expect(initialProjectSelection([ws, lockedShared, other], null).ids).toEqual([
			'ws',
			'other'
		]);
		expect(initialProjectSelection([ws, lockedShared], 'theirs')).toEqual({
			scope: 'selected',
			ids: ['ws'],
			hinted: null
		});
	});
	it('keeps "All my projects" for owners, and ignores a hint for a project they own', () => {
		expect(initialProjectSelection([ws, mine, theirs], null).scope).toBe('all_unrestricted');
		expect(initialProjectSelection([mine, theirs], null).scope).toBe('all_unrestricted');
		expect(initialProjectSelection([ws, mine], 'mine').scope).toBe('all_unrestricted');
	});
});
