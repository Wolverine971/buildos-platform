// apps/web/src/lib/services/google-calendar-connect.ts
import type { GoogleCalendarConnectionsPayload } from '$lib/types/google-calendar-integration';

export type GoogleCalendarConnectionsResult =
	| { kind: 'multi'; payload: GoogleCalendarConnectionsPayload }
	/** Older single-account Google sign-in: no account list, reads and writes still work. */
	| { kind: 'legacy' };

/** The person's connected Google accounts and calendars. Throws when the read fails. */
export async function fetchGoogleCalendarConnections(): Promise<GoogleCalendarConnectionsResult> {
	const response = await fetch('/api/integrations/google-calendar/connections');
	if (response.status === 403) return { kind: 'legacy' };
	const result = await response.json().catch(() => null);
	if (!response.ok || !result?.success || !result.data) {
		throw new Error(result?.error || result?.message || 'Could not load your Google calendars');
	}
	return { kind: 'multi', payload: result.data as GoogleCalendarConnectionsPayload };
}

export function hasActiveGoogleConnection(result: GoogleCalendarConnectionsResult | null): boolean {
	if (!result) return false;
	if (result.kind === 'legacy') return true;
	return result.payload.connections.some((connection) => connection.status === 'active');
}

/**
 * Sends the browser to Google's sign-in. Google returns to `redirectPath` (same site only),
 * so a flow can pick up where it left off, e.g. `/projects/<id>?calendar=setup`.
 */
export async function startGoogleCalendarConnect(redirectPath: string): Promise<void> {
	const response = await fetch('/api/integrations/google-calendar/connections', {
		method: 'POST',
		headers: { 'Content-Type': 'application/json' },
		body: JSON.stringify({ connectionId: null, redirectPath })
	});
	const result = await response.json().catch(() => null);
	const url = result?.data?.authorizationUrl;
	if (!response.ok || typeof url !== 'string') {
		throw new Error(result?.error || 'Could not start Google sign-in');
	}
	window.location.href = url;
}
