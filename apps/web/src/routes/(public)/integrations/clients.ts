// apps/web/src/routes/(public)/integrations/clients.ts
// Shared by the chooser and the prerendered, shareable client guides.
export const clients = [
	{ slug: 'chatgpt', name: 'ChatGPT', detail: 'Use a BuildOS plugin in a browser chat.' },
	{
		slug: 'claude-code-web',
		name: 'Claude Code on the web',
		detail: 'Connect BuildOS to a cloud session at claude.ai/code.'
	},
	{
		slug: 'claude-web',
		name: 'Claude in the browser',
		detail: 'Use BuildOS in a Claude.ai chat or Cowork.'
	},
	{
		slug: 'claude-code',
		name: 'Claude Code',
		detail: 'Install the plugin in your terminal or IDE.'
	},
	{
		slug: 'codex',
		name: 'Codex',
		detail: 'Use the plugin for lookups or connect your Codex terminal for project edits.'
	}
] as const;
