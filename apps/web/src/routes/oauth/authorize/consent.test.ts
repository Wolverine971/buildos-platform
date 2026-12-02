// apps/web/src/routes/oauth/authorize/consent.test.ts
// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/svelte';
import { afterEach, describe, expect, it, vi } from 'vitest';
import Consent from './+page.svelte';

vi.mock('$app/state', () => ({ page: { url: new URL('https://build-os.com/oauth/authorize') } }));
afterEach(cleanup);

function show(scope: string) {
	render(Consent, {
		data: {
			authorization: {
				client_name: 'Claude',
				scope,
				client_id: 'client',
				state: '',
				resource: '',
				redirect_uri: 'https://claude.ai/callback',
				redirect_host: 'claude.ai',
				name_verified: true,
				client_uri: null,
				logo_uri: null,
				response_type: 'code',
				code_challenge: 'test',
				code_challenge_method: 'S256'
			},
			retainedAccess: null,
			userEmail: 'member@example.test',
			projects: [
				{ id: 'own', name: 'My project', description: null, is_shared: false },
				{ id: 'shared', name: 'Team project', description: null, is_shared: true }
			]
		}
	});
}

describe('connector consent', () => {
	it('lets a collaborator approve writes for just the shared project they chose', async () => {
		show('buildos.read buildos.write offline_access');
		expect(
			screen.getByRole('button', { name: 'Approve read-only access' })
		).toBeInTheDocument();
		await fireEvent.click(screen.getByRole('radio', { name: /Read and write/i }));
		await fireEvent.click(screen.getByRole('radio', { name: /Only selected projects/i }));
		const shared = screen.getByRole('checkbox', { name: /Team project.*Shared with you/i });
		expect(shared).not.toBeChecked();
		await fireEvent.click(shared);
		const approve = screen.getByRole('button', { name: 'Approve read and write' });
		const form = new FormData(approve.closest('form')!);
		expect(form.get('scope_mode')).toBe('read_write');
		expect(form.get('project_scope')).toBe('selected');
		expect(form.getAll('project_ids')).toEqual(['shared']);
	});

	it('offers read-only approval when the client only requested reads', () => {
		show('buildos.read offline_access');
		expect(screen.queryByRole('radio', { name: /Read and write/i })).toBeNull();
		expect(
			screen.getByRole('button', { name: 'Approve read-only access' })
		).toBeInTheDocument();
	});
});
