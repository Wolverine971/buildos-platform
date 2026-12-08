// apps/web/src/lib/components/agent-setup/connect/connect-guides.ts
// The "Connect your AI" walkthrough on /integrations: every app, both ways to connect, and each
// step's words, picture and "where this lives" address. Real screenshots come from
// connect-screens.json (see apps/web/scripts/connect-screens/README.md); a step without one
// shows its drawing instead.

export const BUILDOS_MCP_URL = 'https://build-os.com/mcp/buildos';
export const PEOPLE_AND_AGENTS_URL = 'https://build-os.com/profile?tab=people#agents';
export const CLAUDE_ADD_CONNECTOR_URL =
	'https://claude.ai/customize/connectors?' +
	new URLSearchParams({
		modal: 'add-custom-connector',
		connectorName: 'BuildOS',
		connectorUrl: BUILDOS_MCP_URL
	}).toString();

const CLAUDE_CODE_INSTALL =
	'claude plugin marketplace add https://github.com/Wolverine971/buildos-platform.git --sparse .claude-plugin plugins/buildos\nclaude plugin install buildos@buildos';
const CLAUDE_CODE_KEY = `claude mcp add --transport http buildos ${BUILDOS_MCP_URL} --header "Authorization: Bearer YOUR_KEY"`;
const CODEX_ADD = `codex mcp add buildos --url ${BUILDOS_MCP_URL}`;
const CODEX_CONFIG = `[mcp_servers.buildos]\nurl = "${BUILDOS_MCP_URL}"\nbearer_token_env_var = "BUILDOS_AGENT_TOKEN"`;
const GEMINI_CLI_ADD = `gemini mcp add --transport http buildos ${BUILDOS_MCP_URL}`;
const GEMINI_CLI_KEY = `gemini mcp add --transport http -H "Authorization: Bearer YOUR_KEY" buildos ${BUILDOS_MCP_URL}`;

export type ConnectAppId = 'chatgpt' | 'claude' | 'claude-code' | 'codex' | 'gemini' | 'other';
export type ConnectMethod = 'signin' | 'key';

export type TermLine = { text: string; tone?: 'dim' | 'ok' | 'warn'; hot?: boolean };

/** How a step looks when no real screenshot exists (or for terminal steps, always). */
export type DrawSpec =
	| { kind: 'scene'; scene: DrawnScene; url: string }
	| { kind: 'terminal'; lines: TermLine[] }
	| { kind: 'spotlight' }
	| { kind: 'approve' }
	| { kind: 'live' };

export type DrawnScene =
	| 'chatgpt-plugins'
	| 'chatgpt-add-menu'
	| 'chatgpt-add-form'
	| 'chatgpt-warning'
	| 'chatgpt-mention'
	| 'claude-add-form'
	| 'claude-connectors'
	| 'claude-chat-connectors'
	| 'gemini-settings'
	| 'gemini-apps'
	| 'gemini-add-form'
	| 'gemini-mention'
	| 'mcp-add'
	| 'mcp-add-form'
	| 'bos-profile'
	| 'bos-agents'
	| 'bos-key-form'
	| 'bos-key-ready';

export interface ConnectStep {
	id: string;
	title: string;
	body: string;
	/** Key in connect-screens.json. When present there, the real screenshot replaces the drawing. */
	shot?: string;
	draw: DrawSpec;
	copy?: { label: string; value: string };
	/** A button that does the step for you (opens the right page, prefilled when possible). */
	action?: { label: string; href: string };
	/** Where this screen lives, shown under the picture so people can find it if it moved. */
	place?: { label: string; href: string };
}

export interface ConnectFlow {
	steps: ConnectStep[];
	quick: string[];
	copy: { label: string; value: string }[];
	link?: { label: string; href: string };
	note?: string;
	/** Name of the BuildOS key "Client profile" to pick (key flows only). */
	keyProfile?: string;
}

export interface ConnectApp {
	id: ConnectAppId;
	name: string;
	/** Short line under the name on its tile. */
	where: string;
	signin: ConnectFlow;
	key: ConnectFlow | null;
	/** Why there is no key flow, shown when someone picks "Use a key". */
	noKey?: string;
	/** The older, detailed guide with project-access checks and troubleshooting. */
	guide?: { href: string; label: string };
}

