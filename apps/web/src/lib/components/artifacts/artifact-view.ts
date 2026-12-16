// apps/web/src/lib/components/artifacts/artifact-view.ts
//
// What the browser is given about saved artifacts (interactive pages kept in a project).
// Filled on the server by $lib/server/artifacts/artifact.service.ts; shown by ArtifactView
// (the full-size page and the window that opens over the chat or the project) and by the
// Artifacts shelf in a project's Knowledge base.

export type ArtifactVersionSummary = {
	number: number;
	title: string;
	/** What was asked for: the brief of a new artifact, or the change. */
	request: string | null;
	change_source: 'chat' | 'restore';
	restore_of_version: number | null;
	created_at: string;
};

export type ArtifactView = {
	id: string;
	title: string;
	origin: 'internal' | 'external';
	head_version: number;
	project: { id: string; name: string };
	/** The person may restore and remove (edit access to the project). */
	can_edit: boolean;
	/** Newest first. */
	versions: ArtifactVersionSummary[];
	/** The version on screen. */
	shown: {
		number: number;
		title: string;
		body: string;
		data_json: string;
		data_source: 'project' | 'none';
		created_at: string;
	};
};

/** One row of a project's Artifacts shelf. */
export type ArtifactListItem = {
	id: string;
	title: string;
	head_version: number;
	updated_at: string;
};

/** The full-size page of one artifact; `version` opens an older one. */
export function artifactPageHref(artifactId: string, version?: number | null): string {
	return version ? `/artifacts/${artifactId}?v=${version}` : `/artifacts/${artifactId}`;
}

const SHORT_DATE = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' });
const LONG_DATE = new Intl.DateTimeFormat(undefined, {
	month: 'short',
	day: 'numeric',
	year: 'numeric',
	hour: 'numeric',
	minute: '2-digit'
});

/** "Dec 16, 2026, 9:06 AM", or '' for a date that cannot be read. */
export function artifactWhen(iso: string): string {
	const time = Date.parse(iso);
	return Number.isFinite(time) ? LONG_DATE.format(new Date(time)) : '';
}

/** "Version 3 · Dec 16" for a shelf row. */
export function artifactShelfLine(item: Pick<ArtifactListItem, 'head_version' | 'updated_at'>) {
	const time = Date.parse(item.updated_at);
	const date = Number.isFinite(time) ? SHORT_DATE.format(new Date(time)) : null;
	return [`Version ${item.head_version}`, date].filter(Boolean).join(' · ');
}
