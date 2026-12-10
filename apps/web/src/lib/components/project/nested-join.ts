// apps/web/src/lib/components/project/nested-join.ts
//
// "Ask to join" a nested project you can see but aren't in (tasker 177): the words
// people see for each answer, a reader for the state the server returns, and the
// browser calls. Used by the locked rows, the 403 page and the join-request API.

import { parseApiResponse } from '$lib/utils/api-client-helpers';

export type NestedJoinRequest = 'pending' | 'declined' | null;

export type NestedJoinState =
	| { status: 'none' }
	| {
			status: 'locked';
			project_id: string;
			project_name: string;
			parent_id: string;
			parent_name: string;
			owner_name: string | null;
			request: NestedJoinRequest;
	  };

export type JoinOutcomeTone = 'success' | 'info' | 'warning' | 'error';

export type JoinOutcome = {
	/** What the row shows after this answer. */
	request: NestedJoinRequest;
	message: string;
	tone: JoinOutcomeTone;
};

function text(value: unknown): string | null {
	return typeof value === 'string' && value.trim() ? value.trim() : null;
}

function readRequest(value: unknown): NestedJoinRequest {
	return value === 'pending' || value === 'declined' ? value : null;
}

/** Reads get_nested_project_join_state (or GET …/join-request); anything odd is "none". */
export function readNestedJoinState(value: unknown): NestedJoinState {
	const row =
		value && typeof value === 'object' && !Array.isArray(value)
			? (value as Record<string, unknown>)
			: {};
	const projectId = text(row.project_id);
	const parentId = text(row.parent_id);
	if (row.status !== 'locked' || !projectId || !parentId) return { status: 'none' };
	return {
		status: 'locked',
		project_id: projectId,
		project_name: text(row.project_name) ?? 'this project',
		parent_id: parentId,
		parent_name: text(row.parent_name) ?? 'the parent project',
		owner_name: text(row.owner_name),
		request: readRequest(row.request)
	};
}

/** "DJ", or "the owner" when we don't know a name. */
export function ownerLabel(ownerName: string | null | undefined): string {
	return text(ownerName) ?? 'the owner';
}

/** What to tell the person after Ask to join, for each status the RPC returns. */
export function joinRequestOutcome(status: string, ownerName: string | null): JoinOutcome {
	const owner = ownerLabel(ownerName);
	switch (status) {
		case 'sent':
			return {
				request: 'pending',
				tone: 'success',
				message: `Request sent to ${owner}. You’ll get an email when they let you in.`
			};
		case 'already_pending':
			return {
				request: 'pending',
				tone: 'info',
				message: `You already asked ${owner}. It’s waiting for their answer.`
			};
		case 'declined_recently':
			return {
				request: 'declined',
				tone: 'warning',
				message: `${capitalize(owner)} said no for now. You can ask again in a week.`
			};
		case 'rate_limited':
			return {
				request: null,
				tone: 'warning',
				message: 'You have 10 requests waiting. Once some are answered, you can ask again.'
			};
		default:
			return {
				request: null,
				tone: 'error',
				message: 'You can’t ask to join this one. It may have moved or been hidden.'
			};
	}
}

/** The short line under a locked row's name. */
export function lockedRowStatus(request: NestedJoinRequest, ownerName: string | null): string {
	if (request === 'pending') return `Requested. Waiting on ${ownerLabel(ownerName)}.`;
	if (request === 'declined') return `${capitalize(ownerLabel(ownerName))} said no for now`;
	return 'You’re not in this one';
}

function capitalize(value: string): string {
	return value ? `${value.charAt(0).toUpperCase()}${value.slice(1)}` : value;
}

export class NestedJoinError extends Error {
	constructor(message: string) {
		super(message);
		this.name = 'NestedJoinError';
	}
}

async function call<T>(
	url: string,
	method: 'GET' | 'POST' | 'DELETE' | 'PUT',
	fallback: string,
	body?: unknown
): Promise<T> {
	const response = await fetch(url, {
		method,
		credentials: 'same-origin',
		headers:
			body === undefined
				? { Accept: 'application/json' }
				: { Accept: 'application/json', 'Content-Type': 'application/json' },
		body: body === undefined ? undefined : JSON.stringify(body)
	});
	const result = await parseApiResponse<T>(response);
	if (!response.ok || !result.success || result.data === undefined) {
		throw new NestedJoinError(result.error || fallback);
	}
	return result.data;
}

export async function fetchNestedJoinState(projectId: string): Promise<NestedJoinState> {
	try {
		return readNestedJoinState(
			await call<unknown>(
				`/api/onto/projects/${projectId}/join-request`,
				'GET',
				'Could not check'
			)
		);
	} catch {
		return { status: 'none' };
	}
}

export async function askToJoin(projectId: string, note: string): Promise<JoinOutcome> {
	const data = await call<{ status?: string; owner_name?: string | null }>(
		`/api/onto/projects/${projectId}/join-request`,
		'POST',
		'Your request didn’t go through. Try again.',
		{ note: note.trim() || null }
	);
	return joinRequestOutcome(String(data.status ?? ''), data.owner_name ?? null);
}

export async function cancelJoinRequest(projectId: string): Promise<void> {
	await call<unknown>(
		`/api/onto/projects/${projectId}/join-request`,
		'DELETE',
		'Could not cancel your request. Try again.'
	);
}

export async function setNestedProjectHidden(projectId: string, hidden: boolean): Promise<boolean> {
	const data = await call<{ hidden?: boolean }>(
		`/api/onto/projects/${projectId}/nest-visibility`,
		'PUT',
		'Could not save this. Try again.',
		{ hidden }
	);
	return data.hidden === true;
}
