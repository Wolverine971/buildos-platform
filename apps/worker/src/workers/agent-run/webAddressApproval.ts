// apps/worker/src/workers/agent-run/webAddressApproval.ts
//
// Which web addresses a run that also works in a project may open ("fixed addresses").
//
// A run that can read a person's projects must never choose where to send a web request:
// a model that has read private text could hide it in a search query or a made-up
// address. So such a run may open only addresses the person typed themselves, copied
// exactly from their own words, and nothing it finds or writes later.
//
// The person's own words are their own messages in the chat the job or run came from
// (a run started by a job made in chat reads that chat). The job text was written by the
// chat model, so an address counts only if the person typed it there too, and the run
// opens it exactly as the person typed it, never the model's copy (which could differ in
// ways a site can read: extra slashes, an empty "?", http or www).
//
// A scheduled job also has a "Websites it may read" field in its editor (Automations).
// The person types those addresses there, in their own session, and chat never writes the
// field, so they count as typed by the person too (2026-12-05).
//
// Everything else gets no web while it works in a project: runs across all projects
// ("global"), jobs made in the editor with no websites typed into it (a job
// whose chat was deleted looks the same, so neither can be trusted), one-off runs from the
// agent-run form (its "Retry" re-sends text a model may have written), event-started
// runs, child runs and runs from review suggestions.
//
// An address typed without "https://" counts ("example.com"), matched by site and path.

import { canonicalizePublicHttpUrl, extractHttpUrls } from './webUrlCapabilityLedger';

/** At most this many addresses per run. */
export const MAX_FIXED_WEB_ADDRESSES = 5;
/** How many of the person's chat messages are searched for the addresses. */
const MAX_CHAT_MESSAGES_READ = 500;

export type WebAddressApprovalRun = {
	user_id: string;
	trigger: string;
	context_type: string;
	project_id: string | null;
	goal: string;
	instructions: string | null;
	expected_output: string | null;
	parent_session_id: string | null;
	parent_run_id: string | null;
	operative_id: string | null;
	source_suggestion_id: string | null;
	depth: number;
};

export type WebAddressApproval = {
	/** Addresses the run may open, in the order the job names them. */
	approved: string[];
	/** Addresses the job names that the person never typed: the run may not open them. */
	refused: string[];
};

const NONE: WebAddressApproval = { approved: [], refused: [] };

/** Every distinct address in the job's own text, in order. */
export function addressesInJob(
	run: Pick<WebAddressApprovalRun, 'goal' | 'instructions' | 'expected_output'>
): string[] {
	const seen = new Set<string>();
	for (const text of [run.goal, run.instructions, run.expected_output]) {
		if (typeof text !== 'string') continue;
		for (const raw of extractHttpUrls(text)) {
			const canonical = canonicalizePublicHttpUrl(raw);
			if (canonical) seen.add(canonical);
		}
	}
	return [...seen];
}

/**
 * Splits the job's addresses into the ones the person typed and the rest. An approved
 * address is the person's own form of it, rebuilt from their words ("https://" added to
 * a bare "example.com"), so nothing the model wrote reaches a site. `typedAddresses` are
 * whole addresses the person entered one by one (the job editor's Websites field): taken
 * as they are, not scanned out of prose, so an address ending in ")" or "." stays whole.
 */
export function approveWebAddresses(
	jobAddresses: readonly string[],
	typedTexts: readonly string[],
	typedAddresses: readonly string[] = []
): WebAddressApproval {
	const typed = new Map<string, string>();
	for (const raw of typedAddresses) {
		const canonical = canonicalizePublicHttpUrl(raw);
		const key = canonical ? addressKey(canonical) : null;
		if (canonical && key && !typed.has(key)) typed.set(key, canonical);
	}
	for (const text of typedTexts) {
		for (const raw of [...extractHttpUrls(text), ...extractBareAddresses(text)]) {
			const canonical = canonicalizePublicHttpUrl(raw);
			const key = canonical ? addressKey(canonical) : null;
			if (canonical && key && !typed.has(key)) typed.set(key, canonical);
		}
	}
	const approved: string[] = [];
	const refused: string[] = [];
	for (const address of jobAddresses) {
		const key = addressKey(address);
		const asTyped = key ? typed.get(key) : undefined;
		if (asTyped && !approved.includes(asTyped) && approved.length < MAX_FIXED_WEB_ADDRESSES) {
			approved.push(asTyped);
		} else if (!asTyped || !approved.includes(asTyped)) refused.push(address);
	}
	return { approved, refused };
}

