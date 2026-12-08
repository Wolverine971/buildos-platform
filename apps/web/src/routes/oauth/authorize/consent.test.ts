// apps/web/src/routes/oauth/authorize/consent.test.ts
// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/svelte';
import { afterEach, describe, expect, it, vi } from 'vitest';
import Consent from './+page.svelte';
import type { ActionData } from './$types';
import { FakeDb } from '$lib/server/agent-call/cross-user-isolation.test-helpers';
import * as adminClient from '$lib/supabase/admin';

vi.mock('$app/state', () => ({ page: { url: new URL('https://build-os.com/oauth/authorize') } }));
afterEach(() => {
	cleanup();
	vi.restoreAllMocks();
	localStorage.clear();
});

function show(scope: string, form?: ActionData) {
	render(Consent, {
		form,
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
				{
					id: 'own',
					name: 'My project',
					description: null,
					is_shared: false,
					is_restricted: false
				},
				{
					id: 'shared',
					name: 'Team project',
					description: null,
					is_shared: true,
					is_restricted: false
				},
				{
					id: 'locked',
					name: 'Private project',
					description: null,
					is_shared: false,
					is_restricted: true
				}
			]
		}
	});
}

describe('connector consent', () => {
	it('lets the person explicitly include a restricted project during guided setup', async () => {
		localStorage.setItem(
			'buildos:connect-project-hint',
			JSON.stringify({ projectId: 'shared', at: Date.now() })
		);
		show('buildos.read');
		const locked = screen.getByRole('checkbox', { name: /Private project.*Restricted/ });
		expect(locked).not.toBeChecked();
		await fireEvent.click(locked);
		const approve = screen.getByRole('button', { name: 'Approve read-only access' });
		expect(new FormData(approve.closest('form')!).getAll('project_ids')).toContain('locked');
	});
	it('restores the submitted permissions and only still-visible selected projects after an error', async () => {
		const scope = 'buildos.read buildos.write';
		show(scope);
		await fireEvent.click(screen.getByRole('radio', { name: /Read and write/i }));
		await fireEvent.click(screen.getByRole('checkbox', { name: /Create or import a table/i }));
		await fireEvent.click(screen.getByRole('radio', { name: /Only selected projects/i }));
		await fireEvent.click(screen.getByRole('checkbox', { name: /My project/i }));
		const form = screen
			.getByRole('button', { name: 'Approve read and write' })
			.closest('form')!;
		const payload = new FormData(form);
		payload.set('decision', 'approve');
		payload.append('project_ids', 'project-no-longer-visible');
		vi.spyOn(adminClient, 'createAdminSupabaseClient').mockReturnValue(new FakeDb() as never);
		const { actions } = await import('./+page.server');
		const url = new URL(form.action);
		const result = await actions.authorize!({
			url,
			request: new Request(url, { method: 'POST', body: payload }),
			locals: { safeGetSession: async () => ({ user: { id: 'member' } }) }
		} as unknown as Parameters<NonNullable<typeof actions.authorize>>[0]);
		expect(result).toMatchObject({
			status: 400,
			data: { choices: { projectScope: 'selected', allowTableCreate: true } }
		});
		if (!result || !('data' in result)) throw new Error('Expected failed consent');
		cleanup();
		// A setup hint must never override a selection the person already submitted.
		localStorage.setItem(
			'buildos:connect-project-hint',
			JSON.stringify({ projectId: 'shared', at: Date.now() })
		);
		show(scope, result.data);
		const retry = screen
			.getByRole('button', { name: 'Approve read and write' })
			.closest('form')!;
		const retryData = new FormData(retry);
		expect(retryData.get('scope_mode')).toBe('read_write');
		expect(retryData.get('allow_table_create')).toBe('on');
		expect(retryData.get('project_scope')).toBe('selected');
		expect(retryData.getAll('project_ids')).toEqual(['own']);
	});

	it('requires an explicit write choice when the client did not request read-only access', async () => {
		show('buildos.write offline_access');
		expect(screen.queryByRole('radio', { name: /Read only/i })).toBeNull();
		const write = screen.getByRole('radio', { name: /Read and write/i });
		const approve = screen.getByRole('button', { name: 'Approve read and write' });
		const form = approve.closest('form')!;
		expect(write).not.toBeChecked();
		expect(form.checkValidity()).toBe(false);
		expect(screen.getByRole('button', { name: 'Deny' })).toHaveAttribute('formnovalidate');
		await fireEvent.click(write);
		expect(form.checkValidity()).toBe(true);
		expect(new FormData(form).get('scope_mode')).toBe('read_write');
	});
	it('keeps the authorization request through a form error or an expired sign-in', async () => {
		show('buildos.read offline_access');
		const form = screen
			.getByRole('button', { name: 'Approve read-only access' })
			.closest('form')!;
		const action = new URL(
			form.getAttribute('action')!,
			'https://build-os.com/oauth/authorize'
		);
		const data = new FormData(form);
		for (const key of [
			'client_id',
			'redirect_uri',
			'resource',
			'scope',
			'code_challenge',
			'code_challenge_method'
		]) {
			expect(action.searchParams.get(key)).toBe(data.get(key));
		}
		// A tab opened before this release still posts to the original bare named action.
		const oldAction = new URL('https://build-os.com/oauth/authorize?/authorize');
		const { actions } = await import('./+page.server');
		const event = {
			request: new Request(oldAction, { method: 'POST', body: data }),
			url: oldAction,
			locals: { safeGetSession: async () => ({ user: null }) }
		} as unknown as Parameters<NonNullable<typeof actions.authorize>>[0];
		const resume = new URL('/oauth/authorize', action.origin);
		for (const [key, value] of action.searchParams) {
			if (key !== '/authorize' && value) resume.searchParams.set(key, value);
		}
		await expect(actions.authorize!(event)).rejects.toMatchObject({
			status: 303,
			location: '/auth/login?redirect=' + encodeURIComponent(resume.pathname + resume.search)
		});
	});

	it('adds the optional table permission only when selected for a writable connection', async () => {
		show('buildos.read buildos.write offline_access');
		const tableCheckbox = { name: /Create or import a table/i };
		expect(screen.queryByRole('checkbox', tableCheckbox)).toBeNull();
		await fireEvent.click(screen.getByRole('radio', { name: /Read and write/i }));
		const checkbox = screen.getByRole('checkbox', tableCheckbox) as HTMLInputElement;
		const submitted = () => new FormData(checkbox.form!);
		expect(checkbox).not.toBeChecked();
		expect(submitted().has('allow_table_create')).toBe(false);
		await fireEvent.click(checkbox);
		expect(submitted().get('allow_table_create')).toBe('on');
		await fireEvent.click(screen.getByRole('radio', { name: /Read only/i }));
		const approve = screen.getByRole('button', { name: 'Approve read-only access' });
		expect(new FormData(approve.closest('form')!).has('allow_table_create')).toBe(false);
	});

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
		expect(screen.queryByRole('checkbox', { name: /Create or import a table/i })).toBeNull();
		expect(screen.queryByRole('radio', { name: /Read and write/i })).toBeNull();
		expect(
			screen.getByRole('button', { name: 'Approve read-only access' })
		).toBeInTheDocument();
	});
});
