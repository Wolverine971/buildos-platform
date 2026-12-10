// apps/web/src/lib/components/project/LockedProjectRow.test.ts
// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/svelte';
import LockedProjectRow from './LockedProjectRow.svelte';

const child = { id: 'ops-id', name: 'Content Ops', owner_name: 'DJ', request: null } as const;

function stubFetch(data: unknown) {
	const fetchMock = vi.fn().mockResolvedValue({
		ok: true,
		status: 200,
		headers: new Headers({ 'content-type': 'application/json' }),
		json: async () => ({ success: true, data })
	});
	vi.stubGlobal('fetch', fetchMock);
	return fetchMock;
}

afterEach(() => {
	cleanup();
	vi.unstubAllGlobals();
});

describe('LockedProjectRow (tasker 177)', () => {
	it('shows the name and a lock, nothing else, and asks with an optional note', async () => {
		const fetchMock = stubFetch({ status: 'sent', owner_name: 'DJ' });
		const onRequestChange = vi.fn();
		render(LockedProjectRow, { props: { child, parentName: 'The Cadre', onRequestChange } });

		expect(screen.getByText('Content Ops')).toBeInTheDocument();
		expect(screen.getByText('You’re not in this one')).toBeInTheDocument();
		await fireEvent.click(screen.getByRole('button', { name: 'Ask to join Content Ops' }));
		expect(
			screen.getByText(/DJ sees your name and that you're in The Cadre/)
		).toBeInTheDocument();
		await fireEvent.input(screen.getByLabelText(/Add a note for DJ/), {
			target: { value: 'I’d like to help with the YouTube side' }
		});
		await fireEvent.click(screen.getByRole('button', { name: 'Send request' }));

		await waitFor(() =>
			expect(
				screen.getByText('Request sent to DJ. You’ll get an email when they let you in.')
			).toBeInTheDocument()
		);
		const [url, init] = fetchMock.mock.calls[0]!;
		expect(url).toBe('/api/onto/projects/ops-id/join-request');
		expect(init.method).toBe('POST');
		expect(JSON.parse(init.body)).toEqual({ note: 'I’d like to help with the YouTube side' });
		expect(screen.getByText('Requested. Waiting on DJ.')).toBeInTheDocument();
		expect(screen.queryByRole('button', { name: 'Ask to join Content Ops' })).toBeNull();
		expect(onRequestChange).toHaveBeenCalledWith('ops-id', 'pending');
	});

	it('cancels a waiting request', async () => {
		const fetchMock = stubFetch({ status: 'canceled' });
		render(LockedProjectRow, { props: { child: { ...child, request: 'pending' } } });

		await fireEvent.click(
			screen.getByRole('button', { name: 'Cancel your request to join Content Ops' })
		);
		await waitFor(() =>
			expect(
				screen.getByRole('button', { name: 'Ask to join Content Ops' })
			).toBeInTheDocument()
		);
		expect(fetchMock.mock.calls[0]![1].method).toBe('DELETE');
	});

	it('stays quiet after a not now', () => {
		render(LockedProjectRow, { props: { child: { ...child, request: 'declined' } } });
		expect(screen.getByText('DJ said no for now')).toBeInTheDocument();
		expect(screen.queryByRole('button')).toBeNull();
	});
});
