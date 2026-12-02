// apps/web/src/lib/components/project/empty-project.ts
//
// Helpers for the first screen of a project that has nothing to track yet: no tasks
// and no goals, plans, milestones or risks. That screen shows the user's own words
// back to them, what BuildOS made from them, and asks for the first thing to do.

type CountedRecord = { deleted_at?: string | null };

export type EmptyProjectInput = {
	taskTotal: number;
	taskCount: number;
	goals: CountedRecord[];
	plans: CountedRecord[];
	milestones: CountedRecord[];
	risks: CountedRecord[];
	childProjectCount: number;
};

/** True when the project has nothing to track yet. A hub with sub-projects is never empty. */
export function isEmptyProject(input: EmptyProjectInput): boolean {
	const live = (records: CountedRecord[]) => records.filter((record) => !record.deleted_at);
	return (
		input.taskTotal === 0 &&
		input.taskCount === 0 &&
		input.childProjectCount === 0 &&
		live(input.goals).length === 0 &&
		live(input.plans).length === 0 &&
		live(input.milestones).length === 0 &&
		live(input.risks).length === 0
	);
}

const DEFAULT_QUOTE_LENGTH = 220;

/**
 * The first thing the user said, read from the project's thinking log.
 *
 * The log is markdown the server writes in a fixed shape (see
 * `@buildos/shared-agent-ops/ontology/thinking-log`): a title, an italic intro, then
 * entries newest first. Each entry is a `## date · topic` heading, an italic source
 * line, then the user's messages as paragraphs. The oldest entry is the last one, and
 * its first message paragraph is what started the project.
 */
export function firstThinkingLogWords(
	content: string | null | undefined,
	maxLength = DEFAULT_QUOTE_LENGTH
): string | null {
	if (!content) return null;
	const body = content.replace(/\r\n?/g, '\n');
	const entries = body.split(/^##[ \t]+.*$/m).slice(1);
	const oldest = entries.at(-1);
	if (!oldest) return null;

	const paragraph = oldest
		.split(/\n[ \t]*\n/)
		.map((part) => part.trim())
		.find((part) => part.length > 0 && !isItalicLine(part));
	if (!paragraph) return null;

	const text = paragraph
		.replace(/\*\*(.+?)\*\*/g, '$1')
		.replace(/\s+/g, ' ')
		.trim();
	if (!text) return null;
	return clip(text, maxLength);
}

function isItalicLine(part: string): boolean {
	return !part.includes('\n') && part.length > 1 && part.startsWith('_') && part.endsWith('_');
}

function clip(text: string, maxLength: number): string {
	if (text.length <= maxLength) return text;
	const cut = text.slice(0, maxLength);
	const lastSpace = cut.lastIndexOf(' ');
	return `${(lastSpace > maxLength * 0.6 ? cut.slice(0, lastSpace) : cut).trimEnd()}…`;
}
