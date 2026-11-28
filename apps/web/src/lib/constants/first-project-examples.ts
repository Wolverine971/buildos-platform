// apps/web/src/lib/constants/first-project-examples.ts
// Made-up first messages a new person can run when they have nothing ready. Each one is
// a whole, messy note, so one tap gives BuildOS something real to work on. (13 of 27 new
// accounts in mid-2026 never typed a sentence of their own; three sent a starter line
// with nothing behind it.)

export type FirstProjectExample = { id: string; label: string; text: string };

export const FIRST_PROJECT_EXAMPLES: readonly FirstProjectExample[] = [
	{
		id: 'product_launch',
		label: 'A product launch',
		text: 'Launching our reusable water bottle in March. The supplier quote came back 18% high. I need a landing page, about 20 product photos, and 3 creators to post during launch week. Still deciding between Kickstarter and going straight to Shopify. I keep putting off the pricing decision. Budget is about $6k.'
	},
	{
		id: 'client_project',
		label: 'A client project',
		text: "New client: redesign the website for a 12-person dental practice. Kickoff call is next Tuesday. They want online booking, new photos, and the old blog moved over. The contract says 6 weeks. I haven't scoped the booking integration yet and I'm worried it eats the timeline. I need to send them a content checklist this week."
	},
	{
		id: 'book_draft',
		label: 'A book draft',
		text: 'I have half a draft of a book about running a small bakery. 9 chapters outlined, 4 written. Chapter 5 is stuck. My editor wants a sample by April 15. I write best in the mornings but keep losing them to email.'
	}
];

/** True when the text is one of the examples exactly as shipped (not the person's own words). */
export function isUntouchedFirstProjectExample(text: string): boolean {
	const trimmed = text.trim();
	return FIRST_PROJECT_EXAMPLES.some((example) => example.text === trimmed);
}
