// apps/web/src/lib/components/agent-setup/connect/connect-problem.ts
// The text a "File a problem" report sends through the feedback endpoint (5000 characters max).

export const PROBLEM_STEPS = [
	{ value: 'add', label: 'Adding BuildOS in the app' },
	{ value: 'approve', label: 'Signing in or approving in BuildOS' },
	{ value: 'project', label: 'Connected, but it can’t see my project' },
	{ value: 'write', label: 'It can read, but can’t add or edit work' },
	{ value: 'outdated', label: 'The guide looks different from the app' },
	{ value: 'other', label: 'Something else' }
] as const;

const MAX = 5000;

export function connectProblemReport(input: {
	app: string;
	step: string;
	details: string;
	page: string;
	browser: string;
}): string {
	const head = [
		'Agent connection problem',
		`App: ${input.app}`,
		`Where: ${input.step}`,
		`Page: ${input.page}`,
		`Browser: ${input.browser.slice(0, 200)}`,
		''
	].join('\n');
	return (head + '\n' + input.details.trim()).slice(0, MAX);
}
