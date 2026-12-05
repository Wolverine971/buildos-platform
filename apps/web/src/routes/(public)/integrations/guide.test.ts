// apps/web/src/routes/(public)/integrations/guide.test.ts
// @vitest-environment jsdom
import { cleanup, render, screen, within } from '@testing-library/svelte';
import { afterEach, describe, expect, it, vi } from 'vitest';
import Guide from './[client]/+page.svelte';
import { clients } from './clients';

const { route } = vi.hoisted(() => ({
	route: { url: new URL('https://build-os.com/integrations') }
}));
vi.mock('$app/state', () => ({ page: route }));
vi.mock('$app/navigation', () => ({ goto: vi.fn() }));
afterEach(cleanup);

/** The "Plans, permissions and fixes" section (the picture steps above repeat some values). */
const details = () => document.getElementById('details-title')!.closest('section') as HTMLElement;

function openGuide(slug: string, hash = '') {
	const client = clients.find((entry) => entry.slug === slug);
	if (!client) throw new Error('Unknown fixture client');
	route.url = new URL('https://build-os.com/integrations/' + slug + hash);
	render(Guide, { data: { client } });
}

describe('browser agent guides', () => {
	it('prefills the two Claude install forms and verifies inside Claude Code on the web', () => {
		const project = '10000000-0000-4000-8000-000000000001';
		openGuide('claude-code-web', '#project=' + project + '&intent=write');
		for (const name of ['add BuildOS to Claude', 'add BuildOS for the organization']) {
			const link = screen.getByRole('link', { name });
			const url = new URL(link.getAttribute('href')!);
			expect(url.origin).toBe('https://claude.ai');
			expect(url.searchParams.get('connectorUrl')).toBe('https://build-os.com/mcp/buildos');
			expect(url.searchParams.get('connectorName')).toBe('BuildOS');
			expect(url.href).not.toContain(project);
		}
		expect(screen.getByRole('link', { name: 'Claude Code on the web' })).toHaveAttribute(
			'href',
			'https://claude.ai/code'
		);
		const verification = screen
			.getByRole('button', { name: 'Copy Access check' })
			.closest('li')!;
		const prompt = within(verification).getByText(new RegExp(project));
		expect(prompt).toHaveTextContent('the BuildOS connection in this chat');
		expect(prompt).toHaveTextContent('create_onto_task on that same server');
	});

	it.each([
		['read', 'https://build-os.com/mcp/buildos?profile=chatgpt_data_app'],
		['write', 'https://build-os.com/mcp/buildos']
	])('shows the corresponding ChatGPT server for %s access', (intent, endpoint) => {
		openGuide('chatgpt', '#intent=' + intent);
		// The plans-and-fixes section shows the server for the chosen access.
		expect(
			within(details()).getByText(endpoint, { selector: 'code' })
		).toBeInTheDocument();
		if (intent === 'read') {
			expect(screen.getByText(/Use the project UUID/)).toHaveTextContent('project link');
			expect(screen.getByRole('button', { name: 'Copy Project lookup' })).toBeInTheDocument();
		}
	});
});

describe('terminal project guides', () => {
	const project = '10000000-0000-4000-8000-000000000001';
	it.each([
		['codex', 'buildos-actions MCP server in this terminal'],
		['claude-code', 'active BuildOS server in this Claude Code terminal']
	])('carries an invited collaborator’s write check into %s', (slug, connection) => {
		openGuide(slug, '#project=' + project + '&intent=write');
		expect(
			screen.getByRole('heading', { name: 'Check it in your terminal' })
		).toBeInTheDocument();
		const step = screen.getByRole('button', { name: 'Copy Access check' }).closest('li')!;
		const prompt = within(step).getByText(new RegExp(project));
		expect(prompt).toHaveTextContent(connection);
		expect(prompt).toHaveTextContent('check_project_access with intent write');
		expect(prompt).toHaveTextContent('create_onto_task on that same server');
		expect(prompt).toHaveTextContent('Do not change anything or send an access request');
	});

	it('gives the Codex lookup plugin a read check that works on an empty project', () => {
		openGuide('codex', '#project=' + project + '&intent=read');
		const step = screen.getByRole('button', { name: 'Copy Project lookup' }).closest('li')!;
		expect(within(step).getByText(new RegExp(project))).toHaveTextContent('project:' + project);
		expect(screen.queryByRole('button', { name: 'Copy Access check' })).not.toBeInTheDocument();
	});

	it('uses the same Codex server for registration, write consent and verification', () => {
		openGuide('codex', '#intent=write');
		expect(
			screen.getByText(
				'codex mcp add buildos-actions --url https://build-os.com/mcp/buildos',
				{ selector: 'code' }
			)
		).toBeInTheDocument();
		const login =
			'codex mcp login buildos-actions --scopes buildos.read,buildos.write,offline_access';
		expect(screen.getByText(login, { selector: 'code' })).toBeInTheDocument();
		expect(
			screen.getByText(login + ' --oauth-client-registration dcr', { selector: 'code' })
		).toBeInTheDocument();
	});

	it('names the installed Claude plugin server in its diagnostic command', () => {
		openGuide('claude-code', '#intent=write');
		expect(
			screen.getByText('claude mcp get plugin:buildos:buildos', { selector: 'code' })
		).toBeInTheDocument();
		expect(
			within(details()).getByText(/claude plugin marketplace add/, { selector: 'code' })
		).toHaveTextContent('--sparse .claude-plugin plugins/buildos');
	});
});