/** "example.com/a", "www.example.com/a?b=1": addresses typed without http(s)://. */
function extractBareAddresses(text: string): string[] {
	return Array.from(
		text.matchAll(
			/(?<![@\w./-])((?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,24})(\/[^\s<>"'`]*)?/giu
		),
		(match) => `https://${match[1]}${(match[2] ?? '').replace(/[),.;!?]+$/g, '')}`
	);
}

/** Site (without "www.") plus exact path and query: what must match what was typed. */
export function addressKey(value: string): string | null {
	const canonical = canonicalizePublicHttpUrl(value);
	if (!canonical) return null;
	const url = new URL(canonical);
	const host = url.hostname.toLowerCase().replace(/^www\./, '');
	const path = url.pathname.replace(/\/+$/, '');
	return `${host}${url.port ? `:${url.port}` : ''}${path}${url.search}`;
}

type AdminClient = {
	from(table: string): any;
};

type JobSources = {
	/** The chat behind the run: its own, or the one its job was made in. */
	sessionId: string | null;
	/** Addresses the person typed into the job's editor. */
	editorAddresses: string[];
};

/** The chat behind the run and the websites typed into its job's editor. */
async function jobSourcesOf(admin: AdminClient, run: WebAddressApprovalRun): Promise<JobSources> {
	const sources: JobSources = { sessionId: run.parent_session_id, editorAddresses: [] };
	if (!run.operative_id) return sources;
	const { data, error } = await admin
		.from('agent_operatives')
		.select('user_id, source_session_id, web_addresses')
		.eq('id', run.operative_id)
		.maybeSingle();
	if (error || !data || data.user_id !== run.user_id) return sources;
	if (!sources.sessionId && typeof data.source_session_id === 'string') {
		sources.sessionId = data.source_session_id;
	}
	if (Array.isArray(data.web_addresses)) {
		sources.editorAddresses = (data.web_addresses as unknown[])
			.map((value) => canonicalizePublicHttpUrl(value))
			.filter((value): value is string => Boolean(value))
			.slice(0, MAX_FIXED_WEB_ADDRESSES);
	}
	return sources;
}

async function personsChatWords(
	admin: AdminClient,
	userId: string,
	sessionId: string
): Promise<string[] | null> {
	const { data: session, error: sessionError } = await admin
		.from('chat_sessions')
		.select('user_id')
		.eq('id', sessionId)
		.maybeSingle();
	if (sessionError || !session || session.user_id !== userId) return null;
	const { data, error } = await admin
		.from('chat_messages')
		.select('content')
		.eq('session_id', sessionId)
		.eq('role', 'user')
		.eq('user_id', userId)
		.order('created_at', { ascending: false })
		.limit(MAX_CHAT_MESSAGES_READ);
	if (error) return null;
	return (data ?? [])
		.map((row: { content: unknown }) => (typeof row.content === 'string' ? row.content : ''))
		.filter(Boolean);
}

/** The addresses this run may open while it also works in a project. Fails closed. */
export async function resolveApprovedWebAddresses(
	admin: AdminClient,
	run: WebAddressApprovalRun
): Promise<WebAddressApproval> {
	const inJobText = addressesInJob(run);
	let sources: JobSources;
	try {
		sources = await jobSourcesOf(admin, run);
	} catch {
		// The job could not be read: its websites count for nothing, the run's chat still does.
		sources = { sessionId: run.parent_session_id, editorAddresses: [] };
	}
	const jobAddresses = [...new Set([...sources.editorAddresses, ...inJobText])];
	if (jobAddresses.length === 0) return NONE;
	const refuseAll = { approved: [], refused: jobAddresses };
	if (run.depth > 0 || run.parent_run_id || run.source_suggestion_id) return refuseAll;
	// One project only: a run across every project could carry one project's text into another.
	if (run.context_type !== 'project' || !run.project_id) return refuseAll;
	if (run.trigger !== 'chat' && run.trigger !== 'manual' && run.trigger !== 'scheduled') {
		return refuseAll;
	}
	try {
		const chatWords = sources.sessionId
			? ((await personsChatWords(admin, run.user_id, sources.sessionId)) ?? [])
			: [];
		return chatWords.length || sources.editorAddresses.length
			? approveWebAddresses(jobAddresses, chatWords, sources.editorAddresses)
			: refuseAll;
	} catch {
		return refuseAll;
	}
}
