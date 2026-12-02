// apps/web/src/lib/constants/brand.ts
// Public positioning and the prompts that teach the core project workflow.
export const BRAND_TAGLINE = 'A project workspace you can talk to.';
export const BRAND_DESCRIPTION =
	'BuildOS is a project workspace you can talk to. Organize rough notes into tasks, documents, and next steps. Tell it what changed and keep going.';
export const BRAND_EXPLAINER =
	'Paste your rough notes or tell BuildOS what you’re working on. It organizes the pieces into tasks, documents, and next steps. Tell it what changes as you go.';
export const START_PROJECT_CTA = 'Start with one project';

/** The public nav and footer start button. Takes the path so a page can get its own later. */
export function publicStartCta(_pathname: string): { href: string; label: string } {
	return { href: '/auth/register', label: START_PROJECT_CTA };
}
export const FIRST_PROJECT_PROMPT =
	"I'm working on ____. Here's what I have so far. Here's where I'm stuck.";
export const PROJECT_UPDATE_PROMPT =
	'Tell BuildOS one thing that changed: something you finished, a new idea, or a deadline that moved.';
