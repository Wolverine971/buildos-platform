// apps/web/src/lib/constants/brand.test.ts
import { expect, it } from 'vitest';
import { publicStartCta, START_PROJECT_CTA } from './brand';

it('starts registration for visitors and opens the workspace for existing accounts', () => {
	expect(publicStartCta('/about')).toEqual({ href: '/auth/register', label: START_PROJECT_CTA });
	expect(publicStartCta('/about', true)).toEqual({ href: '/', label: 'Open workspace' });
});

it('keeps the original invite when registration begins in the guest navigation', () => {
	expect(publicStartCta('/join/team-token')).toEqual({
		href: '/auth/register?redirect=%2Fjoin%2Fteam-token',
		label: 'Create account to join'
	});
});
