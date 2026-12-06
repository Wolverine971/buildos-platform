// apps/web/src/routes/design-system/home-shots/tour/tour-stub.ts
// The tour harness makes no network or database calls: the real components it mounts ask the
// app's API as usual, and this answers them in the browser from tour-fixtures.ts. Anything it
// does not know gets an empty answer (logged as "[tour-stub]"), never the real server.

import {
	PROJECT_ID,
	projectFullData,
	projectHome,
	structurePayload,
	teamPayload,
	type Stage
} from './tour-fixtures';

let stage: Stage = 'before';
let installed: typeof fetch | null = null;

export function setTourStage(next: Stage) {
	stage = next;
}

function json(body: unknown, status = 200) {
	return new Response(JSON.stringify(body), {
		status,
		headers: { 'content-type': 'application/json' }
	});
}
const ok = (data: unknown) => json({ success: true, data });

function answer(url: URL, method: string): Response {
	const path = url.pathname;
	const project = `/api/onto/projects/${PROJECT_ID}`;
	if (method === 'GET') {
		if (path === `${project}/home`) return ok(projectHome());
		if (path === `${project}/full`) return ok(projectFullData(stage));
		if (path === `${project}/structure`) return ok(structurePayload(stage));
		if (path === `${project}/team`) return ok({ team: teamPayload(stage) });
	}
	console.info('[tour-stub] empty answer', method, path);
	return ok(null);
}

/** Puts the stub in front of window.fetch for API and off-site calls. Returns the undo. */
export function installTourStub(): () => void {
	if (typeof window === 'undefined' || installed) return () => {};
	const real = window.fetch.bind(window);
	installed = real;
	window.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
		const request = input instanceof Request ? input : null;
		const url = new URL(request ? request.url : String(input), window.location.href);
		const method = (init?.method ?? request?.method ?? 'GET').toUpperCase();
		const sameOrigin = url.origin === window.location.origin;
		// Page code and assets may load as usual, and the app's own sign-in upkeep (the root
		// layout's, not this page's) keeps working; data never loads.
		if (sameOrigin && !url.pathname.startsWith('/api/')) return real(input, init);
		if (!sameOrigin && url.pathname.startsWith('/auth/v1/')) return real(input, init);
		return answer(url, method);
	};
	return () => {
		if (installed) window.fetch = installed;
		installed = null;
	};
}