const place = (href: string) => ({
	label: href.replace(/^https:\/\//, '').replace(/[?#].*$/, ''),
	href
});

const approve = (app: string): ConnectStep => ({
	id: 'approve',
	title: 'Approve in BuildOS',
	body: `Choose the projects ${app} should see. Read-only access is enough for questions and summaries. If you want it to add tasks, choose "Read and write" when offered. Then approve your choice.`,
	shot: 'buildos-approve',
	draw: { kind: 'approve' }
});

const openTerminal = (extra = ''): ConnectStep => ({
	id: 'terminal',
	title: 'Open Terminal',
	body: `On a Mac, press ⌘ Space, type Terminal, and press Return. On Windows, open PowerShell.${extra}`,
	draw: { kind: 'spotlight' }
});

const live = (app: string): ConnectStep => ({
	id: 'check',
	title: 'Did it work?',
	body: `Ask ${app} to list your BuildOS projects. Check below for activity from your connection.`,
	draw: { kind: 'live' }
});

/** The BuildOS half of every key flow: make a key, then the app-specific paste step. */
function keySteps(app: string, profile: string, paste: ConnectStep): ConnectStep[] {
	return [
		{
			id: 'people',
			title: 'In BuildOS, open People & agents',
			body: 'Click your name at the top right, then Profile. People & agents is in the menu on the left, under Connections.',
			action: { label: 'Open People & agents', href: PEOPLE_AND_AGENTS_URL },
			place: place(PEOPLE_AND_AGENTS_URL),
			shot: 'buildos-people',
			draw: { kind: 'scene', scene: 'bos-profile', url: 'build-os.com/profile' }
		},
		{
			id: 'generate',
			title: 'Click "Generate a key"',
			body: 'It sits next to the orange Connect an agent button.',
			shot: 'buildos-agents',
			draw: { kind: 'scene', scene: 'bos-agents', url: 'build-os.com/profile?tab=people' }
		},
		{
			id: 'key-form',
			title: 'Say where the key will live',
			body: `Client profile: ${profile}. Give it a name you will recognize, like "${app} on my laptop". Keep "Author docs + tasks", then click Generate key.`,
			shot: 'buildos-key-form',
			draw: { kind: 'scene', scene: 'bos-key-form', url: 'build-os.com/profile?tab=people' }
		},
		{
			id: 'key-copy',
			title: 'Copy your key now',
			body: 'BuildOS shows the full key only once. Treat it like a password and never paste it into a chat.',
			draw: { kind: 'scene', scene: 'bos-key-ready', url: 'build-os.com/profile?tab=people' }
		},
		paste,
		live(app)
	];
}

export const CONNECT_APPS: ConnectApp[] = [
	{
		id: 'chatgpt',
		name: 'ChatGPT',
		where: 'In your browser',
		guide: { href: '/integrations/chatgpt', label: 'ChatGPT' },
		noKey: 'ChatGPT always connects by signing in to BuildOS, so there is no key to paste.',
		key: null,
		signin: {
			quick: [
				'chatgpt.com/plugins, then Add and Add custom MCP server',
				'Name BuildOS, paste the address, Authentication: OAuth',
				'Tick "I understand", click Create as a plugin, approve in BuildOS'
			],
			copy: [{ label: 'BuildOS address', value: BUILDOS_MCP_URL }],
			note: 'Personal ChatGPT plans may only get read access. Business, Enterprise and Edu workspaces can add and edit work.',
			steps: [
				{
					id: 'plugins',
					title: 'Open ChatGPT Plugins and click "Add"',
					body: 'Use ChatGPT in a web browser. "Add" is at the top right of the Plugins page.',
					action: { label: 'Open ChatGPT Plugins', href: 'https://chatgpt.com/plugins' },
					place: place('https://chatgpt.com/plugins'),
					shot: 'chatgpt-plugins',
					draw: { kind: 'scene', scene: 'chatgpt-plugins', url: 'chatgpt.com/plugins' }
				},
				{
					id: 'add-menu',
					title: 'Choose "Add custom MCP server"',
					body: 'MCP server is just the technical name for "an app ChatGPT can talk to."',
					place: place('https://chatgpt.com/plugins'),
					shot: 'chatgpt-add-menu',
					draw: { kind: 'scene', scene: 'chatgpt-add-menu', url: 'chatgpt.com/plugins' }
				},
				{
					id: 'add-form',
					title: 'Fill in the form',
					body: 'Name: BuildOS. Under Connection, keep "Server URL" and paste the address below. Leave Authentication on OAuth.',
					copy: { label: 'BuildOS address', value: BUILDOS_MCP_URL },
					place: place('https://chatgpt.com/plugins'),
					shot: 'chatgpt-add-form',
					draw: { kind: 'scene', scene: 'chatgpt-add-form', url: 'chatgpt.com/plugins' }
				},
				{
					id: 'warning',
					title: 'Tick the box, then "Create as a plugin"',
					body: 'At the bottom of the same form, ChatGPT warns that custom servers carry risk. That is normal for any app it did not build. Tick "I understand and want to continue", then click Create as a plugin. BuildOS only sees what you approve next.',
					draw: { kind: 'scene', scene: 'chatgpt-warning', url: 'chatgpt.com/plugins' }
				},
				approve('ChatGPT'),
				{
					id: 'use',
					title: 'Use it: type @ and pick BuildOS',
					body: 'In any new chat, type @ and pick BuildOS under Plugins. Then ask something like "What is due this week?"',
					place: place('https://chatgpt.com/'),
					shot: 'chatgpt-mention',
					draw: { kind: 'scene', scene: 'chatgpt-mention', url: 'chatgpt.com' }
				},
				live('ChatGPT')
			]
		}
	},
	{
		id: 'claude',
		name: 'Claude',
		where: 'Chat, desktop, Cowork',
		guide: { href: '/integrations/claude-web', label: 'Claude' },
		noKey: 'Claude chat always connects by signing in to BuildOS, so there is no key to paste. Claude Code on the web (claude.ai/code) uses this same connection.',
		key: null,
		signin: {
			quick: [
				'Click Add to Claude (the form opens filled in)',
				'Click Add, then Connect',
				'Approve in BuildOS'
			],
			copy: [{ label: 'BuildOS address', value: BUILDOS_MCP_URL }],
			link: { label: 'Add to Claude', href: CLAUDE_ADD_CONNECTOR_URL },
			note: 'On a Team or Enterprise plan, a workspace owner adds BuildOS once for everyone. Claude Code on the web uses this same connection.',
			steps: [
				{
					id: 'add',
					title: 'Click "Add BuildOS to Claude"',
					body: 'Claude opens with BuildOS already filled in. Just click Add.',
					action: { label: 'Add BuildOS to Claude', href: CLAUDE_ADD_CONNECTOR_URL },
					place: place('https://claude.ai/customize/connectors'),
					shot: 'claude-add-form',
					draw: {
						kind: 'scene',
						scene: 'claude-add-form',
						url: 'claude.ai/customize/connectors'
					}
				},
				{
					id: 'connect',
					title: 'Click Connect next to BuildOS',
					body: 'BuildOS is now in your Connectors list.',
					place: place('https://claude.ai/customize/connectors'),
					shot: 'claude-connectors',
					draw: {
						kind: 'scene',
						scene: 'claude-connectors',
						url: 'claude.ai/customize/connectors'
					}
				},
				approve('Claude'),
				{
					id: 'use',
					title: 'Turn it on in a chat',
					body: 'In a chat, click +, then Plugins, then Connectors, and switch BuildOS on. Then ask: "What is on my plate today?"',
					place: place('https://claude.ai/new'),
					shot: 'claude-chat-connectors',
					draw: { kind: 'scene', scene: 'claude-chat-connectors', url: 'claude.ai/new' }
				},
				live('Claude')
			]
		}
	},
	{
		id: 'claude-code',
		name: 'Claude Code',
		where: 'Terminal or IDE',
		guide: { href: '/integrations/claude-code', label: 'Claude Code' },
		signin: {
			quick: [
				'Run the two install lines',
				'In claude, type /mcp, pick BuildOS, choose Authenticate',
				'Approve in BuildOS'
			],
			copy: [{ label: 'Install', value: CLAUDE_CODE_INSTALL }],
			note: 'Already connected BuildOS in Claude? Claude Code can use that connection when you sign in with the same Claude account.',
			steps: [
				openTerminal(
					' Already set up BuildOS in Claude? Claude Code can use that same connection, so you can skip to step 4.'
				),
				{
					id: 'install',
					title: 'Paste these two lines and press Return',
					body: 'This installs the BuildOS plugin into Claude Code.',
					copy: { label: 'Install command', value: CLAUDE_CODE_INSTALL },
					draw: {
						kind: 'terminal',
						lines: [
							{ text: '~ % claude plugin marketplace add …', hot: true },
							{ text: '~ % claude plugin install buildos@buildos' },
							{ text: '✔ Installed buildos@buildos', tone: 'ok' }
						]
					}
				},
				{
					id: 'mcp',
					title: 'Start Claude Code and type /mcp',
					body: 'Type claude and press Return. Then type /mcp and pick BuildOS.',
					draw: {
						kind: 'terminal',
						lines: [
							{ text: '~ % claude', tone: 'dim' },
							{ text: '> /mcp' },
							{ text: '' },
							{ text: '  MCP servers' },
							{
								text: '❯ plugin:buildos:buildos   needs sign-in',
								tone: 'warn',
								hot: true
							},
							{ text: '  github                   connected', tone: 'dim' }
						]
					}
				},
				{
					id: 'auth',
					title: 'Choose Authenticate',
					body: 'Your browser opens to BuildOS.',
					draw: {
						kind: 'terminal',
						lines: [
							{ text: '  plugin:buildos:buildos' },
							{ text: '' },
							{ text: '❯ Authenticate', tone: 'warn', hot: true },
							{ text: '  Disable', tone: 'dim' }
						]
					}
				},
				approve('Claude Code'),
				{
					id: 'use',
					title: 'Ask it something',
					body: 'Back in Terminal, try: "Use BuildOS to show my projects."',
					draw: {
						kind: 'terminal',
						lines: [
							{ text: '> Use BuildOS to show my projects' },
							{ text: '' },
							{ text: '● You have 4 active projects:', tone: 'ok' },
							{ text: '  • Spring launch (3 tasks due this week)' },
							{ text: '  • Website refresh' },
							{ text: '  • Hiring' }
						]
					}
				},
				live('Claude Code')
			]
		},
		key: {
			keyProfile: 'Claude Code',
			quick: [
				'Profile, People & agents, Generate a key',
				'Client profile: Claude Code, then copy the key',
				'Run the command with your key in it'
			],
			copy: [{ label: 'Command', value: CLAUDE_CODE_KEY }],
			note: 'Good for servers, SSH, or when the browser sign-in will not open.',
			steps: keySteps('Claude Code', 'Claude Code', {
				id: 'paste',
				title: 'Paste this line into Terminal',
				body: 'Swap YOUR_KEY for the key you copied, press Return, then start claude. No browser sign-in needed.',
				copy: { label: 'Claude Code command', value: CLAUDE_CODE_KEY },
				draw: {
					kind: 'terminal',
					lines: [
						{
							text: '~ % claude mcp add --transport http buildos … --header "Authorization: Bearer bos_7Hq2…"',
							hot: true
						},
						{ text: 'Added HTTP MCP server buildos', tone: 'ok' },
						{ text: '~ % claude', tone: 'dim' },
						{ text: '> /mcp' },
						{ text: '  buildos   ✔ connected', tone: 'ok' }
					]
				}
			})
		}
	},
	{
		id: 'codex',
		name: 'Codex',
		where: 'Terminal or IDE',
		guide: { href: '/integrations/codex', label: 'Codex' },
		signin: {
			quick: ['Run one command', 'Approve in the browser that opens', 'Start codex and ask'],
			copy: [{ label: 'Command', value: CODEX_ADD }],
			steps: [
				openTerminal(),
				{
					id: 'add',
					title: 'Paste this line and press Return',
					body: 'It adds BuildOS to Codex and opens a sign-in page in your browser.',
					copy: { label: 'Codex command', value: CODEX_ADD },
					draw: {
						kind: 'terminal',
						lines: [
							{ text: `~ % ${CODEX_ADD}`, hot: true },
							{ text: "Added MCP server 'buildos'.", tone: 'ok' },
							{ text: 'Opening your browser to sign in…' }
						]
					}
				},
				approve('Codex'),
				{
					id: 'use',
					title: 'Start Codex and ask',
					body: 'Type codex and press Return. Ask: "Use BuildOS to show what is due this week."',
					draw: {
						kind: 'terminal',
						lines: [
							{ text: '~ % codex', tone: 'dim' },
							{ text: '> Use BuildOS to show what is due this week' },
							{ text: '' },
							{ text: '● 3 tasks are due this week in Spring launch:', tone: 'ok' },
							{ text: '  • Final pricing page copy (Thu)' },
							{ text: '  • Send beta invites (Fri)' }
						]
					}
				},
				live('Codex')
			]
		},
		key: {
			keyProfile: 'Codex CLI / IDE',
			quick: [
				'Profile, People & agents, Generate a key',
				'Client profile: Codex CLI / IDE, then copy the key',
				'Add the block below and save your key as BUILDOS_AGENT_TOKEN'
			],
			copy: [
				{ label: 'config.toml', value: CODEX_CONFIG },
				{ label: 'Save your key', value: 'export BUILDOS_AGENT_TOKEN=YOUR_KEY' }
			],
			steps: keySteps('Codex', 'Codex CLI / IDE', {
				id: 'paste',
				title: 'Add BuildOS to your Codex settings',
				body: 'Paste the block into ~/.codex/config.toml, then save your key in your shell as BUILDOS_AGENT_TOKEN. Restart Codex.',
				copy: { label: 'config.toml', value: CODEX_CONFIG },
				draw: {
					kind: 'terminal',
					lines: [
						{ text: '# ~/.codex/config.toml', tone: 'dim' },
						{ text: '[mcp_servers.buildos]', hot: true },
						{ text: `url = "${BUILDOS_MCP_URL}"` },
						{ text: 'bearer_token_env_var = "BUILDOS_AGENT_TOKEN"' },
						{ text: '' },
						{ text: '~ % export BUILDOS_AGENT_TOKEN=bos_7Hq2…', tone: 'dim' },
						{ text: '~ % codex', tone: 'dim' }
					]
				}
			})
		}
	},
	{
		id: 'gemini',
		name: 'Gemini',
		where: 'Web app or CLI',
		guide: { href: '/integrations/gemini', label: 'Gemini' },
		signin: {
			quick: [
				'Settings (the gear), then Developer Mode',
				'+ Create new, paste the address, click Next',
				'Approve in BuildOS. Gemini CLI: run the command, then /mcp auth buildos'
			],
			copy: [
				{ label: 'BuildOS address', value: BUILDOS_MCP_URL },
				{ label: 'Gemini CLI', value: GEMINI_CLI_ADD }
			],
			note: 'Gemini added this recently, inside Developer Mode. It may not show for every account yet.',
			steps: [
				{
					id: 'settings',
					title: 'Open Settings, then Developer Mode',
					body: 'Use gemini.google.com in a web browser. Click the gear next to your name at the bottom left, then choose Developer Mode.',
					action: { label: 'Open Gemini', href: 'https://gemini.google.com/app' },
					place: place('https://gemini.google.com/app'),
					shot: 'gemini-settings',
					draw: { kind: 'scene', scene: 'gemini-settings', url: 'gemini.google.com' }
				},
				{
					id: 'apps',
					title: 'Click "Create new"',
					body: 'Developer Mode opens with a "Choose an app" box. Click + Create new.',
					place: place('https://gemini.google.com/devmode'),
					shot: 'gemini-apps',
					draw: { kind: 'scene', scene: 'gemini-apps', url: 'gemini.google.com/devmode' }
				},
				{
					id: 'add-form',
					title: 'Paste the BuildOS address and click Next',
					body: 'Paste the address into MCP Server URL. Leave Client ID and Client secret empty. Click Next.',
					copy: { label: 'BuildOS address', value: BUILDOS_MCP_URL },
					place: place('https://gemini.google.com/devmode'),
					shot: 'gemini-add-form',
					draw: {
						kind: 'scene',
						scene: 'gemini-add-form',
						url: 'gemini.google.com/devmode'
					}
				},
				approve('Gemini'),
				{
					id: 'use',
					title: 'Use it: type @ and pick BuildOS',
					body: 'In a new chat, type @ and pick BuildOS. Then ask "What is due this week?"',
					place: place('https://gemini.google.com/app'),
					draw: { kind: 'scene', scene: 'gemini-mention', url: 'gemini.google.com' }
				},
				live('Gemini')
			]
		},
		key: {
			keyProfile: 'Custom HTTP Client (provider ID: gemini)',
			quick: [
				'Profile, People & agents, Generate a key',
				'Client profile: Custom HTTP Client, provider ID gemini',
				'Run the Gemini CLI command with your key in it'
			],
			copy: [{ label: 'Gemini CLI', value: GEMINI_CLI_KEY }],
			note: 'Keys work in Gemini CLI only. The Gemini web app always connects by signing in.',
			steps: keySteps('Gemini CLI', 'Custom HTTP Client (provider ID: gemini)', {
				id: 'paste',
				title: 'Paste this line into Terminal',
				body: 'For Gemini CLI. Swap YOUR_KEY for your key, press Return, then start gemini.',
				copy: { label: 'Gemini CLI command', value: GEMINI_CLI_KEY },
				draw: {
					kind: 'terminal',
					lines: [
						{
							text: '~ % gemini mcp add --transport http -H "Authorization: Bearer bos_7Hq2…" buildos …',
							hot: true
						},
						{ text: 'MCP server "buildos" added', tone: 'ok' },
						{ text: '~ % gemini', tone: 'dim' },
						{ text: '> /mcp' },
						{ text: '  buildos   ready', tone: 'ok' }
					]
				}
			})
		}
	},
	{
		id: 'other',
		name: 'Other apps',
		where: 'Cursor, OpenClaw, scripts',
		guide: { href: '/integrations/other-apps', label: 'other apps' },
		signin: {
			quick: [
				'Add a new MCP server of type HTTP',
				'Paste the BuildOS address',
				'Approve in the browser that opens'
			],
			copy: [{ label: 'BuildOS address', value: BUILDOS_MCP_URL }],
			note: 'If your app cannot open a sign-in window, switch to "Use a key".',
			steps: [
				{
					id: 'add',
					title: 'Find "Add MCP server" in your app',
					body: 'In Cursor it is Settings, then MCP, then Add new MCP server. Most AI apps have a similar spot.',
					draw: { kind: 'scene', scene: 'mcp-add', url: 'Cursor settings' }
				},
				{
					id: 'form',
					title: 'Paste the BuildOS address',
					body: 'Choose the HTTP or URL type if asked. Leave sign-in on automatic.',
					copy: { label: 'BuildOS address', value: BUILDOS_MCP_URL },
					draw: { kind: 'scene', scene: 'mcp-add-form', url: 'Cursor settings' }
				},
				approve('your app'),
				live('your app')
			]
		},
		key: {
			keyProfile: 'OpenClaw or Custom HTTP Client',
			quick: [
				'Profile, People & agents, Generate a key',
				'Pick OpenClaw or Custom HTTP Client',
				"Copy the values BuildOS shows into your app's secrets"
			],
			copy: [
				{
					label: 'MCP apps (Cursor and others)',
					value: `URL:    ${BUILDOS_MCP_URL}\nHeader: Authorization: Bearer YOUR_KEY`
				},
				{
					label: 'Scripts and OpenClaw (no MCP)',
					value: 'https://build-os.com/api/agent-call/buildos'
				}
			],
			note: 'BuildOS fills in the exact values for you on the key screen, including your agent handle.',
			steps: keySteps('your app', 'OpenClaw or Custom HTTP Client', {
				id: 'paste',
				title: "Save the values in your app's secrets",
				body: 'Your app talks to BuildOS directly with the key, no MCP needed: OpenClaw and scripts call BuildOS at /api/agent-call/buildos. BuildOS shows these exact lines on the key screen. Never paste them into a chat.',
				copy: {
					label: 'Environment values',
					value: 'BUILDOS_BASE_URL=https://build-os.com\nBUILDOS_AGENT_TOKEN=YOUR_KEY\nBUILDOS_CALLEE_HANDLE=(shown on the key screen)\nBUILDOS_CALLER_KEY=(shown on the key screen)'
				},
				draw: {
					kind: 'terminal',
					lines: [
						{ text: '# .env or your secret manager', tone: 'dim' },
						{ text: 'BUILDOS_BASE_URL=https://build-os.com', hot: true },
						{ text: 'BUILDOS_AGENT_TOKEN=bos_7Hq2…' },
						{ text: 'BUILDOS_CALLEE_HANDLE=buildos:user:…' },
						{ text: 'BUILDOS_CALLER_KEY=openclaw:workspace:…' },
						{ text: '' },
						{ text: '→ POST /api/agent-call/buildos', tone: 'dim' }
					]
				}
			})
		}
	}
];

export function connectApp(id: string | null | undefined): ConnectApp | undefined {
	return CONNECT_APPS.find((app) => app.id === id);
}

/** "2026-12-03" → "Dec 3, 2026", read as a local calendar day. */
export function checkedLabel(date: string): string {
	const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
	if (!match) return date;
	return new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3])).toLocaleDateString(
		'en-US',
		{ month: 'short', day: 'numeric', year: 'numeric' }
	);
}
