// apps/web/src/routes/(public)/integrations/clients.ts
// Every connection guide: the cards on /integrations and the prerendered, shareable guide pages.
import type { ConnectAppId } from '$lib/components/agent-setup/connect/connect-guides';

export type ConnectClient = {
	slug: string;
	name: string;
	/** One line on the card and under the page title. */
	detail: string;
	/** Where it runs, shown small on the card. */
	where: string;
	/** How it connects, in plain words. */
	how: string;
	/** Which icon to show. */
	icon: ConnectAppId;
	/** The picture-by-picture walkthrough for this app, when there is one. */
	walkthrough: ConnectAppId | null;
};

export const clients: readonly ConnectClient[] = [
	{
		slug: 'chatgpt',
		name: 'ChatGPT',
		detail: 'Add BuildOS as a plugin in ChatGPT on the web, then ask about your projects.',
		where: 'In your browser',
		how: 'Sign in',
		icon: 'chatgpt',
		walkthrough: 'chatgpt'
	},
	{
		slug: 'claude-web',
		name: 'Claude',
		detail: 'Use BuildOS in Claude chats, the desktop app, and Cowork.',
		where: 'Chat, desktop, Cowork',
		how: 'Sign in',
		icon: 'claude',
		walkthrough: 'claude'
	},
	{
		slug: 'claude-code',
		name: 'Claude Code',
		detail: 'Install the BuildOS plugin so Claude Code can read and update projects while it works.',
		where: 'Terminal or IDE',
		how: 'Plugin, then sign in',
		icon: 'claude-code',
		walkthrough: 'claude-code'
	},
	{
		slug: 'claude-code-web',
		name: 'Claude Code on the web',
		detail: 'Connect BuildOS to cloud sessions at claude.ai/code.',
		where: 'claude.ai/code',
		how: 'Sign in',
		icon: 'claude-code',
		walkthrough: null
	},
	{
		slug: 'codex',
		name: 'Codex',
		detail: 'Use the plugin for lookups, or connect your Codex terminal for project edits.',
		where: 'Terminal or IDE',
		how: 'Sign in or key',
		icon: 'codex',
		walkthrough: 'codex'
	},
	{
		slug: 'gemini',
		name: 'Gemini',
		detail: 'Add BuildOS in Gemini’s developer settings or the Gemini CLI.',
		where: 'Web app or CLI',
		how: 'Sign in or key',
		icon: 'gemini',
		walkthrough: 'gemini'
	},
	{
		slug: 'other-apps',
		name: 'OpenClaw, Cursor and others',
		detail: 'Any app that can add an MCP server: OpenClaw, Cursor, your own scripts.',
		where: 'Any MCP app',
		how: 'Sign in or key',
		icon: 'other',
		walkthrough: 'other'
	}
];

export function clientBySlug(slug: string | null | undefined): ConnectClient | undefined {
	return clients.find((client) => client.slug === slug);
}

/** The guide for an app id from the setup picker (old links used #app=codex). */
export function clientForApp(app: string | null | undefined): ConnectClient | undefined {
	if (!app) return undefined;
	return clients.find((client) => client.walkthrough === app);
}
